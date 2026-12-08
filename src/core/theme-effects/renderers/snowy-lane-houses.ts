// The houses of the Snowy Lane. Five kinds fill the streets behind, each drawn
// from a few shared parts (a wall, a roof under snow, dormers, doors, strings of
// lights) and varied by colour, mirror image and how the owners decorated. Two
// larger ones stand in the side gutters where a feed leaves the view open: a
// brick manor with a tree in its front window, and a farmhouse with a porch, a
// garage and a basketball hoop over the door.

import type { Rgb } from './palette';
import type { LightStyle, Painter, Path, WindowOptions } from './snowy-lane-kit';
import { TAU } from '../digital-rain/math';
import { BLACK, mixRgb, rgbCss } from './palette';
import {
  CLOSE,
  fillPolygon,
  hangBulb,
  hangLights,
  icicleLights,
  NEARBY,
  paintChimney,
  paintDrift,
  paintGlow,
  paintIcicles,
  paintLightSpill,
  paintWindow,
  paintWreath,
  snowBand,
  stringBulbs,
  tracePath,
  warmString,
} from './snowy-lane-kit';
import { paintBush, paintCandyCane } from './snowy-lane-props';

export const HOUSE_KINDS = ['colonial', 'cape', 'cottage', 'tudor', 'ranch'] as const;
export type HouseKind = (typeof HOUSE_KINDS)[number];

export interface HouseStyle {
  readonly wall: Rgb;
  readonly lights: LightStyle;
  /** Share of windows with the lamp off. */
  readonly dark: number;
  /** Mirrors the house, so the same kind does not always face the same way. */
  readonly flip: boolean;
  readonly wreaths: boolean;
}

/** Width of each kind in design units: what it is drawn to, and what a street spaces it by. */
export const HOUSE_WIDTHS: Readonly<Record<HouseKind, number>> = {
  colonial: 150,
  cape: 128,
  cottage: 116,
  tudor: 140,
  ranch: 180,
};

/** Width of the manor in design units. */
export const MANOR_WIDTH = 244;
/**
 * The farmhouse's footprint, in design units from its centre: how far left its garage roof
 * reaches, the middle of the garage door, and where its drive meets the road.
 */
export const FARMHOUSE_LEFT = -139;
export const FARMHOUSE_GARAGE = -90;
export const FARMHOUSE_DRIVE = { from: -134, to: -50 } as const;

interface Roof {
  readonly x0: number;
  readonly x1: number;
  readonly eaveY: number;
  readonly r0: number;
  readonly r1: number;
  readonly ridgeY: number;
}

function paintWall(
  p: Painter,
  x0: number,
  x1: number,
  top: number,
  base: number,
  tone: Rgb,
  s: number,
  boards: boolean,
): void {
  const { g, look } = p;
  const shade = g.createLinearGradient(0, top, 0, base);
  shade.addColorStop(0, rgbCss(tone));
  shade.addColorStop(1, rgbCss(mixRgb(tone, look.skyTop, 0.3)));
  g.fillStyle = shade;
  g.fillRect(x0, top, x1 - x0, base - top);
  if (boards && s >= CLOSE) {
    // Clapboard: a faint shadow under every board.
    g.fillStyle = rgbCss(look.skyTop, 0.13);
    for (let y = top + 5 * s; y < base; y += 5 * s) {
      g.fillRect(x0, y, x1 - x0, Math.max(0.6, 0.7 * s));
    }
  }
}

/**
 * A roof seen from the front, with snow lying on it down to a lip above the eave.
 * `inset` pulls the ridge in from the ends: a little for a gabled roof, more for a hipped one.
 */
function paintSideRoof(
  p: Painter,
  left: number,
  right: number,
  eaveY: number,
  rise: number,
  inset: number,
  s: number,
  over = 7 * s,
): Roof {
  const { g, look, rand } = p;
  const x0 = left - over;
  const x1 = right + over;
  const r0 = left + inset;
  const r1 = right - inset;
  const ridgeY = eaveY - rise;
  fillPolygon(
    g,
    [
      [x0, eaveY + 1.5 * s],
      [r0, ridgeY],
      [r1, ridgeY],
      [x1, eaveY + 1.5 * s],
    ],
    rgbCss(look.roof),
  );
  const lip = 3.2 * s;
  g.beginPath();
  g.moveTo(x0 + lip, eaveY - lip);
  g.lineTo(r0 - 1.5 * s, ridgeY - 2.4 * s);
  g.lineTo(r1 + 1.5 * s, ridgeY - 2.4 * s);
  g.lineTo(x1 - lip, eaveY - lip);
  // Along the eave the snow has slumped unevenly and hangs over the edge in places.
  const scallops = Math.max(3, Math.round((x1 - x0) / (18 * s)));
  const span = (x1 - x0 - lip * 2) / scallops;
  for (let i = scallops; i > 0; i--) {
    const from = x0 + lip + span * i;
    g.quadraticCurveTo(
      from - span / 2,
      eaveY - lip + (1.5 + rand() * 3.5) * s,
      from - span,
      eaveY - lip,
    );
  }
  g.closePath();
  const cover = g.createLinearGradient(0, ridgeY, 0, eaveY);
  cover.addColorStop(0, rgbCss(look.snow));
  cover.addColorStop(1, rgbCss(mixRgb(look.snow, look.snowShade, 0.55)));
  g.fillStyle = cover;
  g.fill();
  snowBand(
    p,
    [
      [r0, ridgeY],
      [r1, ridgeY],
    ],
    4.5 * s,
  );
  return { x0, x1, eaveY, r0, r1, ridgeY };
}

/** A gable end: the triangle of wall, the roof's edge, and a thick band of snow down both slopes. */
function paintGable(
  p: Painter,
  left: number,
  right: number,
  eaveY: number,
  rise: number,
  s: number,
  wall: Rgb,
): Path {
  const { g, look } = p;
  const cx = (left + right) / 2;
  const apexY = eaveY - rise;
  fillPolygon(
    g,
    [
      [left, eaveY + 0.5],
      [cx, apexY],
      [right, eaveY + 0.5],
    ],
    rgbCss(wall),
  );
  const over = 9 * s;
  const drop = (over * rise) / Math.max(1, (right - left) / 2);
  const rake: Path = [
    [left - over, eaveY + drop],
    [cx, apexY],
    [right + over, eaveY + drop],
  ];
  g.lineJoin = 'miter';
  g.lineCap = 'butt';
  g.lineWidth = 4.5 * s;
  g.strokeStyle = rgbCss(look.roof);
  tracePath(g, rake);
  g.stroke();
  snowBand(
    p,
    rake.map(([x, y]) => [x, y - 3 * s] as const),
    8.5 * s,
  );
  return rake;
}

/** How far under a roof's edge a string of lights hangs, in design units. */
const LIGHTS_DROP = 5.5;

/** The line just under a gable's roof edge, where a string of lights is hung. */
function underRake(rake: Path, s: number): Path {
  return rake.map(([x, y]) => [x, y + LIGHTS_DROP * s] as const);
}

/** The line just under a roof's eave, from `from` to `to` or the whole of its length. */
function underEave(roof: Roof, s: number, from = roof.x0 + 2 * s, to = roof.x1 - 2 * s): Path {
  const y = roof.eaveY + LIGHTS_DROP * s;
  return [
    [from, y],
    [to, y],
  ];
}

/** White lights wound up a post or a column. */
function postLights(p: Painter, x: number, foot: number, head: number, s: number): void {
  warmString(
    p,
    [
      [x, foot],
      [x, head],
    ],
    3.2 * s,
    Math.max(1, 1.3 * s),
  );
}

function paintDormer(p: Painter, cx: number, foot: number, s: number, tone: Rgb): void {
  const { g } = p;
  const w = 20 * s;
  const h = 15 * s;
  const rise = 11 * s;
  g.fillStyle = rgbCss(tone);
  g.fillRect(cx - w / 2, foot - h, w, h);
  fillPolygon(
    g,
    [
      [cx - w / 2, foot - h + 0.5],
      [cx, foot - h - rise],
      [cx + w / 2, foot - h + 0.5],
    ],
    rgbCss(tone),
  );
  paintWindow(p, cx, foot - h + s, 10 * s, 11 * s, s, { lit: p.rand() > 0.25, lived: true });
  snowBand(
    p,
    [
      [cx - w / 2 - 3 * s, foot - h + 3 * s],
      [cx, foot - h - rise - s],
      [cx + w / 2 + 3 * s, foot - h + 3 * s],
    ],
    4.6 * s,
  );
}

interface DoorOptions {
  readonly pediment?: boolean;
  readonly wreath?: boolean;
}

function paintDoor(
  p: Painter,
  cx: number,
  base: number,
  w: number,
  h: number,
  s: number,
  options: DoorOptions = {},
): void {
  const { g, look } = p;
  const trim = Math.max(1, 2.6 * s);
  const frame = rgbCss(look.trim);
  g.fillStyle = frame;
  g.fillRect(cx - w / 2 - trim, base - h - trim, w + trim * 2, h + trim);
  if (options.pediment) {
    fillPolygon(
      g,
      [
        [cx - w / 2 - trim * 2.6, base - h - trim * 0.6],
        [cx, base - h - trim * 5.4],
        [cx + w / 2 + trim * 2.6, base - h - trim * 0.6],
      ],
      frame,
    );
  }
  g.fillStyle = rgbCss(look.door);
  g.fillRect(cx - w / 2, base - h, w, h);
  if (w > 14) {
    g.fillStyle = rgbCss(BLACK, 0.18);
    g.fillRect(cx - w * 0.34, base - h * 0.92, w * 0.68, h * 0.36);
    g.fillRect(cx - w * 0.34, base - h * 0.46, w * 0.68, h * 0.36);
    g.fillStyle = rgbCss(look.warm);
    g.fillRect(cx + w * 0.3, base - h * 0.5, Math.max(1, 1.6 * s), Math.max(1, 1.6 * s));
  }
  if (options.wreath) {
    paintWreath(p, cx, base - h * 0.68, Math.max(2, w * 0.27));
  }
}

function paintGarageDoor(
  p: Painter,
  cx: number,
  base: number,
  w: number,
  h: number,
  s: number,
  wreath: boolean,
): void {
  const { g, look } = p;
  const trim = Math.max(1, 2.2 * s);
  g.fillStyle = rgbCss(look.trim);
  g.fillRect(cx - w / 2 - trim, base - h - trim, w + trim * 2, h + trim);
  g.fillStyle = rgbCss(mixRgb(look.trim, look.skyLow, 0.32));
  g.fillRect(cx - w / 2, base - h, w, h);
  g.fillStyle = rgbCss(look.skyTop, 0.22);
  for (let row = 1; row < 4; row++) {
    g.fillRect(cx - w / 2, base - h + (h * row) / 4, w, Math.max(0.7, 0.9 * s));
  }
  // A row of small panes across the top, with the garage light on behind them.
  const pane = w / 5;
  g.fillStyle = rgbCss(look.window, 0.6);
  for (let i = 0; i < 4; i++) {
    g.fillRect(
      cx - w / 2 + pane * (i + 0.5) + pane * 0.1,
      base - h + h * 0.07,
      pane * 0.8,
      h * 0.14,
    );
  }
  if (wreath) {
    paintWreath(p, cx, base - h * 0.56, Math.max(2.4, h * 0.2));
  }
}

/** One of a street house's windows: lit or not by chance, and dressed to suit how close it is. */
function houseWindow(
  p: Painter,
  style: HouseStyle,
  cx: number,
  top: number,
  w: number,
  h: number,
  s: number,
  extra: WindowOptions = {},
): void {
  const { rand } = p;
  const near = s >= NEARBY;
  paintWindow(p, cx, top, w, h, s, {
    lit: rand() >= style.dark,
    wreath: style.wreaths && near,
    shutters: near,
    candle: near && rand() < 0.3,
    lived: rand() < 0.6,
    screen: near && rand() < 0.1,
    ...extra,
  });
}

function bushLights(style: HouseStyle): LightStyle {
  return style.lights === 'icicle' ? 'warm' : style.lights;
}

/** Two storeys, five windows across, a door in the middle under a small pediment. */
function paintColonial(p: Painter, cx: number, base: number, s: number, style: HouseStyle): void {
  const { g, look } = p;
  const width = HOUSE_WIDTHS.colonial * s;
  const left = cx - width / 2;
  const right = cx + width / 2;
  const top = base - 96 * s;
  const rise = 38 * s;
  const dir = style.flip ? -1 : 1;
  paintLightSpill(p, cx, base + 5 * s, width * 0.6, 20 * s);
  paintChimney(p, cx + dir * 56 * s, top - rise - 18 * s, 13 * s, 44 * s, s, look.walls[0]);
  paintWall(p, left, right, top, base, style.wall, s, style.wall !== look.walls[0]);
  const roof = paintSideRoof(p, left, right, top, rise, 9 * s, s);
  g.fillStyle = rgbCss(look.trim);
  g.fillRect(left - 3 * s, top, width + 6 * s, 3.5 * s);
  for (let bay = 0; bay < 5; bay++) {
    const x = left + (width * (bay + 0.5)) / 5;
    houseWindow(p, style, x, top + 13 * s, 15 * s, 22 * s, s);
    if (bay !== 2) {
      houseWindow(p, style, x, top + 55 * s, 15 * s, 25 * s, s);
    }
  }
  paintDrift(p, left, right, base, s);
  paintDoor(p, cx, base, 17 * s, 34 * s, s, { pediment: true, wreath: style.wreaths });
  hangLights(p, style.lights, underEave(roof, s), s);
  paintBush(p, cx - 26 * s, base + 3 * s, 10 * s, bushLights(style));
  paintBush(p, cx + 26 * s, base + 3 * s, 10 * s, bushLights(style));
}

/** A storey and a half: a low wall, a tall roof, and two dormers looking out of it. */
function paintCape(p: Painter, cx: number, base: number, s: number, style: HouseStyle): void {
  const { look } = p;
  const width = HOUSE_WIDTHS.cape * s;
  const left = cx - width / 2;
  const right = cx + width / 2;
  const top = base - 50 * s;
  const rise = 52 * s;
  const dir = style.flip ? -1 : 1;
  paintLightSpill(p, cx, base + 5 * s, width * 0.6, 18 * s);
  paintChimney(p, cx + dir * 34 * s, top - rise - 15 * s, 14 * s, 40 * s, s, look.walls[0]);
  paintWall(p, left, right, top, base, style.wall, s, true);
  const roof = paintSideRoof(p, left, right, top, rise, 5 * s, s);
  paintDormer(p, cx - 32 * s, top - 12 * s, s, style.wall);
  paintDormer(p, cx + 32 * s, top - 12 * s, s, style.wall);
  houseWindow(p, style, cx - 38 * s, top + 13 * s, 20 * s, 23 * s, s);
  houseWindow(p, style, cx + 38 * s, top + 13 * s, 20 * s, 23 * s, s);
  paintDrift(p, left, right, base, s);
  paintDoor(p, cx, base, 17 * s, 33 * s, s, { wreath: style.wreaths });
  hangLights(p, style.lights, underEave(roof, s), s);
  paintBush(p, cx - 60 * s, base + 3 * s, 9 * s, bushLights(style));
}

/** A small house with its gable to the street and lights running up both slopes. */
function paintCottage(p: Painter, cx: number, base: number, s: number, style: HouseStyle): void {
  const { g, look } = p;
  const width = HOUSE_WIDTHS.cottage * s;
  const left = cx - width / 2;
  const right = cx + width / 2;
  const top = base - 60 * s;
  const rise = 58 * s;
  const dir = style.flip ? -1 : 1;
  paintLightSpill(p, cx, base + 5 * s, width * 0.62, 18 * s);
  paintChimney(p, cx + dir * 30 * s, top - rise * 0.62 - 16 * s, 13 * s, 40 * s, s, look.walls[0]);
  paintWall(p, left, right, top, base, style.wall, s, true);
  const rake = paintGable(p, left, right, top, rise, s, style.wall);
  // A round window up in the gable.
  const lit = p.rand() >= style.dark;
  g.beginPath();
  g.arc(cx, top - rise * 0.32, 7 * s, 0, TAU);
  g.fillStyle = rgbCss(lit ? look.window : look.glass);
  g.fill();
  g.lineWidth = Math.max(1, 1.8 * s);
  g.strokeStyle = rgbCss(look.trim);
  g.stroke();
  houseWindow(p, style, cx - 33 * s, top + 17 * s, 20 * s, 25 * s, s);
  houseWindow(p, style, cx + 33 * s, top + 17 * s, 20 * s, 25 * s, s);
  paintDrift(p, left, right, base, s);
  paintDoor(p, cx, base, 18 * s, 36 * s, s, { wreath: style.wreaths });
  hangLights(p, style.lights, underRake(rake, s), s);
}

/** A steep front gable with dark timbers, a long roof beside it and one tall chimney. */
function paintTudor(p: Painter, cx: number, base: number, s: number, style: HouseStyle): void {
  const { g, look } = p;
  const width = HOUSE_WIDTHS.tudor * s;
  const left = cx - width / 2;
  const right = cx + width / 2;
  const top = base - 58 * s;
  const rise = 46 * s;
  const dir = style.flip ? -1 : 1;
  const at = (dx: number): number => cx + dir * dx * s;
  paintLightSpill(p, cx, base + 5 * s, width * 0.6, 18 * s);
  paintChimney(p, at(57), top - rise - 34 * s, 15 * s, 78 * s, s, look.walls[0]);
  paintWall(p, left, right, top, base, style.wall, s, false);
  const roof = paintSideRoof(p, left, right, top, rise, 6 * s, s);
  houseWindow(p, style, at(48), top + 16 * s, 18 * s, 22 * s, s);
  // The front gable stands forward of the rest, in pale plaster crossed with timber.
  const plaster = look.walls[2];
  const gableLeft = at(-36) - 30 * s;
  const gableRight = at(-36) + 30 * s;
  paintWall(p, gableLeft, gableRight, top, base, plaster, s, false);
  const rake = paintGable(p, gableLeft, gableRight, top, 62 * s, s, plaster);
  g.lineWidth = Math.max(1, 2 * s);
  g.strokeStyle = rgbCss(look.bark);
  g.beginPath();
  g.moveTo(at(-36), top - 50 * s);
  g.lineTo(at(-36), top + 2 * s);
  g.moveTo(gableLeft, top + 2 * s);
  g.lineTo(gableRight, top + 2 * s);
  g.moveTo(at(-36), top - 22 * s);
  g.lineTo(gableLeft + 9 * s, top + 2 * s);
  g.moveTo(at(-36), top - 22 * s);
  g.lineTo(gableRight - 9 * s, top + 2 * s);
  g.stroke();
  houseWindow(p, style, at(-36), top + 14 * s, 22 * s, 25 * s, s);
  paintDrift(p, left, right, base, s);
  paintDoor(p, at(14), base, 16 * s, 33 * s, s, { wreath: style.wreaths });
  hangLights(p, style.lights, underRake(rake, s), s);
  // The long roof's eave, from the gable to the far end.
  const eave =
    dir > 0
      ? underEave(roof, s, gableRight + 10 * s)
      : underEave(roof, s, roof.x0 + 2 * s, gableLeft - 10 * s);
  hangLights(p, style.lights, eave, s);
}

/** A long low house with a picture window and the garage under the same roof. */
function paintRanch(p: Painter, cx: number, base: number, s: number, style: HouseStyle): void {
  const { look } = p;
  const width = HOUSE_WIDTHS.ranch * s;
  const left = cx - width / 2;
  const right = cx + width / 2;
  const top = base - 44 * s;
  const rise = 28 * s;
  const dir = style.flip ? -1 : 1;
  const at = (dx: number): number => cx + dir * dx * s;
  paintLightSpill(p, cx, base + 5 * s, width * 0.6, 16 * s);
  paintChimney(p, at(-22), top - rise - 11 * s, 20 * s, 30 * s, s, look.walls[0]);
  paintWall(p, left, right, top, base, style.wall, s, true);
  const roof = paintSideRoof(p, left, right, top, rise, 11 * s, s);
  houseWindow(p, style, at(-48), top + 10 * s, 44 * s, 22 * s, s, { shutters: false });
  houseWindow(p, style, at(-82), top + 13 * s, 12 * s, 16 * s, s);
  paintDrift(p, left, right, base, s);
  paintDoor(p, at(-8), base, 15 * s, 30 * s, s, { wreath: style.wreaths });
  paintGarageDoor(p, at(54), base, 46 * s, 33 * s, s, style.wreaths && s >= NEARBY);
  hangLights(p, style.lights, underEave(roof, s), s);
  paintBush(p, at(-26), base + 3 * s, 9 * s, bushLights(style));
}

const HOUSE_PAINTERS: Readonly<
  Record<HouseKind, (p: Painter, cx: number, base: number, s: number, style: HouseStyle) => void>
> = {
  colonial: paintColonial,
  cape: paintCape,
  cottage: paintCottage,
  tudor: paintTudor,
  ranch: paintRanch,
};

/** Paints one street house standing on `base`, centred on `cx`, at `s` px per design unit. */
export function paintHouse(
  p: Painter,
  kind: HouseKind,
  cx: number,
  base: number,
  s: number,
  style: HouseStyle,
): void {
  HOUSE_PAINTERS[kind](p, cx, base, s, style);
}

/** A swag of evergreen hung between two pins, with a bow at each. */
function paintGarland(p: Painter, x0: number, x1: number, y: number, s: number): void {
  const { g, look } = p;
  g.lineCap = 'round';
  g.lineWidth = 3.2 * s;
  g.strokeStyle = rgbCss(look.wreath);
  g.beginPath();
  g.moveTo(x0, y);
  g.quadraticCurveTo((x0 + x1) / 2, y + 11 * s, x1, y);
  g.stroke();
  g.fillStyle = rgbCss(look.door);
  for (const x of [x0, x1]) {
    g.beginPath();
    g.arc(x, y, 2.3 * s, 0, TAU);
    g.fill();
  }
}

/** The Christmas tree in the front room, seen through the big window: boughs, baubles and a star. */
function paintIndoorTree(p: Painter, x: number, floor: number, height: number, s: number): void {
  const { g, look, scatter } = p;
  const tiers = 4;
  g.fillStyle = rgbCss(mixRgb(look.tree, BLACK, look.light ? 0 : 0.2));
  for (let tier = 0; tier < tiers; tier++) {
    const t = tier / tiers;
    const bottom = floor - height * t * 0.8;
    const half = height * 0.34 * (1 - t * 0.7);
    g.beginPath();
    g.moveTo(x - half, bottom);
    g.lineTo(x, bottom - height * 0.36);
    g.lineTo(x + half, bottom);
    g.closePath();
    g.fill();
    for (let i = 0; i < 4 - tier; i++) {
      hangBulb(
        p,
        x + (scatter() - 0.5) * half * 1.5,
        bottom - height * (0.03 + scatter() * 0.13),
        0.6,
      );
    }
  }
  paintGlow(p, x, floor - height * 1.02, 7 * s, look.warm, 0.9);
  g.fillStyle = rgbCss(look.warm);
  g.fillRect(x - 1.4 * s, floor - height * 1.06, 2.8 * s, 2.8 * s);
  // Presents under it.
  g.fillStyle = rgbCss(look.door);
  g.fillRect(x - height * 0.34, floor - 5 * s, 7 * s, 5 * s);
  g.fillStyle = rgbCss(look.wreath);
  g.fillRect(x + height * 0.16, floor - 4 * s, 6 * s, 4 * s);
}

/**
 * The big brick house: two storeys under a hipped roof, three dormers, a wreath
 * and a candle in every window, a columned porch, and the tree lit in the front room.
 */
export function paintManor(p: Painter, cx: number, base: number, s: number): void {
  const { g, look } = p;
  const width = MANOR_WIDTH * s;
  const left = cx - width / 2;
  const right = cx + width / 2;
  const top = base - 128 * s;
  const rise = 54 * s;
  const brick = look.walls[0];

  paintLightSpill(p, cx, base + 8 * s, width * 0.62, 32 * s);
  paintChimney(p, cx - 74 * s, top - rise - 18 * s, 18 * s, 46 * s, s, brick);
  paintChimney(p, cx + 74 * s, top - rise - 18 * s, 18 * s, 46 * s, s, brick);
  paintWall(p, left, right, top, base, brick, s, false);
  g.fillStyle = rgbCss(mixRgb(look.trim, brick, 0.55));
  g.fillRect(left, base - 7 * s, width, 7 * s);

  const roof = paintSideRoof(p, left, right, top, rise, 34 * s, s, 10 * s);
  for (const dx of [-62, 0, 62]) {
    paintDormer(p, cx + dx * s, top - 12 * s, s, brick);
  }
  g.fillStyle = rgbCss(look.trim);
  g.fillRect(left - 4 * s, top, width + 8 * s, 5 * s);
  paintIcicles(p, roof.x0 + 2 * s, roof.x1 - 2 * s, top + 5 * s, s);

  const bayX = (bay: number): number => left + (width * (bay + 0.5)) / 5;
  for (let bay = 0; bay < 5; bay++) {
    paintWindow(p, bayX(bay), top + 20 * s, 22 * s, 30 * s, s, {
      wreath: true,
      candle: true,
      shutters: true,
      lived: bay === 0 || bay === 2,
      // The television is on behind the fourth window upstairs.
      screen: bay === 3,
    });
    if (bay < 4) {
      paintGarland(p, bayX(bay), bayX(bay + 1), top + 10 * s, s);
    }
  }
  for (const bay of [0, 1]) {
    paintWindow(p, bayX(bay), top + 76 * s, 22 * s, 34 * s, s, {
      wreath: true,
      candle: true,
      shutters: true,
    });
  }
  // The front room: one wide window with the tree standing in it, and somebody walking past.
  const roomX = (bayX(3) + bayX(4)) / 2;
  const roomTop = top + 72 * s;
  const roomH = 40 * s;
  paintWindow(p, roomX, roomTop, 64 * s, roomH, s, {
    mullions: 2,
    passer: true,
    inside: () => paintIndoorTree(p, roomX + 12 * s, roomTop + roomH, roomH * 0.86, s),
  });

  paintDrift(p, left - 6 * s, right + 6 * s, base, s);

  // The porch: two steps, columns either side, a fanlight over the door and a pediment on top.
  const doorBase = base - 7 * s;
  const doorTop = doorBase - 46 * s;
  g.fillStyle = rgbCss(mixRgb(look.trim, look.skyLow, 0.3));
  g.fillRect(cx - 27 * s, base - 3.5 * s, 54 * s, 6 * s);
  g.fillRect(cx - 23 * s, base - 7 * s, 46 * s, 4 * s);
  g.fillStyle = rgbCss(look.snow);
  g.fillRect(cx - 27 * s, base - 4.5 * s, 54 * s, 1.8 * s);
  g.fillStyle = rgbCss(look.trim);
  g.fillRect(cx - 15.5 * s, doorTop - 3 * s, 31 * s, 49 * s);
  g.fillStyle = rgbCss(look.window);
  for (const side of [-1, 1]) {
    g.fillRect(cx + side * 16.5 * s - 2 * s, doorTop + 4 * s, 4 * s, 38 * s);
  }
  paintDoor(p, cx, doorBase, 22 * s, 44 * s, s, { wreath: true });
  g.beginPath();
  g.arc(cx, doorTop - 2 * s, 11 * s, Math.PI, TAU);
  g.closePath();
  g.fillStyle = rgbCss(look.window);
  g.fill();
  g.lineWidth = 1.6 * s;
  g.strokeStyle = rgbCss(look.trim);
  g.stroke();
  paintGlow(p, cx, doorTop + 6 * s, 30 * s, look.windowGlow, 0.3);
  g.fillStyle = rgbCss(look.trim);
  for (const side of [-1, 1]) {
    g.fillRect(
      cx + side * 25 * s - 2.3 * s,
      doorTop - 12 * s,
      4.6 * s,
      doorBase - doorTop + 12 * s,
    );
  }
  g.fillRect(cx - 30 * s, doorTop - 16 * s, 60 * s, 5 * s);
  const pediment: Path = [
    [cx - 32 * s, doorTop - 16 * s],
    [cx, doorTop - 30 * s],
    [cx + 32 * s, doorTop - 16 * s],
  ];
  fillPolygon(g, pediment, rgbCss(look.trim));
  snowBand(
    p,
    pediment.map(([x, y]) => [x, y - 1.5 * s] as const),
    4.6 * s,
  );
  for (const side of [-1, 1]) {
    postLights(p, cx + side * 25 * s, doorBase - 2 * s, doorTop - 11 * s, s);
  }

  // Big bulbs along the eave and up over the roof.
  stringBulbs(p, underEave(roof, s, roof.x0 + 3 * s, roof.x1 - 3 * s), 10.5 * s, 1.5);
  stringBulbs(
    p,
    [
      [roof.x0 + 6 * s, top - 4 * s],
      [roof.r0, roof.ridgeY - 4 * s],
      [roof.r1, roof.ridgeY - 4 * s],
      [roof.x1 - 6 * s, top - 4 * s],
    ],
    12.5 * s,
    1.25,
  );

  // A shovelled path down to the pavement, candy canes along it, and lit bushes under the windows.
  const path = g.createLinearGradient(0, base, 0, base + 34 * s);
  path.addColorStop(0, rgbCss(mixRgb(look.snow, look.windowGlow, look.light ? 0 : 0.3)));
  path.addColorStop(1, rgbCss(mixRgb(look.snow, look.snowShade, 0.55)));
  fillPolygon(
    g,
    [
      [cx - 13 * s, base + 2 * s],
      [cx + 13 * s, base + 2 * s],
      [cx + 24 * s, base + 34 * s],
      [cx - 24 * s, base + 34 * s],
    ],
    path,
  );
  for (const [dx, dy] of [
    [-19, 9],
    [19, 9],
    [-25, 24],
    [25, 24],
  ] as const) {
    paintCandyCane(p, cx + dx * s, base + dy * s, s);
  }
  for (const x of [bayX(0) - 2 * s, bayX(1) + 4 * s, roomX - 22 * s, roomX + 22 * s]) {
    paintBush(p, x, base + 5 * s, 14 * s, 'colour');
  }
}

/**
 * The house across the way: a tall gable over a porch with lights round every
 * post, and a garage alongside with a wreath on the door and a hoop above it.
 */
export function paintFarmhouse(p: Painter, cx: number, base: number, s: number): void {
  const { g, look } = p;
  // White clapboard, paler than anything on the street behind it.
  const wall = mixRgb(look.walls[2], look.trim, 0.42);
  const houseX = cx + 18 * s;
  const width = 136 * s;
  const left = houseX - width / 2;
  const right = houseX + width / 2;
  const top = base - 92 * s;
  const rise = 60 * s;

  // The garage first, since the house stands a little in front of it.
  const garageX = cx + FARMHOUSE_GARAGE * s;
  const garageLeft = left - 82 * s;
  const garageTop = base - 54 * s;
  paintLightSpill(p, garageX, base + 6 * s, 56 * s, 20 * s, 0.24);
  paintWall(p, garageLeft, left + 2 * s, garageTop, base, wall, s, true);
  const garageRoof = paintSideRoof(p, garageLeft, left + 4 * s, garageTop, 28 * s, 6 * s, s);
  paintIcicles(p, garageRoof.x0 + 2 * s, left - 2 * s, garageTop + 2 * s, s);
  paintGarageDoor(p, garageX, base, 56 * s, 40 * s, s, true);
  // The hoop: a board with a square on it, a rim and a net, and snow along the top.
  g.fillStyle = rgbCss(look.trim);
  g.fillRect(garageX - 10 * s, garageTop - 15 * s, 20 * s, 13 * s);
  g.lineWidth = Math.max(1, 1.1 * s);
  g.strokeStyle = rgbCss(look.door);
  g.strokeRect(garageX - 4 * s, garageTop - 9.5 * s, 8 * s, 6 * s);
  g.beginPath();
  g.moveTo(garageX - 5 * s, garageTop - 2.5 * s);
  g.lineTo(garageX + 5 * s, garageTop - 2.5 * s);
  g.stroke();
  g.strokeStyle = rgbCss(look.trim, 0.8);
  g.beginPath();
  for (const dx of [-4.5, -1.5, 1.5, 4.5]) {
    g.moveTo(garageX + dx * s, garageTop - 2.5 * s);
    g.lineTo(garageX + dx * 0.6 * s, garageTop + 4 * s);
  }
  g.stroke();
  snowBand(
    p,
    [
      [garageX - 9 * s, garageTop - 15 * s],
      [garageX + 9 * s, garageTop - 15 * s],
    ],
    3.6 * s,
  );
  for (const side of [-1, 1]) {
    const x = garageX + side * 34 * s;
    paintGlow(p, x, base - 30 * s, 16 * s, look.windowGlow, 0.55);
    g.fillStyle = rgbCss(look.window);
    g.fillRect(x - 1.6 * s, base - 32 * s, 3.2 * s, 4.6 * s);
  }
  stringBulbs(p, underEave(garageRoof, s, garageRoof.x0 + 3 * s, left - 4 * s), 10.5 * s, 1.4);

  paintLightSpill(p, houseX, base + 8 * s, width * 0.66, 28 * s);
  paintChimney(p, houseX + 34 * s, top - rise * 0.5 - 22 * s, 15 * s, 46 * s, s, look.walls[0]);
  paintWall(p, left, right, top, base, wall, s, true);
  const rake = paintGable(p, left, right, top, rise, s, wall);
  paintWindow(p, houseX, top - 34 * s, 14 * s, 19 * s, s, { candle: true, lived: true });
  for (const side of [-1, 1]) {
    paintWindow(p, houseX + side * 30 * s, top + 10 * s, 20 * s, 26 * s, s, {
      wreath: true,
      candle: true,
      shutters: true,
      lived: side < 0,
    });
  }

  // Under the porch: the door, and a wide window somebody walks past now and then.
  const deck = base - 5 * s;
  paintWindow(p, houseX + 26 * s, deck - 34 * s, 36 * s, 26 * s, s, {
    candle: true,
    passer: true,
  });
  paintDoor(p, houseX - 24 * s, deck, 20 * s, 37 * s, s, { wreath: true });
  paintDrift(p, garageLeft - 6 * s, right + 8 * s, base, s);

  const eave = base - 43 * s;
  g.fillStyle = rgbCss(mixRgb(look.trim, look.skyLow, 0.3));
  g.fillRect(left - 9 * s, deck, width + 18 * s, 6 * s);
  g.fillRect(houseX - 38 * s, deck + 5 * s, 28 * s, 4 * s);
  g.fillStyle = rgbCss(look.snow);
  g.fillRect(left - 9 * s, deck - 1.2 * s, width + 18 * s, 2 * s);
  const posts = [left - 4 * s, left + 44 * s, right - 44 * s, right + 4 * s] as const;
  g.fillStyle = rgbCss(look.trim);
  for (const x of posts) {
    g.fillRect(x - 2 * s, eave, 4 * s, deck - eave);
  }
  // Rails between the posts, left open in front of the door.
  for (const [from, to] of [
    [posts[1], posts[2]],
    [posts[2], posts[3]],
  ] as const) {
    g.fillRect(from, deck - 12 * s, to - from, 1.6 * s);
    for (let x = from + 5 * s; x < to; x += 5 * s) {
      g.fillRect(x - 0.6 * s, deck - 12 * s, 1.2 * s, 12 * s);
    }
  }
  fillPolygon(
    g,
    [
      [left - 5 * s, eave - 11 * s],
      [right + 5 * s, eave - 11 * s],
      [right + 11 * s, eave],
      [left - 11 * s, eave],
    ],
    rgbCss(look.roof),
  );
  fillPolygon(
    g,
    [
      [left - 6 * s, eave - 12.5 * s],
      [right + 6 * s, eave - 12.5 * s],
      [right + 10 * s, eave - 3 * s],
      [left - 10 * s, eave - 3 * s],
    ],
    rgbCss(mixRgb(look.snow, look.snowShade, 0.2)),
  );
  g.fillStyle = rgbCss(look.trim);
  g.fillRect(left - 11 * s, eave, width + 22 * s, 2.6 * s);
  paintIcicles(p, left - 10 * s, right + 10 * s, eave + 2.6 * s, s * 0.7);
  icicleLights(p, left - 10 * s, right + 10 * s, eave + 3 * s, s);
  for (const x of posts) {
    postLights(p, x, deck - 2 * s, eave + 5 * s, s);
  }
  stringBulbs(p, underRake(rake, s), 10.5 * s, 1.5);

  // The drive, cleared down to the road.
  const drive = g.createLinearGradient(0, base, 0, base + 46 * s);
  drive.addColorStop(0, rgbCss(mixRgb(look.snow, look.road, 0.5)));
  drive.addColorStop(1, rgbCss(look.road));
  fillPolygon(
    g,
    [
      [garageX - 29 * s, base + 2 * s],
      [garageX + 29 * s, base + 2 * s],
      [cx + FARMHOUSE_DRIVE.to * s, base + 46 * s],
      [cx + FARMHOUSE_DRIVE.from * s, base + 46 * s],
    ],
    drive,
  );
  paintBush(p, right - 14 * s, base + 6 * s, 13 * s, 'warm');
  paintBush(p, right + 10 * s, base + 8 * s, 10 * s, 'warm');
}
