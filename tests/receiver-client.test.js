'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const receiverClient = require('../bridge/receiver-client');

function waitFor(predicate, timeoutMs) {
    const started = Date.now();
    return new Promise(function (resolve, reject) {
        (function check() {
            let ok = false;
            try { ok = predicate(); } catch (err) { reject(err); return; }
            if (ok) { resolve(); return; }
            if (Date.now() - started > timeoutMs) { reject(new Error('waitFor timeout')); return; }
            setTimeout(check, 5);
        })();
    });
}

function removeDir(dir) {
    fs.readdirSync(dir).forEach(function (name) {
        const full = path.join(dir, name);
        const stat = fs.lstatSync(full);
        if (stat.isDirectory()) removeDir(full);
        else fs.unlinkSync(full);
    });
    fs.rmdirSync(dir);
}

function startServer(socketPath) {
    const state = { sockets: [], lines: [], closed: [] };
    const server = net.createServer(function (socket) {
        const index = state.sockets.length;
        state.sockets.push(socket);
        state.closed.push(false);
        let buf = '';
        socket.on('data', function (chunk) {
            buf += chunk.toString('utf8');
            let pos;
            while ((pos = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, pos);
                buf = buf.slice(pos + 1);
                state.lines.push({ socket: index, line: line });
            }
        });
        socket.on('close', function () { state.closed[index] = true; });
        socket.on('error', function () {});
    });
    return new Promise(function (resolve) {
        server.listen(socketPath, function () { resolve({ server: server, state: state }); });
    });
}

function linesOf(state, socketIndex, line) {
    return state.lines.filter(function (entry) {
        return entry.socket === socketIndex && entry.line === line;
    });
}

module.exports = async function run() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-receiver-'));
    const sock = path.join(tmpDir, 'ctl.sock');
    const server = await startServer(sock);
    try {
        const client = receiverClient.createReceiverClient({
            socketPath: sock,
            heartbeatMs: 20,
            backoffMs: [20]
        });
        const unavailable = [];
        const readyEvents = [];
        client.on('unavailable', function (event) { unavailable.push(event); });
        client.on('ready', function (event) { readyEvents.push(event); });
        client.start();
        client.start();

        await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
        await waitFor(function () { return linesOf(server.state, 0, 'H').length >= 1; }, 1000);
        server.state.sockets[0].write(Buffer.from('R'));
        await waitFor(function () { return client.snapshot().ready === true; }, 1000);
        assert.strictEqual(client.snapshot().connected, true);
        assert.strictEqual(client.snapshot().reconnects, 0);
        assert.strictEqual(readyEvents.length, 1);

        server.state.sockets[0].write(Buffer.from('RR\n'));
        await waitFor(function () { return linesOf(server.state, 0, 'H').length >= 3; }, 1000);
        assert.strictEqual(readyEvents.length, 1);

        server.state.sockets[0].destroy();
        await waitFor(function () { return server.state.sockets.length === 2; }, 1500);
        await waitFor(function () { return linesOf(server.state, 1, 'H').length >= 1; }, 1000);
        assert.strictEqual(client.snapshot().ready, false);
        assert.ok(unavailable.length >= 1);
        assert.strictEqual(unavailable[unavailable.length - 1].code, 'receiver_unavailable');

        server.state.sockets[1].write(Buffer.from('R'));
        server.state.sockets[1].write(Buffer.from('\n'));
        await waitFor(function () { return client.snapshot().ready === true; }, 1000);
        assert.strictEqual(client.snapshot().reconnects, 1);
        assert.strictEqual(readyEvents.length, 2);

        client.stop();
        await waitFor(function () { return linesOf(server.state, 1, 'S').length === 1; }, 1000);
        assert.strictEqual(client.snapshot().ready, false);
        assert.strictEqual(client.snapshot().active, false);

        client.start();
        await waitFor(function () { return server.state.sockets.length === 3; }, 1000);
        assert.strictEqual(client.snapshot().active, true);
        server.state.sockets[2].write(Buffer.from('R\n'));
        await waitFor(function () { return client.snapshot().ready === true; }, 1000);
        assert.strictEqual(readyEvents.length, 3);
        client.stop();
    } finally {
        await new Promise(function (resolve) { server.server.close(resolve); });
        removeDir(tmpDir);
    }
};
