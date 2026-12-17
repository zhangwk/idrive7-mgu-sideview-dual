'use strict';
var fs = require('fs');

var HEADER_SIZE = 64;
var WIDTH = 1088;
var HEIGHT = 408;
var SLOTS = 3;
var MATRIX = 1;
var RANGE = 0;
var FORMAT = 0;
var Y_BYTES = WIDTH * HEIGHT;
var UV_BYTES = (WIDTH / 2) * (HEIGHT / 2);
var FRAME_BYTES = Y_BYTES + 2 * UV_BYTES;
var TOTAL_BYTES = HEADER_SIZE + SLOTS * FRAME_BYTES;
var DEFAULT_STALE_MS = 500;
var RING_PATH = '/dev/shm/mgu-video-sideview-dual';
var MAX_ATTEMPTS = 4;

function validateHeader(header) {
    if (header[0] !== 0x4d || header[1] !== 0x47 || header[2] !== 0x56 || header[3] !== 0x46) {
        return 'bad_magic';
    }
    if (header.readUInt32LE(4) !== 1) return 'bad_version';
    if (header.readUInt32LE(8) !== WIDTH || header.readUInt32LE(12) !== HEIGHT) return 'bad_dimensions';
    if (header.readUInt32LE(24) !== SLOTS) return 'bad_slots';
    if (header.readUInt32LE(28) !== MATRIX) return 'bad_matrix';
    if (header.readUInt32LE(32) !== RANGE) return 'bad_range';
    if (header.readUInt32LE(36) !== FORMAT) return 'bad_format';
    for (var i = 40; i < HEADER_SIZE; i += 1) {
        if (header[i] !== 0) return 'bad_reserved';
    }
    return null;
}

function createRingReader(options) {
    options = options || {};
    var filePath = options.path || RING_PATH;
    var staleMs = options.staleMs === undefined ? DEFAULT_STALE_MS : options.staleMs;
    var now = options.now || Date.now;
    var fsModule = options.fs || fs;
    var fd = null;
    var lastSequence = null;
    var lastChangeMs = null;

    function failure(reason, sequence, ageMs) {
        return {
            ok: false,
            reason: reason,
            sequence: sequence === undefined ? null : sequence,
            ageMs: ageMs === undefined ? null : ageMs,
            frame: null
        };
    }

    function closeFd() {
        if (fd !== null) {
            try { fsModule.closeSync(fd); } catch (err) { /* ignore */ }
            fd = null;
        }
    }

    function ensureOpen() {
        if (fd !== null) return null;
        try {
            fd = fsModule.openSync(filePath, 'r');
        } catch (err) {
            fd = null;
            return (err && err.code === 'ENOENT') ? 'missing' : 'open_failed';
        }
        return null;
    }

    function readOnce(at) {
        var openError = ensureOpen();
        if (openError) return { done: true, result: failure(openError) };

        var header = Buffer.alloc(HEADER_SIZE);
        var n;
        try {
            n = fsModule.readSync(fd, header, 0, HEADER_SIZE, 0);
        } catch (err) {
            closeFd();
            return { done: true, result: failure(err && err.code === 'ENOENT' ? 'missing' : 'io_error') };
        }
        if (n !== HEADER_SIZE) return { done: true, result: failure('bad_size') };

        var headerError = validateHeader(header);
        if (headerError) return { done: true, result: failure(headerError) };

        var sequence = header.readUInt32LE(16);
        var slot = header.readUInt32LE(20);
        if (sequence === 0) return { done: true, result: failure('empty', 0, null) };
        if (slot >= SLOTS) return { done: true, result: failure('bad_slot', sequence, null) };

        if (lastSequence !== sequence) {
            lastSequence = sequence;
            lastChangeMs = at;
        }
        var ageMs = at - lastChangeMs;
        if (ageMs > staleMs) {
            return { done: true, result: failure('stale', sequence, ageMs) };
        }

        var frame = Buffer.alloc(FRAME_BYTES);
        var framePosition = HEADER_SIZE + slot * FRAME_BYTES;
        try {
            n = fsModule.readSync(fd, frame, 0, FRAME_BYTES, framePosition);
        } catch (err) {
            closeFd();
            return { done: true, result: failure(err && err.code === 'ENOENT' ? 'missing' : 'io_error') };
        }
        if (n !== FRAME_BYTES) return { done: true, result: failure('bad_size', sequence, ageMs) };

        var tail = Buffer.alloc(8);
        try {
            n = fsModule.readSync(fd, tail, 0, 8, 16);
        } catch (err) {
            closeFd();
            return { done: true, result: failure(err && err.code === 'ENOENT' ? 'missing' : 'io_error') };
        }
        if (n !== 8) return { done: true, result: failure('bad_size', sequence, ageMs) };

        if (tail.readUInt32LE(0) !== sequence || tail.readUInt32LE(4) !== slot) {
            return { done: false };
        }

        return {
            done: true,
            result: { ok: true, reason: null, sequence: sequence, ageMs: ageMs, frame: frame }
        };
    }

    function read(nowMs) {
        var at = typeof nowMs === 'number' ? nowMs : now();
        for (var attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
            var outcome = readOnce(at);
            if (outcome.done) return outcome.result;
        }
        return failure('sequence_changed', lastSequence, lastChangeMs === null ? null : at - lastChangeMs);
    }

    function close() {
        closeFd();
        lastSequence = null;
        lastChangeMs = null;
    }

    return { read: read, close: close };
}

module.exports = {
    HEADER_SIZE: HEADER_SIZE,
    WIDTH: WIDTH,
    HEIGHT: HEIGHT,
    SLOTS: SLOTS,
    MATRIX: MATRIX,
    RANGE: RANGE,
    FORMAT: FORMAT,
    FRAME_BYTES: FRAME_BYTES,
    TOTAL_BYTES: TOTAL_BYTES,
    DEFAULT_STALE_MS: DEFAULT_STALE_MS,
    RING_PATH: RING_PATH,
    validateHeader: validateHeader,
    createRingReader: createRingReader
};
