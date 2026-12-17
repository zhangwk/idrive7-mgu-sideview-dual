'use strict';
const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const control = require('../app/package/javascript/control-client');

function createFakeSocket() {
    const socket = new EventEmitter();
    socket.writes = [];
    socket.destroyed = false;
    socket.write = function (data) {
        socket.writes.push(String(data));
        return true;
    };
    socket.destroy = function () {
        if (socket.destroyed) return;
        socket.destroyed = true;
        socket.emit('close');
    };
    return socket;
}

function createScheduler() {
    let nextId = 1;
    const timers = {};
    return {
        setTimeout: function (fn, ms) {
            const id = nextId++;
            timers[id] = { fn: fn, ms: ms, active: true };
            return id;
        },
        clearTimeout: function (id) {
            if (timers[id]) timers[id].active = false;
        },
        run: function (id) {
            const timer = timers[id];
            if (!timer || !timer.active) throw new Error('timer is not active: ' + id);
            timer.active = false;
            timer.fn();
        },
        active: function () {
            return Object.keys(timers).filter(function (id) {
                return timers[id].active;
            }).map(function (id) {
                return { id: Number(id), ms: timers[id].ms, fn: timers[id].fn };
            });
        }
    };
}

async function expectReject(promise, code) {
    let error = null;
    try {
        await promise;
    } catch (err) {
        error = err;
    }
    assert.ok(error, 'expected rejection ' + code);
    assert.strictEqual(error.code, code);
    return error;
}

module.exports = async function run() {
    const sockets = [];
    const scheduler = createScheduler();
    const client = control.createControlClient({
        socketPath: '/tmp/sideview-test.sock',
        createConnection: function () {
            const socket = createFakeSocket();
            sockets.push(socket);
            return socket;
        },
        setTimeout: scheduler.setTimeout,
        clearTimeout: scheduler.clearTimeout,
        requestTimeoutMs: 5000,
        reconnectMs: 500
    });

    const events = [];
    client.on('ready', function (info) { events.push(['ready', info]); });
    client.on('unavailable', function (info) { events.push(['unavailable', info]); });
    client.on('event', function (message) { events.push(['event', message]); });

    await expectReject(client.status(), 'control_unavailable');
    assert.strictEqual(sockets.length, 0);

    client.start();
    assert.strictEqual(sockets.length, 1);
    sockets[0].emit('connect');
    assert.strictEqual(events[0][0], 'ready');
    assert.strictEqual(events[0][1].socketPath, '/tmp/sideview-test.sock');

    const first = client.status();
    const second = client.show(3);
    assert.strictEqual(sockets[0].writes.length, 1);
    assert.deepStrictEqual(JSON.parse(sockets[0].writes[0]), { cmd: 'status' });

    sockets[0].emit('data', Buffer.from('{"ok":true,"sta'));
    sockets[0].emit('data', Buffer.from('tus":{"visible":false}}\n'));
    assert.deepStrictEqual(await first, { visible: false });
    assert.strictEqual(sockets[0].writes.length, 2);
    assert.deepStrictEqual(JSON.parse(sockets[0].writes[1]), { cmd: 'show', perspective: 3 });

    sockets[0].emit('data', Buffer.from(
        '{"ok":true,"status":{"visible":true}}\n' +
        '{"event":"frame_stale","code":"frame_stale"}\n'
    ));
    assert.deepStrictEqual(await second, { visible: true });
    assert.strictEqual(events[events.length - 1][0], 'event');
    assert.strictEqual(events[events.length - 1][1].code, 'frame_stale');

    const failed = client.hide();
    sockets[0].emit('data', Buffer.from(
        '{"ok":false,"error":"not_ready","message":"bridge not ready"}\n'
    ));
    const failedError = await expectReject(failed, 'not_ready');
    assert.strictEqual(failedError.message, 'bridge not ready');

    const inFlight = client.status();
    const queued = client.show(4);
    const unavailableBefore = events.filter(function (item) {
        return item[0] === 'unavailable';
    }).length;
    const socketError = new Error('connection reset');
    socketError.code = 'ECONNRESET';
    sockets[0].emit('error', socketError);
    sockets[0].emit('close');
    const firstDown = await expectReject(inFlight, 'control_unavailable');
    const secondDown = await expectReject(queued, 'control_unavailable');
    assert.strictEqual(firstDown.message, 'ECONNRESET');
    assert.strictEqual(secondDown.message, 'ECONNRESET');
    const unavailableAfter = events.filter(function (item) {
        return item[0] === 'unavailable';
    }).length;
    assert.strictEqual(unavailableAfter, unavailableBefore + 1);
    assert.strictEqual(client.snapshot().connected, false);
    assert.strictEqual(client.snapshot().reconnects, 1);
    assert.strictEqual(client.snapshot().queued, 0);

    const reconnectTimers = scheduler.active().filter(function (timer) {
        return timer.ms === 500;
    });
    assert.strictEqual(reconnectTimers.length, 1);
    scheduler.run(reconnectTimers[0].id);
    assert.strictEqual(sockets.length, 2);
    sockets[1].emit('connect');
    assert.strictEqual(client.snapshot().connected, true);
    assert.strictEqual(client.snapshot().reconnects, 1);
    assert.strictEqual(events[events.length - 1][0], 'ready');

    const timedOut = client.status();
    const requestTimers = scheduler.active().filter(function (timer) {
        return timer.ms === 5000;
    });
    assert.strictEqual(requestTimers.length, 1);
    scheduler.run(requestTimers[0].id);
    await expectReject(timedOut, 'control_timeout');
    assert.strictEqual(sockets[1].destroyed, true);
    assert.strictEqual(client.snapshot().connected, false);

    const reconnectAfterTimeout = scheduler.active().filter(function (timer) {
        return timer.ms === 500;
    });
    assert.strictEqual(reconnectAfterTimeout.length, 1);
    scheduler.run(reconnectAfterTimeout[0].id);
    assert.strictEqual(sockets.length, 3);
    sockets[2].emit('connect');

    const queuedBeforeClose = client.status();
    const queuedBehind = client.hide();
    client.close();
    await expectReject(queuedBeforeClose, 'control_client_closed');
    await expectReject(queuedBehind, 'control_client_closed');
    await expectReject(client.status(), 'control_client_closed');
    assert.strictEqual(sockets[2].destroyed, true);
    assert.strictEqual(client.snapshot().closed, true);
};
