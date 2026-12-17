'use strict';
const fs = require('fs');
const { DEFAULT_CONFIG } = require('../app/package/javascript/config');
const { createConfigStore } = require('../app/package/javascript/config-store');
const { createMguClient } = require('./mgu-client');
const { createClusterClient } = require('./cluster-client');
const { createReceiverClient } = require('./receiver-client');
const { createRingReader } = require('./ring-reader');
const { createDisplayCoordinator } = require('./display-coordinator');
const { createControlServer } = require('./control-server');

const DEFAULT_CONTROL_SOCKET = '/run/sideview-dual/control.sock';
const DEFAULT_RECEIVER_SOCKET = '/run/sideview-dual/ctl.sock';
const DEFAULT_RING_PATH = '/dev/shm/mgu-video-sideview-dual';
const DEFAULT_CLUSTER_SOCKET = '/dev/shm/cluster-render/render.sock';
const DEFAULT_DATA_DIR = '/var/opt/sideview-dual/data';
const DEFAULT_POLL_MS = 100;

function resolvePaths(env) {
    const source = env || process.env;
    return {
        controlSocket: source.SIDEDUAL_CONTROL_SOCKET || DEFAULT_CONTROL_SOCKET,
        receiverSocket: source.SIDEDUAL_RECEIVER_SOCKET || DEFAULT_RECEIVER_SOCKET,
        ringPath: source.SIDEDUAL_RING_PATH || DEFAULT_RING_PATH,
        clusterSocket: source.SIDEDUAL_CLUSTER_SOCKET || DEFAULT_CLUSTER_SOCKET,
        dataDir: source.SIDEDUAL_DATA_DIR || DEFAULT_DATA_DIR,
        pollMs: Number(source.SIDEDUAL_POLL_MS) || DEFAULT_POLL_MS,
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
                if (options.unlinkRing !== false) {
                    try {
                        fs.unlinkSync(paths.ringPath);
                    } catch (err) {
                        /* receiver owns shm; bridge only removes it when permitted */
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
    resolvePaths: resolvePaths,
    createBridge: createBridge
};
