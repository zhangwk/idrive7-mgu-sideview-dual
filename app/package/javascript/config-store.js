'use strict';
const fs = require('fs');
const path = require('path');
const { DEFAULT_CONFIG, validateConfig } = require('./config');
const paths = require('./paths');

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

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function createConfigStore(options) {
    const opts = options || {};
    const dataDir = opts.dataDir || paths.resolveDataDir(process.env);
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

module.exports = { createConfigStore: createConfigStore };
