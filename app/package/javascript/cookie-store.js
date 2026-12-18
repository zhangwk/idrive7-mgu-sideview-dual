'use strict';
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

const DEFAULT_MIRROR_FILE = '/dev/shm/sideview-dual-cookies';
const MAX_COOKIES = 32;
let tempCounter = 0;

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

function validList(values) {
    const result = [];
    for (let i = 0; i < values.length; i += 1) {
        try {
            result.push(validateCookie(values[i]));
        } catch (err) {
            /* ignore invalid historical records */
        }
    }
    return result;
}

function cookiesFromParsed(parsed) {
    if (Array.isArray(parsed)) return validList(parsed);
    if (!parsed || typeof parsed !== 'object') return [];
    if (Array.isArray(parsed.cookies)) return validList(parsed.cookies);
    if (parsed.cookie !== undefined) {
        try { return [validateCookie(parsed.cookie)]; } catch (err) { return []; }
    }
    return [];
}

function readCookies(file) {
    if (!file) return null;
    try {
        const raw = fs.readFileSync(file, 'utf8');
        return cookiesFromParsed(JSON.parse(raw));
    } catch (err) {
        return null;
    }
}

function writeAtomic(file, payload) {
    mkdirp(path.dirname(file));
    tempCounter += 1;
    const tmp = file + '.tmp-' + process.pid + '-' + Date.now() + '-' + tempCounter;
    let fd = null;
    try {
        fd = fs.openSync(tmp, 'wx', 0o600);
        fs.writeFileSync(fd, JSON.stringify(payload) + '\n', 'utf8');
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
}

function unlinkIfExists(file) {
    if (!file) return null;
    try {
        fs.unlinkSync(file);
        return null;
    } catch (err) {
        if (err.code === 'ENOENT') return null;
        return err;
    }
}

function createCookieStore(options) {
    const opts = options || {};
    const dataDir = opts.dataDir || paths.resolveDataDir(process.env);
    const file = opts.file || path.join(dataDir, 'camera-cookie.json');
    let mirrorFile = DEFAULT_MIRROR_FILE;
    if (Object.prototype.hasOwnProperty.call(opts, 'mirrorFile')) {
        mirrorFile = opts.mirrorFile || null;
    }

    function list() {
        let cookies = readCookies(file);
        if (cookies === null && mirrorFile) cookies = readCookies(mirrorFile);
        return cookies || [];
    }

    function load() {
        const cookies = list();
        return cookies.length ? cookies[cookies.length - 1] : null;
    }

    function writeMirrorBestEffort(cookies) {
        if (!mirrorFile) return;
        try {
            writeAtomic(mirrorFile, { cookies: cookies });
        } catch (err) {
            /* the primary file remains authoritative */
        }
    }

    function save(cookie) {
        const value = validateCookie(cookie);
        const cookies = list().filter(function (item) { return item !== value; });
        cookies.push(value);
        const retained = cookies.slice(-MAX_COOKIES);
        writeAtomic(file, { cookies: retained });
        writeMirrorBestEffort(retained);
        return value;
    }

    function remove(cookie) {
        const value = validateCookie(cookie);
        const existing = list();
        const remaining = existing.filter(function (item) { return item !== value; });
        if (remaining.length === existing.length) return false;
        writeAtomic(file, { cookies: remaining });
        writeMirrorBestEffort(remaining);
        return true;
    }

    function clear() {
        const primaryErr = unlinkIfExists(file);
        const mirrorErr = unlinkIfExists(mirrorFile);
        if (primaryErr) throw primaryErr;
        if (mirrorErr) throw mirrorErr;
    }

    return {
        file: file,
        mirrorFile: mirrorFile,
        load: load,
        list: list,
        loadAll: list,
        save: save,
        remove: remove,
        clear: clear
    };
}

module.exports = {
    CookieError: CookieError,
    DEFAULT_MIRROR_FILE: DEFAULT_MIRROR_FILE,
    MAX_COOKIES: MAX_COOKIES,
    validateCookie: validateCookie,
    createCookieStore: createCookieStore
};
