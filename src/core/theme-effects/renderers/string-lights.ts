// Strings of coloured Christmas lights: the patterns a controller box offered
// (twinkle, chase, slow fade, steady) and the colour a bulb's glass shows at each
// brightness. The patterns are plain functions of a bulb's place on its string
// and the time, so they can be tested without a canvas.

import type { LightPattern } from '../param-specs';
import type { Rgb } from './palette';
import { clamp, TAU } from '../digital-rain/math';
import { wrap } from './canvas';
import { BLACK, hexRgb, mixRgb, rgbCss, WHITE } from './palette';
import { CLOCK_TURN } from './scene-host';

/** Big ceramic bulbs in the five colours every string came in: red, amber, green, blue, pink. */
export const BULB_COLORS: readonly [Rgb, Rgb, Rgb, Rgb, Rgb] = [
  hexRgb('#ff3b30'),
  hexRgb('#ffb02e'),
  hexRgb('#2ecc71'),
  hexRgb('#3d8bff'),
  hexRgb('#ff4fa3'),
];
export const BULB_TONES = BULB_COLORS.length;

/** Blink steps per second for the patterns that switch rather than fade. */
export const TWINKLE_RATE = 2.2;
export const CHASE_RATE = 3.2;
/**
 * How fast a fading string swells, in radians per second. A whole number of turns per
 * clock wrap, so the lights are at the same brightness on both sides of the wrap.
 */
const FADE_SWELL_RATE = 516 * CLOCK_TURN;
/** Share of bulbs a twinkling string has dark at any moment. */
const TWINKLE_DARK = 0.17;
const DIM = 0.16;
/** A chase lights two bulbs in every four. */
const CHASE_SPAN = 4;

/** A repeatable value in `0..1` for the `index`th of something during one `step`. */
export function flicker(index: number, step: number): number {
  const n = Math.sin(index * 127.1 + step * 311.7) * 43_758.5453;
  return n - Math.floor(n);
}

/** The step a switching pattern is on at `time`: two or three of them a second. */
export function lightStep(pattern: 'twinkle' | 'chase', time: number): number {
  return Math.floor(time * (pattern === 'twinkle' ? TWINKLE_RATE : CHASE_RATE));
}

/**
 * How brightly bulb `index` burns (`0..1`) under `pattern` at `time`. `kick`
 * shifts the pattern along by whole steps, which is how typing advances it.
 */
export function bulbGlow(
  pattern: LightPattern,
  index: number,
  tone: number,
  time: number,
  kick = 0,
): number {
  switch (pattern) {
    case 'off':
      return 0;
    case 'steady':
      return 1;
    case 'twinkle':
      return flicker(index, lightStep(pattern, time) + kick) < TWINKLE_DARK ? DIM : 1;
    case 'chase':
      // Two lit, two dark, marching along the wire.
      return wrap(index - lightStep(pattern, time) - kick, CHASE_SPAN) < CHASE_SPAN / 2 ? 1 : DIM;
    case 'fade':
      // Each colour swells and dims in turn.
      return (
        0.14 +
        0.86 *
          (0.5 + 0.5 * Math.sin(time * FADE_SWELL_RATE + kick * 0.7 + (tone * TAU) / BULB_TONES))
      );
  }
}

/** The colour a bulb's glass shows at `glow`: dark and glassy unlit, hot and pale when lit. */
export function bulbColor(tone: number, glow: number): Rgb {
  const color = BULB_COLORS[tone % BULB_TONES] ?? WHITE;
  return glow <= 0.5
    ? mixRgb(mixRgb(color, BLACK, 0.52), color, glow * 2)
    : mixRgb(color, WHITE, (glow - 0.5) * 0.9);
}

/** Brightness steps a bulb's colour is kept at, so a frame never has to build a colour string. */
const GLOW_LEVELS = 32;
const BULB_CSS: ReadonlyArray<readonly string[]> = BULB_COLORS.map((_, tone) =>
  Array.from({ length: GLOW_LEVELS + 1 }, (__, level) =>
    rgbCss(bulbColor(tone, level / GLOW_LEVELS)),
  ),
);

/** `bulbColor` as a ready canvas colour, from a table built once. */
export function bulbCss(tone: number, glow: number): string {
  return BULB_CSS[tone % BULB_TONES]?.[Math.round(clamp(glow, 0, 1) * GLOW_LEVELS)] ?? '#fff';
}
