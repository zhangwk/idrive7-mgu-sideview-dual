'use strict';
const assert = require('assert');
const { createIndicatorStateMachine } = require('../app/package/javascript/indicators');
const { createController } = require('../app/package/javascript/controller');

function createFakeCamera(options) {
    const opts = options || {};
    let state = 'DETACHED';
    let failPrewarm = opts.failPrewarm || 0;
    const calls = [];
    return {
        calls: calls,
        setFailPrewarm: function (count) { failPrewarm = count; },
        prewarm: async function () {
            calls.push(['prewarm', state]);
            if (failPrewarm > 0) {
                failPrewarm -= 1;
                const err = new Error('camera unavailable');
                err.code = 'camera_unavailable';
                throw err;
            }
            state = 'PREWARM';
            return 7;
        },
        activate: async function (perspective) {
            calls.push(['activate', perspective]);
            state = 'ACTIVE';
        },
        standby: async function (perspective) {
            calls.push(['standby', perspective]);
            state = 'PREWARM';
        },
        release: async function () {
            calls.push(['release', state]);
            state = 'DETACHED';
        },
        isWarm: function () { return true; },
        snapshot: function () { return { state: state }; }
    };
}

function createFakeDisplay(options) {
    const opts = options || {};
    let failShow = opts.failShow || 0;
    const calls = [];
    return {
        calls: calls,
        setFailShow: function (count) { failShow = count; },
        configure: async function (config) {
            calls.push(['configure', JSON.parse(JSON.stringify(config))]);
            return { ok: true };
        },
        show: async function (perspective) {
            calls.push(['show', perspective]);
            if (failShow > 0) {
                failShow -= 1;
                const err = new Error('mgu unavailable');
                err.code = 'mgu_unavailable';
                throw err;
            }
            return { ok: true };
        },
        hide: async function () {
            calls.push(['hide']);
            return { ok: true };
        }
    };
}

function makeController(camera, display, initialNow, options) {
    const opts = options || {};
    let clock = initialNow || 1000;
    const controller = createController({
        camera: camera,
        display: display,
        indicator: createIndicatorStateMachine({ holdMs: opts.holdMs || 900 }),
        now: function () { return clock; },
        config: {
            mgu: { enabled: true, x: 640, y: 432, w: 640, h: 240, radius: 16 },
            cluster: { enabled: true, x: 544, y: 36, w: 544, h: 204 },
            prewarmAttach: opts.prewarmAttach !== false
        }
    });
    return {
        controller: controller,
        setNow: function (value) { clock = value; }
    };
}

module.exports = async function run() {
    const camera = createFakeCamera();
    const display = createFakeDisplay();
    const harness = makeController(camera, display, 1000);
    const c = harness.controller;

    let snap = await c.updateIndicators({ controlIndicateDirection: 1 }, null, 1000);
    assert.strictEqual(snap.state, 'ACTIVE');
    assert.strictEqual(snap.perspective, 3);
    assert.deepStrictEqual(display.calls.filter(function (x) { return x[0] === 'show'; }), [['show', 3]]);

    snap = await c.updateIndicators({ controlIndicateDirection: 2 }, null, 1100);
    assert.strictEqual(snap.perspective, 4);
    assert.strictEqual(display.calls[display.calls.length - 1][0], 'show');
    assert.strictEqual(display.calls[display.calls.length - 1][1], 4);

    snap = await c.updateIndicators({ controlIndicateDirection: 8 }, null, 1200);
    assert.strictEqual(snap.state, 'PREWARM');
    assert.strictEqual(snap.perspective, null);
    assert.ok(camera.calls.some(function (x) { return x[0] === 'standby' && x[1] === 4; }));
    assert.strictEqual(display.calls[display.calls.length - 1][0], 'hide');

    snap = await c.setContext({ parkingActive: true });
    assert.strictEqual(snap.state, 'YIELD');
    assert.strictEqual(snap.reason, 'parking_active');
    assert.ok(camera.calls.some(function (x) { return x[0] === 'release'; }));

    snap = await c.updateIndicators({ controlIndicateDirection: 1 }, null, 1300);
    assert.strictEqual(snap.state, 'YIELD');

    snap = await c.setContext({ parkingActive: false });
    assert.strictEqual(snap.state, 'ACTIVE');
    assert.strictEqual(snap.perspective, 3);

    snap = await c.setContext({ conflict: true });
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.error, 'turnview_conflict');

    snap = await c.setConfig({
        mgu: { enabled: false, x: 640, y: 432, w: 640, h: 240, radius: 16 },
        cluster: { enabled: false, x: 544, y: 36, w: 544, h: 204 },
        prewarmAttach: true
    });
    assert.strictEqual(snap.state, 'DISABLED');
    const lastConfigure = display.calls.filter(function (x) { return x[0] === 'configure'; }).pop();
    assert.strictEqual(lastConfigure[1].mgu.enabled, false);
    assert.strictEqual(lastConfigure[1].cluster.enabled, false);

    const camera2 = createFakeCamera({ failPrewarm: 1 });
    const display2 = createFakeDisplay();
    const harness2 = makeController(camera2, display2, 1000, { holdMs: 60000 });
    snap = await harness2.controller.updateIndicators({ controlIndicateDirection: 1 }, null, 1000);
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.error, 'camera_unavailable');
    assert.strictEqual(snap.retryAt, 2000);
    const prewarmBefore = camera2.calls.filter(function (x) { return x[0] === 'prewarm'; }).length;
    snap = await harness2.controller.tick(1999);
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(camera2.calls.filter(function (x) { return x[0] === 'prewarm'; }).length, prewarmBefore);
    snap = await harness2.controller.tick(2000);
    assert.strictEqual(snap.state, 'ACTIVE');

    const camera3 = createFakeCamera();
    const display3 = createFakeDisplay({ failShow: 4 });
    const harness3 = makeController(camera3, display3, 1000, { holdMs: 60000 });
    snap = await harness3.controller.updateIndicators({ controlIndicateDirection: 1 }, null, 1000);
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.retryAt, 2000);
    snap = await harness3.controller.tick(2000);
    assert.strictEqual(snap.retryAt, 4000);
    snap = await harness3.controller.tick(4000);
    assert.strictEqual(snap.retryAt, 8000);
    snap = await harness3.controller.tick(8000);
    assert.strictEqual(snap.retryAt, 18000);
    snap = await harness3.controller.tick(18000);
    assert.strictEqual(snap.state, 'ACTIVE');

    const camera4 = createFakeCamera();
    const display4 = createFakeDisplay();
    const harness4 = makeController(camera4, display4, 1000, { prewarmAttach: true });
    snap = await harness4.controller.tick(1000);
    assert.strictEqual(snap.state, 'PREWARM');
    assert.strictEqual(snap.perspective, null);
    assert.ok(camera4.calls.some(function (x) { return x[0] === 'prewarm'; }));
    assert.ok(display4.calls.some(function (x) { return x[0] === 'hide'; }));
    assert.strictEqual(display4.calls.some(function (x) { return x[0] === 'show'; }), false);

    const camera5 = createFakeCamera();
    const display5 = createFakeDisplay();
    const harness5 = makeController(camera5, display5, 1000, { prewarmAttach: false });
    snap = await harness5.controller.tick(1000);
    assert.strictEqual(snap.state, 'PREWARM');
    assert.strictEqual(snap.perspective, null);
    assert.strictEqual(camera5.calls.some(function (x) { return x[0] === 'prewarm'; }), false);
    assert.strictEqual(camera5.snapshot().state, 'DETACHED');
    assert.ok(display5.calls.some(function (x) { return x[0] === 'hide'; }));
    snap = await harness5.controller.updateIndicators({ controlIndicateDirection: 1 }, null, 1100);
    assert.strictEqual(snap.state, 'ACTIVE');
    snap = await harness5.controller.updateIndicators({ controlIndicateDirection: 8 }, null, 1200);
    assert.strictEqual(snap.state, 'PREWARM');
    assert.strictEqual(camera5.snapshot().state, 'DETACHED');

    await harness3.controller.stop();
    assert.strictEqual(harness3.controller.snapshot().state, 'DISABLED');
};
