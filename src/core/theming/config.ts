// Canonical ThemeDocumentV1 state model, built-in catalog materializers,
// and immutable document editors.

import type { LiveTheme, LiveThemeMeta, ThemeEffectsConfig } from '../theme-effects/model';
import type { LayoutTokens, ThemeSpec } from '../theme-engine/types';
import type { PaletteMood } from './color';
import type { ThemeDocumentV1 } from './document';
import type {
  ResolvedTheme,
  ThemeChromeConfig,
  ThemeColorScheme,
  ThemeFontId,
  ThemePalette,
  ThemePreset,
} from './types';
import { isRecord } from '../storage';
import {
  DEFAULT_THEME_EFFECTS,
  LIVE_THEME_METAS,
  mergeEffectsPatch,
  readThemeEffectsConfig,
} from '../theme-effects/model';
import { readClampedNumber } from '../theme-effects/scene-schema';
import { normalizeLayoutTokens, resolveCompiledEngineSpec } from '../theme-engine/compiler';
import {
  contrastingText,
  flipPaletteScheme,
  generateThemePalette,
  getPaletteSwatches,
  hydratePalette,
  normalizeHex,
  relativeLuminance,
  samePalette,
} from './color';
import {
  configEffectsToDocument,
  documentEffectsToConfig,
  parseThemeDocument,
  sanitizeFontStack,
  THEME_FILE_FORMAT,
  THEME_SCHEMA_VERSION,
} from './document';
import { findThemePreset } from './presets';
import { isThemeFontId, THEME_FONT_STACKS } from './types';

/** Canonical Site Default `ThemeDocumentV1` (no palette, typography, chrome, effects, or CSS overrides). */
export const DEFAULT_THEME_DOCUMENT: ThemeDocumentV1 = {
  format: THEME_FILE_FORMAT,
  schemaVersion: THEME_SCHEMA_VERSION,
  id: 'default',
  meta: { name: 'Site Default' },
  palette: null,
};

const LIVE_THEME_BY_ID: ReadonlyMap<string, LiveThemeMeta> = new Map(
  LIVE_THEME_METAS.map((liveTheme) => [liveTheme.id, liveTheme]),
);

function optionalSwatches(
  palette: ThemePalette | null,
  custom?: readonly string[],
  includeSecondaryAccent = false,
): { readonly swatches?: readonly string[] } {
  const swatches = getPaletteSwatches(palette, custom, includeSecondaryAccent);
  return swatches.length >= 2 ? { swatches } : {};
}

function matchLiveTheme(presetId: string, effects: ThemeEffectsConfig): LiveThemeMeta | undefined {
  return LIVE_THEME_METAS.find(
    (liveTheme) =>
      presetId === liveTheme.preset &&
      effects.backdrop === (liveTheme.effects.backdrop ?? 'none') &&
      effects.surface === (liveTheme.effects.surface ?? 'default') &&
      effects.click === (liveTheme.effects.click ?? 'none'),
  );
}

/** Materializes a built-in `ThemePreset` as a canonical `ThemeDocumentV1`. */
export function presetToThemeDocument(preset: ThemePreset): ThemeDocumentV1 {
  return {
    format: THEME_FILE_FORMAT,
    schemaVersion: THEME_SCHEMA_VERSION,
    id: preset.id,
    meta: {
      name: preset.name,
      description: preset.description,
      ...optionalSwatches(preset.palette, preset.swatches),
    },
    palette: preset.palette,
    ...(preset.chrome ? { chrome: preset.chrome } : {}),
  };
}

/** Materializes a curated `LiveTheme` as a canonical `ThemeDocumentV1`. */
export function liveThemeToDocument(liveTheme: LiveTheme): ThemeDocumentV1 {
  const basePreset = findThemePreset(liveTheme.preset);
  const fullEffects = readThemeEffectsConfig({ ...DEFAULT_THEME_EFFECTS, ...liveTheme.effects });
  const docEffects = configEffectsToDocument(fullEffects);
  const fontPreset =
    liveTheme.font && isThemeFontId(liveTheme.font) && liveTheme.font !== 'default'
      ? liveTheme.font
      : undefined;
  return {
    format: THEME_FILE_FORMAT,
    schemaVersion: THEME_SCHEMA_VERSION,
    id: liveTheme.id,
    meta: {
      name: liveTheme.name,
      description: liveTheme.tagline,
      ...optionalSwatches(basePreset?.palette ?? null, basePreset?.swatches),
    },
    palette: basePreset?.palette ?? null,
    ...(fontPreset ? { typography: { preset: fontPreset } } : {}),
    ...(basePreset?.chrome ? { chrome: basePreset.chrome } : {}),
    ...(docEffects ? { effects: docEffects } : {}),
  };
}

/**
 * Resolves a canonical `ThemeDocumentV1` into an active `ResolvedTheme` (or
 * `null` when representing Site Default with no color, typography, layout,
 * chrome, effects, engineSpec, or custom CSS overrides).
 */
export function resolveTheme(doc: ThemeDocumentV1): ResolvedTheme | null {
  const palette = doc.palette;
  const fontPreset = doc.typography?.preset;
  const fontFamily =
    (fontPreset && fontPreset !== 'default' ? THEME_FONT_STACKS[fontPreset] : '') ||
    (doc.typography?.customStack ?? '');
  const customCss = doc.customCss?.trim() ?? '';
  const activeEffects = documentEffectsToConfig(doc.effects);
  const chrome = doc.chrome;
  const layout = doc.layout;
  const engineTheme = resolveCompiledEngineSpec(doc.engineSpec);

  if (
    !palette &&
    !fontFamily &&
    !customCss &&
    !activeEffects &&
    !chrome &&
    !layout &&
    !engineTheme
  ) {
    return null;
  }

  return {
    palette,
    ...(fontFamily ? { fontFamily } : {}),
    ...(customCss ? { customCss } : {}),
    ...(layout ? { layout } : {}),
    ...(chrome ? { chrome } : {}),
    ...(activeEffects ? { effects: activeEffects } : {}),
    ...(engineTheme ? { engineTheme } : {}),
  };
}

function isEmptyThemeDocument(
  doc: ThemeDocumentV1,
  effects: ThemeEffectsConfig | undefined,
): boolean {
  const fontPreset = doc.typography?.preset;
  const hasTypography = Boolean(
    (fontPreset && fontPreset !== 'default') || doc.typography?.customStack,
  );
  return (
    !doc.palette &&
    !hasTypography &&
    !doc.layout &&
    !doc.chrome &&
    !(doc.customCss?.trim() ?? '') &&
    !effects &&
    !doc.engineSpec
  );
}

/** True when `doc` imposes no visual, typography, effects, chrome, or CSS overrides. */
export function isSiteDefaultDocument(doc: ThemeDocumentV1): boolean {
  return isEmptyThemeDocument(doc, documentEffectsToConfig(doc.effects));
}

/** Returns the built-in `ThemePreset` underlying `doc`, if any (including Live Themes). */
export function findActiveThemePreset(doc: ThemeDocumentV1): ThemePreset | undefined {
  const direct = findThemePreset(doc.id);
  if (direct) {
    return direct;
  }
  const liveTheme = LIVE_THEME_BY_ID.get(doc.id);
  return liveTheme ? findThemePreset(liveTheme.preset) : undefined;
}

/** Returns the matching curated Live Theme metadata when `doc`'s active effects and base preset match it. */
export function findActiveLiveTheme(doc: ThemeDocumentV1): LiveThemeMeta | undefined {
  const effects = documentEffectsToConfig(doc.effects);
  if (!effects) {
    return undefined;
  }
  const basePreset = findActiveThemePreset(doc);
  return basePreset ? matchLiveTheme(basePreset.id, effects) : undefined;
}

/** True when `doc` is an imported or external custom `.fstheme.json` document rather than a built-in preset or Live Theme. */
export function isCustomImportedDocument(doc: ThemeDocumentV1): boolean {
  if (doc.id === 'default' || doc.id === 'custom') {
    return false;
  }
  return !findThemePreset(doc.id) && !LIVE_THEME_BY_ID.has(doc.id);
}

/** True when `doc.palette` has been customized away from its base built-in preset (or built from Site Default). */
export function hasPaletteOverrides(doc: ThemeDocumentV1): boolean {
  if (!doc.palette) {
    return false;
  }
  const basePreset = findActiveThemePreset(doc);
  if (!basePreset) {
    return !isCustomImportedDocument(doc);
  }
  return !samePalette(doc.palette, basePreset.palette);
}

export interface ThemeSummary {
  readonly overriding: boolean;
  readonly label: string;
}

/** Canonical user-facing summary of whether `doc` overrides native site styling and its label. */
export function describeThemeDocument(doc: ThemeDocumentV1): ThemeSummary {
  const effects = documentEffectsToConfig(doc.effects);
  if (isEmptyThemeDocument(doc, effects)) {
    return { overriding: false, label: 'Site Default' };
  }
  if (isCustomImportedDocument(doc)) {
    return { overriding: true, label: doc.meta.name };
  }
  const preset = findActiveThemePreset(doc);
  if (preset && effects) {
    const liveTheme = matchLiveTheme(preset.id, effects);
    if (liveTheme) {
      return { overriding: true, label: liveTheme.name };
    }
  }
  if (preset) {
    return { overriding: true, label: preset.name };
  }
  const customName = doc.meta.name.trim();
  if (customName && customName !== 'Site Default') {
    return { overriding: true, label: customName };
  }
  return { overriding: true, label: 'Custom theme' };
}

function withPalettePatch(
  basePalette: ThemePalette | null,
  patch: Partial<ThemePalette>,
): ThemePalette | null {
  const readHex = (raw: string | undefined): string | null =>
    raw === undefined ? null : normalizeHex(raw);
  const accent = readHex(patch.accent);
  const background = readHex(patch.background);
  const surface = readHex(patch.surface);
  const text = readHex(patch.text);
  const surfaceAlt = readHex(patch.surfaceAlt);
  const textMuted = readHex(patch.textMuted);
  const border = readHex(patch.border);
  const clearAccentSecondary =
    patch.accentSecondary === '' && Boolean(basePalette?.accentSecondary);
  const accentSecondary = readHex(patch.accentSecondary);
  const danger = readHex(patch.danger);

  if (
    !accent &&
    !background &&
    !surface &&
    !text &&
    !surfaceAlt &&
    !textMuted &&
    !border &&
    !accentSecondary &&
    !clearAccentSecondary &&
    !danger
  ) {
    return basePalette;
  }

  const inferredLight = background !== null && relativeLuminance(background) > 0.45;
  const base =
    basePalette ??
    (findThemePreset(inferredLight ? 'warm-paper' : 'midnight-slate')?.palette as ThemePalette);

  const resolvedBg = background ?? base.background;
  const resolvedSurface = surface ?? base.surface;
  const resolvedText = text ?? base.text;
  const resolvedAccent = accent ?? base.accent;
  const nextSecondary = clearAccentSecondary
    ? undefined
    : (accentSecondary ?? base.accentSecondary);
  let resolvedScheme: ThemeColorScheme = base.colorScheme;
  if (background !== null) {
    resolvedScheme = inferredLight ? 'light' : 'dark';
  }

  if (resolvedScheme === base.colorScheme) {
    const { accentSecondary: _oldSecondary, ...restBase } = base;
    return {
      ...restBase,
      colorScheme: resolvedScheme,
      background: resolvedBg,
      surface: resolvedSurface,
      surfaceAlt: surfaceAlt ?? base.surfaceAlt,
      text: resolvedText,
      textMuted: textMuted ?? base.textMuted,
      border: border ?? base.border,
      accent: resolvedAccent,
      accentText: accent ? contrastingText(resolvedAccent) : base.accentText,
      danger: danger ?? base.danger,
      ...(nextSecondary ? { accentSecondary: nextSecondary } : {}),
    };
  }

  return hydratePalette({
    colorScheme: resolvedScheme,
    background: resolvedBg,
    surface: resolvedSurface,
    text: resolvedText,
    accent: resolvedAccent,
    ...(surfaceAlt ? { surfaceAlt } : {}),
    ...(textMuted ? { textMuted } : {}),
    ...(border ? { border } : {}),
    ...(danger ? { danger } : {}),
    ...(nextSecondary ? { accentSecondary: nextSecondary } : {}),
  });
}

/** Reads a persisted site theme from storage into a validated `ThemeDocumentV1`. */
export function readThemeDocument(raw: unknown): ThemeDocumentV1 {
  if (!isRecord(raw) || raw.format !== THEME_FILE_FORMAT) {
    return { ...DEFAULT_THEME_DOCUMENT };
  }
  const parsed = parseThemeDocument(raw);
  return parsed.ok && parsed.document ? parsed.document : { ...DEFAULT_THEME_DOCUMENT };
}

function stripEngineSpecEffects(spec: ThemeSpec | undefined): ThemeSpec | undefined {
  if (!spec) {
    return undefined;
  }
  const {
    backdrop: _b,
    material: _m,
    interactions: _i,
    resources: _r,
    signals: _s,
    params: _p,
    paramValues: _pv,
    ...remaining
  } = spec;
  const hasNonEffectEngineFeatures = Boolean(
    (remaining.css?.sites && Object.keys(remaining.css.sites).length > 0) ||
      remaining.typography?.scale !== undefined ||
      remaining.typography?.lineHeight !== undefined ||
      (isRecord(remaining.palette) &&
        'variants' in remaining.palette &&
        remaining.palette.variants),
  );
  return hasNonEffectEngineFeatures ? remaining : undefined;
}

/** Removes active Live Theme effects (and any Live Theme-owned font) while preserving the active palette, layout, typography scale, & CSS. */
export function clearThemeEffects(doc: ThemeDocumentV1): ThemeDocumentV1 {
  const activeLiveTheme = findActiveLiveTheme(doc) ?? LIVE_THEME_BY_ID.get(doc.id);
  const { effects: _removed, engineSpec: prevEngineSpec, ...rest } = doc;
  const preservedEngineSpec = stripEngineSpecEffects(prevEngineSpec);
  let next: ThemeDocumentV1 = preservedEngineSpec
    ? { ...rest, engineSpec: preservedEngineSpec }
    : rest;

  // If the document was a curated Live Theme, revert identity cleanly to its underlying preset.
  if (activeLiveTheme && doc.id === activeLiveTheme.id) {
    const basePreset = findThemePreset(activeLiveTheme.preset);
    if (basePreset) {
      const inheritedSwatches = hasPaletteOverrides(doc) ? undefined : basePreset.swatches;
      next = {
        ...next,
        id: basePreset.id,
        meta: {
          name: basePreset.name,
          description: basePreset.description,
          ...optionalSwatches(doc.palette, inheritedSwatches),
        },
      };
    }
  }

  if (activeLiveTheme?.font && next.typography?.preset === activeLiveTheme.font) {
    const { typography: _oldTypo, ...withoutTypo } = next;
    next = withoutTypo;
  }
  return next;
}

/** Switches `doc` to a clean static color `presetId` (or `'default'`), clearing Studio effects and imported metadata. */
export function applyThemePreset(doc: ThemeDocumentV1, presetId: string): ThemeDocumentV1 {
  const cleaned = clearThemeEffects(doc);
  const wasImported = isCustomImportedDocument(cleaned);
  const preset = presetId === 'default' ? undefined : findThemePreset(presetId);
  const base: ThemeDocumentV1 = preset
    ? presetToThemeDocument(preset)
    : { ...DEFAULT_THEME_DOCUMENT };

  // Preserve orthogonal user typography & custom CSS unless they came from an imported theme document.
  const keepTypography = !wasImported && cleaned.typography ? cleaned.typography : undefined;
  const keepCustomCss = !wasImported && cleaned.customCss ? cleaned.customCss : undefined;

  return {
    ...base,
    ...(keepTypography ? { typography: keepTypography } : {}),
    ...(keepCustomCss ? { customCss: keepCustomCss } : {}),
  };
}

/** Applies a curated Live Theme while preserving orthogonal user custom CSS. */
export function applyLiveTheme(doc: ThemeDocumentV1, liveTheme: LiveTheme): ThemeDocumentV1 {
  const wasImported = isCustomImportedDocument(doc);
  const keepCustomCss = !wasImported && doc.customCss ? doc.customCss : undefined;
  const liveThemeDoc = liveThemeToDocument(liveTheme);
  return {
    ...liveThemeDoc,
    ...(keepCustomCss ? { customCss: keepCustomCss } : {}),
  };
}

export interface ThemeDocumentFilterOptions {
  /** Whether to retain sanitized `customCss` (default `true`). */
  readonly includeCustomCss?: boolean;
  /** Whether to retain opt-in `custom-shader` GPU code (default `true`). */
  readonly includeCustomShader?: boolean;
}

/** Applies a validated imported `ThemeDocumentV1`, optionally stripping its `customCss` and/or `custom-shader` / WebGL passes. */
export function applyThemeDocument(
  doc: ThemeDocumentV1,
  options: ThemeDocumentFilterOptions = {},
): ThemeDocumentV1 {
  const includeCustomCss = options.includeCustomCss ?? true;
  const includeCustomShader = options.includeCustomShader ?? true;
  let next = doc;
  if (!includeCustomCss && next.customCss !== undefined) {
    const { customCss: _dropped, ...rest } = next;
    next = rest;
  }
  if (!includeCustomShader && next.effects?.backdrop?.id === 'custom-shader') {
    const { backdrop: _droppedBackdrop, ...remainingEffects } = next.effects;
    const cleanedEffects = configEffectsToDocument(documentEffectsToConfig(remainingEffects));
    const { effects: _oldEffects, ...rest } = next;
    next = cleanedEffects ? { ...rest, effects: cleanedEffects } : rest;
  }
  if (next.engineSpec && (!includeCustomCss || !includeCustomShader)) {
    let spec: ThemeSpec = next.engineSpec;
    if (!includeCustomCss && spec.css) {
      const { css: _droppedCss, ...specRest } = spec;
      spec = specRest;
    }
    if (
      !includeCustomShader &&
      spec.backdrop &&
      typeof spec.backdrop === 'object' &&
      (spec.backdrop.buffers !== undefined ||
        (Array.isArray(spec.backdrop.layers) &&
          spec.backdrop.layers.some((layer) => isRecord(layer) && layer.kind === 'shader')))
    ) {
      const safeLayers = Array.isArray(spec.backdrop.layers)
        ? spec.backdrop.layers.filter((layer) => isRecord(layer) && layer.kind !== 'shader')
        : [];
      const { buffers: _droppedBuffers, layers: _oldLayers, ...backdropRest } = spec.backdrop;
      const nextBackdrop =
        safeLayers.length > 0 || backdropRest.use
          ? { ...backdropRest, ...(safeLayers.length > 0 ? { layers: safeLayers } : {}) }
          : undefined;
      const { backdrop: _oldBackdrop, ...specRest } = spec;
      spec = nextBackdrop ? { ...specRest, backdrop: nextBackdrop } : specRest;
    }
    if (spec !== next.engineSpec) {
      next = { ...next, engineSpec: spec };
    }
  }
  return next;
}

function buildPaletteRibbon(palette: ThemePalette | null) {
  const primary = palette?.accent ?? '#3b82f6';
  const secondary = palette?.accentSecondary ?? palette?.danger ?? '#a855f7';
  return {
    enabled: true,
    stops: [primary, secondary],
    angle: 90,
    height: 3,
    position: 'top' as const,
  };
}

function buildPaletteAmbientGlow(palette: ThemePalette | null) {
  const primary = palette?.accent ?? '#3b82f6';
  const secondary = palette?.accentSecondary ?? palette?.danger ?? '#a855f7';
  const isLight = palette?.colorScheme === 'light';
  return {
    enabled: true,
    spots: [
      { color: primary, alpha: isLight ? 0.08 : 0.14, x: 14, y: 12, radiusX: 55, radiusY: 38 },
      { color: secondary, alpha: isLight ? 0.06 : 0.11, x: 86, y: 84, radiusX: 50, radiusY: 36 },
    ],
  };
}

function buildPaletteChrome(
  palette: ThemePalette | null,
  ribbonEnabled: boolean,
  glowEnabled: boolean,
): ThemeChromeConfig | undefined {
  if (!ribbonEnabled && !glowEnabled) {
    return undefined;
  }
  return {
    ...(ribbonEnabled ? { ribbon: buildPaletteRibbon(palette) } : {}),
    ...(glowEnabled ? { ambientGlow: buildPaletteAmbientGlow(palette) } : {}),
  };
}

function syncEngineSpecChrome(
  spec: ThemeSpec | undefined,
  chrome: ThemeChromeConfig | undefined,
): ThemeSpec | undefined {
  if (!spec) {
    return undefined;
  }
  const { chrome: _oldChrome, ...specRest } = spec;
  return chrome?.ribbon ? { ...specRest, chrome: { ribbon: chrome.ribbon } } : specRest;
}

function replaceThemePalette(
  doc: ThemeDocumentV1,
  nextPalette: ThemePalette,
  refreshChrome = false,
): ThemeDocumentV1 {
  const fromDefault = doc.id === 'default';
  const nextChrome = refreshChrome
    ? buildPaletteChrome(
        nextPalette,
        Boolean(doc.chrome?.ribbon?.enabled),
        Boolean(doc.chrome?.ambientGlow?.enabled),
      )
    : doc.chrome;
  const { chrome: _oldChrome, ...rest } = doc;
  const syncedChromeSpec = refreshChrome
    ? syncEngineSpecChrome(doc.engineSpec, nextChrome)
    : doc.engineSpec;
  const nextEngineSpec = syncedChromeSpec
    ? { ...syncedChromeSpec, palette: nextPalette }
    : undefined;
  return {
    ...rest,
    id: fromDefault ? 'custom' : doc.id,
    meta: {
      ...doc.meta,
      ...(fromDefault ? { name: 'Custom theme' } : {}),
      ...optionalSwatches(nextPalette, undefined, true),
    },
    palette: nextPalette,
    ...(nextChrome ? { chrome: nextChrome } : {}),
    ...(nextEngineSpec ? { engineSpec: nextEngineSpec } : {}),
  };
}

/** Updates one or more palette tokens on `doc`, auto-hydrating polarity flips and refreshing swatches. */
export function updateThemePalette(
  doc: ThemeDocumentV1,
  patch: Partial<ThemePalette>,
): ThemeDocumentV1 {
  const nextPalette = withPalettePatch(doc.palette, patch);
  if (!nextPalette || nextPalette === doc.palette) {
    return doc;
  }
  return replaceThemePalette(doc, nextPalette, false);
}

/** Replaces `doc.palette` with a WCAG-AA palette generated from `seedHex` and `mood`. */
export function applyGeneratedPalette(
  doc: ThemeDocumentV1,
  seedHex: string,
  mood: PaletteMood,
): ThemeDocumentV1 {
  return replaceThemePalette(doc, generateThemePalette(seedHex, mood), true);
}

/** Flips `doc.palette` between dark and light mode while preserving accent identity. */
export function flipThemeColorScheme(doc: ThemeDocumentV1): ThemeDocumentV1 {
  if (!doc.palette) {
    return doc;
  }
  return replaceThemePalette(doc, flipPaletteScheme(doc.palette), true);
}

export interface ThemeChromePatch {
  readonly ribbon?: boolean;
  readonly ribbonHeight?: number;
  readonly ribbonPosition?: 'top' | 'bottom';
  readonly ribbonAngle?: number;
  readonly ambientGlow?: boolean;
}

/** Updates declarative chrome accents (ribbon toggle/height/position/angle, ambient glow) while preserving untouched custom specs. */
export function updateThemeChrome(doc: ThemeDocumentV1, patch: ThemeChromePatch): ThemeDocumentV1 {
  let ribbon = doc.chrome?.ribbon;
  if (patch.ribbon === false) {
    ribbon = undefined;
  } else if (patch.ribbon === true) {
    ribbon = ribbon ? { ...ribbon, enabled: true } : buildPaletteRibbon(doc.palette);
  }
  if (
    ribbon &&
    (patch.ribbonHeight !== undefined ||
      patch.ribbonPosition !== undefined ||
      patch.ribbonAngle !== undefined)
  ) {
    const nextHeight = readClampedNumber(patch.ribbonHeight, 1, 6, 0) ?? ribbon.height;
    const nextAngle = readClampedNumber(patch.ribbonAngle, 0, 360, 0) ?? ribbon.angle;
    const nextPos = patch.ribbonPosition ?? ribbon.position;
    const { position: _oldPos, height: _oldH, angle: _oldA, ...ribbonBase } = ribbon;
    ribbon = {
      ...ribbonBase,
      ...(nextHeight === undefined ? {} : { height: nextHeight }),
      ...(nextAngle === undefined ? {} : { angle: nextAngle }),
      ...(nextPos === 'bottom' ? { position: 'bottom' } : {}),
    };
  }

  let ambientGlow = doc.chrome?.ambientGlow;
  if (patch.ambientGlow === false) {
    ambientGlow = undefined;
  } else if (patch.ambientGlow === true) {
    ambientGlow = ambientGlow
      ? { ...ambientGlow, enabled: true }
      : buildPaletteAmbientGlow(doc.palette);
  }

  const { chrome: _oldChrome, ...rest } = doc;
  const nextChrome: ThemeChromeConfig | undefined =
    ribbon || ambientGlow
      ? {
          ...(ribbon ? { ribbon } : {}),
          ...(ambientGlow ? { ambientGlow } : {}),
        }
      : undefined;
  const nextEngineSpec = syncEngineSpecChrome(doc.engineSpec, nextChrome);
  return {
    ...rest,
    ...(nextChrome ? { chrome: nextChrome } : {}),
    ...(nextEngineSpec ? { engineSpec: nextEngineSpec } : {}),
  };
}

function syncEngineSpecTypography(
  doc: ThemeDocumentV1,
  typography: { readonly preset?: ThemeFontId; readonly stack?: string } | undefined,
): ThemeDocumentV1 {
  if (!doc.engineSpec) {
    return doc;
  }
  const { typography: prevTypo, ...specRest } = doc.engineSpec;
  const scale = prevTypo?.scale;
  const lineHeight = prevTypo?.lineHeight;
  const nextTypo =
    typography || scale !== undefined || lineHeight !== undefined
      ? {
          ...(typography?.preset ? { preset: typography.preset } : {}),
          ...(typography?.stack ? { stack: typography.stack } : {}),
          ...(scale === undefined ? {} : { scale }),
          ...(lineHeight === undefined ? {} : { lineHeight }),
        }
      : undefined;
  return {
    ...doc,
    engineSpec: nextTypo ? { ...specRest, typography: nextTypo } : specRest,
  };
}

/** Updates built-in typography preset on `doc`, clearing any stale `customStack`. */
export function updateThemeTypography(doc: ThemeDocumentV1, font: ThemeFontId): ThemeDocumentV1 {
  const { typography: _old, ...rest } = doc;
  if (font === 'default') {
    return syncEngineSpecTypography(rest, undefined);
  }
  return syncEngineSpecTypography(
    {
      ...rest,
      typography: { preset: font },
    },
    { preset: font },
  );
}

/** Updates a custom sanitized CSS `font-family` stack on `doc`, clearing typography when blank/invalid. */
export function updateThemeCustomFontStack(
  doc: ThemeDocumentV1,
  rawStack: string,
): ThemeDocumentV1 {
  const { typography: _old, ...rest } = doc;
  const sanitized = sanitizeFontStack(rawStack);
  if (!sanitized) {
    return syncEngineSpecTypography(rest, undefined);
  }
  return syncEngineSpecTypography(
    {
      ...rest,
      typography: { customStack: sanitized },
    },
    { stack: sanitized },
  );
}

function stripOverriddenEngineSpecSlices(
  spec: ThemeSpec | undefined,
  patch: Partial<ThemeEffectsConfig>,
): ThemeSpec | undefined {
  if (!spec) {
    return undefined;
  }
  let next = spec;
  if (patch.backdrop !== undefined && next.backdrop !== undefined) {
    const { backdrop: _dropped, ...rest } = next;
    next = rest;
  }
  if (patch.surface !== undefined && next.material !== undefined) {
    const { material: _dropped, ...rest } = next;
    next = rest;
  }
  if (patch.click !== undefined && next.interactions !== undefined) {
    const { interactions: _dropped, ...rest } = next;
    next = rest;
  }
  return next;
}

/** True when a v2 `ThemeSpec` contributes live backdrop, material, or interaction effects. */
export function hasEngineEffects(spec: ThemeSpec | undefined): boolean {
  return Boolean(spec?.backdrop || spec?.material || spec?.interactions);
}

/** Updates Studio effects on `doc`, merging plugin `backdropParams` and reverting Live Theme identity when inactive. */
export function updateThemeEffects(
  doc: ThemeDocumentV1,
  patch: Partial<ThemeEffectsConfig>,
): ThemeDocumentV1 {
  const current = documentEffectsToConfig(doc.effects) ?? DEFAULT_THEME_EFFECTS;
  const docEffects = configEffectsToDocument(mergeEffectsPatch(current, patch));
  const nextEngineSpec = stripOverriddenEngineSpecSlices(doc.engineSpec, patch);
  const baseDoc: ThemeDocumentV1 =
    nextEngineSpec === doc.engineSpec || !nextEngineSpec
      ? doc
      : { ...doc, engineSpec: nextEngineSpec };
  if (!docEffects) {
    // If an active v2 engineSpec still supplies remaining slices (e.g. only backdrop was cleared), keep it;
    // otherwise clear effects cleanly.
    if (hasEngineEffects(nextEngineSpec)) {
      const { effects: _oldEffects, ...rest } = baseDoc;
      return rest;
    }
    return clearThemeEffects(baseDoc);
  }
  return { ...baseDoc, effects: docEffects };
}

export type ThemeLayoutPatch = {
  readonly [K in keyof LayoutTokens]?: LayoutTokens[K] | null;
};

function syncEngineSpecLayout(
  doc: ThemeDocumentV1,
  layout: LayoutTokens | undefined,
): ThemeDocumentV1 {
  if (!doc.engineSpec) {
    return doc;
  }
  const { layout: _prevEngineLayout, ...specRest } = doc.engineSpec;
  const nextSpec: ThemeSpec = layout ? { ...specRest, layout } : specRest;
  return { ...doc, engineSpec: nextSpec };
}

/** Updates cross-site declarative `layout` tokens on `doc` (`null` clears a token or the entire block). */
export function updateThemeLayout(
  doc: ThemeDocumentV1,
  patch: ThemeLayoutPatch | null,
): ThemeDocumentV1 {
  const { layout: prev, ...rest } = doc;
  if (patch === null) {
    return syncEngineSpecLayout(rest, undefined);
  }
  const keptPrev: Record<string, unknown> = {};
  if (prev) {
    for (const [key, val] of Object.entries(prev)) {
      if ((patch as Record<string, unknown>)[key] !== null) {
        keptPrev[key] = val;
      }
    }
  }
  const normalizedPatch = normalizeLayoutTokens(patch);
  const merged = { ...keptPrev, ...(normalizedPatch ?? {}) } as LayoutTokens;
  const nextLayout = Object.keys(merged).length > 0 ? merged : undefined;
  return syncEngineSpecLayout(nextLayout ? { ...rest, layout: nextLayout } : rest, nextLayout);
}

/** Updates `paramValues` on an active v2 `engineSpec` (`null` resets all params to spec defaults). */
export function updateThemeEngineParams(
  doc: ThemeDocumentV1,
  patch: Readonly<Record<string, string | number | boolean>> | null,
): ThemeDocumentV1 {
  if (!doc.engineSpec) {
    return doc;
  }
  const { paramValues: prev, ...specRest } = doc.engineSpec;
  if (patch === null) {
    return { ...doc, engineSpec: specRest };
  }
  const merged = { ...(prev ?? {}), ...patch };
  return {
    ...doc,
    engineSpec: Object.keys(merged).length > 0 ? { ...specRest, paramValues: merged } : specRest,
  };
}

/** Updates user custom CSS on `doc`, omitting the field when blank and syncing any active v2 `engineSpec`. */
export function updateThemeCustomCss(doc: ThemeDocumentV1, customCss: string): ThemeDocumentV1 {
  const { customCss: _old, ...rest } = doc;
  let next: ThemeDocumentV1 = customCss.length > 0 ? { ...rest, customCss } : rest;
  if (next.engineSpec) {
    const { css: prevCss, ...specRest } = next.engineSpec;
    const sites = prevCss?.sites;
    const nextCss =
      customCss.length > 0 || sites
        ? {
            ...(customCss.length > 0 ? { global: customCss } : {}),
            ...(sites ? { sites } : {}),
          }
        : undefined;
    next = {
      ...next,
      engineSpec: nextCss ? { ...specRest, css: nextCss } : specRest,
    };
  }
  return next;
}
