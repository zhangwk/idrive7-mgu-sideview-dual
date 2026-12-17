'use strict';

const DEFAULT_CONTROL_SOCKET = '/run/sideview-dual/control.sock';
const DEFAULT_RECEIVER_SOCKET = '/run/sideview-dual/ctl.sock';
const DEFAULT_RING_PATH = '/dev/shm/mgu-video-sideview-dual';
const DEFAULT_CLUSTER_SOCKET = '/dev/shm/cluster-render/render.sock';
const DEFAULT_BRIDGE_SCRIPT = '/var/opt/sideview-dual/current/bridge/main.js';
const DEFAULT_DATA_DIR = '/var/opt/sideview-dual/data';
const DEFAULT_POLL_MS = 100;

function resolvePollMs(value) {
    if (value === undefined || value === null || value === '') return DEFAULT_POLL_MS;
    const parsed = Number(value);
    if (!isFinite(parsed) || parsed <= 0) return DEFAULT_POLL_MS;
    return Math.floor(parsed);
}

function resolvePaths(env) {
    const source = env || process.env;
    return {
        controlSocket: source.SIDEDUAL_CONTROL_SOCKET || DEFAULT_CONTROL_SOCKET,
        receiverSocket: source.SIDEDUAL_RECEIVER_SOCKET || DEFAULT_RECEIVER_SOCKET,
        ringPath: source.SIDEDUAL_RING_PATH || DEFAULT_RING_PATH,
        clusterSocket: source.SIDEDUAL_CLUSTER_SOCKET || DEFAULT_CLUSTER_SOCKET,
        dataDir: source.SIDEDUAL_DATA_DIR || DEFAULT_DATA_DIR,
        pollMs: resolvePollMs(source.SIDEDUAL_POLL_MS),
        mguSocket: source.MGU_RENDER_SOCKET || null,
        bridgeScript: source.SIDEDUAL_BRIDGE_SCRIPT || DEFAULT_BRIDGE_SCRIPT
    };
}

module.exports = {
    DEFAULT_CONTROL_SOCKET: DEFAULT_CONTROL_SOCKET,
    DEFAULT_RECEIVER_SOCKET: DEFAULT_RECEIVER_SOCKET,
    DEFAULT_RING_PATH: DEFAULT_RING_PATH,
    DEFAULT_CLUSTER_SOCKET: DEFAULT_CLUSTER_SOCKET,
    DEFAULT_BRIDGE_SCRIPT: DEFAULT_BRIDGE_SCRIPT,
    DEFAULT_DATA_DIR: DEFAULT_DATA_DIR,
    DEFAULT_POLL_MS: DEFAULT_POLL_MS,
    resolvePaths: resolvePaths
};
