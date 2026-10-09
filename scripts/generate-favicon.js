// scripts/generate-favicon.js
// Rebuilds frontend/src/app/favicon.ico — the picture browsers show in the
// tab — from the shop logo already shipped as frontend/public/icon-512.png.
//
// Why a script: the .ico is the one brand file that cannot simply be dropped
// in as a PNG, and the previous copy was left over from the old gold emblem
// while every other icon had moved to the portrait. Deriving it from
// icon-512.png means the tab can never drift from the home-screen icon again.
//
// Frames match the file it replaces — 16, 32, 48 and 256 px — stored as PNG
// inside the .ico container. Windows has accepted PNG frames since Vista, and
// the 16/32 sizes are what a tab strip actually paints.
//
// Run: node scripts/generate-favicon.js
'use strict';

const fs = require('fs');
const path = require('path');

// sharp is a frontend dependency (frontend/package.json). Required by path so
// this script works when run from the repo root with no extra install.
const sharp = require(path.join(__dirname, '..', 'frontend', 'node_modules', 'sharp'));

const SOURCE = path.join(__dirname, '..', 'frontend', 'public', 'icon-512.png');
const TARGET = path.join(__dirname, '..', 'frontend', 'src', 'app', 'favicon.ico');
const SIZES = [16, 32, 48, 256];

// ---------- minimal .ico (ICONDIR) writer ----------
// Layout: a 6-byte header, one 16-byte directory entry per image, then the
// image blobs back to back. Offsets are absolute from the start of the file.
function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved, must be 0
  header.writeUInt16LE(1, 2); // type: 1 = icon (2 would be a cursor)
  header.writeUInt16LE(images.length, 4);

  const entries = [];
  let offset = 6 + images.length * 16;
  for (const image of images) {
    const entry = Buffer.alloc(16);
    // A dimension byte of 0 means 256 — the format cannot store 256 literally.
    entry[0] = image.size >= 256 ? 0 : image.size; // width
    entry[1] = image.size >= 256 ? 0 : image.size; // height
    entry[2] = 0; // palette colours (0 = full colour)
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4);  // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(image.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += image.data.length;
    entries.push(entry);
  }

  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

(async () => {
  if (!fs.existsSync(SOURCE)) {
    console.error('❌ Missing ' + SOURCE + ' — the logo to derive the icon from.');
    process.exit(1);
  }

  const images = [];
  for (const size of SIZES) {
    // ensureAlpha + no palette: Next.js processes every file in app/ and
    // refuses an .ico whose PNG frames are not 8-bit RGBA ("The PNG is not in
    // RGBA format") — a failure that takes the whole dev server down with a
    // 500, so the frame is checked below rather than trusted.
    const data = await sharp(SOURCE)
      .resize(size, size, { fit: 'cover' })
      .ensureAlpha()
      .png({ palette: false, compressionLevel: 9 })
      .toBuffer();

    // PNG signature is 8 bytes, then IHDR: length(4), 'IHDR', width(4),
    // height(4), bit depth(1), colour type(1). Colour type 6 = truecolour
    // with alpha.
    const bitDepth = data[24];
    const colourType = data[25];
    if (bitDepth !== 8 || colourType !== 6) {
      console.error(
        '❌ ' + size + 'px frame is not 8-bit RGBA (bit depth ' + bitDepth +
        ', colour type ' + colourType + ') — Next.js would reject the .ico.'
      );
      process.exit(1);
    }

    images.push({ size, data });
  }

  const ico = buildIco(images);
  fs.writeFileSync(TARGET, ico);
  console.log(
    '✅ Wrote ' + path.relative(process.cwd(), TARGET) +
    ' from icon-512.png — frames: ' + SIZES.join(', ') + ' (' + ico.length + ' bytes)'
  );
})().catch((error) => {
  console.error('❌ ' + error.message);
  process.exit(1);
});
