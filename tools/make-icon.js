'use strict';

/* Generate the 140x140 RGBA tile icon used by the MGU app manager. */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 140;
const SAMPLES = 4;
const WHITE = [235, 238, 242];
const CYAN = [80, 205, 255];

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

function insideTriangle(x, y, ax, ay, bx, by, cx, cy) {
    function sign(px, py, qx, qy, rx, ry) {
        return (px - rx) * (qy - ry) - (qx - rx) * (py - ry);
    }
    const d1 = sign(x, y, ax, ay, bx, by);
    const d2 = sign(x, y, bx, by, cx, cy);
    const d3 = sign(x, y, cx, cy, ax, ay);
    const neg = (d1 < 0) || (d2 < 0) || (d3 < 0);
    const pos = (d1 > 0) || (d2 > 0) || (d3 > 0);
    return !(neg && pos);
}

function sample(x, y) {
    if (insideTriangle(x, y, 29, 70, 50, 57, 50, 83)) return WHITE;
    if (insideTriangle(x, y, 111, 70, 90, 57, 90, 83)) return WHITE;
    if (insideRoundedRect(x, y, 70, 70, 15, 28, 8)) return WHITE;
    if (insideRoundedRect(x, y, 53, 62, 7, 5, 3)) return WHITE;
    if (insideRoundedRect(x, y, 87, 62, 7, 5, 3)) return WHITE;
    if (insideRoundedRect(x, y, 50, 70, 6, 2, 2)) return CYAN;
    if (insideRoundedRect(x, y, 90, 70, 6, 2, 2)) return CYAN;
    if (insideRoundedRect(x, y, 70, 68, 8, 14, 4)) return CYAN;
    if (insideRoundedRect(x, y, 70, 90, 5, 3, 2)) return CYAN;
    return null;
}

function generate() {
    const pixels = Buffer.alloc(SIZE * SIZE * 4);
    for (let y = 0; y < SIZE; y += 1) {
        for (let x = 0; x < SIZE; x += 1) {
            let white = 0;
            let cyan = 0;
            for (let sy = 0; sy < SAMPLES; sy += 1) {
                for (let sx = 0; sx < SAMPLES; sx += 1) {
                    const px = x + (sx + 0.5) / SAMPLES;
                    const py = y + (sy + 0.5) / SAMPLES;
                    const color = sample(px, py);
                    if (color === WHITE) white += 1;
                    else if (color === CYAN) cyan += 1;
                }
            }
            const alpha = Math.round(((white + cyan) * 255) / (SAMPLES * SAMPLES));
            if (!alpha) continue;
            const color = cyan > white ? CYAN : WHITE;
            const offset = (y * SIZE + x) * 4;
            pixels[offset] = color[0];
            pixels[offset + 1] = color[1];
            pixels[offset + 2] = color[2];
            pixels[offset + 3] = alpha;
        }
    }
    return encodePng(SIZE, SIZE, pixels);
}

const output = process.argv[2] || path.join(__dirname, '..', 'app', 'package',
    'rhmiData', 'variantGroups', 'Common', 'images', 'sideview_dual_icon.png');
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, generate());
console.log('wrote ' + path.relative(process.cwd(), output));
