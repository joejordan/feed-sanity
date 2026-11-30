// The sky behind the Nebula backdrop: glowing gas clouds, dark dust lanes, and a
// galaxy band with a warm core, generated from tileable gradient noise.
//
// Building it is the only heavy step in the scene, so it runs once per mount in
// time-sliced rows and is stored as four density maps that do not depend on the
// theme. Recolouring the sky for a new palette is then a single cheap pass.

import type { Rgb } from './palette';
import { clamp, createRandom, degreesToRadians } from '../digital-rain/math';

/** Sky texture size. Soft clouds survive the upscale, so it stays far below screen size. */
export const SKY_WIDTH = 512;
export const SKY_HEIGHT = 320;
export const SKY_ASPECT = SKY_WIDTH / SKY_HEIGHT;

/** The galaxy band runs along `v = BAND_OFFSET + BAND_SLOPE * u` in sky space (`0..1`). */
export const BAND_OFFSET = 0.13;
export const BAND_SLOPE = 0.74;
/** Where the bright galactic core sits along the band. */
export const CORE_U = 0.79;

/** The density maps, one byte each per texel, in the order they are stored. */
export const SKY_MAPS = ['cool', 'warm', 'veil', 'band'] as const;
export type SkyMap = (typeof SKY_MAPS)[number];
export const SKY_CHANNELS = SKY_MAPS.length;

const NOISE_SIZE = 256;
const NOISE_MASK = NOISE_SIZE - 1;
const NOISE_OCTAVES = 6;
const SKY_SEED = 0x0d_ee_95_ac;

/** Tileable fractal gradient noise in `0..1`, sampled many times over to shape the sky. */
function buildNoiseTile(seed: number): Float32Array {
  const rand = createRandom(seed);
  const tile = new Float32Array(NOISE_SIZE * NOISE_SIZE);
  let amplitude = 0.5;
  for (let octave = 0; octave < NOISE_OCTAVES; octave++) {
    const cells = 4 << octave;
    const gx = new Float32Array(cells * cells);
    const gy = new Float32Array(cells * cells);
    for (let i = 0; i < gx.length; i++) {
      const angle = rand() * Math.PI * 2;
      gx[i] = Math.cos(angle);
      gy[i] = Math.sin(angle);
    }
    const step = cells / NOISE_SIZE;
    // Cell counts are powers of two, so lattice indices wrap with a mask.
    const wrap = cells - 1;
    for (let y = 0; y < NOISE_SIZE; y++) {
      const fy = y * step;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const row0 = (y0 & wrap) * cells;
      const row1 = ((y0 + 1) & wrap) * cells;
      const sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
      for (let x = 0; x < NOISE_SIZE; x++) {
        const fx = x * step;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const c0 = x0 & wrap;
        const c1 = (x0 + 1) & wrap;
        const sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
        const a = gx[row0 + c0]! * tx + gy[row0 + c0]! * ty;
        const b = gx[row0 + c1]! * (tx - 1) + gy[row0 + c1]! * ty;
        const c = gx[row1 + c0]! * tx + gy[row1 + c0]! * (ty - 1);
        const d = gx[row1 + c1]! * (tx - 1) + gy[row1 + c1]! * (ty - 1);
        const top = a + (b - a) * sx;
        tile[y * NOISE_SIZE + x]! += (top + (c + (d - c) * sx - top) * sy) * amplitude;
      }
    }
    amplitude *= 0.5;
  }
  for (let i = 0; i < tile.length; i++) {
    tile[i] = clamp(0.5 + tile[i]! * 1.25, 0, 1);
  }
  return tile;
}

/** One rotated, scaled, offset reading of the noise tile, so repeats never line up. */
interface NoiseTap {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly ox: number;
  readonly oy: number;
}

function tap(scale: number, degrees: number, ox: number, oy: number): NoiseTap {
  const angle = degreesToRadians(degrees);
  const cos = Math.cos(angle) * scale;
  const sin = Math.sin(angle) * scale;
  return { ax: cos, ay: -sin, bx: sin, by: cos, ox, oy };
}

const WARP_X = tap(0.4, 0, 0.11, 0.63);
const WARP_Y = tap(0.4, 0, 0.57, 0.19);
const BILLOW = tap(0.74, 17, 0.31, 0.87);
const DETAIL = tap(1.9, -31, 0.72, 0.05);
const DRIFT = tap(1.15, 58, 0.44, 0.38);
const FINE = tap(3.3, 9, 0.9, 0.52);
const DUST = tap(1.6, -66, 0.23, 0.77);
/** How far the low-frequency warp bends the clouds, in sky heights. */
const WARP = 0.3;

function smooth(edge0: number, edge1: number, value: number): number {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** The build evaluates millions of Gaussians, so `exp(-x²)` comes from a table (`|x| < 4`). */
const GAUSS_STEPS = 1024;
const GAUSS_RANGE = 4;

function buildGaussTable(): Float32Array {
  return Float32Array.from({ length: GAUSS_STEPS }, (_, i) =>
    Math.exp(-((((i + 0.5) / GAUSS_STEPS) * GAUSS_RANGE) ** 2)),
  );
}

/** A soft elliptical patch of sky that places one cloud: `[centre u, centre v, radius u, radius v, weight]`. */
type Patch = readonly [cu: number, cv: number, ru: number, rv: number, weight: number];

/** Cool gas: a wide emission cloud in the upper left, trailing down the band. */
const COOL_PATCHES: readonly Patch[] = [
  [0.15, 0.27, 0.25, 0.3, 1],
  [0.43, 0.41, 0.16, 0.15, 0.45],
  [0.04, 0.8, 0.12, 0.16, 0.35],
];
/** Warm gas: a rose cloud wrapped around the core, with an outlier up top. */
const WARM_PATCHES: readonly Patch[] = [
  [0.85, 0.7, 0.2, 0.26, 1],
  [0.64, 0.12, 0.12, 0.11, 0.6],
  [0.985, 0.3, 0.07, 0.17, 0.45],
];
/** Veil: a thin haze of the third colour where the two clouds thin out. */
const VEIL_PATCHES: readonly Patch[] = [
  [0.87, 0.19, 0.14, 0.17, 1],
  [0.33, 0.6, 0.19, 0.15, 0.6],
  [0.13, 0.6, 0.11, 0.13, 0.5],
];
/** One bright knot at the heart of each cloud. */
const COOL_KNOT: readonly Patch[] = [[0.118, 0.238, 0.042, 0.058, 1]];
const WARM_KNOT: readonly Patch[] = [[0.912, 0.6, 0.036, 0.052, 1]];

/**
 * A sum of patches, split into per-column and per-row factors (a Gaussian in two
 * axes is the product of two in one), so reading it costs a multiply per patch.
 */
interface Region {
  readonly columns: readonly Float32Array[];
  readonly rows: readonly Float32Array[];
  /** The region along the row being built, refreshed by `sumRegionRow`. */
  readonly sum: Float32Array;
}

function buildRegion(patches: readonly Patch[], gauss: (x: number) => number): Region {
  return {
    columns: patches.map(([cu, , ru, , weight]) =>
      Float32Array.from(
        { length: SKY_WIDTH },
        (_, px) => gauss(((px + 0.5) / SKY_WIDTH - cu) / ru) * weight,
      ),
    ),
    rows: patches.map(([, cv, , rv]) =>
      Float32Array.from({ length: SKY_HEIGHT }, (_, py) =>
        gauss(((py + 0.5) / SKY_HEIGHT - cv) / rv),
      ),
    ),
    sum: new Float32Array(SKY_WIDTH),
  };
}

/** Sums row `py` of a region's patches into its `sum`. */
function sumRegionRow(region: Region, py: number): void {
  const { sum } = region;
  sum.fill(0);
  for (let i = 0; i < region.columns.length; i++) {
    const column = region.columns[i]!;
    const weight = region.rows[i]![py]!;
    for (let px = 0; px < SKY_WIDTH; px++) {
      sum[px]! += column[px]! * weight;
    }
  }
}

/** Reads the noise tile through `t` at sky point `(x, y)`, bilinearly filtered and wrapped. */
function sample(tile: Float32Array, t: NoiseTap, x: number, y: number): number {
  const fx = (x * t.ax + y * t.ay + t.ox) * NOISE_SIZE;
  const fy = (x * t.bx + y * t.by + t.oy) * NOISE_SIZE;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const r0 = (y0 & NOISE_MASK) * NOISE_SIZE;
  const r1 = ((y0 + 1) & NOISE_MASK) * NOISE_SIZE;
  const c0 = x0 & NOISE_MASK;
  const c1 = (x0 + 1) & NOISE_MASK;
  const top = tile[r0 + c0]! + (tile[r0 + c1]! - tile[r0 + c0]!) * tx;
  const low = tile[r1 + c0]! + (tile[r1 + c1]! - tile[r1 + c0]!) * tx;
  return top + (low - top) * (fy - y0);
}

export interface SkyBuilder {
  /**
   * Builds rows until `budgetMs` runs out (or all of them when it is `Infinity`).
   * Returns the finished density maps (`SKY_WIDTH * SKY_HEIGHT * SKY_CHANNELS` bytes),
   * or null while rows remain.
   */
  step: (budgetMs: number) => Uint8Array | null;
}

/** Starts a sky build. Call `step` from the frame loop until it returns the maps. */
export function createSkyBuilder(seed = SKY_SEED): SkyBuilder {
  const data = new Uint8Array(SKY_WIDTH * SKY_HEIGHT * SKY_CHANNELS);
  // Everything below is scratch for the build and is dropped with the builder.
  let noise: Float32Array | null = null;
  let row = 0;
  const gaussTable = buildGaussTable();
  const gauss = (x: number): number => {
    const i = Math.abs(x) * (GAUSS_STEPS / GAUSS_RANGE);
    return i < GAUSS_STEPS ? gaussTable[i | 0]! : 0;
  };
  const coolRegion = buildRegion(COOL_PATCHES, gauss);
  const warmRegion = buildRegion(WARM_PATCHES, gauss);
  const veilRegion = buildRegion(VEIL_PATCHES, gauss);
  const coolKnot = buildRegion(COOL_KNOT, gauss);
  const warmKnot = buildRegion(WARM_KNOT, gauss);
  const regions = [coolRegion, warmRegion, veilRegion, coolKnot, warmKnot];
  // Held as locals so the per-texel loop reads each row without a property lookup.
  const coolRow = coolRegion.sum;
  const warmRow = warmRegion.sum;
  const veilRow = veilRegion.sum;
  const coolKnotRow = coolKnot.sum;
  const warmKnotRow = warmKnot.sum;
  // The band brightens toward the core and swells into a bulge there.
  const reachAt = new Float32Array(SKY_WIDTH);
  const bulgeAt = new Float32Array(SKY_WIDTH);
  for (let px = 0; px < SKY_WIDTH; px++) {
    const along = ((px + 0.5) / SKY_WIDTH - CORE_U) * SKY_ASPECT;
    reachAt[px] = 0.36 + 0.64 * gauss(along / 0.95);
    bulgeAt[px] = gauss(along / 0.21);
  }

  // Turns a vertical offset from the band's centre line into a distance across it.
  const across = 1 / Math.hypot(1, BAND_SLOPE / SKY_ASPECT);

  const buildRow = (tile: Float32Array, py: number): void => {
    const v = (py + 0.5) / SKY_HEIGHT;
    let out = py * SKY_WIDTH * SKY_CHANNELS;
    for (const region of regions) {
      sumRegionRow(region, py);
    }
    for (let px = 0; px < SKY_WIDTH; px++) {
      const u = (px + 0.5) / SKY_WIDTH;
      const x = u * SKY_ASPECT;
      const warpX = sample(tile, WARP_X, x, v);
      const warpY = sample(tile, WARP_Y, x, v);
      const qx = x + (warpX - 0.5) * WARP;
      const qy = v + (warpY - 0.5) * WARP;
      const billow = sample(tile, BILLOW, qx, qy);
      const detail = sample(tile, DETAIL, qx, qy);
      const drift = sample(tile, DRIFT, qx, qy);
      const fine = sample(tile, FINE, qx, qy);
      const dustNoise = sample(tile, DUST, qx, qy);
      // Wispy grain: brightest along the creases of the fine noise.
      const wisp = 1 - Math.abs(fine * 2 - 1);

      // Dark lanes that cut through every glowing layer.
      const dust = smooth(0.5, 0.78, dustNoise * 0.7 + detail * 0.3);

      // Galaxy band: a ragged river of unresolved stars with a rift down its spine.
      const dist = (v - BAND_OFFSET - BAND_SLOPE * u) * across + (drift - 0.5) * 0.05;
      const width = 0.06 * (0.7 + warpX * 0.75);
      const ridge = gauss(dist / width);
      const halo = gauss(dist / (width * 2.8));
      const rift = gauss((dist - (billow - 0.5) * 0.09) / 0.026) * smooth(0.34, 0.7, drift);
      const bulge = bulgeAt[px]! * gauss(dist / 0.074);
      const band =
        ((ridge * (0.14 + detail * 0.52) * (1 - rift * 0.7) + halo * 0.08) * reachAt[px]! +
          bulge * (0.24 + detail * 0.5) * (1 - rift * 0.4)) *
        (0.6 + fine * 0.8) *
        (1 - dust * 0.72);

      const cool =
        (smooth(0.36, 0.86, billow * 0.6 + detail * 0.3 + fine * 0.1) *
          clamp((coolRow[px]! + halo * 0.16) * (0.55 + billow * 0.9), 0, 1) *
          (0.76 + wisp * 0.3) +
          coolKnotRow[px]! * (0.3 + detail * 0.5)) *
        (1 - dust * 0.85);

      const warm =
        (smooth(0.38, 0.86, drift * 0.58 + detail * 0.3 + fine * 0.12) *
          clamp((warmRow[px]! + bulge * 0.25) * (0.55 + drift * 0.9), 0, 1) *
          (0.76 + wisp * 0.3) +
          warmKnotRow[px]! * (0.3 + detail * 0.5)) *
        (1 - dust * 0.82);

      const veil =
        (smooth(0.4, 0.9, billow * 0.34 + drift * 0.3 + detail * 0.36) *
          clamp(veilRow[px]! * (0.5 + detail), 0, 1) +
          wisp * wisp * wisp * (cool + warm) * 0.22) *
        (1 - dust * 0.75);

      // Stored in `SKY_MAPS` order.
      data[out] = clamp(cool * 255, 0, 255);
      data[out + 1] = clamp(warm * 255, 0, 255);
      data[out + 2] = clamp(veil * 255, 0, 255);
      data[out + 3] = clamp(band * 255, 0, 255);
      out += SKY_CHANNELS;
    }
  };

  return {
    step(budgetMs) {
      if (row < SKY_HEIGHT) {
        const deadline = performance.now() + budgetMs;
        if (!noise) {
          // The noise tile is a slice of work in itself; rows wait if it used the budget up.
          noise = buildNoiseTile(seed);
          if (performance.now() >= deadline) {
            return null;
          }
        }
        // Rows are checked against the clock in small batches to keep the timer cheap.
        while (row < SKY_HEIGHT) {
          const end = Math.min(SKY_HEIGHT, row + 8);
          for (; row < end; row++) {
            buildRow(noise, row);
          }
          if (performance.now() >= deadline) {
            break;
          }
        }
      }
      return row < SKY_HEIGHT ? null : data;
    },
  };
}

/**
 * A colour ramp for one density map: `[density, colour, weight]` stops in ascending
 * order, the first at density 0 and the last at 1.
 */
export type SkyRamp = ReadonlyArray<readonly [at: number, color: Rgb, weight: number]>;

export interface SkyColors {
  /** Colour of empty sky. */
  readonly base: Rgb;
  /** One ramp per density map. */
  readonly ramps: Readonly<Record<SkyMap, SkyRamp>>;
  /** Rolls bright areas off softly instead of clipping them (dark skies only). */
  readonly glow: boolean;
}

/** Signed per-density colour offsets from the base sky, premultiplied by ramp weight. */
function rampTable(ramp: SkyRamp, base: Rgb, gain: number): Int16Array {
  const table = new Int16Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let lower = ramp[0]!;
    let upper = ramp.at(-1)!;
    for (let s = 0; s < ramp.length - 1; s++) {
      if (t >= ramp[s]![0] && t <= ramp[s + 1]![0]) {
        lower = ramp[s]!;
        upper = ramp[s + 1]!;
        break;
      }
    }
    const span = upper[0] - lower[0];
    const k = span > 0 ? clamp((t - lower[0]) / span, 0, 1) : 0;
    const weight = (lower[2] + (upper[2] - lower[2]) * k) * gain;
    for (let ch = 0; ch < 3; ch++) {
      const color = lower[1][ch]! + (upper[1][ch]! - lower[1][ch]!) * k;
      table[i * 3 + ch] = Math.round((color - base[ch]!) * weight);
    }
  }
  return table;
}

/**
 * Colours the density maps into opaque RGBA `pixels`. `gain` scales how strongly
 * the gas glows; the galaxy band keeps most of its strength so the sky never empties.
 */
export function paintSky(
  fields: Uint8Array,
  colors: SkyColors,
  gain: number,
  pixels: Uint8ClampedArray,
): void {
  const { base } = colors;
  const cool = rampTable(colors.ramps.cool, base, gain);
  const warm = rampTable(colors.ramps.warm, base, gain);
  const veil = rampTable(colors.ramps.veil, base, gain);
  const band = rampTable(colors.ramps.band, base, 0.45 + gain * 0.55);
  // Soft shoulder: brightness above the knee approaches white instead of clipping flat.
  const shoulder = new Uint8Array(1024);
  for (let i = 0; i < shoulder.length; i++) {
    shoulder[i] =
      colors.glow && i > 180 ? 180 + 75 * (1 - Math.exp(-(i - 180) / 110)) : Math.min(255, i);
  }
  // A fixed dither pattern hides banding in the darkest gradients.
  const dither = createRandom(SKY_SEED ^ 0x5f_37_59_df);
  const texels = SKY_WIDTH * SKY_HEIGHT;
  for (let i = 0; i < texels; i++) {
    const f = i * SKY_CHANNELS;
    const a = fields[f]! * 3;
    const b = fields[f + 1]! * 3;
    const c = fields[f + 2]! * 3;
    const d = fields[f + 3]! * 3;
    const grain = dither() * 2 - 1;
    const o = i * 4;
    for (let ch = 0; ch < 3; ch++) {
      const sum = base[ch]! + cool[a + ch]! + warm[b + ch]! + veil[c + ch]! + band[d + ch]! + grain;
      pixels[o + ch] = shoulder[clamp(Math.round(sum), 0, 1023)]!;
    }
    pixels[o + 3] = 255;
  }
}
