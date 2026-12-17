'use strict';

const CONTROL = { 0: 'off', 1: 'left', 2: 'right', 3: 'left', 4: 'right', 8: 'hazard' };
const ACTIVE = {
    0: 'off',
    7: 'left', 8: 'right', 9: 'left', 10: 'right',
    18: 'left', 19: 'right', 20: 'left', 21: 'right', 22: 'left', 23: 'right'
};

function unwrap(value) {
    return value && typeof value === 'object' ? (value.name || value.value) : value;
}

function decodeOne(value, table) {
    const v = unwrap(value);
    if (typeof v === 'number') return table[v] || 'unknown';
    if (typeof v === 'string') {
        const upper = v.toUpperCase();
        const num = Number(upper);
        if (upper !== '' && !isNaN(num)) return table[num] || 'unknown';
        if (upper === 'OFF' || /(^|_)OFF$/.test(upper)) return 'off';
        if (upper.indexOf('HAZARD') >= 0 || upper.indexOf('WARNING') >= 0) return 'hazard';
        if (upper.indexOf('LEFT') >= 0) return 'left';
        if (upper.indexOf('RIGHT') >= 0) return 'right';
    }
    return 'unknown';
}

function decodeIndicators(status1, status2) {
    const states = [];
    [status1, status2].forEach(function (status) {
        if (!status) return;
        states.push(decodeOne(status.controlIndicateDirection, CONTROL));
        states.push(decodeOne(status.activeFunctionIndicateDirection, ACTIVE));
    });
    if (states.indexOf('hazard') >= 0) return 'hazard';
    const left = states.indexOf('left') >= 0;
    const right = states.indexOf('right') >= 0;
    if (left && right) return 'hazard';
    if (left) return 'left';
    if (right) return 'right';
    return 'off';
}

function createIndicatorStateMachine(options) {
    const holdMs = options && options.holdMs ? options.holdMs : 900;
    let direction = null;
    let lastSeen = 0;
    let lastPerspective = 3;

    function apply(nextDirection, nowMs) {
        if (nextDirection === 'hazard') {
            direction = null;
            return { visible: false, perspective: null, reason: 'hazard', lastPerspective: lastPerspective };
        }
        if (nextDirection === 'left' || nextDirection === 'right') {
            const perspective = nextDirection === 'left' ? 3 : 4;
            const changed = direction !== null && direction !== nextDirection;
            direction = nextDirection;
            lastSeen = nowMs;
            lastPerspective = perspective;
            return {
                visible: true,
                perspective: perspective,
                reason: changed ? 'direction_changed' : 'active',
                lastPerspective: lastPerspective
            };
        }
        if (direction !== null && nowMs - lastSeen < holdMs) {
            return {
                visible: true,
                perspective: lastPerspective,
                reason: 'hold',
                lastPerspective: lastPerspective
            };
        }
        direction = null;
        return { visible: false, perspective: null, reason: 'timeout', lastPerspective: lastPerspective };
    }

    return {
        update: function (status1, status2, nowMs) {
            return apply(decodeIndicators(status1, status2), nowMs);
        },
        tick: function (nowMs) {
            return apply('off', nowMs);
        },
        snapshot: function () {
            return {
                direction: direction,
                lastPerspective: lastPerspective,
                lastSeen: lastSeen,
                visible: direction !== null
            };
        }
    };
}

module.exports = { decodeIndicators, createIndicatorStateMachine };
