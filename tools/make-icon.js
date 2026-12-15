'use strict';
// Draws Emanate's icons: the app icon (a dark rounded tile with rings running
// out of a point of light), the same drawing larger as the logo on the
// project's page, and the small tray icons, one for background mode off and
// one for on. No image tools are needed: the pictures are worked out here,
// pixel by pixel, and written as PNG files, plus an ICO for Windows. The tray
// pictures come in two forms: coloured, and plain black for the macOS menu bar.
//   node tools/make-icon.js

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const BUILD = path.join(__dirname, '..', 'build');
const DOCS = path.join(__dirname, '..', 'docs');
// The tray icons ship inside the app, so they live with its code.
const TRAY = path.join(__dirname, '..', 'src', 'desktop', 'tray');
const SS = 4; // samples per pixel edge, for smooth edges

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const mix = (a, b, t) => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * clamp01(t));

// Paints `src` over `dst`; both are [r, g, b, alpha] with alpha from 0 to 1.
function over(dst, src) {
  const out = dst.slice();
  out[3] = src[3] + dst[3] * (1 - src[3]);
  if (out[3] <= 0) return [0, 0, 0, 0];
  for (let i = 0; i < 3; i++) out[i] = (src[i] * src[3] + dst[i] * dst[3] * (1 - src[3])) / out[3];
  return out;
}

// How far a point is outside a rounded square that fills the picture.
function outside(x, y, size, radius) {
  const half = size / 2;
  const qx = Math.abs(x - half) - half + radius;
  const qy = Math.abs(y - half) - half + radius;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

function render(size, sample) {
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = sample(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS);
          r += c[0] * c[3];
          g += c[1] * c[3];
          b += c[2] * c[3];
          a += c[3];
        }
      }
      const i = (y * size + x) * 4;
      if (a > 0) {
        px[i] = Math.round(r / a);
        px[i + 1] = Math.round(g / a);
        px[i + 2] = Math.round(b / a);
        px[i + 3] = Math.round((255 * a) / (SS * SS));
      }
    }
  }
  return px;
}

const EMBER = [255, 210, 140];
const CORAL = [255, 112, 90];

// The app icon, drawn at 256 and scaled to any size.
function appIcon(size) {
  const s = size / 256;
  const radius = 58 * s;
  const cx = 128 * s;
  const cy = 128 * s;
  const dot = 16 * s;
  const rings = [
    [40, 9, 1],
    [64, 7.5, 0.9],
    [86, 5.5, 0.68],
    [106, 3.5, 0.42],
  ].map(([r, w, a]) => [r * s, w * s, a]);
  return (x, y) => {
    const edge = outside(x, y, size, radius);
    if (edge > 0) return [0, 0, 0, 0];
    let c = [...mix([42, 38, 47], [19, 18, 22], y / size), 1];
    if (edge > -1.6 * s) c = over(c, [96, 92, 104, 0.55]); // a hairline of light round the tile
    const r = Math.hypot(x - cx, y - cy);
    for (const [ring, width, alpha] of rings) {
      const band = Math.abs(r - ring) - width / 2;
      if (band <= 0) c = over(c, [...mix(CORAL, EMBER, 1 - (r - dot) / (rings[rings.length - 1][0] - dot)), alpha]);
      else if (band <= width * 1.5) c = over(c, [...CORAL, alpha * 0.1]); // a soft glow around each ring
    }
    if (r <= dot) c = over(c, [...EMBER, 1]);
    else if (r <= dot + 3 * s) c = over(c, [...EMBER, 0.22]);
    return c;
  };
}

// The tray icons: the same rings as a small, plain glyph with a dark edge, so
// they read on a light taskbar or a dark one.
function trayIcon(size, lit) {
  const s = size / 16;
  const cx = 5 * s;
  const cy = 10.5 * s;
  const ink = lit ? CORAL : [214, 209, 220];
  const shape = [[1.7 * s, 0], [4.3 * s, 1.3 * s], [7.3 * s, 1.1 * s]];
  const edgeOf = (r) => shape.some(([ring, width]) => Math.abs(r - ring) <= width / 2 + 0.9 * s);
  const inkAt = (r) => shape.some(([ring, width]) => Math.abs(r - ring) <= width / 2);
  return (x, y) => {
    const r = Math.hypot(x - cx, y - cy);
    if (inkAt(r)) return [ink[0], ink[1], ink[2], 1];
    if (edgeOf(r)) return [26, 24, 30, 1];
    return [0, 0, 0, 0];
  };
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// The same glyph for the macOS menu bar, which recolours a plain black
// picture to suit a light bar or a dark one. Background mode off is the same
// rings, fainter.
function trayTemplate(size, lit) {
  const s = size / 16;
  const cx = 5 * s;
  const cy = 10.5 * s;
  const shape = [[1.7 * s, 0], [4.3 * s, 1.3 * s], [7.3 * s, 1.1 * s]];
  return (x, y) => {
    const r = Math.hypot(x - cx, y - cy);
    const ink = shape.some(([ring, width]) => Math.abs(r - ring) <= width / 2);
    return ink ? [0, 0, 0, lit ? 1 : 0.42] : [0, 0, 0, 0];
  };
}

function png(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per channel
  header[9] = 6; // RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// An ICO file holding PNG pictures: every size Windows may ask for.
function ico(sizes, drawFor) {
  const pictures = sizes.map((size) => png(size, size, render(size, drawFor(size))));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2); // an icon file
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, i) => {
    const entry = 6 + 16 * i;
    header[entry] = size === 256 ? 0 : size;
    header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(pictures[i].length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += pictures[i].length;
  });
  return Buffer.concat([header, ...pictures]);
}

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  console.log(`  ${path.relative(path.join(__dirname, '..'), file)}  (${data.length} bytes)`);
}

console.log('Drawing the icons');
write(path.join(BUILD, 'icon.png'), png(1024, 1024, render(1024, appIcon(1024)))); // the size macOS asks for; Linux uses the same picture
write(path.join(BUILD, 'icon.ico'), ico([16, 24, 32, 48, 64, 128, 256], appIcon));
write(path.join(DOCS, 'logo.png'), png(512, 512, render(512, appIcon(512)))); // the logo on the project's page
// The ending of the name of a picture with four times the pixels, for screens that draw two to a pixel step.
const TWICE = '@2x';
for (const [name, lit] of [['off', false], ['on', true]]) {
  for (const [ending, draw] of [['', trayIcon], ['Template', trayTemplate]]) {
    write(path.join(TRAY, `${name}${ending}.png`), png(16, 16, render(16, draw(16, lit))));
    write(path.join(TRAY, `${name}${ending}${TWICE}.png`), png(32, 32, render(32, draw(32, lit))));
  }
}
