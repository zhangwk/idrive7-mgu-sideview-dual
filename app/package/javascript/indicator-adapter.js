'use strict';

function unwrapStatus(value) {
    if (Array.isArray(value)) return value[0] || null;
    if (value && value.status && typeof value.status === 'object') return value.status;
    if (value && value.value && typeof value.value === 'object') return value.value;
    return value || null;
}

function createIndicatorAdapter(proxy, onChange, options) {
    const opts = options || {};
    let status1 = null;
    let status2 = null;
    let started = false;
    const unsubscribers = [];

    function emit() {
        if (typeof onChange === 'function') onChange(status1, status2);
    }

    function setStatus(index, value) {
        if (index === 1) status1 = unwrapStatus(value);
        else status2 = unwrapStatus(value);
        emit();
    }

    function bind(name, index) {
        const property = proxy && proxy[name];
        if (!property) return;
        if (typeof property.subscribe === 'function') {
            const off = property.subscribe(function (value) { setStatus(index, value); });
            if (typeof off === 'function') unsubscribers.push(off);
        } else if (typeof property.on === 'function') {
            const handler = function (value) { setStatus(index, value); };
            property.on('change', handler);
            unsubscribers.push(function () {
                if (typeof property.off === 'function') property.off('change', handler);
            });
        }
        if (typeof property.getValue === 'function') {
            Promise.resolve().then(function () { return property.getValue(); }).then(function (value) {
                if (value !== undefined) setStatus(index, value);
            }).catch(function () {});
        }
    }

    return {
        start: function () {
            if (started) return;
            started = true;
            bind('StatusFunctionsIndicators', 1);
            bind('StatusFunctionsIndicators2', 2);
        },
        stop: function () {
            while (unsubscribers.length) {
                const off = unsubscribers.pop();
                try { off(); } catch (err) { /* ignore platform unsubscribe errors */ }
            }
            started = false;
        },
        snapshot: function () {
            return { status1: status1, status2: status2 };
        }
    };
}

module.exports = { createIndicatorAdapter: createIndicatorAdapter, unwrapStatus: unwrapStatus };
