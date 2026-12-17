'use strict';

const SLOT_COUNT = 256;

function slotId(index) {
    return 'SID_CN_DYNAMIC_' + ('0000' + index).slice(-4);
}

function isAscii(text) {
    return /^[\x20-\x7e]*$/.test(text);
}

function createHmiText(options) {
    const opts = options || {};
    const maxSlots = opts.maxSlots === undefined ? SLOT_COUNT : opts.maxSlots;
    const componentSlots = new WeakMap();
    let allocated = 0;

    function set(component, row, cell, text) {
        if (!component || typeof component.setValue !== 'function') {
            return Promise.reject(new Error('HMI component is unavailable'));
        }
        const value = text === undefined || text === null ? '' : String(text);
        if (isAscii(value)) {
            return component.setValue(row, cell, value, 'Text');
        }
        if (typeof component.getStringBundle !== 'function') {
            return Promise.reject(new Error('HMI StringBundle is unavailable'));
        }
        let slots = componentSlots.get(component);
        if (!slots) {
            slots = new Map();
            componentSlots.set(component, slots);
        }
        const key = String(row) + ':' + String(cell);
        let sid = slots.get(key);
        if (!sid) {
            if (allocated >= maxSlots) {
                const err = new Error('HMI dynamic text slots exhausted');
                err.code = 'text_slots_exhausted';
                return Promise.reject(err);
            }
            sid = slotId(allocated);
            allocated += 1;
            slots.set(key, sid);
        }
        const strings = {};
        strings[sid] = value;
        const bundle = component.getStringBundle();
        return Promise.resolve(bundle.setStrings(strings)).then(function () {
            return component.setValue(row, cell, sid, 'StringId');
        });
    }

    return { set: set };
}

module.exports = {
    SLOT_COUNT: SLOT_COUNT,
    slotId: slotId,
    createHmiText: createHmiText
};
