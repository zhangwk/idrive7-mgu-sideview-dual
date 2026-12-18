'use strict';

const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const fs = require('fs');
const os = require('os');
const path = require('path');
const appModule = require('../app/package/javascript/app');

function createHarness(options) {
    const opts = options || {};
    const order = [];
    const waitCalls = [];
    const exitCodes = [];
    const saved = [];
    const applied = [];
    const loadedConfig = opts.loadedConfig || {
        mgu: { enabled: false, x: 600, y: 400, w: 640, h: 240, radius: 12 },
        cluster: { enabled: true, x: 544, y: 36, w: 544, h: 204 },
        prewarmAttach: false
    };
    const app = new EventEmitter();
    const rhmi = new EventEmitter();
    const mainState = {
        updateResources: function () {
            order.push('main.updateResources');
            return Promise.resolve();
        }
    };
    const buttons = {};
    const ui = {
        name: 'ui',
        bind: function () { order.push('ui.bind'); return ui; },
        unbind: function () { order.push('ui.unbind'); },
        render: function () { return Promise.resolve(); }
    };
    const runtime = {
        attachUi: function (nextUi) {
            order.push('runtime.attachUi');
            runtime.ui = nextUi;
            return runtime;
        },
        start: function () {
            order.push('runtime.start');
            if (opts.failRuntimeStart) return Promise.reject(new Error('runtime start failed'));
            return Promise.resolve();
        },
        stop: function () {
            order.push('runtime.stop');
            return Promise.resolve();
        },
        getConfig: function () {
            return loadedConfig;
        },
        saveConfig: function (config) {
            order.push('runtime.saveConfig');
            saved.push(config);
            return Promise.resolve(config);
        },
        applyConfig: function (config) {
            order.push('runtime.applyConfig');
            applied.push(config);
            return Promise.resolve(config);
        }
    };

    let uiOptions = null;
    let hmiText = null;
    let runtimeOptions = null;

    rhmi.getByName = function (name) {
        if (name === 'MAIN') return mainState;
        return buttons[name] || null;
    };
    rhmi.mapEntryState = function (uuid, state) {
        order.push('rhmi.mapEntryState:' + uuid);
        assert.strictEqual(state, mainState);
        return Promise.resolve();
    };
    rhmi.openEntryState = function (uuid) {
        order.push('rhmi.openEntryState:' + uuid);
        return Promise.resolve();
    };

    const lastEntry = opts.lastEntry || appModule.loadEntryUuids()[0];
    app.startReason = opts.startReason || '';
    app.rhmiApplication = opts.initialHmi === false ? null : (opts.deliverHmi ? null : rhmi);
    app.start = function () {
        order.push('app.start');
        if (opts.emitInitializedInStart) app.emit('initialized');
        return Promise.resolve();
    };
    app.registerActive = function () {
        order.push('app.registerActive');
        return Promise.resolve();
    };
    app.initialized = function () {
        order.push('app.initialized');
        return Promise.resolve();
    };
    app.registerHmiVisible = function () {
        order.push('app.registerHmiVisible');
        return Promise.resolve();
    };
    app.unregisterHmiVisible = function () {
        order.push('app.unregisterHmiVisible');
        return Promise.resolve();
    };
    const sdkEntryUuid = appModule.loadEntryUuids()[0];
    const sdkEntry = {
        getDescription: function () {
            return { uuid: sdkEntryUuid, name: 'SIDEDUAL_ENTRY' };
        },
        init: function () {
            order.push('entry.init');
            return Promise.resolve();
        },
        setAvailability: function (value) {
            order.push('entry.setAvailability:' + value);
            return Promise.resolve();
        }
    };
    app.getEntryPoints = function () {
        return [sdkEntry];
    };
    app.getLastExecutedEntryPointUuid = function () {
        return lastEntry;
    };

    function createRuntime(nextOptions) {
        order.push('createRuntime');
        runtimeOptions = nextOptions;
        return runtime;
    }

    function createUi(nextOptions) {
        order.push('createUi');
        uiOptions = nextOptions;
        return ui;
    }

    function createHmiText() {
        order.push('createHmiText');
        hmiText = { name: 'hmiText' };
        return hmiText;
    }

    function wait(ms) {
        waitCalls.push(ms);
        if (opts.deliverHmi) app.rhmiApplication = rhmi;
        if (opts.deliverHmiAfterCalls && waitCalls.length === opts.deliverHmiAfterCalls) {
            app.rhmiApplication = rhmi;
        }
        if (typeof opts.waitImpl === 'function') {
            return opts.waitImpl(ms, waitCalls.length, app, rhmi);
        }
        return Promise.resolve();
    }

    function exit(code) {
        exitCodes.push(code);
        if (opts.onExit) opts.onExit(code);
    }

    const startOptions = {
        OnlineApp: function FakeOnlineApp() {},
        app: app,
        wait: wait,
        exit: exit,
        createRuntime: createRuntime,
        createUi: createUi,
        createHmiText: createHmiText,
        env: { EXISTING: '1' },
        paths: { dataDir: '/tmp/sideview-dual-app-test' },
        configDirs: ['/tmp/config'],
        locale: 'en_US',
        runtimeOptions: { pollMs: 75 }
    };

    return {
        app: app,
        rhmi: rhmi,
        mainState: mainState,
        buttons: buttons,
        ui: ui,
        runtime: runtime,
        startOptions: startOptions,
        order: order,
        waitCalls: waitCalls,
        exitCodes: exitCodes,
        saved: saved,
        applied: applied,
        loadedConfig: loadedConfig,
        getUiOptions: function () { return uiOptions; },
        getHmiText: function () { return hmiText; },
        getRuntimeOptions: function () { return runtimeOptions; }
    };
}

function assertRejects(promise) {
    return promise.then(function () {
        throw new Error('expected rejection');
    }, function (err) {
        return err;
    });
}

function flush() {
    return new Promise(function (resolve) {
        setImmediate(resolve);
    });
}

async function waitFor(predicate, label) {
    for (let i = 0; i < 100; i += 1) {
        if (predicate()) return;
        await flush();
    }
    throw new Error('timed out waiting for ' + (label || 'condition'));
}

module.exports = async function run() {
    const entryUuid = appModule.loadEntryUuids()[0];
    assert.strictEqual(entryUuid, 'da939832-d6f2-42d4-82b2-1330f9dce687');
    assert.strictEqual(appModule.WAIT_ATTEMPTS, 150);
    assert.strictEqual(appModule.WAIT_MS, 100);
    assert.deepStrictEqual(appModule.START_REASONS, ['ENTRY_POINT', 'BOOKMARK', 'LUM']);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-app-'));
    const tempApplication = path.join(tmpDir, 'application.json');
    fs.writeFileSync(tempApplication, JSON.stringify({
        application: { entryPoints: [{ uuid: 'one' }, {}, { uuid: 'two' }] }
    }));
    assert.deepStrictEqual(appModule.loadEntryUuids(tempApplication), ['one', 'two']);
    fs.writeFileSync(tempApplication, '{not-json');
    assert.deepStrictEqual(appModule.loadEntryUuids(tempApplication), []);
    fs.unlinkSync(tempApplication);
    fs.rmdirSync(tmpDir);

    const harness = createHarness({ deliverHmi: true, startReason: 'ENTRY_POINT' });
    const result = await appModule.startApp(harness.startOptions);
    assert.strictEqual(result.app, harness.app);
    assert.strictEqual(result.runtime, harness.runtime);
    assert.strictEqual(result.ui, harness.ui);
    assert.strictEqual(harness.waitCalls.length, 1);
    assert.strictEqual(harness.waitCalls[0], 100);
    assert.strictEqual(harness.getRuntimeOptions().pollMs, 75);
    assert.strictEqual(harness.getRuntimeOptions().env.EXISTING, '1');
    assert.deepStrictEqual(harness.getRuntimeOptions().configDirs, ['/tmp/config']);
    assert.strictEqual(harness.getUiOptions().locale, 'en_US');
    assert.strictEqual(harness.getUiOptions().hmiText, harness.getHmiText());
    assert.strictEqual(harness.getUiOptions().initialConfig, harness.loadedConfig);
    assert.strictEqual(harness.getUiOptions().components('BTN_MGU'), null);
    assert.strictEqual(harness.runtime.ui, harness.ui);
    assert.deepStrictEqual(harness.order, [
        'app.start',
        'app.registerActive',
        'createRuntime',
        'createHmiText',
        'createUi',
        'runtime.attachUi',
        'entry.init',
        'rhmi.mapEntryState:' + entryUuid,
        'entry.setAvailability:ENABLED',
        'runtime.start',
        'app.initialized',
        'main.updateResources',
        'rhmi.openEntryState:' + entryUuid
    ]);

    harness.rhmi.emit('applicationStackChanged', { ROOT_APP: {} });
    harness.rhmi.emit('applicationStackChanged', {});
    await flush();
    assert.strictEqual(harness.order.filter(function (item) {
        return item === 'app.registerHmiVisible';
    }).length, 1);
    assert.strictEqual(harness.order.filter(function (item) {
        return item === 'app.unregisterHmiVisible';
    }).length, 1);

    harness.app.emit('entryPointExecute', entryUuid);
    await flush();
    assert.strictEqual(harness.order.filter(function (item) {
        return item === 'rhmi.openEntryState:' + entryUuid;
    }).length, 2);

    const saveResult = await harness.getUiOptions().saveConfig({ mgu: { enabled: false } });
    assert.strictEqual(saveResult.mgu.enabled, false);
    assert.strictEqual(harness.saved.length, 1);
    await harness.getUiOptions().onConfigChange({ cluster: { enabled: false } });
    assert.strictEqual(harness.applied.length, 1);
    assert.strictEqual(harness.applied[0].cluster.enabled, false);

    harness.order.length = 0;
    const shutdownResult = await result.shutdown(0);
    assert.strictEqual(shutdownResult, undefined);
    assert.deepStrictEqual(harness.order, ['ui.unbind', 'runtime.stop']);
    assert.deepStrictEqual(harness.exitCodes, [0]);

    const eventHarness = createHarness({ deliverHmi: false, startReason: 'BOOKMARK' });
    let exited = null;
    eventHarness.startOptions.exit = function (code) {
        exited = code;
    };
    const eventResult = await appModule.startApp(eventHarness.startOptions);
    assert.strictEqual(eventHarness.waitCalls.length, 0);
    assert.strictEqual(eventResult.app, eventHarness.app);
    eventHarness.app.emit('shutdown');
    await flush();
    await flush();
    assert.strictEqual(exited, 0);

    const failing = createHarness({ deliverHmi: false, failRuntimeStart: true });
    const failure = await assertRejects(appModule.startApp(failing.startOptions));
    assert.strictEqual(failure.message, 'runtime start failed');
    assert.strictEqual(failing.exitCodes.length, 0);
    assert.deepStrictEqual(failing.order.slice(-2), ['ui.unbind', 'runtime.stop']);

    const sdkInitHarness = createHarness({
        deliverHmi: false,
        emitInitializedInStart: true,
        startReason: 'ENTRY_POINT'
    });
    const sdkInitResult = await appModule.startApp(sdkInitHarness.startOptions);
    sdkInitHarness.app.emit('initialized');
    await flush();
    await flush();
    assert.strictEqual(sdkInitHarness.order.filter(function (item) {
        return item === 'createRuntime';
    }).length, 1, 'initialized event must not create a second runtime');
    assert.strictEqual(sdkInitHarness.order.filter(function (item) {
        return item === 'app.initialized';
    }).length, 1, 'app.initialized must be called once');
    await sdkInitResult.cleanup();

    const lateWaits = [];
    const lateHarness = createHarness({
        initialHmi: false,
        startReason: 'ENTRY_POINT',
        waitImpl: function () {
            return new Promise(function (resolve) {
                lateWaits.push(resolve);
            });
        }
    });
    const lateStart = appModule.startApp(lateHarness.startOptions);
    await waitFor(function () { return lateWaits.length === 1; }, 'initial HMI wait');
    lateHarness.app.emit('entryPointExecute', entryUuid);
    await waitFor(function () { return lateWaits.length === 2; }, 'background HMI watcher wait');
    lateWaits[0]();
    const lateResult = await lateStart;
    assert.strictEqual(lateResult.ui, null);
    assert.ok(lateHarness.order.indexOf('runtime.start') >= 0);
    assert.ok(lateHarness.order.indexOf('app.initialized') >= 0);
    assert.strictEqual(lateHarness.order.indexOf('rhmi.openEntryState:' + entryUuid), -1,
        'entry must stay pending until HMI arrives');

    lateHarness.app.rhmiApplication = lateHarness.rhmi;
    lateWaits[1]();
    await waitFor(function () {
        return lateHarness.order.indexOf('rhmi.openEntryState:' + entryUuid) >= 0;
    }, 'late HMI entry open');
    assert.strictEqual(lateResult.ui, lateHarness.ui);
    assert.ok(lateHarness.order.indexOf('entry.init') >= 0);
    assert.ok(lateHarness.order.indexOf('rhmi.mapEntryState:' + entryUuid) >= 0);
    await lateResult.cleanup();

    const missing = await assertRejects(appModule.startApp({ sdk: {}, app: {} }));
    assert.strictEqual(missing.message, 'OnlineApp is required');
};
