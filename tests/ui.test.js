'use strict';
const assert = require('assert');
const configModule = require('../app/package/javascript/config');
const uiModule = require('../app/package/javascript/ui');

function createHarness(options) {
    const opts = options || {};
    const components = {};
    const texts = [];
    const failures = opts.failBind || {};
    const onCalls = {};
    const componentNames = [
        'MAIN_STATUS',
        'BTN_MGU',
        'BTN_CLUSTER',
        'BTN_WIDTH_MINUS',
        'BTN_WIDTH_PLUS',
        'BTN_X_MINUS',
        'BTN_X_PLUS',
        'BTN_Y_MINUS',
        'BTN_Y_PLUS',
        'BTN_RADIUS_MINUS',
        'BTN_RADIUS_PLUS',
        'BTN_SAVE',
        'BTN_RESET'
    ];
    componentNames.forEach(function (name) {
        const handlers = {};
        const component = {
            name: name,
            handlers: handlers,
            on: function (event, handler) {
                onCalls[name] = (onCalls[name] || 0) + 1;
                if (failures[name] > 0) {
                    failures[name] -= 1;
                    throw new Error('bind failed for ' + name);
                }
                handlers[event] = handler;
            },
            off: function (event, handler) {
                if (handlers[event] === handler) delete handlers[event];
            },
            setValue: function (row, cell, value, kind) {
                texts.push({ name: name, row: row, cell: cell, value: value, kind: kind });
                return Promise.resolve();
            }
        };
        components[name] = component;
    });
    const hmiText = {
        set: function (component, row, cell, text) {
            return component.setValue(row, cell, text, 'Text');
        }
    };
    const ui = uiModule.createUi({
        components: components,
        hmiText: hmiText,
        locale: opts.locale || 'en_US',
        initialConfig: opts.initialConfig || configModule.DEFAULT_CONFIG,
        saveConfig: opts.saveConfig,
        onConfigChange: opts.onConfigChange
    });
    return { components: components, texts: texts, ui: ui, onCalls: onCalls };
}

function writeFor(texts, name) {
    return texts.filter(function (item) { return item.name === name; });
}

module.exports = async function run() {
    assert.strictEqual(uiModule.resolveLocale('en'), 'en_US');
    assert.strictEqual(uiModule.resolveLocale('en_GB'), 'en_US');
    assert.strictEqual(uiModule.resolveLocale('en_AU'), 'en_US');
    assert.strictEqual(uiModule.resolveLocale('zh_CN'), 'zh_CN');

    const renderHarness = createHarness({ locale: 'en_US' });
    const rendered = await renderHarness.ui.render({
        state: 'ACTIVE',
        perspective: 3,
        config: configModule.DEFAULT_CONFIG,
        indicator: { reason: 'active', perspective: 3 }
    }, { visible: true, frame: { ok: true } });
    assert.strictEqual(rendered.statusKey, 'left');
    assert.strictEqual(writeFor(renderHarness.texts, 'MAIN_STATUS')[0].value, 'Left side view');
    assert.strictEqual(writeFor(renderHarness.texts, 'MAIN_STATUS')[0].cell, 'Text',
        'texts are written through the row Text cell');
    assert.strictEqual(writeFor(renderHarness.texts, 'BTN_MGU')[0].value, 'MGU: on');
    assert.strictEqual(writeFor(renderHarness.texts, 'BTN_CLUSTER')[0].value, 'Cluster: on');

    const baseConfig = { mgu: { enabled: true }, cluster: { enabled: true } };
    assert.strictEqual(uiModule.deriveStatus({
        error: 'turnview_conflict',
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        lastEvent: { code: 'mgu_unavailable' },
        mgu: { ready: false },
        cluster: { ready: false, error: 'too many video buffers' },
        visible: true,
        frame: { ok: false },
        awaitingFreshFrame: true
    }), 'turnview_conflict');

    assert.strictEqual(uiModule.deriveStatus({
        error: 'mgu_unavailable',
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        lastEvent: { code: 'cluster_no_slot' },
        mgu: { ready: false },
        cluster: { ready: false, error: 'too many video buffers' },
        visible: true,
        frame: { ok: false },
        awaitingFreshFrame: true
    }), 'mgu_unavailable');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        lastEvent: { code: 'cluster_no_slot' },
        cluster: { ready: false, error: 'too many video buffers' },
        visible: true,
        frame: { ok: false },
        awaitingFreshFrame: true
    }), 'cluster_no_slot');

    assert.strictEqual(uiModule.deriveStatus({
        error: 'cluster_unavailable',
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        lastEvent: { code: 'cluster_unavailable' },
        cluster: { ready: false },
        visible: true,
        frame: { ok: false },
        awaitingFreshFrame: true
    }), 'cluster_unavailable');

    assert.strictEqual(uiModule.deriveStatus({
        error: 'frame_stale',
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        visible: true,
        frame: { ok: false },
        awaitingFreshFrame: true
    }), 'frame_stale');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        visible: false,
        frame: { ok: true },
        awaitingFreshFrame: true
    }), 'hazard');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'off' }
    }, {
        visible: false,
        frame: { ok: true },
        awaitingFreshFrame: true
    }), 'warming');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'ACTIVE',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        visible: true,
        frame: { ok: true }
    }), 'hazard');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'ACTIVE',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'active' }
    }, {
        visible: true,
        frame: { ok: true }
    }), 'left');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'ACTIVE',
        perspective: 4,
        config: baseConfig,
        indicator: { reason: 'active' }
    }, {
        visible: true,
        frame: { ok: true }
    }), 'right');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'DISABLED',
        perspective: null,
        config: baseConfig,
        indicator: { reason: 'off' }
    }, {}), 'off');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'ACTIVE',
        perspective: 4,
        config: baseConfig,
        indicator: { reason: 'active' }
    }, {
        cluster: { ready: false, error: 'too many video buffers' }
    }), 'cluster_no_slot');

    const actions = createHarness({ locale: 'en_US' });
    await actions.ui.handleAction({ name: 'BTN_WIDTH_PLUS' });
    assert.strictEqual(actions.ui.snapshot().config.mgu.w, 680);
    assert.strictEqual(actions.ui.snapshot().config.mgu.h, 255);
    await actions.ui.handleAction('BTN_WIDTH_MINUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.w, 640);
    await actions.ui.handleAction('BTN_X_PLUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.x, 680);
    await actions.ui.handleAction('BTN_X_MINUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.x, 640);
    await actions.ui.handleAction('BTN_Y_PLUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.y, 472);
    await actions.ui.handleAction('BTN_Y_MINUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.y, 432);
    await actions.ui.handleAction('BTN_RADIUS_PLUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.radius, 20);
    await actions.ui.handleAction('BTN_RADIUS_MINUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.radius, 16);
    await actions.ui.handleAction('BTN_MGU');
    assert.strictEqual(actions.ui.snapshot().config.mgu.enabled, false);
    await actions.ui.handleAction('BTN_CLUSTER');
    assert.strictEqual(actions.ui.snapshot().config.cluster.enabled, false);
    await actions.ui.handleAction('BTN_RESET');
    assert.deepStrictEqual(actions.ui.snapshot().config, configModule.DEFAULT_CONFIG);

    const order = [];
    const ordered = createHarness({
        onConfigChange: function (next) {
            order.push('change:' + next.mgu.w);
        },
        saveConfig: function (next) {
            order.push('save:' + next.mgu.w);
            return Promise.resolve();
        }
    });
    await ordered.ui.handleAction('BTN_WIDTH_PLUS');
    assert.deepStrictEqual(order, ['change:680', 'save:680']);

    const failing = createHarness({
        saveConfig: function () {
            return Promise.reject(new Error('disk full'));
        }
    });
    await failing.ui.handleAction('BTN_WIDTH_PLUS');
    assert.strictEqual(failing.ui.snapshot().lastError, 'disk full');

    const bound = createHarness({ locale: 'en_US' });
    assert.strictEqual(bound.ui.bind(), bound.ui);
    assert.strictEqual(bound.ui.snapshot().bound, uiModule.BUTTON_NAMES.length);
    await bound.components.BTN_MGU.handlers.action();
    assert.strictEqual(bound.ui.snapshot().config.mgu.enabled, false);
    assert.strictEqual(bound.ui.snapshot().bound, uiModule.BUTTON_NAMES.length);
    bound.ui.unbind();
    assert.strictEqual(bound.ui.snapshot().bound, 0);
    assert.strictEqual(bound.components.BTN_MGU.handlers.action, undefined);

    const retry = createHarness({
        locale: 'en_GB',
        failBind: { BTN_SAVE: 1 }
    });
    retry.ui.bind();
    assert.strictEqual(retry.ui.snapshot().bound, uiModule.BUTTON_NAMES.length - 1);
    assert.strictEqual(retry.components.BTN_MGU.handlers.action instanceof Function, true,
        'one failed button must not prevent other buttons from binding');
    assert.strictEqual(retry.components.BTN_SAVE.handlers.action, undefined);
    retry.ui.bind();
    assert.strictEqual(retry.ui.snapshot().bound, uiModule.BUTTON_NAMES.length,
        'a later bind must retry only the previously failed button');
    assert.strictEqual(retry.components.BTN_SAVE.handlers.action instanceof Function, true);
    retry.ui.bind();
    assert.strictEqual(retry.ui.snapshot().bound, uiModule.BUTTON_NAMES.length,
        'repeated bind must not duplicate buttons');
    assert.strictEqual(retry.onCalls.BTN_MGU, 1, 'bound buttons must not be attached twice');
    assert.strictEqual(retry.onCalls.BTN_SAVE, 2, 'failed button must be retried once');
    retry.ui.unbind();
    assert.strictEqual(retry.ui.snapshot().bound, 0);
    assert.strictEqual(retry.components.BTN_SAVE.handlers.action, undefined);

    const chinese = createHarness({ locale: 'zh_CN' });
    await chinese.ui.render({
        state: 'ACTIVE',
        perspective: 3,
        config: configModule.DEFAULT_CONFIG,
        indicator: { reason: 'active' }
    }, { visible: true, frame: { ok: true } });
    assert.strictEqual(writeFor(chinese.texts, 'MAIN_STATUS')[0].value, '左转向：左侧视图');
    assert.strictEqual(writeFor(chinese.texts, 'BTN_MGU')[0].value, '车机屏：开');
};
