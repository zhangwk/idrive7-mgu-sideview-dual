'use strict';
const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const { DEFAULT_CONFIG } = require('../app/package/javascript/config');
const { createDisplayCoordinator } = require('../bridge/display-coordinator');

function createFakeMgu() {
    const client = new EventEmitter();
    client.calls = [];
    client.ready = true;
    client.visible = false;
    client.connect = function () { client.calls.push(['connect']); return client; };
    client.configure = function (geometry) {
        client.calls.push(['configure', Object.assign({}, geometry)]);
        return client;
    };
    client.show = function (geometry) {
        client.calls.push(['show', geometry ? Object.assign({}, geometry) : null]);
        client.visible = true;
        return client;
    };
    client.hide = function () {
        client.calls.push(['hide']);
        client.visible = false;
        return client;
    };
    client.close = function () { client.calls.push(['close']); client.ready = false; };
    client.snapshot = function () { return { ready: client.ready, visible: client.visible }; };
    return client;
}

function createFakeCluster() {
    const client = new EventEmitter();
    client.calls = [];
    client.frames = [];
    client.ready = true;
    client.visible = false;
    client.connect = function () { client.calls.push(['connect']); return client; };
    client.configure = function (geometry) {
        client.calls.push(['configure', Object.assign({}, geometry)]);
        return client;
    };
    client.show = function (geometry) {
        client.calls.push(['show', geometry ? Object.assign({}, geometry) : null]);
        client.visible = true;
        return client;
    };
    client.hide = function () {
        client.calls.push(['hide']);
        client.visible = false;
        return client;
    };
    client.sendFrame = function (atlas, frameId) {
        client.frames.push({ atlas: atlas, frameId: frameId });
        return client.ready && client.visible;
    };
    client.close = function () { client.calls.push(['close']); client.ready = false; };
    client.snapshot = function () { return { ready: client.ready, visible: client.visible }; };
    return client;
}

function createFakeReceiver() {
    const client = new EventEmitter();
    client.calls = [];
    client.ready = true;
    client.start = function () {
        client.calls.push('start');
        client.ready = true;
        client.emit('ready', { receiver: client.snapshot() });
        return client;
    };
    client.stop = function () {
        client.calls.push('stop');
        client.ready = false;
        return client;
    };
    client.snapshot = function () { return { ready: client.ready, connected: client.ready }; };
    return client;
}

function createFakeReader() {
    return {
        current: { ok: false, reason: 'missing', sequence: 0, ageMs: 0, frame: null },
        closed: false,
        read: function () { return this.current; },
        close: function () { this.closed = true; }
    };
}

function countCalls(client, name) {
    return client.calls.filter(function (call) { return call[0] === name; }).length;
}

function makeCoordinator(extra) {
    const mgu = createFakeMgu();
    const cluster = createFakeCluster();
    const receiver = createFakeReceiver();
    const reader = createFakeReader();
    const coordinator = createDisplayCoordinator(Object.assign({
        config: DEFAULT_CONFIG,
        mgu: mgu,
        cluster: cluster,
        receiver: receiver,
        ringReader: reader,
        i420: {
            planarToAtlas: function (buffer) {
                return Buffer.concat([Buffer.from('atlas:'), buffer]);
            }
        },
        now: function () { return 1000; }
    }, extra || {}));
    return {
        coordinator: coordinator,
        mgu: mgu,
        cluster: cluster,
        receiver: receiver,
        reader: reader
    };
}

async function testFreshFrameGatingAndDirectionSwitch() {
    const h = makeCoordinator();
    const c = h.coordinator;
    c.start();
    assert.strictEqual(h.receiver.calls.indexOf('start') >= 0, true);

    h.reader.current = {
        ok: true, reason: null, sequence: 10, ageMs: 5, frame: Buffer.from('old')
    };
    c.show(3);
    assert.strictEqual(c.status().visible, true);
    assert.strictEqual(c.status().perspective, 3);
    assert.strictEqual(c.status().awaitingFreshFrame, true);
    assert.strictEqual(countCalls(h.mgu, 'hide') >= 1, true);
    assert.strictEqual(countCalls(h.cluster, 'hide') >= 1, true);
    assert.strictEqual(h.cluster.frames.length, 0);

    c.tick(1000);
    assert.strictEqual(countCalls(h.mgu, 'show'), 0);
    assert.strictEqual(h.cluster.frames.length, 0);

    h.reader.current = {
        ok: true, reason: null, sequence: 11, ageMs: 5, frame: Buffer.from('left')
    };
    c.tick(1100);
    assert.strictEqual(countCalls(h.mgu, 'show'), 1);
    assert.strictEqual(h.cluster.frames.length, 1);
    assert.strictEqual(h.cluster.frames[0].frameId, 11);
    assert(h.cluster.frames[0].atlas.equals(Buffer.from('atlas:left')));
    assert.strictEqual(c.status().awaitingFreshFrame, false);

    c.show(3);
    assert.strictEqual(countCalls(h.mgu, 'show'), 1);
    assert.strictEqual(h.cluster.frames.length, 1);

    c.show(4);
    assert.strictEqual(c.status().awaitingFreshFrame, true);
    c.tick(1200);
    assert.strictEqual(h.cluster.frames.length, 1);
    assert.strictEqual(countCalls(h.mgu, 'show'), 1);

    h.reader.current = {
        ok: true, reason: null, sequence: 12, ageMs: 5, frame: Buffer.from('right')
    };
    c.tick(1300);
    assert.strictEqual(countCalls(h.mgu, 'show'), 2);
    assert.strictEqual(h.cluster.frames.length, 2);
    assert.strictEqual(h.cluster.frames[1].frameId, 12);

    c.hide();
    const mguHides = countCalls(h.mgu, 'hide');
    const clusterHides = countCalls(h.cluster, 'hide');
    c.hide();
    assert.strictEqual(countCalls(h.mgu, 'hide'), mguHides);
    assert.strictEqual(countCalls(h.cluster, 'hide'), clusterHides);
    c.tick(1400);
    assert.strictEqual(h.cluster.frames.length, 2);
}

async function testFaultIsolationAndClusterReconnect() {
    const h = makeCoordinator();
    const c = h.coordinator;
    const events = [];
    c.on('event', function (event) { events.push(event); });
    c.start();
    h.reader.current = {
        ok: true, reason: null, sequence: 19, ageMs: 5, frame: Buffer.from('pre')
    };
    c.show(3);
    h.reader.current = {
        ok: true, reason: null, sequence: 20, ageMs: 5, frame: Buffer.from('a')
    };
    c.tick(1000);
    assert.strictEqual(h.cluster.frames.length, 1);
    assert.strictEqual(countCalls(h.mgu, 'show'), 1);

    const clusterHidesBeforeMguFault = countCalls(h.cluster, 'hide');
    h.mgu.ready = false;
    h.mgu.emit('unavailable', { code: 'mgu_unavailable', reason: 'socket_error' });
    assert.strictEqual(events[events.length - 1].event, 'mgu_unavailable');
    assert.strictEqual(countCalls(h.cluster, 'hide'), clusterHidesBeforeMguFault);

    h.reader.current = {
        ok: true, reason: null, sequence: 21, ageMs: 5, frame: Buffer.from('b')
    };
    c.tick(1100);
    assert.strictEqual(h.cluster.frames.length, 2);
    assert.strictEqual(countCalls(h.mgu, 'show'), 1);

    h.mgu.ready = true;
    h.mgu.emit('ready', { screen: { w: 1920, h: 720 } });
    assert.strictEqual(c.status().awaitingFreshFrame, true);
    c.tick(1150);
    assert.strictEqual(countCalls(h.mgu, 'show'), 1);
    assert.strictEqual(h.cluster.frames.length, 2);

    h.reader.current = {
        ok: true, reason: null, sequence: 22, ageMs: 5, frame: Buffer.from('c')
    };
    c.tick(1200);
    assert.strictEqual(countCalls(h.mgu, 'show'), 2);
    assert.strictEqual(h.cluster.frames.length, 3);

    const mguHidesBeforeClusterFault = countCalls(h.mgu, 'hide');
    h.cluster.ready = false;
    h.cluster.emit('unavailable', {
        code: 'cluster_no_slot',
        reason: 'too many video buffers on the display',
        op: 'layer',
        ref: 1,
        line: 2
    });
    assert.strictEqual(events[events.length - 1].event, 'cluster_no_slot');
    assert.strictEqual(countCalls(h.mgu, 'hide'), mguHidesBeforeClusterFault);

    h.reader.current = {
        ok: true, reason: null, sequence: 23, ageMs: 5, frame: Buffer.from('d')
    };
    c.tick(1250);
    assert.strictEqual(h.cluster.frames.length, 3);

    h.cluster.ready = true;
    h.cluster.emit('ready', { backend: 'id7', targets: 'map:1088x480' });
    assert.strictEqual(c.status().awaitingFreshFrame, true);
    c.tick(1300);
    assert.strictEqual(h.cluster.frames.length, 3);

    h.reader.current = {
        ok: true, reason: null, sequence: 24, ageMs: 5, frame: Buffer.from('e')
    };
    c.tick(1350);
    assert.strictEqual(h.cluster.frames.length, 4);
    assert.strictEqual(h.cluster.frames[3].frameId, 24);
    assert.strictEqual(countCalls(h.mgu, 'show'), 2);
}

async function testStaleRecoveryAndScreenSwitches() {
    const h = makeCoordinator();
    const c = h.coordinator;
    const events = [];
    c.on('event', function (event) { events.push(event); });
    c.start();
    h.reader.current = {
        ok: true, reason: null, sequence: 30, ageMs: 5, frame: Buffer.from('x')
    };
    c.show(3);
    c.tick(1000);

    h.reader.current = {
        ok: false, reason: 'stale', sequence: 30, ageMs: 600, frame: null
    };
    c.tick(1600);
    c.tick(1700);
    assert.strictEqual(events.filter(function (e) { return e.event === 'frame_stale'; }).length, 1);
    assert.strictEqual(c.status().visible, true);
    assert.strictEqual(c.status().awaitingFreshFrame, true);
    assert.strictEqual(countCalls(h.mgu, 'hide') >= 2, true);

    h.reader.current = {
        ok: true, reason: null, sequence: 31, ageMs: 5, frame: Buffer.from('y')
    };
    c.tick(1800);
    assert.strictEqual(events.filter(function (e) { return e.event === 'video_restored'; }).length, 1);
    assert.strictEqual(h.cluster.frames[h.cluster.frames.length - 1].frameId, 31);

    c.configure({ mgu: { enabled: false }, cluster: { enabled: false } });
    assert.strictEqual(h.receiver.calls[h.receiver.calls.length - 1], 'stop');
    assert.strictEqual(c.status().config.mgu.enabled, false);
    assert.strictEqual(c.status().config.cluster.enabled, false);
    assert.throws(function () { c.show(3); }, function (err) { return err.code === 'not_ready'; });
    assert.throws(function () { c.show(2); }, function (err) { return err.code === 'invalid_perspective'; });
    assert.throws(function () {
        c.configure({ mgu: { enabled: 'yes' } });
    }, function (err) { return err.code === 'invalid_config'; });

    c.configure({ mgu: { enabled: true } });
    assert.strictEqual(h.receiver.calls[h.receiver.calls.length - 1], 'start');
    assert.strictEqual(c.status().config.mgu.enabled, true);
    assert.strictEqual(c.status().config.cluster.enabled, false);

    c.stop();
    assert.strictEqual(h.reader.closed, true);
    assert.strictEqual(countCalls(h.mgu, 'close'), 1);
    assert.strictEqual(countCalls(h.cluster, 'close'), 1);
}

module.exports = async function run() {
    await testFreshFrameGatingAndDirectionSwitch();
    await testFaultIsolationAndClusterReconnect();
    await testStaleRecoveryAndScreenSwitches();
};
