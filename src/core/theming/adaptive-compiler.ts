// Layer 1 — Live Stylesheet & CSS Custom Property Compiler.
//
// Automatically discovers neutral/brand CSS custom properties (`--*`) and
// author `CSSStyleRule` paint declarations across `document.styleSheets`,
// `shadowRoot.styleSheets`, and `adoptedStyleSheets`, compiling paint-only
// overrides mapped to the active `ThemePalette`.
//
// Invariants enforced by construction:
// 1. Paint-only: NEVER emits geometry properties (`width`, `height`, `padding`,
//    `margin`, `border-width`, `position`, `display`, `overflow`) -> zero
//    layout drift.
// 2. Non-transparent only: NEVER paints a `background-color` that was
//    `transparent` (`alpha === 0`) -> zero transparent-overlay occlusion.
// 3. Injection-safe & Trusted-Types safe: validates custom property identifiers,
//    splits selectors only on top-level commas, rejects unbalanced brackets or
//    unquoted braces, and isolates `::` pseudo-element rules.

import type { OklchColor, PaintPropertyKind, RgbaColor } from './color';
import type { ThemeColorScheme, ThemePalette } from './types';
import { OWN_ATTR } from '../surface';
import {
  CANVAS_BG_CUTOFF_LIGHT,
  classifyBrandMatch,
  DEFAULT_NEUTRAL_MAX_CHROMA,
  hexToHslTriplet,
  hexWithAlpha,
  insetSurfaceColor,
  isCanvasTierNeutral,
  isNeutralColor,
  isSafeBoxShadowValue,
  mapBrandColorToPalette,
  mapHostNeutralToPalette,
  parseBrandColorsOklch,
  parseCssColor,
  remapBoxShadow,
  rgbToHex,
  rgbToOklch,
  sameRgbaApprox,
} from './color';
import { formatRootSelectors, withThemeLayerOrder, wrapThemeLayer } from './types';

/**
 * Weak-identity CSSOM fingerprint (`[sheetId, ruleCount, firstRuleId, lastRuleId, ...]`)
 * that detects stylesheet swaps, `insertRule()`, `deleteRule()`, and `replaceSync()`
 * without retaining strong references to `CSSStyleSheet` or `CSSRule` objects.
 */
export interface RootCssomSnapshot {
  readonly signature: readonly number[];
}

export interface AdaptiveCompileStats {
  readonly readableSheets: number;
  readonly crossOriginSkippedSheets: number;
  readonly adaptiveRulesGenerated: number;
  readonly ruleCapHit: boolean;
}

export interface AdaptiveCompilerOptions {
  /** Host site's native color scheme (`'dark' | 'light'`) measured prior to theming. */
  readonly hostScheme: ThemeColorScheme;
  /** Site root/theme selectors where host custom properties live (e.g. `[':root', '.__fb-dark-mode']`). */
  readonly rootSelectors?: readonly string[];
  /** Optional site brand hex colors (e.g. `['#1d9bf0']`) to remap to `palette.accent`. */
  readonly brandColors?: readonly string[];
  /** Selectors whose subtrees must never be recolored (video players, media viewers). */
  readonly mediaPreserveSelectors?: readonly string[];
  /** Optional extra style element IDs to skip (all `feed_sanity_*` IDs are always skipped). */
  readonly skipStyleIds?: ReadonlySet<string>;
  /** When true, canvas-tier backgrounds bind to `var(--fs-reveal-canvas, ...)` for live Studio backdrops. */
  readonly backdropActive?: boolean;
  /** Optional user typography stack compiled onto host rules that explicitly declare a non-icon `font-family`. */
  readonly fontFamily?: string;
  /** Optional callback receiving the accessible host CSSOM snapshot inspected for this root. */
  readonly onCssomSnapshot?: (snapshot: RootCssomSnapshot) => void;
  /** Optional callback receiving compilation telemetry for Diagnostics. */
  readonly onStats?: (stats: AdaptiveCompileStats) => void;
  /** Optional OKLCH chroma ceiling for classifying tinted host surface grays as neutral. */
  readonly neutralMaxChroma?: number;
}

const SAFE_CUSTOM_PROP = /^--[A-Za-z0-9_-]+$/;
const VAR_BG_HINT =
  /(?:^|[-_])(?:bg|background|surface|canvas|card|modal|sheet|popover|tray|wash|panel)(?:$|[-_])/i;
// Inset UI fills rendered on top of a card/panel surface (chat bubbles, reply quotes,
// comment boxes, pills, chips, inputs) must step off `palette.surface` so they never
// vanish into their parent container's identical surface color.
const VAR_NESTED_SURFACE_HINT =
  /(?:^|[-_])(?:bubble|pill|chip|reply|comment|input|badge)(?:$|[-_])/i;
const VAR_FG_HINT =
  /(?:^|[-_])(?:fg|foreground|text|content|ink|icon|label|heading|title|tone|spinner)(?:$|[-_])/i;
const VAR_BORDER_HINT =
  /(?:^|[-_])(?:border|divider|stroke|outline|hairline|separator|ring)(?:$|[-_])/i;
const VAR_BRAND_HINT = /(?:^|[-_])(?:brand|accent|primary[-_]?btn|link|blue)(?:$|[-_])/i;
const VAR_SKIP_HINT =
  /(?:^|[-_])(?:fs|feed[-_]?sanity|darkreader|danger|error|warn|success|green|red|yellow|gold|verified|shadow)(?:$|[-_])/i;
// Context-fixed tokens (media overlays, badges on color, always-white/black, static alpha scrims)
// form self-contained contrast pairs independent of page polarity and must not be half-inverted.
const VAR_CONTEXT_INVARIANT_HINT =
  /(?:^|[-_])(?:on[-_](?:media|color|dark|light|brand|accent|primary|image)|always|static|constant|black[-_]?alpha|white[-_]?alpha)(?:$|[-_])/i;
const FILTER_VAR_HINT = /(?:^|[-_])filter(?:$|[-_])/i;
const SAFE_FILTER_VALUE =
  /^(?:none|(?:(?:invert|sepia|saturate|hue-rotate|brightness|contrast|opacity|grayscale|blur)\(\s*[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:%|deg|rad|grad|turn|px)?\s*\)\s*)+)$/i;
const ICON_OR_MONO_FONT_RE =
  /\b(?:icon|icons|symbol|symbols|fontawesome|icomoon|octicon|glyph|mono|monospace|courier|consolas|menlo|fira\s*code|jetbrains)\b/i;

const TW_RING_OFFSET_COLOR_PROP = '--tw-ring-offset-color';
type TwShadowProp = '--tw-shadow' | '--tw-inset-shadow';
type TwShadowColorVar = '--tw-shadow-color' | '--tw-inset-shadow-color';

const PAINT_PROPERTIES: ReadonlyArray<{
  readonly prop: string;
  readonly kind: PaintPropertyKind;
}> = [
  { prop: 'background-color', kind: 'background' },
  { prop: 'color', kind: 'text' },
  { prop: 'border-color', kind: 'border' },
  { prop: 'border-top-color', kind: 'border' },
  { prop: 'border-right-color', kind: 'border' },
  { prop: 'border-bottom-color', kind: 'border' },
  { prop: 'border-left-color', kind: 'border' },
  { prop: 'outline-color', kind: 'border' },
  { prop: 'fill', kind: 'text' },
  { prop: 'stroke', kind: 'border' },
  // Tailwind v3/v4 paint custom properties used by canvas fade-out gradients
  // (e.g. "Show more" masks) and focus/avatar/popup rings.
  { prop: '--tw-gradient-from', kind: 'background' },
  { prop: '--tw-gradient-via', kind: 'background' },
  { prop: '--tw-gradient-to', kind: 'background' },
  { prop: '--tw-ring-color', kind: 'border' },
  { prop: '--tw-inset-ring-color', kind: 'border' },
  { prop: TW_RING_OFFSET_COLOR_PROP, kind: 'background' },
];

const TW_SHADOW_COLOR_VAR_FOR_PROP: Readonly<Record<TwShadowProp, TwShadowColorVar>> = {
  '--tw-shadow': '--tw-shadow-color',
  '--tw-inset-shadow': '--tw-inset-shadow-color',
};
const TW_SHADOW_RESET_RE = /^(?:none|initial|revert|unset|0\s+0(?:\s+#0{3,8}|\s+transparent)?)$/i;
const TW_RING_OFFSET_ZERO_OR_KEYWORD_RE = /^(?:0(?:\.0+)?[a-z%]*|none|initial|revert|unset)$/i;
const SIMPLE_VAR_REF_RE = /^var\(\s*(--[A-Za-z0-9_-]+)\s*\)$/;
const PROPERTY_TW_RING_OFFSET_RE = /^@property\s+--tw-ring-offset-color\b/i;
const PROPERTY_INITIAL_VALUE_RE = /initial-value\s*:\s*([^;}]+)/i;
const LEGACY_PSEUDO_ELEMENT_STANDALONE_RE = /^:(?:before|after|first-line|first-letter)$/i;

const cutoutBgVar = (bg: string): string => `var(--fs-cutout-bg, ${bg})`;
const surfaceBgVar = (bg: string): string => `var(--fs-surface-bg, ${bg})`;

const GRADIENT_STOP_PROPS = new Set([
  '--tw-gradient-from',
  '--tw-gradient-via',
  '--tw-gradient-to',
]);

const PAINT_PROPERTY_MAP = new Map<string, PaintPropertyKind>(
  PAINT_PROPERTIES.map(({ prop, kind }) => [prop, kind]),
);

const SHORTHAND_VAR_USAGE_PROPS: ReadonlyArray<readonly [string, PaintPropertyKind]> = [
  ['background', 'background'],
  ['border', 'border'],
  ['border-top', 'border'],
  ['border-right', 'border'],
  ['border-bottom', 'border'],
  ['border-left', 'border'],
  ['outline', 'border'],
];

const SHORTHAND_VAR_USAGE_MAP = new Map<string, PaintPropertyKind>(SHORTHAND_VAR_USAGE_PROPS);

/**
 * Maps paint longhands to their owning CSS shorthands for CSS Variables Level 1 §3
 * pending-substitution values (where real browsers enumerate the expanded longhand in
 * `style.item(i)` with `getPropertyValue(longhand) === ""` while the `var(...)` string
 * lives on `getPropertyValue(shorthand)`).
 */
const PENDING_SHORTHANDS_FOR_LONGHAND: Readonly<Record<string, readonly string[]>> = {
  'background-color': ['background'],
  'border-top-color': ['border-top', 'border-color', 'border'],
  'border-right-color': ['border-right', 'border-color', 'border'],
  'border-bottom-color': ['border-bottom', 'border-color', 'border'],
  'border-left-color': ['border-left', 'border-color', 'border'],
  'outline-color': ['outline'],
};

const VAR_REF_RE = /var\(\s*(--[A-Za-z0-9_-]+)/g;

// Match media element type selectors (`video.player`, `div > img`, `canvas`) without
// falsely matching class names like `.canvas-shell` or `.video-feed`.
const MEDIA_SELECTOR_HINT =
  /(?:^|[\s>+~(,])(?:video|img|picture|canvas|iframe)(?=$|[\s.#[:>+~),])/i;
const PURE_ROOT_SELECTOR =
  /^(?:(?::root)+|:host(?:\([^)]*\))?|(?:html|body)(?:\.[A-Za-z0-9_-]+|\[[^\]]+\])*|\[data-theme(?:=[^\]]+)?\])$/i;
const HOST_PSEUDO_HINT = /:host(?:-context)?\b/i;
// High enough to scan monolithic SPA stylesheets (e.g. YouTube's ~20k-rule bundle where
// `[dark]`/`[light]` token tables and logo wordmark rules live past rule 12,500) while still
// bounding pathological sheets; extractions are cached per `CSSStyleSheet` in `sheetCache`.
const MAX_RULES_PER_ROOT = 40_000;
const FONT_EXCLUDE_CLAUSE = `:not(:where([${OWN_ATTR}], [${OWN_ATTR}] *, code, pre, kbd, samp, svg *))`;

interface ParsedPaintDecl {
  readonly prop: string;
  readonly kind: PaintPropertyKind;
  readonly color: RgbaColor;
  readonly oklch: OklchColor;
}

type TripletFormat = 'rgb-triplet' | 'hsl-triplet';

interface ParsedRootVar {
  readonly name: string;
  readonly color: RgbaColor;
  readonly oklch: OklchColor;
  /** Optional bare triplet format (`R, G, B` or `H S% L%`) preserved when re-emitting. */
  readonly tripletFormat?: TripletFormat;
  /** Optional polarity scope when declared exclusively on a dark/dim or light root selector. */
  readonly scheme?: ThemeColorScheme;
}

const BARE_RGB_TRIPLET_RE = /^\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*$/;
const BARE_HSL_TRIPLET_RE =
  /^\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:deg|grad|rad|turn)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%\s*$/i;

function parseBareColorTriplet(
  propName: string,
  rawVal: string,
): { readonly color: RgbaColor; readonly format: TripletFormat } | null {
  // Only interpret bare numeric triplets as colors on color-hinted custom properties
  // (e.g. `--ig-primary-background`, `--color-text`) so spacing/z-index tokens are never touched.
  if (
    !VAR_BG_HINT.test(propName) &&
    !VAR_FG_HINT.test(propName) &&
    !VAR_BORDER_HINT.test(propName) &&
    !VAR_BRAND_HINT.test(propName) &&
    !/(?:^|[-_])color(?:$|[-_])/i.test(propName)
  ) {
    return null;
  }
  const rgbMatch = BARE_RGB_TRIPLET_RE.exec(rawVal);
  if (rgbMatch) {
    const color = parseCssColor(`rgb(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]})`);
    return color ? { color, format: 'rgb-triplet' } : null;
  }
  const hslMatch = BARE_HSL_TRIPLET_RE.exec(rawVal);
  if (hslMatch) {
    const color = parseCssColor(`hsl(${hslMatch[1]} ${hslMatch[2]}% ${hslMatch[3]}%)`);
    return color ? { color, format: 'hsl-triplet' } : null;
  }
  return null;
}

function formatMappedVarValue(mapped: string, tripletFormat?: TripletFormat): string {
  if (!tripletFormat) {
    return mapped;
  }
  const parsed = parseCssColor(mapped);
  if (!parsed) {
    return mapped;
  }
  return tripletFormat === 'rgb-triplet'
    ? `${parsed.r}, ${parsed.g}, ${parsed.b}`
    : hexToHslTriplet(rgbToHex(parsed.r, parsed.g, parsed.b));
}

interface ParsedRootFilterVar {
  readonly name: string;
  readonly value: string;
  readonly scheme?: ThemeColorScheme;
}

interface TwShadowDecl {
  readonly prop: TwShadowProp;
  readonly colorVar: TwShadowColorVar;
  readonly raw: string;
}

interface ParsedStyleEntry {
  readonly groupableRaw: readonly string[];
  readonly isolated: readonly string[];
  readonly paint: readonly ParsedPaintDecl[];
  readonly boxShadow?: string;
  readonly twShadows?: readonly TwShadowDecl[];
  readonly needsRingOffsetColor?: boolean;
  readonly hasNonIconFont: boolean;
}

interface ColorSample {
  readonly color: RgbaColor;
  readonly oklch: OklchColor;
}

type VarRoleCounts = Record<PaintPropertyKind, number>;

interface RawSheetExtraction {
  readonly ruleCount: number;
  readonly inspectedCount: number;
  readonly firstRule: CSSRule | undefined;
  readonly lastRule: CSSRule | undefined;
  readonly rootSelectorsKey: string;
  readonly mediaConds: ReadonlyArray<readonly [string, boolean]>;
  readonly rootVars: readonly ParsedRootVar[];
  readonly rootFilterVars: readonly ParsedRootFilterVar[];
  readonly varRoleCounts: ReadonlyMap<string, VarRoleCounts>;
  readonly entries: readonly ParsedStyleEntry[];
  readonly hasNeutralTwRingOffsetProperty: boolean;
}

/** Per-stylesheet parsed extraction cache so lazy-loading one `<style>` never re-parses existing sheets. */
const sheetCache = new WeakMap<CSSStyleSheet, RawSheetExtraction>();

/** True when `el` is Feed Sanity's own stylesheet or a third-party Dark Reader stylesheet that Layer 1 must ignore. */
export function isIgnoredStyleElement(el: Element, skipIds?: ReadonlySet<string>): boolean {
  if (el.hasAttribute(OWN_ATTR) || el.classList.contains('darkreader')) {
    return true;
  }
  return el.id !== '' && (el.id.startsWith('feed_sanity_') || Boolean(skipIds?.has(el.id)));
}

function isIgnoredStyleSheet(
  sheet: CSSStyleSheet,
  skipIds: ReadonlySet<string> | undefined,
): boolean {
  const owner = sheet.ownerNode;
  // Use `nodeType` instead of `instanceof Element` so same-origin iframe `<style>`
  // elements created in another realm are still recognized and skipped.
  if (!owner || owner.nodeType !== Node.ELEMENT_NODE) {
    return false;
  }
  return isIgnoredStyleElement(owner as Element, skipIds);
}

function collectIgnoredSheets(
  root: Document | ShadowRoot,
  skipIds: ReadonlySet<string> | undefined,
): Set<CSSStyleSheet> {
  const ignored = new Set<CSSStyleSheet>();
  for (const styleEl of root.querySelectorAll('style')) {
    if (isIgnoredStyleElement(styleEl, skipIds)) {
      const sheet = (styleEl as HTMLStyleElement).sheet;
      if (sheet) {
        ignored.add(sheet);
      }
    }
  }
  return ignored;
}

function collectStyleSheets(
  root: Document | ShadowRoot,
  skipIds: ReadonlySet<string> | undefined,
): CSSStyleSheet[] {
  const seen = new Set<CSSStyleSheet>();
  let ignoredSheets: Set<CSSStyleSheet> | undefined;
  const add = (sheet: CSSStyleSheet | null | undefined, checkIgnoredFallback: boolean): void => {
    if (!sheet || seen.has(sheet) || isIgnoredStyleSheet(sheet, skipIds)) {
      return;
    }
    // Only fall back to scanning `<style>` elements for `root.styleSheets` entries
    // whose `ownerNode` is absent (`adoptedStyleSheets` always have `ownerNode === null`
    // and Feed Sanity never adopts sheets into host roots).
    if (checkIgnoredFallback && !sheet.ownerNode) {
      ignoredSheets ??= collectIgnoredSheets(root, skipIds);
      if (ignoredSheets.has(sheet)) {
        return;
      }
    }
    seen.add(sheet);
  };
  const styleSheets = root.styleSheets;
  const styleSheetCount = styleSheets?.length ?? 0;
  if (styleSheets && styleSheetCount > 0) {
    for (let i = 0; i < styleSheetCount; i++) {
      add(styleSheets[i], true);
    }
  } else {
    // Fallback for DOM implementations where `shadowRoot.styleSheets` or detached `doc.styleSheets` is unpopulated.
    for (const styleEl of root.querySelectorAll('style')) {
      if (!isIgnoredStyleElement(styleEl, skipIds)) {
        add((styleEl as HTMLStyleElement).sheet, false);
      }
    }
  }
  if ('adoptedStyleSheets' in root && Array.isArray(root.adoptedStyleSheets)) {
    for (const sheet of root.adoptedStyleSheets) {
      add(sheet, false);
    }
  }
  return [...seen];
}

let nextCssomObjectId = 1;
const cssomObjectIds = new WeakMap<object, number>();

function cssomIdOf(obj: object | undefined): number {
  if (!obj) {
    return 0;
  }
  let id = cssomObjectIds.get(obj);
  if (id === undefined) {
    id = nextCssomObjectId++;
    cssomObjectIds.set(obj, id);
  }
  return id;
}

function recordCssomSheet(
  signature: number[],
  sheet: CSSStyleSheet,
  rules: CSSRuleList | null,
): void {
  signature.push(
    cssomIdOf(sheet),
    sheet.disabled ? 1 : 0,
    rules ? rules.length : -1,
    rules ? cssomIdOf(rules[0]) : 0,
    rules ? cssomIdOf(lastRuleOf(rules)) : 0,
  );
}

/**
 * Captures a lightweight, non-retaining CSSOM fingerprint across non-own
 * stylesheets in `root` (`styleSheets` + `adoptedStyleSheets`) so callers can
 * detect runtime `insertRule()`, `deleteRule()`, `replaceSync()`, `disabled`
 * flips, and `adoptedStyleSheets` swaps in both light DOM and open Shadow Roots.
 */
export function captureCssomSnapshot(
  root: Document | ShadowRoot,
  skipIds?: ReadonlySet<string>,
): RootCssomSnapshot {
  const signature: number[] = [];
  for (const sheet of collectStyleSheets(root, skipIds)) {
    let rules: CSSRuleList | null = null;
    try {
      rules = sheet.cssRules;
    } catch {
      // Cross-origin stylesheet: identity and disabled state still detect swaps/toggles.
    }
    recordCssomSheet(signature, sheet, rules);
  }
  return { signature };
}

/** True when two `RootCssomSnapshot`s represent identical CSSOM stylesheet state. */
export function sameCssomSnapshot(a: RootCssomSnapshot, b: RootCssomSnapshot): boolean {
  if (a.signature.length !== b.signature.length) {
    return false;
  }
  for (let i = 0; i < a.signature.length; i++) {
    if (a.signature[i] !== b.signature[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Splits a CSS selector list strictly on top-level commas (outside `(...)`,
 * `[...]`, and `'...'`/`"..."` strings), rejecting any selector containing
 * unbalanced brackets/quotes or unquoted `{`/`}` characters.
 */
export function splitSelectorList(selector: string): string[] {
  const parts: string[] = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let start = 0;

  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i] ?? '';
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      parenDepth--;
      if (parenDepth < 0) {
        return [];
      }
    } else if (ch === '[') {
      bracketDepth++;
    } else if (ch === ']') {
      bracketDepth--;
      if (bracketDepth < 0) {
        return [];
      }
    } else if (ch === '{' || ch === '}') {
      // Reject unquoted braces so untrusted CSS can never break out of a rule block.
      return [];
    } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      const part = selector.slice(start, i).trim();
      if (part) {
        parts.push(part);
      }
      start = i + 1;
    }
  }

  if (parenDepth !== 0 || bracketDepth !== 0 || quote !== null || escaped) {
    return [];
  }
  const tail = selector.slice(start).trim();
  if (tail) {
    parts.push(tail);
  }
  return parts;
}

function pickDominantUsageRole(
  name: string,
  roleCountMaps: readonly ReadonlyMap<string, VarRoleCounts>[],
): PaintPropertyKind | null {
  let background = 0;
  let text = 0;
  let border = 0;
  for (const map of roleCountMaps) {
    const counts = map.get(name);
    if (counts) {
      background += counts.background;
      text += counts.text;
      border += counts.border;
    }
  }
  if (text === 0 && background === 0 && border === 0) {
    return null;
  }
  if (text >= background && text >= border) {
    return 'text';
  }
  return background >= border ? 'background' : 'border';
}

interface CompilePaletteContext {
  readonly hostScheme: ThemeColorScheme;
  readonly palette: ThemePalette;
  readonly brandOklch: readonly OklchColor[];
  readonly backdropActive: boolean;
  readonly neutralMaxChroma: number;
  insetSurface?: string;
}

function withOptionalAlpha(hex: string, alpha: number): string {
  return alpha < 0.99 ? hexWithAlpha(hex, alpha) : hex;
}

function mapInvertedNeutralRole(
  color: RgbaColor,
  oklch: OklchColor,
  opposite: ColorSample | undefined,
  role: PaintPropertyKind,
  ctx: CompilePaletteContext,
): string | null {
  if (
    !opposite ||
    color.a < 0.5 ||
    !isNeutralColor(opposite.color, ctx.neutralMaxChroma, opposite.oklch)
  ) {
    return null;
  }
  const hostT = ctx.hostScheme === 'dark' ? oklch.L : 1 - oklch.L;
  const oppositeT = ctx.hostScheme === 'dark' ? opposite.oklch.L : 1 - opposite.oklch.L;
  if (role === 'text' && hostT <= 0.3 && oppositeT >= 0.72) {
    return withOptionalAlpha(ctx.palette.background, color.a);
  }
  if (role === 'background' && hostT >= 0.72 && oppositeT <= 0.3) {
    return withOptionalAlpha(ctx.palette.text, color.a);
  }
  return null;
}

function classifyCustomProperty(
  name: string,
  color: RgbaColor,
  oklch: OklchColor,
  isPolarityInvariant: boolean,
  opposite: ColorSample | undefined,
  roleCountMaps: readonly ReadonlyMap<string, VarRoleCounts>[],
  ctx: CompilePaletteContext,
): string | null {
  const { hostScheme, palette, brandOklch, neutralMaxChroma } = ctx;
  const brandMatch = classifyBrandMatch(color, brandOklch, oklch, hostScheme);
  if (brandMatch) {
    return mapBrandColorToPalette(color, brandMatch, palette);
  }
  if (isPolarityInvariant || VAR_CONTEXT_INVARIANT_HINT.test(name)) {
    return null;
  }
  if (!isNeutralColor(color, neutralMaxChroma, oklch)) {
    return null;
  }
  // Check foreground & background roles BEFORE border so compound tokens like
  // `--progress-ring-neutral-foreground` / `--progress-ring-neutral-background`
  // classify accurately rather than matching `ring` as a border token.
  if (VAR_FG_HINT.test(name)) {
    return mapHostNeutralToPalette(color, hostScheme, 'text', palette, oklch);
  }
  if (VAR_BG_HINT.test(name)) {
    const mapped = mapHostNeutralToPalette(color, hostScheme, 'background', palette, oklch);
    if (
      mapped &&
      color.a >= 0.35 &&
      (mapped === withOptionalAlpha(palette.surface, color.a) ||
        mapped === withOptionalAlpha(palette.surfaceAlt, color.a)) &&
      VAR_NESTED_SURFACE_HINT.test(name)
    ) {
      ctx.insetSurface ??= insetSurfaceColor(palette);
      return withOptionalAlpha(ctx.insetSurface, color.a);
    }
    return mapped;
  }
  if (VAR_BORDER_HINT.test(name)) {
    return mapHostNeutralToPalette(color, hostScheme, 'border', palette, oklch);
  }
  if (VAR_BRAND_HINT.test(name)) {
    return withOptionalAlpha(palette.accent, color.a);
  }
  // Fallback for opaque/hashed polarity-sensitive custom properties (e.g. YouTube `--t<hex>`,
  // Closure/StyleX minified tokens) using observed paint-property usage across stylesheets.
  if (!opposite) {
    return null;
  }
  const inferredRole = pickDominantUsageRole(name, roleCountMaps);
  if (!inferredRole) {
    return null;
  }
  return (
    mapHostNeutralToPalette(color, hostScheme, inferredRole, palette, oklch) ??
    mapInvertedNeutralRole(color, oklch, opposite, inferredRole, ctx)
  );
}

function matchesExtraRootSelector(clean: string, extraRootSelectors: ReadonlySet<string>): boolean {
  if (extraRootSelectors.size === 0) {
    return false;
  }
  if (extraRootSelectors.has(clean)) {
    return true;
  }
  // Support compound `:root` forms (e.g. `.__fb-dark-mode:root` or `:root.theme-dark`) generically.
  if (clean.endsWith(':root')) {
    return extraRootSelectors.has(clean.slice(0, -5));
  }
  if (clean.startsWith(':root')) {
    return extraRootSelectors.has(clean.slice(5));
  }
  return false;
}

function shouldSkipSelector(selector: string, extraRootSelectors: ReadonlySet<string>): boolean {
  const trimmed = selector.trim();
  if (!trimmed || trimmed.includes(OWN_ATTR) || trimmed.includes('feed-sanity')) {
    return true;
  }
  return (
    trimmed === '*' ||
    trimmed.startsWith('::') ||
    LEGACY_PSEUDO_ELEMENT_STANDALONE_RE.test(trimmed) ||
    PURE_ROOT_SELECTOR.test(trimmed) ||
    matchesExtraRootSelector(trimmed, extraRootSelectors) ||
    MEDIA_SELECTOR_HINT.test(trimmed)
  );
}

interface PartitionedSelectors {
  readonly groupableRaw: readonly string[];
  readonly isolated: readonly string[];
}

/**
 * Injects `excludeClause` directly before the first top-level `::` pseudo-element
 * so isolated pseudo-element rules (`::before`, `::after`, `::placeholder`, etc.)
 * never paint over Feed Sanity's own UI or preserved media subtrees. Leaves `:host`
 * rules untouched per CSS Scoping Level 1.
 */
export function injectExcludeBeforePseudo(selector: string, excludeClause: string): string {
  if (HOST_PSEUDO_HINT.test(selector)) {
    return selector;
  }
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: string | null = null;
  for (let i = 0; i < selector.length - 1; i++) {
    const ch = selector[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === '[') {
      bracketDepth++;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (parenDepth === 0 && bracketDepth === 0 && ch === ':' && selector[i + 1] === ':') {
      const prefix = selector.slice(0, i);
      const pseudo = selector.slice(i);
      if (!prefix) {
        return selector;
      }
      const needsUniversal = /[\s>+~]$/.test(prefix);
      return `${prefix}${needsUniversal ? '*' : ''}${excludeClause}${pseudo}`;
    }
  }
  return selector;
}

function partitionSelectors(
  selector: string,
  extraRootSelectors: ReadonlySet<string>,
): PartitionedSelectors {
  const groupableRaw: string[] = [];
  const isolated: string[] = [];
  for (const clean of splitSelectorList(selector)) {
    if (shouldSkipSelector(clean, extraRootSelectors)) {
      continue;
    }
    // Keep pseudo-elements (`::before`, `::-moz-placeholder`, etc.) in isolated single
    // rules so an unsupported cross-browser vendor pseudo-element never invalidates a
    // grouped rule bucket, and never wrap `:host` in compound `:not(...)` clauses.
    if (clean.includes('::') || HOST_PSEUDO_HINT.test(clean)) {
      isolated.push(clean);
      continue;
    }
    // Inside `@layer fs-adaptive`, Layer 1 already sits strictly below `fs-mapping`,
    // `fs-reveal`, `fs-finish`, `fs-healer`, and `fs-user` — no `:where(...)` wrapping
    // needed, preserving Blink/Gecko O(1) class/attribute RuleSet bucketing!
    groupableRaw.push(clean);
  }
  return { groupableRaw, isolated };
}

interface MappedPaintDecl {
  readonly css: string;
  readonly isBrand: boolean;
}

function mapPaintProperty(
  { prop, kind, color, oklch }: ParsedPaintDecl,
  ctx: CompilePaletteContext,
): MappedPaintDecl | null {
  const { hostScheme, palette, brandOklch, backdropActive, neutralMaxChroma } = ctx;
  const brandMatch = classifyBrandMatch(color, brandOklch, oklch, hostScheme);
  if (brandMatch) {
    const mapped = mapBrandColorToPalette(color, brandMatch, palette);
    return { css: `${prop}: ${mapped} !important;`, isBrand: true };
  }
  if (isNeutralColor(color, neutralMaxChroma, oklch)) {
    if (
      prop === TW_RING_OFFSET_COLOR_PROP &&
      color.a >= 0.99 &&
      (oklch.L >= 1 - CANVAS_BG_CUTOFF_LIGHT || oklch.L <= CANVAS_BG_CUTOFF_LIGHT)
    ) {
      // Pure `#fff`/`#000` default ring-offset colors (e.g. `@tailwindcss/forms`
      // `[type="checkbox"]:focus { --tw-ring-offset-color: #fff; }`) act as canvas
      // cutout gaps regardless of host polarity.
      return { css: `${prop}: ${cutoutBgVar(palette.background)} !important;`, isBrand: false };
    }
    let mapped = mapHostNeutralToPalette(color, hostScheme, kind, palette, oklch);
    if (prop === TW_RING_OFFSET_COLOR_PROP && color.a >= 0.99 && mapped === palette.background) {
      mapped = cutoutBgVar(palette.background);
    } else if (
      backdropActive &&
      kind === 'background' &&
      color.a >= 0.99 &&
      mapped === palette.background
    ) {
      // When a Studio backdrop is active, bind opaque canvas-tier backgrounds to
      // `--fs-reveal-canvas` so outer shell wrappers turn transparent automatically
      // while reading columns, cards, and popups re-bind `--fs-reveal-canvas` cleanly.
      mapped = `var(--fs-reveal-canvas, ${palette.background})`;
    } else if (
      prop === 'background-color' &&
      color.a >= 0.99 &&
      mapped === palette.surface &&
      !isCanvasTierNeutral(color, oklch, hostScheme, neutralMaxChroma)
    ) {
      // Bind opaque surface-tier backgrounds to `--fs-surface-bg` so host hover/selection
      // rows and nested cards inside elevated popups (`palette.surface`) step up in
      // contrast instead of collapsing onto their parent popup's identical fill.
      // Exclude canvas-tier host neutrals so flat themes (`background === surface`) never
      // turn resting canvas wrappers inside popups into hovered/elevated fills.
      mapped = surfaceBgVar(palette.surface);
    }
    return mapped ? { css: `${prop}: ${mapped} !important;`, isBrand: false } : null;
  }
  return null;
}

const LITERAL_SHADOW_COLOR_HINT_RE = /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|okl(?:ch|ab))\(/i;

/**
 * Unwraps Tailwind v4 `var(--tw-shadow-color, <fallback>)` / `var(--tw-inset-shadow-color, <fallback>)`
 * wrappers (including nested root color refs like `var(--color-white)` or `var(--color-gray-900)`)
 * using balanced parenthesis scanning so `remapBoxShadow` can statically classify the resolved shadow.
 */
function unwrapTwShadowColorVars(
  raw: string,
  colorVar: TwShadowColorVar,
  resolveRootColor: (varName: string) => string | null,
): {
  readonly resolved: string;
  readonly colorVarSlots: number;
  readonly allFromColorVar: boolean;
} | null {
  if (!raw.includes('var(')) {
    return { resolved: raw, colorVarSlots: 0, allFromColorVar: false };
  }
  let out = '';
  let colorVarSlots = 0;
  let allFromColorVar = true;
  let i = 0;

  while (i < raw.length) {
    const varIdx = raw.indexOf('var(', i);
    if (varIdx === -1) {
      const tail = raw.slice(i);
      if (LITERAL_SHADOW_COLOR_HINT_RE.test(tail)) {
        allFromColorVar = false;
      }
      out += tail;
      break;
    }
    const prefix = raw.slice(i, varIdx);
    if (LITERAL_SHADOW_COLOR_HINT_RE.test(prefix)) {
      allFromColorVar = false;
    }
    out += prefix;
    let depth = 1;
    let j = varIdx + 4;
    let commaIdx = -1;
    while (j < raw.length && depth > 0) {
      const ch = raw[j];
      if (ch === '(') {
        depth++;
      } else if (ch === ')') {
        depth--;
      } else if (ch === ',' && depth === 1 && commaIdx === -1) {
        commaIdx = j;
      }
      j++;
    }
    if (depth !== 0) {
      return null;
    }
    if (commaIdx === -1) {
      const resolved = resolveRootColor(raw.slice(varIdx + 4, j - 1).trim());
      if (!resolved) {
        return null;
      }
      allFromColorVar = false;
      out += resolved;
    } else {
      const targetVar = raw.slice(varIdx + 4, commaIdx).trim();
      const fallback = raw.slice(commaIdx + 1, j - 1).trim();
      if (targetVar !== colorVar || !fallback) {
        return null;
      }
      let resolvedFallback = fallback;
      if (fallback.includes('var(')) {
        const nestedRef = SIMPLE_VAR_REF_RE.exec(fallback);
        const resolved = nestedRef?.[1] ? resolveRootColor(nestedRef[1]) : null;
        if (!resolved) {
          return null;
        }
        resolvedFallback = resolved;
      }
      const parsedFallback = parseCssColor(resolvedFallback);
      if (!parsedFallback || parsedFallback.a <= 0.005) {
        // Transparent or keyword fallbacks (`#0000`, `transparent`, `currentColor`) must not
        // be turned opaque via `--tw-shadow-color`.
        allFromColorVar = false;
      } else {
        colorVarSlots++;
      }
      out += resolvedFallback;
    }
    i = j;
  }

  return { resolved: out, colorVarSlots, allFromColorVar };
}

function compileTwShadowDecl(
  twShadow: TwShadowDecl,
  resolveRootColor: (varName: string) => string | null,
  ctx: CompilePaletteContext,
): MappedPaintDecl | null {
  const unwrapped = unwrapTwShadowColorVars(twShadow.raw, twShadow.colorVar, resolveRootColor);
  if (!unwrapped) {
    return null;
  }
  const remapped = remapBoxShadow(
    unwrapped.resolved,
    ctx.hostScheme,
    ctx.brandOklch,
    ctx.palette,
    ctx.neutralMaxChroma,
  );
  if (!remapped) {
    return null;
  }
  // Prefer overriding `--tw-shadow-color` (leaving `--tw-shadow` intact) when every visible
  // layer comes strictly from `var(--tw-shadow-color, <visible>)` and maps to one uniform color,
  // so focus utilities like `focus:shadow-none` (`--tw-shadow: 0 0 #0000`) work natively with zero flash.
  if (
    unwrapped.allFromColorVar &&
    unwrapped.colorVarSlots > 0 &&
    remapped.uniformColor &&
    remapped.mappedCount === unwrapped.colorVarSlots
  ) {
    const colorVal =
      remapped.uniformColor === ctx.palette.background
        ? cutoutBgVar(ctx.palette.background)
        : remapped.uniformColor;
    return { css: `${twShadow.colorVar}: ${colorVal} !important;`, isBrand: remapped.hasBrand };
  }
  return { css: `${twShadow.prop}: ${remapped.css} !important;`, isBrand: remapped.hasBrand };
}

function isNeutralTwRingOffsetPropertyRule(rule: CSSRule): boolean {
  // Per CSSOM, CSSPropertyRule has `type === 0`; checking type first avoids serializing
  // `@font-face`, `@import`, `@keyframes`, and other legacy at-rules via `rule.cssText`.
  if (rule.type !== 0) {
    return false;
  }
  const propRule = rule as { readonly name?: string; readonly initialValue?: string };
  let initialVal: string | undefined;
  if (propRule.name === undefined) {
    const cssText = rule.cssText;
    if (typeof cssText !== 'string' || !PROPERTY_TW_RING_OFFSET_RE.test(cssText)) {
      return false;
    }
    initialVal = PROPERTY_INITIAL_VALUE_RE.exec(cssText)?.[1];
  } else {
    if (propRule.name !== TW_RING_OFFSET_COLOR_PROP) {
      return false;
    }
    initialVal = propRule.initialValue;
  }
  if (!initialVal) {
    return false;
  }
  const parsed = parseCssColor(initialVal.trim());
  return Boolean(parsed && parsed.a > 0.005 && isNeutralColor(parsed));
}

const BORDER_GEOMETRY_FOR_COLOR: Readonly<Record<string, readonly [string, string]>> = {
  'border-color': ['border-width', 'border-style'],
  'border-top-color': ['border-top-width', 'border-top-style'],
  'border-right-color': ['border-right-width', 'border-right-style'],
  'border-bottom-color': ['border-bottom-width', 'border-bottom-style'],
  'border-left-color': ['border-left-width', 'border-left-style'],
  'outline-color': ['outline-width', 'outline-style'],
};

const ALL_ZERO_LENGTHS_RE = /^0(?:\.0+)?[a-z%]*(?:\s+0(?:\.0+)?[a-z%]*)*$/i;
const ALL_NONE_STYLE_RE = /^(?:none|hidden)(?:\s+(?:none|hidden))*$/i;

function isZeroOrNoneBorder(style: CSSStyleDeclaration, prop: string): boolean {
  if (style.length <= 1) {
    return false;
  }
  const pair = BORDER_GEOMETRY_FOR_COLOR[prop];
  if (!pair) {
    return false;
  }
  const [widthProp, styleProp] = pair;
  const widthVal = style.getPropertyValue(widthProp).trim();
  if (widthVal && ALL_ZERO_LENGTHS_RE.test(widthVal)) {
    return true;
  }
  const styleVal = style.getPropertyValue(styleProp).trim();
  return styleVal !== '' && ALL_NONE_STYLE_RE.test(styleVal);
}

function extractParsedPaintAndFont(
  style: CSSStyleDeclaration,
  selector: string,
  varRoleCounts: Map<string, VarRoleCounts>,
): {
  readonly paint: ParsedPaintDecl[];
  readonly boxShadow?: string;
  readonly twShadows?: readonly TwShadowDecl[];
  readonly needsRingOffsetColor: boolean;
  readonly hasNonIconFont: boolean;
} {
  const paint: ParsedPaintDecl[] = [];
  let twShadows: TwShadowDecl[] | undefined;
  let rawFont = '';
  let rawShadow = '';
  let rawRingOffsetShadow = '';
  let rawRingOffsetWidth = '';
  let hasExplicitRingOffsetColor = false;
  let firstVar: string | undefined;
  let firstRole: PaintPropertyKind | undefined;
  let seenVars: Set<string> | undefined;

  const recordVarRefs = (raw: string, role: PaintPropertyKind): void => {
    VAR_REF_RE.lastIndex = 0;
    for (let match = VAR_REF_RE.exec(raw); match !== null; match = VAR_REF_RE.exec(raw)) {
      const varName = match[1];
      if (!varName) {
        continue;
      }
      if (firstVar === undefined) {
        firstVar = varName;
        firstRole = role;
      } else if (varName === firstVar && role === firstRole) {
        continue;
      } else {
        if (!seenVars) {
          seenVars = new Set([`${firstVar}\0${firstRole}`]);
        }
        const key = `${varName}\0${role}`;
        if (seenVars.has(key)) {
          continue;
        }
        seenVars.add(key);
      }
      let counts = varRoleCounts.get(varName);
      if (!counts) {
        counts = { background: 0, text: 0, border: 0 };
        varRoleCounts.set(varName, counts);
      }
      counts[role]++;
    }
  };

  const pushPaint = (
    prop: string,
    kind: PaintPropertyKind,
    checkPendingShorthands: boolean,
  ): void => {
    const raw = style.getPropertyValue(prop);
    if (!raw) {
      if (checkPendingShorthands) {
        const shorthands = PENDING_SHORTHANDS_FOR_LONGHAND[prop];
        if (shorthands) {
          for (const shorthand of shorthands) {
            const shorthandRaw = style.getPropertyValue(shorthand);
            if (shorthandRaw.includes('var(')) {
              recordVarRefs(shorthandRaw, kind);
            }
          }
        }
      }
      return;
    }
    if (prop === TW_RING_OFFSET_COLOR_PROP && raw.trim()) {
      hasExplicitRingOffsetColor = true;
    }
    if (raw.includes('var(')) {
      recordVarRefs(raw, kind);
      return;
    }
    if (kind === 'border' && isZeroOrNoneBorder(style, prop)) {
      return;
    }
    const color = parseCssColor(raw);
    if (!color || color.a <= 0.005) {
      return;
    }
    // Keep translucent gradient scrims (e.g. `via-black/50`, `to-black/75` over
    // video/media thumbnails) untouched while still remapping opaque page-canvas fades.
    if (GRADIENT_STOP_PROPS.has(prop) && color.a < 0.85) {
      return;
    }
    paint.push({ prop, kind, color, oklch: rgbToOklch(color) });
  };

  const pushTwShadow = (prop: TwShadowProp, raw: string): void => {
    if (!raw) {
      return;
    }
    const trimmed = raw.trim();
    if (!trimmed || TW_SHADOW_RESET_RE.test(trimmed)) {
      return;
    }
    twShadows ??= [];
    twShadows.push({ prop, colorVar: TW_SHADOW_COLOR_VAR_FOR_PROP[prop], raw: trimmed });
  };

  if (style.length > 0 && style.length <= 12) {
    for (let i = 0; i < style.length; i++) {
      const prop = style.item(i);
      if (prop === 'font-family') {
        rawFont = style.getPropertyValue(prop).trim();
        continue;
      }
      if (prop === 'box-shadow') {
        rawShadow = style.getPropertyValue(prop).trim();
        continue;
      }
      if (prop.startsWith('--tw-')) {
        if (prop === '--tw-shadow' || prop === '--tw-inset-shadow') {
          pushTwShadow(prop, style.getPropertyValue(prop));
          continue;
        }
        if (prop === '--tw-ring-offset-shadow') {
          rawRingOffsetShadow = style.getPropertyValue(prop).trim();
          continue;
        }
        if (prop === '--tw-ring-offset-width') {
          rawRingOffsetWidth = style.getPropertyValue(prop).trim();
          continue;
        }
      }
      const kind = PAINT_PROPERTY_MAP.get(prop);
      if (kind) {
        pushPaint(prop, kind, true);
        continue;
      }
      const shorthandRole = SHORTHAND_VAR_USAGE_MAP.get(prop);
      if (shorthandRole) {
        const raw = style.getPropertyValue(prop);
        if (raw.includes('var(')) {
          recordVarRefs(raw, shorthandRole);
        }
      }
    }
  } else {
    for (const { prop, kind } of PAINT_PROPERTIES) {
      pushPaint(prop, kind, false);
    }
    for (const [prop, role] of SHORTHAND_VAR_USAGE_PROPS) {
      const raw = style.getPropertyValue(prop);
      if (raw.includes('var(')) {
        recordVarRefs(raw, role);
      }
    }
    rawFont = style.getPropertyValue('font-family').trim();
    rawShadow = style.getPropertyValue('box-shadow').trim();
    pushTwShadow('--tw-shadow', style.getPropertyValue('--tw-shadow'));
    pushTwShadow('--tw-inset-shadow', style.getPropertyValue('--tw-inset-shadow'));
    if (!hasExplicitRingOffsetColor) {
      rawRingOffsetShadow = style.getPropertyValue('--tw-ring-offset-shadow').trim();
      if (rawRingOffsetShadow.includes(TW_RING_OFFSET_COLOR_PROP)) {
        rawRingOffsetWidth = style.getPropertyValue('--tw-ring-offset-width').trim();
      }
    }
  }
  const boxShadow = rawShadow && isSafeBoxShadowValue(rawShadow) ? rawShadow : undefined;
  const needsRingOffsetColor =
    !hasExplicitRingOffsetColor &&
    rawRingOffsetShadow.includes(TW_RING_OFFSET_COLOR_PROP) &&
    rawRingOffsetWidth.length > 0 &&
    !TW_RING_OFFSET_ZERO_OR_KEYWORD_RE.test(rawRingOffsetWidth);
  const hasNonIconFont =
    rawFont.length > 0 && !ICON_OR_MONO_FONT_RE.test(rawFont) && !/\bicon\b/i.test(selector);
  return {
    paint,
    ...(boxShadow ? { boxShadow } : {}),
    ...(twShadows ? { twShadows } : {}),
    needsRingOffsetColor,
    hasNonIconFont,
  };
}

function normalizeExtraRootSelectors(rootSelectors: readonly string[] | undefined): {
  readonly set: Set<string>;
  readonly key: string;
} {
  const set = new Set<string>();
  if (!rootSelectors || rootSelectors.length === 0) {
    return { set, key: '' };
  }
  for (const sel of rootSelectors) {
    const trimmed = sel.trim();
    if (trimmed && trimmed !== ':root') {
      set.add(trimmed);
      // When a site anchors root overrides to `:root.<cls>` (e.g. `:root.__fb-dark-mode`)
      // so nested `<div class="__fb-dark-mode">` media theaters stay untouched, still match
      // host stylesheet blocks declared on `.<cls>` or `.<cls>:root` during token discovery.
      if (trimmed.startsWith(':root')) {
        set.add(trimmed.slice(5));
      }
    }
  }
  return { set, key: [...set].join('\0') };
}

const DARK_ROOT_TOKEN_RE = /(?:^|[-_.[="'\s])(?:dark|dim)(?:mode|theme)?(?:$|[-_.\]"'\s)])/i;
const LIGHT_ROOT_TOKEN_RE = /(?:^|[-_.[="'\s])light(?:mode|theme)?(?:$|[-_.\]"'\s)])/i;

type RootVarClassification = { readonly isRoot: boolean; readonly scheme?: ThemeColorScheme };
const NOT_ROOT: RootVarClassification = { isRoot: false };
const ROOT_ANY: RootVarClassification = { isRoot: true };
const ROOT_DARK: RootVarClassification = { isRoot: true, scheme: 'dark' };
const ROOT_LIGHT: RootVarClassification = { isRoot: true, scheme: 'light' };

/**
 * Checks whether `selector` targets a pure document/theme root (never a descendant
 * component selector like `.__fb-dark-mode .story-overlay`) and infers whether it is
 * scoped exclusively to `'dark'`, `'light'`, or `'any'` polarity.
 */
function classifyRootVarSelector(
  selector: string,
  extraRootSelectors: ReadonlySet<string>,
): RootVarClassification {
  if (!selector.includes(',')) {
    const clean = selector.trim();
    if (
      !clean ||
      (!PURE_ROOT_SELECTOR.test(clean) && !matchesExtraRootSelector(clean, extraRootSelectors))
    ) {
      return NOT_ROOT;
    }
    const dark = DARK_ROOT_TOKEN_RE.test(clean);
    const light = LIGHT_ROOT_TOKEN_RE.test(clean);
    if (dark && !light) {
      return ROOT_DARK;
    }
    if (light && !dark) {
      return ROOT_LIGHT;
    }
    return ROOT_ANY;
  }
  let hasMatch = false;
  let hasDark = false;
  let hasLight = false;
  for (const part of splitSelectorList(selector)) {
    const clean = part.trim();
    if (
      !clean ||
      (!PURE_ROOT_SELECTOR.test(clean) && !matchesExtraRootSelector(clean, extraRootSelectors))
    ) {
      continue;
    }
    hasMatch = true;
    const dark = DARK_ROOT_TOKEN_RE.test(clean);
    const light = LIGHT_ROOT_TOKEN_RE.test(clean);
    if (dark && !light) {
      hasDark = true;
    } else if (light && !dark) {
      hasLight = true;
    }
  }
  if (!hasMatch) {
    return NOT_ROOT;
  }
  if (hasDark && hasLight) {
    return ROOT_ANY;
  }
  // A selector list pairing `:root` with a single-polarity class (e.g.
  // `:root, .theme-light:root, .theme-light`) is explicitly that polarity's block.
  if (hasDark) {
    return ROOT_DARK;
  }
  if (hasLight) {
    return ROOT_LIGHT;
  }
  return ROOT_ANY;
}

const PREFERS_DARK_RE = /prefers-color-scheme\s*:\s*dark/i;
const PREFERS_LIGHT_RE = /prefers-color-scheme\s*:\s*light/i;

function mediaConditionScheme(cond: string): ThemeColorScheme | undefined {
  const dark = PREFERS_DARK_RE.test(cond);
  const light = PREFERS_LIGHT_RE.test(cond);
  if (dark && !light) {
    return 'dark';
  }
  if (light && !dark) {
    return 'light';
  }
  return undefined;
}

function lastRuleOf(rules: CSSRuleList): CSSRule | undefined {
  const lastIndex = rules.length - 1;
  return lastIndex >= 0 ? rules[lastIndex] : undefined;
}

function isCacheValid(
  cached: RawSheetExtraction,
  rules: CSSRuleList,
  rootSelectorsKey: string,
  matchesMedia: (cond: string) => boolean,
): boolean {
  if (
    cached.ruleCount !== rules.length ||
    cached.rootSelectorsKey !== rootSelectorsKey ||
    cached.firstRule !== rules[0] ||
    cached.lastRule !== lastRuleOf(rules)
  ) {
    return false;
  }
  for (const [cond, wasMatch] of cached.mediaConds) {
    if (matchesMedia(cond) !== wasMatch) {
      return false;
    }
  }
  return true;
}

function extractSheet(
  sheet: CSSStyleSheet,
  rules: CSSRuleList,
  matchesMedia: (cond: string) => boolean,
  matchesSupports: (cond: string) => boolean,
  extraRootSelectors: ReadonlySet<string>,
  rootSelectorsKey: string,
): RawSheetExtraction {
  const cached = sheetCache.get(sheet);
  if (cached && isCacheValid(cached, rules, rootSelectorsKey, matchesMedia)) {
    return cached;
  }
  const rootVars: ParsedRootVar[] = [];
  const rootFilterVars: ParsedRootFilterVar[] = [];
  const varRoleCounts = new Map<string, VarRoleCounts>();
  const entries: ParsedStyleEntry[] = [];
  const mediaCondMap = new Map<string, boolean>();
  let hasNeutralTwRingOffsetProperty = false;
  let inspectedCount = 0;

  const walk = (list: CSSRuleList, mediaScheme?: ThemeColorScheme): void => {
    for (const rule of list) {
      if (inspectedCount >= MAX_RULES_PER_ROOT) {
        return;
      }
      if (rule.type === 1) {
        inspectedCount++;
        const styleRule = rule as CSSStyleRule;
        const selector = styleRule.selectorText;
        const style = styleRule.style;
        if (!selector || style.length === 0) {
          continue;
        }
        const rootMatch = classifyRootVarSelector(selector, extraRootSelectors);
        if (rootMatch.isRoot) {
          const effectiveScheme = rootMatch.scheme ?? mediaScheme;
          for (let j = 0; j < style.length; j++) {
            const propName = style.item(j);
            if (
              !propName.startsWith('--') ||
              !SAFE_CUSTOM_PROP.test(propName) ||
              VAR_SKIP_HINT.test(propName)
            ) {
              continue;
            }
            const rawVal = style.getPropertyValue(propName).trim();
            if (!rawVal) {
              continue;
            }
            const color = parseCssColor(rawVal);
            if (color && color.a > 0.005) {
              rootVars.push({
                name: propName,
                color,
                oklch: rgbToOklch(color),
                ...(effectiveScheme ? { scheme: effectiveScheme } : {}),
              });
            } else {
              const triplet = parseBareColorTriplet(propName, rawVal);
              if (triplet) {
                rootVars.push({
                  name: propName,
                  color: triplet.color,
                  oklch: rgbToOklch(triplet.color),
                  tripletFormat: triplet.format,
                  ...(effectiveScheme ? { scheme: effectiveScheme } : {}),
                });
              } else if (
                FILTER_VAR_HINT.test(propName) &&
                !VAR_CONTEXT_INVARIANT_HINT.test(propName) &&
                SAFE_FILTER_VALUE.test(rawVal)
              ) {
                rootFilterVars.push({
                  name: propName,
                  value: rawVal,
                  ...(effectiveScheme ? { scheme: effectiveScheme } : {}),
                });
              }
            }
          }
        }
        if (rootMatch.isRoot && !selector.includes(',')) {
          continue;
        }
        const { paint, boxShadow, twShadows, needsRingOffsetColor, hasNonIconFont } =
          extractParsedPaintAndFont(style, selector, varRoleCounts);
        if (
          paint.length > 0 ||
          boxShadow ||
          (twShadows && twShadows.length > 0) ||
          needsRingOffsetColor ||
          hasNonIconFont
        ) {
          const { groupableRaw, isolated } = partitionSelectors(selector, extraRootSelectors);
          if (groupableRaw.length > 0 || isolated.length > 0) {
            entries.push({
              groupableRaw,
              isolated,
              paint,
              ...(boxShadow ? { boxShadow } : {}),
              ...(twShadows ? { twShadows } : {}),
              ...(needsRingOffsetColor ? { needsRingOffsetColor: true } : {}),
              hasNonIconFont,
            });
          }
        }
      } else if ('cssRules' in rule) {
        if (rule.type === 7) {
          continue;
        }
        let nextMediaScheme = mediaScheme;
        if (rule.type === 4) {
          const mediaRule = rule as CSSMediaRule;
          const cond = mediaRule.conditionText ?? mediaRule.media?.mediaText ?? '';
          const matched = matchesMedia(cond);
          if (cond && !mediaCondMap.has(cond)) {
            mediaCondMap.set(cond, matched);
          }
          if (!matched) {
            continue;
          }
          nextMediaScheme = mediaConditionScheme(cond) ?? mediaScheme;
        } else if (rule.type === 12) {
          const cond = (rule as CSSSupportsRule).conditionText ?? '';
          if (cond && !matchesSupports(cond)) {
            continue;
          }
        }
        try {
          walk((rule as CSSGroupingRule).cssRules, nextMediaScheme);
        } catch {
          // Ignore inaccessible nested rule lists.
        }
      } else if (!hasNeutralTwRingOffsetProperty && isNeutralTwRingOffsetPropertyRule(rule)) {
        hasNeutralTwRingOffsetProperty = true;
      }
    }
  };

  walk(rules);
  const extracted: RawSheetExtraction = {
    ruleCount: rules.length,
    inspectedCount,
    firstRule: rules[0],
    lastRule: lastRuleOf(rules),
    rootSelectorsKey,
    mediaConds: [...mediaCondMap.entries()],
    rootVars,
    rootFilterVars,
    varRoleCounts,
    entries,
    hasNeutralTwRingOffsetProperty,
  };
  sheetCache.set(sheet, extracted);
  return extracted;
}

type SchemeBucket<T> = { light?: T; dark?: T; neutral?: T };

function setSchemeSlot<T>(
  map: Map<string, SchemeBucket<T>>,
  name: string,
  scheme: ThemeColorScheme | undefined,
  value: T,
): void {
  let bucket = map.get(name);
  if (!bucket) {
    bucket = {};
    map.set(name, bucket);
  }
  bucket[scheme ?? 'neutral'] = value;
}

function resolveSchemePair<T>(
  bucket: SchemeBucket<T> | undefined,
  neutralFallbackScheme?: ThemeColorScheme,
): { readonly light: T; readonly dark: T } | null {
  if (!bucket) {
    return null;
  }
  const light = bucket.light ?? (neutralFallbackScheme === 'light' ? bucket.neutral : undefined);
  const dark = bucket.dark ?? (neutralFallbackScheme === 'dark' ? bucket.neutral : undefined);
  return light !== undefined && dark !== undefined ? { light, dark } : null;
}

/**
 * Infers whether un-scoped `:root` declarations act as the opposite-polarity
 * default for a single explicit scheme block (e.g. `:root` light defaults +
 * `html.dark` overrides) by verifying that at least one color token differs
 * between `:root` and that explicit scheme block.
 */
function inferNeutralFallbackScheme(
  varSchemeColors: Map<string, SchemeBucket<ColorSample>>,
): ThemeColorScheme | undefined {
  let neutralOpposesDark = false;
  let neutralOpposesLight = false;
  for (const bucket of varSchemeColors.values()) {
    if (!bucket.neutral) {
      continue;
    }
    if (
      bucket.dark &&
      !bucket.light &&
      !sameRgbaApprox(bucket.neutral.color, bucket.dark.color, 2, 0.01)
    ) {
      neutralOpposesDark = true;
    }
    if (
      bucket.light &&
      !bucket.dark &&
      !sameRgbaApprox(bucket.neutral.color, bucket.light.color, 2, 0.01)
    ) {
      neutralOpposesLight = true;
    }
  }
  if (neutralOpposesDark && !neutralOpposesLight) {
    return 'light';
  }
  if (neutralOpposesLight && !neutralOpposesDark) {
    return 'dark';
  }
  return undefined;
}

function normalizeFilterValue(raw: string): string {
  return raw.trim().replaceAll(/\s+/g, ' ').toLowerCase();
}

/**
 * Inspects accessible author stylesheets in `root` (`Document` or open
 * `ShadowRoot`) and compiles paint-only CSS overrides for discovered neutral
 * custom properties, atomic/component color rules, and explicit host typography
 * rules inside `@layer fs-adaptive`.
 */
export function compileAdaptiveRootCss(
  root: Document | ShadowRoot,
  palette: ThemePalette | null,
  options: AdaptiveCompilerOptions,
): string {
  const fontFamily = options.fontFamily?.trim() || undefined;
  const backdropActive = options.backdropActive === true;
  if (!palette && !fontFamily && !backdropActive) {
    return '';
  }
  const isShadow = root.nodeType === Node.DOCUMENT_FRAGMENT_NODE;
  const win = isShadow ? root.ownerDocument?.defaultView : (root as Document).defaultView;
  const mediaMatchesCache = new Map<string, boolean>();
  const supportsMatchesCache = new Map<string, boolean>();
  const skipIds = options.skipStyleIds;
  const { set: extraRootSelectors, key: rootSelectorsKey } = normalizeExtraRootSelectors(
    options.rootSelectors,
  );
  const brandOklch = parseBrandColorsOklch(options.brandColors);
  const neutralMaxChroma = options.neutralMaxChroma ?? DEFAULT_NEUTRAL_MAX_CHROMA;
  const compileCtx: CompilePaletteContext | null = palette
    ? {
        hostScheme: options.hostScheme,
        palette,
        brandOklch,
        backdropActive,
        neutralMaxChroma,
      }
    : null;

  const excludeItems = [
    `[${OWN_ATTR}]`,
    `[${OWN_ATTR}] *`,
    'video',
    'img',
    'canvas',
    ...(options.mediaPreserveSelectors ?? []),
  ];
  const excludeClause = `:not(:where(${excludeItems.join(', ')}))`;

  const discoveredVars = new Map<string, string>();
  const ringOffsetDefaultDecls = new Map<string, Set<string>>();
  const ringOffsetDefaultIsolated = new Set<string>();
  const declToSelectors = new Map<string, Set<string>>();
  const isolatedRules = new Set<string>();
  const brandDeclToSelectors = new Map<string, Set<string>>();
  const brandIsolatedRules = new Set<string>();
  const fontSelectors = new Set<string>();
  const deferredTwShadowEntries: ParsedStyleEntry[] = [];
  let hasNeutralTwRingOffsetProperty = false;

  const matchesMedia = (cond: string): boolean => {
    if (!cond) {
      return true;
    }
    if (cond.includes('print')) {
      return false;
    }
    const cached = mediaMatchesCache.get(cond);
    if (cached !== undefined) {
      return cached;
    }
    const result =
      win && typeof win.matchMedia === 'function' ? win.matchMedia(cond).matches : true;
    mediaMatchesCache.set(cond, result);
    return result;
  };

  const matchesSupports = (cond: string): boolean => {
    const cached = supportsMatchesCache.get(cond);
    if (cached !== undefined) {
      return cached;
    }
    let result = true;
    if (typeof globalThis.CSS?.supports === 'function') {
      try {
        result = globalThis.CSS.supports(cond);
      } catch {
        result = true;
      }
    }
    supportsMatchesCache.set(cond, result);
    return result;
  };

  const pushBucketedEntry = (
    entry: ParsedStyleEntry,
    decls: readonly string[],
    targetMap: Map<string, Set<string>>,
    targetIsolated: Set<string>,
  ): void => {
    if (decls.length === 0) {
      return;
    }
    const block = decls.join(' ');
    if (entry.groupableRaw.length > 0) {
      let set = targetMap.get(block);
      if (!set) {
        set = new Set();
        targetMap.set(block, set);
      }
      for (const sel of entry.groupableRaw) {
        set.add(sel);
      }
    }
    for (const sel of entry.isolated) {
      const guarded = injectExcludeBeforePseudo(sel, excludeClause);
      targetIsolated.add(`${guarded} { ${block} }`);
    }
  };

  const pushMappedBuckets = (
    entry: ParsedStyleEntry,
    neutralDecls: readonly string[] | undefined,
    brandDecls: readonly string[] | undefined,
  ): void => {
    if (neutralDecls && neutralDecls.length > 0) {
      pushBucketedEntry(entry, neutralDecls, declToSelectors, isolatedRules);
    }
    if (brandDecls && brandDecls.length > 0) {
      pushBucketedEntry(entry, brandDecls, brandDeclToSelectors, brandIsolatedRules);
    }
  };

  const recordPaintEntry = (entry: ParsedStyleEntry, ctx: CompilePaletteContext): void => {
    const neutralDecls: string[] = [];
    const brandDecls: string[] = [];
    for (const paintDecl of entry.paint) {
      const mapped = mapPaintProperty(paintDecl, ctx);
      if (mapped) {
        (mapped.isBrand ? brandDecls : neutralDecls).push(mapped.css);
      }
    }
    if (entry.boxShadow) {
      const remappedShadow = remapBoxShadow(
        entry.boxShadow,
        ctx.hostScheme,
        ctx.brandOklch,
        ctx.palette,
        ctx.neutralMaxChroma,
      );
      if (remappedShadow) {
        const decl = `box-shadow: ${remappedShadow.css} !important;`;
        (remappedShadow.hasBrand ? brandDecls : neutralDecls).push(decl);
      }
    }
    pushMappedBuckets(entry, neutralDecls, brandDecls);
  };

  // Site Default + Studio Backdrop mode (`palette === null && backdropActive`):
  // leave all native host colors intact and bind ONLY opaque canvas-tier backgrounds
  // to `var(--fs-reveal-canvas, <original>)` so the live backdrop shines through.
  const recordBackdropRevealEntry = (entry: ParsedStyleEntry): void => {
    const decls: string[] = [];
    for (const paintDecl of entry.paint) {
      if (
        paintDecl.kind === 'background' &&
        paintDecl.prop !== TW_RING_OFFSET_COLOR_PROP &&
        isCanvasTierNeutral(paintDecl.color, paintDecl.oklch, options.hostScheme, neutralMaxChroma)
      ) {
        const orig = `rgb(${paintDecl.color.r}, ${paintDecl.color.g}, ${paintDecl.color.b})`;
        decls.push(`${paintDecl.prop}: var(--fs-reveal-canvas, ${orig}) !important;`);
      }
    }
    pushBucketedEntry(entry, decls, declToSelectors, isolatedRules);
  };

  let totalInspected = 0;
  let readableSheets = 0;
  let crossOriginSkippedSheets = 0;
  const onCssomSnapshot = options.onCssomSnapshot;
  const snapshotSignature: number[] | undefined = onCssomSnapshot ? [] : undefined;
  const flipPolarity = palette !== null && palette.colorScheme !== options.hostScheme;
  const varSchemeColors =
    palette || backdropActive ? new Map<string, SchemeBucket<ParsedRootVar>>() : undefined;
  const roleCountMaps: Array<ReadonlyMap<string, VarRoleCounts>> = [];
  const filterByScheme = flipPolarity ? new Map<string, SchemeBucket<string>>() : undefined;

  const ringOffsetDefaultDecl = compileCtx
    ? [`${TW_RING_OFFSET_COLOR_PROP}: ${cutoutBgVar(compileCtx.palette.background)};`]
    : undefined;

  for (const sheet of collectStyleSheets(root, skipIds)) {
    let rules: CSSRuleList | null = null;
    try {
      rules = sheet.cssRules;
      readableSheets++;
    } catch {
      // Cross-origin stylesheet: handled in real time by Layer 2 (`ThemeHealer`).
      crossOriginSkippedSheets++;
    }
    if (snapshotSignature) {
      recordCssomSheet(snapshotSignature, sheet, rules);
    }
    if (!rules) {
      continue;
    }
    if (totalInspected >= MAX_RULES_PER_ROOT) {
      continue;
    }
    const extracted = extractSheet(
      sheet,
      rules,
      matchesMedia,
      matchesSupports,
      extraRootSelectors,
      rootSelectorsKey,
    );
    totalInspected += extracted.inspectedCount;
    if (varSchemeColors) {
      for (const rootVar of extracted.rootVars) {
        setSchemeSlot(varSchemeColors, rootVar.name, rootVar.scheme, rootVar);
      }
      if (extracted.varRoleCounts.size > 0) {
        roleCountMaps.push(extracted.varRoleCounts);
      }
    }
    if (filterByScheme) {
      for (const filterVar of extracted.rootFilterVars) {
        setSchemeSlot(filterByScheme, filterVar.name, filterVar.scheme, filterVar.value);
      }
    }
    if (extracted.hasNeutralTwRingOffsetProperty) {
      hasNeutralTwRingOffsetProperty = true;
    }
    for (const entry of extracted.entries) {
      if (compileCtx) {
        if (entry.paint.length > 0 || entry.boxShadow) {
          recordPaintEntry(entry, compileCtx);
        }
        if (entry.twShadows && entry.twShadows.length > 0) {
          deferredTwShadowEntries.push(entry);
        }
        if (entry.needsRingOffsetColor && ringOffsetDefaultDecl) {
          pushBucketedEntry(
            entry,
            ringOffsetDefaultDecl,
            ringOffsetDefaultDecls,
            ringOffsetDefaultIsolated,
          );
        }
      } else if (backdropActive && entry.paint.length > 0) {
        recordBackdropRevealEntry(entry);
      }
      if (fontFamily && entry.hasNonIconFont) {
        for (const sel of entry.groupableRaw) {
          fontSelectors.add(sel);
        }
      }
    }
  }
  if (compileCtx && deferredTwShadowEntries.length > 0) {
    const resolveRootColor = (varName: string): string | null => {
      const bucket = varSchemeColors?.get(varName);
      const active = bucket ? (bucket[options.hostScheme] ?? bucket.neutral) : undefined;
      if (!active) {
        return null;
      }
      const { r, g, b, a } = active.color;
      return a < 0.99 ? `rgba(${r}, ${g}, ${b}, ${a})` : `rgb(${r}, ${g}, ${b})`;
    };
    for (const entry of deferredTwShadowEntries) {
      let neutralDecls: string[] | undefined;
      let brandDecls: string[] | undefined;
      for (const twShadow of entry.twShadows ?? []) {
        const mapped = compileTwShadowDecl(twShadow, resolveRootColor, compileCtx);
        if (mapped) {
          if (mapped.isBrand) {
            brandDecls ??= [];
            brandDecls.push(mapped.css);
          } else {
            neutralDecls ??= [];
            neutralDecls.push(mapped.css);
          }
        }
      }
      pushMappedBuckets(entry, neutralDecls, brandDecls);
    }
  }
  if (onCssomSnapshot && snapshotSignature) {
    onCssomSnapshot({ signature: snapshotSignature });
  }

  const neutralFallbackScheme = varSchemeColors
    ? inferNeutralFallbackScheme(varSchemeColors)
    : undefined;

  if (varSchemeColors) {
    const oppositeScheme: ThemeColorScheme = options.hostScheme === 'dark' ? 'light' : 'dark';
    for (const [name, bucket] of varSchemeColors) {
      // Resolve the single winning declaration for the active host polarity (so an explicit
      // `html.dark` override is never clobbered by a lower-specificity `:root` default).
      const active = bucket[options.hostScheme] ?? bucket.neutral;
      if (!active) {
        continue;
      }
      const pair = resolveSchemePair(bucket, neutralFallbackScheme);
      const isPolarityInvariant = Boolean(
        pair && sameRgbaApprox(pair.light.color, pair.dark.color, 2, 0.01),
      );
      const opposite = pair && !isPolarityInvariant ? pair[oppositeScheme] : undefined;
      if (compileCtx) {
        const mappedVar = classifyCustomProperty(
          name,
          active.color,
          active.oklch,
          isPolarityInvariant,
          opposite,
          roleCountMaps,
          compileCtx,
        );
        if (mappedVar) {
          discoveredVars.set(name, formatMappedVarValue(mappedVar, active.tripletFormat));
        }
      } else if (
        backdropActive &&
        !active.tripletFormat &&
        !isPolarityInvariant &&
        !VAR_CONTEXT_INVARIANT_HINT.test(name) &&
        isCanvasTierNeutral(active.color, active.oklch, options.hostScheme, neutralMaxChroma) &&
        (VAR_BG_HINT.test(name) ||
          (opposite !== undefined && pickDominantUsageRole(name, roleCountMaps) === 'background'))
      ) {
        discoveredVars.set(
          name,
          `var(--fs-reveal-canvas, rgb(${active.color.r}, ${active.color.g}, ${active.color.b}))`,
        );
      }
    }
  }

  if (palette && filterByScheme) {
    for (const [name, bucket] of filterByScheme) {
      const pair = resolveSchemePair(bucket, neutralFallbackScheme);
      if (!pair) {
        continue;
      }
      const targetVal = pair[palette.colorScheme];
      const hostVal = pair[options.hostScheme];
      if (normalizeFilterValue(targetVal) !== normalizeFilterValue(hostVal)) {
        discoveredVars.set(name, targetVal);
      }
    }
  }

  const joinWithSuffix = (selectors: ReadonlySet<string>, suffix: string): string =>
    `${[...selectors].join(`${suffix}, `)}${suffix}`;

  const flushRuleBuckets = (
    target: string[],
    decls: ReadonlyMap<string, ReadonlySet<string>>,
    isolated: Iterable<string>,
  ): void => {
    for (const [block, selectors] of decls) {
      target.push(`${joinWithSuffix(selectors, excludeClause)} { ${block} }`);
    }
    for (const rule of isolated) {
      target.push(rule);
    }
  };

  const chunks: string[] = [];
  if (discoveredVars.size > 0) {
    const varTarget = formatRootSelectors(options.rootSelectors, {
      shadow: isShadow,
      fallback: ':root, [data-theme]',
    });
    const lines = [...discoveredVars.entries()].map(([k, v]) => `  ${k}: ${v} !important;`);
    chunks.push(`${varTarget} {\n${lines.join('\n')}\n}`);
  }
  flushRuleBuckets(chunks, declToSelectors, isolatedRules);
  if (fontFamily && fontSelectors.size > 0) {
    chunks.push(
      `${joinWithSuffix(fontSelectors, FONT_EXCLUDE_CLAUSE)} { font-family: ${fontFamily} !important; }`,
    );
  }
  const brandChunks: string[] = [];
  flushRuleBuckets(brandChunks, brandDeclToSelectors, brandIsolatedRules);
  // Emit ring-offset defaults unlayered at zero specificity (`:where(...)`, no `!important`)
  // so they beat Tailwind's `@property` initial-value, `@layer properties`, and `*, ::before, ::after`
  // resets while yielding cleanly to explicit `ring-offset-*` color utilities, `var(...)` tokens,
  // chromatic colors, inline styles, and `@layer fs-adaptive` `!important` remaps.
  const unlayeredRingOffsetChunks: string[] = [];
  for (const [block, selectors] of ringOffsetDefaultDecls) {
    const wrapped = [...selectors].map((sel) => `:where(${sel})${excludeClause}`).join(', ');
    unlayeredRingOffsetChunks.push(`${wrapped} { ${block} }`);
  }
  for (const rule of ringOffsetDefaultIsolated) {
    unlayeredRingOffsetChunks.push(rule);
  }
  const twRingOffsetPropertyRule =
    !isShadow && compileCtx && hasNeutralTwRingOffsetProperty
      ? `@property --tw-ring-offset-color { syntax: "*"; inherits: false; initial-value: ${compileCtx.palette.background}; }`
      : '';
  const adaptiveRulesGenerated =
    discoveredVars.size +
    declToSelectors.size +
    isolatedRules.size +
    brandDeclToSelectors.size +
    brandIsolatedRules.size +
    ringOffsetDefaultDecls.size +
    ringOffsetDefaultIsolated.size +
    (twRingOffsetPropertyRule ? 1 : 0);
  options.onStats?.({
    readableSheets,
    crossOriginSkippedSheets,
    adaptiveRulesGenerated,
    ruleCapHit: totalInspected >= MAX_RULES_PER_ROOT,
  });
  if (
    chunks.length === 0 &&
    brandChunks.length === 0 &&
    unlayeredRingOffsetChunks.length === 0 &&
    !twRingOffsetPropertyRule
  ) {
    return '';
  }
  const layers: string[] = [];
  if (twRingOffsetPropertyRule) {
    layers.push(twRingOffsetPropertyRule);
  }
  if (chunks.length > 0) {
    layers.push(wrapThemeLayer('fs-adaptive', chunks.join('\n')));
  }
  if (brandChunks.length > 0) {
    layers.push(wrapThemeLayer('fs-brand', brandChunks.join('\n')));
  }
  if (unlayeredRingOffsetChunks.length > 0) {
    layers.push(unlayeredRingOffsetChunks.join('\n'));
  }
  return withThemeLayerOrder(layers);
}
