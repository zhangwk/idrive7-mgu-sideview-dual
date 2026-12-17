'use strict';

const FACTORY_NAME = /^(TOPREARVIEW|SIDEVIEW|RFK|OFFROAD|REMOTE360)$/i;
const FACTORY_NUMBER = [1, 2, 3, 20, 60];

function unwrap(value) {
    return value && typeof value === 'object' ? (value.name || value.value) : value;
}

function normalizeMode(value) {
    const v = unwrap(value);
    if (v === 50 || v === '50') return 'MODE_MOSAIK';
    return typeof v === 'string' ? v.toUpperCase() : v;
}

function classifyCameraState(state, expected) {
    if (!state) return { yield: false, reason: 'no_state' };
    const v = state.v || state;
    const rawApp = unwrap(v.application);
    const appText = typeof rawApp === 'string' ? rawApp.toUpperCase() : '';
    const appNumber = typeof rawApp === 'number' ? rawApp : Number(rawApp);
    const mode = normalizeMode(v.mode);
    const perspective = Number(unwrap(v.perspective));

    if (FACTORY_NAME.test(appText)) return { yield: true, reason: 'factory_camera' };
    if (typeof rawApp === 'number' && FACTORY_NUMBER.indexOf(rawApp) >= 0) {
        return { yield: true, reason: 'factory_camera' };
    }
    if (appText === 'DR_ACTIVE' || rawApp === 51 || rawApp === '51') {
        const ours = expected && expected.active && mode === 'MODE_MOSAIK' && perspective === expected.perspective;
        return ours ? { yield: false, reason: 'self_active' } : { yield: true, reason: 'other_active' };
    }
    if (appText === 'DR_STANDBY' || rawApp === 50 || rawApp === '50') {
        const idle = mode === 'MODE_MOSAIK' && perspective === 7;
        const selfStandby = expected && expected.active && mode === 'MODE_MOSAIK' && perspective === expected.perspective;
        return idle || selfStandby ? { yield: false, reason: 'idle_standby' } : { yield: true, reason: 'other_standby' };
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

module.exports = { classifyCameraState, classifyPriority };
