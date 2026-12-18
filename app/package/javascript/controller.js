'use strict';
const { createIndicatorStateMachine } = require('./indicators');
const { classifyPriority } = require('./priority');

const MAX_BACKOFF_MS = 10000;

function cameraBackoff(attempt) {
    return Math.min(MAX_BACKOFF_MS, 1000 * Math.pow(2, Math.max(0, attempt - 1)));
}

function displayBackoff(attempt) {
    if (attempt <= 1) return 1000;
    if (attempt === 2) return 2000;
    if (attempt === 3) return 4000;
    return MAX_BACKOFF_MS;
}

function cloneConfig(config) {
    return {
        mgu: Object.assign({}, config.mgu),
        cluster: Object.assign({}, config.cluster),
        prewarmAttach: config.prewarmAttach !== false
    };
}

function createController(options) {
    const opts = options || {};
    if (!opts.camera || !opts.display) throw new Error('camera and display are required');
    const camera = opts.camera;
    const display = opts.display;
    const now = opts.now || Date.now;
    const onState = opts.onState || function () {};
    const indicator = opts.indicator || createIndicatorStateMachine({ holdMs: 900 });

    let config = cloneConfig(opts.config || {
        mgu: { enabled: true, x: 640, y: 432, w: 640, h: 240, radius: 16 },
        cluster: { enabled: true, x: 544, y: 36, w: 544, h: 204 },
        prewarmAttach: true
    });
    let priority = { yield: false, reason: 'none' };
    let indicatorOutput = {
        visible: false,
        perspective: null,
        reason: 'off',
        lastPerspective: 3
    };
    let state = 'DISABLED';
    let reason = 'initial';
    let error = null;
    let perspective = null;
    let cameraFailure = null;
    let displayFailure = null;
    let lastConfigureKey = null;
    let stopped = false;
    let queue = Promise.resolve();

    function screensEnabled() {
        return !!(config.mgu.enabled || config.cluster.enabled);
    }

    function displayConfig() {
        return { mgu: Object.assign({}, config.mgu), cluster: Object.assign({}, config.cluster) };
    }

    function snapshot() {
        const failure = (reason === 'camera_retry_wait' && cameraFailure) ? cameraFailure :
            (reason === 'display_retry_wait' && displayFailure) ? displayFailure :
                (cameraFailure || displayFailure);
        return {
            state: state,
            reason: reason,
            error: error,
            perspective: perspective,
            config: cloneConfig(config),
            priority: { yield: priority.yield, reason: priority.reason },
            indicator: {
                visible: indicatorOutput.visible,
                perspective: indicatorOutput.perspective,
                reason: indicatorOutput.reason,
                lastPerspective: indicatorOutput.lastPerspective
            },
            retryAt: failure ? failure.nextAt : null,
            retryAttempts: failure ? failure.attempts : 0,
            camera: camera.snapshot ? camera.snapshot() : null
        };
    }

    function setState(next, nextReason, nextError, nextPerspective) {
        state = next;
        reason = nextReason;
        error = nextError || null;
        perspective = nextPerspective === undefined ? null : nextPerspective;
        onState(snapshot());
    }

    async function configureDisplay() {
        const payload = displayConfig();
        const key = JSON.stringify(payload);
        if (key === lastConfigureKey) return;
        await display.configure(payload);
        lastConfigureKey = key;
    }

    async function attemptHide() {
        try {
            await display.hide();
            return null;
        } catch (err) {
            return err || new Error('display_failed');
        }
    }

    async function attemptRelease() {
        try {
            await camera.release();
            return null;
        } catch (err) {
            return err || new Error('camera_failed');
        }
    }

    function recordCameraFailure(err, at) {
        const attempts = cameraFailure ? cameraFailure.attempts + 1 : 1;
        const code = err && err.code ? err.code : 'camera_failed';
        cameraFailure = { attempts: attempts, code: code, nextAt: at + cameraBackoff(attempts) };
        setState('FAULT', 'camera_retry_wait', code, null);
    }

    function recordDisplayFailure(err, at) {
        const attempts = displayFailure ? displayFailure.attempts + 1 : 1;
        const code = err && err.code ? err.code : 'display_failed';
        displayFailure = { attempts: attempts, code: code, nextAt: at + displayBackoff(attempts) };
        setState('FAULT', 'display_retry_wait', code, null);
    }

    async function failDisplay(err, at, hideAlreadyAttempted) {
        if (!hideAlreadyAttempted) await attemptHide();
        const releaseErr = await attemptRelease();
        recordDisplayFailure(err, at);
        if (releaseErr) recordCameraFailure(releaseErr, at);
    }

    async function failCamera(err, at, options) {
        const opts = options || {};
        if (opts.hide !== false) {
            const hideErr = await attemptHide();
            if (hideErr) recordDisplayFailure(hideErr, at);
        }
        if (opts.release) await attemptRelease();
        recordCameraFailure(err, at);
    }

    async function reconcile(at) {
        if (stopped) return;

        if (cameraFailure && at < cameraFailure.nextAt) {
            setState('FAULT', 'camera_retry_wait', cameraFailure.code, null);
            return;
        }
        if (displayFailure && at < displayFailure.nextAt) {
            setState('FAULT', 'display_retry_wait', displayFailure.code, null);
            return;
        }

        if (!screensEnabled()) {
            try {
                await configureDisplay();
            } catch (err) {
                await failDisplay(err, at, false);
                return;
            }
            const hideErr = await attemptHide();
            if (hideErr) {
                await failDisplay(hideErr, at, true);
                return;
            }
            displayFailure = null;
            const releaseErr = await attemptRelease();
            if (releaseErr) {
                await failCamera(releaseErr, at, { hide: false });
                return;
            }
            cameraFailure = null;
            setState('DISABLED', 'screens_disabled', null, null);
            return;
        }

        try {
            await configureDisplay();
        } catch (err) {
            await failDisplay(err, at, false);
            return;
        }

        if (priority.yield) {
            const hideErr = await attemptHide();
            if (hideErr) {
                await failDisplay(hideErr, at, true);
                return;
            }
            displayFailure = null;

            if (priority.reason === 'turnview_conflict') {
                const releaseErr = await attemptRelease();
                if (releaseErr) {
                    await failCamera(releaseErr, at, { hide: false });
                    return;
                }
                cameraFailure = null;
                setState('FAULT', 'turnview_conflict', 'turnview_conflict', null);
                return;
            }

            if (priority.reason === 'factory_camera' ||
                priority.reason === 'parking_active' ||
                priority.reason === 'reverse_active') {
                let cameraSnap = camera.snapshot ? camera.snapshot() : null;
                if (cameraSnap && cameraSnap.state === 'ACTIVE') {
                    try {
                        await camera.standby(indicatorOutput.lastPerspective || 3);
                        cameraSnap = camera.snapshot ? camera.snapshot() : null;
                    } catch (err) {
                        await failCamera(err, at, { hide: false });
                        return;
                    }
                }
                try {
                    await camera.release();
                    cameraFailure = null;
                } catch (err) {
                    await failCamera(err, at, { hide: false });
                    return;
                }
                setState('YIELD', priority.reason, null, null);
                return;
            }

            const releaseErr = await attemptRelease();
            if (releaseErr) {
                await failCamera(releaseErr, at, { hide: false });
                return;
            }
            cameraFailure = null;
            setState('YIELD', priority.reason, null, null);
            return;
        }

        const wanted = indicatorOutput.visible ? indicatorOutput.perspective : null;
        if (wanted !== 3 && wanted !== 4) {
            const hideErr = await attemptHide();
            if (hideErr) {
                await failDisplay(hideErr, at, true);
                return;
            }
            displayFailure = null;
            let cameraSnap = camera.snapshot ? camera.snapshot() : null;
            if (cameraSnap && cameraSnap.state === 'ACTIVE') {
                try {
                    await camera.standby(indicatorOutput.lastPerspective || 3);
                    cameraSnap = camera.snapshot ? camera.snapshot() : null;
                } catch (err) {
                    await failCamera(err, at, { hide: false });
                    return;
                }
            }
            if (config.prewarmAttach) {
                try {
                    await camera.prewarm();
                    cameraFailure = null;
                } catch (err) {
                    await failCamera(err, at, { hide: false });
                    return;
                }
            } else {
                const hasSession = !cameraSnap || cameraSnap.state !== 'DETACHED';
                if (hasSession) {
                    try {
                        await camera.release();
                        cameraFailure = null;
                    } catch (err) {
                        await failCamera(err, at, { hide: false });
                        return;
                    }
                }
            }
            setState('PREWARM', 'no_indicator', null, null);
            return;
        }

        try {
            await camera.prewarm();
            cameraFailure = null;
        } catch (err) {
            await failCamera(err, at);
            return;
        }

        if (!camera.isWarm(at)) {
            const hideErr = await attemptHide();
            if (hideErr) {
                await failDisplay(hideErr, at, true);
                return;
            }
            displayFailure = null;
            setState('PREWARM', 'warming', null, null);
            return;
        }

        try {
            await camera.activate(wanted);
        } catch (err) {
            const cameraSnap = camera.snapshot ? camera.snapshot() : null;
            const reclaimed = !!(cameraSnap && cameraSnap.state === 'PREWARM');
            await failCamera(err, at, { release: !reclaimed });
            return;
        }

        try {
            await display.show(wanted);
        } catch (err) {
            await failDisplay(err, at, false);
            return;
        }

        displayFailure = null;
        setState('ACTIVE', 'showing', null, wanted);
    }

    function enqueue(task) {
        const run = queue.then(task, task);
        queue = run.catch(function (err) {
            setState('FAULT', 'internal_error', err && err.code ? err.code : 'internal_error', null);
            return snapshot();
        });
        return run;
    }

    return {
        setConfig: function (nextConfig) {
            config = cloneConfig(nextConfig);
            return enqueue(function () {
                return reconcile(now()).then(snapshot);
            });
        },
        setContext: function (context) {
            const previousYield = priority.yield;
            priority = classifyPriority(context || {});
            if (previousYield && !priority.yield) {
                cameraFailure = null;
                displayFailure = null;
            }
            return enqueue(function () {
                return reconcile(now()).then(snapshot);
            });
        },
        updateIndicators: function (status1, status2, at) {
            const when = at === undefined ? now() : at;
            indicatorOutput = indicator.update(status1, status2, when);
            return enqueue(function () {
                return reconcile(when).then(snapshot);
            });
        },
        tick: function (at) {
            const when = at === undefined ? now() : at;
            indicatorOutput = indicator.tick(when);
            return enqueue(function () {
                return reconcile(when).then(snapshot);
            });
        },
        stop: function () {
            stopped = true;
            return enqueue(async function () {
                await attemptHide();
                try { await camera.release(); } catch (err) { /* best effort */ }
                setState('DISABLED', 'stopped', null, null);
                return snapshot();
            });
        },
        flush: function () {
            return queue.then(snapshot);
        },
        snapshot: snapshot
    };
}

module.exports = { createController: createController, cameraBackoff: cameraBackoff, displayBackoff: displayBackoff };
