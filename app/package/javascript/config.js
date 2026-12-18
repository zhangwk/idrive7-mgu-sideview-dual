'use strict';

const SCREEN = { width: 1920, height: 720 };
const ASPECT_W = 1088;
const ASPECT_H = 408;
const MIN_W = 320;
const MAX_W = 1920;
const MIN_RADIUS = 0;
const MAX_RADIUS = 32;

const DEFAULT_CONFIG = {
    mgu: { enabled: true, x: 640, y: 432, w: 640, h: 240, radius: 16 },
    cluster: { enabled: true, x: 544, y: 36, w: 544, h: 204 },
    prewarmAttach: true
};

function ConfigError(message) {
    Error.call(this, message);
    this.name = 'ConfigError';
    this.code = 'invalid_config';
    this.message = message;
}
ConfigError.prototype = Object.create(Error.prototype);
ConfigError.prototype.constructor = ConfigError;

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertKeys(value, allowed, name) {
    if (!isObject(value)) throw new ConfigError(name + ' must be an object');
    Object.keys(value).forEach(function (key) {
        if (allowed.indexOf(key) < 0) throw new ConfigError('unknown key ' + name + '.' + key);
    });
}

function asInteger(value, name) {
    const n = typeof value === 'number' ? value : Number(value);
    if (typeof value === 'boolean' || value === '' || !isFinite(n)) {
        throw new ConfigError(name + ' must be a finite integer');
    }
    if (Math.floor(n) !== n) throw new ConfigError(name + ' must be an integer');
    return n;
}

function asBoolean(value, name) {
    if (typeof value !== 'boolean') throw new ConfigError(name + ' must be boolean');
    return value;
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function clampGeometry(geometry, screen) {
    const bounds = screen || SCREEN;
    const width = clamp(asInteger(geometry.w, 'geometry.w'), MIN_W, MAX_W);
    const height = Math.round(width * ASPECT_H / ASPECT_W);
    const x = clamp(asInteger(geometry.x, 'geometry.x'), 0, bounds.width - width);
    const y = clamp(asInteger(geometry.y, 'geometry.y'), 0, bounds.height - height);
    const radius = clamp(asInteger(geometry.radius, 'geometry.radius'), MIN_RADIUS, MAX_RADIUS);
    return { x: x, y: y, w: width, h: height, radius: radius };
}

function normalizeMgu(input, base) {
    assertKeys(input, ['enabled', 'x', 'y', 'w', 'h', 'radius'], 'mgu');
    const merged = Object.assign({}, base, input);
    const geometry = clampGeometry(merged, SCREEN);
    return {
        enabled: asBoolean(merged.enabled, 'mgu.enabled'),
        x: geometry.x,
        y: geometry.y,
        w: geometry.w,
        h: geometry.h,
        radius: geometry.radius
    };
}

function normalizeCluster(input, base) {
    assertKeys(input, ['enabled', 'x', 'y', 'w', 'h'], 'cluster');
    const merged = Object.assign({}, base, input);
    return {
        enabled: asBoolean(merged.enabled, 'cluster.enabled'),
        x: asInteger(merged.x, 'cluster.x'),
        y: asInteger(merged.y, 'cluster.y'),
        w: asInteger(merged.w, 'cluster.w'),
        h: asInteger(merged.h, 'cluster.h')
    };
}

function normalizeConfig(input, base) {
    const source = input === undefined ? {} : input;
    assertKeys(source, ['mgu', 'cluster', 'prewarmAttach'], 'config');
    const fallback = base || DEFAULT_CONFIG;
    return {
        mgu: normalizeMgu(source.mgu || {}, fallback.mgu),
        cluster: normalizeCluster(source.cluster || {}, fallback.cluster),
        prewarmAttach: asBoolean(
            source.prewarmAttach === undefined ? fallback.prewarmAttach : source.prewarmAttach,
            'prewarmAttach'
        )
    };
}

function validateConfig(input) {
    return normalizeConfig(input, DEFAULT_CONFIG);
}

function updateConfig(current, patch) {
    return normalizeConfig(patch || {}, current || DEFAULT_CONFIG);
}

module.exports = {
    DEFAULT_CONFIG: clone(DEFAULT_CONFIG),
    ConfigError: ConfigError,
    validateConfig: validateConfig,
    updateConfig: updateConfig,
    clampGeometry: clampGeometry
};
