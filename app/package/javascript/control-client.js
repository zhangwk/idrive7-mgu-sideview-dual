'use strict';

const EventEmitter = require('events').EventEmitter;
const net = require('net');
const paths = require('./paths');

const DEFAULT_SOCKET = paths.DEFAULT_CONTROL_SOCKET;
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
const DEFAULT_RECONNECT_MS = 500;
const MAX_LINE_BYTES = 65536;

function controlError(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
}

function createControlClient(options) {
    const opts = options || {};
    const socketPath = opts.socketPath || paths.resolvePaths(opts.env).controlSocket || DEFAULT_SOCKET;
    const createConnection = opts.createConnection || function (path) {
        return net.createConnection(path);
    };
    const schedule = opts.setTimeout || setTimeout;
    const cancel = opts.clearTimeout || clearTimeout;
    const requestTimeoutMs = opts.requestTimeoutMs || DEFAULT_REQUEST_TIMEOUT_MS;
    const reconnectMs = opts.reconnectMs || DEFAULT_RECONNECT_MS;
    const client = new EventEmitter();

    let active = false;
    let closed = false;
    let socket = null;
    let connected = false;
    let connecting = false;
    let inbuf = Buffer.alloc(0);
    let inFlight = null;
    let queue = [];
    let reconnectTimer = null;
    let connectTimer = null;
    let reconnects = 0;
    let lastError = null;
    let reported = false;

    function clearReconnectTimer() {
        if (reconnectTimer !== null) {
            cancel(reconnectTimer);
            reconnectTimer = null;
        }
    }

    function clearConnectTimer() {
        if (connectTimer !== null) {
            cancel(connectTimer);
            connectTimer = null;
        }
    }

    function rejectPending(code, message) {
        if (inFlight) {
            const current = inFlight;
            inFlight = null;
            if (current.timer !== null) {
                cancel(current.timer);
                current.timer = null;
            }
            current.reject(controlError(code, message));
        }
        while (queue.length) {
            queue.shift().reject(controlError(code, message));
        }
    }

    function emitUnavailable(reason) {
        if (reported) return;
        reported = true;
        client.emit('unavailable', {
            code: 'control_unavailable',
            reason: reason || lastError || 'disconnected'
        });
    }

    function scheduleReconnect() {
        if (!active || closed || reconnectTimer !== null) return;
        reconnects += 1;
        reconnectTimer = schedule(function () {
            reconnectTimer = null;
            openSocket();
        }, reconnectMs);
    }

    function handleDown(current, reason) {
        if (socket !== current) return;
        socket = null;
        connected = false;
        connecting = false;
        clearConnectTimer();
        inbuf = Buffer.alloc(0);
        lastError = reason || lastError || 'disconnected';
        rejectPending('control_unavailable', lastError);
        emitUnavailable(lastError);
        if (active && !closed) scheduleReconnect();
    }

    function sendNext() {
        if (!connected || !socket || inFlight || queue.length === 0) return;
        const request = queue.shift();
        inFlight = request;
        request.timer = schedule(function () {
            if (inFlight !== request) return;
            request.timer = null;
            lastError = 'request_timeout';
            const current = socket;
            rejectPending('control_timeout', 'control request timed out');
            if (current) {
                try { current.destroy(); } catch (err) { /* ignore socket cleanup error */ }
                handleDown(current, 'request_timeout');
            }
        }, requestTimeoutMs);
        try {
            socket.write(request.line + '\n');
        } catch (err) {
            lastError = err && err.message ? err.message : 'write_failed';
            const current = socket;
            rejectPending('control_unavailable', lastError);
            if (current) {
                try { current.destroy(); } catch (cleanupErr) { /* ignore socket cleanup error */ }
                handleDown(current, lastError);
            }
        }
    }

    function onResponse(line) {
        let message;
        try {
            message = JSON.parse(line);
        } catch (err) {
            lastError = 'invalid_response';
            return;
        }
        if (!message || typeof message !== 'object') return;
        if (message.event && !Object.prototype.hasOwnProperty.call(message, 'ok')) {
            client.emit('event', message);
            return;
        }
        if (!inFlight) return;
        const request = inFlight;
        inFlight = null;
        if (request.timer !== null) {
            cancel(request.timer);
            request.timer = null;
        }
        if (message.ok) {
            request.resolve(message.status);
        } else {
            const code = message.error || 'control_error';
            request.reject(controlError(code, message.message || code));
        }
        sendNext();
    }

    function onData(chunk) {
        const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
        inbuf = inbuf.length ? Buffer.concat([inbuf, piece]) : piece;
        while (true) {
            const pos = inbuf.indexOf(10);
            if (pos < 0) break;
            const lineBuf = inbuf.slice(0, pos);
            inbuf = inbuf.slice(pos + 1);
            if (lineBuf.length > MAX_LINE_BYTES) {
                const current = socket;
                if (current) {
                    try { current.destroy(); } catch (err) { /* ignore socket cleanup error */ }
                    handleDown(current, 'line_too_long');
                }
                return;
            }
            const line = lineBuf.toString('utf8').replace(/\r$/, '');
            if (line) onResponse(line);
        }
        if (inbuf.length > MAX_LINE_BYTES) {
            const current = socket;
            if (current) {
                try { current.destroy(); } catch (err) { /* ignore socket cleanup error */ }
                handleDown(current, 'line_too_long');
            }
        }
    }

    function openSocket() {
        if (!active || closed || socket) return;
        let next;
        connecting = true;
        reported = false;
        try {
            next = createConnection(socketPath);
        } catch (err) {
            connecting = false;
            lastError = err && err.message ? err.message : 'connect_failed';
            emitUnavailable(lastError);
            scheduleReconnect();
            return;
        }
        socket = next;
        connectTimer = schedule(function () {
            connectTimer = null;
            if (socket !== next || connected) return;
            lastError = 'connect_timeout';
            try { next.destroy(); } catch (err) { /* ignore socket cleanup error */ }
            handleDown(next, lastError);
        }, requestTimeoutMs);
        next.on('connect', function () {
            if (socket !== next) return;
            clearConnectTimer();
            connected = true;
            connecting = false;
            reported = false;
            lastError = null;
            client.emit('ready', { socketPath: socketPath });
            sendNext();
        });
        next.on('data', function (chunk) {
            if (socket === next) onData(chunk);
        });
        next.on('error', function (err) {
            if (socket !== next) return;
            lastError = err && err.code ? err.code : (err && err.message ? err.message : 'socket_error');
            emitUnavailable(lastError);
            handleDown(next, lastError);
        });
        next.on('close', function () {
            if (socket !== next) return;
            handleDown(next, lastError || 'disconnected');
        });
    }

    function request(cmd, payload) {
        return new Promise(function (resolve, reject) {
            if (closed) {
                reject(controlError('control_client_closed', 'control client is closed'));
                return;
            }
            if (!active) {
                reject(controlError('control_unavailable', 'control client is not started'));
                return;
            }
            const body = Object.assign({ cmd: cmd }, payload || {});
            queue.push({
                line: JSON.stringify(body),
                resolve: resolve,
                reject: reject,
                timer: null
            });
            sendNext();
        });
    }

    client.configure = function (config) {
        return request('configure', { config: config });
    };
    client.show = function (perspective) {
        return request('show', { perspective: perspective });
    };
    client.hide = function () {
        return request('hide', {});
    };
    client.status = function () {
        return request('status', {});
    };
    client.start = function () {
        if (closed || active) return client;
        active = true;
        reconnects = 0;
        reported = false;
        openSocket();
        return client;
    };
    client.close = function () {
        if (closed) return client;
        closed = true;
        active = false;
        clearReconnectTimer();
        clearConnectTimer();
        rejectPending('control_client_closed', 'control client is closed');
        const current = socket;
        socket = null;
        connected = false;
        connecting = false;
        inbuf = Buffer.alloc(0);
        if (current) {
            try { current.destroy(); } catch (err) { /* ignore socket cleanup error */ }
        }
        return client;
    };
    client.snapshot = function () {
        return {
            socketPath: socketPath,
            active: active,
            closed: closed,
            connected: connected,
            connecting: connecting,
            inFlight: !!inFlight,
            queued: queue.length,
            reconnects: reconnects,
            lastError: lastError
        };
    };

    return client;
}

module.exports = {
    DEFAULT_SOCKET: DEFAULT_SOCKET,
    DEFAULT_REQUEST_TIMEOUT_MS: DEFAULT_REQUEST_TIMEOUT_MS,
    DEFAULT_RECONNECT_MS: DEFAULT_RECONNECT_MS,
    controlError: controlError,
    createControlClient: createControlClient
};
