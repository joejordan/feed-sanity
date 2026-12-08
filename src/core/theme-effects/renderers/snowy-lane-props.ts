// Everything in the Snowy Lane that is not a house: fir trees and bare ones,
// bushes under nets of lights, street lamps, a snowman, a letterbox, a picket
// fence, the car in the drive with a tree tied to its roof, the reindeer made
// of wire and lights that stood on every other lawn, and on the far hill a
// church and a water tower.

import type { Rgb } from './palette';
import type { LightStyle, Painter, Path } from './snowy-lane-kit';
import type { LaneLook } from './snowy-lane-look';
import { TAU } from '../digital-rain/math';
import { BLACK, hexRgb, mixRgb, rgbCss, WHITE } from './palette';
import {
  fillPolygon,
  hangBulb,
  NEARBY,
  paintGlow,
  paintLightSpill,
  paintWreath,
  snowBand,
  snowCap,
  tracePath,
  warmHaze,
} from './snowy-lane-kit';

const CARROT = hexRgb('#f08a2e');
const WOOD_PANEL = hexRgb('#c9a36a');
const TAIL_RED = hexRgb('#ff3324');

/** A fir tree with snow on every bough. A lit one carries swags of bulbs and a star. */
export function paintFir(
  p: Painter,
  x: number,
  base: number,
  height: number,
  s: number,
  lit = false,
): void {
  const { g, look } = p;
  const tiers = 4;
  const spread = height * 0.5;
  g.fillStyle = rgbCss(mixRgb(look.tree, look.roof, 0.4));
  g.fillRect(x - 3 * s, base - height * 0.12, 6 * s, height * 0.14);
  for (let tier = 0; tier < tiers; tier++) {
    const t = tier / tiers;
    const bottom = base - height * 0.08 - height * 0.92 * t * 0.86;
    const tierHeight = height * 0.42 * (1 - t * 0.35);
    const half = (spread * (1 - t * 0.72)) / 2 + 4 * s;
    const bough = (inset: number, lift: number): void => {
      const reach = half * inset;
      g.beginPath();
      g.moveTo(x, bottom - tierHeight - lift);
      g.quadraticCurveTo(
        x + reach * 0.5,
        bottom - tierHeight * 0.4 - lift,
        x + reach,
        bottom - lift,
      );
      g.quadraticCurveTo(x, bottom - tierHeight * 0.2 - lift, x - reach, bottom - lift);
      g.quadraticCurveTo(
        x - reach * 0.5,
        bottom - tierHeight * 0.4 - lift,
        x,
        bottom - tierHeight - lift,
      );
      g.closePath();
    };
    bough(1, 0);
    g.fillStyle = rgbCss(look.tree);
    g.fill();
    // A decorated tree has had most of the snow shaken off it.
    bough(lit ? 0.56 : 0.74, tierHeight * (lit ? 0.3 : 0.16));
    g.fillStyle = rgbCss(look.snow, look.light ? 0.96 : 0.9);
    g.fill();
    if (lit) {
      // Two swags of bulbs across each tier, sagging in the middle.
      for (const [row, reach, lift] of [
        [9 - tier, 1.7, 0.05],
        [6 - tier, 1.15, 0.3],
      ] as const) {
        for (let i = 0; i < row; i++) {
          const u = (i + 0.5) / row;
          hangBulb(
            p,
            x + (u - 0.5) * half * reach,
            bottom - tierHeight * (lift + 0.18 * (1 - 4 * (u - 0.5) ** 2)),
            1.25,
          );
        }
      }
    }
  }
  if (!lit) {
    return;
  }
  const top = base - height * 1.02;
  paintGlow(p, x, top, 26 * s, look.window, 0.7);
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * TAU - Math.PI / 2;
    const r = (i % 2 === 0 ? 7 : 3) * s;
    g.lineTo(x + Math.cos(a) * r, top + Math.sin(a) * r);
  }
  g.closePath();
  g.fillStyle = rgbCss(look.window);
  g.fill();
}

type Limb = readonly [x0: number, y0: number, x1: number, y1: number, width: number];

/** The thinnest a twig is drawn. Every twig at this width goes into one stroke. */
const TWIG = 0.7;

/** White lights wound round a trunk or a limb: a bulb on one side, then the other. */
function windLights(p: Painter, limb: Limb, s: number): void {
  const { g, look } = p;
  const [x0, y0, x1, y1, width] = limb;
  const length = Math.hypot(x1 - x0, y1 - y0) || 1;
  const nx = -(y1 - y0) / length;
  const ny = (x1 - x0) / length;
  warmHaze(
    p,
    [
      [x0, y0],
      [x1, y1],
    ],
    width + 5 * s,
    0.1,
  );
  const dot = Math.max(1, 1.2 * s);
  const step = Math.max(2.6, 3.4 * s);
  g.fillStyle = rgbCss(look.warm);
  let side = 1;
  for (let at = step / 2; at < length; at += step) {
    const t = at / length;
    const reach = side * width * 0.36;
    g.fillRect(
      x0 + (x1 - x0) * t + nx * reach - dot / 2,
      y0 + (y1 - y0) * t + ny * reach - dot / 2,
      dot,
      dot,
    );
    side = -side;
  }
}

/**
 * A bare tree: a trunk that keeps climbing while limbs leave it to one side and then
 * the other, with snow lying on every limb that is anywhere near level. A wrapped one
 * has white lights wound up its trunk and along its biggest limbs.
 */
export function paintBareTree(
  p: Painter,
  x: number,
  base: number,
  height: number,
  s: number,
  wrapped = false,
): void {
  const { g, look, rand } = p;
  const limbs: Limb[] = [];
  const grow = (
    x0: number,
    y0: number,
    angle: number,
    length: number,
    width: number,
    depth: number,
    side: number,
  ): void => {
    const x1 = x0 + Math.cos(angle) * length;
    const y1 = y0 + Math.sin(angle) * length;
    limbs.push([x0, y0, x1, y1, Math.max(TWIG, width)]);
    if (depth <= 0) {
      return;
    }
    // The leader carries on, leaning a little away from the limb that just left it.
    grow(
      x1,
      y1,
      angle - side * (0.1 + rand() * 0.22),
      length * (0.74 + rand() * 0.1),
      width * 0.72,
      depth - 1,
      -side,
    );
    const laterals = rand() < 0.4 ? 2 : 1;
    for (let i = 0; i < laterals; i++) {
      const turn = i === 0 ? side : -side;
      grow(
        x1,
        y1,
        angle + turn * (0.5 + rand() * 0.5),
        length * (0.52 + rand() * 0.22),
        width * 0.55,
        depth - 1,
        -turn,
      );
    }
  };
  const girth = Math.max(2, height * 0.042);
  grow(
    x,
    base,
    -Math.PI / 2 + (rand() - 0.5) * 0.12,
    height * 0.27,
    girth,
    height > 110 ? 6 : 5,
    rand() < 0.5 ? 1 : -1,
  );

  g.lineCap = 'round';
  g.strokeStyle = rgbCss(look.bark);
  // Most of a tree is twigs, all one width: those are stroked together.
  g.lineWidth = TWIG;
  g.beginPath();
  for (const [x0, y0, x1, y1, width] of limbs) {
    if (width <= TWIG) {
      g.moveTo(x0, y0);
      g.lineTo(x1, y1);
    }
  }
  g.stroke();
  for (const [x0, y0, x1, y1, width] of limbs) {
    if (width <= TWIG) {
      continue;
    }
    g.lineWidth = width;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  }
  g.strokeStyle = rgbCss(look.snow);
  for (const [x0, y0, x1, y1, width] of limbs) {
    const run = Math.abs(x1 - x0) / (Math.hypot(x1 - x0, y1 - y0) || 1);
    if (width < 0.9 || run < 0.35) {
      continue;
    }
    g.lineWidth = Math.max(TWIG, width * 0.5);
    g.beginPath();
    g.moveTo(x0, y0 - width * 0.45);
    g.lineTo(x1, y1 - width * 0.45);
    g.stroke();
  }
  if (wrapped && p.lit) {
    // The trunk and whatever leaves it first: the thickest wood on the tree.
    for (const limb of limbs) {
      if (limb[4] >= Math.max(1.6, girth * 0.5)) {
        windLights(p, limb, s);
      }
    }
  }
}

/** A round bush with snow on top, under a net of lights where the owners put one. */
export function paintBush(
  p: Painter,
  x: number,
  base: number,
  r: number,
  lights: LightStyle,
): void {
  const { g, look, scatter } = p;
  g.beginPath();
  g.ellipse(x, base - r * 0.5, r, r * 0.72, 0, 0, TAU);
  g.fillStyle = rgbCss(look.tree);
  g.fill();
  g.beginPath();
  g.ellipse(x - r * 0.06, base - r * 0.76, r * 0.86, r * 0.48, 0, 0, TAU);
  g.fillStyle = rgbCss(look.snow);
  g.fill();
  if (!p.lit || lights === 'none' || r < 4) {
    return;
  }
  const count = Math.max(3, Math.round(r / 2.2));
  for (let i = 0; i < count; i++) {
    const bx = x + ((i + 0.5) / count - 0.5) * r * 1.7;
    const by = base - r * (0.1 + scatter() * 0.36);
    if (lights === 'colour') {
      hangBulb(p, bx, by, 0.8);
    } else {
      const dot = Math.max(1, r * 0.13);
      paintGlow(p, bx, by, dot * 3.4, look.warm, 0.5);
      g.fillStyle = rgbCss(look.warm);
      g.fillRect(bx - dot / 2, by - dot / 2, dot, dot);
    }
  }
}

/** A street lamp with a wreath on its post and a pool of light on the snow under it. */
export function paintLamp(p: Painter, x: number, base: number, s: number, wreath = true): void {
  const { g, look } = p;
  const height = 100 * s;
  const top = base - height;
  paintGlow(p, x, top - 8 * s, 84 * s, look.windowGlow, 0.5);
  paintLightSpill(p, x, base + 2 * s, 62 * s, 14 * s);
  g.fillStyle = rgbCss(look.roof);
  g.fillRect(x - 1.7 * s, top, 3.4 * s, height);
  g.fillRect(x - 3.4 * s, base - 9 * s, 6.8 * s, 9 * s);
  g.fillRect(x - 7 * s, top - 2 * s, 14 * s, 2.4 * s);
  fillPolygon(
    g,
    [
      [x - 5.5 * s, top - 2 * s],
      [x - 4 * s, top - 15 * s],
      [x + 4 * s, top - 15 * s],
      [x + 5.5 * s, top - 2 * s],
    ],
    rgbCss(look.window),
  );
  g.fillStyle = rgbCss(look.roof);
  g.fillRect(x - 6 * s, top - 17 * s, 12 * s, 2.4 * s);
  snowCap(p, x, top - 17 * s, 7 * s, 2.8 * s);
  if (wreath && s >= NEARBY) {
    paintWreath(p, x, top + 17 * s, 6 * s);
  }
}

/** A snowman in a hat and scarf, with a carrot for a nose and sticks for arms. */
export function paintSnowman(p: Painter, x: number, base: number, s: number): void {
  const { g, look } = p;
  for (const [lift, r] of [
    [11, 12],
    [28, 9],
    [41, 6.5],
  ] as const) {
    const cy = base - lift * s;
    const ball = g.createRadialGradient(x - r * 0.35 * s, cy - r * 0.4 * s, 0, x, cy, r * s);
    ball.addColorStop(0, rgbCss(mixRgb(look.snow, WHITE, 0.5)));
    ball.addColorStop(1, rgbCss(mixRgb(look.snow, look.snowShade, 0.45)));
    g.beginPath();
    g.arc(x, cy, r * s, 0, TAU);
    g.fillStyle = ball;
    g.fill();
  }
  g.lineCap = 'round';
  g.lineWidth = Math.max(1, 1.3 * s);
  g.strokeStyle = rgbCss(look.bark);
  g.beginPath();
  g.moveTo(x - 8 * s, base - 30 * s);
  g.lineTo(x - 19 * s, base - 38 * s);
  g.moveTo(x + 8 * s, base - 30 * s);
  g.lineTo(x + 19 * s, base - 35 * s);
  g.stroke();
  g.fillStyle = rgbCss(look.door);
  g.fillRect(x - 6.6 * s, base - 36.6 * s, 13.2 * s, 3 * s);
  g.fillRect(x + 2.4 * s, base - 36 * s, 3.2 * s, 10 * s);
  g.fillStyle = rgbCss(look.shutter);
  g.fillRect(x - 6.5 * s, base - 48.4 * s, 13 * s, 2 * s);
  g.fillRect(x - 4.4 * s, base - 57 * s, 8.8 * s, 9 * s);
  g.fillStyle = rgbCss(look.door);
  g.fillRect(x - 4.4 * s, base - 51 * s, 8.8 * s, 2 * s);
  g.fillStyle = rgbCss(BLACK, 0.85);
  for (const [dx, lift] of [
    [-2.4, 43],
    [2.4, 43],
    [0, 31],
    [0, 26],
  ] as const) {
    g.fillRect(x + (dx - 0.6) * s, base - (lift + 0.6) * s, 1.3 * s, 1.3 * s);
  }
  fillPolygon(
    g,
    [
      [x, base - 41.6 * s],
      [x + 6.4 * s, base - 40 * s],
      [x, base - 39.4 * s],
    ],
    rgbCss(CARROT),
  );
}

/** A letterbox on a post at the kerb, flag up, with snow on its lid. */
export function paintMailbox(p: Painter, x: number, base: number, s: number): void {
  const { g, look } = p;
  g.fillStyle = rgbCss(look.bark);
  g.fillRect(x - 1.3 * s, base - 18 * s, 2.6 * s, 18 * s);
  g.fillStyle = rgbCss(look.shutter);
  g.fillRect(x - 7 * s, base - 25 * s, 14 * s, 7.4 * s);
  g.beginPath();
  g.ellipse(x, base - 25 * s, 7 * s, 3.2 * s, 0, Math.PI, TAU);
  g.fill();
  g.fillStyle = rgbCss(look.door);
  g.fillRect(x + 4.6 * s, base - 31.5 * s, 1.2 * s, 8 * s);
  g.fillRect(x + 4.6 * s, base - 31.5 * s, 4.4 * s, 2.8 * s);
  snowCap(p, x - 1.2 * s, base - 28 * s, 6 * s, 2.6 * s);
}

/** A white picket fence with snow on every third post. */
export function paintFence(p: Painter, x0: number, x1: number, base: number, s: number): void {
  const { g, look } = p;
  g.fillStyle = rgbCss(look.trim);
  g.fillRect(x0, base - 10.5 * s, x1 - x0, 1.6 * s);
  g.fillRect(x0, base - 5 * s, x1 - x0, 1.6 * s);
  g.beginPath();
  for (let x = x0; x <= x1; x += 6 * s) {
    g.moveTo(x - 1.4 * s, base);
    g.lineTo(x - 1.4 * s, base - 13 * s);
    g.lineTo(x, base - 15.6 * s);
    g.lineTo(x + 1.4 * s, base - 13 * s);
    g.lineTo(x + 1.4 * s, base);
    g.closePath();
  }
  g.fill();
  g.fillStyle = rgbCss(look.snow);
  g.beginPath();
  for (let x = x0; x <= x1; x += 18 * s) {
    g.moveTo(x + 2.2 * s, base - 14.6 * s);
    g.arc(x, base - 14.6 * s, 2.2 * s, 0, TAU);
  }
  g.fill();
}

/** A plastic candy cane staked beside a path, striped red and lit from inside. */
export function paintCandyCane(p: Painter, x: number, base: number, s: number): void {
  const { g, look } = p;
  if (p.lit) {
    paintGlow(p, x + 1.5 * s, base - 9 * s, 13 * s, look.door, 0.45);
  }
  const trace = (): void => {
    g.beginPath();
    g.moveTo(x, base);
    g.lineTo(x, base - 11 * s);
    g.arc(x + 2.6 * s, base - 11 * s, 2.6 * s, Math.PI, TAU);
  };
  g.lineCap = 'butt';
  g.lineWidth = Math.max(1.4, 2.3 * s);
  g.strokeStyle = rgbCss(WHITE);
  trace();
  g.stroke();
  g.setLineDash([1.8 * s, 2 * s]);
  g.strokeStyle = rgbCss(look.door);
  trace();
  g.stroke();
  g.setLineDash([]);
}

/** A reindeer of wire wound with white lights, the kind that stood on every other lawn. */
export function paintLightDeer(p: Painter, x: number, base: number, s: number, dir = 1): void {
  const { g, look } = p;
  const at = (dx: number, up: number): readonly [number, number] => [
    x + dir * dx * s,
    base - up * s,
  ];
  const lines: readonly Path[] = [
    [at(-9, 17), at(-5, 19.5), at(5, 19.5), at(8, 17), at(6, 11), at(-7, 11), at(-9, 17)],
    [at(7, 18), at(11, 25), at(15.5, 26), at(15, 23.6), at(11.5, 23)],
    [at(-6, 11), at(-7.4, 0)],
    [at(-3, 11), at(-2, 0)],
    [at(4, 11), at(3.4, 0)],
    [at(6.5, 11), at(8.6, 0)],
    [at(11, 25.6), at(9.4, 33)],
    [at(10.2, 29.5), at(7.4, 31.6)],
    [at(12.4, 26), at(14, 32.4)],
    [at(-9, 17), at(-11.4, 19)],
  ];
  if (p.lit) {
    for (const line of lines) {
      warmHaze(p, line, 5 * s);
    }
  }
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.lineWidth = Math.max(1, 1.15 * s);
  g.strokeStyle = rgbCss(p.lit ? look.warm : look.trim, p.lit ? 1 : 0.7);
  for (const line of lines) {
    tracePath(g, line);
    g.stroke();
  }
}

/** A light-up plastic figure on a lawn: a snowman, or a Santa in red. */
export function paintLawnFigure(
  p: Painter,
  x: number,
  base: number,
  s: number,
  santa: boolean,
): void {
  const { g, look } = p;
  const body = santa ? look.door : mixRgb(WHITE, look.warm, 0.25);
  if (p.lit) {
    paintGlow(p, x, base - 9 * s, 20 * s, santa ? look.door : look.warm, 0.5);
  }
  g.fillStyle = rgbCss(body);
  g.beginPath();
  g.ellipse(x, base - 6 * s, 5.4 * s, 6.4 * s, 0, 0, TAU);
  g.fill();
  g.beginPath();
  g.arc(x, base - 15 * s, 3.6 * s, 0, TAU);
  g.fillStyle = rgbCss(santa ? mixRgb(WHITE, look.door, 0.2) : body);
  g.fill();
  if (santa) {
    fillPolygon(
      g,
      [
        [x - 3.6 * s, base - 16.6 * s],
        [x + 1 * s, base - 23 * s],
        [x + 3.6 * s, base - 16.6 * s],
      ],
      rgbCss(look.door),
    );
    g.fillStyle = rgbCss(WHITE);
    g.fillRect(x - 5.4 * s, base - 8.4 * s, 10.8 * s, 1.8 * s);
  }
}

interface CarOptions {
  readonly body: Rgb;
  /** A long-roofed estate with wood down its sides and a tree tied to its roof, not a saloon. */
  readonly wagon: boolean;
  /** Standing in a drive: lamps off, and snow lying on it. A car on the road has its lamps on. */
  readonly parked: boolean;
}

/** Where a car's lamps are, in design units from the point on the road under its middle. */
export const CAR_HEADLAMP = { x: 37.6, up: 12.5 } as const;
export const CAR_TAIL_LAMP = { x: -38.5, up: 12.6 } as const;

/**
 * A boxy car seen side-on and facing right, drawn around the point on the road
 * under the middle of it. `s` is CSS px per design unit; the car is about 80 units long.
 */
export function paintCar(
  g: CanvasRenderingContext2D,
  look: LaneLook,
  s: number,
  options: CarOptions,
): void {
  const { wagon, parked } = options;
  const at = (dx: number, up: number): readonly [number, number] => [dx * s, -up * s];
  const paint = rgbCss(options.body);
  fillPolygon(g, [at(-38, 5), at(-39, 13), at(-36, 17), at(30, 17), at(38, 14), at(39, 5)], paint);
  const cabin: Path = wagon
    ? [at(-36, 17), at(-31, 27), at(12, 27), at(22, 17)]
    : [at(-24, 17), at(-17, 27), at(9, 27), at(19, 17)];
  fillPolygon(g, cabin, paint);
  const glass: Path = wagon
    ? [at(-33, 18), at(-29.4, 25.4), at(10.6, 25.4), at(18.6, 18)]
    : [at(-21, 18), at(-15.6, 25.4), at(7.6, 25.4), at(15.6, 18)];
  fillPolygon(g, glass, rgbCss(mixRgb(look.glass, look.skyGlow, 0.35)));
  g.fillStyle = paint;
  for (const dx of wagon ? [-17, -3] : [-4]) {
    g.fillRect((dx - 1) * s, -26 * s, 2 * s, 9 * s);
  }
  if (wagon) {
    g.fillStyle = rgbCss(mixRgb(options.body, WOOD_PANEL, look.light ? 0.8 : 0.5));
    g.fillRect(-35 * s, -13 * s, 68 * s, 4.4 * s);
  }
  g.fillStyle = rgbCss(mixRgb(look.trim, look.skyLow, 0.35));
  g.fillRect(-41 * s, -8.6 * s, 4 * s, 3 * s);
  g.fillRect(37 * s, -8.6 * s, 4 * s, 3 * s);
  for (const dx of [-23, 24]) {
    g.beginPath();
    g.arc(dx * s, -5.6 * s, 6.3 * s, 0, TAU);
    g.fillStyle = rgbCss(mixRgb(BLACK, look.skyTop, 0.3));
    g.fill();
    g.beginPath();
    g.arc(dx * s, -5.6 * s, 2.7 * s, 0, TAU);
    g.fillStyle = rgbCss(mixRgb(look.trim, look.skyLow, 0.4));
    g.fill();
  }
  g.fillStyle = rgbCss(parked ? mixRgb(look.window, look.skyLow, 0.4) : WHITE);
  g.fillRect((CAR_HEADLAMP.x - 1.2) * s, -(CAR_HEADLAMP.up + 1.5) * s, 2.4 * s, 3 * s);
  g.fillStyle = rgbCss(parked ? mixRgb(TAIL_RED, BLACK, 0.45) : TAIL_RED);
  g.fillRect((CAR_TAIL_LAMP.x - 0.9) * s, -(CAR_TAIL_LAMP.up + 1.8) * s, 1.8 * s, 3.6 * s);

  if (wagon) {
    // The tree, trunk forward, roped down fore and aft.
    g.fillStyle = rgbCss(look.bark);
    g.fillRect(9 * s, -31 * s, 8 * s, 2.2 * s);
    fillPolygon(
      g,
      [at(11, 28.4), at(5, 34.4), at(-18, 35.6), at(-45, 30.6), at(-18, 27.6), at(5, 27.6)],
      rgbCss(look.tree),
    );
    g.lineWidth = Math.max(0.8, 0.9 * s);
    g.strokeStyle = rgbCss(look.trim, 0.85);
    g.beginPath();
    for (const dx of [-24, 2]) {
      g.moveTo(dx * s, -27 * s);
      g.lineTo((dx + 1) * s, -35 * s);
    }
    g.stroke();
  }
  if (parked) {
    // Snow has settled along the top of it and on the bonnet.
    g.lineCap = 'round';
    g.strokeStyle = rgbCss(look.snow);
    g.lineWidth = 3.4 * s;
    g.beginPath();
    if (wagon) {
      g.moveTo(-36 * s, -33 * s);
      g.lineTo(-2 * s, -36.4 * s);
    } else {
      g.moveTo(-14 * s, -28.4 * s);
      g.lineTo(8 * s, -28.4 * s);
    }
    g.moveTo(25 * s, -18 * s);
    g.lineTo(35 * s, -16.6 * s);
    g.stroke();
  }
}

/** A small stone church: a nave with tall lit windows, and a tower with a snow-covered spire. */
export function paintChurch(p: Painter, x: number, base: number, s: number): void {
  const { g, look } = p;
  const stone = mixRgb(look.walls[2], look.hillFar, 0.3);
  const at = (dx: number, up: number): readonly [number, number] => [x + dx * s, base - up * s];
  paintLightSpill(p, x + 14 * s, base + 3 * s, 40 * s, 10 * s, 0.3);
  // The nave.
  g.fillStyle = rgbCss(stone);
  g.fillRect(x - 8 * s, base - 30 * s, 44 * s, 30 * s);
  fillPolygon(g, [at(-8, 30), at(14, 52), at(36, 30)], rgbCss(stone));
  g.lineWidth = 2.4 * s;
  g.strokeStyle = rgbCss(look.roof);
  tracePath(g, [at(-11, 27), at(14, 52), at(39, 27)]);
  g.stroke();
  snowBand(p, [at(-11, 28.5), at(14, 53.5), at(39, 28.5)], 5 * s);
  for (const dx of [2, 14, 26]) {
    paintGlow(p, x + dx * s, base - 16 * s, 12 * s, look.windowGlow, 0.3);
    g.fillStyle = rgbCss(look.window);
    g.fillRect(x + (dx - 2.5) * s, base - 22 * s, 5 * s, 14 * s);
    g.beginPath();
    g.arc(x + dx * s, base - 22 * s, 2.5 * s, Math.PI, TAU);
    g.fill();
  }
  g.beginPath();
  g.arc(x + 14 * s, base - 38 * s, 3.6 * s, 0, TAU);
  g.fillStyle = rgbCss(look.window);
  g.fill();
  // The tower and its spire.
  g.fillStyle = rgbCss(mixRgb(stone, look.skyTop, 0.12));
  g.fillRect(x - 24 * s, base - 62 * s, 16 * s, 62 * s);
  g.fillStyle = rgbCss(look.window);
  g.fillRect(x - 18.5 * s, base - 55 * s, 5 * s, 8 * s);
  g.fillStyle = rgbCss(look.door);
  g.fillRect(x - 19.5 * s, base - 11 * s, 7 * s, 11 * s);
  fillPolygon(g, [at(-26, 62), at(-16, 98), at(-6, 62)], rgbCss(look.roof));
  fillPolygon(g, [at(-26, 62), at(-16, 98), at(-17, 62)], rgbCss(look.snow, 0.85));
  snowBand(p, [at(-25, 62), at(-7, 62)], 3.4 * s);
  g.lineWidth = Math.max(1, 1.2 * s);
  g.strokeStyle = rgbCss(look.warm);
  g.beginPath();
  g.moveTo(x - 16 * s, base - 98 * s);
  g.lineTo(x - 16 * s, base - 106 * s);
  g.moveTo(x - 18.6 * s, base - 103 * s);
  g.lineTo(x - 13.4 * s, base - 103 * s);
  g.stroke();
}

/** A water tower on four legs, with a red warning light on top for the scene to blink. */
export function paintWaterTower(p: Painter, x: number, base: number, s: number): void {
  const { g, look } = p;
  const steel = mixRgb(look.roof, look.hillFar, 0.45);
  g.lineCap = 'butt';
  g.lineWidth = Math.max(1, 1.5 * s);
  g.strokeStyle = rgbCss(steel);
  g.beginPath();
  for (const [foot, head] of [
    [-11, -8],
    [-4, -3],
    [4, 3],
    [11, 8],
  ] as const) {
    g.moveTo(x + foot * s, base);
    g.lineTo(x + head * s, base - 46 * s);
  }
  g.moveTo(x - 10.4 * s, base - 9 * s);
  g.lineTo(x + 8.8 * s, base - 33 * s);
  g.moveTo(x + 10.4 * s, base - 9 * s);
  g.lineTo(x - 8.8 * s, base - 33 * s);
  g.stroke();
  const tank = g.createLinearGradient(x - 14 * s, 0, x + 14 * s, 0);
  tank.addColorStop(0, rgbCss(mixRgb(look.trim, look.hillFar, 0.35)));
  tank.addColorStop(1, rgbCss(mixRgb(look.trim, look.hillFar, 0.7)));
  g.fillStyle = tank;
  g.fillRect(x - 14 * s, base - 66 * s, 28 * s, 18 * s);
  g.beginPath();
  g.ellipse(x, base - 48 * s, 14 * s, 5 * s, 0, 0, Math.PI);
  g.fill();
  fillPolygon(
    g,
    [
      [x - 15 * s, base - 66 * s],
      [x, base - 76 * s],
      [x + 15 * s, base - 66 * s],
    ],
    rgbCss(look.roof),
  );
  snowBand(
    p,
    [
      [x - 14 * s, base - 66.5 * s],
      [x, base - 76.5 * s],
      [x + 14 * s, base - 66.5 * s],
    ],
    3.4 * s,
  );
  p.beacons.push({ x, y: base - 80 * s });
}
