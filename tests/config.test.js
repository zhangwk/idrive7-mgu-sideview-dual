'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    DEFAULT_CONFIG,
    ConfigError,
    validateConfig,
    updateConfig,
    clampGeometry
} = require('../app/package/javascript/config');
const { createConfigStore } = require('../app/package/javascript/config-store');
const bridgeConfigModule = require('../bridge/config');

module.exports = async function run() {
    assert.deepStrictEqual(DEFAULT_CONFIG.mgu, { enabled: true, x: 640, y: 432, w: 640, h: 240, radius: 16 });
    assert.deepStrictEqual(DEFAULT_CONFIG.cluster, { enabled: true, x: 544, y: 36, w: 544, h: 204 });
    assert.strictEqual(DEFAULT_CONFIG.prewarmAttach, true);

    const clamped = updateConfig(DEFAULT_CONFIG, {
        mgu: { w: 100, x: -100, y: 9999, radius: 99 }
    });
    assert.deepStrictEqual(clamped.mgu, { enabled: true, x: 0, y: 600, w: 320, h: 120, radius: 32 });

    const partial = updateConfig(clamped, {
        mgu: { w: 800, y: 9999 },
        cluster: { enabled: false }
    });
    assert.strictEqual(partial.mgu.w, 800);
    assert.strictEqual(partial.mgu.h, 300);
    assert.strictEqual(partial.mgu.y, 420);
    assert.strictEqual(partial.mgu.radius, 32);
    assert.strictEqual(partial.cluster.enabled, false);

    const customCluster = { enabled: false, x: 100, y: 200, w: 300, h: 150 };
    assert.deepStrictEqual(validateConfig({ cluster: customCluster }).cluster, customCluster);
    assert.deepStrictEqual(bridgeConfigModule.validateConfig({ cluster: customCluster }).cluster, customCluster);
    assert.deepStrictEqual(
        updateConfig(validateConfig({ cluster: customCluster }), { cluster: { enabled: true } }).cluster,
        { enabled: true, x: 100, y: 200, w: 300, h: 150 }
    );

    const wide = validateConfig({ mgu: { w: 4000, radius: -5 } });
    assert.strictEqual(wide.mgu.w, 1920);
    assert.strictEqual(wide.mgu.h, 720);
    assert.strictEqual(wide.mgu.y, 0);
    assert.strictEqual(wide.mgu.radius, 0);
    assert.deepStrictEqual(
        clampGeometry({ x: 1900, y: -20, w: 544, h: 204, radius: 12 }),
        { x: 1376, y: 0, w: 544, h: 204, radius: 12 }
    );

    assert.throws(function () {
        validateConfig({ mgu: { enabled: 'yes' } });
    }, function (err) {
        return err instanceof ConfigError && err.code === 'invalid_config';
    });
    assert.throws(function () {
        validateConfig({ mgu: { w: 'wide' } });
    }, function (err) {
        return err.code === 'invalid_config';
    });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-config-'));
    const store = createConfigStore({ dataDir: dir });
    store.save(partial);
    assert.deepStrictEqual(store.load(), partial);
    assert.deepStrictEqual(fs.readdirSync(dir), ['settings.json']);
    fs.writeFileSync(store.file, '{broken', 'utf8');
    assert.deepStrictEqual(store.load(), DEFAULT_CONFIG);
};
