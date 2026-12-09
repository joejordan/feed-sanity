// Declarative Surface Material Compiler, Cross-Site Layout Token Compiler,
// and `@fs-*` Semantic CSS Expander.
//
// Enforces Feed Sanity's hard compositing & cascade invariants by construction:
// - Emits into `@layer fs-finish` / `@layer fs-mapping` / `@layer fs-user`
// - Caps `backdrop-filter: blur()` to `<= 10px` and restricts it to `leafCards` ONLY
// - Forces `feedHover` shadows to `inset` ONLY (zero outer scroll repaints)
// - Routes focus rings onto `searchContainers:focus-within` and clears bare inner inputs

import type {
  SiteThemeMapping,
  SurfaceSelectors,
  ThemeColorScheme,
  ThemePalette,
} from '../theming/types';
import type { EvalContext } from './expr';
import type {
  InsetShadowSpec,
  LayoutTokens,
  MaterialCardStyle,
  MaterialGradientSpec,
  MaterialGradientTile,
  MaterialShadowSpec,
  MaterialSlotStyle,
  MaterialSpec,
  SignalSpec,
} from './types';
import { OVERLAY_ATTR } from '../surface';
import { clamp } from '../theme-effects/digital-rain/math';
import {
  getSurfaceParamSpecs,
  resolveEffectParams,
  THEME_EFFECT_BOUNDS,
} from '../theme-effects/param-specs';
import { isOneOf, readClampedNumber } from '../theme-effects/scene-schema';
import { splitSelectorList } from '../theming/adaptive-compiler';
import { hexWithAlpha, SNOW_TINT } from '../theming/color';
import { TEXT_FIELD_SELECTORS, TEXT_INPUT_SELECTOR } from '../theming/types';
import { evaluateColorCss, evaluateScalar } from './expr';
import { LAYOUT_TOKEN_BOUNDS, TILE_REPEATS } from './types';

const MAX_GLASS_BLUR_PX = 10;

export const PRISM_ANGLE_VAR = '--fs-ptr-angle';
/** Default portal/modal overlay scopes that re-bind `--fs-reveal-canvas` without painting full-viewport curtains. */
export const DEFAULT_OVERLAY_SCOPES: readonly string[] = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="tooltip"]',
  '[aria-modal="true"]',
  'dialog',
  '[popover]',
  '[data-radix-popper-content-wrapper]',
  '[data-floating-ui-portal]',
  '[data-headlessui-portal]',
  'reach-portal',
  '[data-popper-placement]',
  '[data-tippy-root]',
  `[${OVERLAY_ATTR}]`,
];
/** Default confirmed floating popup cards (bare `[role="dialog"]` excluded so full-viewport centering frames stay transparent). */
export const DEFAULT_POPUPS: readonly string[] = ['[role="menu"]', '[role="listbox"]'];
export const DEFAULT_SHELL_LANDMARKS: readonly string[] = ['main', '[role="main"]'];

/** Resolves overlay/modal scopes combining universal dialog landmarks with any site-declared portal scopes. */
export function resolveOverlayScopes(surfaces?: SurfaceSelectors): readonly string[] {
  return surfaces?.overlayScopes && surfaces.overlayScopes.length > 0
    ? [...new Set([...DEFAULT_OVERLAY_SCOPES, ...surfaces.overlayScopes])]
    : DEFAULT_OVERLAY_SCOPES;
}

/** Computes safe surface alpha values from `glassStrength` (`0..0.65`) with blur capped `<= 8px`. */
export function resolveGlassMetrics(glassStrength: number): {
  readonly columnAlpha: number;
  readonly cardAlpha: number;
  readonly blurPx: number;
} {
  const clamped = clamp(
    glassStrength,
    THEME_EFFECT_BOUNDS.glassStrength.min,
    THEME_EFFECT_BOUNDS.glassStrength.max,
  );
  const columnAlpha = Number((0.92 - clamped * 0.34).toFixed(2));
  const cardAlpha = Number((0.95 - clamped * 0.28).toFixed(2));
  const blurPx = Math.min(8, Math.round(4 + clamped * 6));
  return { columnAlpha, cardAlpha, blurPx };
}

export function resolvePopups(surfaces?: SurfaceSelectors): readonly string[] {
  return surfaces?.popups && surfaces.popups.length > 0 ? surfaces.popups : DEFAULT_POPUPS;
}

/** Expands an optional array of comma-separated selector strings into deduplicated trimmed selectors. */
function expandSelectors(list: readonly string[] | undefined): string[] {
  if (!list || list.length === 0) {
    return [];
  }
  return [...new Set(list.flatMap((entry) => splitSelectorList(entry)))];
}

/**
 * Applies a surface finish focus ring to standalone text inputs while moving the ring
 * onto rounded `searchContainers` via `:focus-within` so bare inner `<input>` and
 * `<textarea>` nodes inside pill wrappers never paint a rectangular focus box over
 * curved pill edges.
 */
export function compileInputFocusRules(
  searchContainers: readonly string[] | undefined,
  focusShadow: string,
): string[] {
  const standaloneFocus = TEXT_FIELD_SELECTORS.map((field) => `${field}:focus-visible`).join(', ');
  const rules: string[] = [`${standaloneFocus} {\n  box-shadow: ${focusShadow} !important;\n}`];
  const expanded = expandSelectors(searchContainers);
  if (expanded.length > 0) {
    const focusWithin = expanded.map((sel) => `${sel}:focus-within`).join(',\n');
    const innerInputs = expanded
      .flatMap((sel) => TEXT_FIELD_SELECTORS.map((field) => `${sel} ${field}:focus-visible`))
      .join(',\n');
    rules.push(
      `${focusWithin} {\n  box-shadow: ${focusShadow} !important;\n  outline: none !important;\n}`,
      `${innerInputs} {\n  box-shadow: none !important;\n  outline: none !important;\n}`,
    );
  }
  return rules;
}

/* -------------------------------------------------------------------------- */
/* Declarative Built-In Material Presets (Replacing 8 Hardcoded Branches)     */
/* -------------------------------------------------------------------------- */

export const PRISM_DEFAULT_SIGNALS: Readonly<Record<string, SignalSpec>> = {
  ptrAngle: {
    kind: 'expr',
    expr: '$param.baseAngle + ($signal.pointer.x - 0.5) * $param.sweep + ($signal.pointer.y - 0.5) * $param.sweep * 0.4',
    mod: 360,
    quantize: 4,
    unit: 'deg',
  },
};

/** Candy Glaze icing: strawberry on a light card, a paler pour of the accent on a dark one. */
const ICING =
  'scheme(alpha(mix(accent, white, 0.5), 0.92 * $param.icing), alpha(mix(accent, white, 0.42), 0.95 * $param.icing))';
/** Snowcap snow: near white on a dark card, a cold blue-white on a light one so it still reads. */
const SNOW = `scheme(alpha(${SNOW_TINT.dark}, 0.94 * $param.snow), alpha(mix(${SNOW_TINT.light}, accent, 0.08), 0.95 * $param.snow))`;
/** The cold blue that snow shades toward where the light does not reach it. */
const SNOW_SHADOW_TINT = '#6f88c8';
/** The top of the snow, where the light falls on it. */
const SNOW_LIT = `scheme(alpha(white, 0.97 * $param.snow), alpha(mix(${SNOW_TINT.light}, white, 0.6), 0.97 * $param.snow))`;
/** Snow in shade: how far toward the shadow tint it goes on a dark card, and on a light one. */
const shadedSnow = (onDark: number, onLight: number): string =>
  `scheme(alpha(mix(${SNOW_TINT.dark}, ${SNOW_SHADOW_TINT}, ${onDark}), 0.95 * $param.snow), alpha(mix(${SNOW_TINT.light}, ${SNOW_SHADOW_TINT}, ${onLight}), 0.96 * $param.snow))`;
/** The lower edge of a lump, turning away from the light. */
const SNOW_DIP = shadedSnow(0.3, 0.2);
/** The underside of the snow where it overhangs the card. */
const SNOW_UNDERSIDE = shadedSnow(0.7, 0.52);
/** Icicles: clear enough that the card shows through them. */
const ICE = `scheme(alpha(mix(${SNOW_TINT.dark}, #9db8ff, 0.3), 0.72 * $param.snow), alpha(mix(${SNOW_TINT.light}, ${SNOW_SHADOW_TINT}, 0.48), 0.78 * $param.snow))`;
/** The shadow the snow throws down the face of the card. */
const SNOW_CAST = 'scheme(alpha(black, 0.36 * $param.snow), alpha(#283c6e, 0.16 * $param.snow))';

/**
 * One row of a shaped trim hanging from the top edge of a surface: a small radial
 * shape, solid out to `solidTo` and cut off just past it, repeated along the edge.
 */
function trimRow(
  color: string,
  shape: string,
  solidTo: string,
  cutAt: string,
  size: string,
  position?: string,
): MaterialGradientSpec {
  return {
    kind: 'radial',
    shape,
    at: '50% 0%',
    stops: [
      { color, at: solidTo.endsWith('px') ? '0px' : '0%' },
      { color, at: solidTo },
      { color: 'transparent', at: cutAt },
    ],
    tile: position === undefined ? { size } : { size, position },
  };
}

/** The solid band along the top edge that a trim's shapes hang from. */
function trimBand(color: string): MaterialGradientSpec {
  return {
    kind: 'linear',
    angle: 180,
    stops: [
      { color, at: '0px' },
      { color, at: '3px' },
      { color: 'transparent', at: '3px' },
    ],
  };
}

interface SnowLump {
  /** Half its width and how far it sags below the top edge, in CSS pixels. */
  readonly halfWidth: number;
  readonly depth: number;
  /** How far apart lumps of this kind come, and where the first one starts. */
  readonly every: number;
  readonly first: number;
  /**
   * The icicle that hangs from its lowest point, which is where meltwater would run to:
   * how many lumps apart one comes, how far it hangs below the snow, and how wide it is
   * where it leaves it.
   */
  readonly icicle: { readonly apart: number; readonly length: number; readonly root: number };
}

/**
 * The lumps of snow sagging over the top edge of a card. Each kind repeats, but their
 * spacings are all prime, so the edge the four make together never repeats within a card.
 */
const SNOW_LUMPS: readonly SnowLump[] = [
  { halfWidth: 27, depth: 9, every: 71, first: 9, icicle: { apart: 3, length: 8, root: 3.6 } },
  { halfWidth: 17, depth: 6.5, every: 43, first: 30, icicle: { apart: 4, length: 5.5, root: 3 } },
  { halfWidth: 39, depth: 7.5, every: 113, first: 52, icicle: { apart: 2, length: 14, root: 4.4 } },
  { halfWidth: 12, depth: 11, every: 157, first: 97, icicle: { apart: 1, length: 11, root: 4.2 } },
];

/** How much lower than a lump its shadowed underside shows. */
const SNOW_UNDERSIDE_DROP = 1.6;

/** A number for CSS without a trailing run of decimals. */
const round2 = (value: number): number => Number(value.toFixed(2));
const px = (value: number): string => `${round2(value)}px`;

/** One kind of lump: lit across the top and turning blue toward its lower edge. */
function snowLump(lump: SnowLump): MaterialGradientSpec {
  return {
    kind: 'radial',
    shape: `ellipse ${px(lump.halfWidth)} ${px(lump.depth)}`,
    at: '50% 0%',
    stops: [
      { color: SNOW, at: '0%' },
      { color: SNOW, at: '58%' },
      { color: SNOW_DIP, at: '90%' },
      { color: SNOW_DIP, at: '96%' },
      { color: 'transparent', at: '100%' },
    ],
    tile: { size: `${px(lump.every)} ${px(lump.depth + 1)}`, position: `${px(lump.first)} 0` },
  };
}

/** The same lump a little larger and in shadow, drawn underneath so only its lower rim shows. */
function snowUnderside(lump: SnowLump): MaterialGradientSpec {
  const depth = lump.depth + SNOW_UNDERSIDE_DROP;
  return trimRow(
    SNOW_UNDERSIDE,
    `ellipse ${px(lump.halfWidth + 0.5)} ${px(depth)}`,
    '92%',
    '100%',
    `${px(lump.every)} ${px(depth + 1)}`,
    `${px(lump.first)} 0`,
  );
}

/** How wide the soft edge of an icicle is, in degrees of the sweep that draws it. */
const ICICLE_SOFT_EDGE = 2.2;

/**
 * A lump's icicle: a narrow sweep either side of straight up from a point on the bottom edge
 * of its tile, so it is widest under the snow and comes to a point below it.
 */
function icicle(lump: SnowLump): MaterialGradientSpec {
  const { apart, length, root } = lump.icicle;
  const every = lump.every * apart;
  const half = (Math.atan(root / 2 / length) * 180) / Math.PI;
  const soft = Math.min(half * 0.6, ICICLE_SOFT_EDGE);
  const at = (degrees: number): string => `${round2(degrees)}deg`;
  return {
    kind: 'conic',
    from: 360 - half - soft,
    at: '50% 100%',
    stops: [
      { color: 'transparent', at: '0deg' },
      { color: ICE, at: at(soft * 1.4) },
      { color: ICE, at: at(2 * half + soft * 0.6) },
      { color: 'transparent', at: at(2 * (half + soft)) },
    ],
    tile: {
      size: `${px(every)} ${px(lump.depth + length)}`,
      // The point sits under the middle of its lump.
      position: `${px(lump.first + (lump.every - every) / 2)} 0`,
    },
  };
}

/** A wash drawn once over the whole surface, so none of it comes round again under the border. */
const ONCE: MaterialGradientTile = { size: '100% 100%', repeat: 'no-repeat' };

/** Snow lying along the top edge, brightest on top. */
const SNOW_BAND: MaterialGradientSpec = {
  kind: 'linear',
  angle: 180,
  stops: [
    { color: SNOW_LIT, at: '0px' },
    { color: SNOW, at: '3px' },
    { color: SNOW, at: '4px' },
    { color: 'transparent', at: '5.2px' },
  ],
  tile: ONCE,
};

/** The underside of that band, and below it the shadow the snow throws down the card. */
const SNOW_SHADOW: MaterialGradientSpec = {
  kind: 'linear',
  angle: 180,
  stops: [
    { color: SNOW_UNDERSIDE, at: '0px' },
    { color: SNOW_UNDERSIDE, at: '5.6px' },
    { color: SNOW_CAST, at: '6.8px' },
    { color: 'transparent', at: '20px' },
  ],
  tile: ONCE,
};

export const MATERIAL_PRESETS: Readonly<Record<string, MaterialSpec>> = {
  solid: {},
  glass: {
    glass: { strength: 0.24, saturation: '$param.saturation' },
    cards: {
      shadows: [
        {
          inset: true,
          x: 0,
          y: 1,
          blur: 0,
          spread: 0,
          color: 'scheme(alpha(text, 0.08), alpha(text, 0.14))',
        },
        { x: 0, y: 8, blur: 24, color: 'alpha(black, 0.18)' },
      ],
    },
    softSurfaces: {
      shadows: [
        {
          inset: true,
          x: 0,
          y: 1,
          blur: 0,
          spread: 0,
          color: 'scheme(alpha(text, 0.08), alpha(text, 0.14))',
        },
      ],
    },
  },
  gradient: {
    cards: {
      gradients: [
        {
          kind: 'linear',
          angle: '$param.angle',
          stops: [
            {
              color:
                'scheme(alpha(accent, 0.14 * $param.strength), alpha(accent, 0.08 * $param.strength))',
              at: '0%',
            },
            { color: 'alpha(surface, 0.02)', at: '48%' },
            {
              color:
                'scheme(alpha(accent2, 0.1 * $param.strength), alpha(accent2, 0.05 * $param.strength))',
              at: '100%',
            },
          ],
        },
      ],
    },
    primaryCta: {
      gradients: [
        {
          kind: 'linear',
          angle: 'max(0, $param.angle - 10)',
          stops: [
            { color: 'accent', at: '0%' },
            { color: 'accent2', at: '100%' },
          ],
        },
      ],
    },
  },
  neon: {
    cards: {
      border: 'alpha(accent, 0.45 * $param.glow)',
      shadows: [
        { x: 0, y: 0, blur: 0, spread: 1, color: 'alpha(accent, 0.25 * $param.glow)' },
        { x: 0, y: 0, blur: 16, color: 'alpha(accent, 0.16 * $param.glow)' },
      ],
    },
    focusRing: [
      { x: 0, y: 0, blur: 0, spread: 2, color: 'alpha(accent, 0.5 * $param.glow)' },
      { x: 0, y: 0, blur: 12, color: 'alpha(accent, 0.28 * $param.glow)' },
    ],
    feedHover: {
      shadows: [
        { x: 2, y: 0, blur: 0, spread: 0, color: 'accent' },
        { x: 0, y: 0, blur: 12, color: 'alpha(accent, 0.14 * $param.glow)' },
      ],
    },
    primaryCta: {
      shadows: [
        { x: 0, y: 0, blur: 12, color: 'alpha(accent, 0.46 * $param.glow)' },
        { inset: true, x: 0, y: 0, blur: 0, spread: 1, color: 'alpha(text, 0.2)' },
      ],
    },
    columns: {
      border: 'alpha(accent, 0.3 * $param.glow)',
      shadows: [{ x: 0, y: 0, blur: 0, spread: 1, color: 'alpha(border, 0.28 * $param.glow)' }],
    },
    search: {
      background: 'alpha(surfaceAlt, 0.9)',
      border: 'alpha(accent, 0.4 * $param.glow)',
    },
  },
  prism: {
    reactiveVars: { [PRISM_ANGLE_VAR]: 'ptrAngle' },
    cards: {
      gradients: [
        {
          kind: 'linear',
          angle: `var(${PRISM_ANGLE_VAR}, $param.baseAngle)`,
          stops: [
            {
              color:
                'scheme(alpha(accent, 0.14 * $param.strength), alpha(accent, 0.1 * $param.strength))',
              at: '0%',
            },
            { color: 'alpha(surface, 0.02)', at: '42%' },
            {
              color:
                'scheme(alpha(accent2, 0.13 * $param.strength), alpha(accent2, 0.08 * $param.strength))',
              at: '100%',
            },
          ],
        },
      ],
      border: 'scheme(alpha(accent, 0.34 * $param.glow), alpha(accent, 0.28 * $param.glow))',
      shadows: [
        {
          inset: true,
          x: 0,
          y: 1,
          blur: 0,
          spread: 0,
          color: 'scheme(alpha(text, 0.11 * $param.strength), alpha(text, 0.18 * $param.strength))',
        },
        { x: 0, y: 0, blur: 0, spread: 1, color: 'alpha(accent, 0.18 * $param.glow)' },
        {
          x: 0,
          y: 6,
          blur: 16,
          color: 'scheme(alpha(accent2, 0.14 * $param.glow), alpha(accent2, 0.1 * $param.glow))',
        },
      ],
    },
    focusRing: [
      { x: 0, y: 0, blur: 0, spread: 2, color: 'alpha(accent, 0.55 * $param.glow)' },
      { x: 0, y: 0, blur: 14, color: 'alpha(accent2, 0.32 * $param.glow)' },
    ],
    feedHover: {
      shadows: [
        { x: 2, y: 0, blur: 0, spread: 0, color: 'accent' },
        {
          x: 0,
          y: 1,
          blur: 0,
          spread: 0,
          color: 'scheme(alpha(text, 0.11 * $param.strength), alpha(text, 0.18 * $param.strength))',
        },
        { x: 0, y: 0, blur: 12, color: 'alpha(accent, 0.14 * $param.glow)' },
      ],
    },
    primaryCta: {
      gradients: [
        {
          kind: 'linear',
          angle: `var(${PRISM_ANGLE_VAR}, $param.baseAngle)`,
          stops: [
            { color: 'accent', at: '0%' },
            { color: 'accent2', at: '100%' },
          ],
        },
      ],
      shadows: [
        { x: 0, y: 0, blur: 12, color: 'alpha(accent, 0.4 * $param.glow)' },
        { inset: true, x: 0, y: 1, blur: 0, spread: 0, color: 'alpha(text, 0.28)' },
      ],
    },
    columns: {
      border: 'alpha(accent, 0.24 * $param.glow)',
      shadows: [{ x: 0, y: 0, blur: 0, spread: 1, color: 'alpha(accent2, 0.2 * $param.glow)' }],
    },
    search: {
      background: 'alpha(surfaceAlt, 0.9)',
      border: 'alpha(accent, 0.36 * $param.glow)',
    },
  },
  moonlit: {
    cards: {
      gradients: [
        {
          kind: 'linear',
          angle: 180,
          stops: [
            {
              color: 'scheme(alpha(text, 0.07 * $param.sheen), alpha(text, 0.05 * $param.sheen))',
              at: '0%',
            },
            { color: 'transparent', at: '38%' },
            { color: 'transparent', at: '66%' },
            {
              color: 'scheme(alpha(accent, 0.08 * $param.glow), alpha(accent, 0.05 * $param.glow))',
              at: '100%',
            },
          ],
        },
      ],
      shadows: [
        {
          inset: true,
          x: 0,
          y: 1,
          blur: 0,
          spread: 0,
          color: 'scheme(alpha(text, 0.11 * $param.sheen), alpha(text, 0.16 * $param.sheen))',
        },
        {
          inset: true,
          x: 0,
          y: -1,
          blur: 0,
          spread: 0,
          color: 'scheme(alpha(accent, 0.26 * $param.glow), alpha(accent, 0.3 * $param.glow))',
        },
        {
          x: 0,
          y: 14,
          blur: 26,
          spread: -16,
          color: 'scheme(alpha(accent, 0.3 * $param.glow), alpha(accent, 0.22 * $param.glow))',
        },
      ],
    },
    focusRing: [
      { x: 0, y: 0, blur: 0, spread: 2, color: 'alpha(accent, 0.5 * $param.glow)' },
      { x: 0, y: 10, blur: 20, spread: -10, color: 'alpha(accent, 0.45 * $param.glow)' },
    ],
    feedHover: {
      shadows: [
        {
          x: 0,
          y: 1,
          blur: 0,
          spread: 0,
          color: 'scheme(alpha(text, 0.11 * $param.sheen), alpha(text, 0.16 * $param.sheen))',
        },
        { x: 0, y: -2, blur: 0, spread: 0, color: 'alpha(accent, 0.6 * $param.glow)' },
        { x: 0, y: -14, blur: 16, spread: -12, color: 'alpha(accent, 0.45 * $param.glow)' },
      ],
    },
    primaryCta: {
      gradients: [
        {
          kind: 'linear',
          angle: 180,
          stops: [
            { color: 'accent', at: '0%' },
            { color: 'accent2', at: '100%' },
          ],
        },
      ],
      shadows: [
        { x: 0, y: 8, blur: 18, spread: -8, color: 'alpha(accent, 0.6 * $param.glow)' },
        { inset: true, x: 0, y: 1, blur: 0, spread: 0, color: 'alpha(text, 0.3)' },
      ],
    },
    columns: {
      border: 'alpha(text, 0.1 * $param.sheen)',
      shadows: [{ x: 0, y: 0, blur: 0, spread: 1, color: 'alpha(accent, 0.2 * $param.glow)' }],
    },
    search: {
      background: 'alpha(surfaceAlt, 0.9)',
      border: 'alpha(accent, 0.3 * $param.glow)',
    },
  },
  dappled: {
    cards: {
      gradients: [
        {
          kind: 'radial',
          shape: 'ellipse 38% 72%',
          at: '9% 0%',
          stops: [
            {
              color: 'scheme(alpha(sun, 0.13 * $param.light), alpha(sun, 0.17 * $param.light))',
              at: '0%',
            },
            { color: 'transparent', at: '70%' },
          ],
        },
        {
          kind: 'radial',
          shape: 'ellipse 20% 44%',
          at: '47% 0%',
          stops: [
            {
              color: 'scheme(alpha(sun, 0.075 * $param.light), alpha(sun, 0.1 * $param.light))',
              at: '0%',
            },
            { color: 'transparent', at: '72%' },
          ],
        },
        {
          kind: 'radial',
          shape: 'ellipse 28% 54%',
          at: '84% 3%',
          stops: [
            {
              color: 'scheme(alpha(sun, 0.075 * $param.light), alpha(sun, 0.1 * $param.light))',
              at: '0%',
            },
            { color: 'transparent', at: '72%' },
          ],
        },
        {
          kind: 'radial',
          shape: 'ellipse 48% 62%',
          at: '100% 100%',
          stops: [
            {
              color: 'scheme(alpha(accent, 0.09 * $param.glow), alpha(accent, 0.07 * $param.glow))',
              at: '0%',
            },
            { color: 'transparent', at: '72%' },
          ],
        },
      ],
      border: 'scheme(alpha(accent, 0.22 * $param.glow), alpha(accent, 0.26 * $param.glow))',
      shadows: [
        {
          inset: true,
          x: 0,
          y: 1,
          blur: 0,
          spread: 0,
          color: 'scheme(alpha(sun, 0.3 * $param.light), alpha(sun, 0.42 * $param.light))',
        },
        {
          x: 0,
          y: 14,
          blur: 26,
          spread: -18,
          color: 'scheme(alpha(accent, 0.26 * $param.glow), alpha(accent, 0.2 * $param.glow))',
        },
      ],
    },
    focusRing: [
      { x: 0, y: 0, blur: 0, spread: 2, color: 'alpha(accent, 0.55 * $param.glow)' },
      { x: 0, y: 0, blur: 14, color: 'alpha(sun, 0.3 * $param.light)' },
    ],
    feedHover: {
      shadows: [
        { x: 3, y: 0, blur: 0, spread: 0, color: 'alpha(sun, 0.8 * $param.light)' },
        { x: 28, y: 0, blur: 26, spread: -22, color: 'alpha(sun, 0.32 * $param.light)' },
        {
          x: 0,
          y: 1,
          blur: 0,
          spread: 0,
          color: 'scheme(alpha(sun, 0.3 * $param.light), alpha(sun, 0.42 * $param.light))',
        },
      ],
    },
    primaryCta: {
      gradients: [
        {
          kind: 'linear',
          angle: 135,
          stops: [
            { color: 'accent', at: '0%' },
            { color: 'mix(accent, sun, 0.4)', at: '100%' },
          ],
        },
      ],
      shadows: [
        { x: 0, y: 8, blur: 18, spread: -8, color: 'alpha(accent, 0.55 * $param.glow)' },
        { inset: true, x: 0, y: 1, blur: 0, spread: 0, color: 'alpha(text, 0.3)' },
      ],
    },
    columns: {
      border: 'alpha(accent, 0.2 * $param.glow)',
      shadows: [{ x: 0, y: 0, blur: 0, spread: 1, color: 'alpha(sun, 0.1 * $param.light)' }],
    },
    search: {
      background: 'alpha(surfaceAlt, 0.9)',
      border: 'alpha(accent, 0.3 * $param.glow)',
    },
  },
  caustic: {
    cards: {
      gradients: [
        {
          kind: 'radial',
          shape: 'ellipse 44% 58%',
          at: '14% 0%',
          stops: [
            {
              color:
                'scheme(alpha(mix(accent, #7cebe6, 0.35), 0.14 * $param.caustics), alpha(mix(accent, #6ee7e0, 0.45), 0.16 * $param.caustics))',
              at: '0%',
            },
            { color: 'transparent', at: '72%' },
          ],
        },
        {
          kind: 'radial',
          shape: 'ellipse 26% 42%',
          at: '62% 2%',
          stops: [
            {
              color:
                'scheme(alpha(sun, 0.1 * $param.caustics), alpha(sun, 0.12 * $param.caustics))',
              at: '0%',
            },
            { color: 'transparent', at: '72%' },
          ],
        },
        {
          kind: 'radial',
          shape: 'ellipse 50% 62%',
          at: '96% 100%',
          stops: [
            {
              color:
                'scheme(alpha(accent, 0.1 * $param.caustics), alpha(accent, 0.08 * $param.caustics))',
              at: '0%',
            },
            { color: 'transparent', at: '74%' },
          ],
        },
      ],
      border: 'scheme(alpha(accent, 0.26 * $param.rim), alpha(accent, 0.3 * $param.rim))',
      shadows: [
        {
          inset: true,
          x: 0,
          y: 1,
          blur: 0,
          spread: 0,
          color: 'scheme(alpha(text, 0.18 * $param.rim), alpha(white, 0.72 * $param.rim))',
        },
        {
          inset: true,
          x: 0,
          y: -1,
          blur: 0,
          spread: 0,
          color:
            'scheme(alpha(mix(accent, #7cebe6, 0.35), 0.34 * $param.rim), alpha(mix(accent, #6ee7e0, 0.45), 0.42 * $param.rim))',
        },
        {
          x: 0,
          y: 12,
          blur: 24,
          spread: -16,
          color: 'scheme(alpha(accent, 0.28 * $param.rim), alpha(accent, 0.16 * $param.rim))',
        },
      ],
    },
    focusRing: [
      { x: 0, y: 0, blur: 0, spread: 2, color: 'alpha(accent, 0.52 * $param.rim)' },
      { x: 0, y: 0, blur: 14, color: 'alpha(mix(accent, #7cebe6, 0.35), 0.34 * $param.caustics)' },
    ],
    feedHover: {
      shadows: [
        {
          x: 3,
          y: 0,
          blur: 0,
          spread: 0,
          color: 'alpha(mix(accent, #7cebe6, 0.35), 0.85 * $param.rim)',
        },
        { x: 0, y: 1, blur: 0, spread: 0, color: 'alpha(sun, 0.55 * $param.caustics)' },
        {
          x: 28,
          y: 0,
          blur: 24,
          spread: -22,
          color: 'alpha(mix(accent, #7cebe6, 0.35), 0.34 * $param.caustics)',
        },
      ],
    },
    primaryCta: {
      gradients: [
        {
          kind: 'linear',
          angle: 135,
          stops: [
            { color: 'accent', at: '0%' },
            { color: 'mix(accent, #7cebe6, 0.32)', at: '100%' },
          ],
        },
      ],
      shadows: [
        { x: 0, y: 8, blur: 18, spread: -8, color: 'alpha(accent, 0.5 * $param.rim)' },
        {
          inset: true,
          x: 0,
          y: 1,
          blur: 0,
          spread: 0,
          color: 'scheme(alpha(text, 0.28), alpha(white, 0.45))',
        },
      ],
    },
    columns: {
      border: 'alpha(accent, 0.22 * $param.rim)',
      shadows: [
        {
          x: 0,
          y: 0,
          blur: 0,
          spread: 1,
          color: 'alpha(mix(accent, #7cebe6, 0.35), 0.16 * $param.rim)',
        },
      ],
    },
    search: {
      background: 'alpha(surfaceAlt, 0.9)',
      border: 'alpha(accent, 0.34 * $param.rim)',
    },
  },
  glaze: {
    cards: {
      gradients: [
        // Icing poured over the top edge: a row of round scallops, then longer drips
        // spaced unevenly along it, then the band they hang from.
        trimRow(ICING, 'circle', '7px', '7.6px', '17px 9px'),
        trimRow(ICING, 'ellipse 4.5px 15px', '94%', '100%', '85px 16px', '25px 0'),
        trimRow(ICING, 'ellipse 3.5px 11px', '94%', '100%', '119px 12px', '76px 0'),
        trimBand(ICING),
        // The sugar shell: a hard shine across the top third and the second colour pooling below.
        {
          kind: 'linear',
          angle: 180,
          stops: [
            {
              color: 'scheme(alpha(white, 0.07 * $param.gloss), alpha(white, 0.5 * $param.gloss))',
              at: '0%',
            },
            { color: 'transparent', at: '36%' },
          ],
        },
        {
          kind: 'radial',
          shape: 'ellipse 60% 70%',
          at: '100% 100%',
          stops: [
            {
              color: 'scheme(alpha(sun, 0.12 * $param.gloss), alpha(sun, 0.1 * $param.gloss))',
              at: '0%',
            },
            { color: 'transparent', at: '72%' },
          ],
        },
      ],
      border: 'scheme(alpha(accent, 0.4), alpha(accent, 0.3))',
      shadows: [
        { inset: true, x: 0, y: -2, blur: 0, spread: 0, color: 'alpha(accent, 0.16)' },
        {
          x: 0,
          y: 12,
          blur: 22,
          spread: -14,
          color: 'scheme(alpha(accent, 0.4), alpha(accent, 0.3))',
        },
      ],
    },
    focusRing: [
      { x: 0, y: 0, blur: 0, spread: 2, color: 'alpha(accent, 0.6)' },
      { x: 0, y: 0, blur: 0, spread: 5, color: 'alpha(sun, 0.4)' },
    ],
    // A candy-cane edge: three stripes down the side of the post under the pointer.
    feedHover: {
      shadows: [
        { x: 3, y: 0, blur: 0, spread: 0, color: 'accent' },
        { x: 6, y: 0, blur: 0, spread: 0, color: 'scheme(alpha(white, 0.85), white)' },
        { x: 9, y: 0, blur: 0, spread: 0, color: 'sun' },
      ],
    },
    // A gummy sweet: lit from above, darker underneath, with a wet highlight on top.
    primaryCta: {
      gradients: [
        {
          kind: 'linear',
          angle: 180,
          stops: [
            { color: 'mix(accent, white, 0.26)', at: '0%' },
            { color: 'accent', at: '52%' },
            { color: 'mix(accent, black, 0.14)', at: '100%' },
          ],
        },
      ],
      shadows: [
        { inset: true, x: 0, y: 2, blur: 0, spread: 0, color: 'alpha(white, 0.5 * $param.gloss)' },
        { inset: true, x: 0, y: -2, blur: 0, spread: 0, color: 'alpha(black, 0.16)' },
        { x: 0, y: 8, blur: 16, spread: -8, color: 'alpha(accent, 0.6)' },
      ],
    },
    columns: {
      border: 'alpha(accent, 0.22)',
      shadows: [{ x: 0, y: 0, blur: 0, spread: 1, color: 'alpha(sun, 0.14)' }],
    },
    search: {
      background: 'alpha(surfaceAlt, 0.9)',
      border: 'alpha(accent, 0.36)',
    },
  },
  snowcap: {
    cards: {
      gradients: [
        // A drift lying on the top edge and sagging over it: the band along the edge,
        // the lumps that hang from it, their shadowed undersides, then the icicles and
        // the shadow all of it throws down the card.
        SNOW_BAND,
        ...SNOW_LUMPS.map(snowLump),
        ...SNOW_LUMPS.map(snowUnderside),
        ...SNOW_LUMPS.map(icicle),
        SNOW_SHADOW,
        // Candlelight from below, as if the card stood on a mantel.
        {
          kind: 'radial',
          shape: 'ellipse 70% 62%',
          at: '50% 100%',
          stops: [
            {
              color: 'scheme(alpha(sun, 0.13 * $param.glow), alpha(sun, 0.16 * $param.glow))',
              at: '0%',
            },
            { color: 'transparent', at: '74%' },
          ],
          tile: ONCE,
        },
      ],
      border: 'scheme(alpha(white, 0.2 * $param.snow), alpha(accent, 0.24))',
      // The drift runs under the top edge, which is cleared so the card's outline does not cut
      // it in two. Snow-coloured, the edge would not hold: on a dark theme the healer takes a
      // near-white border for one the site left unthemed and repaints all four sides.
      borderTop: 'transparent',
      gradientsUnderBorder: true,
      // A prime none of the drift's spacings share, so each step along shows a different stretch.
      tileStagger: 137,
      shadows: [
        // The snow piled above the top edge, each layer a little narrower so the ends round off.
        { x: 0, y: -3, blur: 0, spread: 0, color: SNOW_LIT },
        { x: 0, y: -6, blur: 0, spread: -2, color: SNOW_LIT },
        { x: 0, y: -8.5, blur: 0, spread: -4, color: SNOW_LIT },
        {
          inset: true,
          x: 0,
          y: -1,
          blur: 0,
          spread: 0,
          color: 'scheme(alpha(sun, 0.34 * $param.glow), alpha(sun, 0.5 * $param.glow))',
        },
        {
          x: 0,
          y: 14,
          blur: 26,
          spread: -18,
          color: 'scheme(alpha(sun, 0.3 * $param.glow), alpha(sun, 0.26 * $param.glow))',
        },
      ],
    },
    focusRing: [
      { x: 0, y: 0, blur: 0, spread: 2, color: 'alpha(sun, 0.6 * $param.glow)' },
      { x: 0, y: 0, blur: 14, color: 'alpha(accent, 0.34)' },
    ],
    // Snow settles on the post under the pointer, with a holly-red edge.
    feedHover: {
      shadows: [
        { x: 0, y: 3, blur: 0, spread: 0, color: SNOW },
        { x: 3, y: 0, blur: 0, spread: 0, color: 'accent' },
        { x: 0, y: -18, blur: 20, spread: -16, color: 'alpha(sun, 0.4 * $param.glow)' },
      ],
    },
    primaryCta: {
      gradients: [
        {
          kind: 'linear',
          angle: 180,
          stops: [
            { color: 'mix(accent, white, 0.1)', at: '0%' },
            { color: 'mix(accent, black, 0.16)', at: '100%' },
          ],
        },
      ],
      shadows: [
        { inset: true, x: 0, y: 2, blur: 0, spread: 0, color: SNOW },
        { x: 0, y: 0, blur: 14, color: 'alpha(sun, 0.36 * $param.glow)' },
      ],
    },
    columns: {
      border: 'scheme(alpha(white, 0.12 * $param.snow), alpha(accent, 0.16))',
      shadows: [{ x: 0, y: 0, blur: 0, spread: 1, color: 'alpha(sun, 0.12 * $param.glow)' }],
    },
    search: {
      background: 'alpha(surfaceAlt, 0.9)',
      border: 'alpha(sun, 0.32 * $param.glow)',
    },
  },
};

function mergeOpt<T extends object>(base: T | undefined, patch: T | undefined): T | undefined {
  if (!base) return patch;
  if (!patch) return base;
  return { ...base, ...patch };
}

/** Resolves a preset ID or single-level `material.extends` inheritance cleanly. */
export function resolveMaterialSpec(
  material: string | MaterialSpec | null | undefined,
): MaterialSpec | null {
  if (!material) {
    return null;
  }
  if (typeof material === 'string') {
    const preset = Object.hasOwn(MATERIAL_PRESETS, material)
      ? MATERIAL_PRESETS[material]
      : undefined;
    return preset ? { ...preset } : null;
  }
  if (!material.extends) {
    return material;
  }
  const base = Object.hasOwn(MATERIAL_PRESETS, material.extends)
    ? MATERIAL_PRESETS[material.extends]
    : undefined;
  if (!base) {
    return material;
  }
  const { extends: _extends, ...rest } = material;
  const glass = mergeOpt(base.glass, rest.glass);
  const reactiveVars = mergeOpt(base.reactiveVars, rest.reactiveVars);
  const cards = mergeOpt(base.cards, rest.cards);
  const softSurfaces = mergeOpt(base.softSurfaces, rest.softSurfaces);
  const feedHover = mergeOpt(base.feedHover, rest.feedHover);
  const primaryCta = mergeOpt(base.primaryCta, rest.primaryCta);
  const columns = mergeOpt(base.columns, rest.columns);
  const search = mergeOpt(base.search, rest.search);
  return {
    ...base,
    ...rest,
    ...(glass ? { glass } : {}),
    ...(reactiveVars ? { reactiveVars } : {}),
    ...(cards ? { cards } : {}),
    ...(softSurfaces ? { softSurfaces } : {}),
    ...(feedHover ? { feedHover } : {}),
    ...(primaryCta ? { primaryCta } : {}),
    ...(columns ? { columns } : {}),
    ...(search ? { search } : {}),
  };
}

const SAFE_CSS_STOP_AT_RE = /^-?\d+(?:\.\d+)?(?:%|px)$/;
/** Stops go around a sweep, so they are angles or shares of the turn; a length there voids the whole image list. */
const SAFE_CONIC_STOP_AT_RE = /^\d+(?:\.\d+)?(?:%|deg)$/;
/**
 * A shape and a position as CSS reads them, since one it rejects voids the whole image list:
 * a circle takes one radius in pixels and an ellipse two, and a position goes across then
 * down, or is two keywords either way round (`top top` and `10px left` are not positions).
 */
const SAFE_RADIAL_SHAPE_RE =
  /^(?:circle(?:\s+(?:closest-side|farthest-side|closest-corner|farthest-corner|\d+(?:\.\d+)?px))?|ellipse(?:\s+(?:closest-side|farthest-side|closest-corner|farthest-corner|\d+(?:\.\d+)?(?:%|px)\s+\d+(?:\.\d+)?(?:%|px)))?)$/i;
const SAFE_GRADIENT_AT_RE =
  /^(?:(?:left|center|right|-?\d+(?:\.\d+)?(?:%|px))(?:\s+(?:top|center|bottom|-?\d+(?:\.\d+)?(?:%|px)))?|(?:top|center|bottom)(?:\s+(?:left|center|right))?)$/i;
const SAFE_CSS_VAR_ANGLE_RE =
  /^var\(\s*(--fs-(?:sig-[a-zA-Z0-9_-]{1,32}|ptr-angle))(?:\s*,\s*(-?\d+(?:\.\d+)?deg|\$param\.[a-zA-Z][a-zA-Z0-9_]{0,23}))?\s*\)$/;

const SAFE_TILE_SIZE_RE = /^\d+(?:\.\d+)?(?:px|%)\s+\d+(?:\.\d+)?(?:px|%)$/;
const SAFE_TILE_POSITION_RE = /^(?:0|-?\d+(?:\.\d+)?(?:px|%))\s+(?:0|-?\d+(?:\.\d+)?(?:px|%))$/;
interface ResolvedTile {
  readonly size: string;
  readonly repeat: string;
  readonly position: string;
}

/** What CSS gives a background layer that says nothing about tiling: stretched over the whole box. */
const UNTILED: ResolvedTile = { size: 'auto', repeat: 'repeat', position: '0 0' };

/** Validates a gradient's tile. A tile with an unusable size is dropped, so the gradient stretches. */
function resolveTile(tile: MaterialGradientTile | undefined): ResolvedTile {
  const size = typeof tile?.size === 'string' ? tile.size.trim() : '';
  if (!tile || !SAFE_TILE_SIZE_RE.test(size)) {
    return UNTILED;
  }
  const position = typeof tile.position === 'string' ? tile.position.trim() : '';
  return {
    size,
    repeat: isOneOf(tile.repeat, TILE_REPEATS) ? tile.repeat : 'repeat-x',
    position: SAFE_TILE_POSITION_RE.test(position) ? position : '0 0',
  };
}

function safePxStr(raw: unknown, min: number, max: number, fallback = 0): string {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback === 0 ? '0' : `${fallback}px`;
  }
  const n = Number(clamp(raw, min, max).toFixed(2));
  return n === 0 ? '0' : `${n}px`;
}

function formatShadow(
  shadow: MaterialShadowSpec | InsetShadowSpec,
  ctx: EvalContext,
  forceInset: boolean,
): string {
  if (!shadow || typeof shadow !== 'object') {
    return 'none';
  }
  const isInset = forceInset || ('inset' in shadow && shadow.inset === true);
  const color = evaluateColorCss(
    typeof shadow.color === 'string' ? shadow.color : 'transparent',
    ctx,
  );
  const parts: string[] = [];
  if (isInset) {
    parts.push('inset');
  }
  parts.push(safePxStr(shadow.x, -64, 64), safePxStr(shadow.y, -64, 64));
  if (shadow.blur !== undefined || shadow.spread !== undefined) {
    parts.push(safePxStr(shadow.blur, 0, 64));
  }
  if (shadow.spread !== undefined) {
    parts.push(safePxStr(shadow.spread, -32, 32));
  }
  parts.push(color);
  return parts.join(' ');
}

function formatGradient(grad: MaterialGradientSpec, ctx: EvalContext): string {
  if (!grad || typeof grad !== 'object') {
    return 'none';
  }
  const rawStops = Array.isArray(grad.stops) ? grad.stops : [];
  const safeAt = grad.kind === 'conic' ? SAFE_CONIC_STOP_AT_RE : SAFE_CSS_STOP_AT_RE;
  const stops = rawStops
    .map((stop) => {
      const color = evaluateColorCss(typeof stop?.color === 'string' ? stop.color : 'accent', ctx);
      const at = typeof stop?.at === 'string' ? stop.at.trim() : '';
      return at.length > 0 && safeAt.test(at) ? `${color} ${at}` : color;
    })
    .join(', ');
  if (stops.length === 0) {
    return 'none';
  }
  if (grad.kind === 'conic' || grad.kind === 'radial') {
    const rawAt = typeof grad.at === 'string' ? grad.at.trim() : '';
    const at = SAFE_GRADIENT_AT_RE.test(rawAt) ? rawAt : '50% 50%';
    if (grad.kind === 'conic') {
      const from = round2(clamp(evaluateScalar(grad.from, ctx, 0), 0, 360));
      return `conic-gradient(from ${from}deg at ${at}, ${stops})`;
    }
    const rawShape = typeof grad.shape === 'string' ? grad.shape.trim() : '';
    const shape = SAFE_RADIAL_SHAPE_RE.test(rawShape) ? rawShape : 'ellipse 50% 50%';
    return `radial-gradient(${shape} at ${at}, ${stops})`;
  }
  const trimmedAngle = typeof grad.angle === 'string' ? grad.angle.trim() : '';
  const varMatch = SAFE_CSS_VAR_ANGLE_RE.exec(trimmedAngle);
  let angleStr: string;
  if (varMatch) {
    const varName = varMatch[1]!;
    const rawFallback = varMatch[2];
    if (!rawFallback) {
      angleStr = `var(${varName})`;
    } else if (rawFallback.startsWith('$param.')) {
      const deg = Math.round(evaluateScalar(rawFallback, ctx, 132));
      angleStr = `var(${varName}, ${deg}deg)`;
    } else {
      angleStr = `var(${varName}, ${rawFallback})`;
    }
  } else {
    angleStr = `${Math.round(evaluateScalar(grad.angle, ctx, 145))}deg`;
  }
  return `linear-gradient(${angleStr}, ${stops})`;
}

type AnySlotStyle =
  | MaterialSlotStyle
  | {
      readonly background?: string;
      readonly border?: string;
      readonly shadows?: readonly (MaterialShadowSpec | InsetShadowSpec)[];
    };

/** A slot's gradients, without anything in the list that is not one. */
function slotGradients(slot: AnySlotStyle): readonly MaterialGradientSpec[] {
  return slot && typeof slot === 'object' && 'gradients' in slot && Array.isArray(slot.gradients)
    ? slot.gradients.filter((g) => g && typeof g === 'object')
    : [];
}

function compileSlotDeclarations(
  slot: AnySlotStyle,
  ctx: EvalContext,
  forceInset = false,
): string[] {
  if (!slot || typeof slot !== 'object') {
    return [];
  }
  const decls: string[] = [];
  if (typeof slot.background === 'string' && slot.background) {
    decls.push(`  background-color: ${evaluateColorCss(slot.background, ctx)} !important;`);
  }
  const gradients = slotGradients(slot);
  const imgs = gradients.map((g) => formatGradient(g, ctx)).join(', ');
  if (imgs) {
    decls.push(`  background-image: ${imgs} !important;`);
    // The three lists only go out when a layer tiles, and then name every layer, so
    // the stretched washes around a trim keep covering the whole surface.
    if (gradients.some((g) => g.tile)) {
      const tiles = gradients.map((g) => resolveTile(g.tile));
      decls.push(
        `  background-size: ${tiles.map((t) => t.size).join(', ')} !important;`,
        `  background-repeat: ${tiles.map((t) => t.repeat).join(', ')} !important;`,
        `  background-position: ${tiles.map((t) => t.position).join(', ')} !important;`,
      );
    }
    if ('gradientsUnderBorder' in slot && slot.gradientsUnderBorder === true) {
      decls.push('  background-origin: border-box !important;');
    }
  }
  if (typeof slot.border === 'string' && slot.border) {
    decls.push(`  border-color: ${evaluateColorCss(slot.border, ctx)} !important;`);
  }
  if ('borderTop' in slot && typeof slot.borderTop === 'string' && slot.borderTop) {
    decls.push(`  border-top-color: ${evaluateColorCss(slot.borderTop, ctx)} !important;`);
  }
  if (Array.isArray(slot.shadows) && slot.shadows.length > 0) {
    const list = slot.shadows
      .filter((s) => s && typeof s === 'object')
      .map((s) => formatShadow(s, ctx, forceInset))
      .join(', ');
    if (list) {
      decls.push(`  box-shadow: ${list} !important;`);
    }
  }
  return decls;
}

/** How far a stagger may slide a trim, in CSS pixels either way. */
const MAX_TILE_STAGGER = 512;
/** Which surfaces take each step of a stagger, counted among their siblings. */
const STAGGER_STEPS = ['even', '3n'] as const;

/** Only a tile that repeats sideways from a pixel offset can be slid along. */
function slidesSideways(tile: ResolvedTile): boolean {
  return (
    tile !== UNTILED &&
    (tile.repeat === 'repeat' || tile.repeat === 'repeat-x') &&
    /^(?:0|-?[\d.]+px)\s/.test(tile.position)
  );
}

/** A tile's position moved `shift` pixels along, if it is one that slides. */
function slideTile(tile: ResolvedTile, shift: number): string {
  if (!slidesSideways(tile)) {
    return tile.position;
  }
  const [x = '0', y = '0'] = tile.position.split(/\s+/);
  return `${px(Number.parseFloat(x) + shift)} ${y}`;
}

function pushSlotRule(blocks: string[], targets: string, decls: readonly string[]): void {
  if (targets.length > 0 && decls.length > 0) {
    blocks.push(`${targets} {\n${decls.join('\n')}\n}`);
  }
}

/**
 * The rules behind `tileStagger`: the same gradients at other positions on every second
 * and every third card. A card counts by its own place among its siblings, or, when it
 * is alone in a wrapper of its own, by that wrapper's place among its siblings.
 */
function pushTileStagger(
  blocks: string[],
  cards: MaterialCardStyle,
  selectorsInput: readonly string[] | undefined,
  gradients: readonly MaterialGradientSpec[] = slotGradients(cards),
  pseudo = '',
): void {
  const shift = readClampedNumber(cards.tileStagger, -MAX_TILE_STAGGER, MAX_TILE_STAGGER, 0) ?? 0;
  if (shift === 0) {
    return;
  }
  const selectors = expandSelectors(selectorsInput);
  if (selectors.length === 0) {
    return;
  }
  const tiles = gradients.map((g) => resolveTile(g.tile));
  if (!tiles.some(slidesSideways)) {
    return;
  }
  STAGGER_STEPS.forEach((nth, step) => {
    const targets = selectors
      .flatMap((sel) => [
        `${sel}:nth-child(${nth})${pseudo}`,
        `${sel}:only-child:is(:nth-child(${nth}) > *)${pseudo}`,
      ])
      .join(',\n');
    const positions = tiles.map((tile) => slideTile(tile, shift * (step + 1))).join(', ');
    pushSlotRule(blocks, targets, [`  background-position: ${positions} !important;`]);
  });
}

function resolveFeedCardRadius(surfaces: SurfaceSelectors | undefined): number {
  const [minR, maxR] = LAYOUT_TOKEN_BOUNDS.cardRadius;
  return readClampedNumber(surfaces?.feedCardRadius, minR, maxR, 0) ?? 0;
}

/** Formats a validated non-important fallback `border-radius` rule for `surfaces.feedCards`. */
export function compileFeedCardRadiusRule(surfaces: SurfaceSelectors | undefined): string {
  const r = resolveFeedCardRadius(surfaces);
  if (r <= 0) {
    return '';
  }
  const feedCards = expandSelectors(surfaces?.feedCards);
  return feedCards.length > 0 ? `${feedCards.join(',\n')} {\n  border-radius: ${r}px;\n}` : '';
}

const INHERIT_BORDER_RADIUS_DECLS = ['  border-radius: inherit !important;'] as const;

function resolveTopCornerRadiusDecls(surfaces: SurfaceSelectors | undefined): readonly string[] {
  const topRadius = resolveFeedCardRadius(surfaces);
  if (topRadius <= 0) {
    return [
      '  border-radius: 0 !important;',
      '  border-top-left-radius: inherit !important;',
      '  border-top-right-radius: inherit !important;',
    ];
  }
  const expr = `var(--fs-layout-card-radius, ${topRadius}px)`;
  return [`  border-radius: ${expr} ${expr} 0 0 !important;`];
}

function resolveTopTrimTargets(surfaces: SurfaceSelectors | undefined): string[] {
  const cfg = surfaces?.feedCardTopTrimOverlay;
  if (cfg === true) {
    return expandSelectors(surfaces?.feedCards);
  }
  return Array.isArray(cfg) ? expandSelectors(cfg) : [];
}

function pushRelativeAnchor(
  blocks: string[],
  anchored: Set<string>,
  selectors: readonly string[],
): void {
  const fresh = selectors.filter((sel) => !anchored.has(sel));
  if (fresh.length === 0) {
    return;
  }
  for (const sel of fresh) {
    anchored.add(sel);
  }
  pushSlotRule(blocks, fresh.join(',\n'), ['  position: relative;']);
}

function pushHoverOverlay(
  blocks: string[],
  anchored: Set<string>,
  anchorSelectors: readonly string[],
  overlayTargets: readonly string[],
  shadowDecls: readonly string[],
  borderRadiusDecls: readonly string[] = INHERIT_BORDER_RADIUS_DECLS,
): void {
  pushRelativeAnchor(blocks, anchored, anchorSelectors);
  pushSlotRule(blocks, overlayTargets.map((sel) => `${sel}::after`).join(',\n'), [
    '  content: "" !important;',
    '  position: absolute !important;',
    '  inset: 0 !important;',
    '  pointer-events: none !important;',
    ...borderRadiusDecls,
    '  z-index: 2 !important;',
    ...shadowDecls,
  ]);
}

const MAX_TOP_TRIM_OVERLAY_PX = 28;
const MAX_TOP_BORDER_SEAL_PX = 8;
const SAFE_PX_STOP_RE = /^\d+(?:\.\d+)?px$/;
const TOP_TRIM_POSITION_RE = /^(?:0|-?[\d.]+px)\s+(?:0|0px)$/;

interface ExtractedTopTrim {
  readonly trimGradients: readonly MaterialGradientSpec[];
  readonly baseGradients: readonly MaterialGradientSpec[];
  readonly maxTrimPx: number;
}

function topTrimLinearDepth(grad: MaterialGradientSpec, tile: ResolvedTile): number | null {
  if (
    grad.kind !== 'linear' ||
    grad.angle !== 180 ||
    !Array.isArray(grad.stops) ||
    grad.stops.length === 0
  ) {
    return null;
  }
  const isTopAnchored =
    tile === UNTILED || (tile.repeat === 'no-repeat' && TOP_TRIM_POSITION_RE.test(tile.position));
  if (!isTopAnchored) {
    return null;
  }
  let maxStop = 0;
  for (const stop of grad.stops) {
    const at = typeof stop?.at === 'string' ? stop.at.trim() : '';
    if (!SAFE_PX_STOP_RE.test(at)) {
      return null;
    }
    const val = Number.parseFloat(at);
    if (!Number.isFinite(val) || val > MAX_TOP_TRIM_OVERLAY_PX) {
      return null;
    }
    if (val > maxStop) {
      maxStop = val;
    }
  }
  return maxStop;
}

/**
 * Splits a card slot's gradients into top-edge trim layers (top-anchored `repeat-x` tiles plus
 * shallow pixel-stopped `180deg` top linear bands) vs. non-trim base washes (e.g. bottom glows
 * or full-card sheen) in a single pass. When `gradientsUnderBorder` pairs with an explicit
 * `borderTop` (e.g. Snowcap's `borderTop: 'transparent'`), shallow top-edge linear seal bands
 * (`<= 8px`) stay in `baseGradients` too so bordered cards never show a `1px–3px` transparent
 * seam above the padding-box `::before` strip. Returns `null` when no top-edge repeating trim
 * is present.
 */
function extractTopTrim(cards: MaterialCardStyle | undefined): ExtractedTopTrim | null {
  if (!cards || typeof cards !== 'object') {
    return null;
  }
  const trimGradients: MaterialGradientSpec[] = [];
  const baseGradients: MaterialGradientSpec[] = [];
  const keepBorderSeal =
    cards.gradientsUnderBorder === true &&
    typeof cards.borderTop === 'string' &&
    cards.borderTop.length > 0;
  let hasTopTrimTile = false;
  let maxTrimPx = 0;

  for (const grad of slotGradients(cards)) {
    const tile = resolveTile(grad.tile);
    const isTopTile =
      tile !== UNTILED && tile.repeat === 'repeat-x' && TOP_TRIM_POSITION_RE.test(tile.position);
    if (isTopTile) {
      hasTopTrimTile = true;
      trimGradients.push(grad);
      const [, h = '0'] = tile.size.split(/\s+/);
      const pxHeight = h.endsWith('px') ? Number.parseFloat(h) : 0;
      if (Number.isFinite(pxHeight) && pxHeight > maxTrimPx) {
        maxTrimPx = pxHeight;
      }
      continue;
    }
    const linearDepth = topTrimLinearDepth(grad, tile);
    if (linearDepth === null) {
      baseGradients.push(grad);
    } else {
      trimGradients.push(grad);
      if (linearDepth > maxTrimPx) {
        maxTrimPx = linearDepth;
      }
      if (keepBorderSeal && linearDepth <= MAX_TOP_BORDER_SEAL_PX) {
        baseGradients.push(grad);
      }
    }
  }
  return hasTopTrimTile ? { trimGradients, baseGradients, maxTrimPx } : null;
}

/**
 * Mirrors tiled top-edge card trim gradients (e.g. Snowcap drifts/icicles, Candy Glaze icing)
 * onto a slim non-interactive `::before` strip (`z-index: 1`) on `overlayLeafCards` (and active
 * `feedHoverPortalSelectors`) so trims drape gently above flush top thumbnails and inline
 * previews without painting full-card washes over video content.
 */
function pushTopTrimOverlayRules(
  blocks: string[],
  anchored: Set<string>,
  cards: MaterialCardStyle | undefined,
  topTrim: ExtractedTopTrim | null,
  overlayLeafCards: readonly string[],
  surfaces: SurfaceSelectors | undefined,
  ctx: EvalContext,
): void {
  if (!cards || !topTrim || overlayLeafCards.length === 0) {
    return;
  }
  const trimDecls = compileSlotDeclarations({ gradients: topTrim.trimGradients }, ctx);
  if (trimDecls.length === 0) {
    return;
  }
  // Keep strip height within `[cardRadiusMax, MAX_TOP_TRIM_OVERLAY_PX]` so top-corner border
  // radii up to 24px never proportionally shrink on the slim `::before` strip.
  const heightPx = Math.round(
    clamp(topTrim.maxTrimPx, LAYOUT_TOKEN_BOUNDS.cardRadius[1], MAX_TOP_TRIM_OVERLAY_PX),
  );
  const portalTargets = expandSelectors(surfaces?.feedHoverPortalSelectors);
  const overlayTargets = [...new Set([...overlayLeafCards, ...portalTargets])];
  pushRelativeAnchor(blocks, anchored, overlayTargets);
  pushSlotRule(blocks, overlayTargets.map((sel) => `${sel}::before`).join(',\n'), [
    '  content: "" !important;',
    '  position: absolute !important;',
    '  top: 0 !important;',
    '  left: 0 !important;',
    '  right: 0 !important;',
    `  height: ${heightPx}px !important;`,
    '  pointer-events: none !important;',
    ...resolveTopCornerRadiusDecls(surfaces),
    '  z-index: 1 !important;',
    ...trimDecls,
  ]);
  pushTileStagger(blocks, cards, overlayLeafCards, topTrim.trimGradients, '::before');
}

function hasOuterTopShadow(shadows: readonly MaterialShadowSpec[] | undefined): boolean {
  return (
    Array.isArray(shadows) &&
    shadows.some(
      (s) => s && typeof s === 'object' && s.inset !== true && Number.isFinite(s.y) && s.y < 0,
    )
  );
}

type HardEdge = 'top' | 'bottom' | 'left' | 'right';

function readInsetMetrics(shadow: InsetShadowSpec): {
  x: number;
  y: number;
  blur: number;
  spread: number | undefined;
} {
  return {
    x: Number.isFinite(shadow.x) ? shadow.x : 0,
    y: Number.isFinite(shadow.y) ? shadow.y : 0,
    blur:
      typeof shadow.blur === 'number' && Number.isFinite(shadow.blur)
        ? Math.max(0, shadow.blur)
        : 0,
    spread:
      typeof shadow.spread === 'number' && Number.isFinite(shadow.spread)
        ? shadow.spread
        : undefined,
  };
}

function hardEdgeOf(shadow: InsetShadowSpec): HardEdge | null {
  const { x, y, blur, spread } = readInsetMetrics(shadow);
  if (blur !== 0 || (spread ?? 0) > 0) {
    return null;
  }
  if (x === 0 && y !== 0) {
    return y > 0 ? 'top' : 'bottom';
  }
  if (y === 0 && x !== 0) {
    return x > 0 ? 'left' : 'right';
  }
  return null;
}

/**
 * Classifies card-oriented `feedHover` inset shadows into a single primary hard edge bar
 * (preferring bottom -> left -> top -> right) and the remaining non-bar shadows.
 */
function partitionHoverShadows(shadows: readonly InsetShadowSpec[] | undefined): {
  primaryBar: InsetShadowSpec | undefined;
  glows: InsetShadowSpec[];
} {
  const bars: Partial<Record<HardEdge, InsetShadowSpec>> = {};
  const glows: InsetShadowSpec[] = [];
  if (!Array.isArray(shadows)) {
    return { primaryBar: undefined, glows };
  }

  for (const raw of shadows) {
    if (!raw || typeof raw !== 'object') {
      continue;
    }
    const edge = hardEdgeOf(raw);
    if (edge) {
      bars[edge] ??= raw;
      continue;
    }
    glows.push(raw);
  }

  return {
    primaryBar: bars.bottom ?? bars.left ?? bars.top ?? bars.right,
    glows,
  };
}

/**
 * Adapts card-oriented `feedHover` inset shadows for compact table rows (`feedHoverStyle: 'row'`):
 * - Replaces overlines (`y > 0`) and side-edge stripes (`x !== 0`, which collide with flush-left
 *   rank numbers, vote arrows, or checkboxes) with a single crisp 2px bottom-edge underline.
 * - Re-orients top/side soft washes (`(x !== 0 || y > 0) && blur > 0`) into a subtle upward
 *   bottom glow while preserving centered and existing bottom glows.
 */
function adaptRowHoverShadows(shadows: readonly InsetShadowSpec[]): InsetShadowSpec[] {
  const { primaryBar, glows } = partitionHoverShadows(shadows);
  const adaptedGlows = glows.map((raw) => {
    const { x, y, blur, spread } = readInsetMetrics(raw);
    if ((x !== 0 || y > 0) && blur > 0) {
      return {
        x: 0,
        y: -14,
        blur: clamp(blur, 0, 18),
        spread: spread === undefined ? -12 : clamp(spread, -16, -10),
        color: raw.color,
      };
    }
    return raw;
  });
  return primaryBar
    ? [{ x: 0, y: -2, blur: 0, spread: 0, color: primaryBar.color }, ...adaptedGlows]
    : adaptedGlows;
}

function pushLinkHoverRules(
  blocks: string[],
  feedHover: NonNullable<MaterialSpec['feedHover']>,
  surfaces: SurfaceSelectors,
  ctx: EvalContext,
): void {
  const linkSelectors = expandSelectors(surfaces.feedHoverLinks);
  const baseTargets =
    linkSelectors.length > 0
      ? linkSelectors.map((sel) => `${sel}:hover`)
      : expandSelectors(surfaces.feedCards).map((sel) => `${sel} a:hover`);
  const linkTargets = [...new Set([...baseTargets, ...expandSelectors(surfaces.feedHoverStates)])];
  if (linkTargets.length === 0) {
    return;
  }
  const { primaryBar, glows } = partitionHoverShadows(feedHover.shadows);
  const rawColor = primaryBar?.color ?? glows[0]?.color ?? feedHover.border;
  if (typeof rawColor !== 'string' || rawColor.trim().length === 0) {
    return;
  }
  const color = evaluateColorCss(rawColor, ctx);
  pushSlotRule(blocks, linkTargets.join(',\n'), [
    '  text-decoration-line: underline !important;',
    '  text-decoration-style: solid !important;',
    `  text-decoration-color: ${color} !important;`,
    '  text-decoration-thickness: 2px !important;',
    '  text-underline-offset: 2px !important;',
  ]);
}

/**
 * Compiles `material.feedHover` rules onto `surfaces.feedCards:hover` and any extra
 * `surfaces.feedHoverStates`. When `surfaces.feedHoverStyle === 'link'`, paints a crisp
 * themed `2px` underline strictly on `surfaces.feedHoverLinks` (or `${feedCard} a`) instead of
 * drawing box shadows across the enclosing row or container. When `surfaces.feedHoverOverlay` is
 * enabled, inset shadows move onto a non-interactive `::after` overlay (`z-index: 2`) anchored
 * to statically positioned `feedCards` (and optionally mirrored onto active
 * `feedHoverPortalSelectors` for top/side `y >= 0` shadows so external inline video previews
 * never hide vertical bars). When every `feedCard` already carries an outer top cap from
 * `material.cards` (e.g. Snowcap), top-edge-only (`x === 0, y > 0`) hover bars are omitted so
 * hovering never paints a double top border beneath the existing cap.
 */
function pushFeedHoverRules(
  blocks: string[],
  anchored: Set<string>,
  feedHover: MaterialSpec['feedHover'],
  surfaces: SurfaceSelectors | undefined,
  ctx: EvalContext,
  cardShadows?: readonly MaterialShadowSpec[],
): void {
  if (!feedHover || typeof feedHover !== 'object') {
    return;
  }
  if (surfaces?.feedHoverStyle === 'link') {
    pushLinkHoverRules(blocks, feedHover, surfaces, ctx);
    return;
  }
  const feedCards = expandSelectors(surfaces?.feedCards);
  const feedHoverTargets = [
    ...new Set([
      ...feedCards.map((sel) => `${sel}:hover`),
      ...expandSelectors(surfaces?.feedHoverStates),
    ]),
  ];
  if (feedHoverTargets.length === 0) {
    return;
  }
  const targetList = feedHoverTargets.join(',\n');
  const isRowHover = surfaces?.feedHoverStyle === 'row';
  const resolvedFeedHover =
    isRowHover && Array.isArray(feedHover.shadows) && feedHover.shadows.length > 0
      ? { ...feedHover, shadows: adaptRowHoverShadows(feedHover.shadows) }
      : feedHover;
  if (!surfaces?.feedHoverOverlay) {
    // Strictly inset-only by construction to avoid outer scroll repaints.
    pushSlotRule(blocks, targetList, compileSlotDeclarations(resolvedFeedHover, ctx, true));
    return;
  }
  const { shadows, ...baseHover } = resolvedFeedHover;
  const baseDecls = compileSlotDeclarations(baseHover, ctx, true);
  let overlayShadows = shadows;
  if (
    !isRowHover &&
    Array.isArray(shadows) &&
    feedCards.length > 0 &&
    hasOuterTopShadow(cardShadows)
  ) {
    const leafSet = new Set(expandSelectors(surfaces.leafCards));
    if (feedCards.every((sel) => leafSet.has(sel))) {
      overlayShadows = shadows.filter((s) => s && typeof s === 'object' && hardEdgeOf(s) !== 'top');
    }
  }
  const shadowDecls = overlayShadows
    ? compileSlotDeclarations({ shadows: overlayShadows }, ctx, true)
    : [];
  if (shadowDecls.length === 0) {
    pushSlotRule(blocks, targetList, baseDecls);
    return;
  }
  const anchorSelectors = feedCards.length > 0 ? feedCards : feedHoverTargets;
  pushSlotRule(blocks, targetList, baseDecls);
  pushHoverOverlay(blocks, anchored, anchorSelectors, feedHoverTargets, shadowDecls);

  if (!surfaces.feedHoverPortalSelectors?.length || !Array.isArray(overlayShadows)) {
    return;
  }
  const portalTargets = expandSelectors(surfaces.feedHoverPortalSelectors);
  if (portalTargets.length === 0) {
    return;
  }
  // Keep only top/side (`y >= 0`) inset shadows on upper-media preview portals so
  // bottom-edge card underlines/glows (`y < 0`) never duplicate halfway down the card.
  const portalShadows = overlayShadows.filter(
    (s) => s && typeof s === 'object' && (!Number.isFinite(s.y) || s.y >= 0),
  );
  const portalShadowDecls =
    portalShadows.length === overlayShadows.length
      ? shadowDecls
      : compileSlotDeclarations({ shadows: portalShadows }, ctx, true);
  if (portalShadowDecls.length === 0) {
    return;
  }
  pushHoverOverlay(
    blocks,
    anchored,
    portalTargets,
    portalTargets,
    portalShadowDecls,
    resolveTopCornerRadiusDecls(surfaces),
  );
}

export function presetDefaultMaterialParams(
  rawMaterial: string | MaterialSpec | null | undefined,
): Record<string, string | number | boolean> {
  const presetId = typeof rawMaterial === 'string' ? rawMaterial : rawMaterial?.extends;
  if (
    !presetId ||
    presetId === 'solid' ||
    presetId === 'default' ||
    !Object.hasOwn(MATERIAL_PRESETS, presetId)
  ) {
    return {};
  }
  const specs = getSurfaceParamSpecs(presetId as Parameters<typeof getSurfaceParamSpecs>[0]);
  return specs.length > 0 ? resolveEffectParams(specs, undefined) : {};
}

/**
 * Compiles a declarative `MaterialSpec` into site-safe `@layer fs-finish` CSS rules
 * targeting `SiteThemeMapping.surfaces` semantic slots.
 */
export function compileMaterialCss(
  rawMaterial: string | MaterialSpec | null | undefined,
  palette: ThemePalette | null,
  hostScheme: ThemeColorScheme,
  surfaces: SurfaceSelectors | undefined,
  params: Readonly<Record<string, string | number | boolean>> = {},
  signals: Readonly<Record<string, number | string>> = {},
  glassStrengthOverride?: number,
): string {
  const material = resolveMaterialSpec(rawMaterial);
  if (!material) {
    return '';
  }
  const scheme: ThemeColorScheme = palette?.colorScheme ?? hostScheme;
  const mergedParams = { ...presetDefaultMaterialParams(rawMaterial), ...params };
  const ctx: EvalContext = { palette, scheme, params: mergedParams, signals };
  const surfaceHex = evaluateColorCss('surface', ctx);

  const leafList = expandSelectors(surfaces?.leafCards);
  const topTrimTargets = resolveTopTrimTargets(surfaces);
  const topTrimTargetSet = topTrimTargets.length > 0 ? new Set(topTrimTargets) : null;
  const overlayTrimLeafCards = topTrimTargetSet
    ? leafList.filter((sel) => topTrimTargetSet.has(sel))
    : [];
  const topTrim =
    overlayTrimLeafCards.length > 0 && material.cards ? extractTopTrim(material.cards) : null;
  const hostTrimLeafCards =
    topTrim && topTrimTargetSet ? leafList.filter((sel) => !topTrimTargetSet.has(sel)) : leafList;
  const overlayCardBaseSpec =
    topTrim && material.cards ? { ...material.cards, gradients: topTrim.baseGradients } : undefined;

  const leafTargets = surfaces?.leafCards?.join(',\n') ?? '';
  const softTargets = surfaces?.softSurfaces?.join(',\n') ?? '';
  const popupTargets = resolvePopups(surfaces).join(',\n');
  const cardTargets = [hostTrimLeafCards.join(',\n'), popupTargets]
    .filter((s) => s.length > 0)
    .join(',\n');
  const ctaList = expandSelectors(surfaces?.primaryCtas);
  const ctaTargets = ctaList.join(',\n');
  const columnTargets = surfaces?.columns?.join(',\n') ?? '';
  const searchTargets = surfaces?.searchContainers?.join(',\n') ?? '';

  const blocks: string[] = [];

  if (material.glass) {
    const specStrength =
      typeof material.glass.strength === 'number' && Number.isFinite(material.glass.strength)
        ? material.glass.strength
        : 0.24;
    const rawStrength =
      typeof glassStrengthOverride === 'number' && Number.isFinite(glassStrengthOverride)
        ? Math.max(0.24, glassStrengthOverride)
        : Math.max(0.24, specStrength);
    const metrics = resolveGlassMetrics(rawStrength);
    const rawBlur =
      typeof material.glass.blur === 'number' && Number.isFinite(material.glass.blur)
        ? Math.round(material.glass.blur)
        : metrics.blurPx;
    const blurPx = clamp(rawBlur, 0, MAX_GLASS_BLUR_PX);
    const satPct = Math.round(
      clamp(evaluateScalar(material.glass.saturation, ctx, 1.25), 1, 1.8) * 100,
    );
    const cardDecls = material.cards ? compileSlotDeclarations(material.cards, ctx) : [];
    const softDecls = material.softSurfaces
      ? compileSlotDeclarations(material.softSurfaces, ctx)
      : [];
    const glassBaseDecls = [
      `  background-color: ${hexWithAlpha(surfaceHex, metrics.cardAlpha)} !important;`,
      `  backdrop-filter: blur(${blurPx}px) saturate(${satPct}%) !important;`,
      `  -webkit-backdrop-filter: blur(${blurPx}px) saturate(${satPct}%) !important;`,
    ];
    if (overlayTrimLeafCards.length > 0 && overlayCardBaseSpec) {
      pushSlotRule(blocks, hostTrimLeafCards.join(',\n'), [...glassBaseDecls, ...cardDecls]);
      pushSlotRule(blocks, overlayTrimLeafCards.join(',\n'), [
        ...glassBaseDecls,
        ...compileSlotDeclarations(overlayCardBaseSpec, ctx),
      ]);
    } else {
      pushSlotRule(blocks, leafTargets, [...glassBaseDecls, ...cardDecls]);
    }
    pushSlotRule(blocks, softTargets, [
      `  background-color: ${hexWithAlpha(surfaceHex, metrics.cardAlpha)} !important;`,
      ...softDecls,
    ]);
    pushSlotRule(blocks, popupTargets, [
      `  background-color: ${surfaceHex} !important;`,
      ...cardDecls,
    ]);
  } else if (material.cards) {
    pushSlotRule(blocks, cardTargets, compileSlotDeclarations(material.cards, ctx));
    if (overlayTrimLeafCards.length > 0 && overlayCardBaseSpec) {
      pushSlotRule(
        blocks,
        overlayTrimLeafCards.join(',\n'),
        compileSlotDeclarations(overlayCardBaseSpec, ctx),
      );
    }
  }
  if (material.cards) {
    // A menu opens alone, so only the cards themselves are staggered.
    pushTileStagger(blocks, material.cards, hostTrimLeafCards);
  }

  if (!material.glass && material.softSurfaces) {
    pushSlotRule(blocks, softTargets, compileSlotDeclarations(material.softSurfaces, ctx));
  }

  if (Array.isArray(material.focusRing) && material.focusRing.length > 0) {
    const focusShadow = material.focusRing
      .filter((s) => s && typeof s === 'object')
      .map((s) => formatShadow(s, ctx, false))
      .join(', ');
    if (focusShadow) {
      blocks.push(...compileInputFocusRules(surfaces?.searchContainers, focusShadow));
    }
  }

  const anchored = new Set<string>();
  pushTopTrimOverlayRules(
    blocks,
    anchored,
    material.cards,
    topTrim,
    overlayTrimLeafCards,
    surfaces,
    ctx,
  );
  pushFeedHoverRules(blocks, anchored, material.feedHover, surfaces, ctx, material.cards?.shadows);
  const feedCardRadiusRule = compileFeedCardRadiusRule(surfaces);
  if (feedCardRadiusRule) {
    blocks.push(feedCardRadiusRule);
  }
  if (
    !palette &&
    surfaces?.feedHoverSuppressSelectors &&
    surfaces.feedHoverSuppressSelectors.length > 0
  ) {
    pushSlotRule(blocks, surfaces.feedHoverSuppressSelectors.join(',\n'), [
      '  display: none !important;',
    ]);
  }
  if (material.primaryCta && ctaTargets) {
    pushSlotRule(blocks, ctaTargets, compileSlotDeclarations(material.primaryCta, ctx));
    const hoverFilter = scheme === 'dark' ? 'brightness(1.1)' : 'brightness(0.92)';
    const activeFilter = scheme === 'dark' ? 'brightness(0.95)' : 'brightness(0.85)';
    pushSlotRule(
      blocks,
      ctaList.map((sel) => `${sel}:hover:not(:disabled, [aria-disabled="true"])`).join(',\n'),
      [`  filter: ${hoverFilter} !important;`],
    );
    pushSlotRule(
      blocks,
      ctaList.map((sel) => `${sel}:active:not(:disabled, [aria-disabled="true"])`).join(',\n'),
      [`  filter: ${activeFilter} !important;`],
    );
  }
  if (material.columns) {
    pushSlotRule(blocks, columnTargets, compileSlotDeclarations(material.columns, ctx));
  }
  if (material.search) {
    pushSlotRule(blocks, searchTargets, compileSlotDeclarations(material.search, ctx));
  }

  return blocks.join('\n\n');
}

/* -------------------------------------------------------------------------- */
/* Cross-Site Declarative Layout Tokens (`density`, `cardRadius`, etc.)       */
/* -------------------------------------------------------------------------- */

const DENSITY_VARS: Readonly<
  Record<
    NonNullable<LayoutTokens['density']>,
    { readonly pad: string; readonly gap: string; readonly line: string }
  >
> = {
  compact: { pad: '8px', gap: '6px', line: '1.35' },
  comfortable: { pad: '14px', gap: '12px', line: '1.5' },
  spacious: { pad: '20px', gap: '18px', line: '1.65' },
};

const AVATAR_RADII: Readonly<Record<NonNullable<LayoutTokens['avatarShape']>, string>> = {
  circle: '9999px',
  rounded: '22%',
  square: '4px',
};

const SEMANTIC_TARGET_FALLBACKS: Readonly<Record<string, string>> = {
  '@fs-canvas': 'body',
  '@fs-column': DEFAULT_SHELL_LANDMARKS.join(', '),
  '@fs-card': 'article, [role="region"]',
  '@fs-feed-card': 'article',
  '@fs-popup': DEFAULT_POPUPS.join(', '),
  '@fs-cta': 'button[type="submit"]',
  '@fs-input': TEXT_INPUT_SELECTOR,
  '@fs-search': 'form[role="search"]',
  '@fs-header': 'header[role="banner"], [role="banner"]',
  '@fs-avatar': 'img[alt*="profile" i], img[alt*="avatar" i]',
};

/**
 * Compiles cross-site declarative `LayoutTokens` onto `SiteThemeMapping.surfaces`
 * without fragile site-specific DOM surgery.
 */
export function compileLayoutCss(
  layout: LayoutTokens | undefined,
  palette: ThemePalette | null,
  surfaces: SurfaceSelectors | undefined,
  hostScheme: ThemeColorScheme = 'dark',
): string {
  if (!layout) {
    return '';
  }
  const blocks: string[] = [];
  const cardTargets = [
    ...new Set([...(surfaces?.leafCards ?? []), ...(surfaces?.feedCards ?? [])]),
  ].join(',\n');
  const columnTargets = surfaces?.columns?.join(',\n') ?? SEMANTIC_TARGET_FALLBACKS['@fs-column']!;

  if (layout.density) {
    const d = DENSITY_VARS[layout.density];
    blocks.push(
      `:root {\n  --fs-layout-pad: ${d.pad};\n  --fs-layout-gap: ${d.gap};\n  --fs-layout-line-height: ${d.line};\n}`,
    );
  }

  if (layout.cardRadius !== undefined) {
    const [minR, maxR] = LAYOUT_TOKEN_BOUNDS.cardRadius;
    const r = Math.round(clamp(layout.cardRadius, minR, maxR));
    blocks.push(`:root {\n  --fs-layout-card-radius: ${r}px;\n}`);
    if (cardTargets.length > 0) {
      blocks.push(`${cardTargets} {\n  border-radius: ${r}px !important;\n}`);
    }
  }

  if (layout.borderWidth !== undefined && cardTargets.length > 0) {
    const [minB, maxB] = LAYOUT_TOKEN_BOUNDS.borderWidth;
    const bw = Math.round(clamp(layout.borderWidth, minB, maxB));
    blocks.push(`${cardTargets} {\n  border-width: ${bw}px !important;\n}`);
  }

  if (layout.feedWidth !== undefined && columnTargets.length > 0) {
    const [minW, maxW] = LAYOUT_TOKEN_BOUNDS.feedWidth;
    const w = Math.round(clamp(layout.feedWidth, minW, maxW));
    blocks.push(`${columnTargets} {\n  max-width: ${w}px !important;\n}`);
  }

  if (layout.avatarShape) {
    const radius = AVATAR_RADII[layout.avatarShape];
    blocks.push(
      `${SEMANTIC_TARGET_FALLBACKS['@fs-avatar']} {\n  border-radius: ${radius} !important;\n}`,
    );
  }

  if (layout.headerStyle && layout.headerStyle !== 'blended') {
    const ctx: EvalContext = {
      palette,
      scheme: palette?.colorScheme ?? hostScheme,
      params: {},
      signals: {},
    };
    const bg = evaluateColorCss(layout.headerStyle === 'accent' ? 'accent' : 'surface', ctx);
    const fg = evaluateColorCss(layout.headerStyle === 'accent' ? 'accentText' : 'text', ctx);
    blocks.push(
      `${SEMANTIC_TARGET_FALLBACKS['@fs-header']} {\n  background-color: ${bg} !important;\n  color: ${fg} !important;\n}`,
    );
  }

  return blocks.join('\n\n');
}

/* -------------------------------------------------------------------------- */
/* Cross-Site Semantic CSS Expander (`@fs-*` Pseudo-Targets)                  */
/* -------------------------------------------------------------------------- */

const SEMANTIC_TOKEN_RE =
  /@fs-(?:canvas|column|feed-card|card|popup|cta|input|search|header|avatar)\b/g;

function wrapSelectorList(selectors: readonly string[] | undefined, fallback: string): string {
  const flat = expandSelectors(selectors && selectors.length > 0 ? selectors : [fallback]);
  if (flat.length === 0) {
    return fallback;
  }
  return flat.length === 1 ? flat[0]! : `:is(${flat.join(', ')})`;
}

/**
 * Expands portable `@fs-*` semantic selectors (e.g. `@fs-feed-card`, `@fs-cta`, `@fs-header`)
 * into the active site's concrete `SiteThemeMapping.surfaces` selectors at compile time,
 * skipping CSS strings and comments so `content: "@fs-..."` is never mutated.
 */
export function expandSemanticCss(
  css: string,
  mapping?: Pick<SiteThemeMapping, 'surfaces'>,
): string {
  if (!css.includes('@fs-')) {
    return css;
  }
  const s = mapping?.surfaces;
  const resolvedMap: Record<string, string> = {
    '@fs-canvas': SEMANTIC_TARGET_FALLBACKS['@fs-canvas']!,
    '@fs-column': wrapSelectorList(s?.columns, SEMANTIC_TARGET_FALLBACKS['@fs-column']!),
    '@fs-card': wrapSelectorList(s?.leafCards, SEMANTIC_TARGET_FALLBACKS['@fs-card']!),
    '@fs-feed-card': wrapSelectorList(s?.feedCards, SEMANTIC_TARGET_FALLBACKS['@fs-feed-card']!),
    '@fs-popup': wrapSelectorList(s?.popups, SEMANTIC_TARGET_FALLBACKS['@fs-popup']!),
    '@fs-cta': wrapSelectorList(s?.primaryCtas, SEMANTIC_TARGET_FALLBACKS['@fs-cta']!),
    '@fs-input': wrapSelectorList(undefined, SEMANTIC_TARGET_FALLBACKS['@fs-input']!),
    '@fs-search': wrapSelectorList(s?.searchContainers, SEMANTIC_TARGET_FALLBACKS['@fs-search']!),
    '@fs-header': wrapSelectorList(undefined, SEMANTIC_TARGET_FALLBACKS['@fs-header']!),
    '@fs-avatar': wrapSelectorList(undefined, SEMANTIC_TARGET_FALLBACKS['@fs-avatar']!),
  };

  let out = '';
  let i = 0;
  let quote: string | null = null;
  let inComment = false;
  let chunkStart = 0;

  const flushChunk = (end: number): void => {
    if (end > chunkStart) {
      out += css
        .slice(chunkStart, end)
        .replace(SEMANTIC_TOKEN_RE, (token) => resolvedMap[token] ?? token);
    }
  };

  while (i < css.length) {
    const ch = css[i];
    const next = css[i + 1];
    if (inComment) {
      if (ch === '*' && next === '/') {
        out += css.slice(chunkStart, i + 2);
        inComment = false;
        i += 2;
        chunkStart = i;
        continue;
      }
      i += 1;
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) {
        out += css.slice(chunkStart, i + 1);
        quote = null;
        i += 1;
        chunkStart = i;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      flushChunk(i);
      chunkStart = i;
      inComment = true;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      flushChunk(i);
      chunkStart = i;
      quote = ch;
      i += 1;
      continue;
    }
    i += 1;
  }

  if (inComment || quote) {
    out += css.slice(chunkStart);
  } else {
    flushChunk(css.length);
  }
  return out;
}
