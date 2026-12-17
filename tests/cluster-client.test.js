'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const clusterClient = require('../bridge/cluster-client');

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

function encodeJson(obj) {
    return clusterClient.buildMessage(
        clusterClient.TYPES.JSON,
        Buffer.from(JSON.stringify(obj), 'utf8')
    );
}

function startServer(socketPath) {
    const state = { sockets: [], messages: [], closed: [] };
    const server = net.createServer(function (socket) {
        const index = state.sockets.length;
        state.sockets.push(socket);
        state.closed.push(false);
        let buf = Buffer.alloc(0);
        socket.on('data', function (chunk) {
            buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
            while (buf.length >= 5) {
                const len = buf.readUInt32LE(0);
                if (len < 1) break;
                if (buf.length < 4 + len) break;
                const type = buf[4];
                const body = buf.slice(5, 4 + len);
                let json = null;
                if (type === clusterClient.TYPES.JSON) {
                    json = JSON.parse(body.toString('utf8'));
                }
                state.messages.push({
                    socket: index,
                    type: type,
                    len: len,
                    body: body,
                    json: json
                });
                buf = buf.slice(4 + len);
            }
        });
        socket.on('close', function () { state.closed[index] = true; });
        socket.on('error', function () {});
    });
    return new Promise(function (resolve) {
        server.listen(socketPath, function () { resolve({ server: server, state: state }); });
    });
}

function messagesOf(state, socketIndex, predicate) {
    return state.messages.filter(function (message) {
        return message.socket === socketIndex && predicate(message);
    });
}

function jsonOf(state, socketIndex, op) {
    return messagesOf(state, socketIndex, function (message) {
        return message.type === clusterClient.TYPES.JSON && message.json && message.json.op === op;
    }).map(function (message) { return message.json; });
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

function createClient(socketPath, extra) {
    return clusterClient.createClusterClient(Object.assign({
        app: 'sideview-dual',
        socketPath: socketPath,
        backoffMs: [20],
        geometry: { x: 544, y: 36, w: 544, h: 204 }
    }, extra || {}));
}

async function testHandshakeLayerAndFrame(tmpDir) {
    const sock = path.join(tmpDir, 'cluster.sock');
    const server = await startServer(sock);
    const client = createClient(sock, { backoffMs: [100000] });
    const unavailable = [];
    const sent = [];
    client.on('unavailable', function (event) { unavailable.push(event); });
    client.on('frame_sent', function (event) { sent.push(event); });

    client.configure({ x: 544, y: 36, w: 544, h: 204 });
    client.show();
    client.connect();

    await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
    const s = server.state.sockets[0];
    await waitFor(function () { return server.state.messages.length >= 1; }, 1000);

    const helloMessage = server.state.messages[0];
    assert.strictEqual(helloMessage.type, clusterClient.TYPES.JSON);
    assert.strictEqual(helloMessage.len, helloMessage.body.length + 1);
    assert.strictEqual(
        helloMessage.body.toString('utf8'),
        '{"op":"hello","app":"sideview-dual","proto":1}'
    );

    s.write(encodeJson({
        ev: 'hello',
        proto: 1,
        backend: 'id7',
        targets: 'map:1088x480,panel:1920x720,hud:800x480',
        repeat: 0
    }));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);

    await waitFor(function () { return jsonOf(server.state, 0, 'layer').length === 1; }, 1000);
    const layer = jsonOf(server.state, 0, 'layer')[0];
    assert.deepStrictEqual(layer, {
        op: 'layer',
        ref: 1,
        target: 'map',
        kind: 'video',
        'class': 'overlay',
        z: 0,
        x: 544,
        y: 36,
        w: 544,
        h: 204,
        vw: 1088,
        vh: 408,
        fps: 8,
        stall_ms: 500,
        exclusive: 0,
        contend: 0,
        guide_hold: 0
    });
    assert.strictEqual(Object.prototype.hasOwnProperty.call(layer, 'klass'), false);
    assert.deepStrictEqual(jsonOf(server.state, 0, 'set'), [
        { op: 'set', ref: 1, visible: 0 }
    ]);
    assert.strictEqual(client.snapshot().waitingFreshFrame, true);
    assert.strictEqual(messagesOf(server.state, 0, function (m) {
        return m.type === clusterClient.TYPES.FRAME;
    }).length, 0);

    const atlas = Buffer.alloc(clusterClient.FRAME_BYTES);
    for (let i = 0; i < atlas.length; i += 1) atlas[i] = i & 0xff;
    assert.strictEqual(client.sendFrame(atlas, 0x100000005), true);

    await waitFor(function () {
        return messagesOf(server.state, 0, function (m) {
            return m.type === clusterClient.TYPES.FRAME;
        }).length === 1;
    }, 1000);

    const frameMessage = messagesOf(server.state, 0, function (m) {
        return m.type === clusterClient.TYPES.FRAME;
    })[0];
    assert.strictEqual(frameMessage.len, 665871);
    assert.strictEqual(4 + frameMessage.len, 665875);
    assert.strictEqual(frameMessage.body.readUInt32LE(0), 1);
    assert.strictEqual(frameMessage.body.readUInt32LE(4), 5);
    assert.strictEqual(frameMessage.body.readUInt32LE(8), 1);
    assert.strictEqual(frameMessage.body.readUInt16LE(12), 0);
    assert(frameMessage.body.slice(14).equals(atlas));
    assert.strictEqual(sent.length, 1);
    assert.deepStrictEqual(sent[0], { frameId: 0x100000005 });

    await waitFor(function () { return jsonOf(server.state, 0, 'set').length === 2; }, 1000);
    assert.deepStrictEqual(jsonOf(server.state, 0, 'set')[1], {
        op: 'set',
        ref: 1,
        visible: 1
    });
    assert.strictEqual(client.snapshot().layerVisible, true);
    assert.strictEqual(client.snapshot().waitingFreshFrame, false);
    assert.strictEqual(unavailable.length, 0);

    client.hide();
    await waitFor(function () { return jsonOf(server.state, 0, 'set').length === 3; }, 1000);
    assert.deepStrictEqual(jsonOf(server.state, 0, 'set')[2], {
        op: 'set',
        ref: 1,
        visible: 0
    });
    assert.strictEqual(client.snapshot().visible, false);
    assert.strictEqual(client.snapshot().layerVisible, false);

    client.close();
    server.server.close();
}

async function testReconnectWaitsForFreshFrame(tmpDir) {
    const sock = path.join(tmpDir, 'reconnect.sock');
    const server = await startServer(sock);
    const client = createClient(sock, { backoffMs: [20] });
    client.configure({ x: 544, y: 36, w: 544, h: 204 });
    client.show();
    client.connect();

    await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
    server.state.sockets[0].write(encodeJson({
        ev: 'hello', proto: 1, backend: 'id7', targets: 'map:1088x480', repeat: 0
    }));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);

    const firstAtlas = Buffer.alloc(clusterClient.FRAME_BYTES, 0x11);
    assert.strictEqual(client.sendFrame(firstAtlas, 1), true);
    await waitFor(function () {
        return messagesOf(server.state, 0, function (m) {
            return m.type === clusterClient.TYPES.FRAME;
        }).length === 1;
    }, 1000);

    server.state.sockets[0].destroy();
    await waitFor(function () { return server.state.sockets.length === 2; }, 1500);
    await waitFor(function () { return client.snapshot().ready === false; }, 1000);

    server.state.sockets[1].write(encodeJson({
        ev: 'hello', proto: 1, backend: 'id7', targets: 'map:1088x480', repeat: 0
    }));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);

    assert.strictEqual(messagesOf(server.state, 1, function (m) {
        return m.type === clusterClient.TYPES.FRAME;
    }).length, 0);
    assert.strictEqual(client.snapshot().waitingFreshFrame, true);
    assert.strictEqual(client.snapshot().layerVisible, false);

    client.show({ x: 560, y: 40, w: 520, h: 195 });
    await waitFor(function () { return jsonOf(server.state, 1, 'layer').length === 2; }, 1000);
    const latestLayer = jsonOf(server.state, 1, 'layer')[1];
    assert.strictEqual(latestLayer.x, 560);
    assert.strictEqual(latestLayer.y, 40);
    assert.strictEqual(latestLayer.w, 520);
    assert.strictEqual(latestLayer.h, 195);
    assert.deepStrictEqual(jsonOf(server.state, 1, 'set'), [
        { op: 'set', ref: 1, visible: 0 },
        { op: 'set', ref: 1, visible: 0 }
    ]);
    assert.strictEqual(messagesOf(server.state, 1, function (m) {
        return m.type === clusterClient.TYPES.FRAME;
    }).length, 0);

    const secondAtlas = Buffer.alloc(clusterClient.FRAME_BYTES, 0x22);
    assert.strictEqual(client.sendFrame(secondAtlas, 2), true);
    await waitFor(function () {
        return messagesOf(server.state, 1, function (m) {
            return m.type === clusterClient.TYPES.FRAME;
        }).length === 1 && jsonOf(server.state, 1, 'set').length === 3;
    }, 1000);
    const frame = messagesOf(server.state, 1, function (m) {
        return m.type === clusterClient.TYPES.FRAME;
    })[0];
    assert(frame.body.slice(14).equals(secondAtlas));
    assert.deepStrictEqual(jsonOf(server.state, 1, 'set')[2], {
        op: 'set', ref: 1, visible: 1
    });

    client.close();
    server.server.close();
}

async function testErrorMappingAndCleanup(tmpDir) {
    const sock = path.join(tmpDir, 'error.sock');
    const server = await startServer(sock);
    const client = createClient(sock, { backoffMs: [100000] });
    const unavailable = [];
    const refused = [];
    client.on('unavailable', function (event) { unavailable.push(event); });
    client.on('refused', function (event) { refused.push(event); });
    client.show();
    client.connect();

    await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
    server.state.sockets[0].write(encodeJson({
        ev: 'hello', proto: 1, backend: 'id7', targets: 'map:1088x480', repeat: 0
    }));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);

    server.state.sockets[0].write(encodeJson({
        ev: 'error',
        op: 'layer',
        ref: 1,
        reason: 'too many video buffers on the display',
        line: 7
    }));
    await waitFor(function () { return unavailable.length === 1; }, 1000);
    assert.deepStrictEqual(unavailable[0], {
        code: 'cluster_no_slot',
        op: 'layer',
        ref: 1,
        reason: 'too many video buffers on the display',
        line: 7
    });
    assert.deepStrictEqual(refused[0], {
        op: 'layer',
        ref: 1,
        reason: 'too many video buffers on the display',
        line: 7
    });
    assert.strictEqual(client.snapshot().ready, true);

    assert.throws(function () {
        client.sendFrame(Buffer.alloc(10), 3);
    }, /invalid atlas buffer size/);

    client.close();
    await waitFor(function () { return server.state.closed[0] === true; }, 1000);
    server.server.close();
}

async function run() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-cluster-'));
    try {
        await testHandshakeLayerAndFrame(tmpDir);
        await testReconnectWaitsForFreshFrame(tmpDir);
        await testErrorMappingAndCleanup(tmpDir);
        assert.strictEqual(clusterClient.MAX_MESSAGE_BYTES, 5529664);
        assert.strictEqual(clusterClient.FRAME_BYTES, 665856);
        assert.throws(function () {
            clusterClient.buildMessage(clusterClient.TYPES.JSON, Buffer.alloc(clusterClient.MAX_MESSAGE_BYTES));
        }, /message too large/);
    } finally {
        removeDir(tmpDir);
    }
}

module.exports = { run };
