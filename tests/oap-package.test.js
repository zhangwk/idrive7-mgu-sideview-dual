'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const PACKAGE = path.join(ROOT, 'app', 'package');

function readJson(relative) {
    return JSON.parse(fs.readFileSync(path.join(PACKAGE, relative), 'utf8'));
}

function readText(relative) {
    return fs.readFileSync(path.join(PACKAGE, relative), 'utf8');
}

function staticSids() {
    return [
        'SID_SIDEDUAL_TITLE',
        'SID_SIDEDUAL_MAIN_TITLE',
        'SID_SIDEDUAL_STATUS',
        'SID_SIDEDUAL_BTN_MGU',
        'SID_SIDEDUAL_BTN_CLUSTER',
        'SID_SIDEDUAL_BTN_WIDTH_MINUS',
        'SID_SIDEDUAL_BTN_WIDTH_PLUS',
        'SID_SIDEDUAL_BTN_X_MINUS',
        'SID_SIDEDUAL_BTN_X_PLUS',
        'SID_SIDEDUAL_BTN_Y_MINUS',
        'SID_SIDEDUAL_BTN_Y_PLUS',
        'SID_SIDEDUAL_BTN_RADIUS_MINUS',
        'SID_SIDEDUAL_BTN_RADIUS_PLUS',
        'SID_SIDEDUAL_BTN_SAVE',
        'SID_SIDEDUAL_BTN_RESET'
    ];
}

function stateSids() {
    return [
        'SID_SIDEDUAL_STATE_TURNVIEW_CONFLICT',
        'SID_SIDEDUAL_STATE_MGU_UNAVAILABLE',
        'SID_SIDEDUAL_STATE_CLUSTER_UNAVAILABLE',
        'SID_SIDEDUAL_STATE_CLUSTER_NO_SLOT',
        'SID_SIDEDUAL_STATE_FRAME_STALE',
        'SID_SIDEDUAL_STATE_WARMING',
        'SID_SIDEDUAL_STATE_HAZARD',
        'SID_SIDEDUAL_STATE_LEFT',
        'SID_SIDEDUAL_STATE_RIGHT',
        'SID_SIDEDUAL_STATE_OFF'
    ];
}

function paethPredictor(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
}

/* Every row filter PNG allows: None, Sub, Up, Average and Paeth. */
function unfilterRgba(raw, width, height) {
    const pixels = Buffer.alloc(width * height * 4);
    const stride = 1 + width * 4;
    for (let y = 0; y < height; y += 1) {
        const row = y * stride;
        const filter = raw[row];
        assert.ok(filter >= 0 && filter <= 4, 'unsupported PNG filter ' + filter);
        const out = y * width * 4;
        for (let x = 0; x < width * 4; x += 1) {
            const byte = raw[row + 1 + x];
            const a = x >= 4 ? pixels[out + x - 4] : 0;
            const b = y > 0 ? pixels[out - width * 4 + x] : 0;
            const c = (x >= 4 && y > 0) ? pixels[out - width * 4 + x - 4] : 0;
            let value = byte;
            if (filter === 1) value = byte + a;
            else if (filter === 2) value = byte + b;
            else if (filter === 3) value = byte + ((a + b) >> 1);
            else if (filter === 4) value = byte + paethPredictor(a, b, c);
            pixels[out + x] = value & 0xff;
        }
    }
    return pixels;
}

function decodeRgbaPng(buffer) {
    assert.strictEqual(buffer.slice(0, 8).toString('hex'), '89504e470d0a1a0a');
    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    const idat = [];
    while (offset < buffer.length) {
        const length = buffer.readUInt32BE(offset);
        const type = buffer.toString('ascii', offset + 4, offset + 8);
        const data = buffer.slice(offset + 8, offset + 8 + length);
        if (type === 'IHDR') {
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            bitDepth = data[8];
            colorType = data[9];
        } else if (type === 'IDAT') {
            idat.push(data);
        }
        offset += 12 + length;
    }
    assert.strictEqual(bitDepth, 8);
    assert.strictEqual(colorType, 6);
    const raw = zlib.inflateSync(Buffer.concat(idat));
    return { width: width, height: height, pixels: unfilterRgba(raw, width, height) };
}

module.exports = async function run() {
    const required = [
        'package.json',
        'npm-shrinkwrap.json',
        'manifest.json',
        'permissions.json',
        'rhmiData/application.json',
        'rhmiData/uiDescriptions/ID7/application.xml',
        'rhmiData/uiDescriptions/ID7/uiDescription.json',
        'rhmiData/variantGroups/Common/texts/en_US.json',
        'rhmiData/variantGroups/Common/texts/en_GB.json',
        'rhmiData/variantGroups/Common/texts/zh_CN.json',
        'rhmiData/variantGroups/Common/images/sideview_dual_icon.png',
        'javascript/app.js'
    ];
    required.forEach(function (file) {
        assert.strictEqual(fs.existsSync(path.join(PACKAGE, file)), true, 'missing ' + file);
    });

    const pkg = readJson('package.json');
    assert.strictEqual(pkg.name, 'sideview_dual');
    assert.strictEqual(pkg.main, 'javascript/app.js');
    assert.strictEqual(pkg.license, 'MIT');
    assert.strictEqual(pkg.engines.node, '>=8.7.0');
    assert.deepStrictEqual(pkg.mguHmi, ['ID7']);
    assert.strictEqual(pkg.dependencies['oap-sdk'], '24.10.2');
    assert.strictEqual(pkg.oapAppSettings.loggingId, 'SDVL');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(pkg, 'mguAppStartType'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(pkg, 'mguLocalOnly'), false);
    const shrinkwrap = readJson('npm-shrinkwrap.json');
    assert.strictEqual(shrinkwrap.name, 'sideview_dual');
    assert.strictEqual(shrinkwrap.version, pkg.version);
    assert.strictEqual(shrinkwrap.lockfileVersion, 1);
    assert.deepStrictEqual(shrinkwrap.dependencies, {});

    const manifest = readJson('manifest.json');
    const manifestText = JSON.stringify(manifest);
    assert.strictEqual(manifestText.indexOf('Vehicle2'), -1);
    assert.strictEqual(manifest.proxies['de.bmw.infotainment.certification.Certification'], '*');
    const icam = manifest.proxies['de.bmw.infotainment.video.cameraproxy.ICAM2Proxy'];
    assert.ok(icam);
    assert.strictEqual(icam.instances, '1');
    assert.strictEqual(icam.attributes.currentState, 'rs');
    assert.strictEqual(icam.attributes.cameraProxyState, 'rs');
    assert.strictEqual(icam.attributes.streamInfo, 'rs');
    assert.strictEqual(icam.methods.indexOf('clientAttach') >= 0, true);
    assert.strictEqual(icam.methods.indexOf('changeState') >= 0, true);
    assert.strictEqual(icam.methods.indexOf('clientDetach') >= 0, true);
    const light = manifest.proxies['de.bmw.body.Light'];
    assert.ok(light);
    assert.strictEqual(light.instances, '1');
    assert.strictEqual(light.attributes.StatusFunctionsIndicators, 's');
    assert.strictEqual(light.attributes.StatusFunctionsIndicators2, 's');

    const application = readJson('rhmiData/application.json');
    assert.strictEqual(application.application.uuid, '79443fa3-f8e5-4715-b0ab-ff33e72f8ca3');
    assert.strictEqual(application.application.name, 'sideview_dual');
    assert.strictEqual(application.application.defaultLanguage, 'en_GB');
    assert.strictEqual(application.application.stringBundleUuid, 'c97c5baa-ecae-4863-957e-4727a0d09f31');
    assert.strictEqual(application.application.resourceBundleUuid, '4d8912af-65d8-43d9-a9e4-4d00d09ba751');
    assert.strictEqual(application.application.entryPoints.length, 1);
    const entry = application.application.entryPoints[0];
    assert.strictEqual(entry.name, 'SIDEDUAL_ENTRY');
    assert.strictEqual(entry.uuid, 'da939832-d6f2-42d4-82b2-1330f9dce687');
    assert.strictEqual(entry.textId, 'SID_SIDEDUAL_TITLE');
    assert.strictEqual(entry.icon, 'sideview_dual_icon.png');
    assert.strictEqual(entry.availability, undefined,
        'the app reports availability at runtime, as working OAP apps do');
    assert.strictEqual(application.application.variantGroups[0].resourcesPath,
        './variantGroups/Common/images');
    const icon = fs.readFileSync(path.join(PACKAGE,
        'rhmiData/variantGroups/Common/images/sideview_dual_icon.png'));
    assert.strictEqual(icon.slice(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.strictEqual(icon.readUInt32BE(16), 140);
    assert.strictEqual(icon.readUInt32BE(20), 140);
    assert.strictEqual(icon[25], 6);
    const decoded = decodeRgbaPng(icon);
    assert.strictEqual(decoded.width, 140);
    assert.strictEqual(decoded.height, 140);
    assert.strictEqual(decoded.pixels[3], 0, 'icon corner must be transparent');
    const center = (70 * 140 + 70) * 4;
    assert.deepStrictEqual(Array.prototype.slice.call(decoded.pixels, center, center + 4),
        [44, 103, 153, 255], 'the car roof at the centre of the tile');
    const roofTop = (30 * 140 + 70) * 4;
    assert.deepStrictEqual(Array.prototype.slice.call(decoded.pixels, roofTop, roofTop + 4),
        [212, 227, 244, 255], 'the white car roof near the top');
    assert.ok(icon.length < 128 * 1024, 'icon must stay under the 128 KiB limit');

    const permissions = readJson('permissions.json');
    assert.strictEqual(permissions.masterAccessTable.length, 15);
    assert.strictEqual(permissions.masterRegistrationTable.length, 1);
    ['mediatorAccessTable', 'ownerAccessTable', 'mediatorRegistrationTable',
        'ownerRegistrationTable', 'domainRoleTable'].forEach(function (key) {
        assert.deepStrictEqual(permissions[key], []);
    });

    const xml = readText('rhmiData/uiDescriptions/ID7/application.xml');
    assert.ok(xml.indexOf('id="1"') >= 0);
    assert.ok(xml.indexOf('widget="LT_State_Wide"') >= 0);
    assert.ok(xml.indexOf('widget="LT_Button_1Row"') >= 0);
    assert.strictEqual(xml.indexOf('LT_State_Laptimer'), -1);
    assert.strictEqual(xml.indexOf('LT_Button_1Row_Laptimer'), -1);
    const containerTag = xml.slice(xml.indexOf('<container'), xml.indexOf('>', xml.indexOf('<container')) + 1);
    assert.strictEqual(containerTag.indexOf('name="MAIN"'), -1,
        'XML container must not declare a name; uiDescription.json owns MAIN');
    const titlebar = xml.indexOf('name="Titlebar"');
    const list = xml.indexOf('name="List"');
    assert.ok(titlebar >= 0);
    assert.ok(list > titlebar, 'Titlebar must precede List');
    [2, 5, 6, 7, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22].forEach(function (id) {
        assert.ok(xml.indexOf('id="' + id + '"') >= 0, 'missing xml component ' + id);
    });

    const ui = readJson('rhmiData/uiDescriptions/ID7/uiDescription.json');
    const main = ui.containers['1'];
    assert.strictEqual(main.name, 'MAIN');
    const components = main.components;
    const expectedNames = {
        '2': 'MAIN_STATUS',
        '7': 'MAIN_TITLE',
        '5': 'BTN_MGU',
        '6': 'BTN_CLUSTER',
        '13': 'BTN_WIDTH_MINUS',
        '14': 'BTN_WIDTH_PLUS',
        '15': 'BTN_X_MINUS',
        '16': 'BTN_X_PLUS',
        '17': 'BTN_Y_MINUS',
        '18': 'BTN_Y_PLUS',
        '19': 'BTN_RADIUS_MINUS',
        '20': 'BTN_RADIUS_PLUS',
        '21': 'BTN_SAVE',
        '22': 'BTN_RESET'
    };
    Object.keys(expectedNames).forEach(function (id) {
        assert.ok(components[id], 'missing component ' + id);
        assert.strictEqual(components[id].name, expectedNames[id]);
    });

    const staticIds = staticSids();
    const stateIds = stateSids();
    const enUs = readJson('rhmiData/variantGroups/Common/texts/en_US.json');
    const enGb = readJson('rhmiData/variantGroups/Common/texts/en_GB.json');
    assert.deepStrictEqual(enGb, enUs, 'en_GB must match en_US');
    ['en_US.json', 'en_GB.json', 'zh_CN.json'].forEach(function (name) {
        const strings = readJson('rhmiData/variantGroups/Common/texts/' + name);
        staticIds.concat(stateIds).forEach(function (sid) {
            assert.strictEqual(typeof strings[sid], 'string', name + ' missing ' + sid);
            assert.ok(strings[sid].length > 0, name + ' empty ' + sid);
        });
        const dynamic = Object.keys(strings).filter(function (key) {
            return /^SID_CN_DYNAMIC_\d{4}$/.test(key);
        });
        assert.strictEqual(dynamic.length, 256, name + ' must have 256 dynamic slots');
        assert.strictEqual(strings.SID_CN_DYNAMIC_0000, '');
        assert.strictEqual(strings.SID_CN_DYNAMIC_0255, '');
        assert.strictEqual(Object.prototype.hasOwnProperty.call(strings, 'SID_CN_DYNAMIC_0256'), false);
    });
};
