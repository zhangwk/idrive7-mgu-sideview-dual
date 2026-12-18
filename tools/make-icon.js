'use strict';

/* Generate the 140x140 RGBA tile icon used by the MGU app manager. */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 140;
const SAMPLES = 4;
const TILE = { cx: 70, cy: 70, halfW: 68, halfH: 68, radius: 30 };
const FRAME = { cx: 70, cy: 70, halfW: 42, halfH: 31, radius: 10, width: 4.5 };
const DIVIDER = { cx: 70, cy: 70, halfW: 2.4, halfH: 26.5, radius: 2.4 };
const BACKGROUND = [10, 24, 46];
const WHITE = [245, 250, 255];
const CYAN = [48, 208, 242];

let crcTable = null;

function crc32(buf) {
    let table = crcTable;
    if (!table) {
        table = new Array(256);
        for (let n = 0; n < 256; n += 1) {
            let c = n;
            for (let k = 0; k < 8; k += 1) {
                c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
            }
            table[n] = c >>> 0;
        }
        crcTable = table;
    }
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const name = Buffer.from(type, 'ascii');
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    name.copy(out, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
    return out;
}

function encodePng(width, height, pixels) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const raw = Buffer.alloc(height * (1 + width * 4));
    for (let y = 0; y < height; y += 1) {
        const row = y * (1 + width * 4);
        raw[row] = 0;
        pixels.copy(raw, row + 1, y * width * 4, (y + 1) * width * 4);
    }
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

function insideRoundedRect(x, y, cx, cy, halfW, halfH, radius) {
    const dx = Math.abs(x - cx) - Math.max(0, halfW - radius);
    const dy = Math.abs(y - cy) - Math.max(0, halfH - radius);
    const outside = Math.sqrt(Math.max(dx, 0) * Math.max(dx, 0) +
        Math.max(dy, 0) * Math.max(dy, 0));
    return outside + Math.min(Math.max(dx, dy), 0) <= radius;
}

function sample(x, y) {
    if (!insideRoundedRect(x, y, TILE.cx, TILE.cy, TILE.halfW, TILE.halfH, TILE.radius)) {
        return null;
    }

    if (insideRoundedRect(x, y, DIVIDER.cx, DIVIDER.cy,
        DIVIDER.halfW, DIVIDER.halfH, DIVIDER.radius)) {
        return CYAN;
    }

    const outer = insideRoundedRect(x, y, FRAME.cx, FRAME.cy,
        FRAME.halfW, FRAME.halfH, FRAME.radius);
    const inner = insideRoundedRect(x, y, FRAME.cx, FRAME.cy,
        FRAME.halfW - FRAME.width, FRAME.halfH - FRAME.width,
        Math.max(0, FRAME.radius - FRAME.width));
    if (outer && !inner) return WHITE;

    return BACKGROUND;
}

function generate() {
    const pixels = Buffer.alloc(SIZE * SIZE * 4);
    const samples = SAMPLES * SAMPLES;
    for (let y = 0; y < SIZE; y += 1) {
        for (let x = 0; x < SIZE; x += 1) {
            let red = 0;
            let green = 0;
            let blue = 0;
            let alpha = 0;
            for (let sy = 0; sy < SAMPLES; sy += 1) {
                for (let sx = 0; sx < SAMPLES; sx += 1) {
                    const px = x + (sx + 0.5) / SAMPLES;
                    const py = y + (sy + 0.5) / SAMPLES;
                    const color = sample(px, py);
                    if (!color) continue;
                    red += color[0];
                    green += color[1];
                    blue += color[2];
                    alpha += 1;
                }
            }
            if (!alpha) continue;
            const offset = (y * SIZE + x) * 4;
            pixels[offset] = Math.round(red / alpha);
            pixels[offset + 1] = Math.round(green / alpha);
            pixels[offset + 2] = Math.round(blue / alpha);
            pixels[offset + 3] = Math.round((alpha * 255) / samples);
        }
    }
    return encodePng(SIZE, SIZE, pixels);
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

const output = process.argv[2] || path.join(__dirname, '..', 'app', 'package',
    'rhmiData', 'variantGroups', 'Common', 'images', 'sideview_dual_icon.png');
mkdirp(path.dirname(output));
fs.writeFileSync(output, generate());
console.log('wrote ' + path.relative(process.cwd(), output));
