'use strict';

const childProcess = require('child_process');
const pathsModule = require('./paths');

const DEFAULT_BACKOFF_MS = [1000, 2000, 4000, 10000];

function copyEnv(env) {
    const result = {};
    Object.keys(env || {}).forEach(function (key) {
        result[key] = env[key];
    });
    return result;
}

function createBridgeSupervisor(options) {
    const opts = options || {};
    const spawnFn = opts.spawn || childProcess.spawn;
    const paths = opts.paths || pathsModule.resolvePaths(opts.env);
    const script = opts.bridgeScript || paths.bridgeScript || pathsModule.DEFAULT_BRIDGE_SCRIPT;
    const backoff = opts.backoffMs && opts.backoffMs.length ? opts.backoffMs : DEFAULT_BACKOFF_MS;
    const schedule = opts.setTimeout || setTimeout;
    const cancel = opts.clearTimeout || clearTimeout;

    let started = false;
    let child = null;
    let timer = null;
    let failures = 0;
    let lastError = null;
    let spawnCount = 0;

    function buildEnv() {
        const env = copyEnv(opts.env || process.env);
        if (paths.controlSocket) env.SIDEDUAL_CONTROL_SOCKET = paths.controlSocket;
        if (paths.receiverSocket) env.SIDEDUAL_RECEIVER_SOCKET = paths.receiverSocket;
        if (paths.ringPath) env.SIDEDUAL_RING_PATH = paths.ringPath;
        if (paths.clusterSocket) env.SIDEDUAL_CLUSTER_SOCKET = paths.clusterSocket;
        if (paths.dataDir) env.SIDEDUAL_DATA_DIR = paths.dataDir;
        if (paths.pollMs !== undefined && paths.pollMs !== null) env.SIDEDUAL_POLL_MS = String(paths.pollMs);
        if (paths.mguSocket) env.MGU_RENDER_SOCKET = paths.mguSocket;
        return env;
    }

    function scheduleRestart() {
        if (!started || timer !== null) return;
        const index = Math.min(failures > 0 ? failures - 1 : 0, backoff.length - 1);
        const delay = backoff[index];
        timer = schedule(function () {
            timer = null;
            if (started) spawnChild();
        }, delay);
    }

    function handleDown(current, reason) {
        if (child !== current) return;
        child = null;
        failures += 1;
        if (reason) lastError = reason;
        if (started) scheduleRestart();
    }

    function spawnChild() {
        if (!started || child !== null) return;
        let next;
        try {
            next = spawnFn(process.execPath, [script], {
                env: buildEnv(),
                stdio: 'ignore'
            });
            spawnCount += 1;
        } catch (err) {
            failures += 1;
            lastError = err && err.message ? err.message : String(err);
            scheduleRestart();
            return;
        }
        child = next;
        if (next && typeof next.on === 'function') {
            next.on('error', function (err) {
                handleDown(next, err && err.message ? err.message : String(err));
            });
            next.on('exit', function (code, signal) {
                const reason = signal ? 'signal ' + signal : 'exit ' + code;
                handleDown(next, reason);
            });
        }
    }

    const supervisor = {
        start: function () {
            if (started) return supervisor;
            started = true;
            failures = 0;
            lastError = null;
            spawnChild();
            return supervisor;
        },
        stop: function () {
            started = false;
            if (timer !== null) {
                cancel(timer);
                timer = null;
            }
            const current = child;
            child = null;
            if (current && typeof current.kill === 'function') {
                try {
                    current.kill('SIGTERM');
                } catch (err) {
                    lastError = err && err.message ? err.message : String(err);
                }
            }
            return supervisor;
        },
        snapshot: function () {
            return {
                started: started,
                running: !!child,
                pid: child && child.pid ? child.pid : null,
                spawnCount: spawnCount,
                failures: failures,
                lastError: lastError,
                restartScheduled: timer !== null
            };
        }
    };

    return supervisor;
}

module.exports = {
    DEFAULT_BACKOFF_MS: DEFAULT_BACKOFF_MS,
    createBridgeSupervisor: createBridgeSupervisor
};
