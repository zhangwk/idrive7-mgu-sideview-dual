'use strict';
const net = require('net');
const fsDefault = require('fs');

const DEFAULT_SOCKET = '/run/sideview-dual/control.sock';
const MAX_LINE_BYTES = 65536;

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

function createControlServer(options) {
    options = options || {};
    if (!options.coordinator) throw new Error('coordinator is required');
    const coordinator = options.coordinator;
    const socketPath = options.socketPath || DEFAULT_SOCKET;
    const createServer = options.createServer || net.createServer;
    const fs = options.fs || fsDefault;
    const clients = [];
    let server = null;
    let listening = false;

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

    const api = {
        socketPath: socketPath,
        listen: function () {
            if (listening) return Promise.resolve();
            try {
                if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
            } catch (err) {
                /* the bind below reports a real failure */
            }
            return new Promise(function (resolve, reject) {
                server = createServer(onConnection);
                server.on('error', function (err) {
                    if (!listening) reject(err);
                });
                server.listen(socketPath, function () {
                    listening = true;
                    resolve();
                });
            });
        },
        close: function () {
            return new Promise(function (resolve) {
                clients.slice().forEach(function (socket) { socket.destroy(); });
                clients.length = 0;
                function finish() {
                    listening = false;
                    try {
                        if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
                    } catch (err) {
                        /* best effort cleanup */
                    }
                    resolve();
                }
                if (!server || !listening) {
                    finish();
                    return;
                }
                server.close(function () { finish(); });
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
