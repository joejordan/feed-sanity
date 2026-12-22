import type {
  ResolvedTheme,
  SiteThemeMapping,
  ThemeChromeConfig,
  ThemeColorScheme,
  ThemePalette,
} from './types';
import { OWN_ATTR } from '../surface';
import { DEFAULT_THEME_EFFECTS } from '../theme-effects/model';
import {
  compileBackdropRevealCss,
  compileShadowBackdropRevealCss,
  compileSurfaceFinishCss,
  resolvePopups,
} from '../theme-effects/surfaces';
import { compileLayoutCss, compileMaterialCss, expandSemanticCss } from '../theme-engine/materials';
import { splitSelectorList } from './adaptive-compiler';
import {
  accentHoverColor,
  hexToRgbTriplet,
  hexWithAlpha,
  mixHex,
  normalizeHex,
  parseCssColor,
  sameRgbaApprox,
} from './color';
import {
  clampNumber,
  compileChromeUiCss,
  compileRibbonRule,
  compileUiThemeCss,
  resolveRibbonHeight,
} from './compile-ui';
import {
  formatRootSelectors,
  LOADER_SCOPE,
  TEXT_FIELD_SELECTORS,
  TEXT_INPUT_SELECTOR,
  withThemeLayerOrder,
  wrapThemeLayer,
} from './types';

export { compileChromeUiCss, compileUiThemeCss };

const IMPORTANT_RE = /!\s*important\b/i;
const IMPORTANT_AT_INDEX_RE = /!\s*important\b/iy;

/** Compiles declarative `chrome` niceties (`ribbon` + `ambientGlow`) into safe host CSS. */
export function compileChromeHostCss(
  chrome: ThemeChromeConfig | undefined,
  hasLiveBackdrop: boolean,
): string {
  if (!chrome) {
    return '';
  }
  const rules: string[] = [];
  const ribbonCss = compileRibbonRule(chrome.ribbon, 'body::before', 'fixed', 2_147_483_640);
  if (ribbonCss) {
    rules.push(ribbonCss);
    if (chrome.ribbon && chrome.ribbon.position !== 'bottom') {
      rules.push(`:root { --fs-ribbon-top: ${resolveRibbonHeight(chrome.ribbon)}px; }`);
    }
  }
  if (!hasLiveBackdrop && chrome.ambientGlow?.enabled && chrome.ambientGlow.spots.length > 0) {
    const layers = chrome.ambientGlow.spots.map((spot) => {
      const rx = clampNumber(spot.radiusX ?? 60, 20, 90, 0);
      const ry = clampNumber(spot.radiusY ?? 42, 20, 80, 0);
      const x = clampNumber(spot.x, 0, 100, 0);
      const y = clampNumber(spot.y, 0, 100, 0);
      const alpha = clampNumber(spot.alpha, 0.02, 0.3, 3);
      return `radial-gradient(ellipse ${rx}% ${ry}% at ${x}% ${y}%, ${hexWithAlpha(spot.color, alpha)}, transparent 62%)`;
    });
    rules.push(
      `body::after { content: ""; position: fixed; inset: 0; pointer-events: none; z-index: -1; contain: strict; transform: translateZ(0); background-image: ${layers.join(', ')}; }`,
    );
  }
  return rules.join('\n');
}

function buildPaletteDeclarations(palette: ThemePalette, mapping: SiteThemeMapping): string[] {
  const decls: string[] = [
    `color-scheme: ${palette.colorScheme} !important;`,
    `--fs-host-bg: ${palette.background} !important;`,
    `--fs-host-surface: ${palette.surface} !important;`,
    `--fs-host-surface-alt: ${palette.surfaceAlt} !important;`,
    `--fs-host-text: ${palette.text} !important;`,
    `--fs-host-muted: ${palette.textMuted} !important;`,
    `--fs-host-border: ${palette.border} !important;`,
    `--fs-host-accent: ${palette.accent} !important;`,
    `--fs-host-accent-text: ${palette.accentText} !important;`,
    `--fs-host-danger: ${palette.danger} !important;`,
  ];
  if (mapping.colorVars) {
    for (const [name, resolve] of Object.entries(mapping.colorVars)) {
      decls.push(`${name}: ${resolve(palette)} !important;`);
    }
  }
  if (mapping.rgbTripletVars) {
    for (const [name, resolve] of Object.entries(mapping.rgbTripletVars)) {
      decls.push(`${name}: ${hexToRgbTriplet(resolve(palette))} !important;`);
    }
  }
  return decls;
}

const HOST_FONT_VARS = [
  '--font-family-default',
  '--font-family-apple',
  '--font-family-segoe',
  '--font-family-system',
  '--x-font-sans',
  '--font-sans',
  '--font-body',
] as const;

/**
 * Sets typography via CSS custom properties + document/form inheritance rather than
 * a 33-tag universal selector bomb. Explicit host stylesheet `font-family` overrides
 * are compiled selectively per-rule by Layer 1 (`compileAdaptiveRootCss`).
 */
function compileFontOverrideCss(fontFamily: string, target: 'host' | 'shadow'): string {
  const varDecls = HOST_FONT_VARS.map((v) => `${v}: ${fontFamily} !important;`).join('\n  ');
  if (target === 'shadow') {
    return [
      `:host {\n  font-family: ${fontFamily} !important;\n  ${varDecls}\n}`,
      `${TEXT_INPUT_SELECTOR}, textarea, select, button {\n  font-family: inherit;\n}`,
    ].join('\n\n');
  }
  return [
    `:root {\n  ${varDecls}\n}`,
    `html, body {\n  font-family: ${fontFamily} !important;\n}`,
    `${TEXT_INPUT_SELECTOR}, textarea, select, button, td, th {\n  font-family: inherit;\n}`,
  ].join('\n\n');
}

/**
 * Splits top-level CSS blocks cleanly so mixed normal and `!important` user rules
 * both win: `!important` blocks enter `@layer fs-user` (first layer = highest `!important`),
 * while normal blocks stay unlayered after all `@layer` blocks (highest normal priority).
 */
function formatUserCustomCss(customCss: string): string {
  if (!IMPORTANT_RE.test(customCss)) {
    return customCss;
  }
  const layeredBlocks: string[] = [];
  const normalBlocks: string[] = [];
  const pushBlock = (raw: string, hasImportant: boolean): void => {
    const block = raw.trim();
    if (!block) {
      return;
    }
    if (hasImportant) {
      layeredBlocks.push(block);
    } else {
      normalBlocks.push(block);
    }
  };

  let start = 0;
  let depth = 0;
  let quote: string | null = null;
  let inComment = false;
  let blockHasImportant = false;
  for (let i = 0; i < customCss.length; i++) {
    const ch = customCss[i];
    const next = customCss[i + 1];
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '!' && !blockHasImportant) {
      IMPORTANT_AT_INDEX_RE.lastIndex = i;
      if (IMPORTANT_AT_INDEX_RE.test(customCss)) {
        blockHasImportant = true;
      }
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        pushBlock(customCss.slice(start, i + 1), blockHasImportant);
        start = i + 1;
        blockHasImportant = false;
      }
    } else if (ch === ';' && depth === 0) {
      pushBlock(customCss.slice(start, i + 1), blockHasImportant);
      start = i + 1;
      blockHasImportant = false;
    }
  }
  let tail = customCss.slice(start).trim();
  if (tail) {
    if (blockHasImportant) {
      if (inComment) {
        tail += ' */';
      }
      if (depth > 0) {
        tail += '}'.repeat(depth);
      }
    }
    pushBlock(tail, blockHasImportant);
  }

  const parts: string[] = [];
  if (normalBlocks.length > 0) {
    parts.push(normalBlocks.join('\n\n'));
  }
  if (layeredBlocks.length > 0) {
    parts.push(wrapThemeLayer('fs-user', layeredBlocks.join('\n\n')));
  }
  return parts.join('\n\n');
}

/**
 * Compiles canonical cross-site host & Shadow DOM chrome rules (canvas/scrollbar,
 * text selection, WAI-ARIA loading throbbers, and base `searchContainers` / `primaryCtas`)
 * so every site gets a consistent baseline without copy-pasting generic CSS.
 */
function compileBaseChromeCss(
  palette: ThemePalette,
  mapping: SiteThemeMapping,
  target: 'host' | 'shadow',
): string {
  const selectionRule = `::selection {\n  background-color: ${hexWithAlpha(palette.accent, 0.28)} !important;\n}`;
  const isDark = palette.colorScheme === 'dark';
  const popupRowHoverBg = hexWithAlpha(palette.text, isDark ? 0.13 : 0.08);
  const activeOptionBg = hexWithAlpha(
    mixHex(palette.accent, palette.text, 0.3),
    isDark ? 0.2 : 0.15,
  );
  const ownExcl = `:not([${OWN_ATTR}], [${OWN_ATTR}] *)`;
  const popupItemRoles =
    '[role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';
  const popups = resolvePopups(mapping.surfaces);
  const cutoutSurfaceSelectors =
    target === 'shadow' ? popups : [...popups, ...(mapping.surfaces?.softSurfaces ?? [])];
  const cutoutSurfaceRule = `${cutoutSurfaceSelectors.join(',\n')} {\n  --fs-cutout-bg: ${palette.surface};\n}`;
  // Scope `--fs-surface-bg: surfaceAlt` to non-item direct children of popups so the popup
  // container itself stays `palette.surface` (even without `extraCss`/`fs-reveal` pins) while
  // nested cards/dividers step up and direct ARIA items take `ariaOptionRules` cleanly.
  const popupSurfaceRule = `${popups
    .flatMap(splitSelectorList)
    .map((sel) => `${sel} > :not(${popupItemRoles})`)
    .join(',\n')} {\n  --fs-surface-bg: ${palette.surfaceAlt};\n}`;
  const ariaOptionRules = [
    `:is([role="listbox"], [role="menu"])${ownExcl} :is(${popupItemRoles}) {\n  --fs-surface-bg: ${popupRowHoverBg};\n}`,
    `[role="listbox"]${ownExcl} [role="option"][aria-selected="true"] {\n  --fs-surface-bg: transparent;\n  background-color: ${activeOptionBg} !important;\n  box-shadow: inset 3px 0 0 ${palette.accent} !important;\n}`,
  ];
  if (target === 'shadow') {
    return [
      `:host {\n  color: ${palette.text};\n  scrollbar-color: ${palette.border} ${palette.background};\n}`,
      cutoutSurfaceRule,
      popupSurfaceRule,
      ...ariaOptionRules,
      `:where(${TEXT_INPUT_SELECTOR}, textarea, select, [contenteditable="true"]) {\n  background-color: ${palette.surfaceAlt} !important;\n  border-color: ${palette.border} !important;\n  color: ${palette.text} !important;\n}`,
      `:where([role="separator"], hr) {\n  border-color: ${palette.border} !important;\n  background-color: ${palette.border} !important;\n}`,
      selectionRule,
    ].join('\n');
  }

  const parts: string[] = [
    `:root {\n  --fs-cutout-bg: ${palette.background};\n  --fs-surface-bg: ${palette.surface};\n}`,
    `html, body {\n  background-color: ${palette.background} !important;\n  color: ${palette.text} !important;\n  scrollbar-color: ${palette.border} ${palette.background} !important;\n}`,
    cutoutSurfaceRule,
    popupSurfaceRule,
    ...ariaOptionRules,
    selectionRule,
    `${LOADER_SCOPE} {\n  color: ${palette.accent} !important;\n}`,
    `${LOADER_SCOPE} circle:first-of-type:not(:only-of-type):not([stroke="none"]) {\n  stroke: ${hexWithAlpha(palette.textMuted, 0.25)} !important;\n}`,
    `${LOADER_SCOPE} :is(circle:last-of-type, path:is([stroke], [stroke-width], [stroke-dasharray], [fill="none"])):not([stroke="none"]) {\n  stroke: ${palette.accent} !important;\n}`,
    `${LOADER_SCOPE} :is(circle:last-of-type, path)[fill]:not([fill="none"]) {\n  fill: ${palette.accent} !important;\n}`,
    `${LOADER_SCOPE} stop {\n  stop-color: ${palette.accent} !important;\n}`,
  ];

  const searchContainers = mapping.surfaces?.searchContainers?.flatMap(splitSelectorList);
  if (searchContainers && searchContainers.length > 0) {
    const innerInputs = searchContainers.flatMap((sel) =>
      TEXT_FIELD_SELECTORS.map((field) => `${sel} ${field}`),
    );
    parts.push(
      `${searchContainers.join(',\n')} {\n  background-color: ${palette.surfaceAlt} !important;\n  border-color: ${palette.border} !important;\n  color: ${palette.text} !important;\n}`,
      `${searchContainers.map((sel) => `${sel}:focus-within`).join(',\n')} {\n  border-color: ${palette.accent} !important;\n  outline: none !important;\n}`,
      `${innerInputs.join(',\n')} {\n  background-color: transparent !important;\n  border-color: transparent !important;\n  box-shadow: none !important;\n  outline: none !important;\n  color: ${palette.text} !important;\n}`,
      `${innerInputs.map((sel) => `${sel}::placeholder`).join(',\n')} {\n  color: ${palette.textMuted} !important;\n}`,
    );
  }

  return parts.join('\n');
}

/**
 * Compiles explicit `surfaces.primaryCtas` into `@layer fs-brand` so broad neutral
 * or inverted-button rules in a site's `extraCss` (`@layer fs-mapping`) never
 * clobber declared accent CTAs while Studio finishes (`@layer fs-finish`) can still layer on top.
 */
function compilePrimaryCtaCss(palette: ThemePalette, mapping: SiteThemeMapping): string {
  const primaryCtas = mapping.surfaces?.primaryCtas?.flatMap(splitSelectorList);
  if (!primaryCtas || primaryCtas.length === 0) {
    return '';
  }
  const ctaHover = accentHoverColor(palette.accent, palette.colorScheme, 0.14);
  const ctaActive = accentHoverColor(palette.accent, palette.colorScheme, 0.22);
  return [
    `${primaryCtas.join(',\n')} {\n  background-color: ${palette.accent} !important;\n  border-color: ${palette.accent} !important;\n  color: ${palette.accentText} !important;\n}`,
    `${primaryCtas.map((sel) => `${sel}:hover:not(:disabled, [aria-disabled="true"])`).join(',\n')} {\n  background-color: ${ctaHover} !important;\n  border-color: ${ctaHover} !important;\n}`,
    `${primaryCtas.map((sel) => `${sel}:active:not(:disabled, [aria-disabled="true"])`).join(',\n')} {\n  background-color: ${ctaActive} !important;\n  border-color: ${ctaActive} !important;\n}`,
    `${primaryCtas.map((sel) => `${sel} :is(div, span, svg)`).join(',\n')} {\n  color: ${palette.accentText} !important;\n}`,
  ].join('\n');
}

/**
 * Compiles zero-flash, site-agnostic CSS attribute overrides for a site's declared
 * `brandColors` when painted via inline `style="..."` declarations or SVG `stroke` /
 * `fill` / `stop-color` presentation attributes (e.g. progress meters, loading throbbers,
 * active tab indicators, inline brand links/buttons). Emitted into `@layer fs-brand` so
 * broad neutral text rules in `@layer fs-mapping` never erase brand accents.
 */
function compileBrandAttributeCss(palette: ThemePalette, mapping: SiteThemeMapping): string {
  const brandColors = mapping.adaptive?.brandColors;
  if (!brandColors || brandColors.length === 0) {
    return '';
  }
  const accentRgba = parseCssColor(palette.accent);
  const excludeItems = [
    `[${OWN_ATTR}]`,
    `[${OWN_ATTR}] *`,
    ...(mapping.adaptive?.mediaPreserveSelectors ?? []),
  ];
  const excl = `:not(:where(${excludeItems.join(', ')}))`;

  const buckets: ReadonlyArray<{ readonly prop: string; readonly sels: string[] }> = [
    { prop: 'stroke', sels: [] },
    { prop: 'fill', sels: [] },
    { prop: 'stop-color', sels: [] },
    { prop: 'background-color', sels: [] },
    { prop: 'color', sels: [] },
    { prop: 'border-color', sels: [] },
    { prop: 'outline-color', sels: [] },
  ];
  const [strokeB, fillB, stopB, bgB, colorB, borderB, outlineB] = buckets as [
    { readonly prop: string; readonly sels: string[] },
    { readonly prop: string; readonly sels: string[] },
    { readonly prop: string; readonly sels: string[] },
    { readonly prop: string; readonly sels: string[] },
    { readonly prop: string; readonly sels: string[] },
    { readonly prop: string; readonly sels: string[] },
    { readonly prop: string; readonly sels: string[] },
  ];

  const pushInlineStyleSels = (target: string[], prop: string, rgb: string, hex: string): void => {
    target.push(
      `[style*="${prop}: ${rgb}" i]${excl}`,
      `[style*="${prop}: ${hex}" i]${excl}`,
      `[style*="${prop}:${hex}" i]${excl}`,
    );
  };

  const seen = new Set<string>();
  for (const raw of brandColors) {
    const hex = normalizeHex(raw);
    if (!hex || seen.has(hex)) {
      continue;
    }
    seen.add(hex);
    const parsed = parseCssColor(hex);
    if (!parsed || (accentRgba && sameRgbaApprox(parsed, accentRgba, 6))) {
      continue;
    }
    const rgb = `rgb(${parsed.r}, ${parsed.g}, ${parsed.b})`;

    strokeB.sels.push(`[stroke="${hex}" i]${excl}`, `[stroke="${rgb}" i]${excl}`);
    pushInlineStyleSels(strokeB.sels, 'stroke', rgb, hex);
    fillB.sels.push(`[fill="${hex}" i]${excl}`, `[fill="${rgb}" i]${excl}`);
    pushInlineStyleSels(fillB.sels, 'fill', rgb, hex);
    stopB.sels.push(`[stop-color="${hex}" i]${excl}`, `[stop-color="${rgb}" i]${excl}`);
    pushInlineStyleSels(stopB.sels, 'stop-color', rgb, hex);
    pushInlineStyleSels(bgB.sels, 'background-color', rgb, hex);
    // Anchor inline `color:` to start-of-attribute or `;` so it never matches
    // `background-color:`, `border-color:`, or `outline-color:`.
    colorB.sels.push(
      `[style^="color: ${rgb}" i]${excl}`,
      `[style*="; color: ${rgb}" i]${excl}`,
      `[style*=";color: ${rgb}" i]${excl}`,
      `[style^="color: ${hex}" i]${excl}`,
      `[style*="; color: ${hex}" i]${excl}`,
      `[style*=";color: ${hex}" i]${excl}`,
    );
    pushInlineStyleSels(borderB.sels, 'border-color', rgb, hex);
    pushInlineStyleSels(outlineB.sels, 'outline-color', rgb, hex);
  }

  if (strokeB.sels.length === 0) {
    return '';
  }
  return buckets
    .map(({ prop, sels }) => `${sels.join(',\n')} {\n  ${prop}: ${palette.accent} !important;\n}`)
    .join('\n');
}

function buildMappingParts(
  theme: ResolvedTheme,
  mapping: SiteThemeMapping,
  target: 'host' | 'shadow',
  hostScheme: ThemeColorScheme,
): string[] {
  const parts: string[] = [];
  if (theme.palette) {
    const decls = buildPaletteDeclarations(theme.palette, mapping);
    const selectors = formatRootSelectors(
      mapping.rootSelectors,
      target === 'shadow' ? { shadow: true } : undefined,
    );
    parts.push(`${selectors} {\n  ${decls.join('\n  ')}\n}`);
    parts.push(compileBaseChromeCss(theme.palette, mapping, target));
  }
  if (theme.fontFamily) {
    parts.push(compileFontOverrideCss(theme.fontFamily, target));
  }
  if (theme.palette) {
    const extraFn = target === 'shadow' ? mapping.shadowExtraCss : mapping.extraCss;
    const extra = extraFn?.(theme.palette, { hostScheme }).trim();
    if (extra) {
      parts.push(extra);
    }
  }
  return parts;
}

/** True when `theme` activates either a v1 backdrop effect or a v2 engine backdrop. */
export function hasActiveBackdrop(theme: ResolvedTheme | null | undefined): boolean {
  return Boolean(
    (theme?.effects && theme.effects.backdrop !== 'none') ||
      theme?.engineTheme?.capabilities.hasBackdrop,
  );
}

function compileCombinedUserCss(theme: ResolvedTheme, mapping: SiteThemeMapping): string {
  const parts: string[] = [];
  const baseCss = theme.customCss ?? theme.engineTheme?.css?.global;
  if (baseCss) {
    parts.push(expandSemanticCss(baseCss, mapping));
  }
  const siteCss = mapping.siteId ? theme.engineTheme?.css?.sites?.[mapping.siteId] : undefined;
  if (siteCss) {
    parts.push(expandSemanticCss(siteCss, mapping));
  }
  return parts.length > 0 ? formatUserCustomCss(parts.join('\n\n')) : '';
}

/** Compiles `theme` + `mapping` into layered host-document CSS. */
export function compileHostThemeCss(
  theme: ResolvedTheme,
  mapping: SiteThemeMapping,
  hostScheme: ThemeColorScheme = theme.palette?.colorScheme ?? 'dark',
): string {
  const mappingParts = buildMappingParts(theme, mapping, 'host', hostScheme);
  const hasLiveBackdrop = hasActiveBackdrop(theme);
  const chromeCss = compileChromeHostCss(theme.chrome, hasLiveBackdrop);
  if (chromeCss) {
    mappingParts.push(chromeCss);
  }
  const layoutCss = compileLayoutCss(
    theme.layout ?? theme.engineTheme?.layout,
    theme.palette,
    mapping.surfaces,
    hostScheme,
  );
  if (layoutCss) {
    mappingParts.push(layoutCss);
  }
  const engineTypo = theme.engineTheme?.typography;
  if (engineTypo?.scale !== undefined || engineTypo?.lineHeight !== undefined) {
    const vars: string[] = [];
    if (engineTypo.scale !== undefined) {
      vars.push(`  --fs-type-scale: ${engineTypo.scale};`);
    }
    if (engineTypo.lineHeight !== undefined) {
      vars.push(`  --fs-type-line-height: ${engineTypo.lineHeight};`);
    }
    mappingParts.push(`:root {\n${vars.join('\n')}\n}`);
  }

  const layers: string[] = [];
  if (mappingParts.length > 0) {
    layers.push(wrapThemeLayer('fs-mapping', mappingParts.join('\n\n')));
  }
  if (theme.palette) {
    const brandBlocks = [
      compileBrandAttributeCss(theme.palette, mapping),
      compilePrimaryCtaCss(theme.palette, mapping),
    ].filter((block) => block.length > 0);
    if (brandBlocks.length > 0) {
      layers.push(wrapThemeLayer('fs-brand', brandBlocks.join('\n\n')));
    }
  }

  // Resolve backdrop reveal and surface finish independently so v1 effects (e.g. Click FX)
  // can coexist cleanly with an active v2 `engineTheme` backdrop and material.
  const hasV1Backdrop = Boolean(theme.effects && theme.effects.backdrop !== 'none');
  if (hasV1Backdrop && theme.effects) {
    const revealCss = compileBackdropRevealCss(theme.palette, hostScheme, theme.effects, mapping);
    if (revealCss) {
      layers.push(revealCss);
    }
  } else if (theme.engineTheme?.capabilities.hasBackdrop) {
    const revealCss = compileBackdropRevealCss(
      theme.palette,
      hostScheme,
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'custom-scene', glassStrength: 0.24 },
      mapping,
    );
    if (revealCss) {
      layers.push(revealCss);
    }
  }

  const hasV1Surface = Boolean(theme.effects && theme.effects.surface !== 'default');
  if (hasV1Surface && theme.effects) {
    const finishCss = compileSurfaceFinishCss(
      theme.palette,
      hostScheme,
      theme.effects,
      mapping.surfaces,
    );
    if (finishCss) {
      layers.push(wrapThemeLayer('fs-finish', finishCss));
    }
  } else if (theme.engineTheme?.material) {
    const finishCss = compileMaterialCss(
      theme.engineTheme.material,
      theme.palette,
      hostScheme,
      mapping.surfaces,
      theme.engineTheme.resolvedParams,
    );
    if (finishCss) {
      layers.push(wrapThemeLayer('fs-finish', finishCss));
    }
  }

  const userCss = compileCombinedUserCss(theme, mapping);
  if (userCss) {
    layers.push(userCss);
  }
  return withThemeLayerOrder(layers);
}

/**
 * Compiles `theme` + `mapping` for injection into host open `ShadowRoot`s.
 * Maps document-level `:root` / `html, body` selectors to `:host` because
 * `:root` never matches inside a Shadow Tree per CSS Scoping Level 1.
 */
export function compileShadowThemeCss(
  theme: ResolvedTheme,
  mapping: SiteThemeMapping,
  hostScheme: ThemeColorScheme = theme.palette?.colorScheme ?? 'dark',
): string {
  const mappingParts = buildMappingParts(theme, mapping, 'shadow', hostScheme);
  const layers: string[] = [];
  if (mappingParts.length > 0) {
    layers.push(wrapThemeLayer('fs-mapping', mappingParts.join('\n\n')));
  }
  if (theme.palette) {
    const brandAttrCss = compileBrandAttributeCss(theme.palette, mapping);
    if (brandAttrCss) {
      layers.push(wrapThemeLayer('fs-brand', brandAttrCss));
    }
  }
  const hasBackdrop =
    Boolean(theme.effects && theme.effects.backdrop !== 'none') ||
    Boolean(theme.engineTheme?.capabilities.hasBackdrop);
  if (hasBackdrop) {
    layers.push(compileShadowBackdropRevealCss(theme.palette, hostScheme, mapping.surfaces));
  }
  const userCss = compileCombinedUserCss(theme, mapping);
  if (userCss) {
    layers.push(userCss);
  }
  return withThemeLayerOrder(layers);
}
