'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const MTIME = Math.floor(Date.UTC(2026, 9, 18) / 1000);
const GZIP_OS_BYTE = 9;
const GZIP_OS_UNIX = 3;
const RELEASE_ROOT = 'https://github.com/zhangwk/idrive7-mgu-sideview-dual/releases/download/';
const RELEASE_TAG_PREFIX = 'v';
const SEMVER = /^\d+\.\d+\.\d+$/;
const MGU_HMI = ['ID7'];
const TOOL_ID = 'sideview-dual-tool';
const TOOL_ICON_NAME = 'sideview-dual-tool.png';
const TOOL_ICON_RELATIVE = path.join(
    'app', 'package', 'rhmiData', 'variantGroups', 'Common', 'images', 'sideview_dual_icon.png'
);
const MAX_ICON_BYTES = 128 * 1024;
const PNG_MAGIC = Buffer.from('89504e470d0a1a0a', 'hex');
const LOGGING_ID_RE = /^[A-Z]{4}$/;
const TOOL_PASS_THROUGH = [
    'mguHmi',
    'mguProvides',
    'keepRunning',
    'crashNames',
    'postInstall',
    'check',
    'activate',
    'deactivate',
    'internet',
    'uids',
    'dropins'
];

function sha256(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
}

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function mkdirp(dir) {
    if (fs.existsSync(dir)) return;
    const parent = path.dirname(dir);
    if (parent && parent !== dir) mkdirp(parent);
    try {
        fs.mkdirSync(dir, 0o755);
    } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        if (!fs.statSync(dir).isDirectory()) throw new Error(dir + ' is not a directory');
    }
}

function padLeft(text, width, character) {
    let out = String(text);
    while (out.length < width) out = character + out;
    return out;
}

function octal(value, width) {
    if (value < 0 || !isFinite(value)) throw new Error('invalid tar number: ' + value);
    return padLeft(Math.floor(value).toString(8), width - 1, '0') + '\0';
}

function trimString(buffer) {
    let end = buffer.length;
    while (end > 0 && (buffer[end - 1] === 0 || buffer[end - 1] === 32)) end -= 1;
    return buffer.toString('utf8', 0, end);
}

function tarHeader(name, size, mode, mtime) {
    const header = Buffer.alloc(512);
    let base = name;
    let prefix = '';
    if (Buffer.byteLength(name) > 100) {
        const cut = name.lastIndexOf('/', 155);
        if (cut < 0) throw new Error('tar member name is too long: ' + name);
        prefix = name.slice(0, cut);
        base = name.slice(cut + 1);
        if (Buffer.byteLength(base) > 100 || Buffer.byteLength(prefix) > 155) {
            throw new Error('tar member name is too long: ' + name);
        }
    }
    header.write(base, 0, 100, 'utf8');
    header.write(octal(mode, 8), 100, 'ascii');
    header.write(octal(0, 8), 108, 'ascii');
    header.write(octal(0, 8), 116, 'ascii');
    header.write(octal(size, 12), 124, 'ascii');
    header.write(octal(mtime, 12), 136, 'ascii');
    header.write('        ', 148, 8, 'ascii');
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 'ascii');
    header.write('00', 263, 2, 'ascii');
    if (prefix) header.write(prefix, 345, 155, 'utf8');
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(octal(sum, 7) + ' ', 148, 8, 'ascii');
    return header;
}

function tgz(entries, mtime) {
    const parts = [];
    const fixedTime = typeof mtime === 'number' ? mtime : MTIME;
    entries.forEach(function (entry) {
        const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
        parts.push(tarHeader(entry.name, data.length, entry.mode, fixedTime));
        parts.push(data);
        const pad = (512 - (data.length % 512)) % 512;
        if (pad) parts.push(Buffer.alloc(pad));
    });
    parts.push(Buffer.alloc(1024));
    const out = zlib.gzipSync(Buffer.concat(parts), { level: 9 });
    out[GZIP_OS_BYTE] = GZIP_OS_UNIX;
    return out;
}

function untar(buf) {
    const raw = zlib.gunzipSync(buf);
    const out = {};
    let offset = 0;
    while (offset + 512 <= raw.length) {
        const header = raw.slice(offset, offset + 512);
        if (header[0] === 0) break;
        const name = trimString(header.slice(0, 100));
        const prefix = trimString(header.slice(345, 500));
        const fullName = prefix ? prefix + '/' + name : name;
        const size = parseInt(trimString(header.slice(124, 136)), 8);
        const mode = parseInt(trimString(header.slice(100, 108)), 8);
        const data = raw.slice(offset + 512, offset + 512 + size);
        out[fullName] = { name: fullName, mode: mode, size: size, data: data };
        offset += 512 + size + ((512 - (size % 512)) % 512);
    }
    return out;
}

function isSafeRelative(value) {
    if (typeof value !== 'string' || value === '' || value.charAt(0) === '/' || value.indexOf('\\') >= 0) {
        return false;
    }
    return value.split('/').every(function (part) {
        return part !== '' && part !== '.' && part !== '..';
    });
}

function validateReceiver(root, receiverPath) {
    const base = path.resolve(root || process.cwd());
    const candidate = receiverPath || path.join(base, 'native', 'receiver', 'build', 'sideview-dual-receiver');
    const file = path.isAbsolute(candidate) ? candidate : path.resolve(base, candidate);
    const buildHint = 'build it on Ubuntu 18.04 amd64 with: make -C native/receiver receiver';
    let stat;
    try {
        stat = fs.statSync(file);
    } catch (err) {
        throw new Error('receiver is missing at ' + file + '; ' + buildHint);
    }
    if (!stat.isFile()) throw new Error('receiver is not a file at ' + file + '; ' + buildHint);
    if (!(stat.mode & 0o111)) throw new Error('receiver is not executable at ' + file + '; ' + buildHint);
    let fd;
    try {
        fd = fs.openSync(file, 'r');
        const header = Buffer.alloc(64);
        const bytes = fs.readSync(fd, header, 0, header.length, 0);
        if (bytes < 20 || header[0] !== 0x7f || header[1] !== 0x45 ||
            header[2] !== 0x4c || header[3] !== 0x46) {
            throw new Error('receiver is not an ELF binary at ' + file + '; ' + buildHint);
        }
        if (header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 62) {
            throw new Error('receiver is not an x86-64 little-endian ELF binary at ' + file + '; ' + buildHint);
        }
        return fs.readFileSync(file);
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}

function validateIcon(file) {
    const source = path.resolve(file);
    let stat;
    try {
        stat = fs.statSync(source);
    } catch (err) {
        throw new Error('tool icon is missing at ' + source);
    }
    if (!stat.isFile()) throw new Error('tool icon is not a file at ' + source);
    if (stat.size > MAX_ICON_BYTES) {
        throw new Error('tool icon is larger than 128 KiB at ' + source);
    }
    const data = fs.readFileSync(source);
    if (data.length < PNG_MAGIC.length || !data.slice(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
        throw new Error('tool icon is not a PNG file at ' + source);
    }
    return data;
}

function validateVersions(root) {
    const rootPkg = readJson(path.join(root, 'package.json'));
    const appPkg = readJson(path.join(root, 'app', 'package', 'package.json'));
    const application = readJson(path.join(root, 'app', 'package', 'rhmiData', 'application.json'));
    const component = readJson(path.join(root, 'component.json'));
    const values = [rootPkg.version, appPkg.version, application.application.version, component.version];
    values.forEach(function (value) {
        if (!SEMVER.test(value || '')) throw new Error('version must be x.y.z, got ' + String(value));
    });
    values.slice(1).forEach(function (value) {
        if (value !== values[0]) throw new Error('version mismatch: ' + value + ' != ' + values[0]);
    });
    if (!Array.isArray(appPkg.mguHmi) || appPkg.mguHmi.join(',') !== MGU_HMI.join(',')) {
        throw new Error('app/package/package.json must declare mguHmi: ["ID7"]');
    }
    const loggingId = appPkg.oapAppSettings && appPkg.oapAppSettings.loggingId;
    if (!LOGGING_ID_RE.test(loggingId || '')) {
        throw new Error('app/package/package.json loggingId must be four uppercase letters');
    }
    return {
        version: values[0],
        rootPkg: rootPkg,
        appPkg: appPkg,
        component: component
    };
}

function buildToolArtifact(root, component, version, receiverPath, receiverData) {
    const entries = [];
    const manifestFiles = [];
    const manifestUnits = [];

    component.files.forEach(function (item) {
        if (!isSafeRelative(item.path) || !/^[0-7]{3,4}$/.test(item.mode || '')) {
            throw new Error('component.json has an invalid files[] entry: ' + JSON.stringify(item));
        }
        const isReceiver = item.path === 'sideview-dual-receiver';
        const source = isReceiver && receiverPath ?
            (path.isAbsolute(receiverPath) ? receiverPath : path.resolve(root, receiverPath)) :
            path.resolve(root, item.from || item.path);
        const data = isReceiver && receiverPath ? receiverData : fs.readFileSync(source);
        entries.push({ name: 'files/' + item.path, data: data, mode: parseInt(item.mode, 8) });
        manifestFiles.push({
            path: item.path,
            mode: item.mode,
            sha256: sha256(data)
        });
    });

    (component.units || []).forEach(function (item) {
        if (!isSafeRelative(item.name) || item.name.indexOf('/') >= 0) {
            throw new Error('component.json has an invalid units[] entry: ' + JSON.stringify(item));
        }
        const source = path.resolve(root, item.from || item.name);
        const data = fs.readFileSync(source);
        entries.push({ name: 'units/' + item.name, data: data, mode: 0o644 });
        manifestUnits.push({ name: item.name });
    });

    (component.dropins || []).forEach(function (item) {
        if (!isSafeRelative(item.name) || !isSafeRelative(item.unit)) {
            throw new Error('component.json has an invalid dropins[] entry: ' + JSON.stringify(item));
        }
        const source = path.resolve(root, item.from || item.name);
        const data = fs.readFileSync(source);
        entries.push({
            name: 'dropins/' + item.unit + '.d/' + item.name,
            data: data,
            mode: 0o644
        });
    });

    const manifest = {
        id: component.id,
        kind: component.kind,
        version: version,
        title: component.title || component.id,
        description: component.description || '',
        files: manifestFiles,
        units: manifestUnits,
        enable: component.enable || [],
        recmgr: component.recmgr || [],
        restart: component.restart || []
    };
    TOOL_PASS_THROUGH.forEach(function (key) {
        if (typeof component[key] !== 'undefined') manifest[key] = component[key];
    });
    entries.push({
        name: 'component.json',
        data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'),
        mode: 0o644
    });
    entries.sort(function (a, b) {
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    return tgz(entries, MTIME);
}

function collectAppFiles(dir, relative, out) {
    fs.readdirSync(dir).sort().forEach(function (name) {
        if (name === '.DS_Store' || name.slice(0, 2) === '._') return;
        if (relative === '' && name === 'data') return;
        const full = path.join(dir, name);
        const rel = relative ? relative + '/' + name : name;
        const stat = fs.lstatSync(full);
        if (stat.isSymbolicLink()) return;
        if (stat.isDirectory()) {
            collectAppFiles(full, rel, out);
            return;
        }
        if (!stat.isFile()) return;
        out.push({
            name: rel,
            data: fs.readFileSync(full),
            mode: 0o644
        });
    });
}

function buildAppArtifact(root) {
    const appDir = path.join(root, 'app', 'package');
    const entries = [];
    collectAppFiles(appDir, '', entries);
    entries.sort(function (a, b) {
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    return tgz(entries, MTIME);
}

function releaseTag(version) {
    return RELEASE_TAG_PREFIX + version;
}

function releaseBase(version) {
    return RELEASE_ROOT + releaseTag(version) + '/';
}

function artifactInfo(name, data, version) {
    return {
        name: name,
        size: data.length,
        sha256: sha256(data),
        url: releaseBase(version) + name
    };
}

function sortComponents(a, b) {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function packageRelease(options) {
    const opts = options || {};
    const root = path.resolve(opts.root || path.join(__dirname, '..'));
    const distDir = path.resolve(opts.distDir || path.join(root, 'dist'));
    const info = validateVersions(root);
    const version = info.version;
    const component = info.component;
    const appPkg = info.appPkg;
    const receiverData = validateReceiver(root, opts.receiverPath);
    const iconSource = opts.iconPath ?
        (path.isAbsolute(opts.iconPath) ? opts.iconPath : path.resolve(root, opts.iconPath)) :
        path.join(root, TOOL_ICON_RELATIVE);
    const toolIconData = validateIcon(iconSource);

    if (component.id !== TOOL_ID || component.kind !== 'tool') {
        throw new Error('component.json must describe the sideview-dual-tool tool');
    }
    if (appPkg.name !== 'sideview_dual') {
        throw new Error('app/package/package.json name must be sideview_dual');
    }

    const toolData = buildToolArtifact(root, component, version, opts.receiverPath, receiverData);
    const appData = buildAppArtifact(root);
    const toolName = component.id + '@' + version + '.tgz';
    const appName = appPkg.name + '@' + version + '.tgz';
    const toolIconSha256 = sha256(toolIconData);

    const catalog = {
        schema: 2,
        components: [
            {
                id: component.id,
                kind: 'tool',
                title: component.title || component.id,
                description: component.description || '',
                version: version,
                artifact: artifactInfo(toolName, toolData, version),
                icon: TOOL_ICON_NAME,
                iconSha256: toolIconSha256,
                uninstallable: true,
                mguHmi: MGU_HMI.slice()
            },
            {
                id: appPkg.name,
                kind: 'app',
                title: 'Side View Dual',
                description: appPkg.description || '',
                version: version,
                artifact: artifactInfo(appName, appData, version),
                requires: {},
                uninstallable: true,
                mguHmi: MGU_HMI.slice()
            }
        ]
    };
    catalog.components[1].requires[component.id] = version;
    catalog.components.sort(sortComponents);

    mkdirp(distDir);
    const toolFile = path.join(distDir, toolName);
    const appFile = path.join(distDir, appName);
    const toolIconFile = path.join(distDir, TOOL_ICON_NAME);
    const catalogFile = path.join(distDir, 'catalog.json');
    fs.writeFileSync(toolFile, toolData);
    fs.writeFileSync(appFile, appData);
    fs.writeFileSync(toolIconFile, toolIconData);
    fs.writeFileSync(catalogFile, JSON.stringify(catalog, null, 2) + '\n', 'utf8');

    return {
        root: root,
        distDir: distDir,
        version: version,
        releaseTag: releaseTag(version),
        toolArtifact: toolFile,
        appArtifact: appFile,
        toolIcon: toolIconFile,
        catalog: catalogFile,
        catalogJson: catalog
    };
}

module.exports = {
    MTIME: MTIME,
    tgz: tgz,
    untar: untar,
    validateReceiver: validateReceiver,
    validateIcon: validateIcon,
    releaseTag: releaseTag,
    releaseBase: releaseBase,
    packageRelease: packageRelease
};

if (require.main === module) {
    try {
        const result = packageRelease();
        console.log('Wrote ' + path.relative(process.cwd(), result.toolArtifact));
        console.log('Wrote ' + path.relative(process.cwd(), result.appArtifact));
        console.log('Wrote ' + path.relative(process.cwd(), result.toolIcon));
        console.log('Wrote ' + path.relative(process.cwd(), result.catalog));
    } catch (err) {
        console.error(err && err.stack ? err.stack : String(err));
        process.exit(1);
    }
}
