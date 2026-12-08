// Sweets for the Penny Candy backdrop, each painted once into a small square
// sprite and then stamped wherever the scene wants one: a spiral lollipop, a
// peppermint pinwheel, a wrapped bonbon, a sugared gumdrop, a jelly bean and
// the gumball that fills the pile.

import type { Layer } from './canvas';
import type { Rgb } from './palette';
import type { CandyLook } from './penny-candy-look';
import { GOLDEN_ANGLE, TAU } from '../digital-rain/math';
import { createLayer, releaseLayer } from './canvas';
import { mixRgb, rgbCss, WHITE } from './palette';
import { SWEET_TONES } from './penny-candy-look';

export const SWEET_KINDS = ['lollipop', 'peppermint', 'bonbon', 'gumdrop', 'bean'] as const;
export type SweetKind = (typeof SWEET_KINDS)[number];
const SPRITE_KINDS = [...SWEET_KINDS, 'gumball'] as const;
export type SpriteKind = (typeof SPRITE_KINDS)[number];

/** Where each kind's sprites start in the flat sprite table. */
const KIND_SLOT = Object.fromEntries(
  SPRITE_KINDS.map((kind, index) => [kind, index * SWEET_TONES]),
) as Record<SpriteKind, number>;

/** Sprite edge in backing pixels. Sweets are drawn up to about 90 CSS px across, so this stays crisp. */
const SPRITE_SIZE = 128;
/** Share of the sprite a round sweet fills, leaving room for its shadow. */
export const DISC_SHARE = 0.4;

/** Turns on the soft shadow under whatever is filled or stroked next. */
function castShadow(g: CanvasRenderingContext2D, look: CandyLook): void {
  g.shadowColor = rgbCss(look.shadow, look.light ? 0.24 : 0.5);
  g.shadowBlur = SPRITE_SIZE * 0.06;
  g.shadowOffsetY = SPRITE_SIZE * 0.035;
}

function dropShadow(g: CanvasRenderingContext2D): void {
  g.shadowColor = 'transparent';
  g.shadowBlur = 0;
  g.shadowOffsetY = 0;
}

/** A wet highlight on the upper left of whatever the current clip holds. */
function gloss(g: CanvasRenderingContext2D, cx: number, cy: number, radius: number): void {
  const shine = g.createRadialGradient(
    cx - radius * 0.38,
    cy - radius * 0.44,
    0,
    cx - radius * 0.38,
    cy - radius * 0.44,
    radius * 0.95,
  );
  shine.addColorStop(0, rgbCss(WHITE, 0.72));
  shine.addColorStop(0.3, rgbCss(WHITE, 0.26));
  shine.addColorStop(1, rgbCss(WHITE, 0));
  g.fillStyle = shine;
  g.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
}

/**
 * A disc of alternating wedges that curl as they run out from the centre: a
 * tight curl makes a lollipop spiral, a loose one a peppermint.
 */
function paintPinwheel(
  g: CanvasRenderingContext2D,
  look: CandyLook,
  color: Rgb,
  wedges: number,
  curl: number,
): void {
  const c = SPRITE_SIZE / 2;
  const radius = SPRITE_SIZE * DISC_SHARE;
  castShadow(g, look);
  g.beginPath();
  g.arc(c, c, radius, 0, TAU);
  g.fillStyle = rgbCss(look.cream);
  g.fill();
  dropShadow(g);

  g.save();
  g.clip();
  g.fillStyle = rgbCss(color);
  const steps = 12;
  const sweep = TAU / (wedges * 2);
  for (let k = 0; k < wedges; k++) {
    const start = (k / wedges) * TAU;
    g.beginPath();
    g.moveTo(c, c);
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const a = start + curl * t;
      g.lineTo(c + Math.cos(a) * radius * 1.02 * t, c + Math.sin(a) * radius * 1.02 * t);
    }
    for (let s = steps; s >= 1; s--) {
      const t = s / steps;
      const a = start + sweep + curl * t;
      g.lineTo(c + Math.cos(a) * radius * 1.02 * t, c + Math.sin(a) * radius * 1.02 * t);
    }
    g.closePath();
    g.fill();
  }
  gloss(g, c, c, radius);
  g.restore();

  g.beginPath();
  g.arc(c, c, radius - SPRITE_SIZE * 0.012, 0, TAU);
  g.lineWidth = SPRITE_SIZE * 0.024;
  g.strokeStyle = rgbCss(mixRgb(color, look.shadow, 0.18), 0.85);
  g.stroke();
}

function paintBonbon(g: CanvasRenderingContext2D, look: CandyLook, color: Rgb): void {
  const s = SPRITE_SIZE;
  const c = s / 2;
  const wrap = mixRgb(color, WHITE, 0.58);
  // The twisted wrapper ends, fanned out either side.
  castShadow(g, look);
  g.fillStyle = rgbCss(wrap, 0.94);
  for (const side of [-1, 1]) {
    g.beginPath();
    g.moveTo(c + side * s * 0.2, c);
    g.lineTo(c + side * s * 0.44, c - s * 0.17);
    g.lineTo(c + side * s * 0.4, c - s * 0.06);
    g.lineTo(c + side * s * 0.45, c);
    g.lineTo(c + side * s * 0.4, c + s * 0.06);
    g.lineTo(c + side * s * 0.44, c + s * 0.17);
    g.closePath();
    g.fill();
  }
  g.beginPath();
  g.ellipse(c, c, s * 0.23, s * 0.17, 0, 0, TAU);
  g.fillStyle = rgbCss(color);
  g.fill();
  dropShadow(g);

  // Pleats on the wrapper and three slanted stripes across the sweet.
  g.strokeStyle = rgbCss(mixRgb(color, look.shadow, 0.1), 0.5);
  g.lineWidth = s * 0.012;
  for (const side of [-1, 1]) {
    for (const tilt of [-0.09, 0, 0.09]) {
      g.beginPath();
      g.moveTo(c + side * s * 0.23, c);
      g.lineTo(c + side * s * 0.41, c + s * tilt);
      g.stroke();
    }
  }
  g.save();
  g.beginPath();
  g.ellipse(c, c, s * 0.23, s * 0.17, 0, 0, TAU);
  g.clip();
  g.fillStyle = rgbCss(look.cream, 0.92);
  for (const offset of [-0.14, 0, 0.14]) {
    g.beginPath();
    g.moveTo(c + s * (offset - 0.02), c - s * 0.2);
    g.lineTo(c + s * (offset + 0.05), c - s * 0.2);
    g.lineTo(c + s * (offset - 0.03), c + s * 0.2);
    g.lineTo(c + s * (offset - 0.1), c + s * 0.2);
    g.closePath();
    g.fill();
  }
  gloss(g, c, c, s * 0.23);
  g.restore();
}

function paintGumdrop(g: CanvasRenderingContext2D, look: CandyLook, color: Rgb): void {
  const s = SPRITE_SIZE;
  const c = s / 2;
  const dome = (): void => {
    g.beginPath();
    g.moveTo(c - s * 0.27, c + s * 0.22);
    g.bezierCurveTo(c - s * 0.3, c - s * 0.12, c - s * 0.17, c - s * 0.31, c, c - s * 0.31);
    g.bezierCurveTo(
      c + s * 0.17,
      c - s * 0.31,
      c + s * 0.3,
      c - s * 0.12,
      c + s * 0.27,
      c + s * 0.22,
    );
    g.quadraticCurveTo(c, c + s * 0.3, c - s * 0.27, c + s * 0.22);
    g.closePath();
  };
  castShadow(g, look);
  dome();
  const body = g.createLinearGradient(0, c - s * 0.3, 0, c + s * 0.28);
  body.addColorStop(0, rgbCss(mixRgb(color, WHITE, 0.3)));
  body.addColorStop(0.55, rgbCss(color));
  body.addColorStop(1, rgbCss(mixRgb(color, look.shadow, 0.22)));
  g.fillStyle = body;
  g.fill();
  dropShadow(g);

  g.save();
  dome();
  g.clip();
  // Sugar crystals, placed by the golden angle so they never line up.
  g.fillStyle = rgbCss(WHITE, 0.82);
  for (let i = 0; i < 26; i++) {
    const a = i * GOLDEN_ANGLE;
    const reach = s * 0.27 * Math.sqrt((i + 0.5) / 26);
    g.fillRect(c + Math.cos(a) * reach, c + Math.sin(a) * reach * 0.95, s * 0.018, s * 0.018);
  }
  gloss(g, c, c - s * 0.04, s * 0.3);
  g.restore();
}

function paintBean(g: CanvasRenderingContext2D, look: CandyLook, color: Rgb): void {
  const s = SPRITE_SIZE;
  const c = s / 2;
  const curve = (reach: number, lift: number): void => {
    g.beginPath();
    g.moveTo(c - s * reach, c + s * (0.02 + lift));
    g.quadraticCurveTo(c, c - s * (0.05 - lift), c + s * reach, c + s * (0.02 + lift));
  };
  // A thick stroke with round ends along a shallow arc is a jelly bean.
  g.lineCap = 'round';
  castShadow(g, look);
  curve(0.15, 0);
  g.lineWidth = s * 0.34;
  g.strokeStyle = rgbCss(mixRgb(color, look.shadow, 0.12));
  g.stroke();
  dropShadow(g);
  curve(0.15, -0.012);
  g.lineWidth = s * 0.3;
  g.strokeStyle = rgbCss(color);
  g.stroke();
  // One short wet highlight on the upper shoulder.
  g.beginPath();
  g.moveTo(c - s * 0.13, c - s * 0.075);
  g.lineTo(c - s * 0.04, c - s * 0.1);
  g.lineWidth = s * 0.05;
  g.strokeStyle = rgbCss(WHITE, 0.72);
  g.stroke();
}

function paintGumball(g: CanvasRenderingContext2D, look: CandyLook, color: Rgb): void {
  const s = SPRITE_SIZE;
  const c = s / 2;
  const radius = s * DISC_SHARE;
  castShadow(g, look);
  g.beginPath();
  g.arc(c, c, radius, 0, TAU);
  const body = g.createRadialGradient(
    c - radius * 0.32,
    c - radius * 0.38,
    radius * 0.05,
    c,
    c,
    radius,
  );
  body.addColorStop(0, rgbCss(mixRgb(color, WHITE, 0.62)));
  body.addColorStop(0.42, rgbCss(color));
  body.addColorStop(1, rgbCss(mixRgb(color, look.shadow, 0.3)));
  g.fillStyle = body;
  g.fill();
  dropShadow(g);
  g.beginPath();
  g.ellipse(c - radius * 0.36, c - radius * 0.44, radius * 0.2, radius * 0.12, -0.6, 0, TAU);
  g.fillStyle = rgbCss(WHITE, 0.8);
  g.fill();
}

function paintSweet(doc: Document, look: CandyLook, kind: SpriteKind, color: Rgb): Layer | null {
  const layer = createLayer(doc, SPRITE_SIZE, SPRITE_SIZE);
  if (!layer) {
    return null;
  }
  const { g } = layer;
  switch (kind) {
    case 'lollipop':
      paintPinwheel(g, look, color, 5, 2.5);
      break;
    case 'peppermint':
      paintPinwheel(g, look, color, 7, 0.55);
      break;
    case 'bonbon':
      paintBonbon(g, look, color);
      break;
    case 'gumdrop':
      paintGumdrop(g, look, color);
      break;
    case 'bean':
      paintBean(g, look, color);
      break;
    case 'gumball':
      paintGumball(g, look, color);
      break;
  }
  return layer;
}

export interface SweetSprites {
  /** The look these were painted for (`CandyLook.key`). */
  readonly key: string;
  /** Returns the sprite for a sweet in one of the look's colours, painting it on first use. */
  get: (kind: SpriteKind, tone: number) => HTMLCanvasElement | null;
  release: () => void;
}

export function createSweetSprites(doc: Document, look: CandyLook): SweetSprites {
  // One slot per kind and tone. `undefined` is not painted yet; `null` could not be painted.
  const made: Array<Layer | null | undefined> = [];
  return {
    key: look.key,
    get(kind, tone) {
      const slot = KIND_SLOT[kind] + (tone % SWEET_TONES);
      let layer = made[slot];
      if (layer === undefined) {
        layer = paintSweet(doc, look, kind, look.candy[tone % SWEET_TONES] ?? WHITE);
        made[slot] = layer;
      }
      return layer?.canvas ?? null;
    },
    release() {
      for (const layer of made) {
        releaseLayer(layer ?? null);
      }
      made.length = 0;
    },
  };
}
