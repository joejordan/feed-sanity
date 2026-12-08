// Penny Candy: the inside of a sweet shop. Striped wallpaper under warm shop
// light, sweets drifting weightlessly up the page, a slow drizzle of sprinkles,
// and a pile of gumballs along the floor.
//
// The sweets are the playful part. They lean away from the pointer, the
// pinwheel ones spin up while the page scrolls and coast to a stop afterwards,
// and the gumballs are real bodies: a click throws a handful into the air, typing
// drops them in one at a time, the pointer shoves the heap aside, and when the
// floor cannot hold any more the whole pile bursts and a fresh one pours in.
// Typing is only counted: what was typed is never read.
//
// Wallpaper and sweets are painted once and stamped each frame, so a frame is a
// few dozen sprites and one pass of the pile's physics.

import type { RandomSource } from '../digital-rain/math';
import type { Layer } from './canvas';
import type { GumballPointer } from './gumballs';
import type { ScenePalette } from './palette';
import type { CandyLook } from './penny-candy-look';
import type { SweetKind, SweetSprites } from './penny-candy-sprites';
import type { Scene, SceneFactory, SceneSpec } from './scene-host';
import { clamp, createRandom, easeFactor, TAU } from '../digital-rain/math';
import { deriveEffectParams, PENNY_CANDY_PARAM_SPECS } from '../model';
import { createLayer, releaseLayer, wrap } from './canvas';
import { createGumballWorld, gutterX } from './gumballs';
import { derivePalette, rgbCss, WHITE } from './palette';
import { resolveCandyLook, SWEET_TONES } from './penny-candy-look';
import { createSweetSprites, DISC_SHARE, SWEET_KINDS } from './penny-candy-sprites';
import { CLOCK_TURN } from './scene-host';

const candyParams = deriveEffectParams(PENNY_CANDY_PARAM_SPECS, (p) => ({
  sweets: p.sweets as number,
  sprinkles: p.sprinkles as number,
  stripes: p.stripes as number,
  gumballs: p.gumballs as boolean,
  pinwheels: p.pinwheels as boolean,
}));

const candyLook = derivePalette(resolveCandyLook);

interface Sweet {
  readonly kind: SweetKind;
  readonly tone: number;
  readonly u: number;
  /** Height in the room (`0..1`), advanced as the sweet drifts and wrapped at the ends. */
  v: number;
  /** Width across the sweet in CSS px. */
  readonly size: number;
  /** `0` is the far wall, `1` is nearest the viewer. */
  readonly depth: number;
  readonly rise: number;
  readonly swayAmp: number;
  readonly swayRate: number;
  readonly phase: number;
  readonly lean: number;
  /** Rotation in radians, wound on each frame. */
  spin: number;
  /** Idle turn in radians per second. Its sign is also the way a pinwheel spins when the page scrolls. */
  readonly spinRate: number;
  /** Where the pointer has nudged it to, easing back to rest. */
  ox: number;
  oy: number;
}

interface Sprinkle {
  readonly u: number;
  v: number;
  readonly length: number;
  angle: number;
  readonly spin: number;
  readonly fall: number;
  readonly phase: number;
}

interface Sparkle {
  readonly u: number;
  readonly v: number;
  readonly size: number;
  readonly rate: number;
  readonly phase: number;
}

const MAX_SWEETS = 60;
/** Sweets per 10,000 CSS px² of wall. */
const SWEETS_PER_AREA = 0.2;
const MAX_SPRINKLES = 96;
const SPRINKLES_PER_AREA = 0.42;
const SPARKLES = 12;
/** Sweets wrap this far outside the viewport so none pops in or out at an edge. */
const WRAP_MARGIN = 70;
/** Share of sweets kept to the side gutters, where a feed leaves the wall open. */
const GUTTER_SHARE = 0.72;
/** How far the pointer's presence reaches a sweet, and how far it leans away. */
const PUSH_RADIUS = 170;
const PUSH_REACH = 44;
/** How far a click knocks the sweets around it. */
const POP_RADIUS = 240;
const POP_REACH = 60;
/** Pointer parallax of the nearest sweets, in CSS px. */
const PARALLAX = 26;
/** Top spin of a pinwheel while the page scrolls flat out, in radians per second. */
const SCROLL_SPIN = 9;
/** How fast scrolling carries the nearest sweets past, in CSS px per second. */
const SCROLL_DRIFT = 420;
/** Wallpaper stripes: pitch in CSS px and slant in radians. */
const STRIPE_PITCH = 56;
const STRIPE_SLANT = -0.42;
/** Gumballs a click throws, and the fewest seconds between ones dropped by typing. */
export const TOSS_COUNT = 5;
const KEY_DROP_GAP = 0.09;
/** The most clicks one frame answers, however many were counted since the last one. */
const MAX_CLICKS_PER_FRAME = 2;

function makeSweet(rand: RandomSource): Sweet {
  const gutter = gutterX(rand, 1);
  const u = rand() < GUTTER_SHARE ? gutter : rand();
  const depth = 0.3 + rand() * 0.7;
  const kind = SWEET_KINDS[Math.floor(rand() * SWEET_KINDS.length)] ?? 'lollipop';
  const turn = rand() < 0.5 ? 1 : -1;
  return {
    kind,
    tone: Math.floor(rand() * SWEET_TONES),
    u,
    v: rand(),
    size: 22 + depth * 40 + rand() * 8,
    depth,
    rise: (5 + rand() * 9) * (0.4 + depth * 0.6),
    swayAmp: 6 + rand() * 14,
    swayRate: Math.round(180 + rand() * 260) * CLOCK_TURN,
    phase: rand() * TAU,
    lean: (rand() - 0.5) * 0.7,
    spin: rand() * TAU,
    spinRate: turn * (0.08 + rand() * 0.22),
    ox: 0,
    oy: 0,
  };
}

function makeSprinkle(rand: RandomSource): Sprinkle {
  return {
    u: rand(),
    v: rand(),
    length: 6 + rand() * 6,
    angle: rand() * Math.PI,
    spin: (rand() - 0.5) * 1.6,
    fall: 14 + rand() * 22,
    phase: rand() * TAU,
  };
}

/** A four-pointed glint, drawn as four curves pinched to the centre. */
function traceGlint(c: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  c.beginPath();
  c.moveTo(x, y - r);
  c.quadraticCurveTo(x, y, x + r, y);
  c.quadraticCurveTo(x, y, x, y + r);
  c.quadraticCurveTo(x, y, x - r, y);
  c.quadraticCurveTo(x, y, x, y - r);
  c.closePath();
}

/** Paints the shop wall once: the ground colour, slanted stripes and two pools of warm light. */
function paintWallpaper(
  doc: Document,
  look: CandyLook,
  w: number,
  h: number,
  stripes: number,
): Layer | null {
  const layer = createLayer(doc, w, h, 0.5);
  if (!layer) {
    return null;
  }
  const { g } = layer;
  g.fillStyle = rgbCss(look.base);
  g.fillRect(0, 0, w, h);

  if (stripes > 0) {
    const reach = Math.hypot(w, h);
    g.save();
    g.translate(w / 2, h / 2);
    g.rotate(STRIPE_SLANT);
    g.fillStyle = rgbCss(look.stripe, clamp(0.62 * stripes, 0, 1));
    for (let x = -reach; x < reach; x += STRIPE_PITCH) {
      g.fillRect(x, -reach, STRIPE_PITCH / 2, reach * 2);
    }
    g.restore();
  }

  const span = Math.max(w, h);
  for (const [u, strength] of [
    [0.1, 0.62],
    [0.92, 0.5],
  ] as const) {
    const pool = g.createRadialGradient(w * u, -h * 0.08, 0, w * u, -h * 0.08, span * 0.62);
    pool.addColorStop(0, rgbCss(look.glow, (look.light ? 0.7 : 0.2) * strength));
    pool.addColorStop(1, rgbCss(look.glow, 0));
    g.fillStyle = pool;
    g.fillRect(0, 0, w, h);
  }

  // A soft shade along the floor, so the gumballs sit on something.
  const floor = g.createLinearGradient(0, h * 0.82, 0, h);
  floor.addColorStop(0, rgbCss(look.shadow, 0));
  floor.addColorStop(1, rgbCss(look.shadow, look.light ? 0.1 : 0.3));
  g.fillStyle = floor;
  g.fillRect(0, h * 0.82, w, h * 0.18);
  return layer;
}

const createPennyCandyCanvas: SceneFactory = (canvas) => {
  const c = canvas.getContext('2d');
  if (!c) {
    return null;
  }
  const doc = canvas.ownerDocument;
  const rand = createRandom(0x5e_e7_ca_4d);
  const sweets: Sweet[] = [];
  const sprinkles: Sprinkle[] = [];
  const sparkles: Sparkle[] = Array.from({ length: SPARKLES }, () => ({
    u: rand(),
    v: rand(),
    size: 4 + rand() * 6,
    rate: Math.round(700 + rand() * 900) * CLOCK_TURN,
    phase: rand() * TAU,
  }));
  const world = createGumballWorld(0x9a_11_b0_05, SWEET_TONES);
  let sprites: SweetSprites | null = null;
  let wallpaper: Layer | null = null;
  let wallpaperKey = '';
  // Colours as canvas strings, rebuilt only when the theme changes.
  let toneCss: readonly string[] = [];
  let creamCss = '';
  let glintCss = '';
  let scrollSpin = 0;
  let seenClicks = 0;
  let seenKeys = 0;
  let sinceKeyDrop = KEY_DROP_GAP;

  const scene: Scene = {
    kind: 'canvas2d',
    maxPixelRatio: 1.25,
    maxPixels: 1_200_000,
    render({ ctx, palette, view, time, dt, pointer, click, scroll, keys, still }) {
      const params = candyParams(ctx.effects.backdropParams);
      const look = candyLook(palette);
      const w = view.cssWidth;
      const h = view.cssHeight;
      const pr = view.pixelRatio;

      if (sprites?.key !== look.key) {
        sprites?.release();
        sprites = createSweetSprites(doc, look);
        toneCss = look.candy.map((tone) => rgbCss(tone));
        creamCss = rgbCss(look.cream);
        glintCss = rgbCss(look.light ? WHITE : look.cream);
      }
      const wallKey = `${look.key}|${w}|${h}|${params.stripes}`;
      if (wallKey !== wallpaperKey) {
        wallpaperKey = wallKey;
        releaseLayer(wallpaper);
        wallpaper = paintWallpaper(doc, look, w, h, params.stripes);
      }

      c.setTransform(pr, 0, 0, pr, 0, 0);
      c.globalAlpha = 1;
      if (wallpaper) {
        // The wall covers every pixel, so it replaces the last frame without a clear.
        c.globalCompositeOperation = 'copy';
        c.drawImage(wallpaper.canvas, 0, 0, w, h);
        c.globalCompositeOperation = 'source-over';
      } else {
        c.fillStyle = rgbCss(look.base);
        c.fillRect(0, 0, w, h);
      }

      const area = (w * h) / 10_000;
      const reactive = pointer.presence > 0.02;
      const span = h + WRAP_MARGIN * 2;

      // Scrolling winds the pinwheels up and carries the sweets past; both ease off after.
      const spinTarget = params.pinwheels ? scroll.velocity * SCROLL_SPIN : 0;
      scrollSpin += (spinTarget - scrollSpin) * easeFactor(3, dt);
      if (Math.abs(scrollSpin) < 0.002) {
        scrollSpin = 0;
      }

      // A click knocks the sweets around it outward; they drift back on their own. Clicks
      // made while nothing was moving are not answered late, and a backlog (after a pause
      // or a remount) never counts for more than a quick double click.
      const clicks = still ? 0 : Math.min(click.count - seenClicks, MAX_CLICKS_PER_FRAME);
      seenClicks = click.count;
      const popped = clicks > 0;
      const popX = click.x * w;
      const popY = click.y * h;

      const sweetCount = Math.min(MAX_SWEETS, Math.round(area * SWEETS_PER_AREA * params.sweets));
      while (sweets.length < sweetCount) {
        sweets.push(makeSweet(rand));
      }
      const pushEase = easeFactor(6, dt);

      const drawSweets = (near: boolean): void => {
        for (let i = 0; i < sweetCount; i++) {
          const sweet = sweets[i];
          if (!sweet || sweet.depth >= 0.62 !== near) {
            continue;
          }
          const restX =
            sweet.u * w +
            Math.sin(time * sweet.swayRate + sweet.phase) * sweet.swayAmp -
            (pointer.nx - 0.5) * pointer.presence * PARALLAX * sweet.depth;
          const restY = sweet.v * span - WRAP_MARGIN;

          let pushX = 0;
          let pushY = 0;
          if (reactive) {
            const dx = restX - pointer.x;
            const dy = restY - pointer.y;
            const d = Math.hypot(dx, dy) || 1;
            if (d < PUSH_RADIUS) {
              const k = 1 - d / PUSH_RADIUS;
              const reach = k * k * PUSH_REACH * pointer.presence;
              pushX = (dx / d) * reach;
              pushY = (dy / d) * reach;
            }
          }
          sweet.ox += (pushX - sweet.ox) * pushEase;
          sweet.oy += (pushY - sweet.oy) * pushEase;
          if (popped) {
            const dx = restX - popX;
            const dy = restY - popY;
            const d = Math.hypot(dx, dy) || 1;
            if (d < POP_RADIUS) {
              const reach = (1 - d / POP_RADIUS) * POP_REACH;
              sweet.ox += (dx / d) * reach;
              sweet.oy += (dy / d) * reach;
            }
          }

          const x = restX + sweet.ox;
          const y = restY + sweet.oy;
          // Lollipops and peppermints are the pinwheels: scrolling winds them the way they idle.
          const pinwheel = sweet.kind === 'lollipop' || sweet.kind === 'peppermint';
          const wound = pinwheel ? scrollSpin * Math.sign(sweet.spinRate) : 0;
          sweet.spin += (sweet.spinRate + wound) * dt;
          sweet.v = wrap(
            sweet.v - ((sweet.rise + scroll.velocity * SCROLL_DRIFT * sweet.depth) * dt) / span,
            1,
          );

          const sprite = sprites?.get(sweet.kind, sweet.tone);
          if (!sprite) {
            continue;
          }
          const drawn = sweet.size / (DISC_SHARE * 2);
          // Far sweets are smaller rather than fainter: a see-through sweet looks washed out.
          c.globalAlpha = 0.8 + sweet.depth * 0.2;
          if (sweet.kind === 'lollipop') {
            // The stick hangs still while the sweet on the end of it turns.
            const lean = sweet.lean + Math.sin(time * sweet.swayRate + sweet.phase) * 0.1;
            const cos = Math.cos(lean) * pr;
            const sin = Math.sin(lean) * pr;
            c.setTransform(cos, sin, -sin, cos, x * pr, y * pr);
            c.fillStyle = creamCss;
            c.fillRect(-sweet.size * 0.04, 0, sweet.size * 0.08, sweet.size * 1.3);
          }
          const cos = Math.cos(sweet.spin) * pr;
          const sin = Math.sin(sweet.spin) * pr;
          c.setTransform(cos, sin, -sin, cos, x * pr, y * pr);
          c.drawImage(sprite, -drawn / 2, -drawn / 2, drawn, drawn);
        }
        c.setTransform(pr, 0, 0, pr, 0, 0);
        c.globalAlpha = 1;
      };

      drawSweets(false);

      // Sprinkles: short round-ended strokes, one path per colour.
      const sprinkleCount = Math.min(
        MAX_SPRINKLES,
        Math.round(area * SPRINKLES_PER_AREA * params.sprinkles),
      );
      while (sprinkles.length < sprinkleCount) {
        sprinkles.push(makeSprinkle(rand));
      }
      if (sprinkleCount > 0) {
        c.lineCap = 'round';
        c.lineWidth = 3.2;
        c.globalAlpha = look.light ? 0.9 : 0.8;
        const tones = Math.max(1, toneCss.length);
        for (let tone = 0; tone < tones; tone++) {
          c.strokeStyle = toneCss[tone] ?? '#fff';
          c.beginPath();
          for (let i = tone; i < sprinkleCount; i += tones) {
            const sprinkle = sprinkles[i];
            if (!sprinkle) {
              continue;
            }
            sprinkle.v = wrap(sprinkle.v + (sprinkle.fall * dt) / span, 1);
            sprinkle.angle += sprinkle.spin * dt;
            const x = sprinkle.u * w + Math.sin(sprinkle.v * 9 + sprinkle.phase) * 12;
            const y = sprinkle.v * span - WRAP_MARGIN;
            const dx = (Math.cos(sprinkle.angle) * sprinkle.length) / 2;
            const dy = (Math.sin(sprinkle.angle) * sprinkle.length) / 2;
            c.moveTo(x - dx, y - dy);
            c.lineTo(x + dx, y + dy);
          }
          c.stroke();
        }
        c.globalAlpha = 1;
      }

      drawSweets(true);

      // The gumball pile.
      if (params.gumballs) {
        world.resize(w, h);
        const seedCount = Math.round(clamp(w / 62, 9, 26));
        if (world.balls.length === 0) {
          world.pour(seedCount);
        }
        if (clicks > 0) {
          world.toss(popX, popY, TOSS_COUNT * clicks);
        }
        const typed = keys.count - seenKeys;
        sinceKeyDrop += dt;
        if (typed > 0 && sinceKeyDrop >= KEY_DROP_GAP && !still) {
          sinceKeyDrop = 0;
          world.pour(1, 0.04);
        }
        if (still) {
          world.settle();
          if (world.balls.length === 0) {
            // A burst caught mid-air has run its course: a still frame shows the fresh pile.
            world.pour(seedCount);
            world.settle();
          }
        } else {
          const hand: GumballPointer | null = reactive
            ? { x: pointer.x, y: pointer.y, vx: pointer.vx * w, vy: pointer.vy * h }
            : null;
          world.step(dt, hand);
        }
        for (const ball of world.balls) {
          const sprite = sprites?.get('gumball', ball.tone);
          if (sprite) {
            const drawn = ball.r / DISC_SHARE;
            c.drawImage(sprite, ball.x - drawn / 2, ball.y - drawn / 2, drawn, drawn);
          }
        }
      } else if (world.balls.length > 0) {
        world.clear();
      }
      seenKeys = keys.count;

      // Glints of sugar catching the light.
      c.fillStyle = glintCss;
      for (const sparkle of sparkles) {
        const pulse = Math.max(0, Math.sin(time * sparkle.rate + sparkle.phase));
        if (pulse < 0.05) {
          continue;
        }
        c.globalAlpha = pulse ** 3 * (look.light ? 0.95 : 0.7);
        traceGlint(c, sparkle.u * w, sparkle.v * h, sparkle.size * (0.6 + pulse * 0.4));
        c.fill();
      }

      c.globalAlpha = 1;
      c.setTransform(1, 0, 0, 1, 0, 0);
    },
    dispose() {
      sprites?.release();
      sprites = null;
      releaseLayer(wallpaper);
      wallpaper = null;
      world.clear();
    },
  };
  return scene;
};

/** Static wall shown when no canvas context is available at all. */
function pennyCandyCss(palette: ScenePalette): string {
  const look = resolveCandyLook(palette);
  const ball = (tone: number, x: number, y: number, r: number): string => {
    const color = rgbCss(look.candy[tone] ?? WHITE);
    return `radial-gradient(circle at ${x}% ${y}%, ${color} 0 ${r}px, transparent ${r + 1}px)`;
  };
  return [
    ball(4, 6, 97, 15),
    ball(2, 11, 98, 12),
    ball(0, 16, 97, 14),
    ball(3, 86, 98, 13),
    ball(5, 91, 97, 15),
    ball(1, 96, 98, 12),
    `repeating-linear-gradient(114deg, ${rgbCss(look.base)} 0 28px, ${rgbCss(look.stripe)} 28px 56px)`,
  ].join(', ');
}

export const PENNY_CANDY_SCENE: SceneSpec = {
  factories: [createPennyCandyCanvas],
  cssFallback: pennyCandyCss,
  fps: 30,
  startTime: 5,
  trackScroll: true,
  trackTyping: true,
  acceptsBursts: true,
};
