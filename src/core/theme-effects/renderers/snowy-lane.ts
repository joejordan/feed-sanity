// Snowy Lane: a neighbourhood on a winter night, built in depth. A hillside of
// small houses, a street seen over the back gardens, and the near street with
// its two big houses stand on separate planes that slide past one another as
// the pointer moves. Snow falls between them in three depths.
//
// The street is lived in. Coloured bulbs run along every eave and blink in the
// pattern chosen, coming on house by house when the scene starts. Smoke rises
// from the chimneys, televisions flicker, somebody walks past a front window,
// and lamps go off and on as the evening goes: the later the hour on the
// viewer's clock, the more of the street has gone to bed. A train runs along
// the far ridge, a car comes down the road with its headlamps in the snow, and
// now and then a sleigh crosses the moon. How often depends on the date.
//
// Typing steps the lights along and a click sends a flash out through them and
// shakes loose a puff of snow. Typing is only counted: what was typed is never
// read. Wind follows the pointer, so a quick sweep sends the snow sideways.
//
// Two things sit in front of the page instead of behind it: frost in the bottom
// corners of the glass, and a few snowflakes close to the viewer.
//
// The lane is painted once and its layers are blitted each frame.

import type { RandomSource } from '../digital-rain/math';
import type { LightPattern } from '../param-specs';
import type { ForegroundCanvas } from './foreground';
import type { ScenePalette } from './palette';
import type { Scene, SceneFactory, SceneFrame, SceneSpec } from './scene-host';
import type { LaneRect } from './snowy-lane-kit';
import type { LaneLook } from './snowy-lane-look';
import type { LanePlane, Village } from './snowy-lane-village';
import { lampsOutShare, sleighGapSeconds } from '../calendar';
import { clamp, createRandom, easeFactor, lerp, TAU } from '../digital-rain/math';
import { deriveEffectParams, SNOWY_LANE_PARAM_SPECS } from '../model';
import { createRadialSprite, releaseCanvas, wrap } from './canvas';
import { createForegroundLayer } from './foreground';
import { FROST_SIZE, paintFrost } from './frost';
import { derivePalette, mixRgb, rgbCss, WHITE } from './palette';
import { CLOCK_TURN } from './scene-host';
import { resolveLaneLook } from './snowy-lane-look';
import { CAR_HEADLAMP, CAR_TAIL_LAMP } from './snowy-lane-props';
import {
  CAR_BEAM,
  CAR_SCALE,
  CAR_SPRITE,
  paintVillage,
  releaseVillage,
} from './snowy-lane-village';
import { BULB_COLORS, bulbCss, bulbGlow, flicker } from './string-lights';

const laneParams = deriveEffectParams(SNOWY_LANE_PARAM_SPECS, (p) => ({
  snowfall: p.snowfall as number,
  wind: p.wind as number,
  lights: p.lights as LightPattern,
  life: p.life as boolean,
  sleigh: p.sleigh as boolean,
  closeSnow: p.closeSnow as boolean,
  frost: p.frost as boolean,
}));

const laneLook = derivePalette(resolveLaneLook);

interface Flake {
  u: number;
  v: number;
  /** How far the pointer has blown it aside, in CSS px. */
  ox: number;
  oy: number;
  readonly size: number;
  readonly fall: number;
  readonly phase: number;
  readonly sway: number;
}

interface SnowLayerSpec {
  readonly seed: number;
  /** Flakes per 10,000 CSS px² of sky. */
  readonly perArea: number;
  readonly max: number;
  readonly size: readonly [number, number];
  readonly fall: readonly [number, number];
  /** How much of the wind this depth feels. */
  readonly drift: number;
  readonly alpha: number;
  /** Near flakes are soft discs; far ones are single pixels. */
  readonly soft: boolean;
}

/** Far to near. The far snow falls behind the hill, the middle behind the near street. */
const SNOW_LAYERS: readonly [SnowLayerSpec, SnowLayerSpec, SnowLayerSpec] = [
  {
    seed: 71,
    perArea: 1.7,
    max: 340,
    size: [0.9, 1.7],
    fall: [16, 30],
    drift: 0.35,
    alpha: 0.6,
    soft: false,
  },
  {
    seed: 83,
    perArea: 0.85,
    max: 180,
    size: [1.8, 3],
    fall: [30, 56],
    drift: 0.7,
    alpha: 0.85,
    soft: false,
  },
  {
    seed: 97,
    perArea: 0.2,
    max: 44,
    size: [7, 15],
    fall: [58, 96],
    drift: 1,
    alpha: 0.7,
    soft: true,
  },
];

interface SnowLayer extends SnowLayerSpec {
  readonly flakes: Flake[];
  readonly rand: RandomSource;
}

/** A click shakes loose a puff of snow. */
interface Puff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  readonly size: number;
}

/** Sprites and colour strings made for one look, rebuilt only when the theme changes. */
interface LanePaints {
  /** The look these were made for (`LaneLook.key`). */
  readonly key: string;
  /** A snowy morning, when nothing glows. */
  readonly light: boolean;
  readonly halos: ReadonlyArray<HTMLCanvasElement | null>;
  readonly warmHalo: HTMLCanvasElement | null;
  readonly softFlake: HTMLCanvasElement | null;
  readonly smoke: HTMLCanvasElement | null;
  readonly flake: string;
  readonly silhouette: string;
  readonly gold: string;
  readonly sky: string;
  readonly glass: string;
  readonly star: string;
  readonly train: string;
  readonly trainSnow: string;
}

/** Something that crosses the scene now and then. */
interface Passage {
  /** How far across it is (`0..1`), or `null` while there is none. */
  at: number | null;
  /** Seconds until the next one sets out. */
  wait: number;
}

/** What goes on in one plane's windows. */
interface PlaneLife {
  /** How far each lived-in window has faded to dark, and whether its lamp should be off. */
  readonly dark: Float32Array;
  readonly off: Uint8Array;
  /** Somebody walking past each of the plane's walked-past windows. */
  readonly walks: Passage[];
}

/** Flakes wrap this far outside the viewport. */
const WRAP_MARGIN = 20;
/** Sideways speed of the wind in CSS px per second, at its steadiest and in a gust. */
const BREEZE = 22;
const GUST_LIMIT = 300;
/**
 * Nearer flakes are blown aside around the pointer: within this radius, by up to this
 * many CSS px, taking up their new place at this rate per second so none of them jumps.
 */
const BREATH_RADIUS = 120;
const BREATH_REACH = 34;
const BREATH_RATE = 9;
/** `t * (1 - t)^2` peaks at a third of the way out, at this value. */
const BREATH_PEAK = 4 / 27;
const PUFF_COUNT = 14;
const PUFF_SECONDS = 1;
/** A click's flash through the lights: speed in CSS px per second, width and life. */
const FLASH_SPEED = 1100;
const FLASH_WIDTH = 90;
const FLASH_SECONDS = 1.3;
/** How long the lights stay bright after a character is typed. */
const KEY_GLOW_SECONDS = 0.3;
/** How far the near street slides, in CSS px, for a pointer crossing the whole window. */
export const PARALLAX = 22;
/** The lights come on house by house: when the first does, and how long the rest take. */
const SWITCH_ON_START = 0.5;
const SWITCH_ON_SWEEP = 3.4;
/** Width of one house's worth of lights, in design units, for switching them on together. */
const SWITCH_ON_BLOCK = 110;
/** Chimney smoke: puffs to a plume, and how many plumes' worth rise each second. */
const SMOKE_PUFFS = 4;
const SMOKE_RATE = 0.11;
const SLEIGH_SECONDS = 12;
/** How far the sleigh climbs in one crossing, as a share of the viewport height. */
const SLEIGH_CLIMB = 0.24;
/** Seconds before the first sleigh, so it is seen once soon after the theme is chosen. */
const FIRST_SLEIGH = 16;
const TRAIN_SECONDS = 24;
export const FIRST_TRAIN = 40;
const TRAIN_GAP: readonly [number, number] = [170, 280];
const TRAIN_CARS = 6;
/** Size of the train beside the lane's unit: it is a long way off. */
const TRAIN_SCALE = 0.72;
export const CAR_SECONDS = 9;
export const FIRST_CAR = 9;
const CAR_GAP: readonly [number, number] = [50, 110];
const LAMP_SEED = 0x1a_4b_5e_ed;
/** Seconds between one lamp somewhere on the street being switched and the next. */
const LAMP_GAP: readonly [number, number] = [2.5, 7];
const WALK_SECONDS = 4.5;
const WALK_GAP: readonly [number, number] = [14, 40];
/** Large flakes falling in front of the page. */
export const CLOSE_FLAKES = 7;
/** Snowfall density multiplier applied in Calm FX mode. */
const CALM_SNOWFALL_SCALE = 0.45;
/**
 * Where frost grows, and whether each is a right-hand corner: the two bottom corners,
 * clear of whatever a page keeps along its top edge.
 */
const FROST_PLACES = [
  ['bottom:0;left:0', false],
  ['bottom:0;right:0', true],
] as const;
export const FROST_CORNERS = FROST_PLACES.length;
const FROST_FADE_MS = 5000;

function createSnowLayer(spec: SnowLayerSpec): SnowLayer {
  return { ...spec, flakes: [], rand: createRandom(spec.seed) };
}

function makeFlake(layer: SnowLayer): Flake {
  const { rand } = layer;
  return {
    u: rand(),
    v: rand(),
    ox: 0,
    oy: 0,
    size: lerp(layer.size[0], layer.size[1], rand()),
    fall: lerp(layer.fall[0], layer.fall[1], rand()),
    phase: rand() * TAU,
    sway: 4 + rand() * 12,
  };
}

/**
 * Counts down to a passage setting out, or moves the one under way along. Returns true
 * on the frame it sets out, when `nextWait` has just been asked how long until the one after.
 */
function advancePassage(
  pass: Passage,
  dt: number,
  seconds: number,
  nextWait: () => number,
): boolean {
  if (pass.at === null) {
    pass.wait -= dt;
    if (pass.wait > 0) {
      return false;
    }
    pass.at = 0;
    pass.wait = nextWait();
    return true;
  }
  pass.at += dt / seconds;
  if (pass.at >= 1) {
    pass.at = null;
  }
  return false;
}

/**
 * Frost and close snow take their colours from the scheme alone, so they are remade on a
 * light or dark flip and left alone while the theme's other colours change.
 */
function schemeKey(look: LaneLook): string {
  return look.light ? 'light' : 'dark';
}

/** Hands a look's sprites back at once instead of leaving them for the garbage collector. */
function releasePaints(art: LanePaints | null): void {
  if (art) {
    for (const sprite of [...art.halos, art.warmHalo, art.softFlake, art.smoke]) {
      releaseCanvas(sprite);
    }
  }
}

function lanePaints(doc: Document, look: LaneLook): LanePaints {
  return {
    key: look.key,
    light: look.light,
    halos: BULB_COLORS.map((color) =>
      createRadialSprite(doc, 48, [
        [0, rgbCss(color, 0.9)],
        [0.22, rgbCss(color, 0.42)],
        [0.55, rgbCss(color, 0.1)],
        [1, rgbCss(color, 0)],
      ]),
    ),
    warmHalo: createRadialSprite(doc, 48, [
      [0, rgbCss(look.warm, 0.95)],
      [0.25, rgbCss(look.windowGlow, 0.4)],
      [1, rgbCss(look.windowGlow, 0)],
    ]),
    softFlake: createRadialSprite(doc, 32, [
      [0, rgbCss(look.flake, 0.95)],
      [0.3, rgbCss(look.flake, 0.6)],
      [1, rgbCss(look.flake, 0)],
    ]),
    smoke: createRadialSprite(doc, 64, [
      [0, rgbCss(look.smoke, 0.6)],
      [0.5, rgbCss(look.smoke, 0.22)],
      [1, rgbCss(look.smoke, 0)],
    ]),
    flake: rgbCss(look.flake),
    silhouette: rgbCss(look.silhouette),
    gold: rgbCss(look.window),
    sky: rgbCss(look.skyLow),
    glass: rgbCss(look.glass),
    star: rgbCss(look.star),
    train: rgbCss(mixRgb(look.roof, look.hillFar, 0.25)),
    trainSnow: rgbCss(mixRgb(look.snow, look.hillFar, 0.25)),
  };
}

/** One reindeer mid-stride, facing right, drawn around its shoulder. */
function traceReindeer(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  s: number,
  stride: number,
): void {
  c.beginPath();
  c.ellipse(x, y, 7.5 * s, 3.1 * s, -0.08, 0, TAU);
  c.fill();
  c.beginPath();
  c.moveTo(x + 4.5 * s, y - 1.5 * s);
  c.lineTo(x + 9 * s, y - 7 * s);
  c.lineTo(x + 13 * s, y - 6 * s);
  c.lineTo(x + 10 * s, y - 4 * s);
  c.lineTo(x + 7.4 * s, y + 1.4 * s);
  c.closePath();
  c.fill();
  c.beginPath();
  c.moveTo(x + 9.4 * s, y - 7 * s);
  c.lineTo(x + 7.8 * s, y - 11.6 * s);
  c.moveTo(x + 8.6 * s, y - 9.2 * s);
  c.lineTo(x + 10.8 * s, y - 11 * s);
  // Legs gather under the body and reach out again as it gallops.
  const reach = stride * 3 * s;
  c.moveTo(x + 5 * s, y + 2 * s);
  c.lineTo(x + 7 * s + reach, y + 8 * s);
  c.moveTo(x + 3.6 * s, y + 2.2 * s);
  c.lineTo(x + 4.4 * s + reach * 0.6, y + 8.4 * s);
  c.moveTo(x - 5 * s, y + 2 * s);
  c.lineTo(x - 7.4 * s - reach, y + 8 * s);
  c.moveTo(x - 3.6 * s, y + 2.2 * s);
  c.lineTo(x - 5 * s - reach * 0.6, y + 8.4 * s);
  c.stroke();
}

/** The sleigh, its driver and four reindeer in harness, drawn around the sleigh's seat. */
function drawSleigh(c: CanvasRenderingContext2D, s: number, gallop: number): void {
  c.lineWidth = 1.2 * s;
  c.lineCap = 'round';
  // Runner and body.
  c.beginPath();
  c.moveTo(-17 * s, 7 * s);
  c.quadraticCurveTo(-21 * s, 7 * s, -21 * s, 3 * s);
  c.moveTo(-17 * s, 7 * s);
  c.lineTo(11 * s, 7 * s);
  c.quadraticCurveTo(16 * s, 7 * s, 16 * s, 2 * s);
  c.stroke();
  c.beginPath();
  c.moveTo(-15 * s, 5 * s);
  c.lineTo(-17 * s, -5 * s);
  c.quadraticCurveTo(-8 * s, -2 * s, -3 * s, 0);
  c.lineTo(9 * s, 0);
  c.quadraticCurveTo(13 * s, 0, 12 * s, 5 * s);
  c.closePath();
  c.fill();
  // The sack, then the driver in front of it.
  c.beginPath();
  c.arc(-10 * s, -6 * s, 6 * s, 0, TAU);
  c.fill();
  c.beginPath();
  c.ellipse(1 * s, -5 * s, 4.4 * s, 5.6 * s, 0, 0, TAU);
  c.fill();
  c.beginPath();
  c.arc(2.4 * s, -12.4 * s, 2.8 * s, 0, TAU);
  c.fill();
  c.beginPath();
  c.moveTo(0.4 * s, -14 * s);
  c.lineTo(-3.4 * s, -17.4 * s);
  c.lineTo(4.6 * s, -14.6 * s);
  c.closePath();
  c.fill();
  // The reins, then the team, each pair a half stride apart.
  c.beginPath();
  c.moveTo(5 * s, -6 * s);
  c.lineTo(86 * s, -3 * s);
  c.stroke();
  for (let i = 0; i < 4; i++) {
    const bob = Math.sin(gallop + i * 1.4);
    traceReindeer(c, (30 + i * 19) * s, (-1 - bob * 1.4) * s, s, Math.cos(gallop + i * 1.4));
  }
}

const createSnowyLaneCanvas: SceneFactory = (canvas, { foregroundParent }) => {
  const c = canvas.getContext('2d', { alpha: false });
  if (!c) {
    return null;
  }
  const doc = canvas.ownerDocument;
  const [farSnow, midSnow, nearSnow] = SNOW_LAYERS.map(createSnowLayer) as [
    SnowLayer,
    SnowLayer,
    SnowLayer,
  ];
  const rand = createRandom(0xc4_a1_57_0e);
  const puffs: Puff[] = [];
  let paints: LanePaints | null = null;
  let village: Village | null = null;
  /** What goes on in the windows of each of the village's planes. */
  let lives: readonly [PlaneLife, PlaneLife, PlaneLife] | null = null;
  /** What the lane was last painted for. */
  const painted = { look: '', lit: true, w: 0, h: 0, pr: 0 };
  /** Each bulb's brightness this frame, so the halos and the glass draw in two passes. */
  let glows = new Float32Array(0);
  /** Seconds the scene has been moving, which is what the lights switch on by. */
  let age = 0;
  let gust = 0;
  let gallop = 0;
  const sleigh: Passage = { at: null, wait: FIRST_SLEIGH };
  const train: Passage = { at: null, wait: FIRST_TRAIN };
  const car: Passage = { at: null, wait: FIRST_CAR };
  let trainDir = 1;
  let carDir = 1;
  let carKind = 0;
  let untilLamp = LAMP_GAP[1];
  /** Clicks counted so far, or `-1` before the first frame: the host's count outlives a scene. */
  let seenClicks = -1;

  // Everything drawn in front of the page.
  const foreground = createForegroundLayer(doc, foregroundParent);
  let frost: Array<{ readonly canvas: ForegroundCanvas; readonly fade: Animation | null }> = [];
  let frostKey = '';
  let closeFlakes: Array<{ readonly el: HTMLElement; readonly fall: Animation }> = [];
  let closeKey = '';
  let closeRunning: boolean | null = null;
  let closeSpeed = 1;

  const dropFrost = (): void => {
    for (const corner of frost) {
      corner.fade?.finish();
      corner.canvas.release();
    }
    frost = [];
    frostKey = '';
  };

  const dropCloseFlakes = (): void => {
    for (const flake of closeFlakes) {
      // Paused, not cancelled: cancelling rejects the animation's `finished` promise.
      flake.fall.pause();
      foreground.remove(flake.el);
    }
    closeFlakes = [];
    closeKey = '';
    closeRunning = null;
  };

  /** Frost in the two bottom corners, each grown from its own seed. */
  const syncFrost = (look: LaneLook, on: boolean): void => {
    const key = on ? schemeKey(look) : '';
    if (key === frostKey) {
      return;
    }
    dropFrost();
    frostKey = key;
    if (!on) {
      return;
    }
    for (const [index, [place, right]] of FROST_PLACES.entries()) {
      const corner = foreground.addCanvas(place);
      if (!corner) {
        continue;
      }
      corner.resize(FROST_SIZE, FROST_SIZE, 1);
      paintFrost(corner.g, look.frost, 0x0f_05_70 + index * 977, look.light, right, true);
      // Frost forms slowly. The fade runs on the compositor and needs no frame of ours.
      const fade =
        typeof corner.canvas.animate === 'function'
          ? corner.canvas.animate([{ opacity: 0 }, { opacity: 1 }], {
              duration: FROST_FADE_MS,
              easing: 'ease',
              fill: 'backwards',
            })
          : null;
      frost.push({ canvas: corner, fade });
    }
  };

  /**
   * A handful of large soft flakes falling in front of the page, moved by the compositor
   * alone. They fall at `speed` times their own pace, as everything else in the scene does.
   * Returns true when flake elements or their playback state were updated.
   */
  const syncCloseFlakes = (
    look: LaneLook,
    on: boolean,
    running: boolean,
    speed: number,
  ): boolean => {
    let changed = false;
    const key = on ? schemeKey(look) : '';
    if (key !== closeKey) {
      changed = true;
      dropCloseFlakes();
      closeKey = key;
      const tint = rgbCss(look.light ? look.flake : WHITE, look.light ? 0.75 : 0.9);
      const edge = rgbCss(look.light ? look.flake : WHITE, 0);
      for (let i = 0; on && i < CLOSE_FLAKES; i++) {
        const el = doc.createElement('span');
        if (typeof el.animate !== 'function') {
          break;
        }
        const size = 7 + rand() * 9;
        el.style.cssText = `position:absolute;top:-24px;left:${(4 + rand() * 92).toFixed(1)}%;width:${size.toFixed(1)}px;height:${size.toFixed(1)}px;border-radius:50%;background:radial-gradient(circle, ${tint} 0%, ${tint} 22%, ${edge} 70%);`;
        foreground.add(el);
        const sway = 24 + rand() * 46;
        const duration = (11 + rand() * 9) * 1000;
        // How far down is a share of the layer, which is only the window's height on a real page.
        const unit = foregroundParent ? 'cqh' : 'vh';
        const fall = el.animate(
          [
            { transform: 'translate(0, 0)' },
            { transform: `translate(${sway.toFixed(0)}px, 28${unit})`, offset: 0.25 },
            { transform: `translate(${(-sway * 0.4).toFixed(0)}px, 56${unit})`, offset: 0.5 },
            { transform: `translate(${(sway * 0.7).toFixed(0)}px, 84${unit})`, offset: 0.75 },
            { transform: `translate(0, 112${unit})` },
          ],
          { duration, iterations: Number.POSITIVE_INFINITY, delay: -rand() * duration },
        );
        closeFlakes.push({ el, fall });
      }
    }
    if (running === closeRunning && speed === closeSpeed) {
      return changed;
    }
    closeRunning = running;
    closeSpeed = speed;
    for (const flake of closeFlakes) {
      // A still frame shows no close snow: a flake hanging in front of the text is only in the way.
      flake.el.style.visibility = running ? 'visible' : 'hidden';
      flake.fall.playbackRate = speed;
      if (running) {
        flake.fall.play();
      } else {
        flake.fall.pause();
      }
    }
    return true;
  };

  /** Starts a plane's windows off for the hour it is: more of them dark the later it gets. */
  const settlePlane = (
    plane: LanePlane,
    share: number,
    lots: RandomSource,
    alive: boolean,
  ): PlaneLife => {
    const off = Uint8Array.from(plane.windows, () => (lots() < share ? 1 : 0));
    return {
      // With street life switched off nobody is in to turn a lamp out, so all of them start on.
      dark: alive ? Float32Array.from(off) : new Float32Array(off.length),
      off,
      walks: plane.passers.map(() => ({ at: null, wait: lerp(4, WALK_GAP[1], lots()) })),
    };
  };

  /**
   * Paints the lane afresh when its colours, its lights or the window's size change.
   * Painting it takes a few frames' worth of time, so while a window is being dragged or a
   * colour picked the one already painted is kept until things have settled.
   */
  const tendVillage = (look: LaneLook, lit: boolean, alive: boolean, frame: SceneFrame): void => {
    const { view } = frame;
    const fresh =
      painted.look === look.key &&
      painted.lit === lit &&
      painted.w === view.cssWidth &&
      painted.h === view.cssHeight &&
      painted.pr === view.pixelRatio;
    if (fresh || (village && !frame.settled)) {
      return;
    }
    painted.look = look.key;
    painted.lit = lit;
    painted.w = view.cssWidth;
    painted.h = view.cssHeight;
    painted.pr = view.pixelRatio;
    releaseVillage(village);
    village = paintVillage(doc, look, view.cssWidth, view.cssHeight, view.pixelRatio, lit);
    if (!village) {
      lives = null;
      return;
    }
    const share = lampsOutShare(new Date());
    // Drawn from its own seed, so the same hour always finds the same lamps out.
    const lots = createRandom(LAMP_SEED);
    const [hill, street, near] = village.planes;
    const evening: [PlaneLife, PlaneLife, PlaneLife] = [
      settlePlane(hill, share, lots, alive),
      settlePlane(street, share, lots, alive),
      settlePlane(near, share, lots, alive),
    ];
    // A repaint for a new colour finds every window where it was, so the evening carries on
    // from where it had got to: the lamps switched since stay switched, and nobody vanishes.
    const carriesOn = lives?.every((life, index) => {
      const next = evening[index];
      return life.off.length === next?.off.length && life.walks.length === next.walks.length;
    });
    if (!carriesOn) {
      lives = evening;
    }
  };

  /** Now and then somebody on the street switches a lamp: off more often as the night goes on. */
  const switchLamp = (lane: Village, life: readonly PlaneLife[], dt: number): void => {
    untilLamp -= dt;
    if (untilLamp > 0) {
      return;
    }
    untilLamp = lerp(LAMP_GAP[0], LAMP_GAP[1], rand());
    const share = lampsOutShare(new Date());
    let pick = Math.floor(
      rand() * lane.planes.reduce((sum, plane) => sum + plane.windows.length, 0),
    );
    for (const plane of life) {
      if (pick < plane.off.length) {
        plane.off[pick] = rand() < share ? 1 : 0;
        return;
      }
      pick -= plane.off.length;
    }
  };

  /** Moves on everything that happens indoors: lamps fading off and on, and people walking past. */
  const tendStreet = (
    lane: Village,
    life: readonly PlaneLife[],
    alive: boolean,
    frame: SceneFrame,
  ): void => {
    const { dt } = frame;
    if (alive && !frame.still) {
      switchLamp(lane, life, dt);
    }
    // A still frame has no later one to finish a fade in, so its lamps are simply off or on.
    const follow = frame.still ? 1 : easeFactor(7, dt);
    for (const plane of life) {
      const { dark, off } = plane;
      for (let i = 0; i < dark.length; i++) {
        const want = alive ? (off[i] ?? 0) : 0;
        const now = dark[i] ?? 0;
        if (now !== want) {
          const next = now + (want - now) * follow;
          dark[i] = Math.abs(want - next) < 0.02 ? want : next;
        }
      }
      for (const walk of plane.walks) {
        if (alive) {
          advancePassage(walk, dt, WALK_SECONDS, () => lerp(WALK_GAP[0], WALK_GAP[1], rand()));
        } else {
          walk.at = null;
        }
      }
    }
  };

  /** Runs the sleigh, the train and the cars to their own timetables. */
  const advanceTraffic = (sleighs: boolean, alive: boolean, dt: number): void => {
    if (sleighs) {
      // How long until the next sleigh depends on the date.
      advancePassage(
        sleigh,
        dt,
        SLEIGH_SECONDS,
        () => sleighGapSeconds(new Date()) * (0.75 + rand() * 0.5),
      );
      if (sleigh.at !== null) {
        gallop += dt * 9;
      }
    } else {
      sleigh.at = null;
    }
    if (!alive) {
      train.at = null;
      car.at = null;
      return;
    }
    if (advancePassage(train, dt, TRAIN_SECONDS, () => lerp(TRAIN_GAP[0], TRAIN_GAP[1], rand()))) {
      trainDir = rand() < 0.5 ? 1 : -1;
    }
    if (advancePassage(car, dt, CAR_SECONDS, () => lerp(CAR_GAP[0], CAR_GAP[1], rand()))) {
      carDir = rand() < 0.5 ? 1 : -1;
      carKind = Math.floor(rand() * 3);
    }
  };

  /** The sleigh and the gold dust behind it, on a steady climb that crosses the moon's face. */
  const paintSleigh = (lane: Village, art: LanePaints, at: number, frame: SceneFrame): void => {
    const { moon, unit } = lane;
    const pr = frame.view.pixelRatio;
    const travel = frame.view.cssWidth + 300 * unit;
    const pass = (moon.x + 150 * unit) / travel;
    const arc = (t: number): number =>
      moon.y + (pass - t) * frame.view.cssHeight * SLEIGH_CLIMB + Math.sin(t * 9) * 5 * unit;
    const x = -150 * unit + at * travel;
    const y = arc(at);
    const slope = Math.atan2(arc(at + 0.01) - y, 0.01 * travel);
    // The dust is what gets it noticed against the dark, before it reaches the moon.
    c.fillStyle = art.gold;
    for (let i = 1; i <= 9; i++) {
      const back = at - i * 0.006;
      c.globalAlpha = (1 - i / 10) * (art.light ? 0.5 : 0.75);
      const twinkle = (1.2 + Math.sin(gallop * 2 + i * 1.7) * 0.6) * unit;
      c.fillRect(
        -150 * unit + back * travel - 22 * unit,
        arc(back) + Math.sin(i * 2.4) * 3 * unit,
        twinkle,
        twinkle,
      );
    }
    c.globalAlpha = 1;
    const cos = Math.cos(slope) * pr;
    const sin = Math.sin(slope) * pr;
    c.setTransform(cos, sin, -sin, cos, x * pr, y * pr);
    c.fillStyle = art.silhouette;
    c.strokeStyle = art.silhouette;
    drawSleigh(c, unit * 0.9, gallop);
    c.setTransform(pr, 0, 0, pr, 0, 0);
  };

  /** Stars kept out of the painting, each brightening and dimming at its own moment. */
  const paintStars = (lane: Village, art: LanePaints, frame: SceneFrame): void => {
    c.fillStyle = art.star;
    for (const star of lane.stars) {
      const beat = frame.still
        ? 0.6
        : 0.5 + 0.5 * Math.sin(frame.time * 1200 * CLOCK_TURN + star.phase);
      c.globalAlpha = 0.25 + 0.75 * beat * beat;
      c.fillRect(star.x, star.y, star.size, star.size);
    }
    c.globalAlpha = 1;
  };

  /** A train of lit carriages on the far ridge, with snow on its roofs and a lamp at the front. */
  const paintTrain = (lane: Village, art: LanePaints, at: number, w: number): void => {
    const s = lane.unit * TRAIN_SCALE;
    const carriage = 44 * s;
    const pitch = carriage + 3 * s;
    const tall = 9 * s;
    const travel = w + TRAIN_CARS * pitch + 40 * s;
    const nose = trainDir > 0 ? at * travel - 20 * s : w + 20 * s - at * travel;
    const leftOf = (index: number): number =>
      trainDir > 0 ? nose - index * pitch - carriage : nose + index * pitch;
    // Each carriage sits on the rails where it is, so the train bends with the ridge.
    const railOf = (index: number): number => lane.rail(leftOf(index) + carriage / 2);
    c.fillStyle = art.train;
    for (let i = 0; i < TRAIN_CARS; i++) {
      c.fillRect(leftOf(i), railOf(i) - tall, carriage, tall);
    }
    c.fillStyle = art.trainSnow;
    for (let i = 0; i < TRAIN_CARS; i++) {
      c.fillRect(leftOf(i) + s, railOf(i) - tall - s, carriage - 2 * s, 1.3 * s);
    }
    c.fillStyle = art.gold;
    c.globalAlpha = art.light ? 0.7 : 0.95;
    const pane = carriage / 7;
    for (let i = 0; i < TRAIN_CARS; i++) {
      const y = railOf(i);
      for (let k = 0; k < 6; k++) {
        c.fillRect(leftOf(i) + pane * (k + 0.7), y - tall * 0.74, pane * 0.62, tall * 0.34);
      }
    }
    c.globalAlpha = 1;
    if (art.warmHalo && !art.light) {
      const span = 34 * s;
      const y = lane.rail(nose) - tall * 0.5;
      c.globalCompositeOperation = 'lighter';
      c.drawImage(art.warmHalo, nose - span / 2, y - span / 2, span, span);
      c.globalCompositeOperation = 'source-over';
    }
  };

  /** A car on the road along the bottom, its headlamps lighting the snow falling ahead of it. */
  const paintCar = (
    lane: Village,
    art: LanePaints,
    at: number,
    frame: SceneFrame,
    slide: number,
  ): void => {
    const sprite = lane.cars[carKind % Math.max(1, lane.cars.length)];
    if (!sprite) {
      return;
    }
    const s = lane.unit * CAR_SCALE;
    const pr = frame.view.pixelRatio;
    const w = frame.view.cssWidth;
    // It sets out far enough off that its beam is out of sight too, and so drives into view.
    const reach = (CAR_HEADLAMP.x + CAR_BEAM.width) * s;
    const x = carDir > 0 ? at * (w + reach * 2) - reach : w + reach - at * (w + reach * 2);
    // Drawn facing right and mirrored for a car going the other way.
    c.setTransform(pr * carDir, 0, 0, pr, (x + slide) * pr, lane.road * pr);
    if (lane.beam) {
      c.globalCompositeOperation = 'lighter';
      c.drawImage(
        lane.beam.canvas,
        CAR_HEADLAMP.x * s,
        -(CAR_HEADLAMP.up + CAR_BEAM.lamp) * s,
        CAR_BEAM.width * s,
        CAR_BEAM.height * s,
      );
      // Flakes caught in the beam, a different few every moment.
      c.fillStyle = art.flake;
      const step = Math.floor(frame.time * 14);
      for (let i = 0; i < 7; i++) {
        const along = 0.12 + flicker(i, step) * 0.8;
        const across = (flicker(i + 31, step) - 0.3) * along;
        c.globalAlpha = (1 - along) * 0.9;
        c.fillRect(
          (CAR_HEADLAMP.x + along * CAR_BEAM.width) * s,
          (across * CAR_BEAM.height - CAR_HEADLAMP.up) * s,
          1.6 * s,
          1.6 * s,
        );
      }
      c.globalAlpha = 1;
      const tail = art.halos[0];
      if (tail) {
        const span = 24 * s;
        c.drawImage(
          tail,
          CAR_TAIL_LAMP.x * s - span / 2,
          -CAR_TAIL_LAMP.up * s - span / 2,
          span,
          span,
        );
      }
      c.globalCompositeOperation = 'source-over';
    }
    c.drawImage(
      sprite.canvas,
      -CAR_SPRITE.originX * s,
      -CAR_SPRITE.originY * s,
      CAR_SPRITE.width * s,
      CAR_SPRITE.height * s,
    );
  };

  /** Somebody's shadow crossing a lit window, to the right in one and to the left in the next. */
  const paintWalker = (pane: LaneRect, at: number, rightward: boolean): void => {
    const span = pane.w + pane.h * 0.6;
    const x = pane.x - pane.h * 0.3 + (rightward ? at : 1 - at) * span;
    const bob = Math.sin(at * 26) * pane.h * 0.012;
    c.save();
    c.beginPath();
    c.rect(pane.x, pane.y, pane.w, pane.h);
    c.clip();
    c.fillStyle = 'rgba(58,28,20,0.5)';
    c.beginPath();
    c.arc(x, pane.y + pane.h * 0.34 + bob, pane.h * 0.13, 0, TAU);
    c.fill();
    c.beginPath();
    c.ellipse(x, pane.y + pane.h + bob, pane.h * 0.21, pane.h * 0.52, 0, 0, TAU);
    c.fill();
    c.restore();
  };

  /** What shows in one plane's windows: lamps off, televisions on, somebody walking past. */
  const paintWindows = (
    plane: LanePlane,
    life: PlaneLife,
    art: LanePaints,
    frame: SceneFrame,
  ): void => {
    const { windows, screens, passers } = plane;
    c.fillStyle = art.glass;
    for (let i = 0; i < windows.length; i++) {
      const dark = life.dark[i] ?? 0;
      const pane = windows[i];
      if (pane && dark > 0.02) {
        c.globalAlpha = dark * 0.9;
        c.fillRect(pane.x, pane.y, pane.w, pane.h);
      }
    }
    if (!art.light) {
      // A cold light that jumps about over the warm window.
      const { time, still } = frame;
      c.fillStyle = 'rgb(120,170,255)';
      for (let i = 0; i < screens.length; i++) {
        const screen = screens[i];
        if (!screen) {
          continue;
        }
        const jump =
          still || frame.ctx.calm
            ? 0.5
            : 0.5 + 0.5 * Math.sin(time * 9.1 + i * 2.3) * Math.sin(time * 3.7 + 1 + i);
        c.globalAlpha = 0.3 + jump * 0.4;
        c.fillRect(screen.x, screen.y, screen.w, screen.h);
      }
    }
    c.globalAlpha = 1;
    for (let i = 0; i < passers.length; i++) {
      const pane = passers[i];
      const at = life.walks[i]?.at ?? null;
      if (pane && at !== null) {
        paintWalker(pane, at, i % 2 === 0);
      }
    }
  };

  /** Smoke from every chimney on a plane, wandering as it rises and leaning with the wind. */
  const paintSmoke = (plane: LanePlane, art: LanePaints, clock: number): void => {
    if (!art.smoke) {
      return;
    }
    const { chimneys, scale } = plane;
    const lean = gust * 0.06 * plane.depth;
    for (let i = 0; i < chimneys.length; i++) {
      const chimney = chimneys[i];
      if (!chimney) {
        continue;
      }
      for (let k = 0; k < SMOKE_PUFFS; k++) {
        const life = (clock + k / SMOKE_PUFFS + i * 0.37) % 1;
        const span = (12 + life * 38) * scale;
        c.globalAlpha = (1 - life) * Math.min(1, life * 6) * (art.light ? 0.5 : 0.34);
        c.drawImage(
          art.smoke,
          chimney.x + Math.sin(life * 5 + i) * 5 * scale + lean * life - span / 2,
          chimney.y - life * 74 * scale - span / 2,
          span,
          span,
        );
      }
    }
    c.globalAlpha = 1;
  };

  /**
   * Every coloured bulb on a plane: the halos in one additive pass, then the glass. The
   * bulbs come grouped by colour, so the sprite and the brush change only a few times.
   */
  const paintBulbs = (
    lane: Village,
    plane: LanePlane,
    art: LanePaints,
    pattern: LightPattern,
    frame: SceneFrame,
  ): void => {
    const { bulbs, scale } = plane;
    const count = bulbs.length;
    if (count === 0) {
      return;
    }
    if (glows.length < count) {
      glows = new Float32Array(count);
    }
    const { time, keys, click, still } = frame;
    // Typing makes the lights glow for a moment; a click sends a flash out through them.
    const keyGlow = still ? 0 : Math.max(0, 1 - keys.age / KEY_GLOW_SECONDS) * 0.3;
    const flash = still ? 0 : Math.max(0, 1 - click.age / FLASH_SECONDS);
    const flashX = click.x * frame.view.cssWidth;
    const flashReach = click.age * FLASH_SPEED;
    // Each house's timer clicks on a moment after its neighbour's.
    const block = SWITCH_ON_BLOCK * lane.unit;
    const blocks = Math.max(1, lane.width / block);
    const allOn = still || age > SWITCH_ON_START + SWITCH_ON_SWEEP * 1.1;
    const haloed = !art.light;
    if (haloed) {
      c.globalCompositeOperation = 'lighter';
    }
    let alpha = -1;
    for (let i = 0; i < count; i++) {
      const bulb = bulbs[i];
      if (!bulb) {
        continue;
      }
      let glow = 0;
      if (
        allOn ||
        age >= SWITCH_ON_START + (Math.floor(bulb.x / block) / blocks) * SWITCH_ON_SWEEP
      ) {
        glow = bulbGlow(pattern, bulb.index, bulb.tone, time, keys.count) + keyGlow;
        if (flash > 0) {
          const k = (Math.abs(bulb.x - flashX) - flashReach) / FLASH_WIDTH;
          if (k > -2.5 && k < 2.5) {
            glow += Math.exp(-k * k) * flash;
          }
        }
        glow = clamp(glow, 0, 1.6);
      }
      glows[i] = glow;
      const halo = art.halos[bulb.tone];
      if (haloed && halo && glow > 0.05) {
        const span = (9 + glow * 8) * scale * bulb.size;
        const next = Math.min(1, glow * 0.75);
        if (next !== alpha) {
          alpha = next;
          c.globalAlpha = next;
        }
        c.drawImage(halo, bulb.x - span / 2, bulb.y - span / 2, span, span);
      }
    }
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    let brush = '';
    for (let i = 0; i < count; i++) {
      const bulb = bulbs[i];
      if (!bulb) {
        continue;
      }
      const css = bulbCss(bulb.tone, glows[i] ?? 0);
      if (css !== brush) {
        brush = css;
        c.fillStyle = css;
      }
      const dot = Math.max(1.2, 1.9 * scale * bulb.size);
      if (dot < 2.4) {
        c.fillRect(bulb.x - dot / 2, bulb.y - dot / 2, dot, dot);
      } else {
        c.beginPath();
        c.arc(bulb.x, bulb.y, dot / 2, 0, TAU);
        c.fill();
      }
    }
  };

  /** One plane of the lane, slid against the pointer, with everything that moves on it. */
  const paintPlane = (
    lane: Village,
    plane: LanePlane,
    life: PlaneLife,
    art: LanePaints,
    pattern: LightPattern,
    frame: SceneFrame,
    slide: number,
  ): void => {
    const pr = frame.view.pixelRatio;
    c.setTransform(pr, 0, 0, pr, slide * plane.depth * pr, 0);
    c.drawImage(plane.layer.canvas, plane.left, plane.top, plane.width, plane.height);
    paintWindows(plane, life, art, frame);
    paintSmoke(plane, art, (frame.time * SMOKE_RATE) % 1);
    paintBulbs(lane, plane, art, pattern, frame);
    // A warning light, on for half a second in every 2.4: a whole number of blinks per clock wrap.
    const lamp = art.halos[0];
    if (lamp && !art.light && !frame.ctx.calm && (frame.still || frame.time % 2.4 < 0.5)) {
      const span = 13 * lane.unit;
      for (const beacon of plane.beacons) {
        c.drawImage(lamp, beacon.x - span / 2, beacon.y - span / 2, span, span);
      }
    }
  };

  /** One depth of falling snow, carried by the wind and blown clear of the pointer. */
  const paintSnow = (
    art: LanePaints,
    layer: SnowLayer,
    frame: SceneFrame,
    amount: number,
    wind: number,
  ): void => {
    const { pointer, dt } = frame;
    const w = frame.view.cssWidth;
    const h = frame.view.cssHeight;
    const span = h + WRAP_MARGIN * 2;
    // Only the nearer depths answer the pointer.
    const reactive = layer.drift > 0.5;
    const breath = pointer.presence > 0.02 ? (BREATH_REACH / BREATH_PEAK) * pointer.presence : 0;
    const settle = easeFactor(BREATH_RATE, dt);
    const count = Math.min(layer.max, Math.round(((w * h) / 10_000) * layer.perArea * amount));
    while (layer.flakes.length < count) {
      layer.flakes.push(makeFlake(layer));
    }
    c.fillStyle = art.flake;
    c.globalAlpha = layer.alpha * (art.light ? 0.8 : 1);
    for (let i = 0; i < count; i++) {
      const flake = layer.flakes[i];
      if (!flake) {
        continue;
      }
      const v = flake.v + (flake.fall * dt) / span;
      const u = flake.u + (wind * layer.drift * dt) / w;
      // A flake that leaves one edge to come in at the other leaves its push behind with it.
      if (v >= 1 || u < 0 || u >= 1) {
        flake.ox = 0;
        flake.oy = 0;
      }
      flake.v = wrap(v, 1);
      flake.u = wrap(u, 1);
      let x = flake.u * w + Math.sin(flake.v * 14 + flake.phase) * flake.sway;
      let y = flake.v * span - WRAP_MARGIN;
      if (reactive) {
        // Flakes near the pointer are blown clear of it, as if breathed on. The push is
        // nothing at the pointer itself and at the rim, so a flake the pointer passes over
        // is not thrown from one side to the other, and it eases to wherever it is sent.
        let awayX = 0;
        let awayY = 0;
        if (breath > 0) {
          const dx = x - pointer.x;
          const dy = y - pointer.y;
          const near = dx * dx + dy * dy;
          if (near > 0 && near < BREATH_RADIUS * BREATH_RADIUS) {
            const d = Math.sqrt(near);
            const t = d / BREATH_RADIUS;
            const push = (breath * t * (1 - t) ** 2) / d;
            awayX = dx * push;
            awayY = dy * push;
          }
        }
        flake.ox += (awayX - flake.ox) * settle;
        flake.oy += (awayY - flake.oy) * settle;
        x += flake.ox;
        y += flake.oy;
      }
      if (layer.soft && art.softFlake) {
        c.drawImage(art.softFlake, x - flake.size / 2, y - flake.size / 2, flake.size, flake.size);
      } else {
        c.fillRect(x, y, flake.size, flake.size);
      }
    }
    c.globalAlpha = 1;
  };

  /** Snow shaken loose by a click: thrown up, then falling and drifting off on the wind. */
  const paintPuffs = (frame: SceneFrame, clicked: boolean, wind: number): void => {
    const { click, dt, still } = frame;
    if (clicked) {
      for (let i = 0; i < PUFF_COUNT; i++) {
        const angle = -Math.PI / 2 + (rand() - 0.5) * 2.6;
        const speed = 60 + rand() * 170;
        puffs.push({
          x: click.x * frame.view.cssWidth,
          y: click.y * frame.view.cssHeight,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life: 0,
          size: 1.8 + rand() * 2.6,
        });
      }
    }
    for (let i = puffs.length - 1; i >= 0; i--) {
      const puff = puffs[i];
      if (!puff) {
        continue;
      }
      puff.life += dt / PUFF_SECONDS;
      if (puff.life >= 1 || still) {
        puffs.splice(i, 1);
        continue;
      }
      puff.vy += 420 * dt;
      puff.vx += (wind - puff.vx) * easeFactor(1.5, dt);
      puff.x += puff.vx * dt;
      puff.y += puff.vy * dt;
      c.globalAlpha = (1 - puff.life) * 0.9;
      c.fillRect(puff.x, puff.y, puff.size, puff.size);
    }
    c.globalAlpha = 1;
  };

  /** The painting already made, pulled to the window's new shape while a resize is under way. */
  const paintStretched = (lane: Village, w: number, h: number, pr: number): void => {
    c.setTransform((pr * w) / lane.width, 0, 0, (pr * h) / lane.height, 0, 0);
    c.globalCompositeOperation = 'copy';
    c.drawImage(lane.back.canvas, 0, 0, lane.width, lane.backHeight);
    c.globalCompositeOperation = 'source-over';
    for (const plane of lane.planes) {
      c.drawImage(plane.layer.canvas, plane.left, plane.top, plane.width, plane.height);
    }
    c.setTransform(pr, 0, 0, pr, 0, 0);
  };

  const scene: Scene = {
    kind: 'canvas2d',
    maxPixelRatio: 1.25,
    maxPixels: 1_600_000,
    render(frame) {
      const { ctx, palette, view, time, dt, pointer, click, still } = frame;
      const params = laneParams(ctx.effects.backdropParams);
      const look = laneLook(palette);
      const w = view.cssWidth;
      const h = view.cssHeight;
      const pr = view.pixelRatio;
      const calm = ctx.calm === true;
      const streetLife = !calm && params.life;
      const lit = params.lights !== 'off';
      // A still frame shows every bulb lit rather than whichever happened to be dark;
      // Calm mode softens abrupt blinking/chasing strings into a slow gentle fade.
      let pattern: LightPattern = params.lights;
      if (still && lit) {
        pattern = 'steady';
      } else if (calm && (pattern === 'twinkle' || pattern === 'chase')) {
        pattern = 'fade';
      }
      const snowfall = calm ? params.snowfall * CALM_SNOWFALL_SCALE : params.snowfall;

      if (paints?.key !== look.key) {
        releasePaints(paints);
        paints = lanePaints(doc, look);
      }
      const art = paints;
      tendVillage(look, lit, streetLife, frame);
      const lane = village;
      const life = lives;

      // Wind: a slow breeze, plus whatever the pointer stirs up.
      const breeze =
        (Math.sin(time * 190 * CLOCK_TURN) + 0.5 * Math.sin(time * 410 * CLOCK_TURN + 1.7)) *
        BREEZE *
        params.wind;
      const stirred = clamp(pointer.vx * w * 0.5 * pointer.presence, -GUST_LIMIT, GUST_LIMIT);
      gust += (stirred * params.wind - gust) * easeFactor(2.4, dt);
      const wind = breeze + gust;
      const clicked = seenClicks >= 0 && click.count !== seenClicks && !still;
      seenClicks = click.count;

      c.setTransform(pr, 0, 0, pr, 0, 0);
      c.globalAlpha = 1;
      if (!lane || !life) {
        c.globalCompositeOperation = 'source-over';
        c.fillStyle = art.sky;
        c.fillRect(0, 0, w, h);
      } else if (lane.width !== w || lane.height !== h) {
        paintStretched(lane, w, h, pr);
      } else {
        age += dt;
        advanceTraffic(!calm && params.sleigh, streetLife, dt);
        tendStreet(lane, life, streetLife, frame);

        // The painted sky replaces the last frame without a clear. It stops where the
        // hillside takes over, and the planes cover everything below.
        c.globalCompositeOperation = 'copy';
        c.drawImage(lane.back.canvas, 0, 0, w, lane.backHeight);
        c.globalCompositeOperation = 'source-over';
        paintStars(lane, art, frame);
        if (sleigh.at !== null) {
          paintSleigh(lane, art, sleigh.at, frame);
        }
        if (train.at !== null) {
          paintTrain(lane, art, train.at, w);
        }
        paintSnow(art, farSnow, frame, snowfall, wind);

        // Each plane slides against the pointer, the near street furthest.
        const slide = (0.5 - pointer.nx) * pointer.presence * PARALLAX;
        const [hill, street, near] = lane.planes;
        paintPlane(lane, hill, life[0], art, pattern, frame, slide);
        paintPlane(lane, street, life[1], art, pattern, frame, slide);
        c.setTransform(pr, 0, 0, pr, 0, 0);
        paintSnow(art, midSnow, frame, snowfall, wind);
        paintPlane(lane, near, life[2], art, pattern, frame, slide);
        if (car.at !== null) {
          paintCar(lane, art, car.at, frame, slide);
        }
        c.setTransform(pr, 0, 0, pr, 0, 0);
      }

      paintSnow(art, nearSnow, frame, snowfall, wind);
      paintPuffs(frame, clicked, wind);
      c.setTransform(1, 0, 0, 1, 0, 0);

      // In front of the page (reconcile suspension after syncing newly created or resumed flakes).
      syncFrost(look, params.frost);
      const flakesChanged = syncCloseFlakes(
        look,
        !calm && params.closeSnow && snowfall > 0,
        !still,
        ctx.effects.speed,
      );
      foreground.tend(flakesChanged);
    },
    retire() {
      foreground.retire();
    },
    dispose() {
      releaseVillage(village);
      village = null;
      lives = null;
      releasePaints(paints);
      paints = null;
      dropFrost();
      dropCloseFlakes();
      foreground.destroy();
    },
  };
  return scene;
};

/** Static night shown when no canvas context is available at all. */
function snowyLaneCss(palette: ScenePalette): string {
  const look = resolveLaneLook(palette);
  const flake = rgbCss(look.flake, look.light ? 0.7 : 0.85);
  const lamp = (x: number, y: number): string =>
    `radial-gradient(circle at ${x}% ${y}%, ${rgbCss(look.window)} 0 2px, ${rgbCss(look.windowGlow, look.light ? 0 : 0.35)} 3px, transparent 14px)`;
  return [
    lamp(9, 84),
    lamp(17, 87),
    lamp(84, 85),
    lamp(92, 88),
    `radial-gradient(2px 2px at 14% 30%, ${flake}, transparent)`,
    `radial-gradient(1.5px 1.5px at 32% 62%, ${flake}, transparent)`,
    `radial-gradient(2px 2px at 68% 24%, ${flake}, transparent)`,
    `radial-gradient(1.5px 1.5px at 86% 54%, ${flake}, transparent)`,
    `radial-gradient(2px 2px at 52% 44%, ${flake}, transparent)`,
    `radial-gradient(ellipse 90% 16% at 50% 104%, ${rgbCss(look.snow)} 0%, ${rgbCss(look.snow)} 60%, transparent 62%)`,
    `linear-gradient(180deg, ${rgbCss(look.skyTop)} 0%, ${rgbCss(look.skyLow)} 66%, ${rgbCss(mixRgb(look.skyGlow, look.skyLow, 0.3))} 100%)`,
  ].join(', ');
}

export const SNOWY_LANE_SCENE: SceneSpec = {
  factories: [createSnowyLaneCanvas],
  cssFallback: snowyLaneCss,
  fps: 30,
  // The street slides and the snow turns with the pointer, which wants a smoother hand.
  pointerFps: 60,
  startTime: 7,
  trackTyping: true,
  acceptsBursts: true,
};
