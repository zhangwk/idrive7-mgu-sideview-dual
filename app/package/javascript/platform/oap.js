'use strict';

const fsDefault = require('fs');
const path = require('path');

let defaultOapSdk = null;
try { defaultOapSdk = require('oap-sdk'); } catch (err) { defaultOapSdk = null; }
let defaultSomeip = null;
try { defaultSomeip = require('someip'); } catch (err) { defaultSomeip = null; }

const ICAM_INTERFACE = 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy';
const LIGHT_INTERFACE = 'de.bmw.body.Light';
const ICAM_INSTANCE = '1';
const LIGHT_INSTANCE = '1';
const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_CONFIG_DIRS = [
    path.join(APP_ROOT, 'someipInterfaces'),
    path.resolve(__dirname, '..', '..', 'someipdefs')
];
const WIRE_VALUES = {
    CLIENT_INDIRECT: 1,
    DR_ACTIVE: 51,
    DR_STANDBY: 50,
    MODE_MOSAIK: 50,
    OFF: 0
};
const ATTACH_TYPES = { CLIENT_INDIRECT: 1 };
const CAMERA_APPLICATIONS = { DR_ACTIVE: 51, DR_STANDBY: 50, OFF: 0 };
const CAMERA_MODES = { MODE_MOSAIK: 50 };

function platformError(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
}

function resolveLogger(options) {
    if (options.logger) return options.logger;
    const sdk = options.oapSdk || defaultOapSdk;
    if (sdk && sdk.logging && typeof sdk.logging.getSDKLogger === 'function') {
        try { return sdk.logging.getSDKLogger(); } catch (err) { /* fall back to no-op logger */ }
    }
    return {
        info: function () {},
        warn: function () {},
        error: function () {}
    };
}

function loadConfig(iface, options) {
    const opts = options || {};
    const fs = opts.fs || fsDefault;
    const dirs = opts.configDirs && opts.configDirs.length ? opts.configDirs : DEFAULT_CONFIG_DIRS;
    const filename = iface.replace(/\./g, '_') + '.json';
    let lastError = null;
    for (let i = 0; i < dirs.length; i += 1) {
        const full = path.join(dirs[i], filename);
        try {
            if (typeof fs.existsSync === 'function' && !fs.existsSync(full)) continue;
            return JSON.parse(fs.readFileSync(full, 'utf8'));
        } catch (err) {
            lastError = err;
        }
    }
    const err = platformError('someip_config_missing', 'no SOME/IP config for ' + iface);
    err.lastError = lastError && lastError.message ? lastError.message : null;
    throw err;
}

function createNativeTick(options) {
    const opts = options || {};
    const schedule = opts.setImmediate || setImmediate || function (fn) { setTimeout(fn, 0); };
    let chain = Promise.resolve();
    return function nativeTick(fn) {
        const run = function () {
            return new Promise(function (resolve, reject) {
                schedule(function () {
                    try {
                        Promise.resolve(fn()).then(resolve, reject);
                    } catch (err) {
                        reject(err);
                    }
                });
            });
        };
        const next = chain.then(run, run);
        chain = next.catch(function () {});
        return next;
    };
}

function createProxy(someip, cfg, instance, nativeTick) {
    return nativeTick(function () {
        return Promise.resolve(someip.buildProxy(cfg, String(instance))).then(function (proxy) {
            if (!proxy || typeof proxy.init !== 'function') {
                throw platformError('someip_proxy_invalid', 'SOME/IP proxy has no init()');
            }
            return Promise.resolve(proxy.init()).then(function () { return proxy; });
        });
    });
}

function invokeNative(proxy, method, args) {
    if (!proxy) {
        return Promise.reject(platformError('someip_not_initialized', 'SOME/IP proxy is not initialized'));
    }
    if (typeof proxy[method] === 'function') {
        return Promise.resolve().then(function () { return proxy[method](args); });
    }
    if (proxy._someIpProxy && typeof proxy._someIpProxy.callMethod === 'function') {
        return Promise.resolve().then(function () {
            return proxy._someIpProxy.callMethod(method, args, 10000);
        });
    }
    return Promise.reject(platformError('someip_method_unavailable', 'proxy has no ' + method));
}

function invokeWithEnumFallback(proxy, method, namedArgs, numericArgs) {
    return invokeNative(proxy, method, namedArgs).catch(function (namedError) {
        if (!numericArgs) throw namedError;
        return invokeNative(proxy, method, numericArgs).catch(function (numericError) {
            numericError.namedError = namedError && namedError.message ? namedError.message : String(namedError);
            throw numericError;
        });
    });
}

function wireValue(value, table) {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
        if (Object.prototype.hasOwnProperty.call(table, value)) return table[value];
        const upper = value.toUpperCase();
        if (Object.prototype.hasOwnProperty.call(table, upper)) return table[upper];
    }
    return value;
}

function wirePerspective(value) {
    if (typeof value === 'number') return value;
    const parsed = Number(value);
    return isNaN(parsed) ? value : parsed;
}

function normalizeCameraState(value) {
    let v = value;
    if (Array.isArray(v)) v = v[0];
    if (v && typeof v === 'object' && v.currentState !== undefined) v = v.currentState;
    if (v && typeof v === 'object' && v.v !== undefined) v = v.v;
    if (v && typeof v === 'object' && v.application === undefined &&
        v.value && typeof v.value === 'object') {
        v = v.value;
    }
    if (!v || typeof v !== 'object') return null;
    return {
        application: v.application,
        mode: v.mode,
        perspective: v.perspective
    };
}

function createLightField(getNative, fieldName, logger) {
    let listeners = [];
    let subscribed = false;

    function emit(value) {
        listeners.slice().forEach(function (listener) {
            try { listener(value); } catch (err) {
                logger.warn('SOME/IP light listener failed: ' + (err && err.message ? err.message : err));
            }
        });
    }

    return {
        subscribe: function (listener) {
            if (typeof listener !== 'function') return function () {};
            listeners.push(listener);
            const nativeProxy = getNative();
            if (!subscribed && nativeProxy && typeof nativeProxy.subscribe === 'function') {
                try {
                    const result = nativeProxy.subscribe({ name: fieldName, onReceive: emit });
                    subscribed = true;
                    if (result && typeof result.catch === 'function') {
                        result.catch(function (err) {
                            subscribed = false;
                            logger.warn('SOME/IP subscribe failed for ' + fieldName + ': ' +
                                (err && err.message ? err.message : err));
                        });
                    }
                } catch (err) {
                    logger.warn('SOME/IP subscribe failed for ' + fieldName + ': ' +
                        (err && err.message ? err.message : err));
                }
            }
            let active = true;
            return function () {
                if (!active) return;
                active = false;
                const index = listeners.indexOf(listener);
                if (index >= 0) listeners.splice(index, 1);
            };
        },
        getValue: function () {
            const nativeProxy = getNative();
            if (!nativeProxy || typeof nativeProxy.getValue !== 'function') {
                return Promise.reject(platformError('someip_getter_unavailable', fieldName + ' getter unavailable'));
            }
            return Promise.resolve().then(function () {
                return nativeProxy.getValue(fieldName, 3000);
            });
        }
    };
}

function createOapPlatform(options) {
    const opts = options || {};
    const logger = resolveLogger(opts);
    const someip = opts.someip || defaultSomeip;
    const nativeTick = opts.nativeTick || createNativeTick(opts);
    let cameraNative = null;
    let lightNative = null;
    let cameraState = null;
    let ready = false;
    let lastError = null;
    let initPromise = null;
    let shutdownPromise = null;

    function updateCameraState(value) {
        const normalized = normalizeCameraState(value);
        if (normalized) cameraState = normalized;
    }

    function subscribeCameraState(proxy) {
        if (typeof proxy.subscribe === 'function') {
            try {
                const result = proxy.subscribe({ name: 'currentState', onReceive: updateCameraState });
                if (result && typeof result.catch === 'function') {
                    result.catch(function (err) {
                        logger.warn('ICAM2Proxy currentState subscribe failed: ' +
                            (err && err.message ? err.message : err));
                    });
                }
            } catch (err) {
                logger.warn('ICAM2Proxy currentState subscribe failed: ' +
                    (err && err.message ? err.message : err));
            }
        }
        if (typeof proxy.getValue === 'function') {
            try {
                Promise.resolve(proxy.getValue('currentState', 3000)).then(updateCameraState, function (err) {
                    logger.warn('ICAM2Proxy currentState read failed: ' +
                        (err && err.message ? err.message : err));
                });
            } catch (err) {
                logger.warn('ICAM2Proxy currentState read failed: ' +
                    (err && err.message ? err.message : err));
            }
        }
    }

    const cameraProxy = {
        clientAttach: function (args) {
            const input = args || {};
            const type = input.type === undefined ? 'CLIENT_INDIRECT' : input.type;
            return invokeWithEnumFallback(cameraNative, 'clientAttach',
                { type: type },
                { type: wireValue(type, ATTACH_TYPES) });
        },
        changeState: function (args) {
            const input = args || {};
            const desired = input.desiredState || {};
            const application = desired.application === undefined ? 'DR_STANDBY' : desired.application;
            const mode = desired.mode === undefined ? 'MODE_MOSAIK' : desired.mode;
            const perspective = desired.perspective;
            return invokeWithEnumFallback(cameraNative, 'changeState',
                {
                    cookie: input.cookie,
                    desiredState: {
                        application: application,
                        mode: mode,
                        perspective: perspective
                    }
                },
                {
                    cookie: input.cookie,
                    desiredState: {
                        application: wireValue(application, CAMERA_APPLICATIONS),
                        mode: wireValue(mode, CAMERA_MODES),
                        perspective: wirePerspective(perspective)
                    }
                });
        },
        clientDetach: function (args) {
            const input = args || {};
            return invokeWithEnumFallback(cameraNative, 'clientDetach', { cookie: input.cookie }, null);
        }
    };

    const lightProxy = {
        StatusFunctionsIndicators: createLightField(function () { return lightNative; },
            'StatusFunctionsIndicators', logger),
        StatusFunctionsIndicators2: createLightField(function () { return lightNative; },
            'StatusFunctionsIndicators2', logger)
    };

    const api = {
        init: function () {
            if (ready) return Promise.resolve(api);
            if (initPromise) return initPromise;
            if (!someip || typeof someip.buildProxy !== 'function') {
                const err = platformError('someip_unavailable', 'someip module is unavailable');
                lastError = err.message;
                return Promise.reject(err);
            }
            let cameraCfg;
            let lightCfg;
            try {
                cameraCfg = loadConfig(ICAM_INTERFACE, opts);
                lightCfg = loadConfig(LIGHT_INTERFACE, opts);
            } catch (err) {
                lastError = err.message;
                return Promise.reject(err);
            }
            initPromise = createProxy(someip, cameraCfg, ICAM_INSTANCE, nativeTick).then(function (proxy) {
                cameraNative = proxy;
                return createProxy(someip, lightCfg, LIGHT_INSTANCE, nativeTick);
            }).then(function (proxy) {
                lightNative = proxy;
                subscribeCameraState(cameraNative);
                ready = true;
                lastError = null;
                return api;
            }).catch(function (err) {
                lastError = err && err.message ? err.message : String(err);
                const pending = cameraNative;
                cameraNative = null;
                lightNative = null;
                if (pending && typeof pending.shutdown === 'function') {
                    try { pending.shutdown(); } catch (cleanupErr) { /* best effort */ }
                }
                initPromise = null;
                throw err;
            });
            return initPromise;
        },
        getCameraState: function () {
            if (!cameraState) return null;
            return {
                application: cameraState.application,
                mode: cameraState.mode,
                perspective: cameraState.perspective
            };
        },
        cameraProxy: cameraProxy,
        lightProxy: lightProxy,
        shutdown: function () {
            if (shutdownPromise) return shutdownPromise;
            shutdownPromise = (function () {
                const proxies = [lightNative, cameraNative];
                let chain = Promise.resolve();
                proxies.forEach(function (proxy) {
                    if (!proxy || typeof proxy.shutdown !== 'function') return;
                    chain = chain.then(function () {
                        return nativeTick(function () { return proxy.shutdown(); }).catch(function (err) {
                            logger.warn('SOME/IP proxy shutdown failed: ' +
                                (err && err.message ? err.message : err));
                        });
                    });
                });
                return chain.then(function () {
                    lightNative = null;
                    cameraNative = null;
                    cameraState = null;
                    ready = false;
                    initPromise = null;
                    shutdownPromise = null;
                });
            })();
            return shutdownPromise;
        },
        snapshot: function () {
            return {
                ready: ready,
                camera: !!cameraNative,
                light: !!lightNative,
                cameraState: api.getCameraState(),
                lastError: lastError
            };
        }
    };

    return api;
}

module.exports = {
    ICAM_INTERFACE: ICAM_INTERFACE,
    LIGHT_INTERFACE: LIGHT_INTERFACE,
    ICAM_INSTANCE: ICAM_INSTANCE,
    LIGHT_INSTANCE: LIGHT_INSTANCE,
    APP_ROOT: APP_ROOT,
    DEFAULT_CONFIG_DIRS: DEFAULT_CONFIG_DIRS,
    WIRE_VALUES: WIRE_VALUES,
    createOapPlatform: createOapPlatform
};
