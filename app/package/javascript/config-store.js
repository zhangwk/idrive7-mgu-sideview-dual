'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DEFAULT_CONFIG, validateConfig } = require('./config');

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

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function createConfigStore(options) {
    const opts = options || {};
    const dataDir = opts.dataDir || process.env.SIDEDUAL_DATA_DIR || path.join(os.homedir(), '.sideview-dual');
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
        const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
        const fd = fs.openSync(tmp, 'wx', 0o600);
        try {
            fs.writeFileSync(fd, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        fs.renameSync(tmp, file);
        return normalized;
    }

    return { file: file, load: load, save: save };
}

module.exports = { createConfigStore: createConfigStore };
