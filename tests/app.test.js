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
    let createRuntimeCount = 0;
    let createUiCount = 0;
    let createHmiTextCount = 0;
    let releaseInitialized = null;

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
        if (opts.failOpenEntry) return Promise.reject(new Error('INVALID_UUID'));
        return Promise.resolve();
    };
    rhmi.openState = function (name) {
        order.push('rhmi.openState:' + name);
        return Promise.resolve();
    };

    const entryUuid = appModule.loadEntryUuids()[0];
    const lastEntry = opts.lastEntry || entryUuid;
    app.startReason = opts.startReason || '';
    app.rhmiApplication = opts.initialHmi === false ? null : rhmi;
    app.start = function () {
        order.push('app.start');
        if (opts.emitInitializedInStart) app.emit('initialized');
        if (opts.failStart) return Promise.reject(new Error('app start failed'));
        return Promise.resolve();
    };
    app.registerActive = function () {
        order.push('app.registerActive');
        return Promise.resolve();
    };
    app.initialized = function () {
        order.push('app.initialized');
        if (opts.deferAppInitialized) {
            return new Promise(function (resolve) {
                releaseInitialized = resolve;
            });
        }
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
    const sdkEntry = {
        getDescription: function () {
            return { uuid: entryUuid, name: 'SIDEDUAL_ENTRY' };
        },
        init: function () {
            order.push('entry.init');
            return Promise.resolve();
        },
        setAvailability: function (value) {
            order.push('entry.setAvailability:' + value);
            return Promise.resolve();
        },
        /* The app must leave the tile's name and icon to the app manager. */
        entryPoint: {
            setText: function (textId) {
                order.push('entry.setText:' + textId);
                return Promise.resolve();
            },
            setIcon: function (icon) {
                order.push('entry.setIcon:' + icon);
                return Promise.resolve();
            }
        }
    };
    app.getEntryPoints = function () {
        return [sdkEntry];
    };
    app.getLastExecutedEntryPointUuid = function () {
        return lastEntry;
    };

    function createRuntime(nextOptions) {
        createRuntimeCount += 1;
        order.push('createRuntime');
        runtimeOptions = nextOptions;
        return runtime;
    }

    function createUi(nextOptions) {
        createUiCount += 1;
        order.push('createUi');
        uiOptions = nextOptions;
        return ui;
    }

    function createHmiText() {
        createHmiTextCount += 1;
        order.push('createHmiText');
        hmiText = { name: 'hmiText' };
        return hmiText;
    }

    function wait(ms) {
        waitCalls.push(ms);
        return new Promise(function (resolve) {
            setTimeout(resolve, typeof opts.waitDelay === 'number' ? opts.waitDelay : 0);
        });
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
        entryUuid: entryUuid,
        counts: function (item) {
            return order.filter(function (value) { return value === item; }).length;
        },
        getUiOptions: function () { return uiOptions; },
        getHmiText: function () { return hmiText; },
        getRuntimeOptions: function () { return runtimeOptions; },
        getCreateRuntimeCount: function () { return createRuntimeCount; },
        getCreateUiCount: function () { return createUiCount; },
        getCreateHmiTextCount: function () { return createHmiTextCount; },
        releaseInitialized: function () {
            if (!releaseInitialized) return false;
            const resolve = releaseInitialized;
            releaseInitialized = null;
            resolve();
            return true;
        }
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

function timerTick() {
    return new Promise(function (resolve) {
        setTimeout(resolve, 0);
    });
}

async function waitFor(predicate, label) {
    for (let i = 0; i < 150; i += 1) {
        if (predicate()) return;
        await flush();
        /* The HMI watcher polls on a timer, so let timers run as well. */
        if (i % 4 === 3) await timerTick();
    }
    throw new Error('timed out waiting for ' + (label || 'condition'));
}

module.exports = async function run() {
    const entryUuid = appModule.loadEntryUuids()[0];
    assert.strictEqual(entryUuid, 'da939832-d6f2-42d4-82b2-1330f9dce687');
    assert.strictEqual(appModule.WAIT_ATTEMPTS, 150);
    assert.strictEqual(appModule.WAIT_MS, 100);
    assert.deepStrictEqual(appModule.START_REASONS, [
        'ENTRY_POINT',
        'BOOKMARK',
        'LUM',
        'START_WIDGET',
        'TRIGGER_HMI',
        'SPEECH_COMMAND'
    ]);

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

    const harness = createHarness({ startReason: 'ENTRY_POINT' });
    const result = await appModule.startApp(harness.startOptions);
    assert.strictEqual(result.app, harness.app);
    assert.strictEqual(result.runtime, null, 'startApp must resolve before the lifecycle event');
    assert.strictEqual(result.ui, null, 'startApp must resolve before the lifecycle event');
    assert.deepStrictEqual(harness.order, ['app.start']);

    harness.app.emit('initialized');
    harness.app.emit('initialized');
    await waitFor(function () {
        return harness.counts('rhmi.openEntryState:' + entryUuid) === 1;
    }, 'foreground lifecycle and entry auto-open');

    assert.deepStrictEqual(harness.order, [
        'app.start',
        'createRuntime',
        'createHmiText',
        'createUi',
        'runtime.attachUi',
        'ui.bind',
        'entry.init',
        'rhmi.mapEntryState:' + entryUuid,
        'entry.setAvailability:ENABLED',
        'app.registerActive',
        'app.initialized',
        'app.registerHmiVisible',
        'runtime.start',
        'main.updateResources',
        'rhmi.openEntryState:' + entryUuid
    ]);
    assert.strictEqual(harness.waitCalls.length, 0);
    assert.strictEqual(result.runtime, harness.runtime);
    assert.strictEqual(result.ui, harness.ui);
    assert.strictEqual(harness.getRuntimeOptions().pollMs, 75);
    assert.strictEqual(harness.getRuntimeOptions().env.EXISTING, '1');
    assert.deepStrictEqual(harness.getRuntimeOptions().configDirs, ['/tmp/config']);
    assert.strictEqual(harness.getUiOptions().locale, 'en_US');
    assert.strictEqual(harness.getUiOptions().hmiText, harness.getHmiText());
    assert.strictEqual(harness.getUiOptions().initialConfig, harness.loadedConfig);
    assert.strictEqual(harness.getUiOptions().components('BTN_MGU'), null);
    assert.strictEqual(harness.runtime.ui, harness.ui);
    assert.strictEqual(harness.getCreateRuntimeCount(), 1);
    assert.strictEqual(harness.getCreateUiCount(), 1);
    assert.strictEqual(harness.getCreateHmiTextCount(), 1);
    assert.strictEqual(harness.counts('app.initialized'), 1);

    harness.app.emit('initialized');
    await flush();
    assert.strictEqual(harness.getCreateRuntimeCount(), 1,
        'duplicate initialized must not create another runtime');
    assert.strictEqual(harness.counts('app.initialized'), 1,
        'duplicate initialized must not call app.initialized again');

    harness.rhmi.emit('applicationStackChanged', { ROOT_APP: {} });
    harness.rhmi.emit('applicationStackChanged', { ROOT_APP: {} });
    await flush();
    assert.strictEqual(harness.counts('app.registerHmiVisible'), 1,
        'visible notifications must be deduplicated');
    harness.rhmi.emit('applicationStackChanged', {});
    harness.rhmi.emit('applicationStackChanged', {});
    await flush();
    assert.strictEqual(harness.counts('app.unregisterHmiVisible'), 0,
        'the empty stack reported during startup must not hide the app');
    harness.rhmi.emit('applicationStackChanged', { OTHER_APP: [] });
    harness.rhmi.emit('applicationStackChanged', { OTHER_APP: [] });
    await flush();
    assert.strictEqual(harness.counts('app.unregisterHmiVisible'), 1,
        'hidden notifications must be deduplicated');
    harness.rhmi.emit('applicationStackChanged', { ROOT_APP: {} });
    await flush();
    assert.strictEqual(harness.counts('app.registerHmiVisible'), 2);

    harness.app.emit('entryPointExecute', entryUuid);
    await waitFor(function () {
        return harness.counts('rhmi.openEntryState:' + entryUuid) === 2;
    }, 'entry execute after initialization');
    assert.strictEqual(harness.counts('app.registerHmiVisible'), 2,
        'clicking while visible must not report visibility twice');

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

    const backgroundHarness = createHarness({ initialHmi: false, startReason: 'ENTRY_POINT' });
    const backgroundResult = await appModule.startApp(backgroundHarness.startOptions);
    backgroundHarness.app.emit('initialized');
    backgroundHarness.app.emit('initialized');
    await waitFor(function () {
        return backgroundHarness.counts('app.initialized') === 1;
    }, 'background initialized');
    await flush();
    assert.strictEqual(backgroundHarness.getCreateRuntimeCount(), 0);
    assert.strictEqual(backgroundHarness.getCreateUiCount(), 0);
    assert.strictEqual(backgroundHarness.counts('entry.init'), 0);
    assert.strictEqual(backgroundHarness.counts('entry.setAvailability:ENABLED'), 0);
    assert.strictEqual(backgroundHarness.counts('app.registerActive'), 0);
    assert.strictEqual(backgroundHarness.counts('app.registerHmiVisible'), 0);
    assert.strictEqual(backgroundHarness.counts('app.unregisterHmiVisible'), 0);
    assert.strictEqual(backgroundHarness.counts('rhmi.openEntryState:' + entryUuid), 0);
    assert.strictEqual(backgroundResult.runtime, null);
    assert.strictEqual(backgroundResult.ui, null);
    await backgroundResult.cleanup();

    const delayedHmiHarness = createHarness({ initialHmi: false, startReason: 'ENTRY_POINT' });
    const delayedHmiResult = await appModule.startApp(delayedHmiHarness.startOptions);
    delayedHmiHarness.app.emit('initialized');
    delayedHmiHarness.app.emit('initialized');
    await waitFor(function () {
        return delayedHmiHarness.counts('app.initialized') === 1;
    }, 'delayed HMI initialization');
    await flush();
    assert.strictEqual(delayedHmiHarness.getCreateRuntimeCount(), 0);
    assert.strictEqual(delayedHmiHarness.getCreateUiCount(), 0);
    assert.strictEqual(delayedHmiHarness.counts('app.registerActive'), 0);
    assert.strictEqual(delayedHmiHarness.counts('app.registerHmiVisible'), 0);
    delayedHmiHarness.app.rhmiApplication = delayedHmiHarness.rhmi;
    delayedHmiHarness.app.emit('entryPointExecute', entryUuid);
    await waitFor(function () {
        return delayedHmiHarness.counts('rhmi.openEntryState:' + entryUuid) === 1;
    }, 'delayed HMI entry open');
    assert.strictEqual(delayedHmiHarness.getCreateRuntimeCount(), 1);
    assert.strictEqual(delayedHmiHarness.getCreateUiCount(), 1);
    assert.strictEqual(delayedHmiHarness.getCreateHmiTextCount(), 1);
    assert.strictEqual(delayedHmiHarness.counts('runtime.attachUi'), 1);
    assert.strictEqual(delayedHmiHarness.counts('ui.bind'), 1);
    assert.strictEqual(delayedHmiHarness.counts('runtime.start'), 1);
    assert.strictEqual(delayedHmiHarness.counts('app.registerActive'), 1);
    assert.strictEqual(delayedHmiHarness.counts('app.registerHmiVisible'), 1);
    assert.strictEqual(delayedHmiHarness.counts('app.initialized'), 1);
    assert.strictEqual(delayedHmiHarness.counts('rhmi.openEntryState:' + entryUuid), 1);
    await delayedHmiResult.cleanup();

    const watcherHarness = createHarness({ initialHmi: false, startReason: 'BOOKMARK' });
    const watcherResult = await appModule.startApp(watcherHarness.startOptions);
    watcherHarness.app.emit('initialized');
    await waitFor(function () {
        return watcherHarness.counts('app.initialized') === 1;
    }, 'watcher initialization');
    await flush();
    watcherHarness.app.rhmiApplication = watcherHarness.rhmi;
    await waitFor(function () {
        return watcherHarness.counts('rhmi.openEntryState:' + entryUuid) === 1;
    }, 'late HMI watcher activation');
    assert.strictEqual(watcherHarness.getCreateRuntimeCount(), 1);
    assert.strictEqual(watcherHarness.getCreateUiCount(), 1);
    assert.strictEqual(watcherHarness.counts('runtime.start'), 1);
    assert.strictEqual(watcherHarness.counts('app.registerActive'), 1);
    assert.strictEqual(watcherHarness.counts('app.registerHmiVisible'), 1);
    await watcherResult.cleanup();

    const clickDuringInitHarness = createHarness({
        startReason: '',
        deferAppInitialized: true
    });
    const clickDuringInitResult = await appModule.startApp(clickDuringInitHarness.startOptions);
    clickDuringInitHarness.app.emit('initialized');
    await waitFor(function () {
        return clickDuringInitHarness.counts('app.initialized') === 1;
    }, 'deferred initialized call');
    clickDuringInitHarness.app.emit('entryPointExecute', entryUuid);
    await flush();
    assert.strictEqual(clickDuringInitHarness.counts('rhmi.openEntryState:' + entryUuid), 0);
    assert.strictEqual(clickDuringInitHarness.releaseInitialized(), true);
    await waitFor(function () {
        return clickDuringInitHarness.counts('rhmi.openEntryState:' + entryUuid) === 1;
    }, 'entry click during initialization');
    assert.strictEqual(clickDuringInitHarness.counts('app.registerActive'), 1);
    assert.strictEqual(clickDuringInitHarness.counts('app.registerHmiVisible'), 1);
    await clickDuringInitResult.cleanup();

    const nonForegroundHarness = createHarness({ startReason: 'BACKGROUND_SYNC' });
    const nonForegroundResult = await appModule.startApp(nonForegroundHarness.startOptions);
    nonForegroundHarness.app.emit('initialized');
    await waitFor(function () {
        return nonForegroundHarness.counts('app.initialized') === 1 &&
            nonForegroundHarness.counts('runtime.start') === 1;
    }, 'background start with HMI');
    await flush();
    assert.strictEqual(nonForegroundHarness.getCreateRuntimeCount(), 1);
    assert.strictEqual(nonForegroundHarness.counts('entry.setAvailability:ENABLED'), 1);
    assert.strictEqual(nonForegroundHarness.counts('app.registerActive'), 0);
    assert.strictEqual(nonForegroundHarness.counts('app.registerHmiVisible'), 0);
    assert.strictEqual(nonForegroundHarness.counts('rhmi.openEntryState:' + entryUuid), 0,
        'auto-open must be limited to foreground start reasons');
    await nonForegroundResult.cleanup();

    for (let i = 0; i < appModule.START_REASONS.length; i += 1) {
        const reason = appModule.START_REASONS[i];
        const reasonHarness = createHarness({ startReason: reason });
        const reasonResult = await appModule.startApp(reasonHarness.startOptions);
        reasonHarness.app.emit('initialized');
        await waitFor(function () {
            return reasonHarness.counts('rhmi.openEntryState:' + entryUuid) === 1;
        }, 'auto-open for ' + reason);
        assert.strictEqual(reasonHarness.counts('app.registerActive'), 1, reason);
        assert.strictEqual(reasonHarness.counts('app.registerHmiVisible'), 1, reason);
        await reasonResult.cleanup();
    }

    const visibilityReasonHarness = createHarness({ startReason: 'BACKGROUND_SYNC' });
    visibilityReasonHarness.app.getVisibilityData = function () {
        return { reason: 'SPEECH_COMMAND' };
    };
    const visibilityReasonResult = await appModule.startApp(visibilityReasonHarness.startOptions);
    visibilityReasonHarness.app.emit('initialized');
    await waitFor(function () {
        return visibilityReasonHarness.counts('rhmi.openEntryState:' + entryUuid) === 1;
    }, 'auto-open from getVisibilityData reason');
    await visibilityReasonResult.cleanup();

    const runtimeFailHarness = createHarness({
        failRuntimeStart: true,
        startReason: 'ENTRY_POINT'
    });
    const runtimeFailResult = await appModule.startApp(runtimeFailHarness.startOptions);
    runtimeFailHarness.app.emit('initialized');
    await waitFor(function () {
        return runtimeFailHarness.counts('runtime.start') === 1 &&
            runtimeFailHarness.counts('ui.bind') >= 2;
    }, 'runtime failure recovery');
    await flush();
    assert.strictEqual(runtimeFailHarness.counts('app.initialized'), 1,
        'runtime start failure must not block app.initialized');
    assert.strictEqual(runtimeFailHarness.counts('ui.unbind'), 0,
        'runtime start failure must not trigger cleanup');
    assert.strictEqual(runtimeFailHarness.counts('runtime.stop'), 0,
        'runtime start failure must not stop the app');
    await runtimeFailResult.cleanup();

    const queuedHarness = createHarness({ startReason: '' });
    const queuedResult = await appModule.startApp(queuedHarness.startOptions);
    queuedHarness.app.emit('entryPointExecute', entryUuid);
    await flush();
    assert.strictEqual(queuedHarness.counts('rhmi.openEntryState:' + entryUuid), 0,
        'entry execute must be queued before initialization');
    queuedHarness.app.emit('initialized');
    await waitFor(function () {
        return queuedHarness.counts('rhmi.openEntryState:' + entryUuid) === 1;
    }, 'queued entry open');
    assert.strictEqual(queuedHarness.counts('app.registerActive'), 1);
    assert.strictEqual(queuedHarness.counts('app.registerHmiVisible'), 1);
    await queuedResult.cleanup();

    const syncHarness = createHarness({
        emitInitializedInStart: true,
        startReason: 'ENTRY_POINT'
    });
    const syncResult = await appModule.startApp(syncHarness.startOptions);
    await waitFor(function () {
        return syncHarness.counts('app.initialized') === 1 &&
            syncHarness.counts('runtime.start') === 1;
    }, 'synchronous initialized event');
    syncHarness.app.emit('initialized');
    await flush();
    assert.strictEqual(syncHarness.getCreateRuntimeCount(), 1,
        'initialized event during app.start must create one runtime');
    assert.strictEqual(syncHarness.counts('app.initialized'), 1,
        'initialized event during app.start must call app.initialized once');
    await syncResult.cleanup();

    const failingStart = createHarness({ failStart: true });
    const startFailure = await assertRejects(appModule.startApp(failingStart.startOptions));
    assert.strictEqual(startFailure.message, 'app start failed');
    failingStart.app.emit('initialized');
    await flush();
    assert.strictEqual(failingStart.getCreateRuntimeCount(), 0,
        'cleanup after app.start failure must prevent further lifecycle work');
    assert.strictEqual(failingStart.counts('app.initialized'), 0);

    const shutdownHarness = createHarness({ startReason: 'BOOKMARK' });
    let exited = null;
    shutdownHarness.startOptions.exit = function (code) {
        exited = code;
    };
    const shutdownStart = await appModule.startApp(shutdownHarness.startOptions);
    shutdownHarness.app.emit('initialized');
    await waitFor(function () {
        return shutdownHarness.counts('app.initialized') === 1;
    }, 'shutdown harness initialization');
    shutdownHarness.app.emit('shutdown');
    await waitFor(function () { return exited === 0; }, 'shutdown event');
    assert.strictEqual(shutdownHarness.counts('ui.unbind'), 1);
    assert.strictEqual(shutdownHarness.counts('runtime.stop'), 1);
    await shutdownStart.cleanup();

    const missing = await assertRejects(appModule.startApp({ sdk: {}, app: {} }));
    assert.strictEqual(missing.message, 'OnlineApp is required');

    /* The HMI refuses a tap's entry state after about 10 s; opening the state
     * itself still shows the page. */
    const openFailHarness = createHarness({ startReason: 'ENTRY_POINT', failOpenEntry: true });
    const openFailResult = await appModule.startApp(openFailHarness.startOptions);
    openFailHarness.app.emit('initialized');
    await waitFor(function () {
        return openFailHarness.counts('rhmi.openState:MAIN') === 1;
    }, 'fallback openState after a refused entry state');
    assert.strictEqual(openFailHarness.counts('rhmi.openEntryState:' + entryUuid), 1);
    await openFailResult.cleanup();

    /* A foreground start reports ACTIVE as soon as the app status channel is
     * up, before MainApp would stop the app. */
    const statusHarness = createHarness({ startReason: 'ENTRY_POINT' });
    const statusResult = await appModule.startApp(statusHarness.startOptions);
    statusHarness.app.emit('appStatusProxyReady');
    await waitFor(function () {
        return statusHarness.counts('app.registerActive') === 1;
    }, 'registerActive on appStatusProxyReady');
    statusHarness.app.emit('appStatusProxyReady');
    await flush();
    assert.strictEqual(statusHarness.counts('app.registerActive'), 1,
        'appStatusProxyReady must report active once');
    statusHarness.app.emit('initialized');
    await waitFor(function () {
        return statusHarness.counts('rhmi.openEntryState:' + entryUuid) === 1;
    }, 'lifecycle after appStatusProxyReady');
    assert.strictEqual(statusHarness.counts('app.registerActive'), 1,
        'the lifecycle must not report active a second time');
    await statusResult.cleanup();

    /* A background start never reports ACTIVE. */
    const backgroundStatus = createHarness({ startReason: '' });
    const backgroundStatusResult = await appModule.startApp(backgroundStatus.startOptions);
    backgroundStatus.app.emit('appStatusProxyReady');
    await flush();
    assert.strictEqual(backgroundStatus.counts('app.registerActive'), 0);
    await backgroundStatusResult.cleanup();
};
