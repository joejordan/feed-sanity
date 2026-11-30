// Nebula: a deep-space sky. Glowing gas clouds and a galaxy band sit furthest
// back, three depths of coloured stars drift over them at different rates, a few
// bright stars carry diffraction spikes, a planet's lit horizon rises from one
// corner, and meteors cross now and then. Stars near the cursor link into
// constellations, and a click sends a ripple of starlight outward.
//
// The sky is generated once (`starfield-nebula.ts`) and blitted each frame, so
// the per-frame work is one scaled image, a rectangle per star and a few sprites.

import type { Layer } from './canvas';
import type { Rgb, ScenePalette } from './palette';
import type { Scene, SceneFactory, SceneSpec } from './scene-host';
import type { StarfieldLook } from './starfield-look';
import type { SkyBuilder, SkyRamp } from './starfield-nebula';
import { clamp, createRandom, lerp } from '../digital-rain/math';
import { deriveEffectParams, STARFIELD_PARAM_SPECS } from '../model';
import { createLayer, createRadialSprite, releaseLayer } from './canvas';
import { derivePalette, mixRgb, rgbCss, WHITE } from './palette';
import { resolveStarfieldLook } from './starfield-look';
import {
  BAND_OFFSET,
  BAND_SLOPE,
  CORE_U,
  createSkyBuilder,
  paintSky,
  SKY_ASPECT,
  SKY_HEIGHT,
  SKY_WIDTH,
} from './starfield-nebula';

const starfieldParams = deriveEffectParams(STARFIELD_PARAM_SPECS, (p) => ({
  density: p.density as number,
  nebula: p.nebula as number,
  planet: p.planet as boolean,
  constellations: p.constellations as boolean,
  shootingStars: p.shootingStars as boolean,
}));

const starfieldLook = derivePalette(resolveStarfieldLook);

type Tone = 0 | 1 | 2 | 3;

interface Star {
  /** Position in sky space (`0..1`), the same space the nebula is painted in. */
  readonly u: number;
  readonly v: number;
  readonly size: number;
  readonly alpha: number;
  readonly rate: number;
  readonly phase: number;
  readonly tone: Tone;
}

interface StarLayerSpec {
  readonly seed: number;
  readonly max: number;
  readonly size: readonly [number, number];
  readonly alpha: readonly [number, number];
  /** Share of stars gathered along the galaxy band. */
  readonly band: number;
  /** Share of stars packed into the open cluster. */
  readonly cluster: number;
  /** Stars per 10,000 CSS px² of sky. */
  readonly perArea: number;
  /** Parallax depth: `0` is pinned to the nebula, `1` is the nearest star layer. */
  readonly depth: number;
  /** Lively layers twinkle and brighten near the pointer. */
  readonly lively: boolean;
  /** Draws a soft coloured halo instead of a hard dot. */
  readonly glow: boolean;
}

interface StarLayer extends StarLayerSpec {
  /** Stars made so far; the layer grows to the count a frame asks for and no further. */
  readonly stars: Star[];
  /** Star indices grouped by tone (ascending), so each tone is one fillStyle pass. */
  readonly byTone: number[][];
  /** Makes the next star. The sequence is fixed by the layer's seed. */
  readonly next: () => Star;
}

const LAYER_SPECS: readonly StarLayerSpec[] = [
  {
    seed: 11,
    max: 3400,
    size: [0.55, 1],
    alpha: [0.26, 0.66],
    band: 0.56,
    cluster: 0.03,
    perArea: 4.4,
    depth: 0.28,
    lively: false,
    glow: false,
  },
  {
    seed: 23,
    max: 1200,
    size: [1, 1.55],
    alpha: [0.58, 0.98],
    band: 0.3,
    cluster: 0.07,
    perArea: 1.5,
    depth: 0.56,
    lively: true,
    glow: false,
  },
  {
    seed: 37,
    max: 240,
    size: [1.5, 2.3],
    alpha: [0.72, 1],
    band: 0.12,
    cluster: 0.05,
    perArea: 0.3,
    depth: 1,
    lively: true,
    glow: true,
  },
];

/** Bright named stars with diffraction spikes: `[u, v, tone, scale]`, kept out of the reading column. */
const HERO_STARS: ReadonlyArray<readonly [number, number, Tone, number]> = [
  [0.062, 0.175, 0, 1],
  [0.215, 0.665, 2, 0.74],
  [0.935, 0.115, 1, 0.86],
  [0.957, 0.455, 0, 0.66],
  [0.705, 0.91, 3, 0.72],
  [0.345, 0.062, 1, 0.56],
  [0.575, 0.955, 0, 0.5],
];

/** A tight open cluster of young stars, top right. */
const CLUSTER_U = 0.892;
const CLUSTER_V = 0.3;

/** The sky is drawn slightly oversized so parallax never uncovers an edge. */
const OVERSCAN = 1.06;
/** Pointer parallax travel of the nearest star layer, in CSS px. */
const PARALLAX = 38;
/** Slow idle sway of the nearest star layer, in CSS px. */
const SWAY = 30;
/**
 * The host wraps the scene clock every hour (`CLOCK_WRAP_SECONDS` in scene-host.ts).
 * Each sway term turns a whole number of times in that hour, so the sky and the
 * planet sit in the same place on both sides of the wrap instead of jumping.
 */
const CLOCK_TURN = (Math.PI * 2) / 3600;
const SWAY_X_RATE = 26 * CLOCK_TURN;
const SWAY_X_SLOW_RATE = 11 * CLOCK_TURN;
const SWAY_Y_RATE = 21 * CLOCK_TURN;
/** How far the nebula itself moves, relative to the nearest star layer. */
const SKY_DEPTH = 0.2;
/** The hero stars sit just behind the nearest star layer. */
const HERO_DEPTH = 0.8;
/** The planet sits in front of everything. */
const PLANET_DEPTH = 1.5;

/** Share of the pan a layer at `depth` follows: the nebula's own at `0`, all of it at `1`. */
function travel(depth: number): number {
  return SKY_DEPTH + depth * (1 - SKY_DEPTH);
}

/** Stars this far outside the viewport are skipped; it covers the widest flaring halo. */
const CULL_MARGIN = 16;

const LINK_RADIUS = 220;
const LINK_DISTANCE = 136;
const MAX_LINKED = 28;
/** A click's ring of starlight: lifetime, speed in CSS px per second, and ring thickness. */
const WAVE_SECONDS = 1.6;
const WAVE_SPEED = 520;
const WAVE_WIDTH = 74;
/** Milliseconds of sky building per slice, so a mount never blocks the page. */
const SKY_BUILD_BUDGET_MS = 8;
/**
 * Shortest gap between two slices of sky work (building or recolouring). The host
 * paints outside the frame loop too, on mount and on every theme update, and this
 * keeps those paints, and a colour picker being dragged, from stacking the work up.
 */
const SKY_WORK_GAP_MS = 30;
const SKY_FADE_SECONDS = 0.7;

function createStarLayer(spec: StarLayerSpec): StarLayer {
  const rand = createRandom(spec.seed);
  const gauss = (): number => rand() + rand() + rand() - 1.5;
  const next = (): Star => {
    const place = rand();
    let u = rand();
    let v = rand();
    if (place < spec.cluster) {
      u = CLUSTER_U + gauss() * 0.02;
      v = CLUSTER_V + gauss() * 0.034;
    } else if (place < spec.cluster + spec.band) {
      // Band stars crowd toward the galactic core, as the unresolved glow does.
      if (rand() < 0.4) {
        u = CORE_U + gauss() * 0.16;
      }
      v = BAND_OFFSET + BAND_SLOPE * u + gauss() * 0.075;
    }
    const toneRoll = rand();
    let tone: Tone = 3;
    if (toneRoll < 0.27) {
      tone = 0;
    } else if (toneRoll < 0.66) {
      tone = 1;
    } else if (toneRoll < 0.88) {
      tone = 2;
    }
    return {
      u,
      v,
      size: lerp(spec.size[0], spec.size[1], rand()),
      alpha: lerp(spec.alpha[0], spec.alpha[1], rand()),
      rate: 0.5 + rand() * 1.7,
      phase: rand() * Math.PI * 2,
      tone,
    };
  };
  return { ...spec, stars: [], byTone: [[], [], [], []], next };
}

/** Makes stars until the layer holds `count`. Small viewports never pay for the rest. */
function growStarLayer(layer: StarLayer, count: number): void {
  while (layer.stars.length < count) {
    const star = layer.next();
    layer.byTone[star.tone]?.push(layer.stars.length);
    layer.stars.push(star);
  }
}

function glowSprite(doc: Document, color: Rgb, light: boolean): HTMLCanvasElement | null {
  return createRadialSprite(
    doc,
    48,
    light
      ? [
          [0, rgbCss(color, 0.9)],
          [0.16, rgbCss(color, 0.55)],
          [0.4, rgbCss(color, 0.08)],
          [1, rgbCss(color, 0)],
        ]
      : [
          [0, rgbCss(WHITE, 1)],
          [0.1, rgbCss(WHITE, 0.85)],
          [0.22, rgbCss(color, 0.5)],
          [0.5, rgbCss(color, 0.12)],
          [1, rgbCss(color, 0)],
        ],
  );
}

const FLARE_SIZE = 192;

/** Four long diffraction spikes and four short ones, as a telescope would draw a bright star. */
function flareSprite(doc: Document, color: Rgb): HTMLCanvasElement | null {
  const layer = createLayer(doc, FLARE_SIZE, FLARE_SIZE);
  if (!layer) {
    return null;
  }
  const { g } = layer;
  const half = FLARE_SIZE / 2;
  const spike = (length: number, strength: number): void => {
    const grad = g.createLinearGradient(-length, 0, length, 0);
    grad.addColorStop(0, rgbCss(color, 0));
    grad.addColorStop(0.42, rgbCss(color, 0.3 * strength));
    grad.addColorStop(0.5, rgbCss(WHITE, strength));
    grad.addColorStop(0.58, rgbCss(color, 0.3 * strength));
    grad.addColorStop(1, rgbCss(color, 0));
    g.fillStyle = grad;
    g.globalAlpha = 0.3;
    g.fillRect(-length, -1.8, length * 2, 3.6);
    g.globalAlpha = 1;
    g.fillRect(-length, -0.6, length * 2, 1.2);
  };
  g.translate(half, half);
  for (let i = 0; i < 4; i++) {
    const long = i % 2 === 0;
    spike(long ? half : half * 0.34, long ? 0.95 : 0.5);
    g.rotate(Math.PI / 4);
  }
  return layer.canvas;
}

interface StarPaints {
  /** The look these were made for (`StarfieldLook.key`). */
  readonly key: string;
  readonly tones: readonly string[];
  readonly link: string;
  readonly glows: ReadonlyArray<HTMLCanvasElement | null>;
  /** Diffraction spikes for the hero stars; the halo under them carries each star's colour. */
  readonly flare: HTMLCanvasElement | null;
  readonly meteorGlow: HTMLCanvasElement | null;
}

function starPaints(doc: Document, look: StarfieldLook): StarPaints {
  return {
    key: look.key,
    tones: look.tones.map((tone) => rgbCss(tone)),
    link: rgbCss(look.link),
    glows: look.tones.map((tone) => glowSprite(doc, tone, look.light)),
    flare: look.light ? null : flareSprite(doc, look.tones[0]),
    meteorGlow: glowSprite(doc, look.meteorHead, look.light),
  };
}

interface Meteor {
  x: number;
  y: number;
  readonly vx: number;
  readonly vy: number;
  life: number;
  readonly ttl: number;
  readonly length: number;
  readonly girth: number;
}

/** The planet is painted at half resolution: all of it is soft except the rim, which is drawn live. */
const PLANET_SCALE = 0.5;
/** How far sway and parallax can carry the planet, so its sprite never shows a cut edge. */
const PLANET_BLEED = (SWAY + PARALLAX / 2) * PLANET_DEPTH;

interface PlanetSprite {
  readonly layer: Layer;
  /** Sprite box in CSS px. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  /** Stroke for the lit edge, fading out toward the night side. */
  readonly rim: CanvasGradient;
}

/** Paints the planet's horizon once, lit from the galactic core off to its right. */
function paintPlanet(
  doc: Document,
  c: CanvasRenderingContext2D,
  look: StarfieldLook,
  w: number,
  h: number,
): PlanetSprite | null {
  const unit = Math.min(w, h);
  const radius = unit * 1.05;
  const rise = unit * 0.17;
  const reach = unit * 0.1;
  const cx = w * 0.13;
  const cy = h + radius - rise;
  const chord = Math.sqrt(Math.max(0, radius ** 2 - (radius - rise) ** 2));
  const chordLow = Math.sqrt(Math.max(0, radius ** 2 - (radius - rise - PLANET_BLEED) ** 2));
  const x = Math.max(-PLANET_BLEED, cx - chordLow - reach);
  const y = cy - radius - reach;
  const width = Math.min(w + PLANET_BLEED, cx + chordLow + reach) - x;
  const height = h + PLANET_BLEED - y;
  const layer = createLayer(doc, width, height, PLANET_SCALE);
  if (!layer) {
    return null;
  }
  const { g } = layer;
  const { planetBody: body, planetGlow: glowColor, planetRim: rimColor, light } = look;
  g.translate(-x, -y);

  // The glow is centred a little toward the light, so the body hides it on the far side.
  const lift = radius * 0.011;
  const glow = g.createRadialGradient(
    cx + lift * 0.92,
    cy - lift * 0.4,
    radius * 0.975,
    cx + lift * 0.92,
    cy - lift * 0.4,
    radius + reach,
  );
  const strength = light ? 0.4 : 1;
  glow.addColorStop(0, rgbCss(rimColor, 0.8 * strength));
  glow.addColorStop(0.16, rgbCss(glowColor, 0.5 * strength));
  glow.addColorStop(0.4, rgbCss(glowColor, 0.17 * strength));
  glow.addColorStop(1, rgbCss(glowColor, 0));
  g.fillStyle = glow;
  g.fillRect(x, y, width, height);

  // The night side, hazed with atmosphere just inside the edge.
  const surface = g.createRadialGradient(cx, cy, radius * 0.86, cx, cy, radius);
  surface.addColorStop(0, rgbCss(body));
  surface.addColorStop(0.7, rgbCss(mixRgb(body, glowColor, light ? 0.12 : 0.1)));
  surface.addColorStop(1, rgbCss(mixRgb(body, glowColor, light ? 0.34 : 0.42)));
  g.beginPath();
  g.arc(cx, cy, radius, 0, Math.PI * 2);
  g.fillStyle = surface;
  g.fill();
  const shade = g.createLinearGradient(cx - chord, 0, cx + chord * 0.55, 0);
  shade.addColorStop(0, rgbCss(body, 1));
  shade.addColorStop(0.45, rgbCss(body, 0.72));
  shade.addColorStop(1, rgbCss(body, 0));
  g.fillStyle = shade;
  g.fill();

  const rim = c.createLinearGradient(cx - chord, 0, cx + chord, 0);
  rim.addColorStop(0, rgbCss(rimColor, 0));
  rim.addColorStop(0.3, rgbCss(rimColor, 0.1));
  rim.addColorStop(0.72, rgbCss(rimColor, light ? 0.6 : 0.95));
  rim.addColorStop(1, rgbCss(rimColor, light ? 0.4 : 0.7));

  return { layer, x, y, width, height, cx, cy, radius, rim };
}

const createStarfieldCanvas: SceneFactory = (canvas) => {
  const c = canvas.getContext('2d');
  if (!c) {
    return null;
  }
  const doc = canvas.ownerDocument;
  const layers = LAYER_SPECS.map(createStarLayer);
  const rand = createRandom(0x51_7c_c1_b7);
  const meteors: Meteor[] = [];
  const linked: Array<{ x: number; y: number; d: number }> = [];
  let untilMeteor = 2.6;
  let paints: StarPaints | null = null;
  let skyBuilder: SkyBuilder | null = null;
  let skyFields: Uint8Array | null = null;
  let skyLayer: Layer | null = null;
  let skyKey = '';
  let skyAlpha = 0;
  // Counted from the mount, so the first slice lands on a frame of its own.
  let skyWorkedAt = performance.now();
  let planet: PlanetSprite | null = null;
  let planetKey = '';

  const spawnMeteor = (w: number, h: number): void => {
    const leftward = rand() < 0.5;
    // Most meteors fall through the side gutters, where a feed leaves the sky open.
    const gutter = rand() < 0.75;
    let start = 0.1 + rand() * 0.8;
    if (gutter) {
      start = leftward ? 0.12 + rand() * 0.24 : 0.64 + rand() * 0.24;
    }
    const angle = 0.3 + rand() * 0.32;
    const speed = 620 + rand() * 380;
    const fireball = rand() < 0.2;
    meteors.push({
      x: w * start,
      y: h * (0.02 + rand() * 0.32),
      vx: Math.cos(angle) * speed * (leftward ? -1 : 1),
      vy: Math.sin(angle) * speed,
      life: 0,
      ttl: (0.7 + rand() * 0.5) * (fireball ? 1.35 : 1),
      length: (130 + rand() * 120) * (fireball ? 1.5 : 1),
      girth: fireball ? 2 : 1.15,
    });
  };

  const scene: Scene = {
    kind: 'canvas2d',
    maxPixelRatio: 1.25,
    maxPixels: 1_200_000,
    render({ ctx, palette, view, time, dt, pointer, click, still }) {
      const params = starfieldParams(ctx.effects.backdropParams);
      const look = starfieldLook(palette);
      if (paints?.key !== look.key) {
        paints = starPaints(doc, look);
      }
      const { light } = look;
      const w = view.cssWidth;
      const h = view.cssHeight;
      const pr = view.pixelRatio;

      // Sky space covers the viewport at the nebula's own aspect ratio.
      const skyW = Math.max(w, h * SKY_ASPECT) * OVERSCAN;
      const skyH = skyW / SKY_ASPECT;
      const skyX = (w - skyW) / 2;
      const skyY = (h - skyH) / 2;
      const panX =
        (Math.sin(time * SWAY_X_RATE) + 0.6 * Math.sin(time * SWAY_X_SLOW_RATE + 1.3)) *
          SWAY *
          0.62 -
        (pointer.nx - 0.5) * pointer.presence * PARALLAX;
      const panY =
        Math.cos(time * SWAY_Y_RATE + 0.6) * SWAY * 0.4 -
        (pointer.ny - 0.5) * pointer.presence * PARALLAX;

      // The sky is built a slice at a time and then faded in. A still frame the viewer
      // can see is the only one there will be, so it gets the whole sky at once.
      const now = performance.now();
      const instant = still && !doc.hidden;
      if (instant || now - skyWorkedAt >= SKY_WORK_GAP_MS) {
        if (!skyFields) {
          skyBuilder ??= createSkyBuilder();
          skyFields = skyBuilder.step(instant ? Number.POSITIVE_INFINITY : SKY_BUILD_BUDGET_MS);
          skyWorkedAt = now;
          if (skyFields) {
            skyBuilder = null;
          }
        }
        const key = `${look.key}|${params.nebula}`;
        if (skyFields && key !== skyKey) {
          skyKey = key;
          skyWorkedAt = now;
          skyLayer ??= createLayer(doc, SKY_WIDTH, SKY_HEIGHT);
          if (skyLayer) {
            const image = skyLayer.g.createImageData(SKY_WIDTH, SKY_HEIGHT);
            paintSky(skyFields, look.sky, params.nebula, image.data);
            skyLayer.g.putImageData(image, 0, 0);
          }
        }
      }
      if (skyKey) {
        skyAlpha = still ? 1 : Math.min(1, skyAlpha + dt / SKY_FADE_SECONDS);
      }

      c.setTransform(pr, 0, 0, pr, 0, 0);
      const settled = skyLayer !== null && skyAlpha >= 1;
      if (!settled) {
        c.clearRect(0, 0, w, h);
      }
      if (skyLayer && skyAlpha > 0) {
        // Once faded in, the oversized sky replaces every pixel, so nothing needs clearing.
        c.globalCompositeOperation = settled ? 'copy' : 'source-over';
        c.globalAlpha = skyAlpha;
        c.drawImage(skyLayer.canvas, skyX + panX * SKY_DEPTH, skyY + panY * SKY_DEPTH, skyW, skyH);
        c.globalCompositeOperation = 'source-over';
      }

      const area = (skyW * skyH) / 10_000;
      const reactive = pointer.presence > 0.02;
      const wave = click.count > 0 && click.age < WAVE_SECONDS && !still;
      const waveX = click.x * w;
      const waveY = click.y * h;
      const waveRadius = click.age * WAVE_SPEED;
      const waveFade = wave ? (1 - click.age / WAVE_SECONDS) ** 1.5 : 0;
      const dim = light ? 0.72 : 1;
      linked.length = 0;

      for (const layer of layers) {
        const count = Math.min(layer.max, Math.round(area * layer.perArea * params.density));
        growStarLayer(layer, count);
        const originX = skyX + panX * travel(layer.depth);
        const originY = skyY + panY * travel(layer.depth);
        if (layer.glow && !light) {
          c.globalCompositeOperation = 'lighter';
        }
        for (const [tone, indices] of layer.byTone.entries()) {
          c.fillStyle = paints.tones[tone] ?? '#fff';
          const sprite = layer.glow ? paints.glows[tone] : null;
          for (const i of indices) {
            if (i >= count) {
              break;
            }
            const star = layer.stars[i];
            if (!star) {
              continue;
            }
            const x = originX + star.u * skyW;
            const y = originY + star.v * skyH;
            if (
              x < -CULL_MARGIN ||
              y < -CULL_MARGIN ||
              x > w + CULL_MARGIN ||
              y > h + CULL_MARGIN
            ) {
              continue;
            }
            let alpha = star.alpha;
            let size = star.size;
            if (layer.lively) {
              alpha *= 0.68 + 0.32 * Math.sin(time * star.rate + star.phase);
              if (reactive) {
                const d = Math.hypot(x - pointer.x, y - pointer.y);
                if (d < LINK_RADIUS) {
                  alpha += (1 - d / LINK_RADIUS) * 0.55 * pointer.presence;
                  if (params.constellations && linked.length < MAX_LINKED) {
                    linked.push({ x, y, d });
                  }
                }
              }
            }
            if (wave) {
              // Every star the ring passes flares, down to the faintest dust.
              const k = (Math.hypot(x - waveX, y - waveY) - waveRadius) / WAVE_WIDTH;
              if (k > -2.5 && k < 2.5) {
                const flare = Math.exp(-k * k) * waveFade;
                alpha += flare;
                size *= 1 + flare * 1.3;
              }
            }
            c.globalAlpha = clamp(alpha * dim, 0, 1);
            if (sprite) {
              const span = size * 7;
              c.drawImage(sprite, x - span / 2, y - span / 2, span, span);
            } else {
              c.fillRect(x - size / 2, y - size / 2, size, size);
            }
          }
        }
        c.globalCompositeOperation = 'source-over';
      }

      // Hero stars: a coloured halo under long diffraction spikes that slowly scintillate.
      const heroX = skyX + panX * travel(HERO_DEPTH);
      const heroY = skyY + panY * travel(HERO_DEPTH);
      const heroUnit = clamp(Math.min(w, h) / 900, 0.6, 1.25);
      const { flare } = paints;
      if (!light) {
        c.globalCompositeOperation = 'lighter';
      }
      for (const [index, [u, v, tone, scale]] of HERO_STARS.entries()) {
        const x = heroX + u * skyW;
        const y = heroY + v * skyH;
        const shimmer = Math.sin(time * (0.7 + index * 0.13) + index * 2.1);
        const halo = paints.glows[tone];
        c.globalAlpha = clamp((0.86 + 0.14 * shimmer) * dim, 0, 1);
        if (halo) {
          const span = 34 * scale * heroUnit;
          c.drawImage(halo, x - span / 2, y - span / 2, span, span);
        }
        if (flare) {
          const span = FLARE_SIZE * scale * heroUnit * (0.92 + 0.08 * shimmer);
          c.globalAlpha = clamp(0.62 + 0.3 * shimmer, 0, 1);
          c.drawImage(flare, x - span / 2, y - span / 2, span, span);
        }
      }
      c.globalCompositeOperation = 'source-over';

      c.strokeStyle = paints.link;
      if (wave) {
        // A faint ring marks the front of the ripple.
        c.globalAlpha = waveFade * 0.22;
        c.lineWidth = 1.2;
        c.beginPath();
        c.arc(waveX, waveY, waveRadius, 0, Math.PI * 2);
        c.stroke();
      }

      // Constellation filaments: only between stars near the cursor, fading with distance.
      if (linked.length > 1) {
        c.lineWidth = 0.8;
        for (let i = 0; i < linked.length; i++) {
          const a = linked[i];
          if (!a) {
            continue;
          }
          for (let j = i + 1; j < linked.length; j++) {
            const b = linked[j];
            if (!b) {
              continue;
            }
            const d = Math.hypot(a.x - b.x, a.y - b.y);
            if (d > LINK_DISTANCE) {
              continue;
            }
            const near = 1 - Math.max(a.d, b.d) / LINK_RADIUS;
            c.globalAlpha = pointer.presence * near * (1 - d / LINK_DISTANCE) * 0.5;
            c.beginPath();
            c.moveTo(a.x, a.y);
            c.lineTo(b.x, b.y);
            c.stroke();
          }
        }
      }

      // Meteors: rare, quick, tapered streaks that burn from white to the theme's colours.
      if (!params.shootingStars) {
        meteors.length = 0;
      } else if (!still) {
        untilMeteor -= dt;
        if (untilMeteor <= 0 && meteors.length < 2) {
          spawnMeteor(w, h);
          untilMeteor = 5 + rand() * 8;
        }
      }
      for (let i = meteors.length - 1; i >= 0; i--) {
        const meteor = meteors[i];
        if (!meteor) {
          continue;
        }
        meteor.life += dt;
        meteor.x += meteor.vx * dt;
        meteor.y += meteor.vy * dt;
        const progress = meteor.life / meteor.ttl;
        if (progress >= 1) {
          meteors.splice(i, 1);
          continue;
        }
        const fade = Math.sin(Math.PI * progress);
        const speed = Math.hypot(meteor.vx, meteor.vy) || 1;
        const ux = meteor.vx / speed;
        const uy = meteor.vy / speed;
        const len = meteor.length * (0.5 + 0.5 * fade);
        const tx = meteor.x - ux * len;
        const ty = meteor.y - uy * len;
        const tail = c.createLinearGradient(tx, ty, meteor.x, meteor.y);
        tail.addColorStop(0, rgbCss(look.meteorTail, 0));
        tail.addColorStop(0.55, rgbCss(look.meteorTail, 0.3 * fade));
        tail.addColorStop(0.9, rgbCss(look.meteorHead, 0.8 * fade));
        tail.addColorStop(1, rgbCss(light ? look.meteorHead : WHITE, 0.98 * fade));
        const girth = meteor.girth;
        c.globalAlpha = 1;
        c.fillStyle = tail;
        c.beginPath();
        c.moveTo(tx, ty);
        c.lineTo(meteor.x - uy * girth, meteor.y + ux * girth);
        c.lineTo(meteor.x + ux * girth * 1.4, meteor.y + uy * girth * 1.4);
        c.lineTo(meteor.x + uy * girth, meteor.y - ux * girth);
        c.closePath();
        c.fill();
        if (paints.meteorGlow) {
          const span = 22 * girth;
          c.globalAlpha = fade * 0.9;
          c.drawImage(paints.meteorGlow, meteor.x - span / 2, meteor.y - span / 2, span, span);
        }
      }

      // The planet's horizon: one pre-painted sprite, then the crisp lit rim on top.
      const planetKeyNow = params.planet ? `${look.key}|${w}|${h}` : '';
      if (planetKeyNow !== planetKey) {
        planetKey = planetKeyNow;
        releaseLayer(planet?.layer ?? null);
        planet = params.planet ? paintPlanet(doc, c, look, w, h) : null;
      }
      if (planet) {
        c.setTransform(pr, 0, 0, pr, panX * PLANET_DEPTH * pr, panY * PLANET_DEPTH * 0.6 * pr);
        c.globalAlpha = 1;
        c.drawImage(planet.layer.canvas, planet.x, planet.y, planet.width, planet.height);
        c.beginPath();
        c.arc(planet.cx, planet.cy, planet.radius, Math.PI, Math.PI * 2);
        c.strokeStyle = planet.rim;
        c.lineWidth = 1.5;
        c.stroke();
      }

      c.globalAlpha = 1;
      c.setTransform(1, 0, 0, 1, 0, 0);
    },
    dispose() {
      // Hand the layer memory back at once instead of waiting for garbage collection.
      releaseLayer(skyLayer);
      releaseLayer(planet?.layer ?? null);
      skyLayer = null;
      planet = null;
      skyBuilder = null;
      skyFields = null;
      paints = null;
    },
  };
  return scene;
};

/** Static sky shown when no canvas context is available at all. */
function starfieldCss(palette: ScenePalette): string {
  const look = resolveStarfieldLook(palette);
  const star = rgbCss(look.tones[1], look.light ? 0.6 : 0.85);
  // Each cloud at its brightest, laid where the scene puts it.
  const peak = (ramp: SkyRamp, alpha: number): string =>
    rgbCss(ramp.at(-1)?.[1] ?? WHITE, alpha * (look.light ? 0.55 : 1));
  const { cool, warm, veil, band } = look.sky.ramps;
  return [
    `radial-gradient(1.5px 1.5px at 12% 18%, ${star}, transparent)`,
    `radial-gradient(1px 1px at 34% 72%, ${star}, transparent)`,
    `radial-gradient(2px 2px at 91% 14%, ${star}, transparent)`,
    `radial-gradient(1px 1px at 86% 64%, ${star}, transparent)`,
    `radial-gradient(1px 1px at 52% 44%, ${star}, transparent)`,
    `radial-gradient(1.5px 1.5px at 6% 58%, ${star}, transparent)`,
    `radial-gradient(ellipse 34% 30% at 80% 72%, ${peak(band, 0.3)}, transparent 70%)`,
    `radial-gradient(ellipse 46% 44% at 16% 26%, ${peak(cool, 0.3)}, transparent 72%)`,
    `radial-gradient(ellipse 42% 44% at 86% 70%, ${peak(warm, 0.26)}, transparent 72%)`,
    `radial-gradient(ellipse 26% 26% at 88% 18%, ${peak(veil, 0.16)}, transparent 72%)`,
    rgbCss(look.sky.base),
  ].join(', ');
}

export const STARFIELD_SCENE: SceneSpec = {
  factories: [createStarfieldCanvas],
  cssFallback: starfieldCss,
  fps: 20,
  startTime: 4,
  acceptsBursts: true,
};
