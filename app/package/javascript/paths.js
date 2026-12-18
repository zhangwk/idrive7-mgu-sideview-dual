'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const APP_ROOT = path.resolve(__dirname, '..');
const DEFAULT_RECEIVER_SOCKET = '/dev/shm/sideview-dual/ctl.sock';
const DEFAULT_RING_PATH = '/dev/shm/mgu-video-sideview-dual';
const DEFAULT_CLUSTER_SOCKET = '/dev/shm/cluster-render/render.sock';
const DEFAULT_BRIDGE_SCRIPT = '/var/opt/sideview-dual-tool/current/bridge/main.js';
const DEFAULT_DATA_DIR = path.join(os.homedir(), '.sideview-dual');
const DEFAULT_CONTROL_SOCKET = path.join(DEFAULT_DATA_DIR, 'control.sock');
const DEFAULT_POLL_MS = 100;
const OAP_DIR_RE = /^oap_\d+$/;

function resolvePollMs(value) {
    if (value === undefined || value === null || value === '') return DEFAULT_POLL_MS;
    const parsed = Number(value);
    if (!isFinite(parsed) || parsed <= 0) return DEFAULT_POLL_MS;
    return Math.floor(parsed);
}

function oapDataDir(cwd) {
    if (typeof cwd !== 'string' || !cwd) return null;
    const resolved = path.resolve(cwd);
    if (OAP_DIR_RE.test(path.basename(resolved))) return resolved;
    const parts = resolved.split(path.sep);
    for (let i = 0; i < parts.length - 1; i += 1) {
        if (OAP_DIR_RE.test(parts[i]) && parts[i + 1] === 'data') {
            const end = i + 2;
            return parts.slice(0, end).join(path.sep) || path.sep;
        }
    }
    return null;
}

function writableDirectory(dir) {
    try {
        const stat = fs.statSync(dir);
        if (!stat.isDirectory()) return false;
        fs.accessSync(dir, fs.W_OK);
        return true;
    } catch (err) {
        return false;
    }
}

function resolveDataDir(env, cwd) {
    const source = env || process.env;
    if (source.SIDEDUAL_DATA_DIR) return path.resolve(source.SIDEDUAL_DATA_DIR);
    const oapDir = oapDataDir(cwd === undefined ? process.cwd() : cwd);
    if (oapDir) return oapDir;
    const appData = path.join(APP_ROOT, 'data');
    if (writableDirectory(appData)) return appData;
    return DEFAULT_DATA_DIR;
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
        mguSocket: source.MGU_RENDER_SOCKET || null,
        bridgeScript: source.SIDEDUAL_BRIDGE_SCRIPT || DEFAULT_BRIDGE_SCRIPT
    };
}

module.exports = {
    APP_ROOT: APP_ROOT,
    DEFAULT_CONTROL_SOCKET: DEFAULT_CONTROL_SOCKET,
    DEFAULT_RECEIVER_SOCKET: DEFAULT_RECEIVER_SOCKET,
    DEFAULT_RING_PATH: DEFAULT_RING_PATH,
    DEFAULT_CLUSTER_SOCKET: DEFAULT_CLUSTER_SOCKET,
    DEFAULT_BRIDGE_SCRIPT: DEFAULT_BRIDGE_SCRIPT,
    DEFAULT_DATA_DIR: DEFAULT_DATA_DIR,
    DEFAULT_POLL_MS: DEFAULT_POLL_MS,
    resolveDataDir: resolveDataDir,
    resolvePaths: resolvePaths
};
