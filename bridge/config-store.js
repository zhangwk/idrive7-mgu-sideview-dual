'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DEFAULT_CONFIG, validateConfig } = require('./config');

const DEFAULT_DATA_DIR = path.join(os.homedir(), '.sideview-dual');
const OAP_DIR_RE = /^oap_\d+$/;
let tempCounter = 0;

function mkdirp(dir) {
    if (!dir || fs.existsSync(dir)) return;
    const parent = path.dirname(dir);
    if (parent && parent !== dir) mkdirp(parent);
    let created = false;
    try {
        fs.mkdirSync(dir, 0o700);
        created = true;
    } catch (err) {
        if (err.code !== 'EEXIST') throw err;
    }
    if (created && typeof fs.chmodSync === 'function') {
        try { fs.chmodSync(dir, 0o700); } catch (err) { /* best effort */ }
    }
}

function oapDataDir(cwd) {
    if (typeof cwd !== 'string' || !cwd) return null;
    const resolved = path.resolve(cwd);
    if (OAP_DIR_RE.test(path.basename(resolved))) return resolved;
    const parts = resolved.split(path.sep);
    for (let i = 0; i < parts.length - 1; i += 1) {
        if (OAP_DIR_RE.test(parts[i]) && parts[i + 1] === 'data') {
            return parts.slice(0, i + 2).join(path.sep) || path.sep;
        }
    }
    return null;
}

function resolveDataDir(env, cwd) {
    const source = env || process.env;
    if (source.SIDEDUAL_DATA_DIR) return path.resolve(source.SIDEDUAL_DATA_DIR);
    const oapDir = oapDataDir(cwd === undefined ? process.cwd() : cwd);
    if (oapDir) return oapDir;
    return DEFAULT_DATA_DIR;
}

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function createConfigStore(options) {
    const opts = options || {};
    const dataDir = opts.dataDir || resolveDataDir(process.env);
    const file = opts.file || path.join(dataDir, 'settings.json');

    function load() {
        try {
            const raw = fs.readFileSync(file, 'utf8');
            return validateConfig(JSON.parse(raw));
        } catch (err) {
            return clone(DEFAULT_CONFIG);
        }
    }

    function save(config) {
        const normalized = validateConfig(config);
        mkdirp(path.dirname(file));
        tempCounter += 1;
        const tmp = file + '.tmp-' + process.pid + '-' + Date.now() + '-' + tempCounter;
        let fd = null;
        try {
            fd = fs.openSync(tmp, 'wx', 0o600);
            fs.writeFileSync(fd, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
            fs.fsyncSync(fd);
            fs.closeSync(fd);
            fd = null;
            fs.renameSync(tmp, file);
        } catch (err) {
            if (fd !== null) {
                try { fs.closeSync(fd); } catch (closeErr) { /* best effort */ }
            }
            try { fs.unlinkSync(tmp); } catch (unlinkErr) { /* best effort */ }
            throw err;
        }
        return normalized;
    }

    return { file: file, load: load, save: save };
}

module.exports = {
    DEFAULT_DATA_DIR: DEFAULT_DATA_DIR,
    resolveDataDir: resolveDataDir,
    createConfigStore: createConfigStore
};
