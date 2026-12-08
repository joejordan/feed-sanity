// Colour for the Penny Candy backdrop: the active theme palette resolved into
// the wallpaper, the six sweet colours and the trim the scene paints with. A
// light palette is a sweet shop by day; a dark one is the same shop after
// closing, with the sweets lit against the dark.

import type { Rgb, ScenePalette } from './palette';
import { CANDY_COLORS } from '../../theming/color';
import { gasTone } from './nebula-look';
import { BLACK, hexRgb, mixRgb, rgbKey, WHITE } from './palette';

/** One of every flavour: raspberry, orange, lemon, mint, blue raspberry, grape. */
const SWEETS: readonly Rgb[] = CANDY_COLORS.map(hexRgb);
/** How many colours a sweet or a gumball can come in. */
export const SWEET_TONES = SWEETS.length;
/** The slot the theme's second accent takes over, where one is set: mint. */
const SECOND_SLOT = 3;

export interface CandyLook {
  readonly light: boolean;
  /** Wallpaper ground and the stripe laid over it. */
  readonly base: Rgb;
  readonly stripe: Rgb;
  /** Warm pools of shop light near the top corners. */
  readonly glow: Rgb;
  /** `SWEET_TONES` sweet colours. The first follows the theme's accent. */
  readonly candy: readonly Rgb[];
  /** Lollipop sticks, wrapper ends and the white of a peppermint. */
  readonly cream: Rgb;
  /** Soft shadow that lifts each sweet off the wallpaper. */
  readonly shadow: Rgb;
  /** Stable key so cached layers and sprites repaint only when a colour changes. */
  readonly key: string;
}

/** A colour's hue at boiled-sweet strength: bright, saturated, never pastel or muddy. */
function sweetTone(color: Rgb): Rgb {
  return gasTone(color, 0.62, 0.86);
}

export function resolveCandyLook(palette: ScenePalette): CandyLook {
  const light = palette.scheme === 'light';
  const candy: Rgb[] = [...SWEETS];
  if (!palette.native) {
    candy[0] = sweetTone(palette.accent);
    if (palette.hasSecondary) {
      candy[SECOND_SLOT] = sweetTone(palette.alt);
    }
  }
  const lead = candy[0] ?? WHITE;
  const base = light ? palette.background : mixRgb(palette.background, BLACK, 0.12);
  const look = {
    light,
    base,
    stripe: mixRgb(base, lead, light ? 0.2 : 0.16),
    glow: light ? mixRgb(WHITE, candy[2] ?? lead, 0.12) : mixRgb(lead, candy[2] ?? lead, 0.4),
    candy,
    cream: light ? hexRgb('#fffaf3') : hexRgb('#f6ecdf'),
    shadow: light ? mixRgb(palette.text, lead, 0.45) : BLACK,
  };
  return {
    ...look,
    key: `${palette.scheme}|${rgbKey([look.base, look.stripe, look.glow, look.shadow, ...candy])}`,
  };
}
