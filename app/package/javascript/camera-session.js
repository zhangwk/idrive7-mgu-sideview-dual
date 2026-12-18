'use strict';
const { CameraError } = require('./camera-adapter');

function createCameraSession(options) {
    const opts = options || {};
    const adapter = opts.adapter;
    const cookieStore = opts.cookieStore || null;
    const warmupMs = opts.warmupMs === undefined ? 10000 : opts.warmupMs;
    const now = opts.now || Date.now;
    const onState = opts.onState || function () {};
    let cookie = null;
    let state = 'DETACHED';
    let warmupUntil = 0;
    let lastPerspective = 3;
    let activePerspective = null;
    let reason = 'initial';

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
        if (cookieStore) cookieStore.save(value);
    }

    function clearCookie() {
        cookie = null;
        if (cookieStore) cookieStore.clear();
    }

    async function recoverStale() {
        if (cookie !== null) return;
        const stored = cookieStore ? cookieStore.load() : null;
        if (stored === null || stored === undefined) return;
        cookie = stored;
        try {
            await adapter.detach(stored);
            clearCookie();
        } catch (err) {
            setState('UNCERTAIN', 'stale_cookie_detach_failed');
            throw err;
        }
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
        try {
            await adapter.detach(cookie);
            clearCookie();
            setState('DETACHED', 'recovered');
            return true;
        } catch (err) {
            setState('UNCERTAIN', 'cleanup_failed');
            return false;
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
        try {
            await adapter.changeState(cookie, {
                application: 'DR_ACTIVE',
                mode: 'MODE_MOSAIK',
                perspective: perspective
            });
            activePerspective = perspective;
            lastPerspective = perspective;
            setState('ACTIVE', 'active');
        } catch (err) {
            setState('UNCERTAIN', err.code || 'change_state_failed');
            await cleanupUncertain();
            throw err;
        }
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
                // standby() already attempted cleanup; detach below only when a cookie remains.
            }
        }
        if (cookie !== null) {
            try {
                await adapter.detach(cookie);
                clearCookie();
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
        isWarm: isWarm,
        snapshot: snapshot,
        cleanupUncertain: cleanupUncertain
    };
}

module.exports = { createCameraSession: createCameraSession };
