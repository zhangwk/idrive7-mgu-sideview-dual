'use strict';

const FACTORY_NAME = /^(TOPREARVIEW|SIDEVIEW|RFK|OFFROAD|REMOTE360)$/i;
const FACTORY_NUMBER = [1, 2, 3, 20, 60];

function unwrapScalar(value) {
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

function unwrapState(value) {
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

function normalizeMode(value) {
    const v = unwrapScalar(value);
    if (v === 50 || v === '50') return 'MODE_MOSAIK';
    return typeof v === 'string' ? v.toUpperCase() : v;
}

function classifyCameraState(state, expected) {
    if (state === undefined || state === null) return { yield: false, reason: 'no_state' };
    const v = unwrapState(state);
    if (v === undefined || v === null) return { yield: false, reason: 'no_state' };

    let rawApp;
    let mode;
    let perspective;
    if (v && typeof v === 'object') {
        rawApp = unwrapScalar(v.application);
        mode = normalizeMode(v.mode);
        perspective = Number(unwrapScalar(v.perspective));
    } else {
        rawApp = v;
        mode = undefined;
        perspective = NaN;
    }

    const appText = typeof rawApp === 'string' ? rawApp.toUpperCase() : '';
    const appNumber = rawApp === undefined || rawApp === null || rawApp === '' ?
        NaN : Number(rawApp);

    if (FACTORY_NAME.test(appText)) return { yield: true, reason: 'factory_camera' };
    if (typeof rawApp === 'number' && FACTORY_NUMBER.indexOf(rawApp) >= 0) {
        return { yield: true, reason: 'factory_camera' };
    }
    if (appText === 'DR_ACTIVE' || rawApp === 51 || rawApp === '51') {
        const ours = expected && expected.active && mode === 'MODE_MOSAIK' &&
            perspective === expected.perspective;
        return ours ? { yield: false, reason: 'self_active' } : { yield: true, reason: 'other_active' };
    }
    if (appText === 'DR_STANDBY' || rawApp === 50 || rawApp === '50') {
        return mode === 'MODE_MOSAIK' ? { yield: false, reason: 'idle_standby' } :
            { yield: true, reason: 'other_standby' };
    }
    if (appText === 'OFF' || rawApp === 0 || rawApp === '0') return { yield: false, reason: 'off' };
    if (!isNaN(appNumber) && FACTORY_NUMBER.indexOf(appNumber) >= 0) {
        return { yield: true, reason: 'factory_camera' };
    }
    return { yield: true, reason: 'unknown_camera_state' };
}

function classifyPriority(input) {
    const data = input || {};
    if (data.conflict) return { yield: true, reason: 'turnview_conflict' };
    if (data.parkingActive) return { yield: true, reason: 'parking_active' };
    if (data.reverseActive) return { yield: true, reason: 'reverse_active' };
    return classifyCameraState(data.cameraState, data.expected);
}

module.exports = { classifyCameraState: classifyCameraState, classifyPriority: classifyPriority };
