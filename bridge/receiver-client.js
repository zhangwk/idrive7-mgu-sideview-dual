'use strict';
const net = require('net');
const EventEmitter = require('events').EventEmitter;

const DEFAULT_SOCKET = '/run/sideview-dual/ctl.sock';
const DEFAULT_HEARTBEAT_MS = 500;
const DEFAULT_BACKOFF_MS = [1000, 2000, 4000, 10000];

function createReceiverClient(options) {
    options = options || {};
    const client = new EventEmitter();
    const socketPath = options.socketPath || DEFAULT_SOCKET;
    const heartbeatMs = options.heartbeatMs === undefined ? DEFAULT_HEARTBEAT_MS : options.heartbeatMs;
    const backoffMs = Array.isArray(options.backoffMs) ?
        options.backoffMs.slice() : DEFAULT_BACKOFF_MS.slice();
    const createConnection = options.createConnection || function (path) {
        return net.createConnection(path);
    };
    const setIntervalFn = options.setInterval || setInterval;
    const clearIntervalFn = options.clearInterval || clearInterval;
    const setTimeoutFn = options.setTimeout || setTimeout;
    const clearTimeoutFn = options.clearTimeout || clearTimeout;

    let active = false;
    let socket = null;
    let connected = false;
    let ready = false;
    let heartbeatTimer = null;
    let retryTimer = null;
    let backoffIndex = 0;
    let reconnects = 0;
    let inbuf = Buffer.alloc(0);
    let lastError = null;

    function stopHeartbeat() {
        if (heartbeatTimer !== null) {
            clearIntervalFn(heartbeatTimer);
            heartbeatTimer = null;
        }
    }

    function startHeartbeat() {
        stopHeartbeat();
        heartbeatTimer = setIntervalFn(function () {
            if (socket && connected) socket.write('H\n');
        }, heartbeatMs);
    }

    function scheduleReconnect() {
        if (!active || retryTimer !== null) return;
        const index = Math.min(backoffIndex, backoffMs.length - 1);
        const delay = backoffMs[index];
        backoffIndex += 1;
        retryTimer = setTimeoutFn(function () {
            retryTimer = null;
            if (!active) return;
            reconnects += 1;
            openSocket();
        }, delay);
    }

    function handleLine(line) {
        const text = line.replace(/\r$/, '');
        if (text === 'R' && !ready) {
            ready = true;
            backoffIndex = 0;
            client.emit('ready', { receiver: client.snapshot() });
        }
    }

    function onData(chunk) {
        inbuf = inbuf.length ? Buffer.concat([inbuf, chunk]) : chunk;
        while (true) {
            const pos = inbuf.indexOf(10);
            if (pos < 0) break;
            const line = inbuf.slice(0, pos).toString('utf8');
            inbuf = inbuf.slice(pos + 1);
            handleLine(line);
        }
    }

    function openSocket() {
        if (!active || socket) return;
        let s;
        try {
            s = createConnection(socketPath);
        } catch (err) {
            lastError = (err && err.code) ? err.code : 'connect_failed';
            client.emit('unavailable', {
                code: 'receiver_unavailable',
                reason: lastError
            });
            scheduleReconnect();
            return;
        }
        let reported = false;
        socket = s;
        connected = false;
        ready = false;
        inbuf = Buffer.alloc(0);

        s.on('connect', function () {
            if (socket !== s) return;
            connected = true;
            lastError = null;
            if (typeof s.setNoDelay === 'function') s.setNoDelay(true);
            s.write('H\n');
            startHeartbeat();
        });
        s.on('data', function (chunk) {
            if (socket === s) onData(chunk);
        });
        s.on('error', function (err) {
            if (socket !== s) return;
            lastError = (err && err.code) ? err.code : 'socket_error';
            if (!reported && active) {
                reported = true;
                client.emit('unavailable', {
                    code: 'receiver_unavailable',
                    reason: lastError
                });
            }
        });
        s.on('close', function () {
            if (socket !== s) return;
            const wasReady = ready;
            stopHeartbeat();
            socket = null;
            connected = false;
            ready = false;
            inbuf = Buffer.alloc(0);
            if (active && !reported) {
                reported = true;
                client.emit('unavailable', {
                    code: 'receiver_unavailable',
                    reason: wasReady ? 'disconnected' : (lastError || 'disconnected')
                });
            }
            if (active) scheduleReconnect();
        });
    }

    client.start = function () {
        if (active) return client;
        active = true;
        backoffIndex = 0;
        if (retryTimer !== null) {
            clearTimeoutFn(retryTimer);
            retryTimer = null;
        }
        openSocket();
        return client;
    };

    client.stop = function () {
        active = false;
        stopHeartbeat();
        if (retryTimer !== null) {
            clearTimeoutFn(retryTimer);
            retryTimer = null;
        }
        if (socket) {
            const s = socket;
            socket = null;
            connected = false;
            ready = false;
            inbuf = Buffer.alloc(0);
            if (s.writable) {
                s.write('S\n');
                s.end();
            } else {
                s.destroy();
            }
        }
        return client;
    };

    client.snapshot = function () {
        return {
            active: active,
            connected: connected,
            ready: ready,
            reconnects: reconnects,
            error: lastError
        };
    };

    return client;
}

module.exports = {
    DEFAULT_SOCKET: DEFAULT_SOCKET,
    DEFAULT_HEARTBEAT_MS: DEFAULT_HEARTBEAT_MS,
    DEFAULT_BACKOFF_MS: DEFAULT_BACKOFF_MS,
    createReceiverClient: createReceiverClient
};
