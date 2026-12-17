'use strict';

var WIDTH = 1088;
var HEIGHT = 408;
var Y_BYTES = WIDTH * HEIGHT;
var UV_ROW_BYTES = WIDTH / 2;
var UV_ROWS = HEIGHT / 2;
var UV_BYTES = UV_ROW_BYTES * UV_ROWS;
var FRAME_BYTES = Y_BYTES + 2 * UV_BYTES;

function planarToAtlas(planar) {
    if (!Buffer.isBuffer(planar) || planar.length !== FRAME_BYTES) {
        throw new RangeError('invalid planar buffer size');
    }
    var atlas = Buffer.alloc(FRAME_BYTES);
    planar.copy(atlas, 0, 0, Y_BYTES);
    var uBase = Y_BYTES;
    var vBase = Y_BYTES + UV_BYTES;
    var atlasBase = Y_BYTES;
    var rowStride = UV_ROW_BYTES * 2;
    for (var row = 0; row < UV_ROWS; row += 1) {
        var uStart = uBase + row * UV_ROW_BYTES;
        var vStart = vBase + row * UV_ROW_BYTES;
        var out = atlasBase + row * rowStride;
        planar.copy(atlas, out, uStart, uStart + UV_ROW_BYTES);
        planar.copy(atlas, out + UV_ROW_BYTES, vStart, vStart + UV_ROW_BYTES);
    }
    return atlas;
}

function atlasToPlanar(atlas) {
    if (!Buffer.isBuffer(atlas) || atlas.length !== FRAME_BYTES) {
        throw new RangeError('invalid atlas buffer size');
    }
    var planar = Buffer.alloc(FRAME_BYTES);
    atlas.copy(planar, 0, 0, Y_BYTES);
    var uBase = Y_BYTES;
    var vBase = Y_BYTES + UV_BYTES;
    var atlasBase = Y_BYTES;
    var rowStride = UV_ROW_BYTES * 2;
    for (var row = 0; row < UV_ROWS; row += 1) {
        var src = atlasBase + row * rowStride;
        var uStart = uBase + row * UV_ROW_BYTES;
        var vStart = vBase + row * UV_ROW_BYTES;
        atlas.copy(planar, uStart, src, src + UV_ROW_BYTES);
        atlas.copy(planar, vStart, src + UV_ROW_BYTES, src + rowStride);
    }
    return planar;
}

module.exports = {
    WIDTH: WIDTH,
    HEIGHT: HEIGHT,
    Y_BYTES: Y_BYTES,
    UV_ROW_BYTES: UV_ROW_BYTES,
    UV_ROWS: UV_ROWS,
    UV_BYTES: UV_BYTES,
    FRAME_BYTES: FRAME_BYTES,
    ATLAS_BYTES: FRAME_BYTES,
    planarToAtlas: planarToAtlas,
    atlasToPlanar: atlasToPlanar
};
