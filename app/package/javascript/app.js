'use strict';

const fs = require('fs');
const path = require('path');
const runtimeModule = require('./runtime');
const uiModule = require('./ui');
const hmiTextModule = require('./hmi-text');

const PACKAGE_ROOT = path.resolve(__dirname, '..');
const APPLICATION_FILE = path.join(PACKAGE_ROOT, 'rhmiData', 'application.json');
const START_REASONS = ['ENTRY_POINT', 'BOOKMARK', 'LUM'];
const WAIT_ATTEMPTS = 150;
const WAIT_MS = 100;

let oapSdk = null;
try { oapSdk = require('oap-sdk'); } catch (err) { oapSdk = null; }
let oapSomeipBuilders = null;
try {
    oapSomeipBuilders = require('oap-sdk/src/someip/someipBuilders');
} catch (err) {
    oapSomeipBuilders = null;
}

function noopLogger() {
    return {
        info: function () {},
        warn: function () {},
        error: function () {}
    };
}

function resolveLogger(sdk, explicit) {
    if (explicit) return explicit;
    if (sdk && sdk.logging && typeof sdk.logging.getSDKLogger === 'function') {
        try { return sdk.logging.getSDKLogger(); } catch (err) { /* fall back */ }
    }
    return noopLogger();
}

function loadEntryUuids(file) {
    try {
        const doc = JSON.parse(fs.readFileSync(file || APPLICATION_FILE, 'utf8'));
        const entries = doc && doc.application && Array.isArray(doc.application.entryPoints) ?
            doc.application.entryPoints : [];
        const out = [];
        entries.forEach(function (entry) {
            if (entry && entry.uuid) out.push(entry.uuid);
        });
        return out;
    } catch (err) {
        return [];
    }
}

function createStartApp(options) {
    const opts = options || {};
    const sdk = opts.sdk || oapSdk;
    const OnlineApp = opts.OnlineApp || (sdk && sdk.OnlineApp);
    const logger = resolveLogger(sdk, opts.logger);
    const wait = opts.wait || function (ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms); });
    };
    const exit = opts.exit || function (code) { process.exit(code); };
    const runtimeFactory = opts.createRuntime || runtimeModule.createRuntime;
    const createUi = opts.createUi || uiModule.createUi;
    const createHmiText = opts.createHmiText || hmiTextModule.createHmiText;

    if (typeof OnlineApp !== 'function') {
        return Promise.reject(new Error('OnlineApp is required'));
    }

    const app = opts.app || new OnlineApp();
    let runtime = null;
    let ui = null;
    let stopping = null;
    let openEntryFn = null;

    function log(level, message) {
        try {
            if (logger && typeof logger[level] === 'function') logger[level]('sideview-dual: ' + message);
        } catch (err) { /* never let logging break lifecycle */ }
    }

    function active() {
        if (!app || typeof app.registerActive !== 'function') return Promise.resolve();
        return Promise.resolve().then(function () {
            return app.registerActive();
        }).then(function () {
            log('info', 'registered active');
        }).catch(function (err) {
            log('warn', 'registerActive failed: ' + (err && err.message ? err.message : err));
        });
    }

    function safeCall(target, method, args) {
        if (!target || typeof target[method] !== 'function') return Promise.resolve();
        try {
            return Promise.resolve(target[method].apply(target, args || []));
        } catch (err) {
            return Promise.reject(err);
        }
    }

    function cleanup() {
        if (stopping) return stopping;
        stopping = Promise.resolve().then(function () {
            if (ui && typeof ui.unbind === 'function') {
                try { ui.unbind(); } catch (err) { log('warn', 'UI unbind failed: ' + err); }
            }
            if (runtime && typeof runtime.stop === 'function') {
                return Promise.resolve(runtime.stop()).catch(function (err) {
                    log('warn', 'runtime stop failed: ' + (err && err.message ? err.message : err));
                });
            }
            return null;
        }).then(function () {
            stopping = null;
        }, function (err) {
            stopping = null;
            log('warn', 'cleanup failed: ' + (err && err.message ? err.message : err));
        });
        return stopping;
    }

    function shutdown(code) {
        return cleanup().then(function () {
            exit(code || 0);
        });
    }

    function waitForHmi() {
        let rhmi = app.rhmiApplication;
        if (rhmi) return Promise.resolve(rhmi);
        log('warn', 'no HMI application yet after start: waiting');
        let attempt = 0;
        function next() {
            if (attempt >= WAIT_ATTEMPTS) return Promise.resolve(app.rhmiApplication || null);
            attempt += 1;
            return Promise.resolve(wait(WAIT_MS)).then(function () {
                rhmi = app.rhmiApplication;
                if (rhmi) return rhmi;
                return next();
            });
        }
        return next();
    }

    function resolveComponent(rhmi, name) {
        if (!rhmi || typeof rhmi.getByName !== 'function') return null;
        try {
            return rhmi.getByName(name) || null;
        } catch (err) {
            log('warn', 'component lookup failed for ' + name + ': ' +
                (err && err.message ? err.message : err));
            return null;
        }
    }

    function wireHmi(rhmi) {
        if (!rhmi) return Promise.resolve(null);
        const components = function (name) { return resolveComponent(rhmi, name); };
        const hmiText = createHmiText();
        ui = createUi({
            components: components,
            hmiText: hmiText,
            locale: opts.locale || 'zh_CN',
            initialConfig: runtime && typeof runtime.getConfig === 'function' ?
                runtime.getConfig() : undefined,
            saveConfig: function (config) {
                return runtime ? runtime.saveConfig(config) : Promise.resolve();
            },
            onConfigChange: function (config) {
                return runtime ? runtime.applyConfig(config) : Promise.resolve();
            }
        });
        if (runtime && typeof runtime.attachUi === 'function') runtime.attachUi(ui);

        const mainState = resolveComponent(rhmi, 'MAIN');
        const entryUuids = loadEntryUuids(opts.applicationFile);
        const mapped = {};
        let opening = null;

        function findSdkEntry(uuid) {
            if (!app || typeof app.getEntryPoints !== 'function') return null;
            let entries = [];
            try {
                entries = app.getEntryPoints() || [];
            } catch (err) {
                log('warn', 'get entry points failed: ' +
                    (err && err.message ? err.message : err));
                return null;
            }
            for (let i = 0; i < entries.length; i += 1) {
                const entry = entries[i];
                let description = null;
                try {
                    description = entry && typeof entry.getDescription === 'function' ?
                        entry.getDescription() : (entry && entry.description);
                } catch (err) {
                    log('warn', 'entry description failed: ' +
                        (err && err.message ? err.message : err));
                }
                if (description && description.uuid === uuid) return entry;
            }
            return null;
        }

        function initSdkEntry(entry) {
            if (!entry || typeof entry.init !== 'function') return Promise.resolve();
            return Promise.resolve().then(function () {
                return entry.init();
            }).catch(function (err) {
                log('warn', 'entry init failed: ' +
                    (err && err.message ? err.message : err));
            });
        }

        function enableSdkEntry(entry) {
            if (!entry || typeof entry.setAvailability !== 'function') return Promise.resolve();
            return Promise.resolve().then(function () {
                return entry.setAvailability('ENABLED');
            }).catch(function (err) {
                log('warn', 'entry enable failed: ' +
                    (err && err.message ? err.message : err));
            });
        }

        function mapEntry(uuid) {
            if (!uuid || !mainState || !rhmi || typeof rhmi.mapEntryState !== 'function') {
                return Promise.resolve();
            }
            if (mapped[uuid]) return Promise.resolve();
            const sdkEntry = findSdkEntry(uuid);
            return initSdkEntry(sdkEntry).then(function () {
                return Promise.resolve(rhmi.mapEntryState(uuid, mainState));
            }).catch(function (err) {
                log('warn', 'map entry failed for ' + uuid + ': ' +
                    (err && err.message ? err.message : err));
            }).then(function () {
                return enableSdkEntry(sdkEntry);
            }).then(function () {
                mapped[uuid] = true;
            });
        }

        function openEntry(uuid) {
            if (!uuid) return Promise.resolve();
            if (opening) return opening;
            if (!rhmi || typeof rhmi.openEntryState !== 'function') {
                log('warn', 'entry point requested without HMI: ' + uuid);
                return Promise.resolve();
            }
            opening = mapEntry(uuid).then(function () {
                if (mainState && typeof mainState.updateResources === 'function') {
                    return Promise.resolve(mainState.updateResources()).catch(function (err) {
                        log('warn', 'updateResources failed: ' +
                            (err && err.message ? err.message : err));
                    });
                }
                return null;
            }).then(function () {
                return rhmi.openEntryState(uuid);
            }).catch(function (err) {
                log('error', 'open entry failed for ' + uuid + ': ' +
                    (err && err.message ? err.message : err));
            }).then(function () {
                opening = null;
            });
            return opening;
        }
        openEntryFn = openEntry;

        if (app && typeof app.on === 'function') {
            app.on('entryPointExecute', function (uuid) {
                openEntry(uuid);
            });
        }

        if (rhmi && typeof rhmi.on === 'function') {
            rhmi.on('applicationStackChanged', function (stack) {
                const visible = !!(stack && Object.keys(stack).length > 0 && ('ROOT_APP' in stack));
                if (visible) {
                    if (app && typeof app.registerHmiVisible === 'function') {
                        safeCall(app, 'registerHmiVisible').catch(function (err) {
                            log('warn', 'registerHmiVisible failed: ' +
                                (err && err.message ? err.message : err));
                        });
                    }
                } else if (app && typeof app.unregisterHmiVisible === 'function') {
                    safeCall(app, 'unregisterHmiVisible').catch(function (err) {
                        log('warn', 'unregisterHmiVisible failed: ' +
                            (err && err.message ? err.message : err));
                    });
                }
            });
        }

        return Promise.all(entryUuids.map(mapEntry)).then(function () {
            return {
                ui: ui,
                openEntry: openEntry,
                mainState: mainState
            };
        });
    }

    function run() {
        if (app && typeof app.on === 'function') {
            app.on('appStatusProxyReady', active);
            app.on('shutdown', function () {
                log('info', 'shutdown requested');
                shutdown(0);
            });
        }

        return Promise.resolve().then(function () {
            return app.start();
        }).then(function () {
            return active();
        }).then(function () {
            return waitForHmi();
        }).then(function (rhmi) {
            if (!rhmi) log('error', 'HMI application unavailable after wait');
            const runtimeOptions = Object.assign({}, opts.runtimeOptions || {}, {
                env: opts.env,
                paths: opts.paths,
                configDirs: opts.configDirs,
                logger: logger
            });
            if (typeof runtimeOptions.oapSdk === 'undefined' && sdk) {
                runtimeOptions.oapSdk = sdk;
            }
            if (typeof runtimeOptions.someipBuilders === 'undefined') {
                if (typeof opts.someipBuilders !== 'undefined') {
                    runtimeOptions.someipBuilders = opts.someipBuilders;
                } else if (oapSomeipBuilders) {
                    runtimeOptions.someipBuilders = oapSomeipBuilders;
                }
            }
            if (typeof runtimeOptions.someip === 'undefined' && typeof opts.someip !== 'undefined') {
                runtimeOptions.someip = opts.someip;
            }
            if (typeof runtimeOptions.app === 'undefined' && app) {
                runtimeOptions.app = app;
            }
            runtime = runtimeFactory(runtimeOptions);
            return wireHmi(rhmi).then(function (wired) {
                return Promise.resolve(runtime.start()).then(function () {
                    if (app && typeof app.initialized === 'function') return app.initialized();
                    return null;
                }).then(function () {
                    const lastEntry = app && typeof app.getLastExecutedEntryPointUuid === 'function' ?
                        app.getLastExecutedEntryPointUuid() : null;
                    const reason = app && app.startReason ? String(app.startReason) : '';
                    if (lastEntry && START_REASONS.indexOf(reason) >= 0 && wired && wired.openEntry) {
                        return wired.openEntry(lastEntry);
                    }
                    return null;
                });
            });
        }).then(function () {
            return {
                app: app,
                runtime: runtime,
                ui: ui,
                openEntry: openEntryFn,
                shutdown: shutdown,
                cleanup: cleanup
            };
        }).catch(function (err) {
            log('error', 'start failed: ' + (err && err.message ? err.message : err));
            return cleanup().then(function () { throw err; });
        });
    }

    return run();
}

function startApp(options) {
    return createStartApp(options);
}

function main() {
    if (!oapSdk) {
        return Promise.reject(new Error('oap-sdk is unavailable'));
    }
    return startApp({ sdk: oapSdk });
}

if (oapSdk) {
    main().catch(function (err) {
        try {
            const logger = resolveLogger(oapSdk, null);
            if (logger && typeof logger.error === 'function') {
                logger.error('sideview-dual: fatal startup: ' +
                    (err && err.stack ? err.stack : err));
            }
        } catch (logErr) { /* ignore logger failure */ }
    });
}

module.exports = {
    APPLICATION_FILE: APPLICATION_FILE,
    START_REASONS: START_REASONS,
    WAIT_ATTEMPTS: WAIT_ATTEMPTS,
    WAIT_MS: WAIT_MS,
    loadEntryUuids: loadEntryUuids,
    startApp: startApp,
    main: main
};
