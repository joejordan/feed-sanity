// The still part of the Snowy Lane backdrop, painted once per size and theme.
//
// It is built in depth. Furthest off is the sky, the moon and two wooded ridges
// with a railway along the nearer one. In front of that come three planes, each
// on its own transparent layer so the scene can slide them past one another as
// the pointer moves: a hillside of small houses with a church and a water
// tower, a street of houses seen over the back gardens, and the near street,
// where the two big houses stand in the side gutters a feed leaves open and a
// road runs along the bottom of the view.
//
// Painting also reports where the moving parts go, plane by plane: every
// coloured bulb, each chimney, the windows people switch off, the televisions,
// the stars that twinkle, the line the train runs on and the one the cars do.

import type { RandomSource } from '../digital-rain/math';
import type { Layer } from './canvas';
import type { HouseKind, HouseStyle } from './snowy-lane-houses';
import type { LaneBulb, LanePoint, LaneRect, LightStyle, Painter, Path } from './snowy-lane-kit';
import type { LaneLook } from './snowy-lane-look';
import { clamp, createRandom, lerp, smoothstep, TAU } from '../digital-rain/math';
import { createLayer, releaseLayer } from './canvas';
import { mixRgb, rgbCss, WHITE } from './palette';
import {
  FARMHOUSE_DRIVE,
  FARMHOUSE_GARAGE,
  FARMHOUSE_LEFT,
  HOUSE_KINDS,
  HOUSE_WIDTHS,
  MANOR_WIDTH,
  paintFarmhouse,
  paintHouse,
  paintManor,
} from './snowy-lane-houses';
import { createPainter, paintLightSpill, snowBand, tracePath } from './snowy-lane-kit';
import { hazeLook } from './snowy-lane-look';
import {
  paintBareTree,
  paintCar,
  paintChurch,
  paintFence,
  paintFir,
  paintLamp,
  paintLawnFigure,
  paintLightDeer,
  paintMailbox,
  paintSnowman,
  paintWaterTower,
} from './snowy-lane-props';
import { BULB_COLORS } from './string-lights';

export interface LanePlane {
  readonly layer: Layer;
  /** Where the layer sits in the viewport at rest, in CSS px. It is wider than the view. */
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** Share of the pointer's parallax this plane moves by: least on the hill, all of it in the street. */
  readonly depth: number;
  /** CSS px per design unit on this plane: sizes its bulbs, their halos and its chimney smoke. */
  readonly scale: number;
  /** Every coloured bulb, grouped by colour so a frame changes brush as seldom as it can. */
  readonly bulbs: readonly LaneBulb[];
  readonly chimneys: readonly LanePoint[];
  readonly windows: readonly LaneRect[];
  readonly screens: readonly LaneRect[];
  readonly passers: readonly LaneRect[];
  readonly beacons: readonly LanePoint[];
}

export interface LaneStar extends LanePoint {
  readonly size: number;
  readonly phase: number;
}

export interface Village {
  /** The size it was painted for, in CSS px. */
  readonly width: number;
  readonly height: number;
  /**
   * Sky, moon and the far ridges. Opaque, it never moves, and it stops at `backHeight`:
   * below that the planes in front cover every pixel.
   */
  readonly back: Layer;
  readonly backHeight: number;
  /** The planes in front of it: the hillside, the street behind, and the near street. */
  readonly planes: readonly [LanePlane, LanePlane, LanePlane];
  readonly moon: { readonly x: number; readonly y: number; readonly r: number };
  /** Scene unit in CSS px: everything in the lane is sized in multiples of it. */
  readonly unit: number;
  /** The stars left out of the painting so the scene can make them twinkle. */
  readonly stars: readonly LaneStar[];
  /** Height of the railway along the far ridge at `x`. */
  readonly rail: (x: number) => number;
  /** The line the wheels of a passing car run on. */
  readonly road: number;
  /** The cars that pass, facing right, and the light their headlamps throw (none by day). */
  readonly cars: readonly Layer[];
  readonly beam: Layer | null;
}

/** Every plane carries this much extra width either side, so parallax never uncovers an edge. */
export const PLANE_BLEED = 18;

/** Size of a passing car beside the lane's unit. */
export const CAR_SCALE = 1.05;
/** The sprite a passing car is drawn into, and the point in it that sits on the road, in design units. */
export const CAR_SPRITE = { width: 100, height: 48, originX: 50, originY: 44 } as const;
/** The sprite of a headlamp beam, and how far down it the lamp is, in design units. */
export const CAR_BEAM = { width: 170, height: 46, lamp: 12 } as const;

interface PlaneSpec {
  readonly depth: number;
  /** Size of a house on this plane beside one in the near street. */
  readonly scale: number;
  /** How much winter air lies between the viewer and this plane. */
  readonly haze: number;
}

const HILL: PlaneSpec = { depth: 0.25, scale: 0.44, haze: 0.52 };
const STREET: PlaneSpec = { depth: 0.55, scale: 0.7, haze: 0.3 };
const NEAR: PlaneSpec = { depth: 1, scale: 1, haze: 0 };

/** How often a house is lit each way: coloured bulbs most of all, and one in ten not at all. */
const LIGHT_ODDS: ReadonlyArray<readonly [LightStyle, number]> = [
  ['colour', 0.46],
  ['warm', 0.7],
  ['icicle', 0.9],
  ['none', 1],
];

interface OpenPlane {
  readonly spec: PlaneSpec;
  readonly layer: Layer;
  readonly top: number;
  readonly height: number;
  readonly p: Painter;
}

/** Height of the snow at `x` for a line of ground that rolls gently across the width. */
function groundAt(w: number, x: number, level: number, swell: number, phase: number): number {
  const t = x / Math.max(1, w);
  return (
    level + Math.sin(t * 5.1 + phase) * swell + Math.sin(t * 11.7 + phase * 2.3) * swell * 0.35
  );
}

/** Points along a line from `x0` to `x1`: one every `step` px, and one at the end. */
function linePoints(x0: number, x1: number, step: number, yAt: (x: number) => number): Path {
  const points: Array<readonly [number, number]> = [];
  for (let x = x0; x < x1; x += step) {
    points.push([x, yAt(x)]);
  }
  points.push([x1, yAt(x1)]);
  return points;
}

/** Traces everything below a line of ground between `x0` and `x1`, down to `bottom`. */
function traceGround(
  g: CanvasRenderingContext2D,
  x0: number,
  x1: number,
  bottom: number,
  line: (x: number) => number,
): void {
  tracePath(g, [[x0, bottom], ...linePoints(x0, x1, 14, line), [x1, bottom]], true);
}

/** Fills a plane's ground from past its left edge to past its right, shaded top to bottom. */
function fillGround(
  g: CanvasRenderingContext2D,
  w: number,
  bottom: number,
  line: (x: number) => number,
  top: string,
  low: string,
  shadeTop: number,
): void {
  traceGround(g, -PLANE_BLEED, w + PLANE_BLEED, bottom, line);
  const shade = g.createLinearGradient(0, shadeTop, 0, bottom);
  shade.addColorStop(0, top);
  shade.addColorStop(1, low);
  g.fillStyle = shade;
  g.fill();
}

function openPlane(
  doc: Document,
  look: LaneLook,
  w: number,
  ratio: number,
  highest: number,
  bottom: number,
  spec: PlaneSpec,
  lit: boolean,
  seed: number,
): OpenPlane | null {
  // The layer starts on a whole pixel, so blitting it never blurs it.
  const top = Math.floor(highest);
  const height = Math.max(1, Math.ceil(bottom - top));
  const layer = createLayer(doc, w + PLANE_BLEED * 2, height, ratio);
  if (!layer) {
    return null;
  }
  layer.g.translate(PLANE_BLEED, -top);
  return {
    spec,
    layer,
    top,
    height,
    p: createPainter(layer.g, hazeLook(look, spec.haze), seed, lit),
  };
}

function closePlane(open: OpenPlane, w: number, unit: number): LanePlane {
  const { p } = open;
  // A row of houses starts and ends past the edges, so some of what was noted is never seen.
  const seen = (x: number, width = 0): boolean => x + width >= -PLANE_BLEED && x <= w + PLANE_BLEED;
  return {
    layer: open.layer,
    left: -PLANE_BLEED,
    top: open.top,
    width: w + PLANE_BLEED * 2,
    height: open.height,
    depth: open.spec.depth,
    scale: unit * open.spec.scale,
    bulbs: p.bulbs.filter((bulb) => seen(bulb.x)).sort((a, b) => a.tone - b.tone),
    chimneys: p.chimneys.filter((chimney) => seen(chimney.x)),
    windows: p.windows.filter((pane) => seen(pane.x, pane.w)),
    screens: p.screens.filter((pane) => seen(pane.x, pane.w)),
    passers: p.passers.filter((pane) => seen(pane.x, pane.w)),
    beacons: p.beacons.filter((beacon) => seen(beacon.x)),
  };
}

function pick<T>(rand: RandomSource, from: readonly T[]): T {
  return from[Math.min(from.length - 1, Math.floor(rand() * from.length))] as T;
}

/** How one household along a street decorated: wall colour, lights, and how many lamps are on. */
function pickStyle(p: Painter): HouseStyle {
  const { look, rand } = p;
  const roll = rand();
  const lights = LIGHT_ODDS.find(([, upTo]) => roll < upTo)?.[0] ?? 'colour';
  return {
    wall: pick(rand, look.walls),
    lights,
    // The one house with no lights up has nearly everyone out.
    dark: lights === 'none' ? 0.65 : 0.12 + rand() * 0.2,
    flip: rand() < 0.5,
    wreaths: lights !== 'none' && rand() < 0.75,
  };
}

interface RowPlan {
  readonly from: number;
  readonly to: number;
  /** CSS px per design unit for the houses in this row. */
  readonly s: number;
  readonly kinds: readonly HouseKind[];
  /** Least and most space between two houses, in design units. */
  readonly gap: readonly [number, number];
  readonly baseAt: (x: number) => number;
  /** Stretches of the row kept clear for something else. */
  readonly keepClear?: ReadonlyArray<readonly [number, number]>;
  /** Paints whatever stands in the space after a house: trees, a lamp, a fence. */
  readonly between: (x: number, base: number, room: number) => void;
}

/** Lays houses along a row from left to right, never the same kind twice running. */
function layRow(p: Painter, plan: RowPlan): void {
  const { rand } = p;
  let x = plan.from;
  let last: HouseKind | null = null;
  while (x < plan.to) {
    let kind = pick(rand, plan.kinds);
    if (kind === last) {
      kind = plan.kinds[(plan.kinds.indexOf(kind) + 1) % plan.kinds.length] ?? kind;
    }
    const width = HOUSE_WIDTHS[kind] * plan.s;
    const blocked = plan.keepClear?.find(([a, b]) => x + width > a && x < b);
    if (blocked) {
      x = blocked[1];
      continue;
    }
    last = kind;
    const cx = x + width / 2;
    paintHouse(p, kind, cx, plan.baseAt(cx), plan.s, pickStyle(p));
    const room = lerp(plan.gap[0], plan.gap[1], rand()) * plan.s;
    const mid = x + width + room / 2;
    plan.between(mid, plan.baseAt(mid), room);
    x += width + room;
  }
}

interface BackParts {
  readonly moon: Village['moon'];
  readonly stars: LaneStar[];
  readonly rail: Village['rail'];
}

/** The sky, the moon, and two far ridges with woods along them and a railway on the nearer. */
function paintBack(
  g: CanvasRenderingContext2D,
  look: LaneLook,
  w: number,
  bottom: number,
  unit: number,
  ridge: number,
  moonY: number,
): BackParts {
  const rand = createRandom(0x51_1e_47_9d);
  const sky = g.createLinearGradient(0, 0, 0, ridge + 30 * unit);
  sky.addColorStop(0, rgbCss(look.skyTop));
  sky.addColorStop(0.66, rgbCss(look.skyLow));
  sky.addColorStop(1, rgbCss(look.skyGlow));
  g.fillStyle = sky;
  g.fillRect(0, 0, w, bottom);

  const stars: LaneStar[] = [];
  if (!look.light) {
    // The stars have their own stream, so the ridges below are the same by day and by night.
    const sprinkle = createRandom(0x57_a2_5e_ed);
    const count = Math.round(clamp((w * ridge) / 6000, 40, 260));
    g.fillStyle = rgbCss(look.star);
    for (let i = 0; i < count; i++) {
      const size = 0.7 + sprinkle() * 1.1;
      const x = sprinkle() * w;
      const y = sprinkle() * ridge * 0.94;
      const alpha = 0.25 + sprinkle() * 0.65;
      // Every so often a bright one is kept back to twinkle.
      if (i % 11 === 0 && stars.length < 24) {
        stars.push({ x, y, size: size + 0.7, phase: sprinkle() * TAU });
        continue;
      }
      g.globalAlpha = alpha;
      g.fillRect(x, y, size, size);
    }
    g.globalAlpha = 1;
  }

  // Low on the left, above the big house's roof: higher up it would sit behind a sidebar.
  const moon = { x: w * 0.212, y: moonY, r: 32 * unit };
  const halo = g.createRadialGradient(moon.x, moon.y, moon.r * 0.8, moon.x, moon.y, moon.r * 5.5);
  halo.addColorStop(0, rgbCss(look.moon, look.light ? 0.5 : 0.3));
  halo.addColorStop(0.3, rgbCss(look.moon, look.light ? 0.16 : 0.09));
  halo.addColorStop(1, rgbCss(look.moon, 0));
  g.fillStyle = halo;
  g.fillRect(moon.x - moon.r * 5.5, moon.y - moon.r * 5.5, moon.r * 11, moon.r * 11);
  g.beginPath();
  g.arc(moon.x, moon.y, moon.r, 0, TAU);
  g.fillStyle = rgbCss(look.moon, look.light ? 0.85 : 1);
  g.fill();
  // Three faint seas, enough to make it the moon and not a lamp.
  g.fillStyle = rgbCss(look.skyLow, 0.1);
  for (const [dx, dy, r] of [
    [-0.3, -0.2, 0.26],
    [0.26, 0.14, 0.2],
    [-0.08, 0.42, 0.15],
  ] as const) {
    g.beginPath();
    g.arc(moon.x + dx * moon.r, moon.y + dy * moon.r, r * moon.r, 0, TAU);
    g.fill();
  }
  // Thin cloud, lit from behind where it passes under the moon.
  g.fillStyle = rgbCss(look.light ? WHITE : look.moon, look.light ? 0.4 : 0.055);
  for (const [dx, dy, rx] of [
    [70, 46, 150],
    [-90, 70, 120],
    [230, 18, 110],
    [520, 60, 190],
  ] as const) {
    g.beginPath();
    g.ellipse(moon.x + dx * unit, moon.y + dy * unit, rx * unit, 6 * unit, 0, 0, TAU);
    g.fill();
  }

  if (!look.light) {
    // The glow a town throws up into the snow falling over it.
    g.save();
    g.translate(w / 2, ridge + 26 * unit);
    g.scale(1, 0.24);
    const town = g.createRadialGradient(0, 0, 0, 0, 0, w * 0.62);
    town.addColorStop(0, rgbCss(look.windowGlow, 0.2));
    town.addColorStop(0.5, rgbCss(look.windowGlow, 0.07));
    town.addColorStop(1, rgbCss(look.windowGlow, 0));
    g.fillStyle = town;
    g.fillRect(-w, -w, w * 2, w * 2);
    g.restore();
  }

  // Two ridges with woods along their crests: a pale one a long way off, and a nearer one.
  const farLine = (x: number): number => groundAt(w, x, ridge - 30 * unit, 18 * unit, 3.3);
  const nearLine = (x: number): number => groundAt(w, x, ridge, 11 * unit, 0.4);
  const woods = (line: (x: number) => number, tallest: number): void => {
    g.beginPath();
    for (let x = 0; x < w; x += tallest * 0.36) {
      const y = line(x);
      const tall = tallest * (0.4 + rand() * 0.6);
      g.moveTo(x - tallest * 0.24, y + 2);
      g.lineTo(x, y - tall);
      g.lineTo(x + tallest * 0.24, y + 2);
      g.closePath();
    }
    g.fill();
  };
  g.fillStyle = rgbCss(mixRgb(look.hillFar, look.skyLow, 0.5));
  woods(farLine, 13 * unit);
  traceGround(g, 0, w, bottom, farLine);
  g.fill();
  g.fillStyle = rgbCss(mixRgb(look.tree, look.hillFar, 0.5));
  woods(nearLine, 26 * unit);
  traceGround(g, 0, w, bottom, nearLine);
  const slope = g.createLinearGradient(0, ridge - 11 * unit, 0, ridge + 150 * unit);
  slope.addColorStop(0, rgbCss(look.hillFar));
  slope.addColorStop(1, rgbCss(look.hillNear));
  g.fillStyle = slope;
  g.fill();

  // Lights of houses too far off to make out.
  const farLights = Math.round(w / 11);
  for (let i = 0; i < farLights; i++) {
    const x = rand() * w;
    const y = nearLine(x) + (5 + rand() * 46) * unit;
    const coloured = rand() < 0.16;
    const size = 1 + rand() * 0.8;
    g.globalAlpha = look.light ? 0.5 : 0.45 + rand() * 0.5;
    g.fillStyle = rgbCss(coloured ? pick(rand, BULB_COLORS) : look.window);
    g.fillRect(x, y, size, size);
  }
  g.globalAlpha = 1;

  // The railway, cut into the slope just below the woods, with snow along its bank.
  const rail = (x: number): number => nearLine(x) + 12 * unit;
  const track = (lift: number): void => {
    tracePath(
      g,
      linePoints(0, w, 14, (x) => rail(x) - lift),
    );
    g.stroke();
  };
  g.lineWidth = 2.6 * unit;
  g.strokeStyle = rgbCss(mixRgb(look.roof, look.hillFar, 0.4));
  track(-1.3 * unit);
  g.lineWidth = 1.2 * unit;
  g.strokeStyle = rgbCss(mixRgb(look.snow, look.hillFar, 0.62));
  track(0.4 * unit);
  return { moon, stars, rail };
}

/** How far the hillside's upper line can lie below `hillBase`, in design units. */
const HILL_DIP = 11;

/** The hillside: two staggered rows of small houses among firs, a church and a water tower. */
function paintHill(plane: OpenPlane, w: number, unit: number, hillBase: number): void {
  const { p } = plane;
  const { g, look, rand } = p;
  const bottom = plane.top + plane.height;
  // The hill stands higher at the sides, where a feed leaves the view open.
  const upper = (x: number): number =>
    groundAt(w, x, hillBase, 8 * unit, 1.3) -
    smoothstep(0.14, 0.5, Math.abs(x / w - 0.5)) * 26 * unit;
  const lower = (x: number): number => upper(x) + 36 * unit + Math.sin(x / (70 * unit)) * 4 * unit;
  fillGround(
    g,
    w,
    bottom,
    upper,
    rgbCss(look.hillNear),
    rgbCss(look.snowShade),
    hillBase - 34 * unit,
  );

  const churchX = w * 0.065;
  const towerX = w * 0.905;
  paintChurch(p, churchX, upper(churchX) + 3 * unit, 0.62 * unit);
  paintWaterTower(p, towerX, upper(towerX) + 3 * unit, 0.62 * unit);

  const firs =
    (s: number) =>
    (x: number, base: number, room: number): void => {
      const count = room > 34 * s ? 2 : 1;
      for (let i = 0; i < count; i++) {
        paintFir(p, x + (i - (count - 1) / 2) * 18 * s, base + 2 * s, (56 + rand() * 60) * s, s);
      }
    };
  const back = 0.42 * unit;
  layRow(p, {
    from: -PLANE_BLEED - 20 * unit,
    to: w + PLANE_BLEED,
    s: back,
    kinds: ['cottage', 'cape', 'colonial'],
    gap: [22, 70],
    baseAt: (x) => upper(x) + 4 * unit,
    keepClear: [
      [churchX - 26 * unit, churchX + 30 * unit],
      [towerX - 14 * unit, towerX + 14 * unit],
    ],
    between: firs(back),
  });

  fillGround(
    g,
    w,
    bottom,
    lower,
    rgbCss(mixRgb(look.snow, look.hillNear, 0.3)),
    rgbCss(look.snowShade),
    hillBase,
  );
  const front = 0.52 * unit;
  layRow(p, {
    from: -PLANE_BLEED - 60 * unit,
    to: w + PLANE_BLEED,
    s: front,
    kinds: HOUSE_KINDS,
    gap: [26, 80],
    baseAt: (x) => lower(x) + 4 * unit,
    between: (x, base, room) => {
      if (rand() < 0.4) {
        paintLamp(p, x, base + 8 * front, front * 0.9, false);
      }
      firs(front)(x + 10 * front, base, room);
    },
  });
}

/** The next street back, seen over the gardens: every kind of house, bare trees and lamps. */
function paintStreet(plane: OpenPlane, w: number, unit: number, streetBase: number): void {
  const { p } = plane;
  const { g, look, rand } = p;
  const s = STREET.scale * unit;
  const line = (x: number): number => groundAt(w, x, streetBase, 5 * unit, 2.1);
  fillGround(
    g,
    w,
    plane.top + plane.height,
    line,
    rgbCss(look.snow),
    rgbCss(look.snowShade),
    streetBase - 5 * unit,
  );
  layRow(p, {
    from: -PLANE_BLEED - 70 * unit,
    to: w + PLANE_BLEED,
    s,
    kinds: HOUSE_KINDS,
    gap: [30, 78],
    baseAt: (x) => line(x) + 4 * unit,
    between: (x, base, room) => {
      if (rand() < 0.55) {
        paintBareTree(p, x, base + 2 * s, (120 + rand() * 60) * s, s, rand() < 0.6);
      } else {
        paintFir(p, x, base + 2 * s, (80 + rand() * 50) * s, s);
      }
      if (room > 44 * s) {
        paintFence(p, x - room * 0.42, x + room * 0.42, base + 12 * s, s);
      }
      if (rand() < 0.5) {
        paintLawnFigure(p, x - room * 0.5 - 20 * s, base + 14 * s, s, rand() < 0.5);
      }
      if (rand() < 0.45) {
        paintLamp(p, x + room * 0.3, base + 20 * s, s);
      }
    },
  });
}

/**
 * The near street: the manor on the left and the farmhouse on the right, more
 * houses between them for a window wide enough to show them, and along the
 * bottom a pavement, a bank of ploughed snow and the road.
 */
function paintNear(plane: OpenPlane, w: number, h: number, u: number, nearBase: number): void {
  const { p } = plane;
  const { g, look, rand } = p;
  const from = -PLANE_BLEED;
  const to = w + PLANE_BLEED;
  const line = (x: number): number => groundAt(w, x, nearBase - 6 * u, 4 * u, 4.4);
  fillGround(g, w, h, line, rgbCss(look.snow), rgbCss(look.snowShade), nearBase - 10 * u);

  const pavement = nearBase + 34 * u;
  g.fillStyle = rgbCss(mixRgb(look.snow, look.snowShade, 0.42));
  g.fillRect(from, pavement, to - from, 6 * u);

  const manorX = w * 0.135;
  const farmX = w * 0.862;
  const treeX = w * 0.962;
  // What stands between the two big houses is left out when they come too close together.
  const apart = (farmX - manorX) / u;
  const roomy = apart > 330;

  // Trees standing behind the houses.
  if (roomy) {
    paintBareTree(p, manorX - 176 * u, nearBase + 4 * u, 262 * u, u, true);
    paintFir(p, manorX + 152 * u, nearBase + 2 * u, 122 * u, u);
    paintBareTree(p, farmX - 124 * u, nearBase - 2 * u, 196 * u, u);
  }

  // More houses between the two, for a window wide enough that a feed does not cover them.
  const fillFrom = manorX + (MANOR_WIDTH / 2 + 118) * u;
  const fillTo = farmX + (FARMHOUSE_LEFT - 123) * u;
  if (fillTo - fillFrom > 120 * u) {
    layRow(p, {
      from: fillFrom,
      to: fillTo - 100 * u,
      s: u,
      kinds: HOUSE_KINDS,
      gap: [70, 130],
      baseAt: () => nearBase,
      between: (x, base, room) => {
        if (rand() < 0.5) {
          paintFir(p, x, base + 2 * u, (110 + rand() * 60) * u, u);
        } else {
          paintBareTree(p, x, base + 2 * u, (170 + rand() * 60) * u, u, true);
        }
        if (room > 90 * u) {
          paintSnowman(p, x + room * 0.3, base + 22 * u, u);
        }
        paintLamp(p, x - room * 0.3, pavement + 3 * u, u);
      },
    });
  }

  paintManor(p, manorX, nearBase, u);
  paintFarmhouse(p, farmX, nearBase, u);
  paintFir(p, treeX, nearBase + 8 * u, 236 * u, u, true);
  paintFence(p, treeX - 40 * u, to, nearBase + 30 * u, u);

  // In the gardens.
  paintSnowman(p, manorX - 146 * u, nearBase + 27 * u, u * 0.84);
  paintLightDeer(p, farmX + 44 * u, nearBase + 27 * u, u);
  paintLightDeer(p, farmX + 70 * u, nearBase + 31 * u, u * 0.86, -1);
  const garageX = farmX + FARMHOUSE_GARAGE * u;
  paintLightSpill(p, garageX, nearBase + 30 * u, 60 * u, 12 * u, 0.2);
  g.save();
  g.translate(garageX - 2 * u, nearBase + 27 * u);
  paintCar(g, look, u * 0.96, { body: look.cars[0], wagon: true, parked: true });
  g.restore();

  // The road, and the bank the plough left along the kerb, open where the drive comes out.
  const roadTop = nearBase + 45 * u;
  const road = g.createLinearGradient(0, roadTop, 0, h);
  road.addColorStop(0, rgbCss(look.road));
  road.addColorStop(1, rgbCss(mixRgb(look.road, look.rut, 0.45)));
  g.fillStyle = road;
  g.fillRect(from, roadTop, to - from, h - roadTop + 1);
  g.lineCap = 'round';
  g.lineWidth = 2.6 * u;
  for (const [lane, alpha] of [
    [0.3, 0.6],
    [0.48, 0.42],
    [0.7, 0.6],
    [0.88, 0.42],
  ] as const) {
    const y = roadTop + (h - roadTop) * lane;
    tracePath(
      g,
      linePoints(from, to, 60 * u, (x) => y + Math.sin(x / (130 * u) + lane * 9) * 1.6 * u),
    );
    g.strokeStyle = rgbCss(look.rut, alpha);
    g.stroke();
  }
  const bankY = (x: number): number => roadTop - u + Math.sin(x / (46 * u)) * 1.4 * u;
  const driveFrom = farmX + (FARMHOUSE_DRIVE.from - 2) * u;
  const driveTo = farmX + (FARMHOUSE_DRIVE.to + 2) * u;
  snowBand(p, linePoints(from, driveFrom, 22 * u, bankY), 8 * u);
  snowBand(p, linePoints(driveTo, to, 22 * u, bankY), 8 * u);

  // Along the pavement, in front of everything.
  paintMailbox(p, manorX - 40 * u, pavement + 2 * u, u);
  paintMailbox(p, driveTo + 10 * u, pavement + 2 * u, u);
  if (roomy) {
    paintLamp(p, manorX + 132 * u, pavement + 3 * u, u);
    paintLamp(p, farmX - 158 * u, pavement + 3 * u, u);
  }
}

/** Draws the passing cars and the light their headlamps throw, at the lane's own size. */
function paintTraffic(doc: Document, look: LaneLook, unit: number): Pick<Village, 'cars' | 'beam'> {
  const s = unit * CAR_SCALE;
  const cars: Layer[] = [];
  for (const [body, wagon] of [
    [look.cars[1], false],
    [look.cars[2], true],
    [look.cars[0], false],
  ] as const) {
    const sprite = createLayer(doc, CAR_SPRITE.width * s, CAR_SPRITE.height * s, 2);
    if (sprite) {
      sprite.g.translate(CAR_SPRITE.originX * s, CAR_SPRITE.originY * s);
      paintCar(sprite.g, look, s, { body, wagon, parked: false });
      cars.push(sprite);
    }
  }
  const beam = look.light ? null : createLayer(doc, CAR_BEAM.width * s, CAR_BEAM.height * s, 1);
  if (beam) {
    // Three cones laid over one another, so the beam is brightest down its middle.
    const { g } = beam;
    const lamp = CAR_BEAM.lamp * s;
    const far = CAR_BEAM.width * s;
    const deep = CAR_BEAM.height * s;
    for (const [spread, alpha] of [
      [1, 0.1],
      [0.62, 0.13],
      [0.3, 0.16],
    ] as const) {
      const fade = g.createLinearGradient(0, 0, far, 0);
      fade.addColorStop(0, rgbCss(look.warm, alpha * 2.2));
      fade.addColorStop(0.5, rgbCss(look.warm, alpha));
      fade.addColorStop(1, rgbCss(look.warm, 0));
      tracePath(
        g,
        [
          [0, lamp - 1.5 * s],
          [far, lamp - lamp * spread],
          [far, lamp + (deep - lamp) * spread],
          [0, lamp + 1.5 * s],
        ],
        true,
      );
      g.fillStyle = fade;
      g.fill();
    }
  }
  return { cars, beam };
}

/**
 * Paints the whole lane for a `w × h` CSS px viewport at `ratio` backing pixels per CSS px.
 * `lit` is false when the decorative lights are unplugged.
 */
export function paintVillage(
  doc: Document,
  look: LaneLook,
  w: number,
  h: number,
  ratio: number,
  lit = true,
): Village | null {
  const unit = clamp(Math.min(w / 1440, h / 860), 0.5, 1.3);
  const nearBase = h - 86 * unit;
  const streetBase = nearBase - 118 * unit;
  const hillBase = nearBase - 212 * unit;
  const ridge = nearBase - 300 * unit;
  const moonY = Math.max(h * 0.12, nearBase - 455 * unit);
  // The hillside covers everything below its upper line, so the sky need go no lower.
  const backHeight = Math.min(h, Math.ceil(hillBase + (HILL_DIP + 9) * unit));

  const back = createLayer(doc, w, backHeight, ratio);
  const hill = openPlane(
    doc,
    look,
    w,
    ratio,
    hillBase - 120 * unit,
    streetBase + 26 * unit,
    HILL,
    lit,
    0x7a_11_0c_e5,
  );
  const street = openPlane(
    doc,
    look,
    w,
    ratio,
    streetBase - 150 * unit,
    nearBase + 16 * unit,
    STREET,
    lit,
    0x19_94_12_24,
  );
  const near = openPlane(doc, look, w, ratio, nearBase - 300 * unit, h, NEAR, lit, 0x0c_a1_1e_57);
  if (!back || !hill || !street || !near) {
    for (const layer of [back, hill?.layer, street?.layer, near?.layer]) {
      releaseLayer(layer ?? null);
    }
    return null;
  }

  const parts = paintBack(back.g, look, w, backHeight, unit, ridge, moonY);
  paintHill(hill, w, unit, hillBase);
  paintStreet(street, w, unit, streetBase);
  paintNear(near, w, h, unit, nearBase);

  return {
    width: w,
    height: h,
    back,
    backHeight,
    planes: [closePlane(hill, w, unit), closePlane(street, w, unit), closePlane(near, w, unit)],
    moon: parts.moon,
    unit,
    stars: parts.stars,
    rail: parts.rail,
    road: h - 12 * unit,
    ...paintTraffic(doc, look, unit),
  };
}

/** Hands a painted lane's layers back at once instead of leaving them for the garbage collector. */
export function releaseVillage(village: Village | null): void {
  if (!village) {
    return;
  }
  for (const layer of [village.back, village.beam, ...village.cars]) {
    releaseLayer(layer);
  }
  for (const plane of village.planes) {
    releaseLayer(plane.layer);
  }
}
