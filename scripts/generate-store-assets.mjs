// Generates 24-bit opaque (zero-alpha) PNG store graphics for Chrome Web Store,
// Firefox Add-ons (AMO), Microsoft Edge Add-ons, Apple App Store (Safari), and
// Opera Add-ons using Playwright's bundled Chromium (zero extra npm dependencies).
//
// Usage:
//   node scripts/generate-store-assets.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { chromium } from '@playwright/test';
import {
  GENERATED_STORE_ASSETS,
  PNG_SIGNATURE,
  parsePngHeader,
} from './release/store-assets-meta.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCREENSHOTS_DIR = path.join(ROOT_DIR, 'store', 'assets', 'screenshots');

function pngChunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  const crc = zlib.crc32(out.subarray(4, 8 + data.length));
  out.writeUInt32BE(crc >>> 0, 8 + data.length);
  return out;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) {
    return a;
  }
  return pb <= pc ? b : c;
}

/**
 * Converts an 8-bit RGBA or RGB PNG buffer into a 24-bit opaque RGB PNG (colorType 2).
 * Chrome Web Store and Apple App Store reject screenshots/tiles that carry an alpha channel.
 */
function stripPngAlphaToRgb24(pngBuffer) {
  const { width, height, bitDepth, colorType } = parsePngHeader(pngBuffer);
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }
  if (colorType === 2) {
    return pngBuffer;
  }

  const idatParts = [];
  let offset = 8;
  let sawIend = false;
  while (offset < pngBuffer.length) {
    if (offset + 12 > pngBuffer.length) {
      throw new Error('Truncated PNG chunk header');
    }
    const len = pngBuffer.readUInt32BE(offset);
    if (offset + 12 + len > pngBuffer.length) {
      throw new Error('Truncated PNG chunk payload');
    }
    const type = pngBuffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = pngBuffer.subarray(offset + 8, offset + 8 + len);
    offset += 12 + len;
    if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }
  if (!sawIend || idatParts.length === 0) {
    throw new Error('Malformed PNG: missing IDAT or IEND chunk');
  }

  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const bpp = 4;
  const inStride = width * bpp;
  if (raw.length !== (inStride + 1) * height) {
    throw new Error(
      `Malformed PNG: expected ${(inStride + 1) * height} inflated bytes, got ${raw.length}`,
    );
  }
  const outStride = width * 3;
  const outRows = Buffer.allocUnsafe((outStride + 1) * height);
  let prevRow = new Uint8Array(inStride);
  let currRow = new Uint8Array(inStride);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (inStride + 1);
    const filter = raw[rowStart];

    for (let x = 0; x < inStride; x++) {
      const sample = raw[rowStart + 1 + x];
      const left = x >= bpp ? currRow[x - bpp] : 0;
      const up = prevRow[x];
      const upLeft = x >= bpp ? prevRow[x - bpp] : 0;

      let recon = sample;
      if (filter === 1) {
        recon = (sample + left) & 0xff;
      } else if (filter === 2) {
        recon = (sample + up) & 0xff;
      } else if (filter === 3) {
        recon = (sample + ((left + up) >>> 1)) & 0xff;
      } else if (filter === 4) {
        recon = (sample + paethPredictor(left, up, upLeft)) & 0xff;
      } else if (filter !== 0) {
        throw new Error(`Unsupported PNG filter type ${filter}`);
      }
      currRow[x] = recon;
    }

    const outOffset = y * (outStride + 1);
    // Use Sub filter (type 1) on RGB scanlines for compact, lossless PNGs.
    outRows[outOffset] = 1;
    let prevR = 0;
    let prevG = 0;
    let prevB = 0;
    for (let px = 0; px < width; px++) {
      const r = currRow[px * 4];
      const g = currRow[px * 4 + 1];
      const b = currRow[px * 4 + 2];
      outRows[outOffset + 1 + px * 3] = (r - prevR) & 0xff;
      outRows[outOffset + 1 + px * 3 + 1] = (g - prevG) & 0xff;
      outRows[outOffset + 1 + px * 3 + 2] = (b - prevB) & 0xff;
      prevR = r;
      prevG = g;
      prevB = b;
    }

    const swap = prevRow;
    prevRow = currRow;
    currRow = swap;
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: Truecolor RGB (no alpha)

  const idat = zlib.deflateSync(outRows, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function dataUri(relPath, mime) {
  const bytes = fs.readFileSync(path.join(ROOT_DIR, relPath));
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

const FONT_WOFF2 = dataUri('src/ui/onboarding/quicksand-variable.woff2', 'font/woff2');
const ICON_SQUARE = dataUri('assets/safari/ios-app-icon-1024.png', 'image/png');
const SHOT_APPEARANCE = dataUri('docs/assets/screenshot-appearance-studio.png', 'image/png');
const SHOT_FILTERING = dataUri('docs/assets/screenshot-filtering-shields.png', 'image/png');
const SHOT_NERD_STATS = dataUri('docs/assets/screenshot-nerd-stats.png', 'image/png');
const SHOT_POPUP_FB = dataUri('docs/assets/screenshot-quick-control-facebook.png', 'image/png');
const SHOT_POPUP_HN = dataUri('docs/assets/screenshot-quick-control-hackernews.png', 'image/png');
const SHOT_EVENT_HORIZON = dataUri('docs/assets/screenshot-scene-event-horizon.png', 'image/png');
const SHOT_CORAL_LAGOON = dataUri('docs/assets/screenshot-scene-coral-lagoon.png', 'image/png');
const SHOT_RAINFOREST = dataUri('docs/assets/screenshot-scene-rainforest-canopy.png', 'image/png');
const SHOT_CHRISTMAS = dataUri('docs/assets/screenshot-scene-christmas-eve.png', 'image/png');

const BASE_STYLES = `
@font-face {
  font-family: "Quicksand";
  font-weight: 400 700;
  src: url("${FONT_WOFF2}") format("woff2");
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #070b1f;
  color: #fffcee;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}
.sky {
  position: relative;
  width: 100%;
  height: 100%;
  background:
    radial-gradient(ellipse 68% 58% at 50% 0%, rgba(255, 231, 174, 0.14), rgba(91, 233, 224, 0.06) 42%, transparent 74%),
    radial-gradient(ellipse 55% 45% at 88% 100%, rgba(34, 174, 234, 0.16), transparent 72%),
    linear-gradient(180deg, #070b1f 0%, #0d1838 56%, #132c56 100%);
}
.stars {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image:
    radial-gradient(1.5px 1.5px at 7% 14%, rgba(221, 246, 255, 0.55), transparent),
    radial-gradient(1.2px 1.2px at 18% 32%, rgba(221, 246, 255, 0.35), transparent),
    radial-gradient(1.8px 1.8px at 29% 9%, rgba(255, 236, 179, 0.48), transparent),
    radial-gradient(1.1px 1.1px at 42% 24%, rgba(221, 246, 255, 0.38), transparent),
    radial-gradient(1.4px 1.4px at 59% 11%, rgba(221, 246, 255, 0.45), transparent),
    radial-gradient(1.6px 1.6px at 74% 18%, rgba(185, 255, 241, 0.45), transparent),
    radial-gradient(1.3px 1.3px at 86% 8%, rgba(221, 246, 255, 0.5), transparent),
    radial-gradient(1.2px 1.2px at 93% 29%, rgba(255, 236, 179, 0.4), transparent),
    radial-gradient(1.2px 1.2px at 11% 78%, rgba(185, 255, 241, 0.3), transparent),
    radial-gradient(1.5px 1.5px at 91% 82%, rgba(221, 246, 255, 0.35), transparent);
}
.brand-font {
  font-family: "Quicksand", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
}
.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.11em;
  text-transform: uppercase;
  color: #5be9e0;
  margin-bottom: 8px;
}
.eyebrow-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ffdc98;
  box-shadow: 0 0 10px rgba(255, 220, 152, 0.75);
}
.screen-header {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
}
.screen-title {
  font-size: 31px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.15;
  color: #fffcee;
  margin-bottom: 5px;
}
.screen-sub {
  font-size: 15.5px;
  color: #b5c7e3;
  line-height: 1.35;
}
.brand-lockup {
  display: flex;
  align-items: center;
}
.brand-icon {
  flex: none;
  border: 1px solid rgba(255, 255, 255, 0.2);
}
.brand-title {
  font-weight: 500;
  color: #dbeafe;
  line-height: 1.05;
}
.brand-title strong {
  font-weight: 700;
  color: #fffcee;
}
.brand-tagline {
  color: #ffdc98;
}
.pill {
  display: inline-flex;
  align-items: center;
  padding: 5px 12px;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 600;
  color: #dbeafe;
  background: rgba(14, 26, 61, 0.72);
  border: 1px solid rgba(91, 233, 224, 0.28);
}
.pill.gold {
  color: #fff3cf;
  border-color: rgba(255, 220, 152, 0.34);
  background: rgba(255, 220, 152, 0.1);
}
`;

function wrapDoc(bodyHtml, extraCss = '') {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><style>${BASE_STYLES}${extraCss}</style></head><body>${bodyHtml}</body></html>`;
}

function brandLockupHtml({ iconSize, titleTag = 'div' }) {
  return `<div class="brand-lockup">
    <img src="${ICON_SQUARE}" alt="" width="${iconSize}" height="${iconSize}" class="brand-icon">
    <div>
      <${titleTag} class="brand-font brand-title">Feed <strong>Sanity</strong></${titleTag}>
      <p class="brand-tagline">Your feed, minus the noise.</p>
    </div>
  </div>`;
}

function framedWindowScreenshot({ eyebrow, title, subtitle, imageSrc }) {
  return wrapDoc(
    `<div class="sky screen-layout">
      <div class="stars"></div>
      <header class="screen-header">
        <div class="header-copy">
          <div class="eyebrow"><span class="eyebrow-dot"></span>${eyebrow}</div>
          <h1 class="brand-font screen-title">${title}</h1>
          <p class="screen-sub">${subtitle}</p>
        </div>
        <div class="header-brand">
          <img src="${ICON_SQUARE}" alt="" width="40" height="40" class="brand-icon-sm">
          <span class="brand-font brand-name-sm">Feed <strong>Sanity</strong></span>
        </div>
      </header>
      <div class="frame-stage">
        <div class="window-frame">
          <img src="${imageSrc}" alt="" class="window-shot">
        </div>
      </div>
    </div>`,
    `
    .screen-layout {
      display: flex;
      flex-direction: column;
      padding: 28px 44px 30px;
      gap: 18px;
    }
    .header-brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 7px 14px 7px 8px;
      border-radius: 14px;
      background: rgba(7, 11, 31, 0.56);
      border: 1px solid rgba(159, 179, 209, 0.22);
      flex: none;
    }
    .brand-icon-sm {
      border-radius: 9px;
      display: block;
    }
    .brand-name-sm {
      font-size: 17px;
      font-weight: 500;
      color: #dbeafe;
      letter-spacing: -0.01em;
    }
    .brand-name-sm strong {
      font-weight: 700;
      color: #fffcee;
    }
    .frame-stage {
      position: relative;
      z-index: 2;
      flex: 1;
      min-height: 0;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .window-frame {
      height: 100%;
      max-width: 100%;
      border-radius: 16px;
      overflow: hidden;
      border: 1px solid rgba(159, 179, 209, 0.28);
      box-shadow:
        0 26px 64px rgba(2, 6, 20, 0.65),
        0 0 0 1px rgba(91, 233, 224, 0.14);
      background: #0d1326;
      display: flex;
    }
    .window-shot {
      height: 100%;
      width: auto;
      display: block;
    }
    `,
  );
}

function quickControlScreenshot({ safariClean }) {
  // In the Safari App Store build, the "Keep Feed Sanity Alive" support pill is
  // compiled out via APP_STORE_BUILD. Mask that exact button area cleanly for
  // the App Store screenshot so it matches the shipped Safari UI.
  const safariMaskCss = safariClean
    ? `
    .popup-card::after {
      content: "";
      position: absolute;
      top: 2px;
      right: 4px;
      width: 156px;
      height: 34px;
      background: #0c1633;
    }`
    : '';

  return wrapDoc(
    `<div class="sky qc-layout">
      <div class="stars"></div>
      <section class="qc-copy">
        ${brandLockupHtml({ iconSize: 54 })}

        <div class="eyebrow"><span class="eyebrow-dot"></span>Quick Control Center</div>
        <h1 class="brand-font qc-title">One toolbar menu for every feed</h1>
        <p class="qc-desc">
          Quiet Facebook, X, YouTube, Hacker News, Truth Social, and more — all locally in your browser.
        </p>

        <div class="feature-list">
          <div class="feature-item">
            <div class="feature-kicker">Clean · Calm · Focus</div>
            <div class="feature-text">Three additive starter modes strip ads, Reels, Shorts, and sidebars in one click.</div>
          </div>
          <div class="feature-item">
            <div class="feature-kicker">One-line Quick Mute</div>
            <div class="feature-text">Mute keywords, @handles, domains, or topics with instant Undo.</div>
          </div>
          <div class="feature-item">
            <div class="feature-kicker">Live Theme Switcher</div>
            <div class="feature-text">Swap Color Themes or animated Live Themes without reloading the tab.</div>
          </div>
        </div>

        <div class="qc-pills">
          <span class="pill gold">100% Local</span>
          <span class="pill">No Account</span>
          <span class="pill">Open Source</span>
        </div>
      </section>

      <section class="qc-stage">
        <div class="popup-col">
          <div class="popup-card primary">
            <img src="${SHOT_POPUP_FB}" alt="" class="popup-img">
          </div>
          <span class="popup-label">Facebook quick controls</span>
        </div>
        <div class="popup-col offset">
          <div class="popup-card secondary">
            <img src="${SHOT_POPUP_HN}" alt="" class="popup-img">
          </div>
          <span class="popup-label">Hacker News quick controls</span>
        </div>
      </section>
    </div>`,
    `
    .qc-layout {
      display: grid;
      grid-template-columns: 472px 1fr;
      align-items: center;
      gap: 32px;
      padding: 40px 48px;
    }
    .qc-copy {
      position: relative;
      z-index: 2;
      display: flex;
      flex-direction: column;
    }
    .brand-lockup {
      gap: 14px;
      margin-bottom: 28px;
    }
    .brand-icon {
      border-radius: 13px;
      box-shadow: 0 10px 26px rgba(0, 0, 0, 0.42);
    }
    .brand-title { font-size: 24px; }
    .brand-tagline { font-size: 13.5px; margin-top: 3px; }
    .qc-title {
      font-size: 40px;
      font-weight: 700;
      letter-spacing: -0.025em;
      line-height: 1.1;
      color: #fffcee;
      margin-bottom: 14px;
    }
    .qc-desc {
      font-size: 16px;
      color: #b8cae6;
      line-height: 1.5;
      margin-bottom: 24px;
    }
    .feature-list {
      display: flex;
      flex-direction: column;
      gap: 12px;
      margin-bottom: 24px;
    }
    .feature-item {
      padding: 12px 15px;
      border-radius: 12px;
      background: rgba(11, 21, 50, 0.72);
      border: 1px solid rgba(159, 179, 209, 0.18);
    }
    .feature-kicker {
      font-size: 13.5px;
      font-weight: 700;
      color: #5be9e0;
      margin-bottom: 3px;
    }
    .feature-text {
      font-size: 13.5px;
      color: #d6e2f5;
      line-height: 1.4;
    }
    .qc-pills {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .qc-stage {
      position: relative;
      z-index: 2;
      display: flex;
      justify-content: center;
      align-items: center;
      gap: 24px;
      height: 100%;
    }
    .popup-col {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
    }
    .popup-col.offset { margin-top: 22px; }
    .popup-card {
      position: relative;
      width: 340px;
      border-radius: 18px;
      overflow: hidden;
      background: #0f162c;
      border: 1px solid rgba(91, 233, 224, 0.3);
      box-shadow:
        0 26px 56px rgba(2, 6, 20, 0.68),
        0 0 0 1px rgba(255, 255, 255, 0.06);
    }
    .popup-card.secondary { border-color: rgba(159, 179, 209, 0.24); }
    .popup-img { width: 100%; height: auto; display: block; }
    .popup-label { font-size: 12.5px; font-weight: 600; color: #9fb3d1; }
    ${safariMaskCss}
    `,
  );
}

function liveSceneryScreenshot() {
  const scenes = [
    { img: SHOT_EVENT_HORIZON, name: 'Event Horizon', tag: 'WebGL Shader' },
    { img: SHOT_CORAL_LAGOON, name: 'Coral Lagoon', tag: 'Water Caustics' },
    { img: SHOT_RAINFOREST, name: 'Rainforest Canopy', tag: 'Sunbeams & Fireflies' },
    { img: SHOT_CHRISTMAS, name: 'Christmas Eve', tag: 'Parallax Snowfall' },
  ];
  const cards = scenes
    .map(
      (scene) => `
      <figure class="scene-card">
        <img src="${scene.img}" alt="" class="scene-img">
        <figcaption class="scene-badge">
          <span class="scene-name">${scene.name}</span>
          <span class="scene-tag">${scene.tag}</span>
        </figcaption>
      </figure>`,
    )
    .join('');

  return wrapDoc(
    `<div class="sky scenes-layout">
      <div class="stars"></div>
      <header class="screen-header">
        <div>
          <div class="eyebrow"><span class="eyebrow-dot"></span>13 Built-In Live Themes</div>
          <h1 class="brand-font screen-title">Animated WebGL &amp; Canvas Scenes, Ready Out of the Box</h1>
          <p class="screen-sub">Interactive backdrops, surface finishes, and click effects with Calm motion mode and automatic background-tab pausing.</p>
        </div>
      </header>
      <div class="scenes-grid">${cards}</div>
    </div>`,
    `
    .scenes-layout {
      display: flex;
      flex-direction: column;
      padding: 26px 42px 30px;
      gap: 18px;
    }
    .scenes-grid {
      position: relative;
      z-index: 2;
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: 1fr 1fr;
      grid-template-rows: 1fr 1fr;
      gap: 16px;
    }
    .scene-card {
      position: relative;
      display: flex;
      flex-direction: column;
      border-radius: 15px;
      overflow: hidden;
      border: 1px solid rgba(159, 179, 209, 0.28);
      box-shadow: 0 18px 42px rgba(2, 6, 20, 0.58);
      background: #091024;
    }
    .scene-img {
      flex: 1;
      min-height: 0;
      width: 100%;
      object-fit: cover;
      object-position: center top;
      display: block;
    }
    .scene-badge {
      flex: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 14px;
      background: rgba(8, 13, 30, 0.96);
      border-top: 1px solid rgba(159, 179, 209, 0.16);
    }
    .scene-name { font-size: 13.5px; font-weight: 700; color: #fffcee; }
    .scene-tag { font-size: 12px; font-weight: 600; color: #5be9e0; }
    `,
  );
}

function smallPromoTile() {
  return wrapDoc(
    `<div class="sky promo-sm">
      <div class="stars"></div>
      <div class="promo-sm-inner">
        ${brandLockupHtml({ iconSize: 68, titleTag: 'h1' })}
        <p class="promo-sub">Hide ads &amp; clutter, control videos, and apply live themes across your feeds.</p>
        <div class="promo-pills">
          <span class="pill">Clean · Calm · Focus</span>
          <span class="pill">Live Themes</span>
          <span class="pill gold">100% Local</span>
        </div>
      </div>
    </div>`,
    `
    .promo-sm {
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px 26px;
    }
    .promo-sm-inner {
      position: relative;
      z-index: 2;
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .brand-lockup { gap: 16px; }
    .brand-icon {
      border-radius: 16px;
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.45);
    }
    .brand-title { font-size: 32px; letter-spacing: -0.02em; }
    .brand-tagline { font-size: 14.5px; font-weight: 600; margin-top: 5px; }
    .promo-sub { font-size: 14px; color: #c2d4ed; line-height: 1.45; }
    .promo-pills { display: flex; gap: 7px; flex-wrap: wrap; }
    .promo-pills .pill { font-size: 11.5px; padding: 4px 10px; }
    `,
  );
}

function marqueePromoTile() {
  return wrapDoc(
    `<div class="sky marquee">
      <div class="stars"></div>
      <section class="mq-left">
        ${brandLockupHtml({ iconSize: 76, titleTag: 'h1' })}
        <p class="mq-desc">
          Filter noisy feeds, control video playback, and restyle your sites with Color or Live Themes — all locally with zero tracking.
        </p>
        <div class="mq-pills">
          <span class="pill">Clean · Calm · Focus</span>
          <span class="pill">13 Live Themes</span>
          <span class="pill">Content Shields</span>
          <span class="pill gold">100% Local · Open Source</span>
        </div>
      </section>
      <section class="mq-right">
        <div class="mq-card back">
          <img src="${SHOT_APPEARANCE}" alt="">
        </div>
        <div class="mq-card front">
          <img src="${SHOT_EVENT_HORIZON}" alt="">
        </div>
      </section>
    </div>`,
    `
    .marquee {
      display: grid;
      grid-template-columns: 560px 1fr;
      align-items: center;
      gap: 36px;
      padding: 44px 56px;
    }
    .mq-left {
      position: relative;
      z-index: 2;
      display: flex;
      flex-direction: column;
      gap: 22px;
    }
    .brand-lockup { gap: 18px; }
    .brand-icon {
      border-radius: 18px;
      box-shadow: 0 16px 36px rgba(0, 0, 0, 0.48);
    }
    .brand-title { font-size: 46px; letter-spacing: -0.025em; }
    .brand-tagline { font-size: 19px; font-weight: 600; margin-top: 6px; }
    .mq-desc { font-size: 17.5px; color: #c2d4ed; line-height: 1.5; }
    .mq-pills { display: flex; gap: 9px; flex-wrap: wrap; }
    .mq-right { position: relative; z-index: 2; height: 100%; }
    .mq-card {
      position: absolute;
      border-radius: 16px;
      overflow: hidden;
      border: 1px solid rgba(159, 179, 209, 0.3);
      box-shadow: 0 26px 60px rgba(2, 6, 20, 0.68);
      background: #0b1224;
    }
    .mq-card img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .mq-card.back { top: 0; right: 0; width: 610px; height: 396px; }
    .mq-card.front {
      left: 0;
      bottom: 0;
      width: 390px;
      height: 254px;
      border-color: rgba(91, 233, 224, 0.44);
      box-shadow:
        0 24px 54px rgba(2, 6, 20, 0.78),
        0 0 0 1px rgba(255, 220, 152, 0.18);
    }
    `,
  );
}

function edgeLogo300() {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><style>*{margin:0;padding:0;}html,body{width:300px;height:300px;overflow:hidden;background:#070b1f;}</style></head><body><img src="${ICON_SQUARE}" alt="" width="300" height="300" style="display:block;"></body></html>`;
}

const RENDERERS = {
  'edge-logo': edgeLogo300,
  'promo-small': smallPromoTile,
  'promo-marquee': marqueePromoTile,
  'quick-control': () => quickControlScreenshot({ safariClean: false }),
  'quick-control-safari': () => quickControlScreenshot({ safariClean: true }),
  'appearance-studio': () =>
    framedWindowScreenshot({
      eyebrow: 'Appearance Studio',
      title: '23 Color Themes & 13 Live Animated Scenes',
      subtitle:
        'Restyle every supported site with static palettes or live scenes, surface finishes, and click effects.',
      imageSrc: SHOT_APPEARANCE,
    }),
  'live-scenery': liveSceneryScreenshot,
  'filtering-shields': () =>
    framedWindowScreenshot({
      eyebrow: 'Filtering & Content Shields',
      title: 'Block Ads, Clutter & Reply Spam on Your Terms',
      subtitle:
        'Tune Feed Posts and Replies separately, pick a preset, or build custom rules with live previews.',
      imageSrc: SHOT_FILTERING,
    }),
  'nerd-stats': () =>
    framedWindowScreenshot({
      eyebrow: '100% Local · Zero Analytics',
      title: 'Stats for Nerds & Platform Noise Leaderboard',
      subtitle:
        'Track lifetime noise hidden, signal purity, and scroll mileage — stored exclusively on your device.',
      imageSrc: SHOT_NERD_STATS,
    }),
};

async function main() {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    for (const asset of GENERATED_STORE_ASSETS) {
      const render = RENDERERS[asset.id];
      if (!render) {
        throw new Error(`Missing renderer for store asset "${asset.id}"`);
      }
      await page.setViewportSize({ width: asset.width, height: asset.height });
      await page.setContent(render(), { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      const rgbaPng = await page.screenshot({ type: 'png', omitBackground: false });
      const rgb24Png = stripPngAlphaToRgb24(rgbaPng);
      const outPath = path.join(ROOT_DIR, asset.rel);
      fs.writeFileSync(outPath, rgb24Png);
      console.log(
        `Generated ${asset.rel} (${asset.width}x${asset.height}, ${rgb24Png.length} bytes)`,
      );
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
