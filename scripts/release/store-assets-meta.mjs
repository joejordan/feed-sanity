// Shared PNG header helpers and generated store-asset specs used by both
// `scripts/generate-store-assets.mjs` and `scripts/release/check-store-readiness.mjs`.
// Kept strictly zero-dependency so verification runs without Playwright.

import assert from 'node:assert/strict';
import fs from 'node:fs';

export const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Specs for the 9 generated 24-bit opaque PNG store graphics. */
export const GENERATED_STORE_ASSETS = [
  { id: 'edge-logo', rel: 'store/assets/edge-logo-300x300.png', width: 300, height: 300 },
  { id: 'promo-small', rel: 'store/assets/promo-small-440x280.png', width: 440, height: 280 },
  { id: 'promo-marquee', rel: 'store/assets/promo-marquee-1400x560.png', width: 1400, height: 560 },
  {
    id: 'quick-control',
    rel: 'store/assets/screenshots/01-quick-control-center.png',
    width: 1280,
    height: 800,
  },
  {
    id: 'quick-control-safari',
    rel: 'store/assets/screenshots/01-quick-control-center-safari.png',
    width: 1280,
    height: 800,
  },
  {
    id: 'appearance-studio',
    rel: 'store/assets/screenshots/02-live-themes-studio.png',
    width: 1280,
    height: 800,
  },
  {
    id: 'live-scenery',
    rel: 'store/assets/screenshots/03-live-scenery-themes.png',
    width: 1280,
    height: 800,
  },
  {
    id: 'filtering-shields',
    rel: 'store/assets/screenshots/04-filtering-content-shields.png',
    width: 1280,
    height: 800,
  },
  {
    id: 'nerd-stats',
    rel: 'store/assets/screenshots/05-stats-for-nerds.png',
    width: 1280,
    height: 800,
  },
];

/** Parses the IHDR fields from the leading >= 29 bytes of a PNG buffer. */
export function parsePngHeader(buf, label = 'PNG buffer') {
  assert.ok(buf.length >= 29, `Truncated PNG: ${label}`);
  assert.ok(buf.subarray(0, 8).equals(PNG_SIGNATURE), `Invalid PNG signature: ${label}`);
  assert.equal(buf.readUInt32BE(8), 13, `Invalid IHDR length: ${label}`);
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR', `Missing IHDR chunk: ${label}`);
  const interlace = buf[28];
  assert.equal(interlace, 0, `Unsupported interlaced PNG (interlace=${interlace}): ${label}`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25],
    interlace,
  };
}

/** Reads only the first 29 bytes of a PNG file and returns its IHDR metadata. */
export function readPngHeader(filePath) {
  assert.ok(fs.existsSync(filePath), `Missing expected PNG asset: ${filePath}`);
  const headerBuf = Buffer.alloc(29);
  const fd = fs.openSync(filePath, 'r');
  try {
    const bytesRead = fs.readSync(fd, headerBuf, 0, 29, 0);
    return parsePngHeader(headerBuf.subarray(0, bytesRead), filePath);
  } finally {
    fs.closeSync(fd);
  }
}
