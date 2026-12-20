'use strict';

const configModule = require('./config');

const BUTTON_NAMES = [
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

const STATUS_TEXT = {
    zh_CN: {
        turnview_conflict: 'Turn View 冲突，请停用 Turn View',
        mgu_unavailable: '车机屏不可用',
        cluster_unavailable: '仪表屏不可用',
        cluster_no_slot: '仪表屏无可用视频槽位',
        frame_stale: '视频帧已过期',
        warming: '摄像头预热中',
        hazard: '双闪：已隐藏',
        left: '左转向：左侧视图',
        right: '右转向：右侧视图',
        off: '侧视已关闭'
    },
    en_US: {
        turnview_conflict: 'Turn View conflict: disable Turn View',
        mgu_unavailable: 'MGU display unavailable',
        cluster_unavailable: 'Cluster display unavailable',
        cluster_no_slot: 'No cluster video slot available',
        frame_stale: 'Video frame is stale',
        warming: 'Camera warming up',
        hazard: 'Hazard lights: hidden',
        left: 'Left side view',
        right: 'Right side view',
        off: 'Side View off'
    }
};

const BUTTON_TEXT = {
    zh_CN: {
        mguOn: '车机屏：开',
        mguOff: '车机屏：关',
        clusterOn: '仪表屏：开',
        clusterOff: '仪表屏：关'
    },
    en_US: {
        mguOn: 'MGU: on',
        mguOff: 'MGU: off',
        clusterOn: 'Cluster: on',
        clusterOff: 'Cluster: off'
    }
};

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function resolveComponent(components, name) {
    if (!components) return null;
    if (typeof components === 'function') return components(name) || null;
    if (typeof components.get === 'function') return components.get(name) || null;
    if (components[name]) return components[name];
    return null;
}

function endpointUnavailable(endpoint) {
    if (!endpoint || typeof endpoint !== 'object') return false;
    return endpoint.ready === false || endpoint.connected === false;
}

function hasText(value, needle) {
    return typeof value === 'string' && value.toLowerCase().indexOf(needle.toLowerCase()) >= 0;
}

function bridgeEvent(bridgeStatus) {
    if (!bridgeStatus) return null;
    return bridgeStatus.lastEvent || bridgeStatus.event || null;
}

function deriveStatus(snapshot, bridgeStatus) {
    const snap = snapshot || {};
    const bridge = bridgeStatus || {};
    const config = snap.config || {};
    const mgu = config.mgu || {};
    const cluster = config.cluster || {};
    const indicator = snap.indicator || {};
    const event = bridgeEvent(bridge);
    const eventCode = event && event.code ? event.code : null;
    const clusterError = bridge.cluster && bridge.cluster.error ? String(bridge.cluster.error) : '';

    if (snap.error === 'turnview_conflict' ||
        snap.reason === 'turnview_conflict' ||
        (snap.priority && snap.priority.reason === 'turnview_conflict') ||
        eventCode === 'turnview_conflict') {
        return 'turnview_conflict';
    }
    if (snap.error === 'mgu_unavailable' ||
        eventCode === 'mgu_unavailable' ||
        (mgu.enabled && endpointUnavailable(bridge.mgu))) {
        return 'mgu_unavailable';
    }
    if (eventCode === 'cluster_no_slot' ||
        hasText(clusterError, 'cluster_no_slot') ||
        hasText(clusterError, 'too many video buffers')) {
        return 'cluster_no_slot';
    }
    if (snap.error === 'cluster_unavailable' ||
        eventCode === 'cluster_unavailable' ||
        (cluster.enabled && endpointUnavailable(bridge.cluster))) {
        return 'cluster_unavailable';
    }
    if (snap.error === 'frame_stale' ||
        eventCode === 'frame_stale' ||
        (bridge.visible === true && bridge.frame && bridge.frame.ok === false)) {
        return 'frame_stale';
    }
    if (indicator.reason === 'hazard') return 'hazard';
    if (snap.state === 'PREWARM' ||
        snap.reason === 'warming' ||
        bridge.awaitingFreshFrame === true) {
        return 'warming';
    }

    const perspective = snap.perspective || bridge.perspective || indicator.perspective;
    if (snap.state === 'ACTIVE' || bridge.visible === true) {
        if (perspective === 3) return 'left';
        if (perspective === 4) return 'right';
    }
    return 'off';
}

function resolveLocale(value) {
    const locale = typeof value === 'string' ? value : '';
    if (locale === 'en' || locale.indexOf('en_') === 0) return 'en_US';
    return 'zh_CN';
}

function createUi(options) {
    const opts = options || {};
    const components = opts.components || null;
    const hmiText = opts.hmiText || null;
    const locale = resolveLocale(opts.locale);
    const saveConfig = typeof opts.saveConfig === 'function' ? opts.saveConfig : null;
    const onConfigChange = typeof opts.onConfigChange === 'function' ? opts.onConfigChange : null;
    let config = configModule.validateConfig(opts.initialConfig || configModule.DEFAULT_CONFIG);
    let lastSnapshot = null;
    let lastBridgeStatus = null;
    let statusKey = 'off';
    let lastError = null;
    let bindings = [];
    let boundNames = {};
    const componentCache = {};

    /* The SDK's getByName scans every component; look each name up once. */
    function getComponent(name) {
        if (Object.prototype.hasOwnProperty.call(componentCache, name)) {
            return componentCache[name];
        }
        const component = resolveComponent(components, name);
        if (component) componentCache[name] = component;
        return component;
    }

    function rememberError(err) {
        lastError = err && err.message ? err.message : String(err);
    }

    function statusText(key) {
        const table = STATUS_TEXT[locale] || STATUS_TEXT.zh_CN;
        return table[key] || table.off;
    }

    function writeText(name, text) {
        const component = getComponent(name);
        if (!component || !hmiText || typeof hmiText.set !== 'function') return Promise.resolve();
        try {
            return Promise.resolve(hmiText.set(component, 0, 'Text', text)).catch(function (err) {
                rememberError(err);
            });
        } catch (err) {
            rememberError(err);
            return Promise.resolve();
        }
    }

    function notifyConfigChange(next) {
        if (!onConfigChange) return;
        try {
            const result = onConfigChange(clone(next));
            if (result && typeof result.then === 'function') {
                Promise.resolve(result).catch(rememberError);
            }
        } catch (err) {
            rememberError(err);
        }
    }

    function saveCurrent() {
        if (!saveConfig) return Promise.resolve();
        return Promise.resolve().then(function () {
            return saveConfig(clone(config));
        }).catch(function (err) {
            rememberError(err);
        });
    }

    function render(snapshot, bridgeStatus) {
        lastSnapshot = snapshot || null;
        lastBridgeStatus = bridgeStatus || null;
        statusKey = deriveStatus(lastSnapshot, lastBridgeStatus);
        const labels = BUTTON_TEXT[locale] || BUTTON_TEXT.zh_CN;
        const mguEnabled = !!(config.mgu && config.mgu.enabled);
        const clusterEnabled = !!(config.cluster && config.cluster.enabled);
        const writes = [
            writeText('MAIN_STATUS', statusText(statusKey)),
            writeText('BTN_MGU', mguEnabled ? labels.mguOn : labels.mguOff),
            writeText('BTN_CLUSTER', clusterEnabled ? labels.clusterOn : labels.clusterOff)
        ];
        return Promise.all(writes).then(function () {
            return api.snapshot();
        });
    }

    function applyConfig(next) {
        config = configModule.validateConfig(next);
        notifyConfigChange(config);
        return saveCurrent().then(function () {
            return render(lastSnapshot, lastBridgeStatus);
        });
    }

    function handleAction(action) {
        const name = action && typeof action === 'object' && action.name ? action.name : String(action || '');
        let next = null;
        if (name === 'BTN_MGU') {
            next = configModule.updateConfig(config, { mgu: { enabled: !config.mgu.enabled } });
        } else if (name === 'BTN_CLUSTER') {
            next = configModule.updateConfig(config, { cluster: { enabled: !config.cluster.enabled } });
        } else if (name === 'BTN_WIDTH_MINUS') {
            next = configModule.updateConfig(config, { mgu: { w: config.mgu.w - 40 } });
        } else if (name === 'BTN_WIDTH_PLUS') {
            next = configModule.updateConfig(config, { mgu: { w: config.mgu.w + 40 } });
        } else if (name === 'BTN_X_MINUS') {
            next = configModule.updateConfig(config, { mgu: { x: config.mgu.x - 40 } });
        } else if (name === 'BTN_X_PLUS') {
            next = configModule.updateConfig(config, { mgu: { x: config.mgu.x + 40 } });
        } else if (name === 'BTN_Y_MINUS') {
            next = configModule.updateConfig(config, { mgu: { y: config.mgu.y - 40 } });
        } else if (name === 'BTN_Y_PLUS') {
            next = configModule.updateConfig(config, { mgu: { y: config.mgu.y + 40 } });
        } else if (name === 'BTN_RADIUS_MINUS') {
            next = configModule.updateConfig(config, { mgu: { radius: config.mgu.radius - 4 } });
        } else if (name === 'BTN_RADIUS_PLUS') {
            next = configModule.updateConfig(config, { mgu: { radius: config.mgu.radius + 4 } });
        } else if (name === 'BTN_RESET') {
            next = configModule.validateConfig(configModule.DEFAULT_CONFIG);
        } else if (name === 'BTN_SAVE') {
            return saveCurrent().then(function () {
                return render(lastSnapshot, lastBridgeStatus);
            });
        } else {
            return Promise.resolve(api.snapshot());
        }
        return applyConfig(next);
    }

    function unbind() {
        bindings.forEach(function (entry) {
            try {
                if (entry.component && typeof entry.component.off === 'function') {
                    entry.component.off('action', entry.handler);
                }
            } catch (err) {
                /* ignore HMI unsubscribe errors */
            }
        });
        bindings = [];
        boundNames = {};
    }

    function bind() {
        BUTTON_NAMES.forEach(function (name) {
            if (boundNames[name]) return;
            const component = getComponent(name);
            if (!component || typeof component.on !== 'function') return;
            const handler = function () {
                const result = handleAction(name);
                if (result && typeof result.catch === 'function') {
                    result.catch(rememberError);
                }
                return result;
            };
            try {
                component.on('action', handler);
            } catch (err) {
                rememberError(err);
                return;
            }
            bindings.push({ name: name, component: component, handler: handler });
            boundNames[name] = true;
        });
        return api;
    }

    const api = {
        render: render,
        bind: bind,
        unbind: unbind,
        handleAction: handleAction,
        snapshot: function () {
            return {
                config: clone(config),
                statusKey: statusKey,
                statusText: statusText(statusKey),
                lastError: lastError,
                bound: bindings.length
            };
        }
    };

    return api;
}

module.exports = {
    BUTTON_NAMES: BUTTON_NAMES,
    STATUS_TEXT: STATUS_TEXT,
    BUTTON_TEXT: BUTTON_TEXT,
    resolveLocale: resolveLocale,
    deriveStatus: deriveStatus,
    createUi: createUi
};
