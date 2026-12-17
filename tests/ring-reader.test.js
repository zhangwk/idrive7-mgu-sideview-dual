'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const i420 = require('../bridge/i420');
const ringReader = require('../bridge/ring-reader');

function writeHeader(fileBuffer) {
    fileBuffer.write('MGVF', 0, 'latin1');
    fileBuffer.writeUInt32LE(1, 4);
    fileBuffer.writeUInt32LE(ringReader.WIDTH, 8);
    fileBuffer.writeUInt32LE(ringReader.HEIGHT, 12);
    fileBuffer.writeUInt32LE(0, 16);
    fileBuffer.writeUInt32LE(0, 20);
    fileBuffer.writeUInt32LE(ringReader.SLOTS, 24);
    fileBuffer.writeUInt32LE(ringReader.MATRIX, 28);
    fileBuffer.writeUInt32LE(ringReader.RANGE, 32);
    fileBuffer.writeUInt32LE(ringReader.FORMAT, 36);
}

function writeFrame(fileBuffer, slot, sequence, fill) {
    const start = ringReader.HEADER_SIZE + slot * ringReader.FRAME_BYTES;
    fileBuffer.fill(fill, start, start + ringReader.FRAME_BYTES);
    fileBuffer.writeUInt32LE(slot, 20);
    fileBuffer.writeUInt32LE(sequence, 16);
}

function createTempRing(modifier) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-ring-'));
    const file = path.join(dir, 'mgu-video-sideview-dual');
    const data = Buffer.alloc(ringReader.TOTAL_BYTES);
    writeHeader(data);
    if (modifier) modifier(data);
    fs.writeFileSync(file, data);
    return { dir: dir, file: file, data: data };
}

function testValidReadAndStale() {
    const ring = createTempRing(function (buf) {
        writeFrame(buf, 0, 1, 0x11);
    });
    const reader = ringReader.createRingReader({ path: ring.file, staleMs: 500 });
    const first = reader.read(1000);
    assert.strictEqual(first.ok, true);
    assert.strictEqual(first.sequence, 1);
    assert.strictEqual(first.ageMs, 0);
    assert.strictEqual(first.frame.length, i420.FRAME_BYTES);
    assert.strictEqual(first.frame[0], 0x11);

    const same = reader.read(1200);
    assert.strictEqual(same.ok, true);
    assert.strictEqual(same.ageMs, 200);

    const stale = reader.read(1600);
    assert.strictEqual(stale.ok, false);
    assert.strictEqual(stale.reason, 'stale');
    assert.strictEqual(stale.ageMs, 600);
    assert.strictEqual(stale.frame, null);

    const next = Buffer.alloc(ringReader.TOTAL_BYTES);
    ring.data.copy(next);
    writeFrame(next, 1, 2, 0x22);
    fs.writeFileSync(ring.file, next);
    const fresh = reader.read(1700);
    assert.strictEqual(fresh.ok, true);
    assert.strictEqual(fresh.sequence, 2);
    assert.strictEqual(fresh.frame[0], 0x22);

    reader.close();
    const reopened = reader.read(2000);
    assert.strictEqual(reopened.ok, true);
    assert.strictEqual(reopened.sequence, 2);
    assert.strictEqual(reopened.ageMs, 0);

    reader.close();
    fs.unlinkSync(ring.file);
    fs.rmdirSync(ring.dir);
}

function testBadHeaders() {
    const cases = [
        ['bad_magic', function (b) { b[0] = 0; }],
        ['bad_version', function (b) { b.writeUInt32LE(2, 4); }],
        ['bad_dimensions', function (b) { b.writeUInt32LE(640, 8); }],
        ['bad_dimensions', function (b) { b.writeUInt32LE(480, 12); }],
        ['bad_slots', function (b) { b.writeUInt32LE(2, 24); }],
        ['bad_matrix', function (b) { b.writeUInt32LE(0, 28); }],
        ['bad_range', function (b) { b.writeUInt32LE(1, 32); }],
        ['bad_format', function (b) { b.writeUInt32LE(1, 36); }],
        ['bad_reserved', function (b) { b[40] = 1; }],
        ['empty', function (b) { b.writeUInt32LE(0, 16); }],
        ['bad_slot', function (b) { b.writeUInt32LE(1, 16); b.writeUInt32LE(3, 20); }]
    ];
    cases.forEach(function (entry) {
        const ring = createTempRing(function (buf) {
            writeFrame(buf, 0, 1, 0x44);
            entry[1](buf);
        });
        const reader = ringReader.createRingReader({ path: ring.file });
        const result = reader.read(1000);
        assert.strictEqual(result.ok, false, entry[0]);
        assert.strictEqual(result.reason, entry[0]);
        reader.close();
        fs.unlinkSync(ring.file);
        fs.rmdirSync(ring.dir);
    });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-ring-'));
    const shortFile = path.join(dir, 'short');
    fs.writeFileSync(shortFile, Buffer.alloc(10));
    const shortReader = ringReader.createRingReader({ path: shortFile });
    assert.strictEqual(shortReader.read(1000).reason, 'bad_size');
    shortReader.close();
    fs.unlinkSync(shortFile);
    fs.rmdirSync(dir);
}

function testMissingFile() {
    const reader = ringReader.createRingReader({ path: '/tmp/sideview-ring-does-not-exist' });
    assert.strictEqual(reader.read(1000).reason, 'missing');
    reader.close();
}

function createRaceFs(store, bumpReads) {
    let frameReads = 0;
    return {
        openSync: function () { return 42; },
        closeSync: function () {},
        readSync: function (fd, target, offset, length, position) {
            if (position === 0 && length === ringReader.HEADER_SIZE) {
                store.copy(target, offset, 0, ringReader.HEADER_SIZE);
                return ringReader.HEADER_SIZE;
            }
            if (position === 16 && length === 8) {
                store.copy(target, offset, 16, 24);
                return 8;
            }
            if (length === ringReader.FRAME_BYTES) {
                frameReads += 1;
                store.copy(target, offset, position, position + length);
                if (frameReads <= bumpReads) {
                    const seq = store.readUInt32LE(16) + 1;
                    const slot = (store.readUInt32LE(20) + 1) % ringReader.SLOTS;
                    writeFrame(store, slot, seq, 0x31 + slot);
                }
                return ringReader.FRAME_BYTES;
            }
            throw new Error('unexpected read at ' + position + ' length ' + length);
        }
    };
}

function testSequenceRace() {
    const store = Buffer.alloc(ringReader.TOTAL_BYTES);
    writeHeader(store);
    writeFrame(store, 0, 1, 0x31);
    const reader = ringReader.createRingReader({
        path: '/virtual/ring',
        fs: createRaceFs(store, 1)
    });
    const result = reader.read(1000);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.sequence, 2);
    assert.strictEqual(result.frame[0], 0x32);
    reader.close();

    const store2 = Buffer.alloc(ringReader.TOTAL_BYTES);
    writeHeader(store2);
    writeFrame(store2, 0, 1, 0x31);
    const reader2 = ringReader.createRingReader({
        path: '/virtual/ring',
        fs: createRaceFs(store2, 100)
    });
    const failed = reader2.read(1000);
    assert.strictEqual(failed.ok, false);
    assert.strictEqual(failed.reason, 'sequence_changed');
    reader2.close();
}

async function run() {
    testValidReadAndStale();
    testBadHeaders();
    testMissingFile();
    testSequenceRace();
}

module.exports = { run };
