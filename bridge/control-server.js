'use strict';
const fsDefault = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const DEFAULT_SOCKET = path.join(os.homedir(), '.sideview-dual', 'control.sock');
const MAX_LINE_BYTES = 65536;
const DEFAULT_PROBE_TIMEOUT_MS = 1000;

function codedError(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
}

function mapError(err) {
    const code = err && err.code;
    if (code === 'invalid_config' ||
        code === 'invalid_perspective' ||
        code === 'not_ready' ||
        code === 'invalid_command') {
        return code;
    }
    return 'internal_error';
}

function mkdirp(fsImpl, dir) {
    if (!dir || fsImpl.existsSync(dir)) return;
    const parent = path.dirname(dir);
    if (parent && parent !== dir) mkdirp(fsImpl, parent);
    let created = false;
    try {
        fsImpl.mkdirSync(dir, 0o700);
        created = true;
    } catch (err) {
        if (err.code !== 'EEXIST') throw err;
    }
    if (created && typeof fsImpl.chmodSync === 'function') {
        try { fsImpl.chmodSync(dir, 0o700); } catch (err) { /* best effort */ }
    }
}

function bindOnce(emitter, event, listener) {
    if (!emitter) return;
    if (typeof emitter.once === 'function') emitter.once(event, listener);
    else if (typeof emitter.on === 'function') emitter.on(event, listener);
}

function isUnixSocket(stat) {
    return !!(stat && typeof stat.isSocket === 'function' && stat.isSocket());
}

function destroySocket(socket) {
    if (!socket) return;
    try {
        if (typeof socket.destroy === 'function') socket.destroy();
        else if (typeof socket.end === 'function') socket.end();
    } catch (err) {
        /* probe cleanup must not throw */
    }
}

function createControlServer(options) {
    options = options || {};
    if (!options.coordinator) throw new Error('coordinator is required');
    const coordinator = options.coordinator;
    const socketPath = options.socketPath || DEFAULT_SOCKET;
    const createServer = options.createServer || net.createServer;
    const createConnection = options.createConnection || function (target) {
        return net.createConnection(target);
    };
    const fs = options.fs || fsDefault;
    const setTimeoutFn = options.setTimeout || setTimeout;
    const clearTimeoutFn = options.clearTimeout || clearTimeout;
    const probeTimeoutMs = options.probeTimeoutMs === undefined ?
        DEFAULT_PROBE_TIMEOUT_MS : options.probeTimeoutMs;
    const clients = [];
    let server = null;
    let listening = false;
    let ownsSocket = false;

    function writeLine(socket, object) {
        if (!socket || socket.destroyed || !socket.writable) return;
        socket.write(JSON.stringify(object) + '\n');
    }

    function respondError(socket, code, message) {
        writeLine(socket, {
            ok: false,
            error: code,
            message: message || code
        });
    }

    function handleRequest(socket, request) {
        if (!request || typeof request !== 'object' || typeof request.cmd !== 'string') {
            respondError(socket, 'invalid_command', 'cmd is required');
            return Promise.resolve();
        }
        let result;
        try {
            if (request.cmd === 'configure') {
                result = coordinator.configure(request.config);
            } else if (request.cmd === 'show') {
                result = coordinator.show(request.perspective);
            } else if (request.cmd === 'hide') {
                result = coordinator.hide();
            } else if (request.cmd === 'status') {
                result = coordinator.status();
            } else {
                respondError(socket, 'invalid_command', 'unknown command');
                return Promise.resolve();
            }
        } catch (err) {
            respondError(socket, mapError(err), err && err.message);
            return Promise.resolve();
        }
        return Promise.resolve(result).then(function (status) {
            writeLine(socket, { ok: true, status: status });
        }, function (err) {
            respondError(socket, mapError(err), err && err.message);
        });
    }

    function onConnection(socket) {
        clients.push(socket);
        let buf = Buffer.alloc(0);
        socket.on('data', function (chunk) {
            buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
            while (true) {
                const pos = buf.indexOf(10);
                if (pos < 0) break;
                const lineBuf = buf.slice(0, pos);
                buf = buf.slice(pos + 1);
                if (lineBuf.length > MAX_LINE_BYTES) {
                    respondError(socket, 'invalid_command', 'line too long');
                    continue;
                }
                const line = lineBuf.toString('utf8').replace(/\r$/, '');
                if (!line) continue;
                let request;
                try {
                    request = JSON.parse(line);
                } catch (err) {
                    respondError(socket, 'invalid_command', 'invalid json');
                    continue;
                }
                handleRequest(socket, request);
            }
            if (buf.length > MAX_LINE_BYTES) {
                respondError(socket, 'invalid_command', 'line too long');
                buf = Buffer.alloc(0);
            }
        });
        socket.on('error', function () {});
        socket.on('close', function () {
            const index = clients.indexOf(socket);
            if (index >= 0) clients.splice(index, 1);
        });
    }

    function probeExistingSocket() {
        return new Promise(function (resolve, reject) {
            let stat = null;
            try {
                stat = fs.lstatSync(socketPath);
            } catch (err) {
                if (err && err.code === 'ENOENT') {
                    resolve('missing');
                    return;
                }
                reject(err);
                return;
            }
            if (!isUnixSocket(stat)) {
                reject(codedError('control_socket_not_socket',
                    'control socket path is not a unix socket: ' + socketPath));
                return;
            }

            let settled = false;
            let probe = null;
            let timer = null;

            function finish(status, err) {
                if (settled) return;
                settled = true;
                if (timer !== null) {
                    clearTimeoutFn(timer);
                    timer = null;
                }
                destroySocket(probe);
                if (err) reject(err);
                else resolve(status);
            }

            try {
                probe = createConnection(socketPath);
            } catch (err) {
                if (err && (err.code === 'ENOENT' || err.code === 'ECONNREFUSED')) {
                    finish('stale');
                } else {
                    finish('error', err || codedError('control_socket_probe_failed'));
                }
                return;
            }

            bindOnce(probe, 'connect', function () {
                finish('active');
            });
            bindOnce(probe, 'error', function (err) {
                if (err && (err.code === 'ENOENT' || err.code === 'ECONNREFUSED')) {
                    finish('stale');
                } else {
                    finish('error', err || codedError('control_socket_probe_failed'));
                }
            });
            if (probeTimeoutMs > 0) {
                timer = setTimeoutFn(function () {
                    finish('error', codedError(
                        'control_socket_probe_timeout',
                        'timed out probing existing control socket'
                    ));
                }, probeTimeoutMs);
            }
        });
    }

    function removeStaleSocket() {
        let stat = null;
        try {
            stat = fs.lstatSync(socketPath);
        } catch (err) {
            if (err && err.code === 'ENOENT') return;
            throw err;
        }
        if (!isUnixSocket(stat)) {
            throw codedError('control_socket_not_socket',
                'control socket path is not a unix socket: ' + socketPath);
        }
        if (typeof fs.unlinkSync !== 'function') return;
        fs.unlinkSync(socketPath);
    }

    function removeSocketIfOwned() {
        if (!ownsSocket) return;
        ownsSocket = false;
        try {
            const stat = fs.lstatSync(socketPath);
            if (!isUnixSocket(stat) || typeof fs.unlinkSync !== 'function') return;
            fs.unlinkSync(socketPath);
        } catch (err) {
            /* best effort cleanup; never remove a path we do not own */
        }
    }

    const api = {
        socketPath: socketPath,
        listen: function () {
            if (listening) return Promise.resolve();
            return Promise.resolve().then(function () {
                mkdirp(fs, path.dirname(socketPath));
                return probeExistingSocket();
            }).then(function (state) {
                if (state === 'active') {
                    throw codedError('control_socket_in_use',
                        'control socket is already in use: ' + socketPath);
                }
                if (state === 'stale') {
                    removeStaleSocket();
                }
                return new Promise(function (resolve, reject) {
                    let settled = false;
                    const nextServer = createServer(onConnection);
                    server = nextServer;
                    nextServer.on('error', function (err) {
                        if (!settled) {
                            settled = true;
                            server = null;
                            reject(err);
                        }
                    });
                    try {
                        nextServer.listen(socketPath, function () {
                            if (settled) return;
                            settled = true;
                            listening = true;
                            ownsSocket = true;
                            resolve();
                        });
                    } catch (err) {
                        settled = true;
                        server = null;
                        reject(err);
                    }
                });
            });
        },
        close: function () {
            return new Promise(function (resolve) {
                clients.slice().forEach(function (socket) {
                    try { socket.destroy(); } catch (err) { /* ignore */ }
                });
                clients.length = 0;
                function finish() {
                    listening = false;
                    removeSocketIfOwned();
                    server = null;
                    resolve();
                }
                if (!server || !listening) {
                    finish();
                    return;
                }
                const closing = server;
                try {
                    closing.close(function () { finish(); });
                } catch (err) {
                    finish();
                }
            });
        },
        broadcastEvent: function (eventName, payload) {
            const source = payload || {};
            const body = Object.assign({}, source, {
                event: eventName,
                code: source.code || eventName
            });
            const line = JSON.stringify(body) + '\n';
            clients.slice().forEach(function (socket) {
                if (!socket.destroyed && socket.writable) socket.write(line);
            });
        },
        snapshot: function () {
            return {
                listening: listening,
                socketPath: socketPath,
                clients: clients.length
            };
        }
    };

    return api;
}

module.exports = {
    DEFAULT_SOCKET: DEFAULT_SOCKET,
    MAX_LINE_BYTES: MAX_LINE_BYTES,
    createControlServer: createControlServer
};
