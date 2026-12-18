'use strict';

const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const runtimeModule = require('../app/package/javascript/runtime');
const configModule = require('../app/package/javascript/config');

function createScheduler() {
    let nextId = 1;
    const timers = {};
    return {
        setInterval: function (fn, ms) {
            const id = nextId;
            nextId += 1;
            timers[id] = { fn: fn, ms: ms, active: true };
            return id;
        },
        clearInterval: function (id) {
            if (timers[id]) timers[id].active = false;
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

function createHarness(options) {
    const opts = options || {};
    const order = [];
    const contexts = [];
    const renders = [];
    const saved = [];
    const controllerConfigs = [];
    const scheduler = createScheduler();
    const control = new EventEmitter();
    let connected = opts.connected !== false;
    let statusResponse = opts.statusResponse || {
        visible: true,
        frame: { ok: true },
        mgu: { ready: true },
        cluster: { ready: true }
    };
    let conflicts = opts.conflicts || [];
    let cameraState = opts.cameraState || {
        application: 'DR_ACTIVE',
        mode: 'MODE_MOSAIK',
        perspective: 3
    };
    let controllerSnapshot = opts.controllerSnapshot || {
        state: 'DISABLED',
        reason: 'initial',
        perspective: null,
        error: null,
        config: configModule.DEFAULT_CONFIG,
        indicator: { reason: 'off' }
    };

    const platform = {
        init: function () {
            order.push('platform.init');
            return Promise.resolve();
        },
        getCameraState: function () {
            return cameraState;
        },
        shutdown: function () {
            order.push('platform.shutdown');
            return Promise.resolve();
        }
    };

    const indicatorAdapter = {
        start: function () {
            order.push('indicator.start');
        },
        stop: function () {
            order.push('indicator.stop');
        }
    };

    control.start = function () {
        order.push('control.start');
        return control;
    };
    control.close = function () {
        order.push('control.close');
        return control;
    };
    control.status = function () {
        order.push('control.status');
        return Promise.resolve(statusResponse);
    };
    control.snapshot = function () {
        return { connected: connected, active: true };
    };

    const bridge = {
        start: function () {
            order.push('bridge.start');
            return Promise.resolve();
        },
        stop: function () {
            order.push('bridge.stop');
            return Promise.resolve();
        },
        snapshot: function () {
            return { started: true, running: true };
        }
    };

    const controller = {
        tick: function (at) {
            order.push('controller.tick');
            if (opts.tickState) controllerSnapshot = opts.tickState;
            return Promise.resolve();
        },
        setContext: function (context) {
            order.push('controller.setContext');
            contexts.push(context);
            return Promise.resolve();
        },
        setConfig: function (config) {
            order.push('controller.setConfig');
            controllerConfigs.push(config);
            return Promise.resolve(controllerSnapshot);
        },
        stop: function () {
            order.push('controller.stop');
            return Promise.resolve();
        },
        snapshot: function () {
            return controllerSnapshot;
        }
    };

    const ui = {
        bind: function () {
            order.push('ui.bind');
            return ui;
        },
        unbind: function () {
            order.push('ui.unbind');
        },
        render: function (snapshot, bridgeStatus) {
            order.push('ui.render');
            renders.push({ snapshot: snapshot, bridgeStatus: bridgeStatus });
            return Promise.resolve();
        }
    };

    const configStore = {
        load: function () {
            return configModule.DEFAULT_CONFIG;
        },
        save: function (config) {
            saved.push(config);
            return Promise.resolve(config);
        }
    };

    const runtime = runtimeModule.createRuntime({
        paths: {
            dataDir: '/tmp/sideview-dual-runtime-test',
            pollMs: 75,
            controlSocket: '/tmp/sideview-dual-test.sock'
        },
        pollMs: 75,
        config: opts.config || configModule.DEFAULT_CONFIG,
        configStore: configStore,
        platform: platform,
        camera: {
            snapshot: function () { return { state: 'ACTIVE' }; },
            recoverStale: function () {
                order.push('camera.recoverStale');
                if (opts.recoverStaleError) return Promise.reject(opts.recoverStaleError);
                return Promise.resolve();
            },
            cleanupStale: function () {
                order.push('camera.cleanupStale');
                if (opts.cleanupStaleError) return Promise.reject(opts.cleanupStaleError);
                return Promise.resolve();
            }
        },
        indicatorAdapter: indicatorAdapter,
        controlClient: control,
        bridgeSupervisor: bridge,
        controller: controller,
        findConflicts: function () {
            order.push('findConflicts');
            return conflicts;
        },
        ui: ui,
        now: function () { return 12345; },
        setInterval: function (fn, ms) {
            order.push('setInterval');
            return scheduler.setInterval(fn, ms);
        },
        clearInterval: function (id) {
            order.push('clearInterval');
            scheduler.clearInterval(id);
        }
    });

    return {
        runtime: runtime,
        order: order,
        contexts: contexts,
        renders: renders,
        saved: saved,
        controllerConfigs: controllerConfigs,
        scheduler: scheduler,
        control: control,
        setConnected: function (value) { connected = value; },
        setStatusResponse: function (value) { statusResponse = value; },
        setConflicts: function (value) { conflicts = value; },
        setCameraState: function (value) { cameraState = value; },
        setControllerSnapshot: function (value) { controllerSnapshot = value; }
    };
}

function assertRejects(promise) {
    return promise.then(function () {
        throw new Error('expected rejection');
    }, function (err) {
        return err;
    });
}

module.exports = async function run() {
    const startHarness = createHarness();
    const started = await startHarness.runtime.start();
    assert.strictEqual(started, startHarness.runtime);
    assert.deepStrictEqual(startHarness.order, [
        'findConflicts',
        'platform.init',
        'camera.recoverStale',
        'bridge.start',
        'control.start',
        'indicator.start',
        'ui.bind',
        'controller.setContext',
        'setInterval'
    ]);
    assert.strictEqual(startHarness.scheduler.active().length, 1);
    assert.strictEqual(startHarness.scheduler.active()[0].ms, 75);
    assert.deepStrictEqual(startHarness.contexts[0], {
        cameraState: {
            application: 'DR_ACTIVE',
            mode: 'MODE_MOSAIK',
            perspective: 3
        },
        expected: { active: false, perspective: null },
        parkingActive: false,
        reverseActive: false,
        conflict: false
    });

    startHarness.order.length = 0;
    startHarness.setConflicts([{ pid: 42, name: 'turnview' }]);
    startHarness.setControllerSnapshot({
        state: 'ACTIVE',
        reason: 'showing',
        perspective: 3,
        error: null,
        config: configModule.DEFAULT_CONFIG,
        indicator: { reason: 'active' }
    });
    await startHarness.runtime.tick();
    assert.deepStrictEqual(startHarness.order, [
        'controller.tick',
        'findConflicts',
        'controller.setContext',
        'control.status',
        'ui.render'
    ]);
    assert.deepStrictEqual(startHarness.contexts[1], {
        cameraState: {
            application: 'DR_ACTIVE',
            mode: 'MODE_MOSAIK',
            perspective: 3
        },
        expected: { active: true, perspective: 3 },
        parkingActive: false,
        reverseActive: false,
        conflict: true
    });
    assert.strictEqual(startHarness.renders.length, 1);
    assert.strictEqual(startHarness.renders[0].bridgeStatus.visible, true);
    assert.strictEqual(startHarness.renders[0].snapshot.state, 'ACTIVE');

    startHarness.setConnected(false);
    startHarness.order.length = 0;
    await startHarness.runtime.tick();
    assert.deepStrictEqual(startHarness.order, [
        'controller.tick',
        'findConflicts',
        'controller.setContext',
        'ui.render'
    ]);
    assert.strictEqual(startHarness.runtime.snapshot().control.connected, false);

    const recoveryHarness = createHarness();
    await recoveryHarness.runtime.start();
    recoveryHarness.order.length = 0;
    recoveryHarness.control.emit('event', { event: 'video_restored', code: 'video_restored' });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent, null);

    recoveryHarness.control.emit('event', { event: 'mgu_unavailable', code: 'mgu_unavailable' });
    recoveryHarness.setStatusResponse({ mgu: { ready: false } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent.code, 'mgu_unavailable');
    recoveryHarness.setStatusResponse({ mgu: { ready: true } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent, null);

    recoveryHarness.control.emit('event', { event: 'cluster_unavailable', code: 'cluster_unavailable' });
    recoveryHarness.setStatusResponse({ cluster: { connected: false } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent.code, 'cluster_unavailable');
    recoveryHarness.setStatusResponse({ cluster: { connected: true } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent, null);

    recoveryHarness.control.emit('event', { event: 'cluster_no_slot', code: 'cluster_no_slot' });
    recoveryHarness.setStatusResponse({
        cluster: { ready: true, error: 'too many video buffers' }
    });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent.code, 'cluster_no_slot');
    recoveryHarness.setStatusResponse({ cluster: { ready: true, error: '' } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent, null);

    recoveryHarness.control.emit('event', { event: 'frame_stale', code: 'frame_stale' });
    recoveryHarness.setStatusResponse({ frame: { ok: false } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent.code, 'frame_stale');
    recoveryHarness.setStatusResponse({ frame: { ok: true } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent, null);

    const stopHarness = createHarness();
    await stopHarness.runtime.start();
    stopHarness.order.length = 0;
    const stopped = await stopHarness.runtime.stop();
    assert.deepStrictEqual(stopHarness.order, [
        'indicator.stop',
        'controller.stop',
        'camera.cleanupStale',
        'bridge.stop',
        'control.close',
        'platform.shutdown',
        'clearInterval',
        'ui.unbind'
    ]);
    assert.strictEqual(stopHarness.scheduler.active().length, 0);
    assert.strictEqual(stopped.started, false);
    assert.strictEqual(stopped.stopped, true);

    const recoveryFailureHarness = createHarness({
        recoverStaleError: new Error('stale recovery failed')
    });
    const recovered = await recoveryFailureHarness.runtime.start();
    assert.strictEqual(recovered, recoveryFailureHarness.runtime);
    assert.strictEqual(recoveryFailureHarness.runtime.snapshot().started, true);
    assert.strictEqual(recoveryFailureHarness.runtime.snapshot().lastError, 'stale recovery failed');
    assert.ok(recoveryFailureHarness.order.indexOf('camera.recoverStale') >= 0);
    assert.ok(recoveryFailureHarness.order.indexOf('bridge.start') >
        recoveryFailureHarness.order.indexOf('camera.recoverStale'));
    assert.strictEqual(recoveryFailureHarness.scheduler.active().length, 1);
    await recoveryFailureHarness.runtime.stop();

    const cleanupFailureHarness = createHarness({
        cleanupStaleError: new Error('stale cleanup failed')
    });
    await cleanupFailureHarness.runtime.start();
    cleanupFailureHarness.order.length = 0;
    const cleanupStopped = await cleanupFailureHarness.runtime.stop();
    assert.deepStrictEqual(cleanupFailureHarness.order, [
        'indicator.stop',
        'controller.stop',
        'camera.cleanupStale',
        'bridge.stop',
        'control.close',
        'platform.shutdown',
        'clearInterval',
        'ui.unbind'
    ]);
    assert.strictEqual(cleanupStopped.stopped, true);
    assert.strictEqual(cleanupFailureHarness.runtime.snapshot().lastError, 'stale cleanup failed');

    const configHarness = createHarness();
    const savedConfig = await configHarness.runtime.saveConfig({
        mgu: { enabled: false },
        cluster: { enabled: true }
    });
    assert.strictEqual(savedConfig.mgu.enabled, false);
    assert.strictEqual(savedConfig.mgu.w, 640);
    assert.strictEqual(configHarness.saved.length, 1);
    assert.deepStrictEqual(configHarness.saved[0], savedConfig);
    assert.strictEqual(configHarness.runtime.getConfig().mgu.enabled, true);

    const applied = await configHarness.runtime.applyConfig({
        mgu: { enabled: false, w: 700 },
        cluster: { enabled: false }
    });
    assert.strictEqual(applied.state, 'DISABLED');
    assert.strictEqual(configHarness.runtime.getConfig().mgu.enabled, false);
    assert.strictEqual(configHarness.controllerConfigs.length, 1);
    assert.strictEqual(configHarness.controllerConfigs[0].mgu.w, 700);

    const invalid = await assertRejects(configHarness.runtime.applyConfig({
        mgu: { enabled: 'yes' }
    }));
    assert.strictEqual(invalid.code, 'invalid_config');
    assert.strictEqual(configHarness.controllerConfigs.length, 1);
};
