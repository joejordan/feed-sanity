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
  MaterialGradientSpec,
  MaterialShadowSpec,
  MaterialSlotStyle,
  MaterialSpec,
  SignalSpec,
} from './types';
import { clamp } from '../theme-effects/digital-rain/math';
import {
  getSurfaceParamSpecs,
  resolveEffectParams,
  THEME_EFFECT_BOUNDS,
} from '../theme-effects/param-specs';
import { splitSelectorList } from '../theming/adaptive-compiler';
import { hexWithAlpha } from '../theming/color';
import { TEXT_INPUT_SELECTOR } from '../theming/types';
import { evaluateColorCss, evaluateScalar } from './expr';
import { LAYOUT_TOKEN_BOUNDS } from './types';

const MAX_GLASS_BLUR_PX = 10;

export const PRISM_ANGLE_VAR = '--fs-ptr-angle';
/** Default portal/modal overlay scopes that re-bind `--fs-reveal-canvas` without painting full-viewport curtains. */
export const DEFAULT_OVERLAY_SCOPES: readonly string[] = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  'dialog',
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

/**
 * Applies a surface finish focus ring to standalone text inputs while moving the ring
 * onto rounded `searchContainers` via `:focus-within` so bare inner `<input>` nodes inside
 * pill wrappers never paint a rectangular focus box over curved pill edges.
 */
export function compileInputFocusRules(
  searchContainers: readonly string[] | undefined,
  focusShadow: string,
): string[] {
  const rules: string[] = [
    `${TEXT_INPUT_SELECTOR}:focus-visible, textarea:focus-visible {\n  box-shadow: ${focusShadow} !important;\n}`,
  ];
  const expanded = searchContainers?.flatMap((entry) => splitSelectorList(entry)) ?? [];
  if (expanded.length > 0) {
    const focusWithin = expanded.map((sel) => `${sel}:focus-within`).join(',\n');
    const innerInputs = expanded
      .map((sel) => `${sel} ${TEXT_INPUT_SELECTOR}:focus-visible`)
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
const SAFE_RADIAL_SHAPE_RE =
  /^(?:circle|ellipse)(?:\s+(?:closest-side|farthest-side|closest-corner|farthest-corner|\d+(?:\.\d+)?(?:%|px)(?:\s+\d+(?:\.\d+)?(?:%|px))?))?$/i;
const SAFE_RADIAL_AT_RE =
  /^(?:left|right|center|top|bottom|-?\d+(?:\.\d+)?(?:%|px))(?:\s+(?:left|right|center|top|bottom|-?\d+(?:\.\d+)?(?:%|px)))?$/i;
const SAFE_CSS_VAR_ANGLE_RE =
  /^var\(\s*(--fs-(?:sig-[a-zA-Z0-9_-]{1,32}|ptr-angle))(?:\s*,\s*(-?\d+(?:\.\d+)?deg|\$param\.[a-zA-Z][a-zA-Z0-9_]{0,23}))?\s*\)$/;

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
  const stops = rawStops
    .map((stop) => {
      const color = evaluateColorCss(typeof stop?.color === 'string' ? stop.color : 'accent', ctx);
      const at = typeof stop?.at === 'string' ? stop.at.trim() : '';
      return at.length > 0 && SAFE_CSS_STOP_AT_RE.test(at) ? `${color} ${at}` : color;
    })
    .join(', ');
  if (stops.length === 0) {
    return 'none';
  }
  if (grad.kind === 'radial') {
    const rawShape = typeof grad.shape === 'string' ? grad.shape.trim() : '';
    const rawAt = typeof grad.at === 'string' ? grad.at.trim() : '';
    const shape = SAFE_RADIAL_SHAPE_RE.test(rawShape) ? rawShape : 'ellipse 50% 50%';
    const at = SAFE_RADIAL_AT_RE.test(rawAt) ? rawAt : '50% 50%';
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
  if ('gradients' in slot && Array.isArray(slot.gradients) && slot.gradients.length > 0) {
    const imgs = slot.gradients
      .filter((g) => g && typeof g === 'object')
      .map((g) => formatGradient(g, ctx))
      .join(', ');
    if (imgs) {
      decls.push(`  background-image: ${imgs} !important;`);
    }
  }
  if (typeof slot.border === 'string' && slot.border) {
    decls.push(`  border-color: ${evaluateColorCss(slot.border, ctx)} !important;`);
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

function pushSlotRule(blocks: string[], targets: string, decls: readonly string[]): void {
  if (targets.length > 0 && decls.length > 0) {
    blocks.push(`${targets} {\n${decls.join('\n')}\n}`);
  }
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

  const leafTargets = surfaces?.leafCards?.join(',\n') ?? '';
  const softTargets = surfaces?.softSurfaces?.join(',\n') ?? '';
  const popupTargets = resolvePopups(surfaces).join(',\n');
  const cardTargets = [leafTargets, popupTargets].filter((s) => s.length > 0).join(',\n');
  const ctaTargets = surfaces?.primaryCtas?.join(',\n') ?? '';
  const columnTargets = surfaces?.columns?.join(',\n') ?? '';
  const searchTargets = surfaces?.searchContainers?.join(',\n') ?? '';
  const feedHoverTargets =
    surfaces?.feedCards
      ?.flatMap((entry) => splitSelectorList(entry).map((sel) => `${sel}:hover`))
      .join(',\n') ?? '';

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
    pushSlotRule(blocks, leafTargets, [
      `  background-color: ${hexWithAlpha(surfaceHex, metrics.cardAlpha)} !important;`,
      `  backdrop-filter: blur(${blurPx}px) saturate(${satPct}%) !important;`,
      `  -webkit-backdrop-filter: blur(${blurPx}px) saturate(${satPct}%) !important;`,
      ...cardDecls,
    ]);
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

  if (material.feedHover) {
    // Strictly inset-only by construction to avoid outer scroll repaints.
    pushSlotRule(blocks, feedHoverTargets, compileSlotDeclarations(material.feedHover, ctx, true));
  }
  if (material.primaryCta) {
    pushSlotRule(blocks, ctaTargets, compileSlotDeclarations(material.primaryCta, ctx));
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
  const cardTargets = [...(surfaces?.leafCards ?? []), ...(surfaces?.feedCards ?? [])].join(',\n');
  const columnTargets = surfaces?.columns?.join(',\n') ?? SEMANTIC_TARGET_FALLBACKS['@fs-column']!;

  if (layout.density) {
    const d = DENSITY_VARS[layout.density];
    blocks.push(
      `:root {\n  --fs-layout-pad: ${d.pad};\n  --fs-layout-gap: ${d.gap};\n  --fs-layout-line-height: ${d.line};\n}`,
    );
  }

  if (layout.cardRadius !== undefined && cardTargets.length > 0) {
    const [minR, maxR] = LAYOUT_TOKEN_BOUNDS.cardRadius;
    const r = Math.round(clamp(layout.cardRadius, minR, maxR));
    blocks.push(`${cardTargets} {\n  border-radius: ${r}px !important;\n}`);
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
  const raw = selectors && selectors.length > 0 ? selectors : [fallback];
  const flat = raw.flatMap((entry) => splitSelectorList(entry));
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
