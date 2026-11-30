// Colour for the Nebula backdrop: the active theme palette resolved into the
// gas, starlight, planet and meteor colours the scene paints with. A dark
// palette becomes a glowing night sky; a light one becomes an ink star chart.

import type { Rgb, ScenePalette } from './palette';
import type { SkyColors, SkyRamp } from './starfield-nebula';
import { clamp } from '../digital-rain/math';
import { BLACK, hexRgb, mixRgb, rgbKey, rotateHue, WHITE } from './palette';

/** The scene's own colours, used while the site keeps its native palette. */
const SIGNATURE_ACCENT = hexRgb('#8b9dff');
const SIGNATURE_ALT = hexRgb('#ff6fb5');
/** Old starlight from the galactic core. */
const CORE_GOLD = hexRgb('#ffc680');
/** Star colours by temperature, hottest first. */
const STAR_BLUE = hexRgb('#b4ceff');
const STAR_GOLD = hexRgb('#ffe9c4');
const STAR_AMBER = hexRgb('#ffc890');

/** Hue step from the accent to the second cloud when the palette has no second accent. */
const NEIGHBOUR_DEGREES = 62;

export interface StarfieldLook {
  /** True for light palettes, where stars are ink on paper and nothing glows. */
  readonly light: boolean;
  readonly sky: SkyColors;
  /** Star tones: blue-white, white, gold, amber. */
  readonly tones: readonly [Rgb, Rgb, Rgb, Rgb];
  /** Cursor constellation lines. */
  readonly link: Rgb;
  readonly meteorHead: Rgb;
  readonly meteorTail: Rgb;
  /** Night side of the planet. */
  readonly planetBody: Rgb;
  /** Thin lit edge of the planet. */
  readonly planetRim: Rgb;
  /** Atmosphere scattered above the lit edge. */
  readonly planetGlow: Rgb;
  /** Stable key so cached layers repaint only when a colour actually changes. */
  readonly key: string;
}

/**
 * Keeps a colour's hue but gives it the lightness asked for and at least `minSaturation`,
 * so a pastel accent still makes gas that glows instead of grey fog.
 */
export function gasTone(color: Rgb, lightness: number, minSaturation = 0.82): Rgb {
  const max = Math.max(color[0], color[1], color[2]);
  const min = Math.min(color[0], color[1], color[2]);
  const chroma = max - min;
  if (chroma < 1) {
    return [lightness * 255, lightness * 255, lightness * 255];
  }
  const own = (max + min) / 510;
  const saturation = Math.max(
    minSaturation,
    chroma / 255 / Math.max(0.01, 1 - Math.abs(own * 2 - 1)),
  );
  const span = (1 - Math.abs(lightness * 2 - 1)) * Math.min(1, saturation);
  const channel = (value: number): number =>
    clamp((((value - min) / chroma - 0.5) * span + lightness) * 255, 0, 255);
  return [channel(color[0]), channel(color[1]), channel(color[2])];
}

/** How far a colour leans toward yellow-green, the one hue range that turns muddy when dark. */
function greenBias(color: Rgb): number {
  return color[1] - (color[0] + color[2]) / 2;
}

export function resolveStarfieldLook(palette: ScenePalette): StarfieldLook {
  const light = palette.scheme === 'light';
  const { background, text } = palette;
  const accent = palette.native ? SIGNATURE_ACCENT : palette.accent;
  let alt = palette.native ? SIGNATURE_ALT : palette.alt;
  let thirdTurn = -42;
  if (!palette.native && !palette.hasSecondary) {
    // No second accent: take a neighbouring hue instead of the palette's danger red,
    // on whichever side stays clear of yellow-green, and a closer one on the other side.
    const up = rotateHue(accent, NEIGHBOUR_DEGREES);
    const down = rotateHue(accent, -NEIGHBOUR_DEGREES);
    const turn = greenBias(up) <= greenBias(down) ? 1 : -1;
    alt = turn > 0 ? up : down;
    thirdTurn = -30 * turn;
  }
  const third = rotateHue(accent, thirdTurn);
  const key = `${palette.scheme}|${rgbKey([background, accent, alt, third, text])}`;

  if (light) {
    // An ink star chart: pale washes of the theme colours on the page, dark stars.
    const wash = (color: Rgb, weight: number): SkyRamp => [
      [0, color, 0],
      [1, color, weight],
    ];
    return {
      light,
      key,
      sky: {
        base: background,
        ramps: {
          cool: wash(accent, 0.3),
          warm: wash(alt, 0.26),
          veil: wash(third, 0.22),
          band: wash(mixRgb(text, accent, 0.55), 0.16),
        },
        glow: false,
      },
      tones: [mixRgb(text, accent, 0.45), text, mixRgb(text, alt, 0.4), mixRgb(text, accent, 0.2)],
      link: accent,
      meteorHead: accent,
      meteorTail: mixRgb(accent, alt, 0.5),
      planetBody: mixRgb(background, accent, 0.14),
      planetRim: accent,
      planetGlow: mixRgb(accent, background, 0.3),
    };
  }

  // Each cloud runs from a deep neighbouring hue through its own colour to a pale hot core.
  const gas = (color: Rgb): SkyRamp => {
    const rich = gasTone(color, 0.6);
    const deep = gasTone(rotateHue(color, 18), 0.3);
    return [
      [0, deep, 0],
      [0.3, deep, 0.42],
      [0.7, rich, 0.66],
      [1, mixRgb(rich, WHITE, 0.42), 0.95],
    ];
  };
  const haze = gasTone(third, 0.56, 0.7);
  const air = gasTone(third, 0.62, 0.7);
  const starlight = mixRgb(mixRgb(mixRgb(text, WHITE, 0.3), accent, 0.4), BLACK, 0.3);
  return {
    light,
    key,
    sky: {
      base: mixRgb(mixRgb(background, BLACK, 0.4), accent, 0.03),
      ramps: {
        cool: gas(accent),
        warm: gas(alt),
        veil: [
          [0, haze, 0],
          [0.4, haze, 0.24],
          [1, mixRgb(haze, WHITE, 0.3), 0.66],
        ],
        // The band cools to lilac starlight at its edges and warms to gold at the core.
        band: [
          [0, starlight, 0],
          [0.28, starlight, 0.17],
          [0.56, mixRgb(CORE_GOLD, gasTone(alt, 0.62), 0.4), 0.42],
          [0.84, CORE_GOLD, 0.74],
          [1, mixRgb(CORE_GOLD, WHITE, 0.3), 0.92],
        ],
      },
      glow: true,
    },
    tones: [STAR_BLUE, mixRgb(text, WHITE, 0.7), STAR_GOLD, STAR_AMBER],
    link: mixRgb(gasTone(accent, 0.7), WHITE, 0.4),
    meteorHead: mixRgb(air, WHITE, 0.75),
    meteorTail: gasTone(accent, 0.62),
    planetBody: mixRgb(mixRgb(background, BLACK, 0.62), accent, 0.05),
    planetRim: mixRgb(air, WHITE, 0.65),
    planetGlow: mixRgb(air, gasTone(accent, 0.6), 0.35),
  };
}
