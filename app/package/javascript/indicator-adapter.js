'use strict';

function unwrapStatus(value) {
    if (Array.isArray(value)) return value[0] || null;
    if (value && value.status && typeof value.status === 'object') return value.status;
    if (value && value.value && typeof value.value === 'object') return value.value;
    return value || null;
}

function ignore() {}

function callFieldUnsubscribe(field, value) {
    if (typeof value === 'function') {
        try {
            return Promise.resolve(value()).catch(ignore);
        } catch (err) {
            return Promise.resolve();
        }
    }
    if (field && typeof field.unsubscribe === 'function' &&
        value !== undefined && value !== null) {
        try {
            return Promise.resolve(field.unsubscribe(value)).catch(ignore);
        } catch (err) {
            return Promise.resolve();
        }
    }
    return Promise.resolve();
}

function createIndicatorAdapter(proxy, onChange, options) {
    const opts = options || {};
    let status1 = null;
    let status2 = null;
    let started = false;
    let bindings = [];

    function emit() {
        if (!started) return;
        if (typeof onChange === 'function') onChange(status1, status2);
    }

    function setStatus(index, value) {
        if (!started) return;
        if (index === 1) status1 = unwrapStatus(value);
        else status2 = unwrapStatus(value);
        emit();
    }

    function bind(name, index) {
        const property = proxy && proxy[name];
        if (!property) return;

        let cancelled = false;
        let unsubscribe = null;
        let hasId = false;
        let pending = null;

        function handler(value) {
            if (cancelled || !started) return;
            setStatus(index, value);
        }

        function cancel() {
            if (cancelled) return pending || Promise.resolve();
            cancelled = true;
            if (typeof unsubscribe === 'function') {
                const fn = unsubscribe;
                unsubscribe = null;
                hasId = false;
                return callFieldUnsubscribe(property, fn);
            }
            if (hasId) {
                const id = unsubscribe;
                unsubscribe = null;
                hasId = false;
                return callFieldUnsubscribe(property, id);
            }
            if (pending) return pending;
            return Promise.resolve();
        }

        bindings.push({ cancel: cancel });

        if (typeof property.subscribe === 'function') {
            let result;
            try {
                result = property.subscribe(handler);
            } catch (err) {
                result = undefined;
            }
            if (typeof result === 'function') {
                unsubscribe = result;
            } else if (result && typeof result.then === 'function') {
                pending = Promise.resolve(result).then(function (value) {
                    pending = null;
                    if (cancelled) return callFieldUnsubscribe(property, value);
                    if (typeof value === 'function') {
                        unsubscribe = value;
                    } else if (value !== undefined && value !== null) {
                        unsubscribe = value;
                        hasId = true;
                    }
                    return null;
                }, function () {
                    pending = null;
                    return null;
                });
            } else if (result !== undefined && result !== null) {
                unsubscribe = result;
                hasId = true;
            }
        } else if (typeof property.on === 'function') {
            try {
                property.on('change', handler);
                unsubscribe = function () {
                    if (typeof property.off === 'function') property.off('change', handler);
                };
            } catch (err) {
                unsubscribe = null;
            }
        }

        if (typeof property.getValue === 'function') {
            Promise.resolve().then(function () {
                return property.getValue();
            }).then(function (value) {
                if (value !== undefined && !cancelled && started) setStatus(index, value);
            }).catch(ignore);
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
            started = false;
            const list = bindings;
            bindings = [];
            const jobs = [];
            list.forEach(function (binding) {
                let job;
                try {
                    job = binding.cancel();
                } catch (err) {
                    job = null;
                }
                jobs.push(Promise.resolve(job).catch(ignore));
            });
            return Promise.all(jobs).then(function () {
                return undefined;
            });
        },
        snapshot: function () {
            return { status1: status1, status2: status2 };
        }
    };
}

module.exports = { createIndicatorAdapter: createIndicatorAdapter, unwrapStatus: unwrapStatus };
