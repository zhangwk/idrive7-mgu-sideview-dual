'use strict';

const fs = require('fs');
const path = require('path');
const pathsModule = require('./paths');
const runtimeModule = require('./runtime');
const uiModule = require('./ui');
const hmiTextModule = require('./hmi-text');

const PACKAGE_ROOT = path.resolve(__dirname, '..');
const APPLICATION_FILE = path.join(PACKAGE_ROOT, 'rhmiData', 'application.json');
const START_REASONS = [
    'ENTRY_POINT',
    'BOOKMARK',
    'LUM',
    'START_WIDGET',
    'TRIGGER_HMI',
    'SPEECH_COMMAND'
];
const WAIT_ATTEMPTS = 150;
const WAIT_MS = 100;
const HMI_TIMEOUT_MS = 4000;
const MAIN_STATE_NAME = 'MAIN';
const LOG_FILE_NAME = 'sideview-dual.log';
const LOG_MAX_BYTES = 1024 * 1024;

/* The head unit's own log for an OAP app is hard to read; everything the
 * app does at start goes to <dataDir>/sideview-dual.log as well. */
function resolveLogFile() {
    try {
        const dataDir = pathsModule.resolvePaths().dataDir;
        try { fs.mkdirSync(dataDir, 0o700); } catch (err) { /* exists or not writable */ }
        return path.join(dataDir, LOG_FILE_NAME);
    } catch (err) {
        return null;
    }
}

const LOG_FILE = resolveLogFile();

function writeLogFile(level, message, file) {
    const target = file || LOG_FILE;
    if (!target) return;
    try {
        try { fs.mkdirSync(path.dirname(target), 0o700); } catch (err) { /* exists or not writable */ }
        try {
            const stat = fs.statSync(target);
            if (stat.size > LOG_MAX_BYTES) fs.renameSync(target, target + '.1');
        } catch (err) { /* no log file yet */ }
        fs.appendFileSync(target, new Date().toISOString() + ' ' + String(level).toUpperCase() + ' ' +
            String(message).replace(/\s*\n\s*/g, ' ') + '\n');
    } catch (err) { /* logging must never break startup */ }
}

writeLogFile('info', 'module load (node ' + process.version + ', cwd ' + process.cwd() + ')');

let oapSdk = null;
try {
    oapSdk = require('oap-sdk');
} catch (err) {
    oapSdk = null;
    writeLogFile('error', 'oap-sdk is unavailable: ' + (err && err.message ? err.message : err));
}
let oapSomeipBuilders = null;
try {
    oapSomeipBuilders = oapSdk && oapSdk.someipBuilders ? oapSdk.someipBuilders : null;
} catch (err) {
    oapSomeipBuilders = null;
    writeLogFile('warn', 'someipBuilders unavailable: ' + (err && err.message ? err.message : err));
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

function errorText(err) {
    return err && err.message ? err.message : String(err);
}

function loadEntryPoints(file) {
    try {
        const doc = JSON.parse(fs.readFileSync(file || APPLICATION_FILE, 'utf8'));
        const entries = doc && doc.application && Array.isArray(doc.application.entryPoints) ?
            doc.application.entryPoints : [];
        const out = [];
        entries.forEach(function (entry) {
            if (!entry || typeof entry.uuid !== 'string' || !entry.uuid) return;
            out.push({
                uuid: entry.uuid,
                name: typeof entry.name === 'string' ? entry.name : '',
                textId: typeof entry.textId === 'string' ? entry.textId : '',
                icon: typeof entry.icon === 'string' ? entry.icon : ''
            });
        });
        return out;
    } catch (err) {
        return [];
    }
}

function loadEntryUuids(file) {
    return loadEntryPoints(file).map(function (entry) {
        return entry.uuid;
    });
}

function firstText(primary, fallback) {
    if (typeof primary === 'string' && primary) return primary;
    if (typeof fallback === 'string') return fallback;
    return '';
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
    const hmiTimeoutMs = typeof opts.hmiTimeoutMs === 'number' && opts.hmiTimeoutMs > 0 ?
        opts.hmiTimeoutMs : HMI_TIMEOUT_MS;
    const logFile = opts.paths && opts.paths.dataDir ?
        path.join(opts.paths.dataDir, LOG_FILE_NAME) : LOG_FILE;

    if (typeof OnlineApp !== 'function') {
        return Promise.reject(new Error('OnlineApp is required'));
    }

    const app = opts.app || new OnlineApp();
    const entryPoints = loadEntryPoints(opts.applicationFile);
    const entryPointById = {};
    entryPoints.forEach(function (entry) {
        entryPointById[entry.uuid] = entry;
    });

    let runtime = null;
    let ui = null;
    let uiRhmi = null;
    let stopping = null;
    let shutdownPromise = null;
    let shutdownRequested = false;
    let rhmi = null;
    let wiring = null;
    let wiringRhmi = null;
    let hmiWired = false;
    let hmiPolling = false;
    let mainState = null;
    let lifecyclePromise = null;
    let initializedPromise = null;
    let initializedDone = false;
    let mapped = {};
    let mapping = {};
    let entryInits = {};
    let opening = null;
    let currentOpeningUuid = null;
    let pendingEntryUuid = null;
    let autoOpenAttempted = false;
    let sdkInitializedHandled = false;
    let foregroundRequested = false;
    let foregroundActive = false;
    let sawForeground = false;
    let hmiVisible = false;
    let runtimeStarted = false;
    let runtimeStartPromise = null;
    let delayedActivation = null;
    const stackBound = new WeakSet();

    function log(level, message) {
        writeLogFile(level, 'sideview-dual: ' + message, logFile);
        try {
            if (logger && typeof logger[level] === 'function') {
                logger[level]('sideview-dual: ' + message);
            }
        } catch (err) { /* never let logging break lifecycle */ }
    }

    function withTimeout(promise, ms, label) {
        return new Promise(function (resolve, reject) {
            let settled = false;
            const timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                reject(new Error(label + ' timed out after ' + ms + ' ms'));
            }, ms);
            Promise.resolve(promise).then(function (value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(value);
            }, function (err) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(err);
            });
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

    function active() {
        if (!app || typeof app.registerActive !== 'function') return Promise.resolve();
        return withTimeout(safeCall(app, 'registerActive'), hmiTimeoutMs, 'app.registerActive')
            .then(function () {
                log('info', 'registered active');
            })
            .catch(function (err) {
                log('warn', 'registerActive failed: ' + errorText(err));
            });
    }

    function notifyHmiVisible(method) {
        if (!app || typeof app[method] !== 'function') return Promise.resolve();
        return withTimeout(safeCall(app, method), hmiTimeoutMs, 'app.' + method)
            .catch(function (err) {
                log('warn', method + ' failed: ' + errorText(err));
            });
    }

    function setHmiVisible(visible) {
        const next = visible === true;
        if (hmiVisible === next || shutdownRequested) return Promise.resolve();
        hmiVisible = next;
        return notifyHmiVisible(next ? 'registerHmiVisible' : 'unregisterHmiVisible');
    }

    function bindUiSafely(targetUi) {
        if (!targetUi || typeof targetUi.bind !== 'function') return;
        try {
            targetUi.bind();
        } catch (err) {
            log('warn', 'UI bind failed: ' + errorText(err));
        }
    }

    function cleanup() {
        if (stopping) return stopping;
        shutdownRequested = true;
        stopping = Promise.resolve().then(function () {
            if (ui && typeof ui.unbind === 'function') {
                try { ui.unbind(); } catch (err) { log('warn', 'UI unbind failed: ' + errorText(err)); }
            }
            if (runtime && typeof runtime.stop === 'function') {
                return Promise.resolve(runtime.stop()).catch(function (err) {
                    log('warn', 'runtime stop failed: ' + errorText(err));
                });
            }
            return null;
        }).catch(function (err) {
            log('warn', 'cleanup failed: ' + errorText(err));
        });
        return stopping;
    }

    function shutdown(code) {
        shutdownRequested = true;
        if (shutdownPromise) return shutdownPromise;
        shutdownPromise = cleanup().then(function () {
            exit(code || 0);
        });
        return shutdownPromise;
    }

    function resolveComponent(targetRhmi, name) {
        if (!targetRhmi || typeof targetRhmi.getByName !== 'function') return null;
        try {
            return targetRhmi.getByName(name) || null;
        } catch (err) {
            log('warn', 'component lookup failed for ' + name + ': ' + errorText(err));
            return null;
        }
    }

    function sdkDescription(entry) {
        if (!entry) return null;
        try {
            if (typeof entry.getDescription === 'function') return entry.getDescription() || null;
            return entry.description || null;
        } catch (err) {
            log('warn', 'entry description failed: ' + errorText(err));
            return null;
        }
    }

    function findSdkEntry(uuid) {
        if (!app || typeof app.getEntryPoints !== 'function') return null;
        let entries = [];
        try {
            entries = app.getEntryPoints() || [];
        } catch (err) {
            log('warn', 'get entry points failed: ' + errorText(err));
            return null;
        }
        for (let i = 0; i < entries.length; i += 1) {
            const entry = entries[i];
            const description = sdkDescription(entry);
            const candidate = description && description.uuid ? description.uuid :
                (entry && entry.uuid);
            if (candidate === uuid) return entry;
        }
        return null;
    }

    function entryMetadata(uuid, sdkEntry) {
        const configured = entryPointById[uuid] || {};
        const description = sdkDescription(sdkEntry) || {};
        return {
            uuid: uuid,
            name: firstText(description.name, configured.name),
            textId: firstText(description.textId, configured.textId),
            icon: firstText(description.icon, configured.icon)
        };
    }

    function initSdkEntry(uuid, sdkEntry) {
        if (!sdkEntry || typeof sdkEntry.init !== 'function') return Promise.resolve();
        if (!entryInits[uuid]) {
            entryInits[uuid] = withTimeout(Promise.resolve().then(function () {
                return sdkEntry.init();
            }), hmiTimeoutMs, 'entry.init').catch(function (err) {
                delete entryInits[uuid];
                log('warn', 'entry init failed: ' + errorText(err));
            });
        }
        return entryInits[uuid];
    }

    function mapEntry(uuid) {
        if (!uuid || !rhmi || !mainState || typeof rhmi.mapEntryState !== 'function') {
            return Promise.resolve(false);
        }
        if (mapped[uuid]) return Promise.resolve(true);
        if (mapping[uuid]) return mapping[uuid];

        const targetRhmi = rhmi;
        const targetMain = mainState;
        const sdkEntry = findSdkEntry(uuid);
        const metadata = entryMetadata(uuid, sdkEntry);
        let stateMapped = false;
        log('info', 'mapping entry ' + (metadata.name || uuid));

        mapping[uuid] = Promise.resolve()
            .then(function () {
                return initSdkEntry(uuid, sdkEntry);
            })
            .then(function () {
                if (shutdownRequested || rhmi !== targetRhmi || mainState !== targetMain) return false;
                return withTimeout(Promise.resolve().then(function () {
                    return targetRhmi.mapEntryState(uuid, targetMain);
                }), hmiTimeoutMs, 'rhmi.mapEntryState').then(function () {
                    stateMapped = true;
                    return true;
                }, function (err) {
                    log('warn', 'map entry failed for ' + uuid + ': ' + errorText(err));
                    return false;
                });
            })
            .then(function (mappedOk) {
                if (!mappedOk || shutdownRequested || rhmi !== targetRhmi) return false;
                /* The app manager owns the tile's name and icon: it inserts the
                 * tile from application.json with its own bundles. Setting them
                 * from this app's bundles would leave the tile without a name
                 * once the app stops, so only availability is reported here. */
                if (!sdkEntry || typeof sdkEntry.setAvailability !== 'function') return true;
                return withTimeout(Promise.resolve().then(function () {
                    return sdkEntry.setAvailability('ENABLED');
                }), hmiTimeoutMs, 'entry.setAvailability').then(function () {
                    log('info', 'entry ' + uuid + ' enabled');
                    return true;
                }, function (err) {
                    log('warn', 'entry enable failed for ' + uuid + ': ' + errorText(err));
                    return true;
                });
            })
            .then(function (ok) {
                if (ok && stateMapped && rhmi === targetRhmi) mapped[uuid] = true;
                delete mapping[uuid];
                return !!(ok && stateMapped);
            }, function (err) {
                delete mapping[uuid];
                log('warn', 'map entry failed for ' + uuid + ': ' + errorText(err));
                return false;
            });

        return mapping[uuid];
    }

    function updateResources() {
        if (!mainState || typeof mainState.updateResources !== 'function') return Promise.resolve();
        return withTimeout(Promise.resolve().then(function () {
            return mainState.updateResources();
        }), hmiTimeoutMs, 'main.updateResources').catch(function (err) {
            log('warn', 'updateResources failed: ' + errorText(err));
        });
    }

    function openEntry(uuid) {
        if (!uuid || shutdownRequested) return Promise.resolve();
        if (!rhmi || !mainState || !hmiWired || !initializedDone) {
            pendingEntryUuid = uuid;
            if (!rhmi || !hmiWired) ensureHmi();
            return Promise.resolve();
        }
        if (opening) {
            if (uuid !== currentOpeningUuid) pendingEntryUuid = uuid;
            return opening;
        }

        pendingEntryUuid = null;
        currentOpeningUuid = uuid;
        opening = Promise.resolve()
            .then(function () {
                return mapEntry(uuid);
            })
            .then(function () {
                return updateResources();
            })
            .then(function () {
                if (!rhmi || !initializedDone || shutdownRequested) return null;
                if (typeof rhmi.openEntryState !== 'function') return null;
                return withTimeout(Promise.resolve().then(function () {
                    return rhmi.openEntryState(uuid);
                }), hmiTimeoutMs, 'rhmi.openEntryState').then(function () {
                    log('info', 'opened entry ' + uuid);
                }, function (err) {
                    /* The HMI takes a tap's entry state only for about 10 s
                     * after the tap; past that it refuses it. Open the state
                     * itself, as the Store does, so the page still shows. */
                    log('warn', 'open entry failed for ' + uuid + ': ' + errorText(err) + '; opening ' + MAIN_STATE_NAME);
                    if (!rhmi || typeof rhmi.openState !== 'function') return null;
                    return withTimeout(Promise.resolve().then(function () {
                        return rhmi.openState(MAIN_STATE_NAME);
                    }), hmiTimeoutMs, 'rhmi.openState').then(function () {
                        log('info', 'opened state ' + MAIN_STATE_NAME);
                    }, function (openErr) {
                        log('error', 'open state failed for ' + MAIN_STATE_NAME + ': ' + errorText(openErr));
                    });
                });
            })
            .catch(function (err) {
                log('error', 'open entry failed for ' + uuid + ': ' + errorText(err));
            })
            .then(function () {
                const next = pendingEntryUuid;
                pendingEntryUuid = null;
                currentOpeningUuid = null;
                opening = null;
                if (next && !shutdownRequested) return openEntry(next);
                return null;
            });
        return opening;
    }

    function getStartReason() {
        let reason = '';
        if (app && typeof app.getVisibilityData === 'function') {
            try {
                const data = app.getVisibilityData();
                if (data && data.reason) reason = String(data.reason);
            } catch (err) {
                log('warn', 'getVisibilityData failed: ' + errorText(err));
            }
        }
        if (!reason && app && app.startReason) reason = String(app.startReason);
        return reason;
    }

    function getLastEntry() {
        if (!app || typeof app.getLastExecutedEntryPointUuid !== 'function') return null;
        try {
            return app.getLastExecutedEntryPointUuid() || null;
        } catch (err) {
            log('warn', 'getLastExecutedEntryPointUuid failed: ' + errorText(err));
            return null;
        }
    }

    function flushPendingEntry() {
        if (shutdownRequested || !initializedDone) return opening || Promise.resolve();
        if (!hmiWired || !rhmi) {
            if (pendingEntryUuid || !autoOpenAttempted) ensureHmi();
            return opening || Promise.resolve();
        }
        if (opening) {
            if (pendingEntryUuid === currentOpeningUuid) pendingEntryUuid = null;
            return opening;
        }
        if (pendingEntryUuid) {
            const uuid = pendingEntryUuid;
            pendingEntryUuid = null;
            return openEntry(uuid);
        }
        if (autoOpenAttempted) return Promise.resolve();
        autoOpenAttempted = true;
        const lastEntry = getLastEntry();
        if (!lastEntry || START_REASONS.indexOf(getStartReason()) < 0) return Promise.resolve();
        log('info', 'auto-opening entry ' + lastEntry);
        return openEntry(lastEntry);
    }

    function wireResult() {
        return {
            ui: ui,
            openEntry: openEntry,
            mainState: mainState
        };
    }

    function bindStackEvents(targetRhmi) {
        if (!targetRhmi || typeof targetRhmi.on !== 'function') return;
        if (stackBound.has(targetRhmi)) return;
        stackBound.add(targetRhmi);
        targetRhmi.on('applicationStackChanged', function (stack) {
            if (shutdownRequested || rhmi !== targetRhmi) return;
            const keys = stack && typeof stack === 'object' ? Object.keys(stack) : [];
            /* The empty stack the HMI reports while the app is still starting
             * says nothing about visibility: ignore it, as BMW's own apps do. */
            if (!keys.length) return;
            if (Object.prototype.hasOwnProperty.call(stack, 'ROOT_APP')) {
                sawForeground = true;
                setHmiVisible(true);
            } else if (sawForeground) {
                setHmiVisible(false);
            }
        });
    }

    function wireHmi(nextRhmi, deferFlush) {
        if (!nextRhmi || shutdownRequested) return Promise.resolve(null);
        if (rhmi === nextRhmi && hmiWired) return Promise.resolve(wireResult());
        if (wiring) {
            if (wiringRhmi === nextRhmi) return wiring;
            return wiring.then(function () {
                return wireHmi(nextRhmi);
            }, function () {
                return wireHmi(nextRhmi);
            });
        }

        wiringRhmi = nextRhmi;
        if (rhmi !== nextRhmi) {
            rhmi = nextRhmi;
            mainState = null;
            hmiWired = false;
            mapped = {};
            mapping = {};
        }

        wiring = Promise.resolve().then(function () {
            if (shutdownRequested || rhmi !== nextRhmi) return null;
            const nextMain = resolveComponent(nextRhmi, MAIN_STATE_NAME);
            if (!nextMain) {
                log('warn', 'HMI MAIN component unavailable');
                return null;
            }
            mainState = nextMain;
            bindStackEvents(nextRhmi);

            if (uiRhmi !== nextRhmi) {
                const components = function (name) { return resolveComponent(nextRhmi, name); };
                const hmiText = createHmiText();
                const nextUi = createUi({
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
                ui = nextUi;
                uiRhmi = nextRhmi;
                if (runtime && typeof runtime.attachUi === 'function') {
                    try {
                        runtime.attachUi(nextUi);
                    } catch (err) {
                        log('warn', 'runtime.attachUi failed: ' + errorText(err));
                    }
                }
                bindUiSafely(nextUi);
            }

            return Promise.all(entryPoints.map(function (entry) {
                return mapEntry(entry.uuid);
            })).then(function () {
                if (shutdownRequested || rhmi !== nextRhmi) return null;
                hmiWired = true;
                if (deferFlush) return wireResult();
                return flushPendingEntry().then(function () {
                    return wireResult();
                });
            });
        }).catch(function (err) {
            log('error', 'wire HMI failed: ' + errorText(err));
            if (rhmi === nextRhmi) hmiWired = false;
            return null;
        }).then(function (result) {
            wiring = null;
            wiringRhmi = null;
            return result;
        });

        return wiring;
    }

    function watchHmi() {
        if (hmiPolling || hmiWired || shutdownRequested) return;
        hmiPolling = true;
        let attempt = 0;

        function poll() {
            if (shutdownRequested || hmiWired) {
                hmiPolling = false;
                return Promise.resolve();
            }
            const found = app && app.rhmiApplication;
            if (found && (found !== rhmi || !hmiWired)) {
                return activateAfterInitialized(found).then(function () {
                    if (shutdownRequested || hmiWired) {
                        hmiPolling = false;
                        return null;
                    }
                    return delayThenPoll();
                });
            }
            return delayThenPoll();
        }

        function delayThenPoll() {
            attempt += 1;
            const delay = attempt > WAIT_ATTEMPTS ? 500 : WAIT_MS;
            return Promise.resolve().then(function () {
                return wait(delay);
            }).then(function () {
                return poll();
            }, function (err) {
                log('warn', 'waiting for HMI failed: ' + errorText(err));
                if (shutdownRequested || hmiWired) {
                    hmiPolling = false;
                    return null;
                }
                return new Promise(function (resolve) {
                    setTimeout(resolve, WAIT_MS);
                }).then(function () {
                    return poll();
                });
            });
        }

        poll().then(function () {
            hmiPolling = false;
        }, function (err) {
            hmiPolling = false;
            log('warn', 'HMI watcher stopped: ' + errorText(err));
        });
    }

    function ensureHmi() {
        if (shutdownRequested) return Promise.resolve(null);
        if (initializedDone) return activateAfterInitialized();
        const found = app && app.rhmiApplication;
        if (!found) {
            watchHmi();
            return Promise.resolve(null);
        }
        if (found === rhmi && hmiWired) return Promise.resolve(wireResult());
        return wireHmi(found).then(function (result) {
            if (!hmiWired && !shutdownRequested) watchHmi();
            return result;
        });
    }

    function ensureInitialHmi() {
        if (shutdownRequested) return Promise.resolve(null);
        const existing = app && app.rhmiApplication;
        if (existing) {
            return wireHmi(existing).then(function (result) {
                if (!hmiWired && !shutdownRequested) watchHmi();
                return result;
            });
        }

        log('warn', 'no HMI application yet after start: waiting briefly');
        return Promise.resolve().then(function () {
            return wait(WAIT_MS);
        }).catch(function (err) {
            log('warn', 'initial HMI wait failed: ' + errorText(err));
        }).then(function () {
            if (shutdownRequested) return null;
            const found = app && app.rhmiApplication;
            if (found) return wireHmi(found);
            log('warn', 'HMI application not ready; continuing initialization in background');
            watchHmi();
            return null;
        }).then(function (result) {
            if (!hmiWired && !shutdownRequested) watchHmi();
            return result;
        });
    }

    function buildRuntimeOptions() {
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
        return runtimeOptions;
    }

    function createRuntimeSafely() {
        if (shutdownRequested || runtime) return runtime;
        try {
            runtime = runtimeFactory(buildRuntimeOptions());
        } catch (err) {
            runtime = null;
            log('error', 'runtime create failed: ' + errorText(err));
        }
        return runtime;
    }

    function ensureRuntime() {
        if (shutdownRequested) return null;
        const wasMissing = !runtime;
        if (wasMissing) createRuntimeSafely();
        if (wasMissing && runtime && ui && typeof runtime.attachUi === 'function') {
            try {
                runtime.attachUi(ui);
            } catch (err) {
                log('warn', 'runtime.attachUi failed: ' + errorText(err));
            }
        }
        return runtime;
    }

    function beginRuntime() {
        if (shutdownRequested || !runtime || typeof runtime.start !== 'function') {
            return Promise.resolve();
        }
        return withTimeout(Promise.resolve().then(function () {
            return runtime.start();
        }), hmiTimeoutMs, 'runtime.start').then(function () {
            runtimeStarted = true;
            log('info', 'runtime started');
            return true;
        }, function (err) {
            log('error', 'runtime start failed: ' + errorText(err));
            bindUiSafely(ui);
            return false;
        });
    }

    function startRuntimeInBackground() {
        if (shutdownRequested || runtimeStarted || runtimeStartPromise ||
            !runtime || typeof runtime.start !== 'function') {
            return Promise.resolve(runtimeStarted);
        }
        runtimeStartPromise = Promise.resolve().then(function () {
            return beginRuntime();
        }).then(function (started) {
            runtimeStartPromise = null;
            return started === true;
        }).catch(function (err) {
            runtimeStartPromise = null;
            log('error', 'runtime background start failed: ' + errorText(err));
            bindUiSafely(ui);
            return false;
        });
        return runtimeStartPromise;
    }

    function isForegroundStart() {
        return foregroundRequested || START_REASONS.indexOf(getStartReason()) >= 0;
    }

    function activateAfterInitialized(nextRhmi) {
        if (shutdownRequested || !initializedDone) return Promise.resolve(false);
        if (delayedActivation) return delayedActivation;

        const candidate = nextRhmi || (app && app.rhmiApplication) || null;
        if (!candidate) {
            if (isForegroundStart()) watchHmi();
            return Promise.resolve(false);
        }

        delayedActivation = Promise.resolve().then(function () {
            if (shutdownRequested) return false;
            const found = (app && app.rhmiApplication) || nextRhmi || null;
            if (!found) {
                if (isForegroundStart()) watchHmi();
                return false;
            }
            ensureRuntime();
            return wireHmi(found, true).then(function () {
                if (shutdownRequested || !hmiWired || rhmi !== found) {
                    if (!shutdownRequested && isForegroundStart()) watchHmi();
                    return false;
                }
                if (!isForegroundStart()) {
                    return startRuntimeInBackground().then(function () {
                        return true;
                    });
                }
                foregroundActive = true;
                return active().then(function () {
                    if (shutdownRequested) return false;
                    return setHmiVisible(true);
                }).then(function () {
                    return startRuntimeInBackground();
                }).then(function () {
                    if (shutdownRequested) return false;
                    return flushPendingEntry();
                }).then(function () {
                    return true;
                });
            });
        }).catch(function (err) {
            log('error', 'delayed HMI activation failed: ' + errorText(err));
            return false;
        }).then(function (result) {
            delayedActivation = null;
            return result;
        });
        return delayedActivation;
    }

    function initializeOnce() {
        if (initializedPromise) return initializedPromise;
        initializedPromise = withTimeout(Promise.resolve().then(function () {
            if (app && typeof app.initialized === 'function') return app.initialized();
            return null;
        }), hmiTimeoutMs, 'app.initialized').then(function () {
            initializedDone = true;
            log('info', 'initialized');
        }, function (err) {
            initializedDone = true;
            log('warn', 'app.initialized failed: ' + errorText(err));
        });
        return initializedPromise;
    }

    function startLifecycle() {
        if (lifecyclePromise) return lifecyclePromise;
        let foregroundHmi = false;
        lifecyclePromise = Promise.resolve().then(function () {
            if (shutdownRequested) return null;
            log('info', 'start lifecycle: reason=' + getStartReason() +
                ', hmi=' + (app && app.rhmiApplication ? 'ready' : 'pending'));
            if (!app || !app.rhmiApplication) {
                log('info', 'no RhmiApplication for this start reason; initialized only');
                return initializeOnce().then(function () {
                    if (!shutdownRequested && isForegroundStart()) {
                        return activateAfterInitialized();
                    }
                    return null;
                });
            }

            foregroundHmi = true;
            createRuntimeSafely();
            return Promise.resolve(ensureInitialHmi()).catch(function (err) {
                log('warn', 'initial HMI setup failed: ' + errorText(err));
                return null;
            });
        }).then(function () {
            if (!foregroundHmi || shutdownRequested || !isForegroundStart()) return null;
            if (!foregroundActive) {
                foregroundActive = true;
                return active();
            }
            return null;
        }).then(function () {
            if (!foregroundHmi || shutdownRequested) return null;
            return initializeOnce();
        }).then(function () {
            if (!foregroundHmi || shutdownRequested || !isForegroundStart()) return null;
            return Promise.resolve().then(function () {
                if (foregroundActive) return null;
                foregroundActive = true;
                return active();
            }).then(function () {
                if (shutdownRequested) return null;
                return setHmiVisible(true);
            });
        }).then(function () {
            if (!foregroundHmi || shutdownRequested) return null;
            startRuntimeInBackground();
            return isForegroundStart() ? flushPendingEntry() : null;
        }).catch(function (err) {
            log('error', 'lifecycle failed after initialized event: ' + errorText(err));
            return cleanup().then(function () {
                throw err;
            });
        });
        return lifecyclePromise;
    }

    function handleSdkInitialized() {
        if (shutdownRequested || sdkInitializedHandled) return;
        sdkInitializedHandled = true;
        log('info', 'SDK initialized event');
        startLifecycle().catch(function (err) {
            log('error', 'lifecycle failed after initialized event: ' + errorText(err));
        });
    }

    function handleEntryPointExecute(uuid) {
        const id = uuid && typeof uuid === 'object' && uuid.uuid ? uuid.uuid : uuid;
        if (!id || shutdownRequested) return;
        foregroundRequested = true;
        pendingEntryUuid = id;
        log('info', 'entry point execute: ' + id);
        if (initializedDone) {
            activateAfterInitialized();
        }
    }

    function handleVisibilityChange(data) {
        if (!data || shutdownRequested) return;
        if (data.visible === false) {
            if (initializedDone) setHmiVisible(false);
        } else if (data.visible === true) {
            foregroundRequested = true;
            if (initializedDone) {
                activateAfterInitialized();
            }
        }
    }

    function handleAppStatusProxyReady() {
        if (shutdownRequested || foregroundActive) return;
        if (!isForegroundStart()) return;
        /* MainApp stops an app that has not reported ACTIVE soon after start:
         * report it as soon as the app status channel is up, like BMW's apps. */
        foregroundActive = true;
        log('info', 'app status proxy ready; reporting active');
        active();
    }

    function bindEvents() {
        if (!app || typeof app.on !== 'function') return;
        app.on('initialized', handleSdkInitialized);
        app.on('appStatusProxyReady', handleAppStatusProxyReady);
        app.on('shutdown', function () {
            log('info', 'shutdown requested');
            shutdown(0);
        });
        app.on('entryPointExecute', handleEntryPointExecute);
        app.on('changeVisibility', handleVisibilityChange);
        app.on('error', function (err) {
            log('warn', 'OnlineApp error: ' + errorText(err));
        });
    }

    function makeResult() {
        const result = {
            app: app,
            openEntry: openEntry,
            shutdown: shutdown,
            cleanup: cleanup
        };
        Object.defineProperty(result, 'runtime', {
            enumerable: true,
            get: function () { return runtime; }
        });
        Object.defineProperty(result, 'ui', {
            enumerable: true,
            get: function () { return ui; }
        });
        return result;
    }

    function run() {
        bindEvents();
        return Promise.resolve().then(function () {
            return app.start();
        }).then(function () {
            return makeResult();
        }).catch(function (err) {
            log('error', 'start failed: ' + errorText(err));
            return cleanup().then(function () {
                throw err;
            });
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
        writeLogFile('error', 'sideview-dual: fatal startup: ' +
            (err && err.stack ? err.stack : err));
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
    HMI_TIMEOUT_MS: HMI_TIMEOUT_MS,
    loadEntryPoints: loadEntryPoints,
    loadEntryUuids: loadEntryUuids,
    startApp: startApp,
    main: main
};
