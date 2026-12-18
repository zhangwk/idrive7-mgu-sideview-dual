'use strict';

const pathsModule = require('./paths');
const configModule = require('./config');
const configStoreModule = require('./config-store');
const cookieStoreModule = require('./cookie-store');
const indicatorsModule = require('./indicators');
const indicatorAdapterModule = require('./indicator-adapter');
const conflictModule = require('./conflict');
const cameraAdapterModule = require('./camera-adapter');
const cameraSessionModule = require('./camera-session');
const controllerModule = require('./controller');
const controlClientModule = require('./control-client');
const bridgeSupervisorModule = require('./bridge-supervisor');
const platformModule = require('./platform/oap');

function cloneConfig(config) {
    return JSON.parse(JSON.stringify(config));
}

function noopLogger() {
    return {
        info: function () {},
        warn: function () {},
        error: function () {}
    };
}

function endpointReady(endpoint) {
    if (!endpoint || typeof endpoint !== 'object') return false;
    if (endpoint.ready === false || endpoint.connected === false) return false;
    return endpoint.ready === true || endpoint.connected === true || endpoint.ok === true;
}

function createRuntime(options) {
    const opts = options || {};
    const logger = opts.logger || noopLogger();
    const now = opts.now || Date.now;
    const paths = opts.paths || pathsModule.resolvePaths(opts.env);
    const pollMs = opts.pollMs || paths.pollMs || pathsModule.DEFAULT_POLL_MS;
    const scheduleInterval = opts.setInterval || setInterval;
    const cancelInterval = opts.clearInterval || clearInterval;

    const configStore = opts.configStore || configStoreModule.createConfigStore({ dataDir: paths.dataDir });
    let initialConfig = opts.config || opts.initialConfig;
    if (!initialConfig) {
        try { initialConfig = configStore.load(); } catch (err) { initialConfig = null; }
    }
    if (!initialConfig) initialConfig = configModule.DEFAULT_CONFIG;
    initialConfig = configModule.validateConfig(initialConfig);
    let currentConfig = cloneConfig(initialConfig);

    const platform = opts.platform || platformModule.createOapPlatform({
        someip: opts.someip,
        someipBuilders: opts.someipBuilders,
        oapSdk: opts.oapSdk,
        app: opts.app,
        logger: logger,
        configDirs: opts.configDirs,
        fs: opts.fs,
        env: opts.env,
        setImmediate: opts.setImmediate
    });

    const cookieStore = opts.cookieStore || cookieStoreModule.createCookieStore({ dataDir: paths.dataDir });
    let cameraAdapter = null;
    let camera = opts.camera;
    if (!camera) {
        cameraAdapter = opts.cameraAdapter || cameraAdapterModule.createCameraAdapter(
            platform.cameraProxy,
            opts.cameraOptions
        );
        camera = cameraSessionModule.createCameraSession({
            adapter: cameraAdapter,
            cookieStore: cookieStore,
            warmupMs: opts.warmupMs,
            now: now,
            onState: opts.onCameraState,
            getState: function () {
                return platform && typeof platform.getCameraState === 'function' ?
                    platform.getCameraState() : null;
            },
            getProxyState: function () {
                return platform && typeof platform.getCameraProxyState === 'function' ?
                    platform.getCameraProxyState() : null;
            }
        });
    }

    const indicator = opts.indicatorMachine || indicatorsModule.createIndicatorStateMachine({
        holdMs: opts.holdMs
    });
    const indicatorAdapter = opts.indicatorAdapter || indicatorAdapterModule.createIndicatorAdapter(
        platform.lightProxy,
        function (status1, status2) {
            indicator.update(status1, status2, now());
        },
        opts.indicatorOptions
    );

    const control = opts.controlClient || opts.display || controlClientModule.createControlClient({
        socketPath: paths.controlSocket,
        env: opts.env,
        createConnection: opts.createConnection,
        requestTimeoutMs: opts.requestTimeoutMs,
        reconnectMs: opts.reconnectMs,
        setTimeout: opts.setTimeout,
        clearTimeout: opts.clearTimeout
    });
    const display = opts.display || control;
    const bridge = opts.bridgeSupervisor || bridgeSupervisorModule.createBridgeSupervisor({
        spawn: opts.spawn,
        bridgeScript: opts.bridgeScript,
        paths: paths,
        env: opts.env,
        backoffMs: opts.backoffMs,
        setTimeout: opts.setTimeout,
        clearTimeout: opts.clearTimeout
    });
    const findConflicts = opts.findConflicts || function () {
        return conflictModule.findTurnViewConflicts({
            procRoot: opts.procRoot,
            selfPid: opts.selfPid
        });
    };
    const controller = opts.controller || controllerModule.createController({
        camera: camera,
        display: display,
        config: initialConfig,
        indicator: indicator,
        now: now,
        onState: opts.onControllerState
    });

    let ui = opts.ui || null;
    let started = false;
    let stopped = false;
    let stopping = null;
    let timer = null;
    let ticking = false;
    let lastError = null;
    let lastConflicts = [];
    let lastEvent = null;
    let lastBridgeStatus = null;

    function recordError(err) {
        lastError = err && err.message ? err.message : String(err);
    }

    if (control && typeof control.on === 'function') {
        control.on('event', function (event) {
            lastEvent = event || null;
        });
        control.on('unavailable', function (info) {
            lastError = info && info.reason ? String(info.reason) : 'control_unavailable';
        });
        control.on('ready', function () {
            lastError = null;
        });
    }

    function getConfig() {
        return cloneConfig(currentConfig);
    }

    function saveConfig(next) {
        let validated;
        try {
            validated = configModule.validateConfig(next);
        } catch (err) {
            recordError(err);
            return Promise.reject(err);
        }
        return Promise.resolve().then(function () {
            return configStore.save(validated);
        }).catch(function (err) {
            recordError(err);
            throw err;
        });
    }

    function applyConfig(next) {
        let validated;
        try {
            validated = configModule.validateConfig(next);
        } catch (err) {
            recordError(err);
            return Promise.reject(err);
        }
        currentConfig = cloneConfig(validated);
        return Promise.resolve().then(function () {
            return controller.setConfig(validated);
        }).catch(function (err) {
            recordError(err);
            throw err;
        });
    }

    function readConflicts() {
        try {
            const list = findConflicts();
            return Array.isArray(list) ? list : [];
        } catch (err) {
            recordError(err);
            return [];
        }
    }

    function buildContext(conflicts, snapshot) {
        const snap = snapshot || {};
        return {
            cameraState: platform && typeof platform.getCameraState === 'function' ?
                platform.getCameraState() : null,
            expected: {
                active: snap.state === 'ACTIVE',
                perspective: snap.perspective
            },
            parkingActive: false,
            reverseActive: false,
            conflict: !!(conflicts && conflicts.length)
        };
    }

    function recoverEvent(status) {
        if (!lastEvent) return null;
        const code = lastEvent.code || lastEvent.event;
        const bridgeStatus = status || {};
        if (code === 'video_restored') {
            lastEvent = null;
            return null;
        }
        if (code === 'mgu_unavailable' && endpointReady(bridgeStatus.mgu)) {
            lastEvent = null;
            return null;
        }
        if (code === 'cluster_unavailable' && endpointReady(bridgeStatus.cluster)) {
            lastEvent = null;
            return null;
        }
        if (code === 'cluster_no_slot' && endpointReady(bridgeStatus.cluster)) {
            const clusterError = bridgeStatus.cluster && bridgeStatus.cluster.error ?
                String(bridgeStatus.cluster.error).toLowerCase() : '';
            if (clusterError.indexOf('cluster_no_slot') < 0 &&
                clusterError.indexOf('too many video buffers') < 0) {
                lastEvent = null;
                return null;
            }
        }
        if (code === 'frame_stale' && bridgeStatus.frame && bridgeStatus.frame.ok === true) {
            lastEvent = null;
            return null;
        }
        return lastEvent;
    }

    function mergeBridgeStatus(status) {
        const merged = Object.assign({}, status || {});
        const event = recoverEvent(merged);
        if (event) merged.lastEvent = event;
        else delete merged.lastEvent;
        return merged;
    }

    function renderUi(bridgeStatus) {
        if (!ui || typeof ui.render !== 'function') return Promise.resolve();
        const snapshot = controller.snapshot ? controller.snapshot() : null;
        return Promise.resolve(ui.render(snapshot, bridgeStatus || {})).catch(function (err) {
            recordError(err);
        });
    }

    function tick() {
        if (!started || stopped || ticking) return Promise.resolve();
        ticking = true;
        const at = now();
        let snapshot = controller.snapshot ? controller.snapshot() : null;
        return Promise.resolve()
            .then(function () {
                return controller.tick(at);
            })
            .then(function () {
                const conflicts = readConflicts();
                lastConflicts = conflicts;
                snapshot = controller.snapshot ? controller.snapshot() : snapshot;
                return controller.setContext(buildContext(conflicts, snapshot));
            })
            .then(function () {
                if (!control || typeof control.status !== 'function') return null;
                if (typeof control.snapshot === 'function') {
                    const controlState = control.snapshot();
                    if (controlState && controlState.connected === false) return null;
                }
                return Promise.resolve(control.status()).catch(function (err) {
                    recordError(err);
                    return null;
                });
            })
            .then(function (status) {
                const merged = mergeBridgeStatus(status || {});
                lastBridgeStatus = merged;
                return renderUi(merged);
            })
            .catch(function (err) {
                recordError(err);
                return renderUi(lastBridgeStatus || {});
            })
            .then(function () {
                ticking = false;
            });
    }

    function start() {
        if (started) return Promise.resolve(api);
        if (stopping) {
            return stopping.then(function () { return api.start(); });
        }
        stopped = false;
        started = true;
        return Promise.resolve()
            .then(function () {
                lastConflicts = readConflicts();
                if (platform && typeof platform.init === 'function') {
                    return Promise.resolve(platform.init()).catch(function (err) {
                        recordError(err);
                        logger.warn('platform init failed: ' + lastError);
                        return null;
                    });
                }
                return null;
            })
            .then(function () {
                if (camera && typeof camera.recoverStale === 'function') {
                    return Promise.resolve(camera.recoverStale()).catch(function (err) {
                        recordError(err);
                        logger.warn('camera stale recovery failed: ' + lastError);
                        return null;
                    });
                }
                return null;
            })
            .then(function () {
                return bridge && typeof bridge.start === 'function' ? bridge.start() : null;
            })
            .then(function () {
                return control && typeof control.start === 'function' ? control.start() : null;
            })
            .then(function () {
                if (indicatorAdapter && typeof indicatorAdapter.start === 'function') {
                    indicatorAdapter.start();
                }
                if (ui && typeof ui.bind === 'function') ui.bind();
                const snapshot = controller.snapshot ? controller.snapshot() : null;
                return Promise.resolve(controller.setContext(buildContext(lastConflicts, snapshot))).then(function () {
                    timer = scheduleInterval(function () { api.tick(); }, pollMs);
                    return api;
                });
            })
            .catch(function (err) {
                recordError(err);
                started = false;
                return api.stop().then(function () { throw err; });
            });
    }

    function stop() {
        if (stopping) return stopping;
        stopped = true;
        started = false;
        stopping = (function () {
            let chain = Promise.resolve();
            function step(name, fn) {
                chain = chain.then(function () {
                    try {
                        return Promise.resolve(fn()).catch(function (err) {
                            recordError(err);
                            logger.warn('stop ' + name + ' failed: ' + lastError);
                        });
                    } catch (err) {
                        recordError(err);
                        logger.warn('stop ' + name + ' failed: ' + lastError);
                        return null;
                    }
                });
            }
            step('indicator', function () {
                return indicatorAdapter && typeof indicatorAdapter.stop === 'function' ?
                    indicatorAdapter.stop() : null;
            });
            step('controller', function () {
                const stopController = controller && typeof controller.stop === 'function' ?
                    Promise.resolve(controller.stop()) : Promise.resolve();
                return stopController.then(function () {
                    if (camera && typeof camera.cleanupStale === 'function') {
                        return Promise.resolve(camera.cleanupStale()).catch(function (err) {
                            recordError(err);
                            logger.warn('camera stale cleanup failed: ' + lastError);
                        });
                    }
                    return null;
                });
            });
            step('bridge', function () {
                return bridge && typeof bridge.stop === 'function' ? bridge.stop() : null;
            });
            step('control', function () {
                return control && typeof control.close === 'function' ? control.close() : null;
            });
            step('platform', function () {
                return platform && typeof platform.shutdown === 'function' ? platform.shutdown() : null;
            });
            return chain.then(function () {
                if (timer !== null) {
                    cancelInterval(timer);
                    timer = null;
                }
                if (ui && typeof ui.unbind === 'function') {
                    try { ui.unbind(); } catch (err) { recordError(err); }
                }
                return api.snapshot();
            }).then(function (snapshot) {
                stopping = null;
                return snapshot;
            }, function (err) {
                stopping = null;
                throw err;
            });
        })();
        return stopping;
    }

    function attachUi(nextUi) {
        if (ui && ui !== nextUi && typeof ui.unbind === 'function') {
            try { ui.unbind(); } catch (err) { recordError(err); }
        }
        ui = nextUi || null;
        if (started && ui && typeof ui.bind === 'function') ui.bind();
        return api;
    }

    const api = {
        paths: paths,
        configStore: configStore,
        platform: platform,
        camera: camera,
        indicator: indicator,
        indicatorAdapter: indicatorAdapter,
        control: control,
        bridge: bridge,
        controller: controller,
        getConfig: getConfig,
        saveConfig: saveConfig,
        applyConfig: applyConfig,
        attachUi: attachUi,
        start: start,
        stop: stop,
        tick: tick,
        snapshot: function () {
            return {
                started: started,
                stopped: stopped,
                pollMs: pollMs,
                config: getConfig(),
                conflicts: lastConflicts.slice(),
                lastError: lastError,
                lastEvent: lastEvent,
                lastBridgeStatus: lastBridgeStatus,
                controller: controller && typeof controller.snapshot === 'function' ?
                    controller.snapshot() : null,
                control: control && typeof control.snapshot === 'function' ?
                    control.snapshot() : null,
                bridge: bridge && typeof bridge.snapshot === 'function' ?
                    bridge.snapshot() : null,
                platform: platform && typeof platform.snapshot === 'function' ?
                    platform.snapshot() : null
            };
        }
    };

    return api;
}

module.exports = {
    createRuntime: createRuntime
};
