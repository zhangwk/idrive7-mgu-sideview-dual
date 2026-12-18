'use strict';
const fs = require('fs');
const path = require('path');
const { DEFAULT_CONFIG } = require('./config');
const { createConfigStore, DEFAULT_DATA_DIR, resolveDataDir } = require('./config-store');
const { createMguClient } = require('./mgu-client');
const { createClusterClient } = require('./cluster-client');
const { createReceiverClient } = require('./receiver-client');
const { createRingReader } = require('./ring-reader');
const { createDisplayCoordinator } = require('./display-coordinator');
const { createControlServer } = require('./control-server');

const DEFAULT_RECEIVER_SOCKET = '/dev/shm/sideview-dual/ctl.sock';
const DEFAULT_RING_PATH = '/dev/shm/mgu-video-sideview-dual';
const DEFAULT_CLUSTER_SOCKET = '/dev/shm/cluster-render/render.sock';
const DEFAULT_CONTROL_SOCKET = path.join(DEFAULT_DATA_DIR, 'control.sock');
const DEFAULT_POLL_MS = 100;
function resolvePollMs(value) {
    if (value === undefined || value === null || value === '') return DEFAULT_POLL_MS;
    const parsed = Number(value);
    if (!isFinite(parsed) || parsed <= 0) return DEFAULT_POLL_MS;
    return Math.floor(parsed);
}

function resolvePaths(env) {
    const source = env || process.env;
    const dataDir = resolveDataDir(source);
    return {
        controlSocket: source.SIDEDUAL_CONTROL_SOCKET || path.join(dataDir, 'control.sock'),
        receiverSocket: source.SIDEDUAL_RECEIVER_SOCKET || DEFAULT_RECEIVER_SOCKET,
        ringPath: source.SIDEDUAL_RING_PATH || DEFAULT_RING_PATH,
        clusterSocket: source.SIDEDUAL_CLUSTER_SOCKET || DEFAULT_CLUSTER_SOCKET,
        dataDir: dataDir,
        pollMs: resolvePollMs(source.SIDEDUAL_POLL_MS),
        mguSocket: source.MGU_RENDER_SOCKET || null
    };
}

function createBridge(options) {
    options = options || {};
    const paths = Object.assign({}, resolvePaths(options.env), options.paths || {});
    const configStore = options.configStore || createConfigStore({ dataDir: paths.dataDir });
    let initialConfig;
    try {
        initialConfig = configStore.load();
    } catch (err) {
        initialConfig = DEFAULT_CONFIG;
    }

    const mguOptions = {
        videoId: 1,
        videoPath: paths.ringPath
    };
    if (paths.mguSocket) mguOptions.socketPaths = [paths.mguSocket];
    const mgu = options.mgu || createMguClient(mguOptions);
    const cluster = options.cluster || createClusterClient({ socketPath: paths.clusterSocket });
    const receiver = options.receiver || createReceiverClient({ socketPath: paths.receiverSocket });
    const reader = options.ringReader || createRingReader({ path: paths.ringPath });
    const coordinator = options.coordinator || createDisplayCoordinator({
        config: initialConfig,
        mgu: mgu,
        cluster: cluster,
        receiver: receiver,
        ringReader: reader,
        ringPath: paths.ringPath
    });
    const control = options.controlServer || createControlServer({
        socketPath: paths.controlSocket,
        coordinator: coordinator
    });

    coordinator.on('event', function (event) {
        control.broadcastEvent(event.event, event);
    });

    let timer = null;
    let started = false;
    let stopping = null;

    const bridge = {
        paths: paths,
        configStore: configStore,
        coordinator: coordinator,
        controlServer: control,
        start: async function () {
            if (started) return bridge;
            await control.listen();
            coordinator.start();
            timer = setInterval(function () {
                try {
                    coordinator.tick(Date.now());
                } catch (err) {
                    control.broadcastEvent('internal_error', {
                        code: 'internal_error',
                        reason: err && err.message ? err.message : 'internal_error'
                    });
                }
            }, paths.pollMs);
            started = true;
            return bridge;
        },
        stop: function () {
            if (stopping) return stopping;
            stopping = (async function () {
                if (timer !== null) {
                    clearInterval(timer);
                    timer = null;
                }
                await control.close();
                coordinator.stop();
                if (options.unlinkRing === true) {
                    try {
                        fs.unlinkSync(paths.ringPath);
                    } catch (err) {
                        /* receiver owns shm; bridge removes it only when explicitly allowed */
                    }
                }
                started = false;
            })();
            return stopping;
        },
        status: function () {
            return coordinator.status();
        }
    };

    return bridge;
}

async function runMain() {
    let bridge = null;
    let shuttingDown = false;

    async function shutdown(code, reason) {
        if (shuttingDown) return;
        shuttingDown = true;
        if (reason) {
            console.error('sideview-dual bridge:', reason && reason.stack ? reason.stack : reason);
        }
        try {
            if (bridge) await bridge.stop();
        } catch (err) {
            console.error('sideview-dual bridge cleanup:', err && err.stack ? err.stack : err);
        }
        process.exit(code);
    }

    process.on('SIGTERM', function () { shutdown(0, null); });
    process.on('SIGINT', function () { shutdown(0, null); });
    process.on('uncaughtException', function (err) { shutdown(1, err); });
    process.on('unhandledRejection', function (err) { shutdown(1, err); });

    try {
        bridge = createBridge({});
        await bridge.start();
    } catch (err) {
        await shutdown(1, err);
    }
}

if (require.main === module) {
    runMain();
}

module.exports = {
    DEFAULT_CONTROL_SOCKET: DEFAULT_CONTROL_SOCKET,
    DEFAULT_RECEIVER_SOCKET: DEFAULT_RECEIVER_SOCKET,
    DEFAULT_RING_PATH: DEFAULT_RING_PATH,
    DEFAULT_CLUSTER_SOCKET: DEFAULT_CLUSTER_SOCKET,
    DEFAULT_DATA_DIR: DEFAULT_DATA_DIR,
    resolveDataDir: resolveDataDir,
    resolvePaths: resolvePaths,
    createBridge: createBridge
};
