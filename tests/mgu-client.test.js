'use strict';
const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const mguClient = require('../bridge/mgu-client');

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

function createScheduler() {
    let nextId = 1;
    const timers = {};
    return {
        setInterval: function (fn, ms) { const id = nextId++; timers[id] = { fn: fn, ms: ms, repeat: true }; return id; },
        clearInterval: function (id) { delete timers[id]; },
        setTimeout: function (fn, ms) { const id = nextId++; timers[id] = { fn: fn, ms: ms, repeat: false }; return id; },
        clearTimeout: function (id) { delete timers[id]; },
        repeats: function () {
            return Object.keys(timers).map(function (k) { return timers[k]; }).filter(function (t) { return t.repeat; });
        },
        timeouts: function () {
            return Object.keys(timers).map(function (k) { return timers[k]; }).filter(function (t) { return !t.repeat; });
        }
    };
}

function buildMessage(type, payload) {
    const len = payload ? payload.length : 0;
    const pad = (4 - (len & 3)) & 3;
    const out = Buffer.alloc(8 + len + pad);
    out.writeUInt32LE(type >>> 0, 0);
    out.writeUInt32LE(len + pad, 4);
    if (len) payload.copy(out, 8);
    return out;
}

function buildXReady() {
    const p = Buffer.alloc(52);
    p.writeUInt32LE(1, 0);
    p.writeUInt32LE(3, 4);
    p.writeUInt32LE(16 | 256, 8);
    p.writeInt32LE(0, 12);
    p.writeInt32LE(0, 16);
    p.writeInt32LE(1920, 20);
    p.writeInt32LE(720, 24);
    p.writeInt32LE(0, 28);
    p.writeInt32LE(0, 32);
    p.writeInt32LE(1920, 36);
    p.writeInt32LE(720, 40);
    p.writeUInt32LE(64, 44);
    p.writeUInt32LE(60, 48);
    return p;
}

function buildReady() {
    const p = Buffer.alloc(12);
    p.writeUInt32LE(1, 0);
    p.writeUInt32LE(1920, 4);
    p.writeUInt32LE(720, 8);
    return p;
}

function startServer(socketPath) {
    const state = { sockets: [], messages: [], closed: [] };
    const server = net.createServer(function (socket) {
        const index = state.sockets.length;
        state.sockets.push(socket);
        state.closed.push(false);
        let buf = Buffer.alloc(0);
        socket.on('data', function (chunk) {
            buf = Buffer.concat([buf, chunk]);
            while (buf.length >= 8) {
                const type = buf.readUInt32LE(0);
                const len = buf.readUInt32LE(4);
                if (buf.length < 8 + len) break;
                state.messages.push({ socket: index, type: type, len: len, payload: buf.slice(8, 8 + len) });
                buf = buf.slice(8 + len);
            }
        });
        socket.on('close', function () { state.closed[index] = true; });
        socket.on('error', function () {});
    });
    return new Promise(function (resolve) {
        server.listen(socketPath, function () { resolve({ server: server, state: state }); });
    });
}

function messagesOf(state, socketIndex, type) {
    return state.messages.filter(function (m) {
        return m.socket === socketIndex && m.type === type;
    });
}

function createClient(socketPath, scheduler, extra) {
    const opts = Object.assign({
        appId: 'sideview_dual',
        videoId: 1,
        videoPath: '/dev/shm/mgu-video-sideview-dual',
        socketPaths: [socketPath],
        retryMs: 100000,
        grabIntervalMs: 500,
        setInterval: scheduler.setInterval,
        clearInterval: scheduler.clearInterval,
        setTimeout: scheduler.setTimeout,
        clearTimeout: scheduler.clearTimeout
    }, extra || {});
    return mguClient.createMguClient(opts);
}

function createFakeSocket(socketPath) {
    const socket = new EventEmitter();
    socket.socketPath = socketPath;
    socket.writes = [];
    socket.destroyed = false;
    socket.ended = false;
    socket.setNoDelay = function () {};
    socket.write = function (buffer) {
        socket.writes.push(Buffer.from(buffer));
        return true;
    };
    socket.destroy = function () { socket.destroyed = true; };
    socket.end = function () { socket.ended = true; };
    return socket;
}

async function testHandshakeFramingAndKeepalive(tmpDir) {
    const sock = path.join(tmpDir, 'render.sock');
    const server = await startServer(sock);
    const scheduler = createScheduler();
    const client = createClient(sock, scheduler);
    const unavailable = [];
    client.on('unavailable', function (e) { unavailable.push(e); });
    client.configure({ x: 640, y: 432, w: 640, h: 240, radius: 16 });
    client.show();
    client.connect();

    await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
    const s = server.state.sockets[0];
    await waitFor(function () { return server.state.messages.length >= 1; }, 1000);

    const hello = server.state.messages[0];
    assert.strictEqual(hello.type, mguClient.TYPES.HELLO);
    const helloPayload = Buffer.concat([
        Buffer.from('sideview_dual'), Buffer.from([0]), Buffer.from('proto=mgu-render/1')
    ]);
    assert.strictEqual(hello.len, (helloPayload.length + 3) & ~3);
    assert(hello.payload.slice(0, helloPayload.length).equals(helloPayload));
    assert(hello.payload.slice(helloPayload.length).equals(Buffer.alloc(hello.len - helloPayload.length)));

    s.write(buildMessage(mguClient.TYPES.X_READY, buildXReady()));
    await waitFor(function () { return messagesOf(server.state, 0, mguClient.TYPES.X_GRAB).length === 1; }, 1000);
    assert.strictEqual(messagesOf(server.state, 0, mguClient.TYPES.X_GRAB)[0].payload.readUInt32LE(0), 0);
    assert.strictEqual(client.snapshot().ready, false);

    const grabTimer = scheduler.repeats()[0];
    assert(grabTimer);
    assert.strictEqual(grabTimer.ms, 500);
    grabTimer.fn();
    await waitFor(function () { return messagesOf(server.state, 0, mguClient.TYPES.X_GRAB).length === 2; }, 1000);
    assert.strictEqual(messagesOf(server.state, 0, mguClient.TYPES.X_GRAB)[1].payload.readUInt32LE(0), 0);

    s.write(buildMessage(mguClient.TYPES.READY, buildReady()));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);
    await waitFor(function () {
        return messagesOf(server.state, 0, mguClient.TYPES.SHOW).length === 1;
    }, 1000);

    const modes = messagesOf(server.state, 0, mguClient.TYPES.X_MODE);
    assert.strictEqual(modes.length, 1);
    assert.strictEqual(modes[0].payload.readUInt32LE(0), 1);

    const places = messagesOf(server.state, 0, mguClient.TYPES.PLACE);
    assert.strictEqual(places.length, 1);
    assert.strictEqual(places[0].payload.length, 28);
    assert.strictEqual(places[0].payload.readInt32LE(0), 640);
    assert.strictEqual(places[0].payload.readInt32LE(4), 432);
    assert.strictEqual(places[0].payload.readInt32LE(8), 640);
    assert.strictEqual(places[0].payload.readInt32LE(12), 240);
    assert.strictEqual(places[0].payload.readFloatLE(16), 1);
    assert.strictEqual(places[0].payload.readFloatLE(20), 0);
    assert.strictEqual(places[0].payload.readFloatLE(24), 0);

    const videos = messagesOf(server.state, 0, mguClient.TYPES.VIDEO);
    assert.strictEqual(videos.length, 1);
    assert.strictEqual(videos[0].payload.readUInt32LE(0), 1);
    assert.strictEqual(videos[0].payload.slice(4, videos[0].len).toString('utf8'),
        '/dev/shm/mgu-video-sideview-dual');

    const frames = messagesOf(server.state, 0, mguClient.TYPES.FRAME);
    assert.strictEqual(frames.length, 1);
    assert.strictEqual(frames[0].payload.length, 28);
    assert.strictEqual(frames[0].payload.readUInt32LE(0), 19);
    assert.strictEqual(frames[0].payload.readFloatLE(4), 640);
    assert.strictEqual(frames[0].payload.readFloatLE(8), 432);
    assert.strictEqual(frames[0].payload.readFloatLE(12), 640);
    assert.strictEqual(frames[0].payload.readFloatLE(16), 240);
    assert.strictEqual(frames[0].payload.readFloatLE(20), 16);
    assert.strictEqual(frames[0].payload.readUInt32LE(24), 1);

    const shows = messagesOf(server.state, 0, mguClient.TYPES.SHOW);
    assert.strictEqual(shows[0].payload.readUInt32LE(0), 1);

    const order = server.state.messages
        .filter(function (m) { return m.type !== mguClient.TYPES.HELLO && m.type !== mguClient.TYPES.X_GRAB; })
        .map(function (m) { return m.type; });
    assert.deepStrictEqual(order, [
        mguClient.TYPES.X_MODE, mguClient.TYPES.PLACE, mguClient.TYPES.VIDEO,
        mguClient.TYPES.FRAME, mguClient.TYPES.SHOW
    ]);

    grabTimer.fn();
    await waitFor(function () { return messagesOf(server.state, 0, mguClient.TYPES.X_GRAB).length === 3; }, 1000);
    assert.strictEqual(messagesOf(server.state, 0, mguClient.TYPES.X_GRAB)[2].payload.readUInt32LE(0), 0);

    client.hide();
    await waitFor(function () { return messagesOf(server.state, 0, mguClient.TYPES.SHOW).length === 2; }, 1000);
    assert.strictEqual(messagesOf(server.state, 0, mguClient.TYPES.SHOW)[1].payload.readUInt32LE(0), 0);

    client.close();
    await waitFor(function () { return server.state.closed[0] === true; }, 1000);
    const allShows = messagesOf(server.state, 0, mguClient.TYPES.SHOW);
    assert.strictEqual(allShows[allShows.length - 1].payload.readUInt32LE(0), 0);
    const drops = messagesOf(server.state, 0, mguClient.TYPES.DROP_VIDEO);
    assert.strictEqual(drops.length, 1);
    assert.strictEqual(drops[0].payload.readUInt32LE(0), 1);
    assert.strictEqual(unavailable.length, 0);
    server.server.close();
}

async function testRejectsReadyWithoutXReady(tmpDir) {
    const sock = path.join(tmpDir, 'render-no-native.sock');
    const server = await startServer(sock);
    const scheduler = createScheduler();
    const client = createClient(sock, scheduler);
    const unavailable = [];
    client.on('unavailable', function (e) { unavailable.push(e); });
    client.connect();
    await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
    server.state.sockets[0].write(buildMessage(mguClient.TYPES.READY, buildReady()));
    await waitFor(function () { return unavailable.length >= 1; }, 1000);
    assert.strictEqual(unavailable[0].code, 'mgu_unavailable');
    assert.strictEqual(unavailable[0].reason, 'missing_x_ready');
    assert.strictEqual(client.snapshot().ready, false);
    await waitFor(function () { return server.state.closed[0] === true; }, 1000);
    client.close();
    server.server.close();
}

async function testReconnectResendsAllState(tmpDir) {
    const sock = path.join(tmpDir, 'render-reconnect.sock');
    const server = await startServer(sock);
    const scheduler = createScheduler();
    const client = createClient(sock, scheduler);
    client.configure({ x: 100, y: 200, w: 640, h: 240, radius: 8 });
    client.show();
    client.connect();
    await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
    server.state.sockets[0].write(buildMessage(mguClient.TYPES.X_READY, buildXReady()));
    server.state.sockets[0].write(buildMessage(mguClient.TYPES.READY, buildReady()));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);
    await waitFor(function () {
        return messagesOf(server.state, 0, mguClient.TYPES.SHOW).length === 1;
    }, 1000);

    server.state.sockets[0].destroy();
    await waitFor(function () { return scheduler.timeouts().length === 1; }, 1000);
    scheduler.timeouts()[0].fn();
    await waitFor(function () { return server.state.sockets.length === 2; }, 1000);
    server.state.sockets[1].write(buildMessage(mguClient.TYPES.X_READY, buildXReady()));
    server.state.sockets[1].write(buildMessage(mguClient.TYPES.READY, buildReady()));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);
    await waitFor(function () {
        return messagesOf(server.state, 1, mguClient.TYPES.X_MODE).length === 1 &&
            messagesOf(server.state, 1, mguClient.TYPES.PLACE).length === 1 &&
            messagesOf(server.state, 1, mguClient.TYPES.VIDEO).length === 1 &&
            messagesOf(server.state, 1, mguClient.TYPES.FRAME).length === 1 &&
            messagesOf(server.state, 1, mguClient.TYPES.SHOW).length === 1;
    }, 1000);
    const resent = server.state.messages
        .filter(function (m) { return m.socket === 1 && m.type !== mguClient.TYPES.HELLO && m.type !== mguClient.TYPES.X_GRAB; })
        .map(function (m) { return m.type; });
    assert.deepStrictEqual(resent, [
        mguClient.TYPES.X_MODE, mguClient.TYPES.PLACE, mguClient.TYPES.VIDEO,
        mguClient.TYPES.FRAME, mguClient.TYPES.SHOW
    ]);
    client.close();
    server.server.close();
}

async function testIgnoresStaleSocketEvents() {
    const scheduler = createScheduler();
    const sockets = [];
    const client = mguClient.createMguClient({
        appId: 'sideview_dual',
        videoId: 1,
        videoPath: '/dev/shm/mgu-video-sideview-dual',
        socketPaths: ['/tmp/sideview-old.sock', '/tmp/sideview-new.sock'],
        retryMs: 100000,
        grabIntervalMs: 500,
        setInterval: scheduler.setInterval,
        clearInterval: scheduler.clearInterval,
        setTimeout: scheduler.setTimeout,
        clearTimeout: scheduler.clearTimeout,
        createConnection: function (socketPath) {
            const socket = createFakeSocket(socketPath);
            sockets.push(socket);
            return socket;
        }
    });
    const unavailable = [];
    const states = [];
    client.on('unavailable', function (event) { unavailable.push(event); });
    client.on('state', function (event) { states.push(event); });

    client.connect();
    assert.strictEqual(sockets.length, 1);
    const oldSocket = sockets[0];
    oldSocket.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
    oldSocket.emit('close');
    assert.strictEqual(sockets.length, 2);
    const currentSocket = sockets[1];
    assert.strictEqual(unavailable.length, 0);

    oldSocket.emit('connect');
    assert.strictEqual(oldSocket.writes.length, 0, 'stale connect must not send HELLO');
    oldSocket.emit('data', Buffer.from([1, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0]));
    assert.strictEqual(currentSocket.destroyed, false, 'stale data must not destroy the current socket');
    assert.strictEqual(client.snapshot().ready, false);

    currentSocket.emit('connect');
    assert.strictEqual(currentSocket.writes.length, 1);
    currentSocket.emit('data', buildMessage(mguClient.TYPES.X_READY, buildXReady()));
    currentSocket.emit('data', buildMessage(mguClient.TYPES.READY, buildReady()));
    assert.strictEqual(client.snapshot().ready, true);
    assert.strictEqual(scheduler.repeats().length, 1);

    oldSocket.emit('data', buildMessage(mguClient.TYPES.X_STATE, Buffer.from([
        1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0
    ])));
    assert.strictEqual(states.length, 0, 'stale state data must be ignored');
    oldSocket.emit('error', Object.assign(new Error('late reset'), { code: 'ECONNRESET' }));
    oldSocket.emit('close');
    assert.strictEqual(client.snapshot().ready, true);
    assert.strictEqual(scheduler.repeats().length, 1);
    assert.strictEqual(scheduler.timeouts().length, 0);
    assert.strictEqual(unavailable.length, 0);

    client.close();
    assert.strictEqual(currentSocket.ended, true);
}

async function run() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-mgu-'));
    try {
        await testHandshakeFramingAndKeepalive(tmpDir);
        await testRejectsReadyWithoutXReady(tmpDir);
        await testReconnectResendsAllState(tmpDir);
        await testIgnoresStaleSocketEvents();
    } finally {
        fs.readdirSync(tmpDir).forEach(function (name) {
            try { fs.unlinkSync(path.join(tmpDir, name)); } catch (err) { /* ignore */ }
        });
        try { fs.rmdirSync(tmpDir); } catch (err) { /* ignore */ }
    }
}

module.exports = { run };
