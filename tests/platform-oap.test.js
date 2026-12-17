'use strict';
const assert = require('assert');
const path = require('path');
const platformModule = require('../app/package/javascript/platform/oap');

const CAMERA_FILE = 'de_bmw_infotainment_video_cameraproxy_ICAM2Proxy.json';
const LIGHT_FILE = 'de_bmw_body_Light.json';

function createFakeFs(files) {
    return {
        existsSync: function (file) {
            return Object.prototype.hasOwnProperty.call(files, file);
        },
        readFileSync: function (file) {
            if (!Object.prototype.hasOwnProperty.call(files, file)) {
                throw new Error('missing file ' + file);
            }
            return files[file];
        }
    };
}

function createProxy(kind, state) {
    const calls = {
        init: 0,
        shutdown: 0,
        subscribe: [],
        getValue: [],
        clientAttach: [],
        changeState: [],
        clientDetach: []
    };
    const proxy = {
        kind: kind,
        calls: calls,
        init: function () {
            calls.init += 1;
            return Promise.resolve();
        },
        shutdown: function () {
            calls.shutdown += 1;
            if (state.failShutdown) return Promise.reject(new Error(kind + ' shutdown failed'));
            return Promise.resolve();
        },
        subscribe: function (args) {
            calls.subscribe.push(args);
            if (kind === 'camera' && args.name === 'currentState' && args.onReceive) {
                state.cameraReceive = args.onReceive;
            }
            return Promise.resolve();
        },
        getValue: function (name, timeout) {
            calls.getValue.push([name, timeout]);
            if (kind === 'camera' && name === 'currentState') {
                return Promise.resolve(state.cameraValue);
            }
            if (kind === 'light' && name === 'StatusFunctionsIndicators') {
                return Promise.resolve(11);
            }
            return Promise.resolve(22);
        },
        clientAttach: function (args) {
            calls.clientAttach.push(args);
            if (state.failNamed && args && typeof args.type === 'string') {
                return Promise.reject(new Error('named attach unsupported'));
            }
            return Promise.resolve(state.cookie);
        },
        changeState: function (args) {
            calls.changeState.push(args);
            if (state.failNamed && args && args.desiredState &&
                typeof args.desiredState.application === 'string') {
                return Promise.reject(new Error('named state unsupported'));
            }
            return Promise.resolve();
        },
        clientDetach: function (args) {
            calls.clientDetach.push(args);
            return Promise.resolve();
        }
    };
    return proxy;
}

function createPlatform(options) {
    const opts = options || {};
    const state = {
        cookie: opts.cookie === undefined ? 7 : opts.cookie,
        cameraValue: opts.cameraValue || {
            application: 'DR_STANDBY',
            mode: 'MODE_MOSAIK',
            perspective: 7
        },
        failNamed: !!opts.failNamed,
        failShutdown: !!opts.failShutdown
    };
    const builds = [];
    const camera = createProxy('camera', state);
    const light = createProxy('light', state);
    const warnings = [];
    const someip = {
        buildProxy: function (cfg, instance) {
            builds.push([cfg, instance]);
            if (cfg && cfg.interface === 'camera') return Promise.resolve(camera);
            if (cfg && cfg.interface === 'light') return Promise.resolve(light);
            throw new Error('unknown interface');
        }
    };
    const logger = {
        info: function () {},
        warn: function (message) { warnings.push(message); },
        error: function () {}
    };
    const platform = platformModule.createOapPlatform({
        someip: someip,
        logger: logger,
        fs: createFakeFs(opts.files || {}),
        configDirs: opts.configDirs || ['/first', '/second'],
        nativeTick: function (fn) { return Promise.resolve().then(fn); }
    });
    return {
        platform: platform,
        camera: camera,
        light: light,
        builds: builds,
        warnings: warnings,
        state: state
    };
}

module.exports = async function run() {
    assert.strictEqual(platformModule.ICAM_INTERFACE,
        'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy');
    assert.strictEqual(platformModule.LIGHT_INTERFACE, 'de.bmw.body.Light');
    assert.deepStrictEqual(platformModule.WIRE_VALUES, {
        CLIENT_INDIRECT: 1,
        DR_ACTIVE: 51,
        DR_STANDBY: 50,
        MODE_MOSAIK: 50,
        OFF: 0
    });

    const firstDir = '/first';
    const secondDir = '/second';
    const files = {};
    files[path.join(secondDir, CAMERA_FILE)] = JSON.stringify({
        interface: 'camera',
        from: 'second'
    });
    files[path.join(firstDir, LIGHT_FILE)] = JSON.stringify({
        interface: 'light',
        from: 'first'
    });

    const harness = createPlatform({
        files: files,
        configDirs: [firstDir, secondDir],
        cameraValue: {
            currentState: {
                application: 'DR_STANDBY',
                mode: 'MODE_MOSAIK',
                perspective: 7
            }
        }
    });
    await harness.platform.init();
    await harness.platform.init();
    assert.strictEqual(harness.builds.length, 2);
    assert.deepStrictEqual(harness.builds[0], [{
        interface: 'camera',
        from: 'second'
    }, '1']);
    assert.deepStrictEqual(harness.builds[1], [{
        interface: 'light',
        from: 'first'
    }, '1']);
    assert.strictEqual(harness.camera.calls.init, 1);
    assert.strictEqual(harness.light.calls.init, 1);
    assert.strictEqual(harness.platform.snapshot().ready, true);
    assert.strictEqual(harness.platform.snapshot().camera, true);
    assert.strictEqual(harness.platform.snapshot().light, true);

    assert.strictEqual(harness.camera.calls.subscribe.length, 1);
    assert.strictEqual(harness.camera.calls.subscribe[0].name, 'currentState');
    assert.deepStrictEqual(harness.camera.calls.getValue[0], ['currentState', 3000]);
    assert.deepStrictEqual(harness.platform.getCameraState(), {
        application: 'DR_STANDBY',
        mode: 'MODE_MOSAIK',
        perspective: 7
    });
    harness.state.cameraReceive([{
        application: 'DR_ACTIVE',
        mode: 'MODE_MOSAIK',
        perspective: 3
    }]);
    assert.deepStrictEqual(harness.platform.getCameraState(), {
        application: 'DR_ACTIVE',
        mode: 'MODE_MOSAIK',
        perspective: 3
    });

    const attachResult = await harness.platform.cameraProxy.clientAttach({
        type: 'CLIENT_INDIRECT'
    });
    assert.strictEqual(attachResult, 7);
    assert.deepStrictEqual(harness.camera.calls.clientAttach[0], {
        type: 'CLIENT_INDIRECT'
    });

    harness.state.failNamed = true;
    const fallbackAttach = await harness.platform.cameraProxy.clientAttach({
        type: 'CLIENT_INDIRECT'
    });
    assert.strictEqual(fallbackAttach, 7);
    assert.deepStrictEqual(harness.camera.calls.clientAttach[1], {
        type: 'CLIENT_INDIRECT'
    });
    assert.deepStrictEqual(harness.camera.calls.clientAttach[2], { type: 1 });

    await harness.platform.cameraProxy.changeState({
        cookie: 7,
        desiredState: {
            application: 'DR_ACTIVE',
            mode: 'MODE_MOSAIK',
            perspective: 3
        }
    });
    assert.deepStrictEqual(harness.camera.calls.changeState[0], {
        cookie: 7,
        desiredState: {
            application: 'DR_ACTIVE',
            mode: 'MODE_MOSAIK',
            perspective: 3
        }
    });
    assert.deepStrictEqual(harness.camera.calls.changeState[1], {
        cookie: 7,
        desiredState: {
            application: 51,
            mode: 50,
            perspective: 3
        }
    });

    await harness.platform.cameraProxy.changeState({
        cookie: 7,
        desiredState: {
            application: 'DR_STANDBY',
            mode: 'MODE_MOSAIK'
        }
    });
    assert.deepStrictEqual(harness.camera.calls.changeState[3], {
        cookie: 7,
        desiredState: {
            application: 50,
            mode: 50,
            perspective: undefined
        }
    });

    await harness.platform.cameraProxy.clientDetach({ cookie: 7 });
    assert.deepStrictEqual(harness.camera.calls.clientDetach[0], { cookie: 7 });

    const lightListenerValues = [];
    const off = harness.platform.lightProxy.StatusFunctionsIndicators.subscribe(function (value) {
        lightListenerValues.push(value);
    });
    assert.strictEqual(harness.light.calls.subscribe.length, 1);
    assert.strictEqual(harness.light.calls.subscribe[0].name, 'StatusFunctionsIndicators');
    harness.light.calls.subscribe[0].onReceive(1);
    assert.deepStrictEqual(lightListenerValues, [1]);
    off();
    harness.light.calls.subscribe[0].onReceive(2);
    assert.deepStrictEqual(lightListenerValues, [1]);
    assert.strictEqual(await harness.platform.lightProxy.StatusFunctionsIndicators.getValue(), 11);
    assert.deepStrictEqual(harness.light.calls.getValue[0], ['StatusFunctionsIndicators', 3000]);

    harness.state.failShutdown = true;
    const shutdownResult = await harness.platform.shutdown();
    assert.strictEqual(shutdownResult, undefined);
    assert.strictEqual(harness.light.calls.shutdown, 1);
    assert.strictEqual(harness.camera.calls.shutdown, 1);
    assert.ok(harness.warnings.some(function (message) {
        return message.indexOf('camera shutdown failed') >= 0;
    }));
    assert.strictEqual(harness.platform.snapshot().ready, false);
    assert.strictEqual(harness.platform.snapshot().camera, false);
    assert.strictEqual(harness.platform.snapshot().light, false);
    assert.strictEqual(harness.platform.getCameraState(), null);

    const missing = createPlatform({ files: {}, configDirs: ['/none'] });
    let missingError = null;
    try {
        await missing.platform.init();
    } catch (err) {
        missingError = err;
    }
    assert.ok(missingError);
    assert.strictEqual(missingError.code, 'someip_config_missing');
};
