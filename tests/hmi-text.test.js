'use strict';
const assert = require('assert');
const hmiTextModule = require('../app/package/javascript/hmi-text');

async function expectReject(promise, code) {
    let error = null;
    try {
        await promise;
    } catch (err) {
        error = err;
    }
    assert.ok(error, 'expected rejection ' + code);
    assert.strictEqual(error.code, code);
    return error;
}

function createComponent() {
    const calls = [];
    const strings = [];
    const bundle = {
        setStrings: function (values) {
            strings.push(values);
            return Promise.resolve();
        }
    };
    return {
        calls: calls,
        strings: strings,
        setValue: function (row, cell, value, kind) {
            calls.push({ row: row, cell: cell, value: value, kind: kind });
            return Promise.resolve();
        },
        getStringBundle: function () { return bundle; }
    };
}

module.exports = async function run() {
    assert.strictEqual(hmiTextModule.SLOT_COUNT, 256);
    assert.strictEqual(hmiTextModule.slotId(0), 'SID_CN_DYNAMIC_0000');
    assert.strictEqual(hmiTextModule.slotId(255), 'SID_CN_DYNAMIC_0255');

    const text = hmiTextModule.createHmiText();
    const componentA = createComponent();
    const componentB = createComponent();

    await text.set(componentA, 2, 3, 'Left Side View');
    assert.deepStrictEqual(componentA.calls[0], {
        row: 2,
        cell: 3,
        value: 'Left Side View',
        kind: 'Text'
    });
    assert.strictEqual(componentA.strings.length, 0);

    await text.set(componentA, 2, 3, '左转向：左侧视图');
    assert.strictEqual(componentA.strings.length, 1);
    assert.deepStrictEqual(componentA.strings[0], {
        SID_CN_DYNAMIC_0000: '左转向：左侧视图'
    });
    assert.deepStrictEqual(componentA.calls[1], {
        row: 2,
        cell: 3,
        value: 'SID_CN_DYNAMIC_0000',
        kind: 'StringId'
    });

    await text.set(componentA, 2, 3, '右转向：右侧视图');
    assert.strictEqual(componentA.strings.length, 2);
    assert.deepStrictEqual(componentA.strings[1], {
        SID_CN_DYNAMIC_0000: '右转向：右侧视图'
    });
    assert.strictEqual(componentA.calls[2].value, 'SID_CN_DYNAMIC_0000');

    await text.set(componentA, 4, 0, '车机屏不可用');
    assert.strictEqual(componentA.calls[3].value, 'SID_CN_DYNAMIC_0001');

    await text.set(componentB, 0, 0, '仪表屏不可用');
    assert.strictEqual(componentB.calls[0].value, 'SID_CN_DYNAMIC_0002');
    assert.deepStrictEqual(componentB.strings[0], {
        SID_CN_DYNAMIC_0002: '仪表屏不可用'
    });

    const limited = hmiTextModule.createHmiText({ maxSlots: 2 });
    const limitedComponent = createComponent();
    await limited.set(limitedComponent, 0, 0, '第一');
    await limited.set(limitedComponent, 0, 1, '第二');
    await expectReject(limited.set(limitedComponent, 0, 2, '第三'), 'text_slots_exhausted');
    assert.strictEqual(limitedComponent.calls.length, 2);
};
