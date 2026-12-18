'use strict';
const { CameraError } = require('./camera-adapter');

const CONFIRM_MS = 2000;
const ASK_TRIES = 2;
const RECLAIM_MS = 10000;
const MISMATCH_MS = 350;
const ATTACH_RETRY_MS = 10000;
const RECONNECT_MS = 5000;
const DEFAULT_POLL_MS = 50;

function isObject(value) {
    return value !== null && typeof value === 'object';
}

function unwrap(value) {
    let current = value;
    for (let depth = 0; depth < 16; depth += 1) {
        if (Array.isArray(current)) {
            let next;
            for (let i = 0; i < current.length; i += 1) {
                if (current[i] !== undefined && current[i] !== null) {
                    next = current[i];
                    break;
                }
            }
            if (next === undefined) return null;
            current = next;
            continue;
        }
        if (!isObject(current)) return current;
        if (current.currentState !== undefined) {
            current = current.currentState;
            continue;
        }
        if (current.v !== undefined) {
            current = current.v;
            continue;
        }
        if (current.application === undefined && current.value !== undefined) {
            current = current.value;
            continue;
        }
        if (current.application === undefined && current.name !== undefined) {
            current = current.name;
            continue;
        }
        return current;
    }
    return null;
}

function numberOrNaN(value) {
    if (value === undefined || value === null || value === '') return NaN;
    return Number(value);
}

function applicationOf(state) {
    const v = unwrap(state);
    if (v === null || v === undefined) return null;
    if (isObject(v)) return v.application === undefined ? null : unwrap(v.application);
    return v;
}

function modeOf(state) {
    const v = unwrap(state);
    if (!isObject(v) || v.mode === undefined) return null;
    return unwrap(v.mode);
}

function perspectiveOf(state) {
    const v = unwrap(state);
    if (!isObject(v) || v.perspective === undefined) return NaN;
    return numberOrNaN(unwrap(v.perspective));
}

function isActiveApplication(value) {
    if (typeof value === 'string') {
        const upper = value.toUpperCase();
        return upper === 'DR_ACTIVE' || upper === '51';
    }
    return value === 51;
}

function isMosaiMode(value) {
    if (value === null || value === undefined) return true;
    if (typeof value === 'string') {
        const upper = value.toUpperCase();
        return upper === 'MODE_MOSAIK' || upper === '50';
    }
    return value === 50;
}

function isDesiredActive(state, perspective) {
    const app = applicationOf(state);
    if (!isActiveApplication(app)) return false;
    if (!isMosaiMode(modeOf(state))) return false;
    const currentPerspective = perspectiveOf(state);
    return !isNaN(currentPerspective) && currentPerspective === perspective;
}

function isActiveMismatch(state, perspective) {
    const app = applicationOf(state);
    if (!isActiveApplication(app)) return false;
    return !isDesiredActive(state, perspective);
}

function createCameraSession(options) {
    const opts = options || {};
    const adapter = opts.adapter;
    const cookieStore = opts.cookieStore || null;
    const warmupMs = opts.warmupMs === undefined ? 10000 : opts.warmupMs;
    const confirmMs = opts.confirmMs === undefined ? CONFIRM_MS : opts.confirmMs;
    const askTries = opts.askTries === undefined ? ASK_TRIES : Math.max(1, Math.floor(opts.askTries));
    const reclaimMs = opts.reclaimMs === undefined ? RECLAIM_MS : opts.reclaimMs;
    const mismatchMs = opts.mismatchMs === undefined ? MISMATCH_MS : opts.mismatchMs;
    const pollMs = opts.pollMs === undefined ? DEFAULT_POLL_MS : Math.max(1, opts.pollMs);
    const now = opts.now || Date.now;
    const onState = opts.onState || function () {};
    const getState = typeof opts.getState === 'function' ? opts.getState : null;
    const getProxyState = typeof opts.getProxyState === 'function' ? opts.getProxyState : null;
    const setTimeoutFn = opts.setTimeout || setTimeout;
    const clearTimeoutFn = opts.clearTimeout || clearTimeout;

    let cookie = null;
    let state = 'DETACHED';
    let warmupUntil = 0;
    let lastPerspective = 3;
    let activePerspective = null;
    let reason = 'initial';
    let lastReclaimAt = null;

    function snapshot() {
        return {
            state: state,
            cookie: cookie,
            warmupUntil: warmupUntil,
            lastPerspective: lastPerspective,
            activePerspective: activePerspective,
            reason: reason
        };
    }

    function setState(next, nextReason) {
        state = next;
        reason = nextReason;
        onState(snapshot());
    }

    function saveCookie(value) {
        cookie = value;
        if (!cookieStore) return;
        try {
            cookieStore.save(value);
        } catch (err) {
            /* keep the in-memory cookie so an attached session is not lost */
        }
    }

    function removeStoredCookie(value) {
        if (!cookieStore) return;
        try {
            if (typeof cookieStore.remove === 'function') cookieStore.remove(value);
            else if (typeof cookieStore.clear === 'function') cookieStore.clear();
        } catch (err) {
            /* cookie persistence cleanup is best effort */
        }
    }

    function clearCookie(value) {
        const old = value === undefined ? cookie : value;
        if (cookie === old) cookie = null;
        removeStoredCookie(old);
    }

    function storedCookies() {
        if (!cookieStore) return [];
        try {
            if (typeof cookieStore.list === 'function') {
                const all = cookieStore.list();
                return Array.isArray(all) ? all.slice() : [];
            }
            if (typeof cookieStore.loadAll === 'function') {
                const all = cookieStore.loadAll();
                return Array.isArray(all) ? all.slice() : [];
            }
            const one = cookieStore.load();
            return one === null || one === undefined ? [] : [one];
        } catch (err) {
            return [];
        }
    }

    function standbyPerspective() {
        return lastPerspective === 3 || lastPerspective === 4 ? lastPerspective : 1;
    }

    function standbyDesired(perspective) {
        return {
            application: 'DR_STANDBY',
            mode: 'MODE_MOSAIK',
            perspective: perspective === 3 || perspective === 4 ? perspective : 1
        };
    }

    function proxyReady() {
        if (!getProxyState) return true;
        let value;
        try {
            value = getProxyState();
        } catch (err) {
            return false;
        }
        if (value === undefined || value === null) return true;
        const normalized = unwrap(value);
        if (normalized === undefined || normalized === null) return true;
        if (typeof normalized === 'string') return normalized.toUpperCase() === 'READY';
        if (isObject(normalized) && typeof normalized.name === 'string') {
            return normalized.name.toUpperCase() === 'READY';
        }
        return false;
    }

    function readState(perspective) {
        if (!proxyReady()) {
            return { confirmed: false, mismatch: false };
        }
        let value;
        try {
            value = getState();
        } catch (err) {
            return { confirmed: false, mismatch: false };
        }
        return {
            confirmed: isDesiredActive(value, perspective),
            mismatch: isActiveMismatch(value, perspective)
        };
    }

    function waitForActive(perspective, timeoutMs) {
        const first = readState(perspective);
        if (first.confirmed) return Promise.resolve(true);
        if (timeoutMs <= 0) return Promise.resolve(false);
        let waitMs = timeoutMs;
        if (first.mismatch && mismatchMs > waitMs) waitMs = mismatchMs;
        if (waitMs <= 0) return Promise.resolve(false);

        return new Promise(function (resolve) {
            let finished = false;
            let timeoutTimer = null;
            let pollTimer = null;

            function finish(value) {
                if (finished) return;
                finished = true;
                if (timeoutTimer !== null) {
                    clearTimeoutFn(timeoutTimer);
                    timeoutTimer = null;
                }
                if (pollTimer !== null) {
                    clearTimeoutFn(pollTimer);
                    pollTimer = null;
                }
                resolve(value);
            }

            function poll() {
                if (finished) return;
                const current = readState(perspective);
                if (current.confirmed) {
                    finish(true);
                    return;
                }
                pollTimer = setTimeoutFn(poll, Math.min(pollMs, waitMs));
            }

            timeoutTimer = setTimeoutFn(function () {
                finish(false);
            }, waitMs);
            pollTimer = setTimeoutFn(poll, Math.min(pollMs, waitMs));
        });
    }

    async function recoverStale() {
        if (cookie !== null) return;
        const stored = storedCookies();
        if (!stored.length) return;
        let failedCookie = null;
        let lastError = null;
        for (let i = 0; i < stored.length; i += 1) {
            const value = stored[i];
            try {
                await adapter.changeState(value, standbyDesired(standbyPerspective()));
            } catch (err) {
                /* standby is best effort before detach */
            }
            try {
                await adapter.detach(value);
                removeStoredCookie(value);
            } catch (err) {
                if (!lastError) {
                    failedCookie = value;
                    lastError = err;
                }
            }
        }
        if (lastError) {
            cookie = failedCookie;
            setState('UNCERTAIN', 'stale_cookie_detach_failed');
            throw lastError;
        }
        if (state === 'UNCERTAIN') setState('DETACHED', 'recovered');
    }

    async function cleanupStale() {
        if (cookie !== null || state === 'UNCERTAIN') {
            const cleaned = await cleanupUncertain();
            if (!cleaned && state === 'UNCERTAIN') return;
        }
        await recoverStale();
    }

    async function attach() {
        if (state === 'UNCERTAIN') {
            throw new CameraError('camera_uncertain', 'camera state is uncertain; cleanup required');
        }
        if (cookie !== null) return cookie;
        try {
            const value = await adapter.attach();
            saveCookie(value);
            warmupUntil = now() + warmupMs;
            activePerspective = null;
            setState('PREWARM', 'attached');
            return value;
        } catch (err) {
            if (cookie === null) {
                setState('DETACHED', err.code || 'attach_failed');
            } else {
                setState('UNCERTAIN', err.code || 'attach_failed');
            }
            throw err;
        }
    }

    async function prewarm() {
        if (state === 'UNCERTAIN') {
            const cleaned = await cleanupUncertain();
            if (!cleaned) {
                throw new CameraError('camera_uncertain', 'camera state is uncertain; cleanup required');
            }
        }
        await recoverStale();
        return attach();
    }

    async function cleanupUncertain() {
        if (cookie === null) {
            if (state === 'UNCERTAIN') {
                setState('DETACHED', 'recovered');
                return true;
            }
            return false;
        }
        const oldCookie = cookie;
        try {
            await adapter.changeState(oldCookie, standbyDesired(standbyPerspective()));
        } catch (err) {
            /* best effort before detach */
        }
        try {
            await adapter.detach(oldCookie);
            clearCookie(oldCookie);
            setState('DETACHED', 'recovered');
            return true;
        } catch (err) {
            setState('UNCERTAIN', 'cleanup_failed');
            return false;
        }
    }

    async function reclaimSession(perspective) {
        if (lastReclaimAt !== null && now() - lastReclaimAt < reclaimMs) {
            return { skipped: true };
        }
        lastReclaimAt = now();
        const oldCookie = cookie;
        if (oldCookie !== null) {
            try {
                await adapter.changeState(oldCookie, standbyDesired(perspective));
            } catch (err) {
                /* best effort before detach */
            }
            try {
                await adapter.detach(oldCookie);
                clearCookie(oldCookie);
            } catch (err) {
                setState('UNCERTAIN', err.code || 'reclaim_detach_failed');
                return { ok: false, error: err };
            }
        }
        try {
            const value = await adapter.attach();
            saveCookie(value);
            warmupUntil = now() + warmupMs;
            activePerspective = null;
            setState('PREWARM', 'reclaimed');
            return { ok: true, cookie: value };
        } catch (err) {
            setState('DETACHED', err.code || 'reclaim_attach_failed');
            return { ok: false, error: err };
        }
    }

    async function activate(perspective) {
        if (perspective !== 3 && perspective !== 4) {
            throw new CameraError('invalid_perspective', 'perspective must be 3 or 4');
        }
        if (state === 'UNCERTAIN') {
            throw new CameraError('camera_uncertain', 'camera state is uncertain; cleanup required');
        }
        if (cookie === null || now() < warmupUntil) {
            throw new CameraError('not_warm', 'camera is not warm yet');
        }

        const desired = {
            application: 'DR_ACTIVE',
            mode: 'MODE_MOSAIK',
            perspective: perspective
        };

        if (!getState) {
            try {
                await adapter.changeState(cookie, desired);
                activePerspective = perspective;
                lastPerspective = perspective;
                setState('ACTIVE', 'active');
                return;
            } catch (err) {
                setState('UNCERTAIN', err.code || 'change_state_failed');
                await cleanupUncertain();
                throw err;
            }
        }

        let lastError = null;
        for (let attempt = 0; attempt < askTries; attempt += 1) {
            let changed = false;
            try {
                await adapter.changeState(cookie, desired);
                changed = true;
            } catch (err) {
                lastError = err;
            }
            if (changed) {
                const confirmed = await waitForActive(perspective, confirmMs);
                if (confirmed) {
                    activePerspective = perspective;
                    lastPerspective = perspective;
                    setState('ACTIVE', 'active');
                    return;
                }
                lastError = new CameraError(
                    'camera_confirm_failed',
                    'camera did not confirm DR_ACTIVE perspective ' + perspective
                );
            }
        }

        const failure = lastError || new CameraError(
            'camera_confirm_failed',
            'camera did not confirm DR_ACTIVE perspective ' + perspective
        );
        const reclaimed = await reclaimSession(perspective);
        if (reclaimed.skipped) {
            setState('UNCERTAIN', failure.code || 'camera_confirm_failed');
        }
        throw failure;
    }

    async function standby(perspective) {
        if (state !== 'ACTIVE' || cookie === null) {
            activePerspective = null;
            return;
        }
        const selected = perspective === 3 || perspective === 4 ? perspective : lastPerspective;
        try {
            await adapter.changeState(cookie, {
                application: 'DR_STANDBY',
                mode: 'MODE_MOSAIK',
                perspective: selected
            });
            activePerspective = null;
            lastPerspective = selected;
            setState('PREWARM', 'standby');
        } catch (err) {
            setState('UNCERTAIN', err.code || 'standby_failed');
            await cleanupUncertain();
            throw err;
        }
    }

    async function yieldSession() {
        if (state === 'ACTIVE') {
            try {
                await standby(lastPerspective);
            } catch (err) {
                /* standby already attempted cleanup; detach below only if a cookie remains */
            }
        }
        if (cookie !== null) {
            const oldCookie = cookie;
            try {
                await adapter.detach(oldCookie);
                clearCookie(oldCookie);
                setState('DETACHED', 'yielded');
            } catch (err) {
                setState('UNCERTAIN', 'yield_detach_failed');
                throw err;
            }
        } else if (state !== 'UNCERTAIN') {
            setState('DETACHED', 'yielded');
        }
    }

    function isWarm(at) {
        return cookie !== null && state !== 'UNCERTAIN' && (at === undefined ? now() : at) >= warmupUntil;
    }

    return {
        prewarm: prewarm,
        activate: activate,
        standby: standby,
        yield: yieldSession,
        release: yieldSession,
        recoverStale: recoverStale,
        cleanupStale: cleanupStale,
        isWarm: isWarm,
        snapshot: snapshot,
        cleanupUncertain: cleanupUncertain
    };
}

module.exports = {
    CONFIRM_MS: CONFIRM_MS,
    ASK_TRIES: ASK_TRIES,
    RECLAIM_MS: RECLAIM_MS,
    MISMATCH_MS: MISMATCH_MS,
    ATTACH_RETRY_MS: ATTACH_RETRY_MS,
    RECONNECT_MS: RECONNECT_MS,
    createCameraSession: createCameraSession
};
