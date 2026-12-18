'use strict';
const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const controlServer = require('../bridge/control-server');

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

function errorWith(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
}

function createFakeCoordinator() {
    const coordinator = new EventEmitter();
    coordinator.calls = [];
    coordinator.configure = function (config) {
        coordinator.calls.push(['configure', config]);
        if (config && config.mgu && config.mgu.enabled === 'bad') {
            throw errorWith('invalid_config', 'mgu.enabled must be boolean');
        }
        if (config && config.fail === 'internal') {
            throw new Error('boom');
        }
        return { visible: false, perspective: null };
    };
    coordinator.show = function (perspective) {
        coordinator.calls.push(['show', perspective]);
        if (perspective === 2) throw errorWith('invalid_perspective', 'perspective must be 3 or 4');
        if (perspective === 9) throw errorWith('not_ready', 'receiver not ready');
        if (perspective === 8) throw new Error('unexpected');
        return { visible: true, perspective: perspective };
    };
    coordinator.hide = function () {
        coordinator.calls.push(['hide']);
        return { visible: false, perspective: null };
    };
    coordinator.status = function () {
        coordinator.calls.push(['status']);
        return { visible: true, perspective: 3, frame: { ok: true, sequence: 12 } };
    };
    return coordinator;
}

function connectClient(socketPath) {
    return new Promise(function (resolve, reject) {
        const socket = net.createConnection(socketPath);
        const state = { lines: [], buf: '' };
        socket.on('connect', function () {
            resolve({
                socket: socket,
                state: state,
                send: function (obj) {
                    socket.write(typeof obj === 'string' ? obj : JSON.stringify(obj) + '\n');
                },
                nextLine: function () {
                    return waitFor(function () { return state.lines.length > 0; }, 1000).then(function () {
                        return state.lines.shift();
                    });
                }
            });
        });
        socket.on('data', function (chunk) {
            state.buf += chunk.toString('utf8');
            let pos;
            while ((pos = state.buf.indexOf('\n')) >= 0) {
                state.lines.push(JSON.parse(state.buf.slice(0, pos)));
                state.buf = state.buf.slice(pos + 1);
            }
        });
        socket.on('error', reject);
    });
}

function expectError(promise, code) {
    return promise.then(function () {
        throw new Error('expected rejection: ' + code);
    }, function (err) {
        assert.strictEqual(err.code, code);
        return err;
    });
}

module.exports = async function run() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-control-'));
    try {
        const runDir = path.join(tmpDir, 'run');
        const sock = path.join(runDir, 'control.sock');
        const coordinator = createFakeCoordinator();
        const server = controlServer.createControlServer({
            socketPath: sock,
            coordinator: coordinator
        });
        await server.listen();
        try {
            assert.strictEqual(fs.statSync(runDir).mode & 0o777, 0o700);

            const competing = controlServer.createControlServer({
                socketPath: sock,
                coordinator: createFakeCoordinator()
            });
            const inUse = await expectError(competing.listen(), 'control_socket_in_use');
            assert.ok(inUse.message.indexOf('already in use') >= 0);
            assert.strictEqual(competing.snapshot().listening, false);
            await competing.close();

            const first = await connectClient(sock);
            const second = await connectClient(sock);
            try {
                first.send({ cmd: 'status' });
                let response = await first.nextLine();
                assert.strictEqual(response.ok, true);
                assert.strictEqual(response.status.perspective, 3);

                first.send({ cmd: 'configure', config: { mgu: { enabled: false } } });
                response = await first.nextLine();
                assert.strictEqual(response.ok, true);
                assert.deepStrictEqual(coordinator.calls[coordinator.calls.length - 1], [
                    'configure', { mgu: { enabled: false } }
                ]);

                first.send({ cmd: 'show', perspective: 3 });
                response = await first.nextLine();
                assert.strictEqual(response.ok, true);
                assert.strictEqual(response.status.perspective, 3);

                first.send({ cmd: 'hide' });
                response = await first.nextLine();
                assert.strictEqual(response.ok, true);
                assert.strictEqual(response.status.visible, false);

                first.send('not json\n');
                response = await first.nextLine();
                assert.strictEqual(response.ok, false);
                assert.strictEqual(response.error, 'invalid_command');

                first.send({ cmd: 'unknown' });
                response = await first.nextLine();
                assert.strictEqual(response.ok, false);
                assert.strictEqual(response.error, 'invalid_command');

                first.send({ cmd: 'configure', config: { mgu: { enabled: 'bad' } } });
                response = await first.nextLine();
                assert.strictEqual(response.ok, false);
                assert.strictEqual(response.error, 'invalid_config');

                first.send({ cmd: 'show', perspective: 2 });
                response = await first.nextLine();
                assert.strictEqual(response.ok, false);
                assert.strictEqual(response.error, 'invalid_perspective');

                first.send({ cmd: 'show', perspective: 9 });
                response = await first.nextLine();
                assert.strictEqual(response.ok, false);
                assert.strictEqual(response.error, 'not_ready');

                first.send({ cmd: 'show', perspective: 8 });
                response = await first.nextLine();
                assert.strictEqual(response.ok, false);
                assert.strictEqual(response.error, 'internal_error');

                server.broadcastEvent('mgu_unavailable', {
                    code: 'mgu_unavailable',
                    reason: 'socket_error'
                });
                const event1 = await first.nextLine();
                const event2 = await second.nextLine();
                assert.deepStrictEqual(event1, {
                    code: 'mgu_unavailable',
                    reason: 'socket_error',
                    event: 'mgu_unavailable'
                });
                assert.deepStrictEqual(event2, event1);
            } finally {
                first.socket.destroy();
                second.socket.destroy();
            }
        } finally {
            await server.close();
        }
        assert.strictEqual(fs.existsSync(sock), false);

        const staleSock = path.join(tmpDir, 'stale.sock');
        const original = controlServer.createControlServer({
            socketPath: staleSock,
            coordinator: createFakeCoordinator()
        });
        await original.listen();
        fs.renameSync(staleSock, path.join(tmpDir, 'renamed.sock'));
        await original.close();
        const stalePath = path.join(tmpDir, 'renamed.sock');
        assert.strictEqual(fs.lstatSync(stalePath).isSocket(), true);

        const replacement = controlServer.createControlServer({
            socketPath: stalePath,
            coordinator: createFakeCoordinator()
        });
        await replacement.listen();
        const staleClient = await connectClient(stalePath);
        try {
            staleClient.send({ cmd: 'status' });
            const response = await staleClient.nextLine();
            assert.strictEqual(response.ok, true);
        } finally {
            staleClient.socket.destroy();
            await replacement.close();
        }
        assert.strictEqual(fs.existsSync(stalePath), false);

        const regularPath = path.join(tmpDir, 'regular-file');
        fs.writeFileSync(regularPath, 'keep', 'utf8');
        const regularServer = controlServer.createControlServer({
            socketPath: regularPath,
            coordinator: createFakeCoordinator()
        });
        await expectError(regularServer.listen(), 'control_socket_not_socket');
        assert.strictEqual(fs.readFileSync(regularPath, 'utf8'), 'keep');
        await regularServer.close();

        const directoryPath = path.join(tmpDir, 'directory-path');
        fs.mkdirSync(directoryPath);
        const directoryServer = controlServer.createControlServer({
            socketPath: directoryPath,
            coordinator: createFakeCoordinator()
        });
        await expectError(directoryServer.listen(), 'control_socket_not_socket');
        assert.strictEqual(fs.lstatSync(directoryPath).isDirectory(), true);
        await directoryServer.close();

        const linkTarget = path.join(tmpDir, 'link-target');
        fs.writeFileSync(linkTarget, 'target', 'utf8');
        const linkPath = path.join(tmpDir, 'control-link');
        fs.symlinkSync(linkTarget, linkPath);
        const linkServer = controlServer.createControlServer({
            socketPath: linkPath,
            coordinator: createFakeCoordinator()
        });
        await expectError(linkServer.listen(), 'control_socket_not_socket');
        assert.strictEqual(fs.lstatSync(linkPath).isSymbolicLink(), true);
        assert.strictEqual(fs.readFileSync(linkTarget, 'utf8'), 'target');
        await linkServer.close();
    } finally {
        removeDir(tmpDir);
    }
};
