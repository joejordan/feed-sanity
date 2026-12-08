// Brushes shared by everything painted into the Snowy Lane: a lit window, snow
// lying along a roof, a wreath, a string of lights, and the glow a lamp throws
// at night. Each takes a size in CSS px per design unit, so the same house can
// stand in the street or far up the hill.
//
// Painting also notes where the moving parts go: every coloured bulb, each
// chimney top, the windows somebody may switch off, the ones with a television
// on, the ones a figure walks past, and any warning light that blinks.

import type { RandomSource } from '../digital-rain/math';
import type { Rgb } from './palette';
import type { LaneLook } from './snowy-lane-look';
import { createRandom, lerp, TAU } from '../digital-rain/math';
import { mixRgb, rgbCss, WHITE } from './palette';
import { BULB_TONES } from './string-lights';

export interface LanePoint {
  readonly x: number;
  readonly y: number;
}

export interface LaneRect extends LanePoint {
  readonly w: number;
  readonly h: number;
}

export interface LaneBulb extends LanePoint {
  readonly tone: number;
  /** Size beside the other bulbs on its plane: `1` for a string along an eave. */
  readonly size: number;
  /** Its place along the strings, which is what a blink pattern counts by. */
  readonly index: number;
}

export type Path = ReadonlyArray<readonly [number, number]>;

/** How a house is lit: coloured bulbs, warm-white strings, icicle lights, or not at all. */
export const LIGHT_STYLES = ['colour', 'warm', 'icicle', 'none'] as const;
export type LightStyle = (typeof LIGHT_STYLES)[number];

/** Below these sizes a thing is far enough off that its finer detail would only be noise. */
export const CLOSE = 0.85;
export const NEARBY = 0.55;

export interface Painter {
  readonly g: CanvasRenderingContext2D;
  readonly look: LaneLook;
  /** Decides where things go and what they look like. */
  readonly rand: RandomSource;
  /** Places decoration that may be left off, so leaving it off moves nothing else. */
  readonly scatter: RandomSource;
  /** Whether the decorative lights are plugged in. */
  readonly lit: boolean;
  readonly bulbs: LaneBulb[];
  readonly chimneys: LanePoint[];
  /** Lit windows that may be switched off and on as the evening goes. */
  readonly windows: LaneRect[];
  /** Windows with a television on behind them. */
  readonly screens: LaneRect[];
  /** Windows somebody walks past now and then. */
  readonly passers: LaneRect[];
  /** Red warning lights that blink. */
  readonly beacons: LanePoint[];
}

/** A painter with nothing noted down yet, its two streams of chance grown from one seed. */
export function createPainter(
  g: CanvasRenderingContext2D,
  look: LaneLook,
  seed: number,
  lit = true,
): Painter {
  return {
    g,
    look,
    rand: createRandom(seed),
    scatter: createRandom(seed ^ 0x5c_a7_7e_12),
    lit,
    bulbs: [],
    chimneys: [],
    windows: [],
    screens: [],
    passers: [],
    beacons: [],
  };
}

export function tracePath(g: CanvasRenderingContext2D, points: Path, close = false): void {
  g.beginPath();
  for (const [index, [x, y]] of points.entries()) {
    if (index === 0) {
      g.moveTo(x, y);
    } else {
      g.lineTo(x, y);
    }
  }
  if (close) {
    g.closePath();
  }
}

export function fillPolygon(
  g: CanvasRenderingContext2D,
  points: Path,
  style: string | CanvasGradient,
): void {
  tracePath(g, points, true);
  g.fillStyle = style;
  g.fill();
}

/** Calls `visit` every `gap` px along a line through `points`, starting at its first point. */
function walkLine(points: Path, gap: number, visit: (x: number, y: number) => void): void {
  let next = 0;
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1];
    const to = points[i];
    if (!from || !to) {
      continue;
    }
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    while (next <= length) {
      const t = length > 0 ? next / length : 0;
      visit(lerp(from[0], to[0], t), lerp(from[1], to[1], t));
      next += gap;
    }
    next -= length;
  }
}

/** Light hanging in the air around a lamp or a window. Nothing glows on a snowy morning. */
export function paintGlow(
  p: Painter,
  x: number,
  y: number,
  radius: number,
  color: Rgb,
  alpha: number,
): void {
  if (p.look.light) {
    return;
  }
  const { g } = p;
  const glow = g.createRadialGradient(x, y, 0, x, y, radius);
  glow.addColorStop(0, rgbCss(color, alpha));
  glow.addColorStop(0.4, rgbCss(color, alpha * 0.34));
  glow.addColorStop(1, rgbCss(color, 0));
  g.globalCompositeOperation = 'lighter';
  g.fillStyle = glow;
  g.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  g.globalCompositeOperation = 'source-over';
}

/** A soft band of warm light along a run of small bulbs. */
export function warmHaze(p: Painter, points: Path, width: number, alpha = 0.13): void {
  const { g, look } = p;
  if (look.light) {
    return;
  }
  g.save();
  g.globalCompositeOperation = 'lighter';
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.lineWidth = width;
  g.strokeStyle = rgbCss(look.warm, alpha);
  tracePath(g, points);
  g.stroke();
  g.restore();
}

/** Warm light from a window or a lamp lying on the snow. */
export function paintLightSpill(
  p: Painter,
  x: number,
  y: number,
  rx: number,
  ry: number,
  alpha = 0.34,
): void {
  const { g, look } = p;
  if (look.light) {
    return;
  }
  g.save();
  g.translate(x, y);
  g.scale(1, ry / rx);
  const spill = g.createRadialGradient(0, 0, 0, 0, 0, rx);
  spill.addColorStop(0, rgbCss(look.windowGlow, alpha));
  spill.addColorStop(1, rgbCss(look.windowGlow, 0));
  g.fillStyle = spill;
  g.fillRect(-rx, -rx, rx * 2, rx * 2);
  g.restore();
}

/** A soft band of snow resting on the line through `points`, with its own shadow under it. */
export function snowBand(p: Painter, points: Path, thick: number): void {
  const { g, look } = p;
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.lineWidth = thick;
  g.translate(0, -thick * 0.1);
  tracePath(g, points);
  g.strokeStyle = rgbCss(look.snowShade);
  g.stroke();
  g.translate(0, -thick * 0.24);
  tracePath(g, points);
  g.strokeStyle = rgbCss(look.snow);
  g.stroke();
  g.restore();
}

/** A cap of snow on something level: half an ellipse with its flat side down. */
export function snowCap(p: Painter, x: number, y: number, rx: number, ry: number): void {
  const { g, look } = p;
  g.beginPath();
  g.ellipse(x, y, rx, ry, 0, Math.PI, TAU);
  g.fillStyle = rgbCss(look.snow);
  g.fill();
}

/** Icicles hanging from an eave between `x0` and `x1`, no two the same length. */
export function paintIcicles(p: Painter, x0: number, x1: number, y: number, s: number): void {
  const { g, look, rand } = p;
  g.beginPath();
  let x = x0 + rand() * 4 * s;
  while (x < x1) {
    const half = (0.8 + rand() * 0.9) * s;
    const length = (3 + rand() * rand() * 13) * s;
    g.moveTo(x - half, y);
    g.lineTo(x + half, y);
    g.lineTo(x, y + length);
    g.closePath();
    x += (3 + rand() * 8) * s;
  }
  g.fillStyle = rgbCss(mixRgb(look.snow, WHITE, 0.3), 0.9);
  g.fill();
}

/** Notes one coloured bulb for the scene to light, if the lights are plugged in. */
export function hangBulb(p: Painter, x: number, y: number, size = 1): void {
  if (p.lit) {
    const index = p.bulbs.length;
    p.bulbs.push({ x, y, tone: index % BULB_TONES, size, index });
  }
}

/** Hangs coloured bulbs every `gap` px along a line. */
export function stringBulbs(p: Painter, points: Path, gap: number, size = 1): void {
  walkLine(points, gap, (x, y) => hangBulb(p, x, y, size));
}

/** A string of small warm-white lights. These burn steadily, so they are painted once. */
export function warmString(p: Painter, points: Path, gap: number, dot: number): void {
  if (!p.lit) {
    return;
  }
  const { g, look } = p;
  warmHaze(p, points, dot * 4.6);
  g.fillStyle = rgbCss(look.warm);
  walkLine(points, gap, (x, y) => g.fillRect(x - dot / 2, y - dot / 2, dot, dot));
}

/** Lengths of the strands in a run of icicle lights, repeating. */
const ICICLE_DROPS = [2, 4, 3, 5, 2, 3] as const;

/** Icicle lights along an eave: short strands of warm bulbs hanging at uneven lengths. */
export function icicleLights(p: Painter, x0: number, x1: number, y: number, s: number): void {
  if (!p.lit) {
    return;
  }
  const { g, look } = p;
  if (!look.light) {
    const band = g.createLinearGradient(0, y, 0, y + 17 * s);
    band.addColorStop(0, rgbCss(look.warm, 0.28));
    band.addColorStop(1, rgbCss(look.warm, 0));
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = band;
    g.fillRect(x0, y, x1 - x0, 17 * s);
    g.globalCompositeOperation = 'source-over';
  }
  const dot = Math.max(1, 1.25 * s);
  g.fillStyle = rgbCss(look.warm);
  let strand = 0;
  for (let x = x0; x <= x1; x += 3.4 * s) {
    const drops = ICICLE_DROPS[strand % ICICLE_DROPS.length] ?? 2;
    strand += 1;
    for (let k = 0; k < drops; k++) {
      g.fillRect(x - dot / 2, y + k * 2.7 * s, dot, dot);
    }
  }
}

/** Hangs lights along a line in whatever way the owners decorated. */
export function hangLights(p: Painter, lights: LightStyle, points: Path, s: number): void {
  if (lights === 'none') {
    return;
  }
  if (lights === 'colour') {
    stringBulbs(p, points, Math.max(5, (s >= CLOSE ? 10.5 : 9) * s));
    return;
  }
  const from = points[0];
  const to = points.at(-1);
  // Icicle lights only hang from a level edge. Along a slope the same owner ran plain white.
  if (lights === 'icicle' && from && to && points.length === 2 && from[1] === to[1]) {
    icicleLights(p, from[0], to[0], from[1], s);
    return;
  }
  warmString(p, points, Math.max(3, 3.6 * s), Math.max(1, 1.3 * s));
}

/** A wreath. One big enough to make out gets a bow with tails; a small one a red dot. */
export function paintWreath(p: Painter, x: number, y: number, r: number): void {
  const { g, look } = p;
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
  g.lineWidth = Math.max(1.2, r * 0.55);
  g.strokeStyle = rgbCss(look.wreath);
  g.stroke();
  g.fillStyle = rgbCss(look.door);
  const by = y + r;
  if (r < 4.5) {
    g.beginPath();
    g.arc(x, by, Math.max(1, r * 0.42), 0, TAU);
    g.fill();
    return;
  }
  const k = r * 0.5;
  g.beginPath();
  for (const side of [-1, 1]) {
    g.moveTo(x, by);
    g.lineTo(x + side * k * 1.6, by - k * 0.9);
    g.lineTo(x + side * k * 1.6, by + k * 0.8);
    g.closePath();
    g.moveTo(x, by);
    g.lineTo(x + side * k * 1.1, by + k * 2.2);
    g.lineTo(x + side * k * 0.25, by + k * 1.7);
    g.closePath();
  }
  g.fill();
  g.beginPath();
  g.arc(x, by, k * 0.5, 0, TAU);
  g.fill();
}

export interface WindowOptions {
  /** The lamp behind it is on, which is the default. */
  readonly lit?: boolean;
  readonly wreath?: boolean;
  /** An electric candle on the sill. */
  readonly candle?: boolean;
  readonly shutters?: boolean;
  /** Somebody may switch this one off and on again during the evening. */
  readonly lived?: boolean;
  /** A television is on behind it. */
  readonly screen?: boolean;
  /** Somebody walks past it now and then. */
  readonly passer?: boolean;
  /** Upright glazing bars. One is crossed by a level bar; a wide window has more and no cross. */
  readonly mullions?: number;
  /** Paints what stands in the room, behind the glazing bars. */
  readonly inside?: (pane: LaneRect) => void;
}

/** A sash window with white trim and glazing bars. Returns the pane. */
export function paintWindow(
  p: Painter,
  cx: number,
  top: number,
  w: number,
  h: number,
  s: number,
  options: WindowOptions = {},
): LaneRect {
  const { g, look } = p;
  const lit = options.lit ?? true;
  const mullions = options.mullions ?? 1;
  const x = cx - w / 2;
  const pane: LaneRect = { x, y: top, w, h };
  const trim = Math.max(1, 1.7 * s);
  // Sills, snow on them and curtains only show on a window big enough to make them out.
  const fine = w > 13;
  if (options.shutters) {
    const leaf = Math.max(1.5, w * 0.26);
    g.fillStyle = rgbCss(look.shutter);
    g.fillRect(x - trim - leaf, top - trim * 0.5, leaf, h + trim);
    g.fillRect(x + w + trim, top - trim * 0.5, leaf, h + trim);
  }
  if (lit) {
    paintGlow(p, cx, top + h / 2, Math.max(w, h) * 1.7, look.windowGlow, 0.2);
  }
  g.fillStyle = rgbCss(look.trim);
  g.fillRect(x - trim, top - trim, w + trim * 2, h + trim * 2);
  if (lit) {
    const glass = g.createLinearGradient(0, top, 0, top + h);
    glass.addColorStop(0, rgbCss(mixRgb(look.window, WHITE, 0.25)));
    glass.addColorStop(1, rgbCss(look.windowGlow));
    g.fillStyle = glass;
  } else {
    g.fillStyle = rgbCss(look.glass);
  }
  g.fillRect(x, top, w, h);
  if (lit) {
    options.inside?.(pane);
  }
  if (lit && fine) {
    // Curtains drawn back to either side.
    g.fillStyle = rgbCss(mixRgb(look.windowGlow, look.door, 0.4), 0.5);
    g.beginPath();
    for (const side of [-1, 1]) {
      g.moveTo(cx + (side * w) / 2, top);
      g.lineTo(cx + side * w * 0.1, top);
      g.quadraticCurveTo(cx + side * w * 0.42, top + h * 0.26, cx + (side * w) / 2, top + h * 0.74);
      g.closePath();
    }
    g.fill();
  }
  const bar = Math.max(1, 1.1 * s);
  g.fillStyle = rgbCss(look.trim, 0.92);
  for (let i = 1; i <= mullions; i++) {
    g.fillRect(x + (w * i) / (mullions + 1) - bar / 2, top, bar, h);
  }
  if (mullions === 1) {
    g.fillRect(x, top + h * 0.48, w, bar);
  }
  if (fine) {
    g.fillStyle = rgbCss(look.trim);
    g.fillRect(x - trim * 1.6, top + h + trim, w + trim * 3.2, trim * 1.1);
    snowCap(p, cx, top + h + trim, w * 0.5, trim * 1.25);
  }
  if (options.candle && lit && p.lit) {
    const cy = top + h - Math.max(1.5, h * 0.12);
    paintGlow(p, cx, cy, Math.max(4, w * 0.55), look.warm, 0.75);
    g.fillStyle = rgbCss(WHITE);
    g.fillRect(cx - bar * 0.6, cy - bar, bar * 1.2, bar * 2);
  }
  if (options.wreath) {
    paintWreath(p, cx, top + h * 0.36, Math.max(2, w * 0.24));
  }
  if (lit) {
    if (options.lived) {
      p.windows.push(pane);
    }
    if (options.screen) {
      p.screens.push(pane);
    }
    if (options.passer) {
      p.passers.push(pane);
    }
  }
  return pane;
}

/** A brick chimney with snow on its cap and a fire under it, noted for its smoke. */
export function paintChimney(
  p: Painter,
  x: number,
  top: number,
  w: number,
  h: number,
  s: number,
  tone: Rgb,
): void {
  const { g, look } = p;
  g.fillStyle = rgbCss(tone);
  g.fillRect(x - w / 2, top, w, h);
  g.fillStyle = rgbCss(mixRgb(tone, look.roof, 0.5));
  g.fillRect(x - w / 2 - 1.5 * s, top, w + 3 * s, 3 * s);
  g.beginPath();
  g.ellipse(x, top, w * 0.68, 3.2 * s, 0, 0, TAU);
  g.fillStyle = rgbCss(look.snow);
  g.fill();
  p.chimneys.push({ x, y: top - 3 * s });
}

/** A drift of snow banked along the foot of something, so it stands in the snow and not on it. */
export function paintDrift(p: Painter, x0: number, x1: number, y: number, s: number): void {
  const { g, look } = p;
  g.beginPath();
  g.ellipse((x0 + x1) / 2, y + 4 * s, (x1 - x0) * 0.56, 7 * s, 0, 0, TAU);
  g.fillStyle = rgbCss(look.snow);
  g.fill();
}
