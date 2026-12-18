'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCookieStore } = require('../app/package/javascript/cookie-store');
const { createCameraAdapter, CameraError } = require('../app/package/javascript/camera-adapter');
const { createCameraSession } = require('../app/package/javascript/camera-session');
const { createIndicatorAdapter } = require('../app/package/javascript/indicator-adapter');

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

function fakeAdapter() {
    const calls = [];
    return {
        calls: calls,
        attachCalls: 0,
        attach: function () {
            calls.push(['attach']);
            this.attachCalls += 1;
            return Promise.resolve(7);
        },
        changeState: function (cookie, desired) {
            calls.push(['changeState', cookie, desired]);
            return Promise.resolve();
        },
        detach: function (cookie) {
            calls.push(['detach', cookie]);
            return Promise.resolve();
        }
    };
}

module.exports = async function run() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-cookie-'));
    const store = createCookieStore({ dataDir: dir });
    store.save(42);
    assert.strictEqual(store.load(), 42);
    assert.throws(function () { store.save(-1); }, function (e) { return e.code === 'invalid_cookie'; });
    assert.throws(function () { store.save(1.5); }, function (e) { return e.code === 'invalid_cookie'; });
    fs.writeFileSync(store.file, '{bad', 'utf8');
    assert.strictEqual(store.load(), null);
    assert.deepStrictEqual(fs.readdirSync(dir).filter(function (n) { return n.indexOf('.tmp-') >= 0; }), []);

    const adapter = fakeAdapter();
    let now = 1000;
    const session = createCameraSession({ adapter: adapter, cookieStore: store, warmupMs: 10000, now: function () { return now; } });
    await session.prewarm();
    assert.strictEqual(adapter.calls[0][0], 'attach');
    assert.strictEqual(store.load(), 7);
    assert.strictEqual(session.snapshot().state, 'PREWARM');
    assert.strictEqual(session.isWarm(), false);
    await expectReject(session.activate(3), 'not_warm');
    now = 11000;
    assert.strictEqual(session.isWarm(), true);
    await session.activate(3);
    assert.strictEqual(session.snapshot().state, 'ACTIVE');
    assert.deepStrictEqual(adapter.calls[1], ['changeState', 7, {
        application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: 3
    }]);
    await session.yield();
    assert.deepStrictEqual(adapter.calls[2], ['changeState', 7, {
        application: 'DR_STANDBY', mode: 'MODE_MOSAIK', perspective: 3
    }]);
    assert.deepStrictEqual(adapter.calls[3], ['detach', 7]);
    assert.strictEqual(session.snapshot().state, 'DETACHED');
    assert.strictEqual(store.load(), null);

    const prewarmOnly = fakeAdapter();
    const session2 = createCameraSession({ adapter: prewarmOnly, cookieStore: store, warmupMs: 10, now: function () { return 5000; } });
    await session2.prewarm();
    await session2.yield();
    assert.strictEqual(prewarmOnly.calls.some(function (c) { return c[0] === 'changeState'; }), false);
    assert.strictEqual(prewarmOnly.calls[1][0], 'detach');

    const attachRetryAdapter = fakeAdapter();
    let attachFails = 1;
    attachRetryAdapter.attach = function () {
        attachRetryAdapter.calls.push(['attach']);
        attachRetryAdapter.attachCalls += 1;
        if (attachFails > 0) {
            attachFails -= 1;
            return Promise.reject(new CameraError('camera_timeout', 'attach timed out'));
        }
        return Promise.resolve(7);
    };
    const sessionAttachRetry = createCameraSession({
        adapter: attachRetryAdapter,
        cookieStore: store,
        warmupMs: 0,
        now: function () { return 6000; }
    });
    await expectReject(sessionAttachRetry.prewarm(), 'camera_timeout');
    assert.strictEqual(sessionAttachRetry.snapshot().state, 'DETACHED');
    assert.strictEqual(sessionAttachRetry.snapshot().cookie, null);
    assert.strictEqual(sessionAttachRetry.snapshot().reason, 'camera_timeout');
    await sessionAttachRetry.prewarm();
    assert.strictEqual(sessionAttachRetry.snapshot().state, 'PREWARM');
    assert.strictEqual(attachRetryAdapter.attachCalls, 2);
    assert.strictEqual(store.load(), 7);
    await sessionAttachRetry.yield();

    store.save(55);
    const staleAdapter = fakeAdapter();
    let staleDetachFails = 1;
    staleAdapter.detach = function (cookie) {
        staleAdapter.calls.push(['detach', cookie]);
        if (staleDetachFails > 0) {
            staleDetachFails -= 1;
            return Promise.reject(new CameraError('camera_timeout', 'detach timed out'));
        }
        return Promise.resolve();
    };
    const session3 = createCameraSession({ adapter: staleAdapter, cookieStore: store, now: function () { return 2000; } });
    await expectReject(session3.prewarm(), 'camera_timeout');
    assert.strictEqual(staleAdapter.attachCalls, 0);
    assert.strictEqual(session3.snapshot().state, 'UNCERTAIN');
    await session3.prewarm();
    assert.strictEqual(staleAdapter.attachCalls, 1);
    assert.strictEqual(session3.snapshot().state, 'PREWARM');
    assert.strictEqual(store.load(), 7);

    store.clear();
    const timeoutAdapter = fakeAdapter();
    timeoutAdapter.changeState = function (cookie, desired) {
        timeoutAdapter.calls.push(['changeState', cookie, desired]);
        return Promise.reject(new CameraError('camera_timeout', 'changeState timed out'));
    };
    const session4 = createCameraSession({ adapter: timeoutAdapter, cookieStore: store, warmupMs: 0, now: function () { return 3000; } });
    await session4.prewarm();
    await expectReject(session4.activate(4), 'camera_timeout');
    assert.strictEqual(session4.snapshot().state, 'DETACHED');
    assert.strictEqual(timeoutAdapter.calls[2][0], 'detach');

    const blockedAdapter = fakeAdapter();
    blockedAdapter.changeState = function () {
        return Promise.reject(new CameraError('camera_timeout', 'changeState timed out'));
    };
    blockedAdapter.detach = function () {
        return Promise.reject(new CameraError('camera_timeout', 'detach timed out'));
    };
    const session5 = createCameraSession({ adapter: blockedAdapter, cookieStore: store, warmupMs: 0, now: function () { return 4000; } });
    await session5.prewarm();
    await expectReject(session5.activate(3), 'camera_timeout');
    assert.strictEqual(session5.snapshot().state, 'UNCERTAIN');
    const attachCount = blockedAdapter.attachCalls;
    await expectReject(session5.prewarm(), 'camera_uncertain');
    assert.strictEqual(blockedAdapter.attachCalls, attachCount);

    const proxy = {
        clientAttach: function (arg) {
            assert.deepStrictEqual(arg, { type: 'CLIENT_INDIRECT' });
            return Promise.resolve({ cookie: 0xffffffff });
        },
        changeState: function (arg) {
            assert.strictEqual(arg.cookie, 0xffffffff);
            assert.deepStrictEqual(arg.desiredState, { application: 'DR_STANDBY' });
            return Promise.resolve();
        },
        clientDetach: function () { return Promise.resolve(); }
    };
    const direct = createCameraAdapter(proxy);
    assert.strictEqual(await direct.attach(), 0xffffffff);
    await direct.changeState(0xffffffff, { application: 'DR_STANDBY' });
    await direct.detach(0xffffffff);

    const subscriptions = [];
    const unsubscribed = [];
    const lightProxy = {
        StatusFunctionsIndicators: {
            subscribe: function (cb) { subscriptions.push(cb); return function () { unsubscribed.push(1); }; }
        },
        StatusFunctionsIndicators2: {
            subscribe: function (cb) { subscriptions.push(cb); return function () { unsubscribed.push(2); }; }
        }
    };
    const seen = [];
    const indicators = createIndicatorAdapter(lightProxy, function (s1, s2) {
        seen.push([s1, s2]);
    });
    indicators.start();
    subscriptions[0]({ controlIndicateDirection: 1 });
    subscriptions[1]({ activeFunctionIndicateDirection: 8 });
    assert.strictEqual(seen[seen.length - 1][0].controlIndicateDirection, 1);
    assert.strictEqual(seen[seen.length - 1][1].activeFunctionIndicateDirection, 8);
    indicators.stop();
    assert.strictEqual(unsubscribed.length, 2);
};
