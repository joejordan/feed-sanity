// Clean-slate `ThemeSpec` Validator, Compiler, Capability Analyzer & `defineTheme()` SDK.
//
// Lowers any Tier 1 (tokens/presets), Tier 2 (2D scenes, procedural resources,
// declarative materials, WAAPI emitters, signals), or Tier 3 (WebGL 2/1 multi-pass
// shaders, `@fs-*` CSS) `ThemeSpec` into one normalized `CompiledTheme` IR with
// structured JSON-path diagnostics and auto-derived trust capabilities.

import type { ThemePalette } from '../theming/types';
import type {
  BackdropLayerSpec,
  BackdropSpec,
  BufferPassSpec,
  CompiledTheme,
  InteractionSpec,
  LayoutTokens,
  MaterialSpec,
  PalettePatchSpec,
  PaletteRef,
  ResourceSpec,
  ScopedCssSpec,
  SignalSpec,
  SiteId,
  ThemeCompileResult,
  ThemeDiagnostic,
  ThemeEngineCapabilities,
  ThemeEngineTrustTier,
  ThemeParamSpec,
  ThemeSpec,
} from './types';
import { isRecord } from '../storage';
import { clamp } from '../theme-effects/digital-rain/math';
import {
  BACKDROP_EFFECT_IDS,
  getBackdropParamSpecs,
  getClickParamSpecs,
  getSurfaceParamSpecs,
  resolveEffectParams,
  validateEffectParams,
} from '../theme-effects/param-specs';
import { isOneOf, readClampedNumber } from '../theme-effects/scene-schema';
import { hydratePalette, minTextContrast, normalizeHex, relativeLuminance } from '../theming/color';
import { cleanDocumentText, sanitizeCustomCss, sanitizeFontStack } from '../theming/css-sanitizer';
import { stableHashHex } from '../theming/document';
import { findThemePreset } from '../theming/presets';
import { isThemeFontId, THEME_FONT_STACKS } from '../theming/types';
import { EMITTER_PRESETS, presetDefaultEmitterParams, resolveInteractionSpec } from './emitters';
import { isSafeGlslUniformKey, SAFE_GLSL_IDENT_RE, validateGlslFragment } from './glsl';
import {
  MATERIAL_PRESETS,
  PRISM_DEFAULT_SIGNALS,
  presetDefaultMaterialParams,
  resolveMaterialSpec,
} from './materials';
import {
  AVATAR_SHAPES,
  HEADER_STYLES,
  LAYOUT_DENSITIES,
  LAYOUT_TOKEN_BOUNDS,
  MAX_BACKDROP_LAYERS,
  MAX_BUFFER_PASSES,
  MAX_EMITTER_GROUPS,
  MAX_THEME_PARAMS,
  MAX_THEME_RESOURCES,
  MAX_THEME_SIGNALS,
  MAX_THEME_SPEC_BYTES,
  SITE_IDS,
  THEME_SPEC_FORMAT,
  THEME_SPEC_VERSION,
} from './types';

const TEXT_ENCODER = new TextEncoder();
const ALLOWED_SIGNAL_UNITS = new Set(['', 'deg', 'px', '%']);

function exceedsMaxSpecBytes(input: string): boolean {
  if (input.length * 3 <= MAX_THEME_SPEC_BYTES) {
    return false;
  }
  if (input.length > MAX_THEME_SPEC_BYTES) {
    return true;
  }
  return TEXT_ENCODER.encode(input).byteLength > MAX_THEME_SPEC_BYTES;
}

const COMPILED_SPEC_CACHE = new WeakMap<ThemeSpec, CompiledTheme | null>();

/** Identity authoring helper providing full TypeScript autocomplete & validation for `ThemeSpec`. */
export function defineTheme<T extends ThemeSpec>(spec: T): T {
  return spec;
}

function readHexString(raw: unknown): string | null {
  return typeof raw === 'string' ? normalizeHex(raw) : null;
}

function resolvePaletteRef(
  ref: PaletteRef | undefined,
  diagnostics: ThemeDiagnostic[],
): {
  readonly palette: ThemePalette | null;
  readonly variants?: { readonly dark?: ThemePalette; readonly light?: ThemePalette };
} {
  if (ref === null || ref === undefined) {
    return { palette: null };
  }
  if (typeof ref === 'string') {
    const preset = findThemePreset(ref);
    if (!preset) {
      diagnostics.push({
        path: 'palette',
        severity: 'error',
        message: `Unknown palette preset "${ref}".`,
      });
      return { palette: null };
    }
    return { palette: preset.palette };
  }
  if (!isRecord(ref)) {
    diagnostics.push({
      path: 'palette',
      severity: 'error',
      message: 'palette must be null, a preset name, or an object.',
    });
    return { palette: null };
  }

  const patch = ref as PalettePatchSpec;
  const basePreset =
    typeof patch.extends === 'string' ? findThemePreset(patch.extends)?.palette : undefined;
  if (typeof patch.extends === 'string' && !basePreset) {
    diagnostics.push({
      path: 'palette.extends',
      severity: 'warning',
      message: `Unknown base palette preset "${patch.extends}"; resolving inline fields only.`,
    });
  }

  const background = readHexString(patch.background ?? basePreset?.background);
  const surface = readHexString(patch.surface ?? basePreset?.surface);
  const text = readHexString(patch.text ?? basePreset?.text);
  const accent = readHexString(patch.accent ?? basePreset?.accent);

  if (!background || !surface || !text || !accent) {
    diagnostics.push({
      path: 'palette',
      severity: 'error',
      message: 'palette requires valid hex colors for background, surface, text, and accent.',
    });
    return { palette: null };
  }

  const rawScheme = patch.colorScheme ?? basePreset?.colorScheme;
  let scheme: 'dark' | 'light';
  if (rawScheme === 'dark' || rawScheme === 'light') {
    scheme = rawScheme;
  } else {
    scheme = relativeLuminance(background) >= 0.45 ? 'light' : 'dark';
  }
  const surfaceAlt = readHexString(patch.surfaceAlt ?? basePreset?.surfaceAlt);
  const textMuted = readHexString(patch.textMuted ?? basePreset?.textMuted);
  const border = readHexString(patch.border ?? basePreset?.border);
  const accentSecondary = readHexString(patch.accentSecondary ?? basePreset?.accentSecondary);
  const accentText = readHexString(patch.accentText ?? basePreset?.accentText);
  const danger = readHexString(patch.danger ?? basePreset?.danger);

  const primary = hydratePalette({
    colorScheme: scheme,
    background,
    surface,
    text,
    accent,
    ...(surfaceAlt ? { surfaceAlt } : {}),
    ...(textMuted ? { textMuted } : {}),
    ...(border ? { border } : {}),
    ...(accentSecondary ? { accentSecondary } : {}),
    ...(accentText ? { accentText } : {}),
    ...(danger ? { danger } : {}),
  });

  let variants: { readonly dark?: ThemePalette; readonly light?: ThemePalette } | undefined;
  if (isRecord(patch.variants)) {
    const sanitizeVariant = (
      raw: unknown,
      variantScheme: 'dark' | 'light',
    ): ThemePalette | undefined => {
      if (!isRecord(raw)) {
        return undefined;
      }
      const vBg = readHexString(raw.background) ?? primary.background;
      const vSurf = readHexString(raw.surface) ?? primary.surface;
      const vText = readHexString(raw.text) ?? primary.text;
      const vAccent = readHexString(raw.accent) ?? primary.accent;
      const vSurfAlt = readHexString(raw.surfaceAlt);
      const vTextMuted = readHexString(raw.textMuted);
      const vBorder = readHexString(raw.border);
      const vAccent2 = readHexString(raw.accentSecondary);
      const vAccentText = readHexString(raw.accentText);
      const vDanger = readHexString(raw.danger);
      return hydratePalette({
        colorScheme: variantScheme,
        background: vBg,
        surface: vSurf,
        text: vText,
        accent: vAccent,
        ...(vSurfAlt ? { surfaceAlt: vSurfAlt } : {}),
        ...(vTextMuted ? { textMuted: vTextMuted } : {}),
        ...(vBorder ? { border: vBorder } : {}),
        ...(vAccent2 ? { accentSecondary: vAccent2 } : {}),
        ...(vAccentText ? { accentText: vAccentText } : {}),
        ...(vDanger ? { danger: vDanger } : {}),
      });
    };
    const dark = sanitizeVariant(patch.variants.dark, 'dark');
    const light = sanitizeVariant(patch.variants.light, 'light');
    if (dark || light) {
      variants = { ...(dark ? { dark } : {}), ...(light ? { light } : {}) };
    }
  }

  return { palette: primary, ...(variants ? { variants } : {}) };
}

function checkLayoutEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
  onInvalidEnum?: (field: string, value: unknown) => void,
): T | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (isOneOf(value, allowed)) {
    return value;
  }
  onInvalidEnum?.(field, value);
  return undefined;
}

/** Validates and clamps an untrusted `LayoutTokens` record using `LAYOUT_TOKEN_BOUNDS`. */
export function normalizeLayoutTokens(
  raw: unknown,
  onInvalidEnum?: (field: string, value: unknown) => void,
): LayoutTokens | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const out: { -readonly [K in keyof LayoutTokens]: LayoutTokens[K] } = {};
  const density = checkLayoutEnum(raw.density, LAYOUT_DENSITIES, 'density', onInvalidEnum);
  if (density) out.density = density;
  const [minR, maxR] = LAYOUT_TOKEN_BOUNDS.cardRadius;
  const cardRadius = readClampedNumber(raw.cardRadius, minR, maxR, 0);
  if (cardRadius !== undefined) out.cardRadius = cardRadius;
  const avatarShape = checkLayoutEnum(raw.avatarShape, AVATAR_SHAPES, 'avatarShape', onInvalidEnum);
  if (avatarShape) out.avatarShape = avatarShape;
  const [minW, maxW] = LAYOUT_TOKEN_BOUNDS.feedWidth;
  const feedWidth = readClampedNumber(raw.feedWidth, minW, maxW, 0);
  if (feedWidth !== undefined) out.feedWidth = feedWidth;
  const headerStyle = checkLayoutEnum(raw.headerStyle, HEADER_STYLES, 'headerStyle', onInvalidEnum);
  if (headerStyle) out.headerStyle = headerStyle;
  const [minB, maxB] = LAYOUT_TOKEN_BOUNDS.borderWidth;
  const borderWidth = readClampedNumber(raw.borderWidth, minB, maxB, 0);
  if (borderWidth !== undefined) out.borderWidth = borderWidth;
  return Object.keys(out).length > 0 ? out : undefined;
}

function validateLayoutTokens(
  raw: LayoutTokens | undefined,
  diagnostics: ThemeDiagnostic[],
): LayoutTokens | undefined {
  return normalizeLayoutTokens(raw, (field, value) => {
    diagnostics.push({
      path: `layout.${field}`,
      severity: 'warning',
      message: `Unsupported ${field} "${String(value)}".`,
    });
  });
}

function validateFragmentField(
  fragment: unknown,
  glslVersion: 100 | 300 | undefined,
  path: string,
  diagnostics: ThemeDiagnostic[],
): void {
  const checked = validateGlslFragment(fragment, glslVersion ?? 100);
  if (!checked.ok) {
    for (const err of checked.errors) {
      diagnostics.push({ path, severity: 'error', message: err });
    }
  }
}

function sanitizeChromeRibbon(
  raw: ThemeSpec['chrome'],
  diagnostics: ThemeDiagnostic[],
): CompiledTheme['chrome'] {
  if (!isRecord(raw) || !isRecord(raw.ribbon) || !Array.isArray(raw.ribbon.stops)) {
    return undefined;
  }
  const stops: string[] = [];
  for (const item of raw.ribbon.stops.slice(0, 8)) {
    if (typeof item !== 'string') {
      continue;
    }
    if (item.trim().toLowerCase() === 'transparent') {
      stops.push('transparent');
    } else {
      const hex = normalizeHex(item);
      if (hex) {
        stops.push(hex);
      } else {
        diagnostics.push({
          path: 'chrome.ribbon.stops',
          severity: 'warning',
          message: `Ignored invalid ribbon color stop "${item.slice(0, 32)}".`,
        });
      }
    }
  }
  if (stops.length === 0) {
    return undefined;
  }
  const angle = readClampedNumber(raw.ribbon.angle, 0, 360, 0);
  const height = readClampedNumber(raw.ribbon.height, 1, 6, 0);
  return {
    ribbon: {
      enabled: raw.ribbon.enabled !== false,
      stops,
      ...(angle === undefined ? {} : { angle }),
      ...(height === undefined ? {} : { height }),
      ...(raw.ribbon.position === 'bottom' ? { position: 'bottom' } : {}),
    },
  };
}

function validateTextureRefs(
  textures: Readonly<Record<string, string>> | undefined,
  resourceIds: ReadonlySet<string>,
  bufferIds: ReadonlySet<string>,
  basePath: string,
  diagnostics: ThemeDiagnostic[],
): void {
  for (const [uniform, sourceId] of Object.entries(textures ?? {})) {
    if (!isSafeGlslUniformKey(uniform)) {
      diagnostics.push({
        path: `${basePath}.${uniform}`,
        severity: 'error',
        message: `Invalid or reserved shader texture uniform key "${uniform.slice(0, 24)}".`,
      });
      continue;
    }
    if (!resourceIds.has(sourceId) && !bufferIds.has(sourceId)) {
      diagnostics.push({
        path: `${basePath}.${uniform}`,
        severity: 'warning',
        message: `Texture reference "${sourceId}" does not match any declared resource or buffer.`,
      });
    }
  }
}

const PRESET_BACKDROP_IDS = new Set<string>(
  BACKDROP_EFFECT_IDS.filter(
    (id) => id !== 'none' && id !== 'custom-scene' && id !== 'custom-shader',
  ),
);
const RESOURCE_KINDS = new Set(['noise-atlas', 'glyph-atlas', 'pattern-tile', 'vector-atlas']);

function isValidThemeParamSpec(
  raw: Record<string, unknown>,
): raw is Record<string, unknown> & ThemeParamSpec {
  if (typeof raw.label !== 'string' || raw.label.trim().length === 0) {
    return false;
  }
  if (raw.group !== undefined && typeof raw.group !== 'string') {
    return false;
  }
  const kind = raw.kind;
  if (kind === 'number') {
    return (
      typeof raw.min === 'number' &&
      Number.isFinite(raw.min) &&
      typeof raw.max === 'number' &&
      Number.isFinite(raw.max) &&
      raw.max >= raw.min &&
      typeof raw.step === 'number' &&
      Number.isFinite(raw.step) &&
      raw.step > 0 &&
      typeof raw.defaultValue === 'number' &&
      Number.isFinite(raw.defaultValue)
    );
  }
  if (kind === 'boolean') {
    return typeof raw.defaultValue === 'boolean';
  }
  if (kind === 'enum') {
    return (
      Array.isArray(raw.options) &&
      raw.options.length > 0 &&
      raw.options.every((opt) => typeof opt === 'string') &&
      typeof raw.defaultValue === 'string' &&
      raw.options.includes(raw.defaultValue)
    );
  }
  if (kind === 'color') {
    return typeof raw.defaultValue === 'string' && normalizeHex(raw.defaultValue) !== null;
  }
  if (kind === 'string') {
    return (
      typeof raw.defaultValue === 'string' &&
      (raw.maxLength === undefined ||
        (typeof raw.maxLength === 'number' && Number.isInteger(raw.maxLength) && raw.maxLength > 0))
    );
  }
  return false;
}

const MATERIAL_SLOT_KEYS = [
  'cards',
  'softSurfaces',
  'feedHover',
  'primaryCta',
  'columns',
  'search',
] as const;

function validateMaterialObject(
  raw: Record<string, unknown>,
  diagnostics: ThemeDiagnostic[],
): boolean {
  let ok = true;
  if (raw.glass !== undefined && !isRecord(raw.glass)) {
    diagnostics.push({
      path: 'material.glass',
      severity: 'error',
      message: 'glass must be an object.',
    });
    ok = false;
  }
  if (raw.focusRing !== undefined && !Array.isArray(raw.focusRing)) {
    diagnostics.push({
      path: 'material.focusRing',
      severity: 'error',
      message: 'focusRing must be an array of shadow definitions.',
    });
    ok = false;
  }
  for (const key of MATERIAL_SLOT_KEYS) {
    const slot = raw[key];
    if (slot === undefined) {
      continue;
    }
    if (!isRecord(slot)) {
      diagnostics.push({
        path: `material.${key}`,
        severity: 'error',
        message: `${key} must be an object.`,
      });
      ok = false;
      continue;
    }
    if (slot.gradients !== undefined && !Array.isArray(slot.gradients)) {
      diagnostics.push({
        path: `material.${key}.gradients`,
        severity: 'error',
        message: 'gradients must be an array.',
      });
      ok = false;
    }
    if (slot.shadows !== undefined && !Array.isArray(slot.shadows)) {
      diagnostics.push({
        path: `material.${key}.shadows`,
        severity: 'error',
        message: 'shadows must be an array.',
      });
      ok = false;
    }
  }
  return ok;
}

function collectMaterialParamValues(
  material: MaterialSpec | null,
  materialPresetId: string | undefined,
  resolvedParams: Readonly<Record<string, string | number | boolean>>,
): Record<string, string | number | boolean> | undefined {
  if (!material) {
    return undefined;
  }
  const keys = new Set<string>(Object.keys(presetDefaultMaterialParams(materialPresetId)));
  const serialized = JSON.stringify(material);
  for (const match of serialized.matchAll(/\$param\.([a-zA-Z][a-zA-Z0-9_]*)/g)) {
    if (match[1]) {
      keys.add(match[1]);
    }
  }
  if (keys.size === 0) {
    return undefined;
  }
  const subset: Record<string, string | number | boolean> = {};
  for (const key of keys) {
    if (Object.hasOwn(resolvedParams, key)) {
      subset[key] = resolvedParams[key]!;
    }
  }
  return Object.keys(subset).length > 0 ? subset : undefined;
}

function validateBackdropUse(
  rawUse: unknown,
  path: string,
  diagnostics: ThemeDiagnostic[],
): string | undefined {
  if (rawUse === undefined || rawUse === null || rawUse === '' || rawUse === 'none') {
    return undefined;
  }
  if (typeof rawUse !== 'string' || !PRESET_BACKDROP_IDS.has(rawUse)) {
    diagnostics.push({
      path,
      severity: 'warning',
      message: `Unknown backdrop preset "${String(rawUse).slice(0, 32)}".`,
    });
    return undefined;
  }
  return rawUse;
}

function validateBackdropSpec(
  raw: ThemeSpec['backdrop'],
  resourceIds: ReadonlySet<string>,
  diagnostics: ThemeDiagnostic[],
): {
  readonly backdrop: BackdropSpec | null;
  readonly usesWebgl: boolean;
  readonly usesMultiPass: boolean;
} {
  if (!raw) {
    return { backdrop: null, usesWebgl: false, usesMultiPass: false };
  }
  if (typeof raw === 'string') {
    const validUse = validateBackdropUse(raw, 'backdrop', diagnostics);
    return {
      backdrop: validUse ? { use: validUse } : null,
      usesWebgl: false,
      usesMultiPass: false,
    };
  }

  if (!isRecord(raw)) {
    diagnostics.push({
      path: 'backdrop',
      severity: 'error',
      message: 'backdrop must be null, a preset name, or an object.',
    });
    return { backdrop: null, usesWebgl: false, usesMultiPass: false };
  }

  const validUse = validateBackdropUse(raw.use, 'backdrop.use', diagnostics);
  const rawBuffers = Array.isArray(raw.buffers) ? raw.buffers : [];
  const buffers = rawBuffers
    .filter((b): b is BufferPassSpec => isRecord(b))
    .slice(0, MAX_BUFFER_PASSES);
  if (rawBuffers.length > MAX_BUFFER_PASSES) {
    diagnostics.push({
      path: 'backdrop.buffers',
      severity: 'warning',
      message: `Truncated GPU buffers to the maximum ${MAX_BUFFER_PASSES} passes.`,
    });
  }
  const bufferIds = new Set<string>();
  for (let i = 0; i < buffers.length; i++) {
    const buf = buffers[i]!;
    if (typeof buf.id !== 'string' || !isSafeGlslUniformKey(buf.id)) {
      diagnostics.push({
        path: `backdrop.buffers[${i}].id`,
        severity: 'error',
        message: `Invalid or reserved buffer id "${String(buf.id).slice(0, 24)}".`,
      });
      continue;
    }
    validateFragmentField(
      buf.fragment,
      buf.glslVersion,
      `backdrop.buffers[${i}].fragment`,
      diagnostics,
    );
    validateTextureRefs(
      buf.textures,
      resourceIds,
      bufferIds,
      `backdrop.buffers[${i}].textures`,
      diagnostics,
    );
    bufferIds.add(buf.id);
  }

  const rawLayers = Array.isArray(raw.layers) ? raw.layers : [];
  if (rawLayers.length > MAX_BACKDROP_LAYERS) {
    diagnostics.push({
      path: 'backdrop.layers',
      severity: 'warning',
      message: `Truncated backdrop layers to the maximum ${MAX_BACKDROP_LAYERS} layers.`,
    });
  }
  const layers: BackdropLayerSpec[] = rawLayers
    .filter((l): l is BackdropLayerSpec => isRecord(l) && typeof l.kind === 'string')
    .slice(0, MAX_BACKDROP_LAYERS);
  let usesWebgl = buffers.length > 0;
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    if (layer.kind === 'shader') {
      usesWebgl = true;
      validateFragmentField(
        layer.fragment,
        layer.glslVersion,
        `backdrop.layers[${i}].fragment`,
        diagnostics,
      );
      validateTextureRefs(
        layer.textures,
        resourceIds,
        bufferIds,
        `backdrop.layers[${i}].textures`,
        diagnostics,
      );
    }
  }

  if (!validUse && layers.length === 0) {
    return { backdrop: null, usesWebgl: false, usesMultiPass: false };
  }

  const { use: _rawUse, buffers: _rawBufs, layers: _rawLayers, ...restBackdrop } = raw;
  return {
    backdrop: {
      ...restBackdrop,
      ...(validUse ? { use: validUse } : {}),
      ...(buffers.length > 0 ? { buffers } : {}),
      ...(layers.length > 0 ? { layers } : {}),
    },
    usesWebgl,
    usesMultiPass: buffers.length > 0,
  };
}

function sanitizeScopedCss(
  raw: ScopedCssSpec | undefined,
  diagnostics: ThemeDiagnostic[],
): { readonly css?: ScopedCssSpec; readonly stripped: number } {
  if (!raw) {
    return { stripped: 0 };
  }
  let stripped = 0;
  let globalCss: string | undefined;
  if (typeof raw.global === 'string' && raw.global.trim().length > 0) {
    const res = sanitizeCustomCss(raw.global);
    stripped += res.strippedCount;
    if (res.truncated) {
      diagnostics.push({
        path: 'css.global',
        severity: 'warning',
        message: 'css.global was truncated to the 16 KB safety limit.',
      });
    }
    if (res.css.length > 0) {
      globalCss = res.css;
    }
  }
  let sites: Partial<Record<SiteId, string>> | undefined;
  if (raw.sites) {
    const out: Partial<Record<SiteId, string>> = {};
    for (const siteId of SITE_IDS) {
      const siteRaw = raw.sites[siteId];
      if (typeof siteRaw !== 'string' || siteRaw.trim().length === 0) {
        continue;
      }
      const res = sanitizeCustomCss(siteRaw);
      stripped += res.strippedCount;
      if (res.css.length > 0) {
        out[siteId] = res.css;
      }
    }
    if (Object.keys(out).length > 0) {
      sites = out;
    }
  }
  if (!globalCss && !sites) {
    return { stripped };
  }
  return {
    css: { ...(globalCss ? { global: globalCss } : {}), ...(sites ? { sites } : {}) },
    stripped,
  };
}

function computeTrustTier(usesWebgl: boolean, hasCustomCss: boolean): ThemeEngineTrustTier {
  if (usesWebgl && hasCustomCss) {
    return 'gpu+css';
  }
  if (usesWebgl) {
    return 'gpu';
  }
  if (hasCustomCss) {
    return 'css';
  }
  return 'data-only';
}

/**
 * Validates and lowers a `ThemeSpec` into a normalized `CompiledTheme` IR with
 * structured JSON-path diagnostics and auto-derived capability/trust manifests.
 */
export function compileThemeSpec(spec: ThemeSpec): ThemeCompileResult {
  const diagnostics: ThemeDiagnostic[] = [];

  if (spec.format !== THEME_SPEC_FORMAT) {
    diagnostics.push({
      path: 'format',
      severity: 'error',
      message: `Expected format "${THEME_SPEC_FORMAT}".`,
    });
  }
  if (spec.schemaVersion !== THEME_SPEC_VERSION) {
    diagnostics.push({
      path: 'schemaVersion',
      severity: 'error',
      message: `Unsupported schemaVersion "${String(spec.schemaVersion)}".`,
    });
  }
  const cleanId = cleanDocumentText(spec.id, 64);
  if (!cleanId) {
    diagnostics.push({
      path: 'id',
      severity: 'error',
      message: 'id is required.',
    });
  }
  const cleanName = cleanDocumentText(spec.meta?.name, 80);
  if (!cleanName) {
    diagnostics.push({
      path: 'meta.name',
      severity: 'error',
      message: 'meta.name is required.',
    });
  }

  const { palette, variants } = resolvePaletteRef(spec.palette, diagnostics);

  let typography: CompiledTheme['typography'];
  if (isRecord(spec.typography)) {
    let fontFamily: string | undefined;
    if (spec.typography.stack) {
      const clean = sanitizeFontStack(spec.typography.stack);
      if (clean) {
        fontFamily = clean;
      } else {
        diagnostics.push({
          path: 'typography.stack',
          severity: 'warning',
          message: 'Ignored unsafe typography.stack value.',
        });
      }
    } else if (spec.typography.preset && isThemeFontId(spec.typography.preset)) {
      const stack = THEME_FONT_STACKS[spec.typography.preset];
      if (stack) {
        fontFamily = stack;
      }
    }
    const scale =
      typeof spec.typography.scale === 'number' && Number.isFinite(spec.typography.scale)
        ? Number(clamp(spec.typography.scale, 0.85, 1.25).toFixed(2))
        : undefined;
    const lineHeight =
      typeof spec.typography.lineHeight === 'number' && Number.isFinite(spec.typography.lineHeight)
        ? Number(clamp(spec.typography.lineHeight, 1.15, 1.9).toFixed(2))
        : undefined;
    if (fontFamily || scale !== undefined || lineHeight !== undefined) {
      typography = {
        ...(fontFamily ? { fontFamily } : {}),
        ...(scale === undefined ? {} : { scale }),
        ...(lineHeight === undefined ? {} : { lineHeight }),
      };
    }
  }

  const layout = validateLayoutTokens(spec.layout, diagnostics);

  const rawParamsInput = Array.isArray(spec.params) ? spec.params : [];
  if (rawParamsInput.length > MAX_THEME_PARAMS) {
    diagnostics.push({
      path: 'params',
      severity: 'warning',
      message: `Truncated params to the maximum ${MAX_THEME_PARAMS} entries.`,
    });
  }
  const params: ThemeParamSpec[] = [];
  for (let i = 0; i < Math.min(rawParamsInput.length, MAX_THEME_PARAMS); i++) {
    const rawParam = rawParamsInput[i];
    if (!isRecord(rawParam) || typeof rawParam.key !== 'string') {
      diagnostics.push({
        path: `params[${i}]`,
        severity: 'error',
        message: 'Parameter spec must be an object with a string key.',
      });
      continue;
    }
    if (!isSafeGlslUniformKey(rawParam.key)) {
      diagnostics.push({
        path: `params.${rawParam.key}`,
        severity: 'error',
        message: `Invalid or reserved parameter key "${String(rawParam.key).slice(0, 24)}".`,
      });
      continue;
    }
    if (!isValidThemeParamSpec(rawParam)) {
      diagnostics.push({
        path: `params.${rawParam.key}`,
        severity: 'error',
        message: `Invalid parameter schema for "${rawParam.key}" (kind "${String(rawParam.kind)}").`,
      });
      continue;
    }
    params.push(rawParam);
  }

  const allResources = isRecord(spec.resources) ? Object.entries(spec.resources) : [];
  if (allResources.length > MAX_THEME_RESOURCES) {
    diagnostics.push({
      path: 'resources',
      severity: 'warning',
      message: `Truncated resources to the maximum ${MAX_THEME_RESOURCES} entries.`,
    });
  }
  const resources: Record<string, ResourceSpec> = {};
  for (const [id, rawRes] of allResources.slice(0, MAX_THEME_RESOURCES)) {
    if (!isRecord(rawRes) || typeof rawRes.kind !== 'string' || !RESOURCE_KINDS.has(rawRes.kind)) {
      diagnostics.push({
        path: `resources.${id}`,
        severity: 'error',
        message: `Invalid resource spec for "${id}".`,
      });
      continue;
    }
    resources[id] = rawRes as unknown as ResourceSpec;
  }
  const resourceIds = new Set(Object.keys(resources));

  const { backdrop, usesWebgl, usesMultiPass } = validateBackdropSpec(
    spec.backdrop,
    resourceIds,
    diagnostics,
  );

  let material: MaterialSpec | null = null;
  let materialPresetId: string | undefined;
  if (typeof spec.material === 'string') {
    materialPresetId = spec.material;
  } else if (isRecord(spec.material) && typeof spec.material.extends === 'string') {
    materialPresetId = spec.material.extends;
  }
  if (spec.material !== undefined && spec.material !== null) {
    if (typeof spec.material === 'string') {
      if (Object.hasOwn(MATERIAL_PRESETS, spec.material)) {
        material = resolveMaterialSpec(spec.material);
      } else {
        diagnostics.push({
          path: 'material',
          severity: 'warning',
          message: `Unknown material preset "${spec.material}".`,
        });
      }
    } else if (isRecord(spec.material)) {
      if (validateMaterialObject(spec.material, diagnostics)) {
        material = resolveMaterialSpec(spec.material);
      }
    } else {
      diagnostics.push({
        path: 'material',
        severity: 'error',
        message: 'material must be null, a preset name, or an object.',
      });
    }
  }

  let interactions: InteractionSpec | null = null;
  let interactionPresetId: string | undefined;
  if (typeof spec.interactions === 'string') {
    interactionPresetId = spec.interactions;
  } else if (isRecord(spec.interactions) && typeof spec.interactions.extends === 'string') {
    interactionPresetId = spec.interactions.extends;
  }
  if (spec.interactions !== undefined && spec.interactions !== null) {
    if (typeof spec.interactions === 'string') {
      if (Object.hasOwn(EMITTER_PRESETS, spec.interactions)) {
        interactions = resolveInteractionSpec(spec.interactions);
      } else {
        diagnostics.push({
          path: 'interactions',
          severity: 'warning',
          message: `Unknown interaction preset "${spec.interactions}".`,
        });
      }
    } else if (isRecord(spec.interactions)) {
      const rawInteractions = spec.interactions as Record<string, unknown>;
      let interactionsValid = true;
      if (rawInteractions.click !== undefined && !Array.isArray(rawInteractions.click)) {
        diagnostics.push({
          path: 'interactions.click',
          severity: 'error',
          message: 'interactions.click must be an array of emitter groups.',
        });
        interactionsValid = false;
      }
      if (rawInteractions.marginClick !== undefined && !isRecord(rawInteractions.marginClick)) {
        diagnostics.push({
          path: 'interactions.marginClick',
          severity: 'error',
          message: 'interactions.marginClick must be an object.',
        });
        interactionsValid = false;
      } else if (
        isRecord(rawInteractions.marginClick) &&
        rawInteractions.marginClick.emitters !== undefined &&
        !Array.isArray(rawInteractions.marginClick.emitters)
      ) {
        diagnostics.push({
          path: 'interactions.marginClick.emitters',
          severity: 'error',
          message: 'interactions.marginClick.emitters must be an array.',
        });
        interactionsValid = false;
      }
      const resolved = interactionsValid ? resolveInteractionSpec(spec.interactions) : null;
      if (resolved) {
        const clickList = Array.isArray(resolved.click) ? resolved.click : undefined;
        const marginList = Array.isArray(resolved.marginClick?.emitters)
          ? resolved.marginClick.emitters
          : undefined;
        if ((clickList?.length ?? 0) > MAX_EMITTER_GROUPS) {
          diagnostics.push({
            path: 'interactions.click',
            severity: 'warning',
            message: `Truncated click emitters to the maximum ${MAX_EMITTER_GROUPS} groups.`,
          });
        }
        interactions = {
          ...resolved,
          ...(clickList ? { click: clickList.slice(0, MAX_EMITTER_GROUPS) } : {}),
          ...(resolved.marginClick && marginList
            ? {
                marginClick: {
                  ...resolved.marginClick,
                  emitters: marginList.slice(0, MAX_EMITTER_GROUPS),
                },
              }
            : {}),
        };
      }
    } else {
      diagnostics.push({
        path: 'interactions',
        severity: 'error',
        message: 'interactions must be null, a preset name, or an object.',
      });
    }
  }

  // Merge built-in preset param specs with declared author params so preset-backed v2
  // specs (e.g. `LIVE_THEME_SPECS` or `backdrop: { use: 'digital-rain' }`) keep valid
  // `paramValues` without re-declaring every built-in preset parameter.
  const combinedParamSpecs: ThemeParamSpec[] = [...params];
  const seenParamKeys = new Set(params.map((p) => p.key));
  const addPresetSpecs = (specs: readonly ThemeParamSpec[]): void => {
    for (const ps of specs) {
      if (!seenParamKeys.has(ps.key)) {
        seenParamKeys.add(ps.key);
        combinedParamSpecs.push(ps);
      }
    }
  };
  if (backdrop?.use && PRESET_BACKDROP_IDS.has(backdrop.use)) {
    addPresetSpecs(
      getBackdropParamSpecs(backdrop.use as Parameters<typeof getBackdropParamSpecs>[0]),
    );
  }
  if (materialPresetId && Object.hasOwn(MATERIAL_PRESETS, materialPresetId)) {
    addPresetSpecs(
      getSurfaceParamSpecs(materialPresetId as Parameters<typeof getSurfaceParamSpecs>[0]),
    );
  }
  if (interactionPresetId && Object.hasOwn(EMITTER_PRESETS, interactionPresetId)) {
    addPresetSpecs(
      getClickParamSpecs(interactionPresetId as Parameters<typeof getClickParamSpecs>[0]),
    );
  }
  const validatedParamValues = validateEffectParams(spec.paramValues, combinedParamSpecs);
  const mergedResolvedParams: Record<string, string | number | boolean> = {
    ...presetDefaultMaterialParams(materialPresetId),
    ...presetDefaultEmitterParams(interactionPresetId),
    ...resolveEffectParams(combinedParamSpecs, validatedParamValues),
  };

  const baseSignals =
    material?.reactiveVars && Object.values(material.reactiveVars).includes('ptrAngle')
      ? { ...PRISM_DEFAULT_SIGNALS, ...(isRecord(spec.signals) ? spec.signals : {}) }
      : { ...(isRecord(spec.signals) ? spec.signals : {}) };
  const allSignals = Object.entries(baseSignals);
  if (allSignals.length > MAX_THEME_SIGNALS) {
    diagnostics.push({
      path: 'signals',
      severity: 'warning',
      message: `Truncated signals to the maximum ${MAX_THEME_SIGNALS} entries.`,
    });
  }
  const signals: Record<string, SignalSpec> = {};
  for (const [key, val] of allSignals.slice(0, MAX_THEME_SIGNALS)) {
    if (!SAFE_GLSL_IDENT_RE.test(key)) {
      diagnostics.push({
        path: `signals.${key}`,
        severity: 'error',
        message: `Invalid signal identifier "${key.slice(0, 24)}".`,
      });
      continue;
    }
    if (!isRecord(val)) {
      diagnostics.push({
        path: `signals.${key}`,
        severity: 'error',
        message: 'Signal definition must be an object.',
      });
      continue;
    }
    if (val.kind === 'expr') {
      if (typeof val.expr !== 'string') {
        diagnostics.push({
          path: `signals.${key}.expr`,
          severity: 'error',
          message: 'Expression signal requires a string expr.',
        });
        continue;
      }
      if (
        val.unit !== undefined &&
        (typeof val.unit !== 'string' || !ALLOWED_SIGNAL_UNITS.has(val.unit))
      ) {
        diagnostics.push({
          path: `signals.${key}.unit`,
          severity: 'error',
          message: `Unsupported signal unit "${String(val.unit).slice(0, 16)}".`,
        });
        continue;
      }
      signals[key] = val as SignalSpec;
    } else if (val.kind === 'curve') {
      if (
        typeof val.from !== 'string' ||
        !Array.isArray(val.stops) ||
        !val.stops.every(
          (stop) =>
            isRecord(stop) &&
            (typeof stop.at === 'number' || typeof stop.at === 'string') &&
            (typeof stop.value === 'number' || typeof stop.value === 'string'),
        )
      ) {
        diagnostics.push({
          path: `signals.${key}`,
          severity: 'error',
          message: 'Curve signal requires a source "from" and valid { at, value } stops.',
        });
        continue;
      }
      signals[key] = val as SignalSpec;
    } else {
      diagnostics.push({
        path: `signals.${key}.kind`,
        severity: 'error',
        message: `Unsupported signal kind "${String(val.kind)}".`,
      });
    }
  }

  const chrome = sanitizeChromeRibbon(spec.chrome, diagnostics);
  const { css, stripped } = sanitizeScopedCss(spec.css, diagnostics);
  const hasErrors = diagnostics.some((d) => d.severity === 'error');
  if (hasErrors) {
    return { ok: false, diagnostics, strippedCssRules: stripped };
  }

  // Build a normalized, sanitized spec so stripped CSS directives or malformed raw
  // arrays can never persist to storage or re-export cleanly.
  const {
    css: _rawCss,
    backdrop: _rawBackdrop,
    layout: _rawLayout,
    chrome: _rawChrome,
    params: _rawParams,
    paramValues: _rawParamValues,
    resources: _rawResources,
    ...baseSpecFields
  } = spec;
  const resourceCount = Object.keys(resources).length;
  const cleanSpec: ThemeSpec = {
    ...baseSpecFields,
    ...(layout ? { layout } : {}),
    ...(chrome ? { chrome } : {}),
    ...(params.length > 0 ? { params } : {}),
    ...(validatedParamValues ? { paramValues: validatedParamValues } : {}),
    ...(resourceCount > 0 ? { resources } : {}),
    ...(backdrop ? { backdrop } : {}),
    ...(css ? { css } : {}),
  };

  const hasSiteCss = Boolean(css?.sites && Object.keys(css.sites).length > 0);
  const hasCustomCss = Boolean(css?.global || hasSiteCss);
  const hasMaterial = Boolean(material && Object.keys(material).length > 0);
  const materialCssParams = collectMaterialParamValues(
    material,
    materialPresetId,
    mergedResolvedParams,
  );
  const capabilities: ThemeEngineCapabilities = {
    trust: computeTrustTier(usesWebgl, hasCustomCss),
    hasPalette: palette !== null,
    colorScheme: palette?.colorScheme ?? null,
    hasTypography: Boolean(typography),
    hasLayout: Boolean(layout),
    hasBackdrop: Boolean(backdrop && (backdrop.use || (backdrop.layers?.length ?? 0) > 0)),
    backdropLayerCount: backdrop?.layers?.length ?? 0,
    usesWebgl,
    usesMultiPass,
    usesResources: resourceCount > 0,
    resourceCount,
    hasMaterial,
    usesReactiveCss: Boolean(
      material?.reactiveVars && Object.keys(material.reactiveVars).length > 0,
    ),
    hasInteractions: Boolean(
      interactions &&
        ((interactions.click?.length ?? 0) > 0 ||
          interactions.cascadeBackdrop ||
          interactions.marginClick?.cascadeBackdrop ||
          (interactions.marginClick?.emitters?.length ?? 0) > 0),
    ),
    hasCustomCss,
    hasSiteCss,
    paramCount: params.length,
    minContrastRatio: palette
      ? Number(minTextContrast(palette.text, palette.background, palette.surface).toFixed(2))
      : null,
    fingerprint: stableHashHex(JSON.stringify(cleanSpec)),
    cssFingerprint: stableHashHex(
      JSON.stringify({
        palette,
        typography,
        layout,
        chrome,
        material,
        css,
        hasBackdrop: Boolean(backdrop && (backdrop.use || (backdrop.layers?.length ?? 0) > 0)),
        ...(materialCssParams ? { paramValues: materialCssParams } : {}),
      }),
    ),
    backdropFingerprint: stableHashHex(
      JSON.stringify({
        backdrop,
        resources,
        signals,
        params,
      }),
    ),
  };

  const compiled: CompiledTheme = {
    spec: cleanSpec,
    palette,
    ...(variants ? { paletteVariants: variants } : {}),
    ...(typography ? { typography } : {}),
    ...(layout ? { layout } : {}),
    ...(chrome ? { chrome } : {}),
    params,
    resolvedParams: mergedResolvedParams,
    signals,
    resources,
    backdrop,
    material,
    interactions,
    ...(css ? { css } : {}),
    capabilities,
  };
  COMPILED_SPEC_CACHE.set(spec, compiled);
  COMPILED_SPEC_CACHE.set(cleanSpec, compiled);
  return {
    ok: true,
    compiled,
    diagnostics,
    strippedCssRules: stripped,
  };
}

/**
 * Memoized lookup of a compiled `ThemeSpec` shared across document parsing,
 * capability analysis, and `resolveTheme` so identical spec objects compile once.
 */
export function resolveCompiledEngineSpec(spec: ThemeSpec | undefined): CompiledTheme | undefined {
  if (!spec) {
    return undefined;
  }
  const cached = COMPILED_SPEC_CACHE.get(spec);
  if (cached !== undefined) {
    return cached ?? undefined;
  }
  const compiled = compileThemeSpec(spec).compiled ?? null;
  COMPILED_SPEC_CACHE.set(spec, compiled);
  return compiled ?? undefined;
}

/** Parses an untrusted JSON string or object into a validated `CompiledTheme`. */
export function parseThemeSpec(input: string | unknown): ThemeCompileResult {
  let raw: unknown = input;
  if (typeof input === 'string') {
    if (exceedsMaxSpecBytes(input)) {
      return {
        ok: false,
        diagnostics: [
          {
            path: '$',
            severity: 'error',
            message: `Theme file exceeds the ${MAX_THEME_SPEC_BYTES / 1024} KB limit.`,
          },
        ],
        strippedCssRules: 0,
      };
    }
    try {
      raw = JSON.parse(input);
    } catch {
      return {
        ok: false,
        diagnostics: [{ path: '$', severity: 'error', message: 'Invalid JSON syntax.' }],
        strippedCssRules: 0,
      };
    }
  }
  if (!isRecord(raw)) {
    return {
      ok: false,
      diagnostics: [{ path: '$', severity: 'error', message: 'Theme root must be a JSON object.' }],
      strippedCssRules: 0,
    };
  }
  return compileThemeSpec(raw as unknown as ThemeSpec);
}

/** Serializes a `ThemeSpec` cleanly as formatted JSON. */
export function serializeThemeSpec(spec: ThemeSpec): string {
  return `${JSON.stringify(spec, null, 2)}\n`;
}
