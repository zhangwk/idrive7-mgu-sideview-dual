'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const releaseModule = require('../tools/package-release');

const ROOT = path.join(__dirname, '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const ICON_SOURCE = path.join(
    ROOT, 'app', 'package', 'rhmiData', 'variantGroups', 'Common', 'images', 'sideview_dual_icon.png'
);
const ICON_NAME = 'sideview-dual-tool.png';
const PNG_MAGIC = Buffer.from('89504e470d0a1a0a', 'hex');

function mkdirp(dir) {
    if (fs.existsSync(dir)) return;
    const parent = path.dirname(dir);
    if (parent && parent !== dir) mkdirp(parent);
    try {
        fs.mkdirSync(dir, 0o755);
    } catch (err) {
        if (err.code !== 'EEXIST') throw err;
    }
}

function removeTree(dir) {
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir).forEach(function (name) {
        const full = path.join(dir, name);
        const stat = fs.lstatSync(full);
        if (stat.isDirectory()) removeTree(full);
        else fs.unlinkSync(full);
    });
    fs.rmdirSync(dir);
}

function fakeElf() {
    const buf = Buffer.alloc(64);
    buf[0] = 0x7f;
    buf[1] = 0x45;
    buf[2] = 0x4c;
    buf[3] = 0x46;
    buf[4] = 2;
    buf[5] = 1;
    buf[6] = 1;
    buf.writeUInt16LE(62, 18);
    return buf;
}

function writeReceiver(file, data, mode) {
    mkdirp(path.dirname(file));
    fs.writeFileSync(file, data);
    fs.chmodSync(file, mode || 0o755);
    return file;
}

function readJsonFile(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sha256(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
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
    let offset = 8;
    let width = 0;
    let height = 0;
    const idat = [];
    while (offset < buffer.length) {
        const length = buffer.readUInt32BE(offset);
        const type = buffer.toString('ascii', offset + 4, offset + 8);
        const data = buffer.slice(offset + 8, offset + 8 + length);
        if (type === 'IHDR') {
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            assert.strictEqual(data[8], 8);
            assert.strictEqual(data[9], 6);
        } else if (type === 'IDAT') {
            idat.push(data);
        }
        offset += 12 + length;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat));
    return { width: width, height: height, pixels: unfilterRgba(raw, width, height) };
}

function expectReleaseFailure(tmp, name, receiverPath, matcher) {
    let error = null;
    try {
        releaseModule.packageRelease({
            root: ROOT,
            distDir: path.join(tmp, 'dist-' + name),
            receiverPath: receiverPath
        });
    } catch (err) {
        error = err;
    }
    assert.ok(error, name + ' must fail');
    assert.ok(matcher.test(error.message), name + ' failure is wrong: ' + error.message);
    assert.ok(error.message.indexOf('make -C native/receiver receiver') >= 0,
        name + ' must show the receiver build command');
}

function expectIconFailure(tmp, name, iconPath, matcher) {
    let error = null;
    try {
        releaseModule.packageRelease({
            root: ROOT,
            distDir: path.join(tmp, 'dist-' + name),
            receiverPath: writeReceiverAlias(path.join(tmp, 'receiver', 'sideview-dual-receiver')),
            iconPath: iconPath
        });
    } catch (err) {
        error = err;
    }
    assert.ok(error, name + ' must fail');
    assert.ok(matcher.test(error.message), name + ' failure is wrong: ' + error.message);
}

function walkJs(dir, out) {
    fs.readdirSync(dir).sort().forEach(function (name) {
        const full = path.join(dir, name);
        const stat = fs.statSync(full);
        if (stat.isDirectory()) walkJs(full, out);
        else if (/\.js$/.test(name)) out.push(full);
    });
    return out;
}

module.exports = async function run() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-release-'));
    try {
        const fake = writeReceiverAlias(path.join(tmp, 'receiver', 'sideview-dual-receiver'));
        expectReleaseFailure(tmp, 'missing', path.join(tmp, 'no-receiver'), /receiver is missing/);
        expectReleaseFailure(tmp, 'not-elf',
            writeReceiver(path.join(tmp, 'invalid', 'plain'), Buffer.from('not an elf')),
            /not an ELF binary/);
        const wrongClass = fakeElf();
        wrongClass[4] = 1;
        expectReleaseFailure(tmp, 'wrong-class',
            writeReceiver(path.join(tmp, 'invalid', 'class'), wrongClass),
            /not an x86-64/);
        const wrongData = fakeElf();
        wrongData[5] = 2;
        expectReleaseFailure(tmp, 'wrong-data',
            writeReceiver(path.join(tmp, 'invalid', 'data'), wrongData),
            /not an x86-64/);
        const wrongMachine = fakeElf();
        wrongMachine.writeUInt16LE(40, 18);
        expectReleaseFailure(tmp, 'wrong-machine',
            writeReceiver(path.join(tmp, 'invalid', 'machine'), wrongMachine),
            /not an x86-64/);
        expectReleaseFailure(tmp, 'not-executable',
            writeReceiver(path.join(tmp, 'invalid', 'mode'), fakeElf(), 0o644),
            /not executable/);

        const notPng = path.join(tmp, 'invalid', 'not-png.png');
        fs.writeFileSync(notPng, Buffer.from('not a png'));
        expectIconFailure(tmp, 'not-png', notPng, /not a PNG/);
        const oversizedPng = path.join(tmp, 'invalid', 'oversized.png');
        fs.writeFileSync(oversizedPng, Buffer.concat([PNG_MAGIC, Buffer.alloc(128 * 1024)]));
        expectIconFailure(tmp, 'oversized-icon', oversizedPng, /larger than 128 KiB/);

        const firstDir = path.join(tmp, 'dist-first');
        const secondDir = path.join(tmp, 'dist-second');
        const result = releaseModule.packageRelease({
            root: ROOT,
            distDir: firstDir,
            receiverPath: fake
        });
        releaseModule.packageRelease({
            root: ROOT,
            distDir: secondDir,
            receiverPath: fake
        });

        const toolName = 'sideview-dual-tool@' + VERSION + '.tgz';
        const appName = 'sideview_dual@' + VERSION + '.tgz';
        assert.strictEqual(path.basename(result.toolArtifact), toolName);
        assert.strictEqual(path.basename(result.appArtifact), appName);
        assert.strictEqual(path.basename(result.toolIcon), ICON_NAME);
        assert.strictEqual(path.basename(result.catalog), 'catalog.json');
        assert.strictEqual(result.releaseTag, 'v' + VERSION);
        assert.strictEqual(releaseModule.releaseTag(VERSION), 'v' + VERSION);
        assert.strictEqual(releaseModule.releaseBase(VERSION),
            'https://github.com/zhangwk/idrive7-mgu-sideview-dual/releases/download/v' +
            VERSION + '/');

        const toolData = fs.readFileSync(result.toolArtifact);
        const appData = fs.readFileSync(result.appArtifact);
        const toolIconData = fs.readFileSync(result.toolIcon);
        const catalogData = fs.readFileSync(result.catalog);
        assert.ok(toolIconData.length > PNG_MAGIC.length);
        assert.ok(toolIconData.length <= 128 * 1024);
        assert.ok(toolIconData.slice(0, PNG_MAGIC.length).equals(PNG_MAGIC),
            'tool icon must have a PNG signature');
        assert.ok(toolIconData.equals(fs.readFileSync(ICON_SOURCE)),
            'tool icon must match the application icon source');
        const decodedIcon = decodeRgbaPng(toolIconData);
        assert.strictEqual(decodedIcon.width, 140);
        assert.strictEqual(decodedIcon.height, 140);
        assert.strictEqual(decodedIcon.pixels[3], 0, 'tool icon corner must be transparent');
        assert.strictEqual(toolData[9], 3, 'gzip header OS byte must be Unix');
        assert.strictEqual(appData[9], 3, 'gzip header OS byte must be Unix');
        assert.ok(toolData.equals(fs.readFileSync(path.join(secondDir, toolName))),
            'tool artifact must be deterministic');
        assert.ok(appData.equals(fs.readFileSync(path.join(secondDir, appName))),
            'app artifact must be deterministic');
        assert.ok(toolIconData.equals(fs.readFileSync(path.join(secondDir, ICON_NAME))),
            'tool icon must be deterministic');
        assert.ok(catalogData.equals(fs.readFileSync(path.join(secondDir, 'catalog.json'))),
            'catalog must be deterministic');

        const catalog = readJsonFile(result.catalog);
        assert.strictEqual(catalog.schema, 2);
        assert.strictEqual(catalogData.toString('utf8').endsWith('\n'), true);
        assert.strictEqual(catalog.components.length, 2);
        assert.strictEqual(catalog.components[0].id, 'sideview-dual-tool');
        assert.strictEqual(catalog.components[1].id, 'sideview_dual');
        assert.strictEqual(catalog.components[0].kind, 'tool');
        assert.strictEqual(catalog.components[1].kind, 'app');
        assert.deepStrictEqual(catalog.components[0].mguHmi, ['ID7']);
        assert.deepStrictEqual(catalog.components[1].mguHmi, ['ID7']);
        assert.strictEqual(catalog.components[0].uninstallable, true);
        assert.strictEqual(catalog.components[1].uninstallable, true);
        assert.deepStrictEqual(catalog.components[1].requires, { 'sideview-dual-tool': VERSION });
        catalog.components.forEach(function (component, index) {
            const data = index === 0 ? toolData : appData;
            assert.strictEqual(component.version, VERSION);
            assert.strictEqual(component.artifact.name, data === toolData ? toolName : appName);
            assert.strictEqual(component.artifact.size, data.length);
            assert.strictEqual(component.artifact.sha256, sha256(data));
            assert.strictEqual(component.artifact.url,
                'https://github.com/zhangwk/idrive7-mgu-sideview-dual/releases/download/v' +
                VERSION + '/' + component.artifact.name);
        });
        assert.strictEqual(catalog.components[0].icon, ICON_NAME);
        assert.strictEqual(catalog.components[0].iconSha256, sha256(toolIconData));
        assert.strictEqual(Object.prototype.hasOwnProperty.call(catalog.components[1], 'icon'), false);
        assert.strictEqual(catalog.components[0].title, 'Side View Dual Receiver');
        assert.strictEqual(catalog.components[0].description,
            'Side View Dual receiver, bridge and systemd units');
        assert.strictEqual(catalog.components[1].title, 'Side View Dual');
        assert.strictEqual(catalog.components[1].description,
            readJsonFile(path.join(ROOT, 'app', 'package', 'package.json')).description);

        const tool = releaseModule.untar(toolData);
        const toolManifest = JSON.parse(tool['component.json'].data.toString('utf8'));
        assert.strictEqual(toolManifest.id, 'sideview-dual-tool');
        assert.strictEqual(toolManifest.kind, 'tool');
        assert.strictEqual(toolManifest.version, VERSION);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(toolManifest, 'requires'), false);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(toolManifest, 'uninstallable'), false);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(toolManifest, 'license'), false);
        assert.deepStrictEqual(toolManifest.enable, [
            { unit: 'sideview-dual-receiver.socket', target: 'sockets.target' }
        ]);
        assert.deepStrictEqual(toolManifest.restart, ['sideview-dual-receiver.service']);
        assert.strictEqual(tool['files/sideview-dual-receiver'].data.equals(fakeElf()), true);
        assert.strictEqual(tool['files/sideview-dual-receiver'].mode & 0o111, 0o111);
        assert.ok(tool['files/prepare-video-ring.sh']);
        assert.ok(tool['units/sideview-dual-receiver.socket']);
        assert.ok(tool['units/sideview-dual-receiver.service']);
        assert.ok(tool['files/licenses/COPYING']);
        assert.ok(tool['files/licenses/woc/LICENSE']);
        assert.ok(tool['files/licenses/cr-kit/LICENSE']);
        assert.ok(tool['files/licenses/cr-kit/MPL-2.0.txt']);
        assert.ok(tool['files/THIRD-PARTY-NOTICES.md']);
        walkJs(path.join(ROOT, 'bridge'), []).forEach(function (file) {
            const relative = path.relative(ROOT, file).split(path.sep).join('/');
            assert.ok(tool['files/' + relative], 'tool artifact missing ' + relative);
            const source = fs.readFileSync(file, 'utf8');
            assert.strictEqual(source.indexOf('../app/package'), -1,
                'bridge helper must not depend on app sources: ' + relative);
        });
        assert.ok(tool['files/bridge/config.js']);
        assert.ok(tool['files/bridge/config-store.js']);
        toolManifest.files.forEach(function (item) {
            const payload = tool['files/' + item.path];
            assert.ok(payload, 'manifest names missing file ' + item.path);
            assert.strictEqual(item.sha256,
                require('crypto').createHash('sha256').update(payload.data).digest('hex'));
        });
        toolManifest.units.forEach(function (item) {
            assert.ok(tool['units/' + item.name], 'manifest names missing unit ' + item.name);
        });

        const app = releaseModule.untar(appData);
        const appPkg = JSON.parse(app['package.json'].data.toString('utf8'));
        assert.strictEqual(appPkg.name, 'sideview_dual');
        assert.deepStrictEqual(appPkg.mguHmi, ['ID7']);
        assert.ok(app['javascript/app.js']);
        assert.ok(app['npm-shrinkwrap.json']);
        const appShrinkwrap = JSON.parse(app['npm-shrinkwrap.json'].data.toString('utf8'));
        assert.strictEqual(appShrinkwrap.name, 'sideview_dual');
        assert.strictEqual(appShrinkwrap.version, VERSION);
        assert.strictEqual(appShrinkwrap.lockfileVersion, 1);
        assert.ok(app['manifest.json']);
        assert.ok(app['permissions.json']);
        assert.ok(app['rhmiData/application.json']);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(app, 'node_modules/oap-sdk'), false);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(app, 'data'), false);
    } finally {
        removeTree(tmp);
    }
};

function writeReceiverAlias(file) {
    return writeReceiver(file, fakeElf());
}
