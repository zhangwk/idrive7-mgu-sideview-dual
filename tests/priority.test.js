'use strict';
const assert = require('assert');
const { classifyCameraState, classifyPriority } = require('../app/package/javascript/priority');

module.exports = async function run() {
    assert.deepStrictEqual(
        classifyCameraState({ application: 'TOPREARVIEW', mode: 'MODE_MOSAIK', perspective: 1 }, null),
        { yield: true, reason: 'factory_camera' }
    );
    [3, 4, 7].forEach(function (perspective) {
        assert.deepStrictEqual(
            classifyCameraState({
                application: 'DR_STANDBY',
                mode: 'MODE_MOSAIK',
                perspective: perspective
            }, null),
            { yield: false, reason: 'idle_standby' }
        );
    });
    assert.deepStrictEqual(
        classifyCameraState({
            currentState: {
                application: { value: 'DR_STANDBY' },
                mode: { name: 'MODE_MOSAIK' },
                perspective: { v: 4 }
            }
        }, null),
        { yield: false, reason: 'idle_standby' }
    );
    assert.deepStrictEqual(
        classifyCameraState({ application: 50, mode: 50, perspective: 3 }, null),
        { yield: false, reason: 'idle_standby' }
    );
    assert.strictEqual(classifyCameraState(1, null).reason, 'factory_camera');
    assert.strictEqual(classifyCameraState(60, null).reason, 'factory_camera');
    assert.strictEqual(classifyCameraState(50, null).reason, 'other_standby');
    assert.deepStrictEqual(
        classifyCameraState({ application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: 3 }, { active: true, perspective: 3 }),
        { yield: false, reason: 'self_active' }
    );
    assert.strictEqual(
        classifyCameraState({ application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: 1 }, { active: true, perspective: 3 }).yield,
        true
    );
    assert.strictEqual(classifyPriority({ parkingActive: true }).yield, true);
    assert.strictEqual(classifyPriority({ reverseActive: true }).yield, true);
    assert.strictEqual(classifyPriority({ conflict: true }).reason, 'turnview_conflict');
};
