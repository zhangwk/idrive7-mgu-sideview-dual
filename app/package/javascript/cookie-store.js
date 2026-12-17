'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

function CookieError(message) {
    Error.call(this, message);
    this.name = 'CookieError';
    this.code = 'invalid_cookie';
    this.message = message;
}
CookieError.prototype = Object.create(Error.prototype);
CookieError.prototype.constructor = CookieError;

function validateCookie(cookie) {
    if (typeof cookie !== 'number' || !isFinite(cookie) || Math.floor(cookie) !== cookie ||
        cookie < 0 || cookie > 0xffffffff) {
        throw new CookieError('cookie must be a uint32');
    }
    return cookie;
}

function mkdirp(dir) {
    if (fs.existsSync(dir)) return;
    const parent = path.dirname(dir);
    if (parent && parent !== dir) mkdirp(parent);
    try {
        fs.mkdirSync(dir, 0o700);
    } catch (err) {
        if (err.code !== 'EEXIST') throw err;
    }
}

function createCookieStore(options) {
    const opts = options || {};
    const dataDir = opts.dataDir || process.env.SIDEDUAL_DATA_DIR || path.join(os.homedir(), '.sideview-dual');
    const file = opts.file || path.join(dataDir, 'camera-cookie.json');

    function load() {
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            return validateCookie(parsed.cookie);
        } catch (err) {
            return null;
        }
    }

    function save(cookie) {
        const value = validateCookie(cookie);
        mkdirp(path.dirname(file));
        const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
        const fd = fs.openSync(tmp, 'wx', 0o600);
        try {
            fs.writeFileSync(fd, JSON.stringify({ cookie: value }) + '\n', 'utf8');
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        fs.renameSync(tmp, file);
        return value;
    }

    function clear() {
        try {
            fs.unlinkSync(file);
        } catch (err) {
            if (err.code !== 'ENOENT') throw err;
        }
    }

    return { file: file, load: load, save: save, clear: clear };
}

module.exports = { CookieError: CookieError, validateCookie: validateCookie, createCookieStore: createCookieStore };
