// One-off script: generates PWA app icons (frontend/public/icon-192.png,
// icon-512.png and apple-touch-icon.png) using only Node built-ins (zlib).
// Run: node scripts/generate-icons.js
// Design: rounded dark-navy square with a gold barber-pole stripe band.
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// ---------- minimal PNG encoder ----------
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- drawing ----------
// Barber-pole stripe band: width fraction of the icon.
function buildIcon(size) {
  const px = Buffer.alloc(size * size * 4);
  const bg = [26, 26, 46];        // #1a1a2e (theme color)
  const gold = [178, 141, 72];    // #b28d48 (accent gold)
  const white = [245, 245, 245];
  const stripeW = size * 0.16;    // stripe thickness
  const bandTop = size * 0.30;    // band start
  const bandH = size * 0.40;      // band height
  const radius = size * 0.22;     // rounded-corner radius
  const center = size / 2;

  const setPx = (x, y, rgb) => {
    const i = (y * size + x) * 4;
    px[i] = rgb[0];
    px[i + 1] = rgb[1];
    px[i + 2] = rgb[2];
    px[i + 3] = 255;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // rounded-rect mask
      const dx = Math.max(Math.abs(x - center) - (center - radius), 0);
      const dy = Math.max(Math.abs(y - center) - (center - radius), 0);
      const inside = Math.hypot(dx, dy) <= radius;
      if (!inside) continue; // transparent corner (alpha stays 0)

      // in-band? draw diagonal stripes
      if (y >= bandTop && y < bandTop + bandH) {
        let t = (x - y) % (stripeW * 2);
        if (t < 0) t += stripeW * 2;
        setPx(x, y, t < stripeW ? gold : white);
      } else {
        setPx(x, y, bg);
      }
    }
  }
  return encodePng(size, size, px);
}

const outDir = path.join(__dirname, '..', 'frontend', 'public');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon-192.png'), buildIcon(192));
fs.writeFileSync(path.join(outDir, 'icon-512.png'), buildIcon(512));
fs.writeFileSync(path.join(outDir, 'apple-touch-icon.png'), buildIcon(180)); // iOS home-screen icon (iOS rounds it itself)
console.log('✅ Wrote frontend/public/icon-192.png, icon-512.png and apple-touch-icon.png');
