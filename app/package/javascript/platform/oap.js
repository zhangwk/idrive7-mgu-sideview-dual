'use strict';

const path = require('path');

let defaultOapSdk = null;
try { defaultOapSdk = require('oap-sdk'); } catch (err) { defaultOapSdk = null; }
let defaultSomeipBuilders = defaultOapSdk && defaultOapSdk.someipBuilders ?
    defaultOapSdk.someipBuilders : null;

const ICAM_INTERFACE = 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy';
const LIGHT_INTERFACE = 'de.bmw.body.Light';
const ICAM_INSTANCE = '1';
const LIGHT_INSTANCE = '1';
const APP_ROOT = path.resolve(__dirname, '..', '..');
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

function noopLogger() {
    return {
        info: function () {},
        warn: function () {},
        error: function () {}
    };
}

function resolveLogger(options) {
    if (options.logger) return options.logger;
    const sdk = options.oapSdk !== undefined ? options.oapSdk : defaultOapSdk;
    if (sdk && sdk.logging && typeof sdk.logging.getSDKLogger === 'function') {
        try { return sdk.logging.getSDKLogger(); } catch (err) { return noopLogger(); }
    }
    return noopLogger();
}

function logWarning(logger, message, err) {
    if (!logger || typeof logger.warn !== 'function') return;
    const detail = err && err.message ? err.message : (err ? String(err) : '');
    try {
        logger.warn(message + (detail ? ' ' + detail : ''));
    } catch (ignore) {
        /* logging must never break the platform adapter */
    }
}

function hasTypedBuilder(value) {
    return !!(value && (typeof value.buildTypedProxy === 'function' ||
        typeof value.buildAndInitTypedProxy === 'function'));
}

function resolveSomeipBuilders(options) {
    const opts = options || {};
    if (hasTypedBuilder(opts.someipBuilders)) return opts.someipBuilders;
    const sdk = opts.oapSdk !== undefined ? opts.oapSdk : defaultOapSdk;
    if (sdk && hasTypedBuilder(sdk.someipBuilders)) return sdk.someipBuilders;
    if (hasTypedBuilder(sdk)) return sdk;
    if (hasTypedBuilder(defaultSomeipBuilders)) return defaultSomeipBuilders;
    if (hasTypedBuilder(opts.someip)) return opts.someip;
    if (opts.someip && hasTypedBuilder(opts.someip.someipBuilders)) {
        return opts.someip.someipBuilders;
    }
    return null;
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

/* The oap-sdk on the unit offers buildTypedProxy(interface, instance), whose
 * proxy is finished with init() and waitUntilAvailable(). Older shapes and
 * the mocks use buildAndInitTypedProxy(interface, instance, timeout). */
function buildTypedProxyWith(builders, iface, instance) {
    if (typeof builders.buildTypedProxy === 'function') {
        return Promise.resolve().then(function () {
            return builders.buildTypedProxy(iface, String(instance));
        }).then(function (proxy) {
            if (!proxy) return proxy;
            return Promise.resolve().then(function () {
                return typeof proxy.init === 'function' ? proxy.init() : null;
            }).then(function () {
                if (typeof proxy.waitUntilAvailable !== 'function') return null;
                return new Promise(function (resolve) {
                    let settled = false;
                    const finish = function () {
                        if (settled) return;
                        settled = true;
                        clearTimeout(timer);
                        resolve(null);
                    };
                    const timer = setTimeout(finish, 5000);
                    Promise.resolve().then(function () {
                        return proxy.waitUntilAvailable();
                    }).then(finish, finish);
                });
            }).then(function () {
                return proxy;
            });
        });
    }
    return Promise.resolve().then(function () {
        return builders.buildAndInitTypedProxy(iface, String(instance), 10000);
    });
}

function createProxy(builders, iface, instance, nativeTick) {
    return nativeTick(function () {
        return buildTypedProxyWith(builders, iface, instance).then(function (proxy) {
            if (!proxy || (typeof proxy !== 'object' && typeof proxy !== 'function')) {
                throw platformError('someip_proxy_invalid', 'SOME/IP typed proxy is invalid');
            }
            return proxy;
        });
    });
}

function invokeNative(proxy, method, args) {
    if (!proxy) {
        return Promise.reject(platformError('someip_not_initialized', 'SOME/IP proxy is not initialized'));
    }
    if (typeof proxy[method] === 'function') {
        return Promise.resolve().then(function () {
            return proxy[method](args);
        });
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

function firstPresent(value) {
    if (!Array.isArray(value)) return value;
    for (let i = 0; i < value.length; i += 1) {
        if (value[i] !== undefined && value[i] !== null) return value[i];
    }
    return undefined;
}

function unwrapSomeipScalar(value) {
    let current = value;
    for (let depth = 0; depth < 16; depth += 1) {
        if (Array.isArray(current)) {
            current = firstPresent(current);
            if (current === undefined) return null;
            continue;
        }
        if (!current || typeof current !== 'object') return current;
        if (current.currentState !== undefined) {
            current = current.currentState;
            continue;
        }
        if (current.v !== undefined) {
            current = current.v;
            continue;
        }
        if (current.name !== undefined) {
            current = current.name;
            continue;
        }
        if (current.value !== undefined) {
            current = current.value;
            continue;
        }
        return current;
    }
    return null;
}

function unwrapCameraPayload(value) {
    let current = value;
    for (let depth = 0; depth < 16; depth += 1) {
        if (Array.isArray(current)) {
            current = firstPresent(current);
            if (current === undefined) return null;
            continue;
        }
        if (!current || typeof current !== 'object') return current;
        if (current.currentState !== undefined) {
            current = current.currentState;
            continue;
        }
        if (current.v !== undefined) {
            current = current.v;
            continue;
        }
        if (current.application !== undefined) return current;
        if (current.value !== undefined) {
            current = current.value;
            continue;
        }
        if (current.name !== undefined) {
            current = current.name;
            continue;
        }
        return current;
    }
    return null;
}

function normalizeCameraState(value) {
    const payload = unwrapCameraPayload(value);
    if (payload === undefined || payload === null) return null;
    if (!payload || typeof payload !== 'object') return payload;
    if (payload.application === undefined) {
        const scalar = unwrapSomeipScalar(payload);
        return scalar && typeof scalar === 'object' ? null : scalar;
    }
    return {
        application: unwrapSomeipScalar(payload.application),
        mode: unwrapSomeipScalar(payload.mode),
        perspective: unwrapSomeipScalar(payload.perspective)
    };
}

function normalizeCameraProxyState(value) {
    const normalized = unwrapSomeipScalar(value);
    if (normalized === undefined || normalized === null) return null;
    if (normalized && typeof normalized === 'object') return Object.assign({}, normalized);
    return normalized;
}

function normalizeStreamInfo(value) {
    let current = value;
    for (let depth = 0; depth < 16; depth += 1) {
        if (Array.isArray(current)) {
            current = firstPresent(current);
            if (current === undefined) return null;
            continue;
        }
        if (!current || typeof current !== 'object') return null;
        if (current.imageWidth !== undefined ||
            current.imageHeight !== undefined ||
            current.framesPerSecond !== undefined) {
            return Object.assign({}, current);
        }
        if (current.currentState !== undefined) {
            current = current.currentState;
            continue;
        }
        if (current.v !== undefined) {
            current = current.v;
            continue;
        }
        if (current.value !== undefined) {
            current = current.value;
            continue;
        }
        return Object.assign({}, current);
    }
    return null;
}

function safeUnsubscribe(field, value, logger, label) {
    return Promise.resolve().then(function () {
        if (typeof value === 'function') return value();
        if (field && typeof field.unsubscribe === 'function' &&
            value !== undefined && value !== null) {
            return field.unsubscribe(value);
        }
        return null;
    }).catch(function (err) {
        logWarning(logger, label, err);
    });
}

function createFieldSubscription(field, listener, logger, label) {
    let cancelled = false;
    let off = null;
    let hasId = false;
    let subscriptionId = null;
    let pending = null;

    if (!field || typeof field.subscribe !== 'function') {
        return { cancel: function () { return Promise.resolve(); } };
    }

    let result;
    try {
        result = field.subscribe(listener);
    } catch (err) {
        logWarning(logger, label, err);
        return { cancel: function () { return Promise.resolve(); } };
    }

    if (typeof result === 'function') {
        off = result;
    } else if (result && typeof result.then === 'function') {
        pending = Promise.resolve(result).then(function (value) {
            pending = null;
            if (cancelled) return safeUnsubscribe(field, value, logger, label);
            if (typeof value === 'function') {
                off = value;
            } else {
                subscriptionId = value;
                hasId = true;
            }
            return null;
        }, function (err) {
            pending = null;
            logWarning(logger, label, err);
            return null;
        });
    } else if (result !== undefined && result !== null) {
        subscriptionId = result;
        hasId = true;
    }

    return {
        cancel: function () {
            if (cancelled) return pending || Promise.resolve();
            cancelled = true;
            if (off) {
                const fn = off;
                off = null;
                return Promise.resolve().then(function () {
                    return fn();
                }).catch(function (err) {
                    logWarning(logger, label, err);
                });
            }
            if (hasId) {
                const value = subscriptionId;
                hasId = false;
                subscriptionId = null;
                return safeUnsubscribe(field, value, logger, label);
            }
            if (pending) return pending;
            return Promise.resolve();
        }
    };
}

function createLightField(getNative, fieldName, logger) {
    const log = logger || noopLogger();
    let listeners = [];
    let nativeSubscription = null;

    function emit(value) {
        listeners.slice().forEach(function (listener) {
            try {
                listener(value);
            } catch (err) {
                logWarning(log, 'SOME/IP light listener failed:', err);
            }
        });
    }

    function getField() {
        const nativeProxy = getNative();
        if (!nativeProxy) return null;
        return nativeProxy[fieldName] || null;
    }

    function ensureNativeSubscription() {
        if (nativeSubscription) return;
        const field = getField();
        if (!field || typeof field.subscribe !== 'function') return;
        nativeSubscription = createFieldSubscription(
            field,
            emit,
            log,
            'SOME/IP subscribe failed for ' + fieldName + ':'
        );
    }

    function cancelNativeSubscription() {
        const current = nativeSubscription;
        nativeSubscription = null;
        if (!current) return Promise.resolve();
        return Promise.resolve().then(function () {
            return current.cancel();
        }).catch(function (err) {
            logWarning(log, 'SOME/IP unsubscribe failed for ' + fieldName + ':', err);
        });
    }

    return {
        subscribe: function (listener) {
            if (typeof listener !== 'function') return function () {};
            listeners.push(listener);
            ensureNativeSubscription();
            let active = true;
            return function () {
                if (!active) return;
                active = false;
                const index = listeners.indexOf(listener);
                if (index >= 0) listeners.splice(index, 1);
                if (!listeners.length) {
                    cancelNativeSubscription().catch(function () {});
                }
            };
        },
        getValue: function () {
            const field = getField();
            if (!field || typeof field.getValue !== 'function') {
                return Promise.reject(platformError(
                    'someip_getter_unavailable',
                    fieldName + ' getter unavailable'
                ));
            }
            return Promise.resolve().then(function () {
                return field.getValue(3000);
            });
        },
        cancel: function () {
            listeners = [];
            return cancelNativeSubscription();
        }
    };
}

function createOapPlatform(options) {
    const opts = options || {};
    const logger = resolveLogger(opts);
    const someipBuilders = resolveSomeipBuilders(opts);
    const nativeTick = opts.nativeTick || createNativeTick(opts);
    let cameraNative = null;
    let lightNative = null;
    let cameraSubscriptions = [];
    let cameraState = null;
    let cameraProxyState = null;
    let streamInfo = null;
    let ready = false;
    let lastError = null;
    let initPromise = null;
    let shutdownPromise = null;

    function updateCameraState(value) {
        if (!cameraNative) return;
        const normalized = normalizeCameraState(value);
        if (normalized !== null && normalized !== undefined) cameraState = normalized;
    }

    function updateCameraProxyState(value) {
        if (!cameraNative) return;
        const normalized = normalizeCameraProxyState(value);
        if (normalized !== null && normalized !== undefined) cameraProxyState = normalized;
    }

    function updateStreamInfo(value) {
        if (!cameraNative) return;
        const normalized = normalizeStreamInfo(value);
        if (normalized !== null && normalized !== undefined) streamInfo = normalized;
    }

    function subscribeCameraField(field, listener, label) {
        if (!field) return;
        if (typeof field.subscribe === 'function') {
            cameraSubscriptions.push(createFieldSubscription(
                field,
                listener,
                logger,
                label + ' subscribe failed:'
            ));
        }
        if (typeof field.getValue === 'function') {
            Promise.resolve().then(function () {
                return field.getValue(3000);
            }).then(function (value) {
                if (cameraNative) listener(value);
            }, function (err) {
                logWarning(logger, label + ' read failed:', err);
            });
        }
    }

    function subscribeCameraState(proxy) {
        if (!proxy) return;
        subscribeCameraField(proxy.currentState, updateCameraState,
            'ICAM2Proxy currentState');
        subscribeCameraField(proxy.cameraProxyState, updateCameraProxyState,
            'ICAM2Proxy cameraProxyState');
        subscribeCameraField(proxy.streamInfo, updateStreamInfo,
            'ICAM2Proxy streamInfo');
    }

    function cancelCameraSubscriptions() {
        const current = cameraSubscriptions;
        cameraSubscriptions = [];
        return Promise.all(current.map(function (subscription) {
            return Promise.resolve().then(function () {
                return subscription.cancel();
            }).catch(function (err) {
                logWarning(logger, 'ICAM2Proxy unsubscribe failed:', err);
            });
        }));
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

    function cancelAllSubscriptions() {
        const jobs = [cancelCameraSubscriptions()];
        jobs.push(lightProxy.StatusFunctionsIndicators.cancel());
        jobs.push(lightProxy.StatusFunctionsIndicators2.cancel());
        return Promise.all(jobs.map(function (job) {
            return Promise.resolve(job).catch(function (err) {
                logWarning(logger, 'SOME/IP unsubscribe failed:', err);
            });
        }));
    }

    const api = {
        init: function () {
            if (ready) return Promise.resolve(api);
            if (initPromise) return initPromise;
            if (!someipBuilders) {
                const err = platformError(
                    'someip_unavailable',
                    'SOME/IP typed proxy builder is unavailable'
                );
                lastError = err.message;
                return Promise.reject(err);
            }
            initPromise = createProxy(someipBuilders, ICAM_INTERFACE, ICAM_INSTANCE, nativeTick)
                .then(function (proxy) {
                    cameraNative = proxy;
                    return createProxy(someipBuilders, LIGHT_INTERFACE, LIGHT_INSTANCE, nativeTick);
                })
                .then(function (proxy) {
                    lightNative = proxy;
                    subscribeCameraState(cameraNative);
                    ready = true;
                    lastError = null;
                    return api;
                })
                .catch(function (err) {
                    lastError = err && err.message ? err.message : String(err);
                    const pendingCamera = cameraNative;
                    cameraNative = null;
                    lightNative = null;
                    cancelCameraSubscriptions().catch(function () {});
                    if (pendingCamera && typeof pendingCamera.shutdown === 'function') {
                        try { pendingCamera.shutdown(); } catch (cleanupErr) { /* best effort */ }
                    }
                    initPromise = null;
                    throw err;
                });
            return initPromise;
        },
        getCameraState: function () {
            if (cameraState === null || cameraState === undefined) return null;
            if (!cameraState || typeof cameraState !== 'object') return cameraState;
            return {
                application: cameraState.application,
                mode: cameraState.mode,
                perspective: cameraState.perspective
            };
        },
        getCameraProxyState: function () {
            if (cameraProxyState === null || cameraProxyState === undefined) return null;
            if (cameraProxyState && typeof cameraProxyState === 'object') {
                return Object.assign({}, cameraProxyState);
            }
            return cameraProxyState;
        },
        getStreamInfo: function () {
            if (!streamInfo || typeof streamInfo !== 'object') return streamInfo;
            return Object.assign({}, streamInfo);
        },
        cameraProxy: cameraProxy,
        lightProxy: lightProxy,
        shutdown: function () {
            if (shutdownPromise) return shutdownPromise;
            shutdownPromise = cancelAllSubscriptions().then(function () {
                const proxies = [lightNative, cameraNative];
                let chain = Promise.resolve();
                proxies.forEach(function (proxy) {
                    if (!proxy || typeof proxy.shutdown !== 'function') return;
                    chain = chain.then(function () {
                        return nativeTick(function () { return proxy.shutdown(); }).catch(function (err) {
                            logWarning(logger, 'SOME/IP proxy shutdown failed:', err);
                        });
                    });
                });
                return chain;
            }).then(function () {
                lightNative = null;
                cameraNative = null;
                cameraState = null;
                cameraProxyState = null;
                streamInfo = null;
                ready = false;
                initPromise = null;
                shutdownPromise = null;
            });
            return shutdownPromise;
        },
        snapshot: function () {
            return {
                ready: ready,
                camera: !!cameraNative,
                light: !!lightNative,
                cameraState: api.getCameraState(),
                cameraProxyState: api.getCameraProxyState(),
                streamInfo: api.getStreamInfo(),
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
    WIRE_VALUES: WIRE_VALUES,
    createOapPlatform: createOapPlatform
};
