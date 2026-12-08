// Colour for the Snowy Lane backdrop: the active theme palette resolved into the
// sky, snow, houses and lights the scene paints with. A dark palette is the lane
// at night, lit from its windows; a light one is the same lane on a snowy morning.

import type { Rgb, ScenePalette } from './palette';
import { hexRgb, mixRgb, rgbKey, WHITE } from './palette';

const NIGHT_TOP = hexRgb('#060b22');
const NIGHT_LOW = hexRgb('#1a2a5a');
const NIGHT_GLOW = hexRgb('#46508c');
const NIGHT_SNOW = hexRgb('#b4c5ea');
const NIGHT_SNOW_SHADE = hexRgb('#5f76b0');
const DAY_TOP = hexRgb('#b7cbe8');
const DAY_LOW = hexRgb('#e6eef9');
const PINE = hexRgb('#0f3327');
const HOLLY = hexRgb('#c2242f');
const WINDOW_GOLD = hexRgb('#ffd27a');

export interface LaneLook {
  /** True for light palettes: a snowy morning, where the lights are small and nothing glows. */
  readonly light: boolean;
  readonly skyTop: Rgb;
  readonly skyLow: Rgb;
  /** Glow where the sky meets the snow. */
  readonly skyGlow: Rgb;
  readonly star: Rgb;
  readonly moon: Rgb;
  readonly hillFar: Rgb;
  readonly hillNear: Rgb;
  readonly snow: Rgb;
  readonly snowShade: Rgb;
  /** Packed snow on the road, and the ruts tyres leave in it. */
  readonly road: Rgb;
  readonly rut: Rgb;
  readonly tree: Rgb;
  /** Trunks, bare branches, fences and posts. */
  readonly bark: Rgb;
  /** House walls: brick, slate clapboard, cream, sage, mustard and plum. */
  readonly walls: readonly [Rgb, Rgb, Rgb, Rgb, Rgb, Rgb];
  readonly roof: Rgb;
  readonly trim: Rgb;
  readonly shutter: Rgb;
  /** A lit window, the light it throws on the snow, and a pane with the lamp off. */
  readonly window: Rgb;
  readonly windowGlow: Rgb;
  readonly glass: Rgb;
  /** Front doors and the bows on the wreaths. */
  readonly door: Rgb;
  readonly wreath: Rgb;
  /** Strings of small warm-white lights. */
  readonly warm: Rgb;
  readonly smoke: Rgb;
  readonly flake: Rgb;
  /** The sleigh and its reindeer against the sky. */
  readonly silhouette: Rgb;
  readonly frost: Rgb;
  /** Paintwork of the cars: the one parked in the drive, and the ones that pass. */
  readonly cars: readonly [Rgb, Rgb, Rgb];
  /** Stable key so cached layers repaint only when a colour actually changes. */
  readonly key: string;
}

export function resolveLaneLook(palette: ScenePalette): LaneLook {
  const light = palette.scheme === 'light';
  const { background } = palette;
  // The theme's own ground colour tints the sky a little, so the lane sits in the page.
  const tint = palette.native ? 0 : 0.22;
  const door = palette.native ? HOLLY : mixRgb(palette.accent, HOLLY, 0.25);
  const look = light
    ? {
        light,
        skyTop: mixRgb(DAY_TOP, background, tint),
        skyLow: mixRgb(DAY_LOW, background, tint),
        skyGlow: mixRgb(WHITE, background, 0.3),
        star: WHITE,
        moon: hexRgb('#f4f8ff'),
        hillFar: hexRgb('#d3deef'),
        hillNear: hexRgb('#e6edf8'),
        snow: WHITE,
        snowShade: hexRgb('#c6d5ec'),
        road: hexRgb('#d3dcea'),
        rut: hexRgb('#aebbd2'),
        tree: hexRgb('#2c6a4d'),
        bark: hexRgb('#5c4a44'),
        walls: [
          hexRgb('#b24a40'),
          hexRgb('#6f88b4'),
          hexRgb('#e9dcc4'),
          hexRgb('#8fae96'),
          hexRgb('#d9b25c'),
          hexRgb('#94708f'),
        ] as const,
        roof: hexRgb('#5a6377'),
        trim: WHITE,
        shutter: hexRgb('#3f5a52'),
        window: hexRgb('#ffe6ad'),
        windowGlow: hexRgb('#ffd27a'),
        glass: hexRgb('#8fa3c2'),
        door,
        wreath: hexRgb('#2f7d55'),
        warm: hexRgb('#e0a94a'),
        smoke: hexRgb('#f2f5fa'),
        flake: hexRgb('#8fa5c9'),
        silhouette: hexRgb('#3a4a66'),
        frost: hexRgb('#9fb8dc'),
        cars: [hexRgb('#2d6b57'), hexRgb('#a8323a'), hexRgb('#44608f')] as const,
      }
    : {
        light,
        skyTop: mixRgb(NIGHT_TOP, background, tint),
        skyLow: mixRgb(NIGHT_LOW, background, tint * 0.6),
        skyGlow: NIGHT_GLOW,
        star: hexRgb('#eef2ff'),
        moon: hexRgb('#fdf6dd'),
        hillFar: hexRgb('#22326a'),
        hillNear: hexRgb('#3b4f92'),
        snow: NIGHT_SNOW,
        snowShade: NIGHT_SNOW_SHADE,
        road: hexRgb('#5a6ea6'),
        rut: hexRgb('#3c4d80'),
        tree: mixRgb(PINE, background, tint),
        bark: hexRgb('#1a1626'),
        walls: [
          hexRgb('#58242a'),
          hexRgb('#2c3a60'),
          hexRgb('#6a6f8c'),
          hexRgb('#2f4a48'),
          hexRgb('#6b5636'),
          hexRgb('#463156'),
        ] as const,
        roof: hexRgb('#161c33'),
        trim: hexRgb('#cfd9f2'),
        shutter: hexRgb('#10192c'),
        window: WINDOW_GOLD,
        windowGlow: hexRgb('#ffae45'),
        glass: hexRgb('#101a3a'),
        door,
        wreath: hexRgb('#1f6a45'),
        warm: hexRgb('#ffe2a6'),
        smoke: hexRgb('#aab6d8'),
        flake: WHITE,
        silhouette: hexRgb('#04081a'),
        frost: WHITE,
        cars: [hexRgb('#1f4b3e'), hexRgb('#6e1f28'), hexRgb('#27365c')] as const,
      };
  return {
    ...look,
    key: `${palette.scheme}|${rgbKey([look.skyTop, look.skyLow, look.skyGlow, look.tree, look.door])}`,
  };
}

/**
 * The same look seen through `amount` of winter air: everything solid drifts toward
 * the colour of the low sky, the way a far hillside does. Lights keep their colour.
 */
export function hazeLook(look: LaneLook, amount: number): LaneLook {
  if (amount <= 0) {
    return look;
  }
  const air = mixRgb(look.skyLow, look.skyGlow, 0.4);
  const far = (color: Rgb): Rgb => mixRgb(color, air, amount);
  const [a, b, c, d, e, f] = look.walls;
  return {
    ...look,
    hillFar: far(look.hillFar),
    hillNear: far(look.hillNear),
    snow: far(look.snow),
    snowShade: far(look.snowShade),
    tree: far(look.tree),
    bark: far(look.bark),
    walls: [far(a), far(b), far(c), far(d), far(e), far(f)],
    roof: far(look.roof),
    trim: far(look.trim),
    shutter: far(look.shutter),
    glass: far(look.glass),
    door: far(look.door),
    wreath: far(look.wreath),
  };
}
