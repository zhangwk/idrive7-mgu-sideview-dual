'use strict';
const assert = require('assert');
const i420 = require('../bridge/i420');

async function run() {
    const planar = Buffer.alloc(i420.FRAME_BYTES);
    for (let i = 0; i < i420.Y_BYTES; i += 1) planar[i] = i & 0xff;
    planar.fill(0x55, i420.Y_BYTES, i420.Y_BYTES + i420.UV_BYTES);
    planar.fill(0xaa, i420.Y_BYTES + i420.UV_BYTES);

    const atlas = i420.planarToAtlas(planar);
    assert.strictEqual(atlas.length, i420.FRAME_BYTES);
    assert(atlas.slice(0, i420.Y_BYTES).equals(planar.slice(0, i420.Y_BYTES)));

    const firstRow = i420.Y_BYTES;
    const row = i420.UV_ROW_BYTES;
    assert.strictEqual(atlas[firstRow], 0x55);
    assert.strictEqual(atlas[firstRow + row - 1], 0x55);
    assert.strictEqual(atlas[firstRow + row], 0xaa);
    assert.strictEqual(atlas[firstRow + row * 2 - 1], 0xaa);

    let lastRow = i420.Y_BYTES + (i420.UV_ROWS - 1) * row * 2;
    for (let i = 0; i < row; i += 1) {
        assert.strictEqual(atlas[lastRow + i], 0x55);
        assert.strictEqual(atlas[lastRow + row + i], 0xaa);
    }

    const back = i420.atlasToPlanar(atlas);
    assert(back.equals(planar));

    assert.throws(function () { i420.planarToAtlas(Buffer.alloc(10)); }, /invalid planar buffer size/);
    assert.throws(function () { i420.atlasToPlanar(Buffer.alloc(10)); }, /invalid atlas buffer size/);
}

module.exports = { run };
