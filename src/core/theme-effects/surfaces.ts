// Compiles site-safe backdrop reveal CSS (translucent page gutters + readable
// feed columns) and Surface Finishes (Glass, Gradient Sheen, Neon, Prism, Moonlit, Dappled,
// Sea Glass) from one declarative `SurfaceSelectors` contract so no site ever creates
// stacking-context or `backdrop-filter` traps on ancestors or popups.

import type {
  SiteThemeMapping,
  SurfaceSelectors,
  ThemeColorScheme,
  ThemePalette,
} from '../theming/types';
import type { ThemeEffectsConfig } from './model';
import { OWN_ATTR, SHELL_ATTR } from '../surface';
import { CLICK_FX_OWN_VALUE } from '../theme-engine/emitters';
import {
  compileFeedCardRadiusRule,
  compileInputFocusRules,
  compileMaterialCss,
  DEFAULT_OVERLAY_SCOPES,
  DEFAULT_POPUPS,
  DEFAULT_SHELL_LANDMARKS,
  PRISM_ANGLE_VAR,
  resolveGlassMetrics,
  resolveOverlayScopes,
  resolvePopups,
} from '../theme-engine/materials';
import { hexWithAlpha } from '../theming/color';
import { formatRootSelectors, wrapThemeLayer } from '../theming/types';

export {
  CLICK_FX_OWN_VALUE,
  compileInputFocusRules,
  DEFAULT_OVERLAY_SCOPES,
  DEFAULT_POPUPS,
  DEFAULT_SHELL_LANDMARKS,
  PRISM_ANGLE_VAR,
  resolveGlassMetrics,
  resolveOverlayScopes,
  resolvePopups,
};

export const BACKDROP_OWN_VALUE = 'theme-backdrop';
export const BACKDROP_SELECTOR = `[${OWN_ATTR}="${BACKDROP_OWN_VALUE}"]`;

function pushRevealSurface(
  blocks: string[],
  selectors: readonly string[] | undefined,
  bg: string,
): void {
  if (selectors && selectors.length > 0) {
    blocks.push(
      `${selectors.join(',\n')} {\n  --fs-reveal-canvas: transparent;\n  background-color: ${bg} !important;\n}`,
    );
  }
}

function compileTransparentShellCss(extraShell?: readonly string[]): string {
  const shellSelectors: string[] = [`[${SHELL_ATTR}]`, ...(extraShell ?? [])];
  const basicShell = shellSelectors.filter((sel) => !sel.includes(':has('));
  const hasShell = shellSelectors.filter((sel) => sel.includes(':has('));
  const blocks: string[] = [
    `${basicShell.join(',\n')} {\n  background-color: transparent !important;\n  background-image: none !important;\n}`,
  ];
  if (hasShell.length > 0) {
    blocks.push(
      `${hasShell.join(',\n')} {\n  background-color: transparent !important;\n  background-image: none !important;\n}`,
    );
  }
  return blocks.join('\n\n');
}

function compileOverlayRevealBlocks(
  surfaces: SurfaceSelectors | undefined,
  popBg: string,
  separator = ',\n',
): readonly string[] {
  const overlayScopes = resolveOverlayScopes(surfaces);
  const popups = resolvePopups(surfaces);
  // Re-bind `--fs-reveal-canvas` to opaque `popBg` on modal/portal/floating scopes without
  // painting `background-color` directly onto potentially full-viewport centering frames.
  return [
    `${overlayScopes.join(separator)} {\n  --fs-reveal-canvas: ${popBg};\n}`,
    `${popups.join(separator)} {\n  --fs-reveal-canvas: ${popBg};\n  background-color: ${popBg} !important;\n}`,
  ];
}

function resolveRevealSurfaceBg(
  palette: ThemePalette | null,
  hostScheme: ThemeColorScheme,
): string {
  return palette?.surface ?? (hostScheme === 'light' ? '#ffffff' : '#111622');
}

/**
 * Compiles `@layer fs-reveal` overlay/popup `--fs-reveal-canvas` re-binding rules for open
 * host `ShadowRoot`s so shadow-dom dialogs, popovers, and `[data-fs-overlay]` menus stay
 * opaque when `:root { --fs-reveal-canvas: transparent; }` inherits across shadow boundaries.
 */
export function compileShadowBackdropRevealCss(
  palette: ThemePalette | null,
  hostScheme: ThemeColorScheme,
  surfaces?: SurfaceSelectors,
): string {
  const popBg = hexWithAlpha(resolveRevealSurfaceBg(palette, hostScheme), 1);
  return wrapThemeLayer('fs-reveal', compileOverlayRevealBlocks(surfaces, popBg).join('\n\n'));
}

function compileDeclarativeReveal(
  rootSelectors: readonly string[],
  surfaces: SurfaceSelectors,
  palette: ThemePalette | null,
  hostScheme: ThemeColorScheme,
  baseBg: string,
  surfaceBg: string,
  metrics: { readonly columnAlpha: number; readonly cardAlpha: number; readonly blurPx: number },
): { readonly shellCss: string; readonly revealCss: string } {
  // Keep floating popups, dropdowns, and dialogs fully opaque so bright page text/ads
  // underneath never bleed through while columns and feed cards remain gently translucent.
  const popupAlpha = 1;
  const fullMetrics = { ...metrics, popupAlpha, hostScheme, surfaceBg };
  const revealBlocks: string[] = [];

  const revealVars = surfaces.revealCssVars?.(palette, fullMetrics);
  const revealVarEntries = revealVars ? Object.entries(revealVars) : [];
  if (revealVarEntries.length > 0) {
    const rootSel = formatRootSelectors(rootSelectors);
    const varDecls = revealVarEntries.map(([name, val]) => `  ${name}: ${val} !important;`);
    revealBlocks.push(`${rootSel} {\n${varDecls.join('\n')}\n}`);
  }

  // Universal ancestor shell markers stamped dynamically by `ThemeController`
  // replace per-site `> div > div` ladders across every current and future site.
  const shellCss = compileTransparentShellCss(surfaces.transparentShell);

  if (surfaces.extraRevealCss) {
    const extra = surfaces.extraRevealCss(palette, fullMetrics).trim();
    if (extra) {
      revealBlocks.push(extra);
    }
  }

  if (surfaces.columns && surfaces.columns.length > 0) {
    const scale = surfaces.columnAlphaScale ?? 1;
    const colAlpha = Number(Math.max(0.5, Math.min(1, metrics.columnAlpha * scale)).toFixed(2));
    pushRevealSurface(revealBlocks, surfaces.columns, hexWithAlpha(baseBg, colAlpha));
  }

  const cardBg = hexWithAlpha(surfaceBg, metrics.cardAlpha);
  pushRevealSurface(revealBlocks, surfaces.softSurfaces, cardBg);
  // Re-bind `--fs-reveal-canvas: transparent` inside leafCards so nested rows
  // (e.g. "What's happening" trends) never paint opaque boxes over frosted cards.
  // Glass `backdrop-filter: blur()` is owned solely by `compileSurfaceFinishCss` in `@layer fs-finish`.
  pushRevealSurface(revealBlocks, surfaces.leafCards, cardBg);
  const feedCardRadiusRule = compileFeedCardRadiusRule(surfaces);
  if (feedCardRadiusRule) {
    revealBlocks.push(feedCardRadiusRule);
  }

  const popBg = hexWithAlpha(surfaceBg, popupAlpha);
  revealBlocks.push(...compileOverlayRevealBlocks(surfaces, popBg));

  return {
    shellCss,
    revealCss: revealBlocks.join('\n\n'),
  };
}

/**
 * Compiles layered CSS (`@layer fs-reveal-shell` + `@layer fs-reveal`) that
 * positions the live backdrop at `z-index: -1` behind the host application while
 * making outer canvas wrappers transparent and keeping reading columns, cards,
 * and popups readable.
 */
export function compileBackdropRevealCss(
  palette: ThemePalette | null,
  hostScheme: ThemeColorScheme,
  effects: ThemeEffectsConfig,
  mapping?: Pick<SiteThemeMapping, 'rootSelectors' | 'surfaces'>,
): string {
  if (effects.backdrop === 'none') {
    return '';
  }
  const metrics = resolveGlassMetrics(effects.glassStrength);
  const baseBg = palette?.background ?? (hostScheme === 'light' ? '#f8fafc' : '#06090f');
  const surfaceBg = resolveRevealSurfaceBg(palette, hostScheme);

  // Bind Feed Sanity's private `--fs-reveal-canvas` to transparent on `:root` ONLY (without
  // `!important` and never on `.dark` / mode mirror selectors) so normal CSS inheritance and
  // overlay scopes cleanly re-bind it to opaque surfaces with zero `!important` overrides.
  const genericReveal = `
:root {
  --fs-reveal-canvas: transparent;
}
html {
  background-color: ${baseBg} !important;
}
:root body,
body {
  background-color: transparent !important;
  background-image: none !important;
}
${BACKDROP_SELECTOR} {
  position: fixed;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  overflow: hidden;
  contain: strict;
  transition: opacity 220ms ease;
}`;

  if (mapping?.surfaces) {
    const { shellCss, revealCss } = compileDeclarativeReveal(
      mapping.rootSelectors,
      mapping.surfaces,
      palette,
      hostScheme,
      baseBg,
      surfaceBg,
      metrics,
    );
    return [
      wrapThemeLayer('fs-reveal-shell', shellCss),
      wrapThemeLayer('fs-reveal', `${genericReveal.trim()}\n\n${revealCss}`),
    ].join('\n\n');
  }

  const fallbackShell = wrapThemeLayer('fs-reveal-shell', compileTransparentShellCss());
  const fallbackCards = `
${DEFAULT_SHELL_LANDMARKS.join(', ')}, article {
  background-color: ${hexWithAlpha(surfaceBg, metrics.cardAlpha)} !important;
}
${DEFAULT_OVERLAY_SCOPES.join(', ')} {
  --fs-reveal-canvas: ${surfaceBg};
}
${DEFAULT_POPUPS.join(', ')} {
  --fs-reveal-canvas: ${surfaceBg};
  background-color: ${surfaceBg} !important;
}`;

  return [
    fallbackShell,
    wrapThemeLayer('fs-reveal', `${genericReveal.trim()}\n\n${fallbackCards.trim()}`),
  ].join('\n\n');
}

/**
 * Compiles site-agnostic Surface Finish enhancements (`glass`, `gradient`, `neon`, `prism`,
 * `moonlit`, `dappled`, `caustic`) via the unified declarative material engine (`compileMaterialCss`).
 */
export function compileSurfaceFinishCss(
  palette: ThemePalette | null,
  hostScheme: ThemeColorScheme,
  effects: ThemeEffectsConfig,
  surfaces?: SurfaceSelectors,
): string {
  if (effects.surface === 'default') {
    return '';
  }
  return compileMaterialCss(
    effects.surface,
    palette,
    hostScheme,
    surfaces,
    effects.surfaceParams,
    {},
    effects.glassStrength,
  );
}
