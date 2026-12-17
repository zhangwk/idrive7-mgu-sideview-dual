'use strict';
const assert = require('assert');
const { classifyCameraState, classifyPriority } = require('../app/package/javascript/priority');

module.exports = async function run() {
    assert.deepStrictEqual(
        classifyCameraState({ application: 'TOPREARVIEW', mode: 'MODE_MOSAIK', perspective: 1 }, null),
        { yield: true, reason: 'factory_camera' }
    );
    assert.deepStrictEqual(
        classifyCameraState({ application: 'DR_STANDBY', mode: 'MODE_MOSAIK', perspective: 7 }, null),
        { yield: false, reason: 'idle_standby' }
    );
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
