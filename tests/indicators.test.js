'use strict';
const assert = require('assert');
const { decodeIndicators, createIndicatorStateMachine } = require('../app/package/javascript/indicators');

module.exports = async function run() {
    assert.strictEqual(decodeIndicators({ controlIndicateDirection: 1 }, null), 'left');
    assert.strictEqual(decodeIndicators({ controlIndicateDirection: 'CONTROL_INDICATE_DIRECTION_RIGHT' }, null), 'right');
    assert.strictEqual(decodeIndicators(null, { activeFunctionIndicateDirection: 22 }), 'left');
    assert.strictEqual(decodeIndicators({ controlIndicateDirection: 1 }, { activeFunctionIndicateDirection: 8 }), 'hazard');
    assert.strictEqual(decodeIndicators({ controlIndicateDirection: 8 }, null), 'hazard');

    const sm = createIndicatorStateMachine({ holdMs: 900 });
    let out = sm.update({ controlIndicateDirection: 1 }, null, 1000);
    assert.deepStrictEqual(out, { visible: true, perspective: 3, reason: 'active', lastPerspective: 3 });
    out = sm.tick(1500);
    assert.strictEqual(out.visible, true);
    assert.strictEqual(out.perspective, 3);
    out = sm.tick(1900);
    assert.strictEqual(out.visible, false);
    assert.strictEqual(out.reason, 'timeout');

    const continuous = createIndicatorStateMachine({ holdMs: 900 });
    continuous.update({ controlIndicateDirection: 1 }, null, 1000);
    continuous.tick(1700);
    continuous.update({ controlIndicateDirection: 1 }, null, 1750);
    assert.strictEqual(continuous.tick(2600).visible, true);
    assert.strictEqual(continuous.tick(2650).visible, false);

    const switched = createIndicatorStateMachine({ holdMs: 900 });
    switched.update({ controlIndicateDirection: 1 }, null, 1000);
    out = switched.update({ controlIndicateDirection: 2 }, null, 1100);
    assert.strictEqual(out.perspective, 4);
    assert.strictEqual(out.reason, 'direction_changed');

    out = switched.update({ controlIndicateDirection: 8 }, null, 1200);
    assert.strictEqual(out.visible, false);
    assert.strictEqual(out.reason, 'hazard');
    assert.strictEqual(out.lastPerspective, 4);
};
