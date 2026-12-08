// Adapted from `@ignitesoftware/digital-rain` (Joe Jordan / Ignite Software).
// Pure math and seeded PRNG utilities for the Digital Rain backdrop engine.

export type RandomSource = () => number;

/** One full turn in radians. */
export const TAU = Math.PI * 2;

/** The golden angle in radians: stepping by it scatters points evenly with no visible pattern. */
export const GOLDEN_ANGLE = 2.399_963;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function lerp(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}

/** `0` at `edge0`, `1` at `edge1`, easing in and out between them and clamped outside. */
export function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Frame-rate independent easing factor so motion matches across 60Hz and 144Hz displays. */
export function easeFactor(ratePerSecond: number, deltaSeconds: number): number {
  return 1 - Math.exp(-ratePerSecond * deltaSeconds);
}

export function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/** Mulberry32 seeded generator for deterministic rain frames. */
export function createRandom(seed: number): RandomSource {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 4_294_967_296);
}
