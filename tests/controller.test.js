'use strict';
const assert = require('assert');
const { createIndicatorStateMachine } = require('../app/package/javascript/indicators');
const { createController } = require('../app/package/javascript/controller');

function createFakeCamera(options) {
    const opts = options || {};
    let state = 'DETACHED';
    let failPrewarm = opts.failPrewarm || 0;
    let failActivate = opts.failActivate || 0;
    let failRelease = opts.failRelease || 0;
    const calls = [];
    return {
        calls: calls,
        setFailPrewarm: function (count) { failPrewarm = count; },
        setFailRelease: function (count) { failRelease = count; },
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
            if (failActivate > 0) {
                failActivate -= 1;
                const err = new Error('camera activate unavailable');
                err.code = 'camera_unavailable';
                throw err;
            }
            state = 'ACTIVE';
        },
        standby: async function (perspective) {
            calls.push(['standby', perspective]);
            state = 'PREWARM';
        },
        release: async function () {
            calls.push(['release', state]);
            if (failRelease > 0) {
                failRelease -= 1;
                const err = new Error('camera release unavailable');
                err.code = 'camera_release_failed';
                throw err;
            }
            state = 'DETACHED';
        },
        isWarm: function () { return true; },
        snapshot: function () { return { state: state }; }
    };
}

function createFakeDisplay(options) {
    const opts = options || {};
    let failShow = opts.failShow || 0;
    let failConfigure = opts.failConfigure || 0;
    let failHide = opts.failHide || 0;
    const calls = [];
    return {
        calls: calls,
        setFailShow: function (count) { failShow = count; },
        setFailConfigure: function (count) { failConfigure = count; },
        setFailHide: function (count) { failHide = count; },
        configure: async function (config) {
            calls.push(['configure', JSON.parse(JSON.stringify(config))]);
            if (failConfigure > 0) {
                failConfigure -= 1;
                const err = new Error('display configure unavailable');
                err.code = 'display_configure_failed';
                throw err;
            }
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
            if (failHide > 0) {
                failHide -= 1;
                const err = new Error('display hide unavailable');
                err.code = 'display_hide_failed';
                throw err;
            }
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

    const factoryYieldCases = [
        { context: { parkingActive: true }, reason: 'parking_active' },
        { context: { reverseActive: true }, reason: 'reverse_active' },
        {
            context: {
                cameraState: {
                    application: 'TOPREARVIEW',
                    mode: 'MODE_MOSAIK',
                    perspective: 1
                }
            },
            reason: 'factory_camera'
        }
    ];
    for (let i = 0; i < factoryYieldCases.length; i += 1) {
        const yieldCamera = createFakeCamera();
        const yieldDisplay = createFakeDisplay();
        const yieldHarness = makeController(
            yieldCamera,
            yieldDisplay,
            1000,
            { prewarmAttach: true, holdMs: 60000 }
        );
        snap = await yieldHarness.controller.updateIndicators(
            { controlIndicateDirection: 1 },
            null,
            1000
        );
        assert.strictEqual(snap.state, 'ACTIVE');
        snap = await yieldHarness.controller.setContext(factoryYieldCases[i].context);
        assert.strictEqual(snap.state, 'YIELD');
        assert.strictEqual(snap.reason, factoryYieldCases[i].reason);
        const activateIndex = yieldCamera.calls.map(function (x) { return x[0]; }).indexOf('activate');
        assert.ok(activateIndex >= 0);
        assert.deepStrictEqual(yieldCamera.calls.slice(activateIndex + 1), [
            ['standby', 3],
            ['release', 'PREWARM']
        ]);
        assert.strictEqual(yieldHarness.controller.snapshot().camera.state, 'DETACHED');
    }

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

    const cameraActivateFail = createFakeCamera({ failActivate: 1 });
    const displayActivateFail = createFakeDisplay();
    const harnessActivateFail = makeController(
        cameraActivateFail,
        displayActivateFail,
        1000,
        { holdMs: 60000 }
    );
    snap = await harnessActivateFail.controller.updateIndicators(
        { controlIndicateDirection: 1 },
        null,
        1000
    );
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.reason, 'camera_retry_wait');
    assert.strictEqual(snap.error, 'camera_unavailable');
    assert.strictEqual(snap.retryAt, 2000);
    assert.strictEqual(displayActivateFail.calls.some(function (x) { return x[0] === 'show'; }), false);
    assert.ok(displayActivateFail.calls.some(function (x) { return x[0] === 'hide'; }));
    snap = await harnessActivateFail.controller.tick(1999);
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(cameraActivateFail.calls.filter(function (x) {
        return x[0] === 'activate';
    }).length, 1);
    snap = await harnessActivateFail.controller.tick(2000);
    assert.strictEqual(snap.state, 'ACTIVE');
    assert.strictEqual(displayActivateFail.calls.filter(function (x) {
        return x[0] === 'show';
    }).length, 1);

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

    const cameraConfigureFail = createFakeCamera();
    const displayConfigureFail = createFakeDisplay({ failConfigure: 1 });
    const harnessConfigureFail = makeController(
        cameraConfigureFail,
        displayConfigureFail,
        1000,
        { holdMs: 60000 }
    );
    snap = await harnessConfigureFail.controller.updateIndicators(
        { controlIndicateDirection: 1 },
        null,
        1000
    );
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.reason, 'display_retry_wait');
    assert.strictEqual(snap.error, 'display_configure_failed');
    assert.strictEqual(snap.retryAt, 2000);
    assert.ok(cameraConfigureFail.calls.some(function (x) { return x[0] === 'release'; }));
    assert.strictEqual(displayConfigureFail.calls.some(function (x) { return x[0] === 'show'; }), false);
    snap = await harnessConfigureFail.controller.tick(1999);
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(displayConfigureFail.calls.filter(function (x) {
        return x[0] === 'configure';
    }).length, 1);
    snap = await harnessConfigureFail.controller.tick(2000);
    assert.strictEqual(snap.state, 'ACTIVE');
    assert.strictEqual(displayConfigureFail.calls.filter(function (x) {
        return x[0] === 'configure';
    }).length, 2);

    const cameraHideFail = createFakeCamera();
    const displayHideFail = createFakeDisplay({ failHide: 4 });
    const harnessHideFail = makeController(
        cameraHideFail,
        displayHideFail,
        1000,
        { prewarmAttach: false }
    );
    snap = await harnessHideFail.controller.tick(1000);
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.reason, 'display_retry_wait');
    assert.strictEqual(snap.error, 'display_hide_failed');
    assert.strictEqual(snap.retryAt, 2000);
    assert.strictEqual(cameraHideFail.calls.filter(function (x) {
        return x[0] === 'release';
    }).length, 1);
    snap = await harnessHideFail.controller.tick(1999);
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.retryAt, 2000);
    assert.strictEqual(displayHideFail.calls.filter(function (x) {
        return x[0] === 'hide';
    }).length, 1);
    snap = await harnessHideFail.controller.tick(2000);
    assert.strictEqual(snap.retryAt, 4000);
    snap = await harnessHideFail.controller.tick(4000);
    assert.strictEqual(snap.retryAt, 8000);
    snap = await harnessHideFail.controller.tick(8000);
    assert.strictEqual(snap.retryAt, 18000);
    snap = await harnessHideFail.controller.tick(18000);
    assert.strictEqual(snap.state, 'PREWARM');
    assert.strictEqual(snap.retryAt, null);
    assert.strictEqual(displayHideFail.calls.filter(function (x) {
        return x[0] === 'hide';
    }).length, 5);

    const cameraReleaseFail = createFakeCamera({ failRelease: 1 });
    const displayReleaseFail = createFakeDisplay();
    const harnessReleaseFail = makeController(cameraReleaseFail, displayReleaseFail, 1000);
    snap = await harnessReleaseFail.controller.setConfig({
        mgu: { enabled: false, x: 640, y: 432, w: 640, h: 240, radius: 16 },
        cluster: { enabled: false, x: 544, y: 36, w: 544, h: 204 },
        prewarmAttach: true
    });
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.reason, 'camera_retry_wait');
    assert.strictEqual(snap.error, 'camera_release_failed');
    assert.strictEqual(snap.retryAt, 2000);
    snap = await harnessReleaseFail.controller.tick(1999);
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(cameraReleaseFail.calls.filter(function (x) {
        return x[0] === 'release';
    }).length, 1);
    snap = await harnessReleaseFail.controller.tick(2000);
    assert.strictEqual(snap.state, 'DISABLED');
    assert.strictEqual(snap.reason, 'screens_disabled');
    assert.strictEqual(snap.retryAt, null);

    const cameraYieldReleaseFail = createFakeCamera({ failRelease: 1 });
    const displayYieldReleaseFail = createFakeDisplay();
    const harnessYieldReleaseFail = makeController(
        cameraYieldReleaseFail,
        displayYieldReleaseFail,
        1000
    );
    snap = await harnessYieldReleaseFail.controller.setContext({ parkingActive: true });
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.reason, 'camera_retry_wait');
    assert.strictEqual(snap.error, 'camera_release_failed');
    snap = await harnessYieldReleaseFail.controller.tick(1999);
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(cameraYieldReleaseFail.calls.filter(function (x) {
        return x[0] === 'release';
    }).length, 1);
    snap = await harnessYieldReleaseFail.controller.tick(2000);
    assert.strictEqual(snap.state, 'YIELD');
    assert.strictEqual(snap.reason, 'parking_active');

    const cameraHideDuringFault = createFakeCamera({ failPrewarm: 1 });
    const displayHideDuringFault = createFakeDisplay({ failHide: 1 });
    const harnessHideDuringFault = makeController(
        cameraHideDuringFault,
        displayHideDuringFault,
        1000,
        { holdMs: 60000 }
    );
    snap = await harnessHideDuringFault.controller.updateIndicators(
        { controlIndicateDirection: 1 },
        null,
        1000
    );
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.reason, 'camera_retry_wait');
    assert.strictEqual(snap.error, 'camera_unavailable');
    assert.strictEqual(snap.retryAt, 2000);
    snap = await harnessHideDuringFault.controller.tick(2000);
    assert.strictEqual(snap.state, 'ACTIVE');
    assert.strictEqual(snap.error, null);

    await harness3.controller.stop();
    assert.strictEqual(harness3.controller.snapshot().state, 'DISABLED');
};
