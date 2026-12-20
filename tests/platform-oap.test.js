'use strict';

const assert = require('assert');
const path = require('path');
const platformModule = require('../app/package/javascript/platform/oap');

function flush() {
    return Promise.resolve().then(function () {
        return Promise.resolve();
    }).then(function () {
        return Promise.resolve();
    }).then(function () {
        return Promise.resolve();
    });
}

async function expectRejection(promise) {
    let error = null;
    try {
        await promise;
    } catch (err) {
        error = err;
    }
    assert.ok(error, 'expected promise to reject');
    return error;
}

function createField(state, name, options) {
    const opts = options || {};
    const calls = {
        subscribe: 0,
        getValue: [],
        unsubscribe: []
    };
    const field = {
        calls: calls,
        subscribe: function (listener) {
            calls.subscribe += 1;
            state.listeners[name] = listener;
            if (typeof opts.subscribeResult !== 'undefined') return opts.subscribeResult;
            return function () {
                calls.unsubscribe.push('off');
                return Promise.resolve();
            };
        },
        getValue: function (timeout) {
            calls.getValue.push(timeout);
            if (opts.noGetter) {
                return Promise.reject(new Error(name + ' has no getter'));
            }
            if (typeof opts.value !== 'undefined') return Promise.resolve(opts.value);
            return Promise.resolve(0);
        },
        unsubscribe: function (id) {
            calls.unsubscribe.push(id);
            return Promise.resolve();
        }
    };
    if (opts.noGetter) delete field.getValue;
    return field;
}

function createProxy(state, kind, options) {
    const opts = options || {};
    const calls = {
        init: 0,
        shutdown: 0,
        clientAttach: [],
        changeState: [],
        clientDetach: [],
        callMethod: []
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
            return Promise.resolve();
        }
    };

    if (kind === 'camera') {
        const cameraStateValue = typeof opts.cameraStateValue !== 'undefined' ?
            opts.cameraStateValue : {
                application: 'DR_STANDBY',
                mode: 'MODE_MOSAIK',
                perspective: 7
            };
        proxy.currentState = createField(state, 'currentState', {
            subscribeResult: opts.cameraSubscribeResult,
            value: cameraStateValue
        });
        proxy.cameraProxyState = createField(state, 'cameraProxyState', {
            subscribeResult: opts.cameraSubscribeResult,
            value: typeof opts.cameraProxyStateValue !== 'undefined' ?
                opts.cameraProxyStateValue : 'READY'
        });
        proxy.streamInfo = createField(state, 'streamInfo', {
            subscribeResult: opts.cameraSubscribeResult,
            value: typeof opts.streamInfoValue !== 'undefined' ?
                opts.streamInfoValue : {
                    imageWidth: 1920,
                    imageHeight: 720,
                    framesPerSecond: 30
                }
        });
    } else {
        proxy.StatusFunctionsIndicators = createField(state, 'StatusFunctionsIndicators', {
            subscribeResult: opts.lightSubscribeResult,
            noGetter: opts.noLightGetter,
            value: 11
        });
        proxy.StatusFunctionsIndicators2 = createField(state, 'StatusFunctionsIndicators2', {
            subscribeResult: opts.lightSubscribeResult,
            value: 22
        });
    }

    if (opts.callMethodFallback) {
        proxy._someIpProxy = {
            callMethod: function (method, args, timeout) {
                calls.callMethod.push([method, args, timeout]);
                return Promise.resolve(method === 'clientAttach' ? 7 : null);
            }
        };
        return proxy;
    }

    proxy.clientAttach = function (args) {
        calls.clientAttach.push(args);
        if (opts.failNamed && args && typeof args.type === 'string') {
            return Promise.reject(new Error('named attach unsupported'));
        }
        return Promise.resolve(7);
    };
    proxy.changeState = function (args) {
        calls.changeState.push(args);
        if (opts.failNamed && args && args.desiredState &&
            typeof args.desiredState.application === 'string') {
            return Promise.reject(new Error('named state unsupported'));
        }
        return Promise.resolve(null);
    };
    proxy.clientDetach = function (args) {
        calls.clientDetach.push(args);
        return Promise.resolve(null);
    };
    return proxy;
}

function createPlatform(options) {
    const opts = options || {};
    const state = { listeners: {}, builds: [], warnings: [] };
    const camera = createProxy(state, 'camera', opts);
    const light = createProxy(state, 'light', opts);
    const builders = {
        buildAndInitTypedProxy: function (iface, instance, timeout) {
            state.builds.push([iface, instance, timeout]);
            if (iface === platformModule.ICAM_INTERFACE) return Promise.resolve(camera);
            if (iface === platformModule.LIGHT_INTERFACE) return Promise.resolve(light);
            return Promise.reject(new Error('unknown interface ' + iface));
        }
    };
    const logger = {
        info: function () {},
        warn: function (message) { state.warnings.push(message); },
        error: function () {}
    };
    const fs = {
        existsSync: function () {
            throw new Error('SOME/IP config JSON must not be read');
        },
        readFileSync: function () {
            throw new Error('SOME/IP config JSON must not be read');
        }
    };
    const platform = platformModule.createOapPlatform({
        someipBuilders: builders,
        logger: logger,
        fs: fs,
        nativeTick: function (fn) { return Promise.resolve().then(fn); }
    });
    return { platform: platform, state: state, camera: camera, light: light };
}

module.exports = async function run() {
    assert.strictEqual(platformModule.ICAM_INTERFACE,
        'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy');
    assert.strictEqual(platformModule.LIGHT_INTERFACE, 'de.bmw.body.Light');
    assert.strictEqual(platformModule.ICAM_INSTANCE, '1');
    assert.strictEqual(platformModule.LIGHT_INSTANCE, '1');
    assert.strictEqual(platformModule.APP_ROOT, path.resolve(__dirname, '..', 'app', 'package'));
    assert.deepStrictEqual(platformModule.WIRE_VALUES, {
        CLIENT_INDIRECT: 1,
        DR_ACTIVE: 51,
        DR_STANDBY: 50,
        MODE_MOSAIK: 50,
        OFF: 0
    });

    const fixture = createPlatform({ failNamed: true });
    const platform = fixture.platform;
    await platform.init();

    assert.deepStrictEqual(fixture.state.builds, [
        ['de.bmw.infotainment.video.cameraproxy.ICAM2Proxy', '1', 10000],
        ['de.bmw.body.Light', '1', 10000]
    ]);
    assert.strictEqual(fixture.camera.calls.init, 0, 'typed builder already initializes proxies');
    assert.strictEqual(fixture.light.calls.init, 0, 'typed builder already initializes proxies');
    assert.strictEqual(fixture.camera.currentState.calls.subscribe, 1);
    assert.strictEqual(fixture.camera.cameraProxyState.calls.subscribe, 1);
    assert.strictEqual(fixture.camera.streamInfo.calls.subscribe, 1);
    assert.deepStrictEqual(fixture.camera.currentState.calls.getValue, [3000]);
    assert.deepStrictEqual(fixture.camera.cameraProxyState.calls.getValue, [3000]);
    assert.deepStrictEqual(fixture.camera.streamInfo.calls.getValue, [3000]);
    await flush();
    assert.deepStrictEqual(platform.getCameraState(), {
        application: 'DR_STANDBY',
        mode: 'MODE_MOSAIK',
        perspective: 7
    });
    assert.strictEqual(platform.getCameraProxyState(), 'READY');
    assert.deepStrictEqual(platform.getStreamInfo(), {
        imageWidth: 1920,
        imageHeight: 720,
        framesPerSecond: 30
    });
    assert.deepStrictEqual(platform.snapshot(), {
        ready: true,
        camera: true,
        light: true,
        cameraState: {
            application: 'DR_STANDBY',
            mode: 'MODE_MOSAIK',
            perspective: 7
        },
        cameraProxyState: 'READY',
        streamInfo: {
            imageWidth: 1920,
            imageHeight: 720,
            framesPerSecond: 30
        },
        lastError: null
    });

    fixture.state.listeners.currentState(51);
    assert.strictEqual(platform.getCameraState(), 51);
    fixture.state.listeners.currentState({
        currentState: {
            application: { v: 51 },
            mode: { name: 50 },
            perspective: { value: 4 }
        }
    });
    assert.deepStrictEqual(platform.getCameraState(), {
        application: 51,
        mode: 50,
        perspective: 4
    });
    fixture.state.listeners.cameraProxyState({ currentState: { name: 'READY' } });
    assert.strictEqual(platform.getCameraProxyState(), 'READY');
    fixture.state.listeners.streamInfo({
        currentState: [{
            imageWidth: 1280,
            imageHeight: 720,
            framesPerSecond: 30
        }]
    });
    assert.deepStrictEqual(platform.getStreamInfo(), {
        imageWidth: 1280,
        imageHeight: 720,
        framesPerSecond: 30
    });

    const cookie = await platform.cameraProxy.clientAttach({ type: 'CLIENT_INDIRECT' });
    assert.strictEqual(cookie, 7);
    assert.strictEqual(fixture.camera.calls.clientAttach.length, 2);
    assert.deepStrictEqual(fixture.camera.calls.clientAttach[0], { type: 'CLIENT_INDIRECT' });
    assert.deepStrictEqual(fixture.camera.calls.clientAttach[1], { type: 1 });

    await platform.cameraProxy.changeState({
        cookie: cookie,
        desiredState: {
            application: 'DR_ACTIVE',
            mode: 'MODE_MOSAIK',
            perspective: 3
        }
    });
    assert.deepStrictEqual(fixture.camera.calls.changeState[1], {
        cookie: 7,
        desiredState: { application: 51, mode: 50, perspective: 3 }
    });

    const lightValue = await platform.lightProxy.StatusFunctionsIndicators.getValue();
    assert.strictEqual(lightValue, 11);
    assert.deepStrictEqual(fixture.light.StatusFunctionsIndicators.calls.getValue, [3000]);

    const off = platform.lightProxy.StatusFunctionsIndicators.subscribe(function () {});
    off();
    await platform.shutdown();
    assert.strictEqual(fixture.camera.currentState.calls.unsubscribe.length, 1);
    assert.strictEqual(fixture.camera.cameraProxyState.calls.unsubscribe.length, 1);
    assert.strictEqual(fixture.camera.streamInfo.calls.unsubscribe.length, 1);
    assert.strictEqual(fixture.light.StatusFunctionsIndicators.calls.unsubscribe.length, 1);
    assert.strictEqual(fixture.camera.calls.shutdown, 1);
    assert.strictEqual(fixture.light.calls.shutdown, 1);

    const fallback = createPlatform({ callMethodFallback: true });
    await fallback.platform.init();
    await fallback.platform.cameraProxy.clientAttach({ type: 1 });
    assert.deepStrictEqual(fallback.camera.calls.callMethod, [
        ['clientAttach', { type: 1 }, 10000]
    ]);
    await fallback.platform.shutdown();

    const noGetter = createPlatform({ noLightGetter: true });
    await noGetter.platform.init();
    const missingGetter = await expectRejection(
        noGetter.platform.lightProxy.StatusFunctionsIndicators.getValue()
    );
    assert.strictEqual(missingGetter.code, 'someip_getter_unavailable');
    await noGetter.platform.shutdown();

    const asyncId = createPlatform({
        cameraSubscribeResult: Promise.resolve(91),
        lightSubscribeResult: Promise.resolve(92)
    });
    await asyncId.platform.init();
    const unsubscribeLight = asyncId.platform.lightProxy.StatusFunctionsIndicators2.subscribe(function () {});
    unsubscribeLight();
    await flush();
    await asyncId.platform.shutdown();
    assert.deepStrictEqual(asyncId.camera.currentState.calls.unsubscribe, [91]);
    assert.deepStrictEqual(asyncId.camera.cameraProxyState.calls.unsubscribe, [91]);
    assert.deepStrictEqual(asyncId.camera.streamInfo.calls.unsubscribe, [91]);
    assert.deepStrictEqual(asyncId.light.StatusFunctionsIndicators2.calls.unsubscribe, [92]);

    const nestedCameraStates = [
        {
            value: 51,
            expected: 51
        },
        {
            value: {
                currentState: {
                    application: { v: 51 },
                    mode: { name: 50 },
                    perspective: { value: 4 }
                }
            },
            expected: { application: 51, mode: 50, perspective: 4 }
        },
        {
            value: {
                currentState: [{
                    application: 'DR_ACTIVE',
                    mode: 'MODE_MOSAIK',
                    perspective: 3
                }]
            },
            expected: { application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: 3 }
        },
        {
            value: {
                v: [{
                    application: 'DR_STANDBY',
                    mode: 'MODE_MOSAIK',
                    perspective: 7
                }]
            },
            expected: { application: 'DR_STANDBY', mode: 'MODE_MOSAIK', perspective: 7 }
        },
        {
            value: {
                value: [{
                    application: 'DR_ACTIVE',
                    mode: 'MODE_MOSAIK',
                    perspective: 4
                }]
            },
            expected: { application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: 4 }
        },
        {
            value: [{
                currentState: {
                    value: [{
                        application: 'DR_STANDBY',
                        mode: 'MODE_MOSAIK',
                        perspective: 3
                    }]
                }
            }],
            expected: { application: 'DR_STANDBY', mode: 'MODE_MOSAIK', perspective: 3 }
        }
    ];
    for (let i = 0; i < nestedCameraStates.length; i += 1) {
        const nested = createPlatform({
            cameraStateValue: nestedCameraStates[i].value
        });
        await nested.platform.init();
        await flush();
        assert.deepStrictEqual(nested.platform.getCameraState(), nestedCameraStates[i].expected);
        await nested.platform.shutdown();
    }

    const unavailable = platformModule.createOapPlatform({
        oapSdk: null,
        someip: null,
        someipBuilders: null,
        nativeTick: function (fn) { return Promise.resolve().then(fn); }
    });
    const unavailableError = await expectRejection(unavailable.init());
    assert.strictEqual(unavailableError.code, 'someip_unavailable');

    /* The oap-sdk on the unit offers buildTypedProxy(iface, instance); the
     * proxy it returns is finished with init() and waitUntilAvailable(). */
    const typedState = { listeners: {}, builds: [], waited: 0 };
    const typedCamera = createProxy(typedState, 'camera', {});
    typedCamera.waitUntilAvailable = function () {
        typedState.waited += 1;
        return Promise.resolve();
    };
    const typedLight = createProxy(typedState, 'light', {});
    typedLight.waitUntilAvailable = function () {
        typedState.waited += 1;
        return Promise.resolve();
    };
    const typedPlatform = platformModule.createOapPlatform({
        someipBuilders: {
            buildTypedProxy: function (iface, instance) {
                typedState.builds.push([iface, instance]);
                if (iface === platformModule.ICAM_INTERFACE) return Promise.resolve(typedCamera);
                if (iface === platformModule.LIGHT_INTERFACE) return Promise.resolve(typedLight);
                return Promise.reject(new Error('unknown interface ' + iface));
            }
        },
        logger: { info: function () {}, warn: function () {}, error: function () {} },
        nativeTick: function (fn) { return Promise.resolve().then(fn); }
    });
    await typedPlatform.init();
    assert.deepStrictEqual(typedState.builds, [
        ['de.bmw.infotainment.video.cameraproxy.ICAM2Proxy', '1'],
        ['de.bmw.body.Light', '1']
    ]);
    assert.strictEqual(typedCamera.calls.init, 1, 'buildTypedProxy proxies must be initialized');
    assert.strictEqual(typedLight.calls.init, 1, 'buildTypedProxy proxies must be initialized');
    assert.strictEqual(typedState.waited, 2, 'buildTypedProxy proxies wait until available');
    await typedPlatform.shutdown();
};
