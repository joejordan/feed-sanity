// Layer 2 — Real-Time Viewport-Budgeted Self-Healer.
//
// Catches elements that CSS stylesheet compilation cannot see (inline `style`
// colors, CORS-blocked `<link>` stylesheets, and cross-layer contrast
// collisions like light-on-light text in popovers or profile bios).
//
// Uses strictly batched read-then-write passes with paint-only `data-fs-heal-*`
// attributes (seeding `bgCache` with planned container backgrounds so descendant
// text heals in the same pass), never causes layout thrashing or layout shift,
// never overwrites inline `style`, and reverts 100% cleanly on Site Default.

import type { DomEnvironment } from '../dom-env';
import type { Scope } from '../scope';
import type { HealedBoxShadowOptions, OklchColor, RgbaColor } from './color';
import type { ThemeColorScheme, ThemePalette } from './types';
import { closestAcrossShadows, parentAcrossShadows } from '../dom';
import {
  addStyleAcrossRoots,
  isOwnUiElement,
  OVERLAY_ATTR,
  OWN_ATTR,
  OWN_UI_TAG,
  SHELL_ATTR,
} from '../surface';
import {
  DEFAULT_OVERLAY_SCOPES,
  DEFAULT_POPUPS,
  DEFAULT_SHELL_LANDMARKS,
} from '../theme-effects/surfaces';
import {
  accentHoverColor,
  colorSchemeOf,
  compositeOver,
  DEFAULT_NEUTRAL_MAX_CHROMA,
  isNeutralColor,
  isOppositePolarityNeutral,
  isOppositePolaritySurfaceLeak,
  isPreservedLightHostDarkSurface,
  isSafeBoxShadowValue,
  mapHostNeutralToPalette,
  matchUnmappedBrand,
  mixHex,
  parseBrandColorsOklch,
  parseCssColor,
  remapHealedBoxShadow,
  rgbaContrastRatio,
  rgbToOklch,
  samePalette,
  sameRgbaApprox,
  softBrandAccent,
  WCAG_AA_TEXT_CONTRAST,
} from './color';
import { DARKREADER_STYLE_SELECTOR } from './early-cache';
import {
  extractDynamicPreserveAttrs,
  splitMediaPreserveSelectors,
  watchDynamicPreserveAttrs,
  withThemeLayerOrder,
  wrapThemeLayer,
} from './types';

export const HEAL_BG_ATTR = 'data-fs-heal-bg';
export const HEAL_FG_ATTR = 'data-fs-heal-fg';
export const HEAL_SVG_ATTR = 'data-fs-heal-svg';
export const HEAL_BORDER_ATTR = 'data-fs-heal-border';
export const HEAL_RING_ATTR = 'data-fs-heal-ring';
export const HEALER_STYLE_ID = 'feed_sanity_healer_theme';
export { isOwnUiElement, OWN_UI_TAG };

const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_COMPLEX_TAGS = new Set([
  'image',
  'foreignobject',
  'lineargradient',
  'radialgradient',
  'pattern',
  'filter',
  'mask',
]);
const SVG_SKIP_CONTAINER_TAGS = new Set(['defs', 'clippath', 'symbol']);
const SVG_SHAPE_TAGS = new Set([
  'path',
  'circle',
  'rect',
  'polygon',
  'polyline',
  'ellipse',
  'line',
]);
const SVG_SHAPE_SELECTOR = 'path, circle, rect, polygon, polyline, ellipse, line';
const SVG_NON_RENDERED_DESCENDANT = 'defs *, clipPath *, mask *, symbol *';
const INTERACTIVE_CONTROL_SELECTOR = 'button, a, [role="button"]';
const OWN_UI_SELECTOR = `[${OWN_ATTR}], ${OWN_UI_TAG}`;

function isDirectInteractiveControl(el: Element): boolean {
  const tag = el.localName;
  return tag === 'button' || tag === 'a' || el.getAttribute('role') === 'button';
}
const BLOCK_CONTENT_SELECTOR = 'article, p, h1, h2, h3, h4, h5, h6, ul, ol, table, form';
const DISABLED_CONTROL_SELECTOR = '[aria-disabled="true"], [disabled]';
const MAX_ICON_SHAPES = 12;
const MIN_ICON_CONTRAST = 3.0;

/** Non-visual and media lowercase tag names (`el.localName`) shared by healer and auditor. */
export const NON_VISUAL_OR_MEDIA_TAGS: ReadonlySet<string> = new Set([
  'script',
  'style',
  'noscript',
  'link',
  'meta',
  'head',
  'img',
  'video',
  'audio',
  'canvas',
  'picture',
  'iframe',
  'br',
  'wbr',
]);

const HEAL_SKIP_TAGS = new Set([
  ...NON_VISUAL_OR_MEDIA_TAGS,
  'html',
  'body',
  'object',
  'embed',
  'source',
  'track',
  'hr',
]);

const INPUT_TAGS = new Set(['input', 'textarea', 'select']);
const MAX_NODES_PER_SLICE = 80;
const MAX_PENDING_QUEUE = 4000;
const MAX_HEALED_BEFORE_PRUNE = 400;
const MAX_SLICE_MS = 4;
// A page that never goes idle (Gmail for its first 20 s) only gets slices the browser forces, and
// those report no time remaining. They need a real budget, or large panels stay the host's color.
const FORCED_SLICE_MS = 8;
// Backstop for browsers that round `performance.now()` so coarsely that the budget cannot be measured.
const MAX_NODES_PER_FORCED_SLICE = 400;
const IDLE_TIMEOUT_MS = 100;
const MUTATION_HEAL_DELAY_MS = 120;
const DARK_READER_RETRY_MS = 100;
const DARK_READER_MAX_WAIT_MS = 5000;
const PRIORITY_LANDMARK_SELECTORS = [
  '[role="dialog"]',
  '[role="menu"]',
  'main, [role="main"]',
  '[role="navigation"]',
  'aside',
] as const;

const BORDER_SIDES = [
  ['borderTopWidth', 'borderTopColor'],
  ['borderBottomWidth', 'borderBottomColor'],
  ['borderLeftWidth', 'borderLeftColor'],
  ['borderRightWidth', 'borderRightColor'],
] as const;

const MAX_DYNAMIC_RINGS = 64;
const BRAND_RECHECK_ATTRS = [
  'style',
  'class',
  'stroke',
  'fill',
  'aria-checked',
  'aria-selected',
  'aria-pressed',
];
const BRAND_CONTROL_SELECTOR =
  '[role="switch"], [role="tab"], [role="radio"], [role="option"], button';
const ALL_HEAL_ATTRS = [
  HEAL_BG_ATTR,
  HEAL_FG_ATTR,
  HEAL_SVG_ATTR,
  HEAL_BORDER_ATTR,
  HEAL_RING_ATTR,
  OVERLAY_ATTR,
] as const;
const CANVAS_WASH_TAGS = new Set(['div', 'section', 'main']);
const OVERLAY_ANCESTOR_SELECTOR = [...DEFAULT_OVERLAY_SCOPES, ...DEFAULT_POPUPS].join(', ');
const CANVAS_WASH_EXCLUDED_ANCESTOR_SELECTOR = [
  OVERLAY_ANCESTOR_SELECTOR,
  '[role="article"]',
  'article',
  '[role="banner"]',
  'header',
  '[role="navigation"]',
  'nav',
  '[role="complementary"]',
  'aside',
].join(', ');
const MAIN_LANDMARK_SELECTOR = DEFAULT_SHELL_LANDMARKS.join(', ');
const INLINE_BG_STYLE_RE =
  /(?:^|[;\s])(?:background(?:-color)?|--[a-z0-9_-]*(?:background|bg|wash|surface|canvas)[a-z0-9_-]*)\s*:/i;
const MIN_CANVAS_WASH_HEIGHT_PX = 200;
const MIN_CANVAS_WASH_WIDTH_RATIO = 0.9;

export interface ThemeHealerOptions {
  readonly mediaPreserveSelectors?: readonly string[];
  readonly transparentShellSelectors?: readonly string[];
  readonly brandColors?: readonly string[];
  readonly neutralMaxChroma?: number;
}

export interface ThemeHealerStats {
  readonly active: boolean;
  readonly healedElements: number;
  readonly pendingQueue: number;
  readonly dynamicRings: number;
}

export interface ThemeHealer {
  /** Updates the active palette (or clears all healing when `null`) and optional native host polarity. */
  readonly setPalette: (palette: ThemePalette | null, hostScheme?: ThemeColorScheme) => void;
  /** Suppresses opaque background healing on transparent page-shell wrappers and manages runtime `data-fs-overlay` markers while a Studio backdrop is active. */
  readonly setBackdropActive: (active: boolean) => void;
  /** Strips stale background heals from newly marked transparent backdrop shells. */
  readonly clearBgHeals: (elements: Iterable<Element>) => void;
  /** Runs an immediate bounded healing pass across the current document + open Shadow Roots. */
  readonly healNow: () => number;
  /** Returns lightweight runtime healer counters for Diagnostics. */
  readonly stats: () => ThemeHealerStats;
  readonly dispose: () => void;
}

/** True when computed CSS hides `el` from visual rendering. */
export function isStyleHidden(style: CSSStyleDeclaration): boolean {
  return style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0';
}

export type DirectTextKind = 'none' | 'skeleton' | 'text';

function isWhitespaceCode(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    code === 0xa0 ||
    code === 0x16_80 ||
    (code >= 0x20_00 && code <= 0x20_0a) ||
    code === 0x20_28 ||
    code === 0x20_29 ||
    code === 0x20_2f ||
    code === 0x20_5f ||
    code === 0x30_00 ||
    code === 0xfe_ff
  );
}

/**
 * Classifies `el`'s direct text child nodes in a single allocation-free pass:
 * - `'none'`: no non-whitespace direct text
 * - `'skeleton'`: non-whitespace direct text consisting solely of Unicode Block Elements (`U+2580–U+259F`, e.g. `████`)
 * - `'text'`: contains at least one readable non-block character
 */
export function classifyDirectText(el: Element): DirectTextKind {
  let hasBlock = false;
  for (const child of el.childNodes) {
    if (child.nodeType !== Node.TEXT_NODE) {
      continue;
    }
    const text = child.nodeValue;
    if (!text) {
      continue;
    }
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (isWhitespaceCode(code)) {
        continue;
      }
      if (code >= 0x25_80 && code <= 0x25_9f) {
        hasBlock = true;
        continue;
      }
      return 'text';
    }
  }
  return hasBlock ? 'skeleton' : 'none';
}

/** True when `el` owns at least one non-whitespace direct text child node. */
export function hasDirectText(el: Element): boolean {
  return classifyDirectText(el) !== 'none';
}

function isZeroCornerRadius(raw: string): boolean {
  if (!raw || raw === '0px') {
    return true;
  }
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n <= 0;
}

function hasPositiveCssPx(raw: string): boolean {
  if (!raw || raw === '0px') {
    return false;
  }
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n > 0;
}

function hasBoxShadow(style: CSSStyleDeclaration): boolean {
  return style.boxShadow !== '' && style.boxShadow !== 'none';
}

/**
 * True when `el` is a full-width, unrounded, shadowless layout wash container
 * (e.g. a per-section or per-group page wash wrapper inside `[role="main"]`)
 * rather than a card, modal, banner, or navigation surface. Healing such
 * wrappers to `'canvas'` preserves canvas/card contrast on static themes and
 * lets Studio backdrops shine through via `--fs-reveal-canvas`.
 */
function isCanvasWashContainer(
  el: Element,
  style: CSSStyleDeclaration,
  view: Pick<Window, 'innerWidth'>,
): boolean {
  if (!CANVAS_WASH_TAGS.has(el.localName) || el.childElementCount === 0) {
    return false;
  }
  const role = el.getAttribute('role');
  if (role && role !== 'main') {
    return false;
  }
  if (style.position === 'fixed' || hasBoxShadow(style)) {
    return false;
  }
  if (
    !isZeroCornerRadius(style.borderTopLeftRadius) ||
    !isZeroCornerRadius(style.borderTopRightRadius) ||
    !isZeroCornerRadius(style.borderBottomLeftRadius) ||
    !isZeroCornerRadius(style.borderBottomRightRadius)
  ) {
    return false;
  }
  if (hasDirectText(el)) {
    return false;
  }
  const parent = parentAcrossShadows(el);
  if (parent && closestAcrossShadows(parent, CANVAS_WASH_EXCLUDED_ANCESTOR_SELECTOR)) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.height < MIN_CANVAS_WASH_HEIGHT_PX || rect.width <= 0) {
    return false;
  }
  const landmark = parent ? closestAcrossShadows(parent, MAIN_LANDMARK_SELECTOR) : null;
  const containerWidth = landmark ? landmark.getBoundingClientRect().width : view.innerWidth || 0;
  return containerWidth > 0 && rect.width >= containerWidth * MIN_CANVAS_WASH_WIDTH_RATIO;
}

const MIN_FLOATING_OVERLAY_WIDTH_PX = 60;
const MIN_FLOATING_OVERLAY_HEIGHT_PX = 28;
const MAX_FLOATING_OVERLAY_VIEWPORT_RATIO = 0.92;

/**
 * True when `el` is a bounded, elevated floating panel (`position: absolute|fixed`
 * with a drop shadow or rounded border) whose background currently resolves to
 * transparent and is not already inside an opaque overlay scope (`--fs-reveal-canvas`
 * unset or `'transparent'`, and no matching overlay ancestor). Stamping `OVERLAY_ATTR`
 * re-binds `--fs-reveal-canvas` to the opaque popup surface without forcing
 * `background-color` on naturally transparent frames.
 */
function isFloatingOverlaySurface(
  el: Element,
  style: CSSStyleDeclaration,
  view: Pick<Window, 'innerWidth' | 'innerHeight'>,
): boolean {
  if (el.childElementCount === 0 || isDirectInteractiveControl(el)) {
    return false;
  }
  const hasShadow = hasBoxShadow(style);
  let hasRoundedBorder = false;
  if (
    !hasShadow &&
    style.borderTopStyle !== '' &&
    style.borderTopStyle !== 'none' &&
    hasPositiveCssPx(style.borderTopWidth) &&
    !isZeroCornerRadius(style.borderTopLeftRadius)
  ) {
    const borderCol = parseCssColor(style.borderTopColor);
    hasRoundedBorder = borderCol !== null && borderCol.a >= 0.05;
  }
  if (!hasShadow && !hasRoundedBorder) {
    return false;
  }
  if (style.backgroundImage !== '' && style.backgroundImage !== 'none') {
    return false;
  }
  const revealCanvas = style.getPropertyValue('--fs-reveal-canvas').trim();
  if (revealCanvas && revealCanvas !== 'transparent') {
    return false;
  }
  if (closestAcrossShadows(el, OVERLAY_ANCESTOR_SELECTOR)) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width < MIN_FLOATING_OVERLAY_WIDTH_PX || rect.height < MIN_FLOATING_OVERLAY_HEIGHT_PX) {
    return false;
  }
  const vw = view.innerWidth || 0;
  const vh = view.innerHeight || 0;
  if (
    vw > 0 &&
    vh > 0 &&
    rect.width >= vw * MAX_FLOATING_OVERLAY_VIEWPORT_RATIO &&
    rect.height >= vh * MAX_FLOATING_OVERLAY_VIEWPORT_RATIO
  ) {
    return false;
  }
  return true;
}

/** WCAG 2.1 AA minimum contrast ratio for `style` (3.0 for large text, 4.5 otherwise). */
export function minTextContrastForStyle(style: CSSStyleDeclaration): number {
  const fontSize = Number.parseFloat(style.fontSize || '14');
  const fontWeight = Number.parseInt(style.fontWeight || '400', 10);
  const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
  return isLarge ? 3.0 : WCAG_AA_TEXT_CONTRAST;
}

type SvgPaintMode = 'f' | 's' | 'S' | 'fs' | 'fS';

interface MonochromeSvgIcon {
  readonly color: RgbaColor;
  readonly mode: SvgPaintMode;
}

function isIconSized(svg: Element, style: CSSStyleDeclaration): boolean {
  const rect = svg.getBoundingClientRect();
  let width = rect.width;
  let height = rect.height;
  if (width <= 0 || height <= 0) {
    const parsedW =
      Number.parseFloat(style.width || '') || Number.parseFloat(svg.getAttribute('width') ?? '');
    const parsedH =
      Number.parseFloat(style.height || '') || Number.parseFloat(svg.getAttribute('height') ?? '');
    width = Number.isFinite(parsedW) ? parsedW : 0;
    height = Number.isFinite(parsedH) ? parsedH : 0;
  }
  return width >= 8 && height >= 8 && width <= 64 && height <= 64;
}

function parseOpacityFactor(raw: string | null | undefined): number {
  if (!raw) {
    return 1;
  }
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
}

function applyAlphaFactor(color: RgbaColor, factor: number): RgbaColor {
  return factor >= 0.999 ? color : { r: color.r, g: color.g, b: color.b, a: color.a * factor };
}

function isExplicitZeroStroke(el: Element, style: CSSStyleDeclaration): boolean {
  const raw = style.strokeWidth || el.getAttribute('stroke-width');
  if (!raw) {
    return false;
  }
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n <= 0;
}

type SvgPaintChannelResult =
  | { readonly kind: 'bail' }
  | { readonly kind: 'none'; readonly explicitAttr: boolean }
  | { readonly kind: 'empty' }
  | { readonly kind: 'paint'; readonly color: RgbaColor; readonly hasAttr: boolean };

function readSvgPaintChannel(
  el: Element,
  style: CSSStyleDeclaration,
  prop: 'fill' | 'stroke',
  currentColor: RgbaColor | null,
  opacityFactor: number,
): SvgPaintChannelResult {
  const attr = el.getAttribute(prop)?.trim().toLowerCase() ?? '';
  const computed = style[prop]?.trim().toLowerCase() ?? '';
  const raw = computed || attr;
  if (!raw) {
    return { kind: 'empty' };
  }
  if (raw.includes('url(') || raw.includes('var(')) {
    return { kind: 'bail' };
  }
  const explicitAttr = attr === 'none' || attr === 'transparent';
  if (raw === 'none' || raw === 'transparent') {
    return { kind: 'none', explicitAttr };
  }
  const parsed = raw === 'currentcolor' ? currentColor : parseCssColor(raw);
  if (!parsed) {
    return { kind: 'bail' };
  }
  const effective = applyAlphaFactor(parsed, opacityFactor);
  if (effective.a < 0.05) {
    return { kind: 'none', explicitAttr };
  }
  if (effective.a < 0.3) {
    return { kind: 'none', explicitAttr: false };
  }
  return { kind: 'paint', color: effective, hasAttr: attr !== '' && !explicitAttr };
}

/** Collects rendered SVG shapes in one bounded walk, skipping `<defs>`/`<clipPath>`/`<symbol>` and bailing on complex graphics. */
function collectIconShapes(svg: Element): Element[] | null {
  const shapes: Element[] = [];
  const stack: Element[] = [];
  for (let i = svg.children.length - 1; i >= 0; i--) {
    const child = svg.children[i];
    if (child) {
      stack.push(child);
    }
  }
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) {
      continue;
    }
    const tag = node.localName.toLowerCase();
    if (SVG_COMPLEX_TAGS.has(tag)) {
      return null;
    }
    if (SVG_SKIP_CONTAINER_TAGS.has(tag)) {
      continue;
    }
    if (SVG_SHAPE_TAGS.has(tag)) {
      shapes.push(node);
      if (shapes.length > MAX_ICON_SHAPES) {
        return null;
      }
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child) {
        stack.push(child);
      }
    }
  }
  return shapes.length > 0 ? shapes : null;
}

function hasNonPaintFillAncestor(shape: Element, svg: Element): boolean {
  let cur: Element | null = shape.parentElement;
  while (cur) {
    const fill = cur.getAttribute('fill')?.trim().toLowerCase();
    if (fill === 'none' || fill === 'transparent') {
      return true;
    }
    if (cur === svg) {
      break;
    }
    cur = cur.parentElement;
  }
  return false;
}

function findInheritedGroupStroke(
  shape: Element,
  svg: Element,
  view: Pick<Window, 'getComputedStyle'>,
  currentColor: RgbaColor | null,
  opacityFactor: number,
): SvgPaintChannelResult {
  let cur = shape.parentElement;
  while (cur && cur !== svg) {
    const res = readSvgChannel(
      cur,
      view.getComputedStyle(cur),
      'stroke',
      currentColor,
      opacityFactor,
    );
    if (res.kind !== 'empty') {
      return res;
    }
    cur = cur.parentElement;
  }
  return { kind: 'empty' };
}

interface SvgRootPaint {
  readonly svgOpacity: number;
  readonly rawSvgColor: string;
  readonly svgColor: RgbaColor | null;
  readonly svgFillRes: SvgPaintChannelResult;
  readonly svgStrokeRes: SvgPaintChannelResult;
  readonly inheritedSvgFill: RgbaColor | null;
  readonly inheritedSvgStroke: RgbaColor | null;
}

function readSvgChannel(
  el: Element,
  style: CSSStyleDeclaration,
  prop: 'fill' | 'stroke',
  currentColor: RgbaColor | null,
  opacityScale: number,
): SvgPaintChannelResult {
  if (prop === 'stroke' && isExplicitZeroStroke(el, style)) {
    return { kind: 'none', explicitAttr: false };
  }
  const channelOpacity =
    prop === 'fill'
      ? parseOpacityFactor(style.fillOpacity || el.getAttribute('fill-opacity'))
      : parseOpacityFactor(style.strokeOpacity || el.getAttribute('stroke-opacity'));
  return readSvgPaintChannel(el, style, prop, currentColor, opacityScale * channelOpacity);
}

function readSvgRootPaint(svg: Element, style: CSSStyleDeclaration): SvgRootPaint | null {
  const svgOpacity = parseOpacityFactor(style.opacity);
  if (svgOpacity < 0.3) {
    return null;
  }
  const rawSvgColor = style.color;
  const svgColor = parseCssColor(rawSvgColor);
  const svgFillRes = readSvgChannel(svg, style, 'fill', svgColor, svgOpacity);
  const svgStrokeRes = readSvgChannel(svg, style, 'stroke', svgColor, svgOpacity);

  let inheritedSvgFill: RgbaColor | null = null;
  if (svgFillRes.kind === 'paint') {
    inheritedSvgFill = svgFillRes.color;
  } else if (
    svgFillRes.kind === 'empty' &&
    svgStrokeRes.kind !== 'paint' &&
    svgColor &&
    svgColor.a * svgOpacity >= 0.3
  ) {
    inheritedSvgFill = applyAlphaFactor(svgColor, svgOpacity);
  }
  const inheritedSvgStroke = svgStrokeRes.kind === 'paint' ? svgStrokeRes.color : null;
  return {
    svgOpacity,
    rawSvgColor,
    svgColor,
    svgFillRes,
    svgStrokeRes,
    inheritedSvgFill,
    inheritedSvgStroke,
  };
}

/**
 * Inspects a compact `<svg>` element and returns its single neutral ink color
 * and paint channels (`fill` / `stroke`) when it is a monochrome UI icon.
 * Returns `null` for avatars, gradients, masks, multi-color graphics, chromatic
 * brand/status icons, and large illustrations so they are never recolored.
 */
interface MonochromeSvgInspectOptions {
  readonly svgStyle?: CSSStyleDeclaration;
  readonly checkSize?: boolean;
  readonly precollectedShapes?: readonly Element[];
  readonly neutralMaxChroma?: number;
}

function inspectMonochromeSvgIcon(
  svg: Element,
  view: Pick<Window, 'getComputedStyle'>,
  {
    svgStyle,
    checkSize = true,
    precollectedShapes,
    neutralMaxChroma = DEFAULT_NEUTRAL_MAX_CHROMA,
  }: MonochromeSvgInspectOptions = {},
): MonochromeSvgIcon | null {
  const shapes = precollectedShapes ?? collectIconShapes(svg);
  if (!shapes) {
    return null;
  }
  const style = svgStyle ?? view.getComputedStyle(svg);
  if (checkSize && !isIconSized(svg, style)) {
    return null;
  }
  const rootPaint = readSvgRootPaint(svg, style);
  if (
    !rootPaint ||
    rootPaint.svgFillRes.kind === 'bail' ||
    rootPaint.svgStrokeRes.kind === 'bail'
  ) {
    return null;
  }
  const {
    svgOpacity,
    rawSvgColor,
    svgColor,
    inheritedSvgFill,
    inheritedSvgStroke: svgStrokeColor,
  } = rootPaint;

  let iconColor: RgbaColor | null = null;
  let usesFill = false;
  let usesChildStroke = false;
  let usesSvgStroke = svgStrokeColor !== null;
  let hasCssOnlyNoneFill = false;
  let hasUnstrokedShape = false;

  const recordPaint = (color: RgbaColor): boolean => {
    if (!iconColor) {
      if (!isNeutralColor(color, neutralMaxChroma)) {
        return false;
      }
      iconColor = color;
      return true;
    }
    return sameRgbaApprox(iconColor, color, 12);
  };

  if (svgStrokeColor && !recordPaint(svgStrokeColor)) {
    return null;
  }

  for (const shape of shapes) {
    const shapeStyle = view.getComputedStyle(shape);
    if (isStyleHidden(shapeStyle)) {
      continue;
    }
    const shapeOpacity = svgOpacity * parseOpacityFactor(shapeStyle.opacity);
    if (shapeOpacity < 0.05) {
      continue;
    }
    const shapeColor =
      shapeStyle.color === rawSvgColor ? svgColor : (parseCssColor(shapeStyle.color) ?? svgColor);

    const fillRes = readSvgChannel(shape, shapeStyle, 'fill', shapeColor, shapeOpacity);
    if (fillRes.kind === 'bail') {
      return null;
    }
    let shapeFill: RgbaColor | null = null;
    if (fillRes.kind === 'paint') {
      shapeFill = fillRes.color;
    } else if (fillRes.kind === 'none') {
      if (!fillRes.explicitAttr && !hasNonPaintFillAncestor(shape, svg)) {
        hasCssOnlyNoneFill = true;
      }
    } else if (!hasNonPaintFillAncestor(shape, svg)) {
      shapeFill = inheritedSvgFill;
    }

    let strokeRes = readSvgChannel(shape, shapeStyle, 'stroke', shapeColor, shapeOpacity);
    if (strokeRes.kind === 'empty') {
      strokeRes = findInheritedGroupStroke(shape, svg, view, shapeColor, shapeOpacity);
    }
    if (strokeRes.kind === 'bail') {
      return null;
    }

    if (shapeFill) {
      usesFill = true;
      if (!recordPaint(shapeFill)) {
        return null;
      }
    }
    if (strokeRes.kind === 'paint') {
      if (strokeRes.hasAttr) {
        usesChildStroke = true;
      } else {
        usesSvgStroke = true;
      }
      if (!recordPaint(strokeRes.color)) {
        return null;
      }
    } else if (
      (strokeRes.kind === 'none' && !strokeRes.explicitAttr) ||
      (strokeRes.kind === 'empty' && svgStrokeColor === null)
    ) {
      hasUnstrokedShape = true;
    }
  }

  // Avoid forcing blanket child fill/stroke on mixed icons whose non-painted shapes lack
  // explicit `fill="none"` / `stroke="none"` attributes (e.g. CSS-hidden fill or spacer boxes).
  if (!iconColor || (usesFill && hasCssOnlyNoneFill) || (usesSvgStroke && hasUnstrokedShape)) {
    return null;
  }
  let strokeToken = '';
  if (usesSvgStroke) {
    strokeToken = 'S';
  } else if (usesChildStroke) {
    strokeToken = 's';
  }
  const mode = `${usesFill ? 'f' : ''}${strokeToken}` as SvgPaintMode | '';
  return mode ? { color: iconColor, mode } : null;
}

/**
 * True for compact high-contrast interactive CTA pills or icon buttons (e.g.
 * "Follow", "Post", or Facebook's white-over-media Next/Previous photo circle)
 * whose intentional inverted polarity should be preserved rather than flattened.
 * When `hostScheme` is known, rejects buttons whose background matches the host's
 * native surface polarity (e.g. ordinary dark-mode `#16181c` buttons on dark X
 * must be healed under a Light theme, while white `#eff3f4` pills stay inverted).
 */
export function isIntentionalInvertedPill(
  el: Element,
  bg: RgbaColor,
  fg: RgbaColor | null,
  rect?: DOMRect,
  hostScheme?: ThemeColorScheme,
  view?: Pick<Window, 'getComputedStyle'>,
  neutralMaxChroma?: number,
): boolean {
  if (hostScheme !== undefined && colorSchemeOf(bg) === hostScheme) {
    return false;
  }
  const isDirectControl = isDirectInteractiveControl(el);
  const hasText = hasDirectText(el);
  if (!isDirectControl && el.childElementCount === 0 && !hasText) {
    return false;
  }
  const control = isDirectControl ? el : el.closest(INTERACTIVE_CONTROL_SELECTOR);
  if (!control) {
    return false;
  }
  if (control.childElementCount > 0 && control.querySelector(BLOCK_CONTENT_SELECTOR) !== null) {
    return false;
  }
  let box = rect;
  const isCompactBox = (b: DOMRect): boolean =>
    b.width > 0 && b.height > 0 && b.height <= 64 && b.width <= 360;
  // Never let a large card-wrapping `<a>` exempt an arbitrary inner badge/strip.
  if (
    !isDirectControl &&
    control.localName === 'a' &&
    !isCompactBox(control.getBoundingClientRect())
  ) {
    return false;
  }

  let effectiveFg = fg;
  if (!hasText) {
    const svg = el.childElementCount > 0 ? el.querySelector('svg') : null;
    if (svg) {
      box ??= el.getBoundingClientRect();
      if (!isCompactBox(box)) {
        return false;
      }
      const resolvedView = view ?? el.ownerDocument?.defaultView ?? globalThis;
      const icon = inspectMonochromeSvgIcon(
        svg,
        resolvedView,
        neutralMaxChroma === undefined ? undefined : { neutralMaxChroma },
      );
      if (icon) {
        effectiveFg = icon.color;
      }
    } else if (!isDirectControl) {
      return false;
    }
  }
  if (effectiveFg && rgbaContrastRatio(effectiveFg, bg) >= 5.5) {
    box ??= el.getBoundingClientRect();
    return isCompactBox(box);
  }
  return false;
}

/**
 * Walks ancestors across Shadow DOM boundaries to compute the true opaque
 * backdrop color behind `el`, ending at `fallbackBg`. Accepts an optional
 * per-pass cache to avoid redundant `getComputedStyle` walks on shared ancestors.
 */
export function resolveEffectiveBackground(
  el: Element,
  view: Pick<Window, 'getComputedStyle'>,
  fallbackBg: RgbaColor,
  cache?: Map<Element, RgbaColor>,
): RgbaColor {
  const cached = cache?.get(el);
  if (cached) {
    return cached;
  }
  const chain: Array<{ node: Element; bg: RgbaColor | null }> = [];
  let current: Element | null = el;
  let base: RgbaColor = fallbackBg;
  let steps = 0;

  while (current && steps < 25) {
    steps++;
    const hit = cache?.get(current);
    if (hit) {
      base = hit;
      break;
    }
    const bg = parseCssColor(view.getComputedStyle(current).backgroundColor);
    const visible = bg && bg.a > 0.005 ? bg : null;
    chain.push({ node: current, bg: visible });
    if (visible && visible.a >= 0.99) {
      break;
    }
    current = parentAcrossShadows(current);
  }

  let backdrop = base;
  for (let i = chain.length - 1; i >= 0; i--) {
    const entry = chain[i];
    if (!entry) {
      continue;
    }
    if (entry.bg) {
      backdrop = compositeOver(entry.bg, backdrop);
    }
    cache?.set(entry.node, backdrop);
  }
  return backdrop;
}

type BrandSvgShapeMode = 'brand-f' | 'brand-s' | 'brand-fs';

interface BrandSvgShapeHeal {
  readonly el: Element;
  readonly mode: BrandSvgShapeMode;
}

/**
 * Inspects compact `<svg>` elements (including multi-color progress meters and
 * spinners) for individual shapes whose computed `fill` or `stroke` matches a
 * declared host brand hue and has not already been remapped to `palette.accent`.
 */
function inspectBrandSvgShapes(
  svg: Element,
  svgStyle: CSSStyleDeclaration,
  view: Pick<Window, 'getComputedStyle'>,
  brandOklch: readonly OklchColor[],
  paletteAccentRgba: RgbaColor,
  paletteAccentSoftRgba: RgbaColor,
  shapes: readonly Element[],
  hostScheme?: ThemeColorScheme,
): BrandSvgShapeHeal[] | null {
  if (brandOklch.length === 0) {
    return null;
  }
  const rootPaint = readSvgRootPaint(svg, svgStyle);
  if (!rootPaint) {
    return null;
  }
  const { svgOpacity, rawSvgColor, svgColor, inheritedSvgFill, inheritedSvgStroke } = rootPaint;

  const hits: BrandSvgShapeHeal[] = [];
  for (const shape of shapes) {
    const shapeStyle = view.getComputedStyle(shape);
    if (isStyleHidden(shapeStyle)) {
      continue;
    }
    if (svgOpacity * parseOpacityFactor(shapeStyle.opacity) < 0.05) {
      continue;
    }
    const shapeColor =
      shapeStyle.color === rawSvgColor ? svgColor : (parseCssColor(shapeStyle.color) ?? svgColor);
    const fillRes = readSvgChannel(shape, shapeStyle, 'fill', shapeColor, 1);
    let shapeFill: RgbaColor | null = null;
    if (fillRes.kind === 'paint') {
      shapeFill = fillRes.color;
    } else if (fillRes.kind === 'empty' && !hasNonPaintFillAncestor(shape, svg)) {
      shapeFill = inheritedSvgFill;
    }

    let strokeRes = readSvgChannel(shape, shapeStyle, 'stroke', shapeColor, 1);
    if (strokeRes.kind === 'empty') {
      strokeRes = findInheritedGroupStroke(shape, svg, view, shapeColor, 1);
    }
    let shapeStroke: RgbaColor | null = null;
    if (strokeRes.kind === 'paint') {
      shapeStroke = strokeRes.color;
    } else if (strokeRes.kind === 'empty') {
      shapeStroke = inheritedSvgStroke;
    }

    const fillBrand =
      shapeFill !== null &&
      matchUnmappedBrand(
        shapeFill,
        brandOklch,
        paletteAccentRgba,
        paletteAccentSoftRgba,
        undefined,
        hostScheme,
      ) !== null;
    const strokeBrand =
      shapeStroke !== null &&
      matchUnmappedBrand(
        shapeStroke,
        brandOklch,
        paletteAccentRgba,
        paletteAccentSoftRgba,
        undefined,
        hostScheme,
      ) !== null;
    if (fillBrand || strokeBrand) {
      let mode: BrandSvgShapeMode = 'brand-s';
      if (fillBrand && strokeBrand) {
        mode = 'brand-fs';
      } else if (fillBrand) {
        mode = 'brand-f';
      }
      hits.push({ el: shape, mode });
    }
  }
  return hits.length > 0 && isIconSized(svg, svgStyle) ? hits : null;
}

const WHITE_RGBA: RgbaColor = { r: 255, g: 255, b: 255, a: 1 };
const DARK_RGBA: RgbaColor = { r: 17, g: 17, b: 17, a: 1 };

function buildHealerCss(palette: ThemePalette, dynamicRings?: ReadonlyMap<string, string>): string {
  const accentSoft = softBrandAccent(palette);
  const skeletonTone = mixHex(palette.surfaceAlt, palette.border, 0.6);
  const interactiveHover =
    ':is(a, button, [role="button"]):hover:not(:disabled, [aria-disabled="true"])';
  const canvasHover = mixHex(
    palette.background,
    palette.text,
    palette.colorScheme === 'dark' ? 0.12 : 0.08,
  );
  const surfaceHover = mixHex(palette.surface, palette.text, 0.08);
  const surfaceAltHover = mixHex(palette.surfaceAlt, palette.text, 0.1);
  const accentHover = accentHoverColor(palette.accent, palette.colorScheme, 0.14);
  const accentSoftHover = mixHex(accentSoft, palette.text, 0.1);
  const invertedHover = mixHex(palette.text, palette.background, 0.14);
  const rules = [
    `[${HEAL_BG_ATTR}="canvas"] { background-color: var(--fs-reveal-canvas, ${palette.background}) !important; }`,
    `[${HEAL_BG_ATTR}="surface"] { background-color: ${palette.surface} !important; }`,
    `[${HEAL_BG_ATTR}="surface-alt"] { background-color: ${palette.surfaceAlt} !important; }`,
    `[${HEAL_BG_ATTR}="accent"] { background-color: ${palette.accent} !important; }`,
    `[${HEAL_BG_ATTR}="accent-soft"] { background-color: ${accentSoft} !important; }`,
    `[${HEAL_BG_ATTR}="inverted"] { background-color: ${palette.text} !important; border-color: ${palette.text} !important; color: ${palette.background} !important; --fs-heal-ink: ${palette.background}; }`,
    `${interactiveHover}[${HEAL_BG_ATTR}="canvas"] { background-color: ${canvasHover} !important; }`,
    `${interactiveHover}[${HEAL_BG_ATTR}="surface"] { background-color: ${surfaceHover} !important; }`,
    `${interactiveHover}[${HEAL_BG_ATTR}="surface-alt"] { background-color: ${surfaceAltHover} !important; }`,
    `${interactiveHover}[${HEAL_BG_ATTR}="accent"] { background-color: ${accentHover} !important; }`,
    `${interactiveHover}[${HEAL_BG_ATTR}="accent-soft"] { background-color: ${accentSoftHover} !important; }`,
    `${interactiveHover}[${HEAL_BG_ATTR}="inverted"] { background-color: ${invertedHover} !important; border-color: ${invertedHover} !important; }`,
    `[${HEAL_FG_ATTR}="text"] { color: ${palette.text} !important; --fs-heal-ink: ${palette.text}; }`,
    `[${HEAL_FG_ATTR}="muted"] { color: ${palette.textMuted} !important; --fs-heal-ink: ${palette.textMuted}; }`,
    `[${HEAL_FG_ATTR}="skeleton"] { color: ${skeletonTone} !important; --fs-heal-ink: ${skeletonTone}; }`,
    `[${HEAL_FG_ATTR}="accent"] { color: ${palette.accent} !important; --fs-heal-ink: ${palette.accent}; }`,
    `[${HEAL_FG_ATTR}="inverted"] { color: ${palette.background} !important; --fs-heal-ink: ${palette.background}; }`,
    `[${HEAL_FG_ATTR}="contrast-light"] { color: #ffffff !important; --fs-heal-ink: #ffffff; }`,
    `[${HEAL_FG_ATTR}="contrast-dark"] { color: #111111 !important; --fs-heal-ink: #111111; }`,
    `svg[${HEAL_FG_ATTR}][${HEAL_SVG_ATTR}*="f"]:not([fill="none" i], [fill="transparent" i]) { fill: var(--fs-heal-ink) !important; }`,
    `svg[${HEAL_FG_ATTR}][${HEAL_SVG_ATTR}*="f"] :is(g, ${SVG_SHAPE_SELECTOR})[fill]:not([fill="none" i], [fill="transparent" i], ${SVG_NON_RENDERED_DESCENDANT}) { fill: var(--fs-heal-ink) !important; }`,
    `svg[${HEAL_FG_ATTR}][${HEAL_SVG_ATTR}*="f"] :is(${SVG_SHAPE_SELECTOR}):not([fill="none" i], [fill="transparent" i], [fill="none" i] *, [fill="transparent" i] *, ${SVG_NON_RENDERED_DESCENDANT}) { fill: var(--fs-heal-ink) !important; }`,
    `svg[${HEAL_FG_ATTR}][${HEAL_SVG_ATTR}*="S"] { stroke: var(--fs-heal-ink) !important; }`,
    `svg[${HEAL_FG_ATTR}]:is([${HEAL_SVG_ATTR}*="s"], [${HEAL_SVG_ATTR}*="S"]) :is(g, ${SVG_SHAPE_SELECTOR})[stroke]:not([stroke="none" i], [stroke="transparent" i], ${SVG_NON_RENDERED_DESCENDANT}) { stroke: var(--fs-heal-ink) !important; }`,
    `svg[${HEAL_FG_ATTR}][${HEAL_SVG_ATTR}="S"] :is(${SVG_SHAPE_SELECTOR}):not([stroke="none" i], [stroke="transparent" i], ${SVG_NON_RENDERED_DESCENDANT}) { stroke: var(--fs-heal-ink) !important; }`,
    `[${HEAL_SVG_ATTR}="brand-f"] { fill: ${palette.accent} !important; }`,
    `[${HEAL_SVG_ATTR}="brand-s"] { stroke: ${palette.accent} !important; }`,
    `[${HEAL_SVG_ATTR}="brand-fs"] { fill: ${palette.accent} !important; stroke: ${palette.accent} !important; }`,
    `[${HEAL_BORDER_ATTR}="1"] { border-color: ${palette.border} !important; }`,
    `[${HEAL_BORDER_ATTR}="accent"] { border-color: ${palette.accent} !important; }`,
    `[${HEAL_BORDER_ATTR}="outline-accent"] { outline-color: ${palette.accent} !important; }`,
    `[${HEAL_BORDER_ATTR}="accent-both"] { border-color: ${palette.accent} !important; outline-color: ${palette.accent} !important; }`,
  ];
  if (dynamicRings) {
    for (const [shadow, token] of dynamicRings) {
      if (isSafeBoxShadowValue(shadow)) {
        rules.push(`[${HEAL_RING_ATTR}="${token}"] { box-shadow: ${shadow} !important; }`);
      }
    }
  }
  // Single clean attribute selectors inside `@layer fs-healer` strictly outrank
  // `fs-finish`, `fs-reveal`, `fs-mapping`, and `fs-adaptive` without specificity hacks.
  return withThemeLayerOrder([wrapThemeLayer('fs-healer', rules.join('\n'))]);
}

type HealBgRole = 'canvas' | 'surface' | 'surface-alt' | 'accent' | 'accent-soft' | 'inverted';
type HealFgRole =
  | 'muted'
  | 'text'
  | 'skeleton'
  | 'accent'
  | 'inverted'
  | 'contrast-light'
  | 'contrast-dark';
type HealBorderRole = '1' | 'accent' | 'outline-accent' | 'accent-both';

interface PlannedHeal {
  readonly el: Element;
  readonly bgRole?: HealBgRole;
  readonly fgRole?: HealFgRole;
  readonly svgMode?: SvgPaintMode;
  readonly brandSvgShapes?: readonly BrandSvgShapeHeal[];
  readonly borderRole?: HealBorderRole;
  readonly ringShadow?: string;
  readonly markOverlay?: boolean;
  readonly clear?: boolean;
}

const MAX_SHADOW_REMAP_CACHE = 256;
const RING_FOCUS_EVENTS = ['focusin', 'focusout'] as const;

function pruneDisconnected(set: Set<Element>): void {
  for (const el of set) {
    if (!el.isConnected) {
      set.delete(el);
    }
  }
}

/**
 * Creates a reversible, viewport-budgeted real-time self-healer bound to `env`.
 */
export function createThemeHealer(
  env: DomEnvironment,
  parentScope: Scope,
  options: ThemeHealerOptions = {},
): ThemeHealer {
  const scope = parentScope.child();
  const healedElements = new Set<Element>();
  // Targets that have been brand-healed remain watched while connected so
  // interactive controls (toggle switches, tabs, meters) heal cleanly across
  // ON -> OFF -> ON round-trip transitions without leaking detached nodes.
  const brandWatchedElements = new Set<Element>();
  // Ring-healed targets also listen for focusin/focusout because CSS `:focus`
  // rules (e.g. `focus:shadow-none`) change `box-shadow` without mutating attributes.
  const ringWatchedElements = new Set<Element>();
  const focusWatchedRoots = new Set<Document | ShadowRoot>();
  let watchedBrandNodes = new WeakSet<Element>();
  const watchedControlToTargets = new Map<Element, Set<Element>>();
  const brandRecheckQueue = new Set<Element>();
  const pendingQueue = new Set<Element>();
  const dynamicRings = new Map<string, string>();
  const shadowRemapCache = new Map<string, string | null>();
  let shadowRemapOptions: HealedBoxShadowOptions | null = null;
  const mediaList = options.mediaPreserveSelectors ?? [];
  // Only root/document-scoped media selectors (`html[...]`, `:root`) can flip
  // exclusion status on SPA route changes without DOM mutations.
  const hasRootScopedMediaPreserve = mediaList.some((sel) =>
    /(?:^|[\s,(])(?:html|:root)\b/i.test(sel),
  );
  // Split `mediaList` into self-or-ancestor selectors (`S`) and strict-ancestor
  // container bases (`S` stripped from `S *`). Evaluating `el.closest(S)` /
  // `el.parentElement?.closest(S)` runs in O(D) instead of O(D^2) for `S *`,
  // and lets top-down walks prune descendants at container `S` in O(1).
  const splitMedia = splitMediaPreserveSelectors(mediaList);
  const dynamicPreserveAttrs = extractDynamicPreserveAttrs(mediaList);
  const mediaSelfOrAncestorSelector = splitMedia.self.join(', ');
  const mediaStrictAncestorSelector = splitMedia.strictChildren.join(', ');
  const hasMediaPreserve = Boolean(mediaSelfOrAncestorSelector || mediaStrictAncestorSelector);
  const shellSelectors = options.transparentShellSelectors ?? [];
  const brandOklch = parseBrandColorsOklch(options.brandColors);
  const neutralMaxChroma = options.neutralMaxChroma ?? DEFAULT_NEUTRAL_MAX_CHROMA;

  let activePalette: ThemePalette | null = null;
  let activeHostScheme: ThemeColorScheme | undefined;
  let backdropActive = false;
  let paletteBgRgba: RgbaColor = { r: 255, g: 255, b: 255, a: 1 };
  let paletteTextRgba: RgbaColor = { r: 0, g: 0, b: 0, a: 1 };
  let paletteMutedRgba: RgbaColor = { r: 100, g: 100, b: 100, a: 1 };
  let bgRoleRgba: Record<HealBgRole, RgbaColor> = {
    canvas: { r: 255, g: 255, b: 255, a: 1 },
    surface: { r: 255, g: 255, b: 255, a: 1 },
    'surface-alt': { r: 245, g: 245, b: 245, a: 1 },
    accent: { r: 59, g: 130, b: 246, a: 1 },
    'accent-soft': { r: 147, g: 197, b: 253, a: 1 },
    inverted: { r: 0, g: 0, b: 0, a: 1 },
  };
  let styleScope: Scope | undefined;
  let brandAttrObserver: MutationObserver | undefined;
  let brandRecheckTimer: ReturnType<typeof setTimeout> | undefined;
  let scheduledHandle: { readonly kind: 'idle' | 'timeout'; readonly id: number } | undefined;
  let darkReaderWaitUntil: number | undefined;
  let disposed = false;

  const syncHealerStyle = (): void => {
    styleScope?.dispose();
    styleScope = undefined;
    if (!activePalette || disposed) {
      return;
    }
    const nextScope = scope.child();
    styleScope = nextScope;
    addStyleAcrossRoots(nextScope, HEALER_STYLE_ID, buildHealerCss(activePalette, dynamicRings), {
      doc: env.doc,
      env,
    });
  };

  const isTransparentShell = (el: Element): boolean => {
    if (!backdropActive) {
      return false;
    }
    if (el.hasAttribute(SHELL_ATTR)) {
      return true;
    }
    if (shellSelectors.length === 0) {
      return false;
    }
    for (const sel of shellSelectors) {
      try {
        if (el.matches(sel)) {
          return true;
        }
      } catch {
        // Ignore selectors unsupported by non-browser test DOM engines (e.g. `:has()`).
      }
    }
    return false;
  };

  const isBaseExcluded = (el: Element): boolean =>
    (el.namespaceURI === SVG_NS && el.localName !== 'svg') ||
    HEAL_SKIP_TAGS.has(el.localName) ||
    isOwnUiElement(el);

  const isSelfExcluded = (el: Element): boolean => {
    if (isBaseExcluded(el)) {
      return true;
    }
    if (mediaSelfOrAncestorSelector) {
      try {
        if (el.matches(mediaSelfOrAncestorSelector)) {
          return true;
        }
      } catch {
        // Ignore invalid custom media preserve selector.
      }
    }
    return false;
  };

  const isMediaChildrenExcluded = (el: Element): boolean => {
    if (!mediaStrictAncestorSelector) {
      return false;
    }
    try {
      return el.matches(mediaStrictAncestorSelector);
    } catch {
      // Ignore invalid custom media preserve selector.
      return false;
    }
  };

  const isMediaPreserved = (el: Element): boolean => {
    if (!hasMediaPreserve) {
      return false;
    }
    try {
      if (mediaSelfOrAncestorSelector && el.closest(mediaSelfOrAncestorSelector) !== null) {
        return true;
      }
      if (
        mediaStrictAncestorSelector &&
        el.parentElement !== null &&
        el.parentElement.closest(mediaStrictAncestorSelector) !== null
      ) {
        return true;
      }
    } catch {
      // Ignore invalid custom media preserve selector.
    }
    return false;
  };

  const isEntryExcluded = (el: Element): boolean => {
    if (isBaseExcluded(el) || el.closest(OWN_UI_SELECTOR)) {
      return true;
    }
    return isMediaPreserved(el);
  };

  const clearElementHeal = (el: Element): void => {
    for (const attr of ALL_HEAL_ATTRS) {
      el.removeAttribute(attr);
    }
  };

  const stripHealAttr = (el: Element, attr: (typeof ALL_HEAL_ATTRS)[number]): void => {
    if (!el.hasAttribute(attr)) {
      return;
    }
    el.removeAttribute(attr);
    if (!ALL_HEAL_ATTRS.some((other) => other !== attr && el.hasAttribute(other))) {
      healedElements.delete(el);
    }
  };

  function handleRingFocusChange(event: Event): void {
    const target = event.target;
    if (target instanceof Element && ringWatchedElements.has(target)) {
      scheduleBrandRecheck(target);
    }
  }

  const unwatchFocusRoot = (root: Document | ShadowRoot): void => {
    for (const evt of RING_FOCUS_EVENTS) {
      root.removeEventListener(evt, handleRingFocusChange);
    }
    focusWatchedRoots.delete(root);
  };

  const unwatchAllFocusRoots = (): void => {
    for (const root of focusWatchedRoots) {
      for (const evt of RING_FOCUS_EVENTS) {
        root.removeEventListener(evt, handleRingFocusChange);
      }
    }
    focusWatchedRoots.clear();
  };

  const resetBrandObserver = (): void => {
    brandAttrObserver?.disconnect();
    brandAttrObserver = undefined;
    unwatchAllFocusRoots();
    watchedBrandNodes = new WeakSet<Element>();
    watchedControlToTargets.clear();
    brandRecheckQueue.clear();
    if (brandRecheckTimer !== undefined) {
      clearTimeout(brandRecheckTimer);
      brandRecheckTimer = undefined;
    }
  };

  const pruneHealed = (): void => {
    if (
      healedElements.size < MAX_HEALED_BEFORE_PRUNE &&
      brandWatchedElements.size < MAX_HEALED_BEFORE_PRUNE &&
      ringWatchedElements.size < MAX_HEALED_BEFORE_PRUNE &&
      watchedControlToTargets.size < MAX_HEALED_BEFORE_PRUNE &&
      focusWatchedRoots.size === 0
    ) {
      return;
    }
    if (
      healedElements.size >= MAX_HEALED_BEFORE_PRUNE ||
      brandWatchedElements.size >= MAX_HEALED_BEFORE_PRUNE ||
      ringWatchedElements.size >= MAX_HEALED_BEFORE_PRUNE ||
      watchedControlToTargets.size >= MAX_HEALED_BEFORE_PRUNE
    ) {
      pruneDisconnected(healedElements);
      pruneDisconnected(brandWatchedElements);
      pruneDisconnected(ringWatchedElements);
      for (const [control, targets] of watchedControlToTargets) {
        if (!control.isConnected) {
          watchedControlToTargets.delete(control);
          continue;
        }
        for (const target of targets) {
          if (!target.isConnected || !brandWatchedElements.has(target)) {
            targets.delete(target);
          }
        }
        if (targets.size === 0) {
          watchedControlToTargets.delete(control);
        }
      }
    }
    if (ringWatchedElements.size === 0) {
      unwatchAllFocusRoots();
    } else {
      for (const root of focusWatchedRoots) {
        if (
          root.nodeType === Node.DOCUMENT_FRAGMENT_NODE &&
          !(root as ShadowRoot).host?.isConnected
        ) {
          unwatchFocusRoot(root);
        }
      }
    }
  };

  const clearAllHeals = (): void => {
    for (const el of healedElements) {
      clearElementHeal(el);
    }
    healedElements.clear();
    brandWatchedElements.clear();
    ringWatchedElements.clear();
    dynamicRings.clear();
    shadowRemapCache.clear();
    shadowRemapOptions = null;
    pendingQueue.clear();
    resetBrandObserver();
  };

  const cancelScheduled = (): void => {
    if (scheduledHandle === undefined) {
      return;
    }
    if (scheduledHandle.kind === 'idle' && typeof globalThis.cancelIdleCallback === 'function') {
      globalThis.cancelIdleCallback(scheduledHandle.id);
    } else {
      clearTimeout(scheduledHandle.id);
    }
    scheduledHandle = undefined;
  };

  const pickContrastingFgRole = (
    fg: RgbaColor,
    effectiveBg: RgbaColor,
    minRatio: number,
  ): HealFgRole | undefined => {
    const ratio = rgbaContrastRatio(fg, effectiveBg);
    if (ratio >= minRatio) {
      return undefined;
    }
    const fgOklch = rgbToOklch(fg);
    const isNeutral = isNeutralColor(fg, neutralMaxChroma, fgOklch);
    const wasMuted = isNeutral && fgOklch.L > 0.3 && fgOklch.L < 0.72;
    const mutedRatio = rgbaContrastRatio(paletteMutedRgba, effectiveBg);
    const textRatio = rgbaContrastRatio(paletteTextRgba, effectiveBg);
    if (wasMuted && mutedRatio >= minRatio) {
      return 'muted';
    }
    if (textRatio >= minRatio) {
      return 'text';
    }
    // When even `palette.text` fails WCAG AA against this backdrop (e.g. a
    // high-chroma custom theme or chromatic link collision), fall back to
    // crisp `#ffffff` or `#111111` — whichever maximizes readability.
    const whiteRatio = rgbaContrastRatio(WHITE_RGBA, effectiveBg);
    const darkRatio = rgbaContrastRatio(DARK_RGBA, effectiveBg);
    const bestFallbackRole: HealFgRole =
      whiteRatio >= darkRatio ? 'contrast-light' : 'contrast-dark';
    const bestFallbackRatio = Math.max(whiteRatio, darkRatio);
    if (bestFallbackRatio > ratio + 0.5) {
      return bestFallbackRole;
    }
    return textRatio > ratio + 0.5 ? 'text' : undefined;
  };

  const isAlreadyActiveAccent = (col: RgbaColor): boolean =>
    sameRgbaApprox(col, bgRoleRgba.accent, 12) ||
    sameRgbaApprox(col, bgRoleRgba['accent-soft'], 12);

  const isPaletteSurfaceBg = (col: RgbaColor, tolerance: number): boolean =>
    sameRgbaApprox(col, bgRoleRgba.canvas, tolerance) ||
    sameRgbaApprox(col, bgRoleRgba.surface, tolerance) ||
    sameRgbaApprox(col, bgRoleRgba['surface-alt'], tolerance);

  const matchBrand = (col: RgbaColor, oklch?: OklchColor) =>
    matchUnmappedBrand(
      col,
      brandOklch,
      bgRoleRgba.accent,
      bgRoleRgba['accent-soft'],
      oklch,
      activeHostScheme,
    );

  const resolveBorderRole = (
    style: CSSStyleDeclaration,
    colorScheme: ThemeColorScheme,
    skipNeutralBorder = false,
  ): HealBorderRole | undefined => {
    if (skipNeutralBorder && brandOklch.length === 0) {
      return undefined;
    }
    let hasNeutralBorder = false;
    let hasBrandBorder = false;
    let lastColorStr = '';
    for (const [widthProp, colorProp] of BORDER_SIDES) {
      if (!hasPositiveCssPx(style[widthProp])) {
        continue;
      }
      const rawColor = style[colorProp];
      if (!rawColor || rawColor === lastColorStr) {
        continue;
      }
      lastColorStr = rawColor;
      const borderCol = parseCssColor(rawColor);
      if (!borderCol) {
        continue;
      }
      const borderOklch = rgbToOklch(borderCol);
      if (borderCol.a >= 0.35 && matchBrand(borderCol, borderOklch)) {
        hasBrandBorder = true;
        break;
      }
      if (
        !skipNeutralBorder &&
        !hasNeutralBorder &&
        !isAlreadyActiveAccent(borderCol) &&
        isOppositePolarityNeutral(borderCol, colorScheme, borderOklch, neutralMaxChroma)
      ) {
        hasNeutralBorder = true;
      }
    }

    let hasBrandOutline = false;
    if (
      brandOklch.length > 0 &&
      style.outlineStyle !== 'none' &&
      hasPositiveCssPx(style.outlineWidth)
    ) {
      const outlineCol = parseCssColor(style.outlineColor);
      if (outlineCol && outlineCol.a >= 0.35 && matchBrand(outlineCol)) {
        hasBrandOutline = true;
      }
    }

    if (hasBrandBorder && hasBrandOutline) {
      return 'accent-both';
    }
    if (hasBrandBorder) {
      return 'accent';
    }
    if (hasBrandOutline) {
      return 'outline-accent';
    }
    return hasNeutralBorder ? '1' : undefined;
  };

  const isHealerActive = (): boolean => activePalette !== null || backdropActive;

  // Dark Reader paints every element `#181a1b` in a new tab until it sees our lock meta and
  // withdraws. Colors measured in that window are not the host's, and heals based on them would
  // stick (every compact link reads as an inverted button), so hold off. Bounded, in case a
  // version ignores the lock. Without a palette there is no lock, and no color heals either.
  const isDarkReaderPainting = (): boolean => {
    if (!activePalette || !env.doc.head?.querySelector(DARKREADER_STYLE_SELECTOR)) {
      darkReaderWaitUntil = undefined;
      return false;
    }
    darkReaderWaitUntil ??= performance.now() + DARK_READER_MAX_WAIT_MS;
    return performance.now() < darkReaderWaitUntil;
  };

  // Pure read phase: computes needed attribute writes without mutating the DOM.
  const planElementHeal = (
    el: Element,
    bgCache: Map<Element, RgbaColor>,
    checkAncestors: boolean,
  ): PlannedHeal | null => {
    const palette = activePalette;
    if ((!palette && !backdropActive) || !el.isConnected) {
      return null;
    }
    if (checkAncestors ? isEntryExcluded(el) : isSelfExcluded(el)) {
      return null;
    }
    const view = el.ownerDocument?.defaultView ?? env.doc.defaultView ?? globalThis;
    const style = view.getComputedStyle(el);
    if (isStyleHidden(style)) {
      return null;
    }

    // Site Default + Live Backdrop (`palette === null`): run lightweight floating-overlay
    // detection only without injecting healer CSS or modifying any host colors.
    if (!palette) {
      if (el.localName === 'svg' || el.hasAttribute(OVERLAY_ATTR)) {
        return null;
      }
      const isPositioned = style.position === 'absolute' || style.position === 'fixed';
      if (!isPositioned || isTransparentShell(el)) {
        return null;
      }
      const bg = parseCssColor(style.backgroundColor);
      return (!bg || bg.a < 0.05) && isFloatingOverlaySurface(el, style, view)
        ? { el, markOverlay: true }
        : null;
    }

    // `<svg>` icons & compact brand-colored meters/spinners: never touch backgrounds/borders
    // or disabled controls.
    if (el.localName === 'svg') {
      if (el.hasAttribute(HEAL_SVG_ATTR)) {
        // Strip stale SVG heal if the enclosing control became disabled.
        return el.closest(DISABLED_CONTROL_SELECTOR) ? { el, clear: true } : null;
      }
      const shapes = collectIconShapes(el);
      if (!shapes) {
        return null;
      }
      const icon = inspectMonochromeSvgIcon(el, view, {
        svgStyle: style,
        checkSize: false,
        precollectedShapes: shapes,
        neutralMaxChroma,
      });
      if (icon) {
        const parent = parentAcrossShadows(el);
        const effectiveBg = parent
          ? resolveEffectiveBackground(parent, view, paletteBgRgba, bgCache)
          : paletteBgRgba;
        const fgRole = pickContrastingFgRole(icon.color, effectiveBg, MIN_ICON_CONTRAST);
        if (!fgRole || el.closest(DISABLED_CONTROL_SELECTOR) || !isIconSized(el, style)) {
          return null;
        }
        return { el, fgRole, svgMode: icon.mode };
      }
      if (brandOklch.length > 0 && !el.closest(DISABLED_CONTROL_SELECTOR)) {
        const brandSvgShapes = inspectBrandSvgShapes(
          el,
          style,
          view,
          brandOklch,
          bgRoleRgba.accent,
          bgRoleRgba['accent-soft'],
          shapes,
          activeHostScheme,
        );
        if (brandSvgShapes) {
          return { el, brandSvgShapes };
        }
      }
      return null;
    }

    const bg = parseCssColor(style.backgroundColor);
    const fg = parseCssColor(style.color);

    const existingBgRole = el.getAttribute(HEAL_BG_ATTR);
    let bgRole: HealBgRole | undefined;
    let keptDarkSurface = false;
    const isPositioned = style.position === 'absolute' || style.position === 'fixed';
    let markOverlay =
      backdropActive &&
      isPositioned &&
      (!bg || bg.a < 0.05) &&
      !el.hasAttribute(OVERLAY_ATTR) &&
      !isTransparentShell(el) &&
      isFloatingOverlaySurface(el, style, view);
    if (bg && bg.a >= 0.35 && !isTransparentShell(el)) {
      const bgOklch = rgbToOklch(bg);
      let desiredBgRole: HealBgRole | undefined;
      const alreadyInvertedHeal =
        existingBgRole === 'inverted' && sameRgbaApprox(bg, bgRoleRgba.inverted, 2);
      const alreadyMappedInvertedPill =
        !alreadyInvertedHeal &&
        activeHostScheme !== undefined &&
        activeHostScheme !== palette.colorScheme &&
        sameRgbaApprox(bg, bgRoleRgba.inverted, 2) &&
        fg !== null &&
        sameRgbaApprox(fg, paletteBgRgba, 2) &&
        isIntentionalInvertedPill(el, bg, fg, undefined, undefined, view, neutralMaxChroma);
      const isTranslucentDarkOverlayControl =
        palette.colorScheme === 'light' &&
        bg.a < 0.72 &&
        colorSchemeOf(bg, bgOklch) === 'dark' &&
        (isDirectInteractiveControl(el) ||
          el.getAttribute('role') === 'slider' ||
          el.closest(INTERACTIVE_CONTROL_SELECTOR) !== null);
      if (alreadyInvertedHeal || alreadyMappedInvertedPill || isTranslucentDarkOverlayControl) {
        desiredBgRole = undefined;
      } else if (
        !isAlreadyActiveAccent(bg) &&
        isOppositePolaritySurfaceLeak(
          bg,
          activeHostScheme,
          palette.colorScheme,
          bgOklch,
          neutralMaxChroma,
        ) &&
        !isIntentionalInvertedPill(el, bg, fg, undefined, activeHostScheme, view, neutralMaxChroma)
      ) {
        const role = el.getAttribute('role') ?? '';
        if (INPUT_TAGS.has(el.localName) || role === 'searchbox' || role === 'combobox') {
          desiredBgRole = 'surface-alt';
        } else if (bg.a >= 0.95 && isCanvasWashContainer(el, style, view)) {
          desiredBgRole = 'canvas';
        } else {
          desiredBgRole = 'surface';
        }
      } else if (
        activeHostScheme !== undefined &&
        activeHostScheme !== palette.colorScheme &&
        bg.a >= 0.95 &&
        !isAlreadyActiveAccent(bg) &&
        isNeutralColor(bg, neutralMaxChroma, bgOklch) &&
        colorSchemeOf(bg, bgOklch) !== activeHostScheme &&
        !sameRgbaApprox(bg, bgRoleRgba.inverted, 12)
      ) {
        // Check O(1) palette surface match before touching `el.style` or calling
        // `isIntentionalInvertedPill` (which runs `closest()`, `querySelector()`, and `getBoundingClientRect()`).
        const isAlreadyPaletteSurface =
          isPaletteSurfaceBg(bg, 6) &&
          (!fg ||
            sameRgbaApprox(fg, paletteTextRgba, 6) ||
            sameRgbaApprox(fg, paletteMutedRgba, 6));
        let hasRawInvertedInlineBg = false;
        if (isAlreadyPaletteSurface && el.hasAttribute('style') && el instanceof HTMLElement) {
          const inlineBgRaw = el.style.backgroundColor;
          const inlineBg = inlineBgRaw ? parseCssColor(inlineBgRaw) : null;
          hasRawInvertedInlineBg =
            inlineBg !== null &&
            inlineBg.a >= 0.95 &&
            isNeutralColor(inlineBg, neutralMaxChroma) &&
            colorSchemeOf(inlineBg) !== activeHostScheme;
        }
        if (
          (hasRawInvertedInlineBg || !isAlreadyPaletteSurface) &&
          isIntentionalInvertedPill(el, bg, fg, undefined, activeHostScheme, view, neutralMaxChroma)
        ) {
          // Cross-polarity inverted CTA pills (e.g. dark-host white Follow/Post buttons under a
          // light theme) remap to `(palette.text, palette.background)` so they never blend into canvas.
          desiredBgRole = 'inverted';
        }
      } else {
        const brandBg = matchBrand(bg, bgOklch);
        if (brandBg) {
          desiredBgRole = brandBg === 'soft' ? 'accent-soft' : 'accent';
        } else if (
          activeHostScheme !== undefined &&
          activeHostScheme === palette.colorScheme &&
          bg.a >= 0.95 &&
          el.hasAttribute('style') &&
          isNeutralColor(bg, neutralMaxChroma, bgOklch)
        ) {
          // Same-polarity inline neutral surfaces (e.g. raw `#000` / `#fff` inline styles under a
          // tinted theme) remap via `mapHostNeutralToPalette` without touching themed elements.
          // Under a Studio backdrop, full-width opaque wash containers with an inline background
          // or background custom property still map to `canvas` (`--fs-reveal-canvas: transparent`)
          // even when their RGB happens to match the palette.
          const matchesPalette = isPaletteSurfaceBg(bg, 6);
          const allowBackdropWash =
            matchesPalette &&
            backdropActive &&
            existingBgRole !== 'canvas' &&
            INLINE_BG_STYLE_RE.test(el.getAttribute('style') ?? '');
          if (!matchesPalette || allowBackdropWash) {
            const mapped = mapHostNeutralToPalette(
              bg,
              activeHostScheme,
              'background',
              palette,
              bgOklch,
            );
            if (mapped === palette.background) {
              if (!matchesPalette || isCanvasWashContainer(el, style, view)) {
                desiredBgRole = 'canvas';
              }
            } else if (mapped === palette.surface || mapped === palette.surfaceAlt) {
              if (isCanvasWashContainer(el, style, view)) {
                desiredBgRole = 'canvas';
              } else if (!matchesPalette) {
                desiredBgRole = mapped === palette.surface ? 'surface' : 'surface-alt';
              }
            }
          }
        }
      }
      // Never turn a same-polarity inline-styled floating overlay transparent by
      // healing it to `'canvas'` under a live backdrop; promote it to opaque
      // `'surface'` and mark `OVERLAY_ATTR` so nested canvas-tier children stay opaque too.
      if (
        desiredBgRole === 'canvas' &&
        backdropActive &&
        isPositioned &&
        !el.hasAttribute(OVERLAY_ATTR) &&
        isFloatingOverlaySurface(el, style, view)
      ) {
        desiredBgRole = 'surface';
        markOverlay = true;
      }
      // Only treat as a pending background change when not already stamped with the
      // same role; if the role is already present yet the computed background is still
      // opposite-polarity (e.g. inline `!important`), leave `plannedBg` unset so text
      // contrast resolves against the true computed backdrop.
      if (desiredBgRole && desiredBgRole !== existingBgRole) {
        bgRole = desiredBgRole;
      }
      if (
        !bgRole &&
        !existingBgRole &&
        isPreservedLightHostDarkSurface(bg, activeHostScheme, palette.colorScheme, bgOklch)
      ) {
        keptDarkSurface = true;
      }
    }

    // Seed `bgCache` with the newly planned healed background (or opaque unhealed bg)
    // immediately so descendant text and icon nodes inspected in the same pre-order
    // pass resolve their backdrop in O(1) without re-reading `getComputedStyle(el)`.
    const plannedBg = bgRole ? bgRoleRgba[bgRole] : undefined;
    if (plannedBg) {
      bgCache.set(el, plannedBg);
    } else if (bg && bg.a >= 0.99) {
      bgCache.set(el, bg);
    }

    let fgRole: HealFgRole | undefined;
    if (fg && fg.a >= 0.3) {
      const isInput = INPUT_TAGS.has(el.localName);
      const directText = isInput ? 'text' : classifyDirectText(el);
      if (directText === 'skeleton') {
        // Block-character loading skeletons (`████`) are intentionally low-contrast bars,
        // not readable prose: never force them to high-contrast text ink, and remap any
        // opposite-polarity block color (including tinted `palette.text`) to a soft skeleton tone.
        if (colorSchemeOf(fg) !== palette.colorScheme) {
          fgRole = 'skeleton';
        }
      } else if (directText === 'text') {
        let effectiveBg: RgbaColor;
        if (plannedBg) {
          effectiveBg = plannedBg;
        } else if (bg && bg.a >= 0.99) {
          effectiveBg = bg;
        } else {
          const parent = parentAcrossShadows(el);
          const parentBg = parent
            ? resolveEffectiveBackground(parent, view, paletteBgRgba, bgCache)
            : paletteBgRgba;
          effectiveBg = bg && bg.a > 0.005 ? compositeOver(bg, parentBg) : parentBg;
          bgCache.set(el, effectiveBg);
        }
        if (matchBrand(fg)) {
          fgRole =
            rgbaContrastRatio(bgRoleRgba.accent, effectiveBg) >= 3.0
              ? 'accent'
              : pickContrastingFgRole(
                  bgRoleRgba.accent,
                  effectiveBg,
                  minTextContrastForStyle(style),
                );
        } else {
          fgRole = pickContrastingFgRole(fg, effectiveBg, minTextContrastForStyle(style));
        }
      }
    }

    const borderRole = resolveBorderRole(style, palette.colorScheme, keptDarkSurface);
    const rawBoxShadow = style.boxShadow;
    let ringShadow: string | undefined;
    if (rawBoxShadow && rawBoxShadow !== 'none' && shadowRemapOptions) {
      let remapped = shadowRemapCache.get(rawBoxShadow);
      if (remapped === undefined) {
        remapped = remapHealedBoxShadow(rawBoxShadow, shadowRemapOptions)?.css ?? null;
        if (shadowRemapCache.size < MAX_SHADOW_REMAP_CACHE) {
          shadowRemapCache.set(rawBoxShadow, remapped);
        }
      }
      ringShadow = remapped ?? undefined;
    }

    if (!bgRole && !fgRole && !borderRole && !ringShadow && !markOverlay) {
      return null;
    }
    return {
      el,
      ...(bgRole ? { bgRole } : {}),
      ...(fgRole ? { fgRole } : {}),
      ...(borderRole ? { borderRole } : {}),
      ...(ringShadow ? { ringShadow } : {}),
      ...(markOverlay ? { markOverlay: true } : {}),
    };
  };

  // Two-pass re-check: clear all queued targets (plus any contrast-healed descendants of
  // bg-healed containers) first so multi-shape SVGs, toggled controls, and nested labels
  // read clean unhealed host styles in one batched pre-order pass (zero layout thrash).
  const flushBrandRecheck = (): void => {
    brandRecheckTimer = undefined;
    if (!activePalette || disposed || brandRecheckQueue.size === 0) {
      brandRecheckQueue.clear();
      return;
    }
    if (isDarkReaderPainting()) {
      brandRecheckTimer = setTimeout(flushBrandRecheck, DARK_READER_RETRY_MS);
      return;
    }
    const targets = [...brandRecheckQueue];
    brandRecheckQueue.clear();
    const toPlan = new Set<Element>();
    const descendantRechecks = new Set<Element>();

    for (const target of targets) {
      healedElements.delete(target);
      if (!target.isConnected) {
        brandWatchedElements.delete(target);
        ringWatchedElements.delete(target);
        continue;
      }
      const hadBgHeal = target.hasAttribute(HEAL_BG_ATTR);
      clearElementHeal(target);
      if (target.namespaceURI === SVG_NS && target.localName !== 'svg') {
        const ownerSvg = target.closest('svg');
        if (ownerSvg) {
          toPlan.add(ownerSvg);
        }
      } else {
        toPlan.add(target);
        if (hadBgHeal && target.childElementCount > 0) {
          for (const child of target.querySelectorAll(`[${HEAL_FG_ATTR}], [${HEAL_SVG_ATTR}]`)) {
            clearElementHeal(child);
            healedElements.delete(child);
            descendantRechecks.add(child);
          }
        }
      }
    }
    if (ringWatchedElements.size === 0 && focusWatchedRoots.size > 0) {
      unwatchAllFocusRoots();
    }
    if (toPlan.size === 0 && descendantRechecks.size === 0) {
      return;
    }
    const bgCache = new Map<Element, RgbaColor>();
    const plans: PlannedHeal[] = [];
    for (const node of toPlan) {
      const plan = planElementHeal(node, bgCache, true);
      if (plan) {
        plans.push(plan);
      }
    }
    for (const child of descendantRechecks) {
      if (!toPlan.has(child)) {
        const plan = planElementHeal(child, bgCache, true);
        if (plan) {
          plans.push(plan);
        }
      }
    }
    if (plans.length > 0) {
      applyPlans(plans);
    }
  };

  const scheduleBrandRecheck = (target: Element): void => {
    if (!activePalette || disposed) {
      return;
    }
    brandRecheckQueue.add(target);
    if (brandRecheckTimer === undefined) {
      brandRecheckTimer = setTimeout(flushBrandRecheck, 0);
    }
  };

  const observeBrandNode = (node: Element): void => {
    if (!brandAttrObserver || watchedBrandNodes.has(node)) {
      return;
    }
    watchedBrandNodes.add(node);
    brandAttrObserver.observe(node, { attributes: true, attributeFilter: BRAND_RECHECK_ATTRS });
  };

  const linkBrandAnchor = (anchor: Element | null, target: Element): void => {
    if (!anchor || anchor === target) {
      return;
    }
    let set = watchedControlToTargets.get(anchor);
    if (!set) {
      set = new Set();
      watchedControlToTargets.set(anchor, set);
    }
    set.add(target);
    observeBrandNode(anchor);
  };

  const watchBrandElement = (target: Element): void => {
    brandWatchedElements.add(target);
    if (typeof MutationObserver !== 'function') {
      return;
    }
    if (!brandAttrObserver) {
      brandAttrObserver = new MutationObserver((records) => {
        for (const record of records) {
          if (record.target.nodeType !== Node.ELEMENT_NODE) {
            continue;
          }
          const el = record.target as Element;
          if (el.isConnected && brandWatchedElements.has(el)) {
            scheduleBrandRecheck(el);
          }
          const controlled = watchedControlToTargets.get(el);
          if (controlled) {
            for (const dependent of controlled) {
              if (dependent.isConnected && brandWatchedElements.has(dependent)) {
                scheduleBrandRecheck(dependent);
              }
            }
          }
        }
      });
    }
    observeBrandNode(target);
    if (target.namespaceURI === SVG_NS && target.localName !== 'svg') {
      linkBrandAnchor(target.closest('svg'), target);
    }
    linkBrandAnchor(target.closest(BRAND_CONTROL_SELECTOR), target);
  };

  const watchRingElement = (target: Element): void => {
    ringWatchedElements.add(target);
    if (!target.isConnected) {
      return;
    }
    const root = target.getRootNode();
    if (root.nodeType !== Node.DOCUMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
      return;
    }
    const typedRoot = root as Document | ShadowRoot;
    if (focusWatchedRoots.has(typedRoot)) {
      return;
    }
    focusWatchedRoots.add(typedRoot);
    for (const evt of RING_FOCUS_EVENTS) {
      typedRoot.addEventListener(evt, handleRingFocusChange);
    }
  };

  const internRingToken = (
    shadow: string,
  ): { readonly token: string; readonly added: boolean } | null => {
    if (!isSafeBoxShadowValue(shadow)) {
      return null;
    }
    const existing = dynamicRings.get(shadow);
    if (existing) {
      return { token: existing, added: false };
    }
    if (dynamicRings.size >= MAX_DYNAMIC_RINGS) {
      return null;
    }
    const token = `r${dynamicRings.size}`;
    dynamicRings.set(shadow, token);
    return { token, added: true };
  };

  // Batched write phase: applies all planned attribute updates in one sweep (zero layout thrash).
  const applyPlans = (plans: readonly PlannedHeal[]): number => {
    let applied = 0;
    let ringSheetDirty = false;
    for (const plan of plans) {
      if (plan.clear) {
        clearElementHeal(plan.el);
        healedElements.delete(plan.el);
        continue;
      }
      if (plan.brandSvgShapes) {
        for (const shapeHeal of plan.brandSvgShapes) {
          if (shapeHeal.el.getAttribute(HEAL_SVG_ATTR) !== shapeHeal.mode) {
            shapeHeal.el.setAttribute(HEAL_SVG_ATTR, shapeHeal.mode);
            healedElements.add(shapeHeal.el);
            watchBrandElement(shapeHeal.el);
            applied++;
          }
        }
        continue;
      }
      let touched = false;
      let isBrandHeal = false;
      let isRingHeal = false;
      if (plan.bgRole && plan.el.getAttribute(HEAL_BG_ATTR) !== plan.bgRole) {
        plan.el.setAttribute(HEAL_BG_ATTR, plan.bgRole);
        touched = true;
        if (plan.bgRole === 'accent' || plan.bgRole === 'accent-soft') {
          isBrandHeal = true;
        }
      }
      if (plan.fgRole && plan.el.getAttribute(HEAL_FG_ATTR) !== plan.fgRole) {
        plan.el.setAttribute(HEAL_FG_ATTR, plan.fgRole);
        touched = true;
        if (plan.fgRole === 'accent') {
          isBrandHeal = true;
        }
      }
      if (plan.svgMode && plan.el.getAttribute(HEAL_SVG_ATTR) !== plan.svgMode) {
        plan.el.setAttribute(HEAL_SVG_ATTR, plan.svgMode);
        touched = true;
      }
      if (plan.borderRole && plan.el.getAttribute(HEAL_BORDER_ATTR) !== plan.borderRole) {
        plan.el.setAttribute(HEAL_BORDER_ATTR, plan.borderRole);
        touched = true;
        if (plan.borderRole !== '1') {
          isBrandHeal = true;
        }
      }
      if (plan.ringShadow) {
        const interned = internRingToken(plan.ringShadow);
        if (interned) {
          if (interned.added) {
            ringSheetDirty = true;
          }
          if (plan.el.getAttribute(HEAL_RING_ATTR) !== interned.token) {
            plan.el.setAttribute(HEAL_RING_ATTR, interned.token);
            touched = true;
            isBrandHeal = true;
            isRingHeal = true;
          }
        }
      }
      if (plan.markOverlay && !plan.el.hasAttribute(OVERLAY_ATTR)) {
        plan.el.setAttribute(OVERLAY_ATTR, '');
        touched = true;
      }
      if (touched) {
        healedElements.add(plan.el);
        if (isBrandHeal) {
          watchBrandElement(plan.el);
        }
        if (isRingHeal) {
          watchRingElement(plan.el);
        }
        applied++;
      }
    }
    if (ringSheetDirty) {
      syncHealerStyle();
    }
    pruneHealed();
    return applied;
  };

  const enqueueSubtree = (
    root: ParentNode,
    limit = 160,
    opts?: {
      readonly visitedShadows?: Set<ShadowRoot>;
      readonly completedSubtrees?: Set<Element>;
      readonly delayMs?: number;
      readonly skipHealed?: boolean;
    },
  ): boolean => {
    if (!isHealerActive() || disposed || pendingQueue.size >= MAX_PENDING_QUEUE) {
      return false;
    }
    const visitedShadows = opts?.visitedShadows;
    const completedSubtrees = opts?.completedSubtrees;
    const skipHealed = opts?.skipHealed === true;
    let added = 0;
    let truncated = false;
    const visit = (node: ParentNode): void => {
      if (added >= limit || pendingQueue.size >= MAX_PENDING_QUEUE) {
        truncated = true;
        return;
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        if (completedSubtrees?.has(el)) {
          return;
        }
        if (el.localName !== 'body' && el.localName !== 'html') {
          if (isSelfExcluded(el)) {
            return;
          }
          if (!pendingQueue.has(el) && !(skipHealed && healedElements.has(el))) {
            pendingQueue.add(el);
            added++;
          }
          if (
            el.localName === 'svg' ||
            (el.firstElementChild === null && !el.shadowRoot) ||
            isMediaChildrenExcluded(el)
          ) {
            return;
          }
          if (el.shadowRoot && !visitedShadows?.has(el.shadowRoot)) {
            visit(el.shadowRoot);
            if (!truncated) {
              visitedShadows?.add(el.shadowRoot);
            }
          }
        }
      }
      for (const child of node.children) {
        if (added >= limit || pendingQueue.size >= MAX_PENDING_QUEUE) {
          truncated = true;
          return;
        }
        visit(child);
      }
    };
    visit(root);
    scheduleFlush(opts?.delayMs);
    return !truncated;
  };

  const flushSlice = (deadline?: IdleDeadline): void => {
    scheduledHandle = undefined;
    if (!isHealerActive() || disposed || pendingQueue.size === 0) {
      return;
    }
    if (isDarkReaderPainting()) {
      scheduleFlush(DARK_READER_RETRY_MS);
      return;
    }
    const started = performance.now();
    const forced = deadline?.didTimeout === true;
    const idleMs = deadline?.timeRemaining() ?? MAX_SLICE_MS;
    const budgetMs = forced ? FORCED_SLICE_MS : Math.min(MAX_SLICE_MS, Math.max(1, idleMs));
    const maxNodes = forced ? MAX_NODES_PER_FORCED_SLICE : MAX_NODES_PER_SLICE;
    const bgCache = new Map<Element, RgbaColor>();
    const plans: PlannedHeal[] = [];
    let processed = 0;
    for (const el of pendingQueue) {
      pendingQueue.delete(el);
      if (el.isConnected) {
        const plan = planElementHeal(el, bgCache, true);
        if (plan) {
          plans.push(plan);
        }
      }
      processed++;
      if (processed >= maxNodes || performance.now() - started >= budgetMs) {
        break;
      }
    }
    applyPlans(plans);
    if (pendingQueue.size > 0) {
      scheduleFlush();
    }
  };

  const scheduleFlush = (delayMs = 0): void => {
    if (scheduledHandle !== undefined || disposed || !isHealerActive() || pendingQueue.size === 0) {
      return;
    }
    if (delayMs > 0) {
      scheduledHandle = {
        kind: 'timeout',
        id: Number(
          setTimeout(() => {
            scheduledHandle = undefined;
            scheduleFlush();
          }, delayMs),
        ),
      };
      return;
    }
    if (typeof globalThis.requestIdleCallback === 'function') {
      scheduledHandle = {
        kind: 'idle',
        id: globalThis.requestIdleCallback((deadline) => flushSlice(deadline), {
          timeout: IDLE_TIMEOUT_MS,
        }),
      };
      return;
    }
    scheduledHandle = { kind: 'timeout', id: Number(setTimeout(() => flushSlice(), 16)) };
  };

  const enqueueAddedElement = (el: Element): void => {
    if (
      !isHealerActive() ||
      disposed ||
      pendingQueue.size >= MAX_PENDING_QUEUE ||
      isEntryExcluded(el)
    ) {
      return;
    }
    // Defer mutation-driven `getComputedStyle` healing briefly so short
    // click/heart micro-animations finish smoothly without synchronous style recalc.
    if (el.childElementCount > 0 || el.shadowRoot) {
      enqueueSubtree(el, 80, { delayMs: MUTATION_HEAL_DELAY_MS });
    } else {
      pendingQueue.add(el);
      scheduleFlush(MUTATION_HEAL_DELAY_MS);
    }
  };

  // Re-evaluate already-mounted containers whose children are populated lazily (e.g., an empty
  // pre-mounted floating dropdown root receiving menu items on click) so they still get `OVERLAY_ATTR`.
  const enqueueMutatedParent = (parent: Element): void => {
    if (
      !backdropActive ||
      disposed ||
      !parent.isConnected ||
      parent.localName === 'body' ||
      parent.localName === 'html' ||
      parent.hasAttribute(OVERLAY_ATTR) ||
      pendingQueue.size >= MAX_PENDING_QUEUE ||
      isEntryExcluded(parent)
    ) {
      return;
    }
    pendingQueue.add(parent);
    scheduleFlush(MUTATION_HEAL_DELAY_MS);
  };

  let watcherScope: Scope | undefined;

  const setWatchersActive = (active: boolean): void => {
    if (!active) {
      watcherScope?.dispose();
      watcherScope = undefined;
      return;
    }
    if (watcherScope || disposed) {
      return;
    }
    const ws = scope.child();
    watcherScope = ws;
    ws.add(env.watcher.watchTree({ added: enqueueAddedElement, mutated: enqueueMutatedParent }));
    const isWithinAnyRoot = (node: Element, roots: ReadonlySet<Element>): boolean => {
      for (const root of roots) {
        if (root.contains(node)) {
          return true;
        }
      }
      return false;
    };
    const clearMediaPreservedHeals = (roots?: ReadonlySet<Element>): void => {
      if (healedElements.size === 0 && pendingQueue.size === 0) {
        return;
      }
      for (const el of healedElements) {
        if (!el.isConnected) {
          healedElements.delete(el);
          brandWatchedElements.delete(el);
          ringWatchedElements.delete(el);
          continue;
        }
        if ((!roots || isWithinAnyRoot(el, roots)) && isMediaPreserved(el)) {
          clearElementHeal(el);
          healedElements.delete(el);
          brandWatchedElements.delete(el);
          ringWatchedElements.delete(el);
        }
      }
      for (const el of pendingQueue) {
        if (!el.isConnected || ((!roots || isWithinAnyRoot(el, roots)) && isMediaPreserved(el))) {
          pendingQueue.delete(el);
        }
      }
      if (ringWatchedElements.size === 0 && focusWatchedRoots.size > 0) {
        unwatchAllFocusRoots();
      }
    };
    if (hasMediaPreserve && hasRootScopedMediaPreserve) {
      let urlRecheckQueued = false;
      let routeRequeueTimer: ReturnType<typeof setTimeout> | undefined;
      ws.add(() => {
        if (routeRequeueTimer !== undefined) {
          clearTimeout(routeRequeueTimer);
          routeRequeueTimer = undefined;
        }
      });
      ws.add(
        env.watcher.onUrlChange(() => {
          if (urlRecheckQueued) {
            return;
          }
          urlRecheckQueued = true;
          queueMicrotask(() => {
            urlRecheckQueued = false;
            if (ws.disposed || disposed || !isHealerActive()) {
              return;
            }
            clearMediaPreservedHeals();
            // Coalesce rapid route transitions (e.g. Story/Reel advances) and skip already-healed
            // nodes while still healing subtrees mounted before `pushState` or un-excluded on exit.
            if (routeRequeueTimer !== undefined) {
              clearTimeout(routeRequeueTimer);
            }
            routeRequeueTimer = setTimeout(() => {
              routeRequeueTimer = undefined;
              if (!ws.disposed && !disposed && isHealerActive()) {
                enqueueDocumentPrioritized({ skipHealed: true });
              }
            }, MUTATION_HEAL_DELAY_MS);
          });
        }),
      );
    }
    if (dynamicPreserveAttrs.length > 0) {
      const pendingPreserveRoots = new Set<Element>();
      let preserveRecheckQueued = false;
      ws.add(() => pendingPreserveRoots.clear());
      const schedulePreserveCleanup = (el: Element): void => {
        pendingPreserveRoots.add(el);
        if (preserveRecheckQueued) {
          return;
        }
        preserveRecheckQueued = true;
        queueMicrotask(() => {
          preserveRecheckQueued = false;
          if (ws.disposed || disposed || !isHealerActive()) {
            pendingPreserveRoots.clear();
            return;
          }
          const roots = new Set(pendingPreserveRoots);
          pendingPreserveRoots.clear();
          clearMediaPreservedHeals(roots);
        });
      };
      const stopDynamicPreserve = watchDynamicPreserveAttrs(env.watcher, dynamicPreserveAttrs, {
        added: schedulePreserveCleanup,
        changed: schedulePreserveCleanup,
        removed: (el) => {
          if (el.isConnected) {
            enqueueAddedElement(el);
          }
        },
      });
      if (stopDynamicPreserve) {
        ws.add(stopDynamicPreserve);
      }
    }
    let replaying = true;
    ws.add(
      env.onShadowRoot((shadow, rootScope) => {
        if (isOwnUiElement(shadow.host)) {
          return;
        }
        // Existing ShadowRoots are already walked in `enqueueDocumentPrioritized()`;
        // only queue newly arriving ShadowRoots to avoid duplicate walks and priority inversion.
        if (isHealerActive() && !replaying) {
          enqueueSubtree(shadow, 100);
        }
        // Reuse DomEnvironment's existing per-ShadowRoot PageWatcher instead of creating
        // a duplicate MutationObserver on every open ShadowRoot.
        const shadowWatcher = env.shadowWatcherOf(shadow);
        if (!shadowWatcher) {
          return;
        }
        const stopShadowWatch = shadowWatcher.watchTree({
          added: enqueueAddedElement,
          mutated: enqueueMutatedParent,
        });
        // Bi-directionally chain disposers so clearing either the ShadowRoot or the active
        // theme removes the entry from the opposite scope without retaining closures.
        let unbindFromRoot: (() => void) | undefined;
        const unbindWatcher = ws.add(() => {
          stopShadowWatch();
          unbindFromRoot?.();
          unbindFromRoot = undefined;
        });
        unbindFromRoot = rootScope.add(unbindWatcher);
      }),
    );
    replaying = false;
  };

  const isBodyMediaExcluded = (): boolean => {
    const { body } = env.doc;
    return body !== null && (isMediaPreserved(body) || isMediaChildrenExcluded(body));
  };

  const healNow = (): number => {
    if (!isHealerActive() || disposed) {
      return 0;
    }
    const bgCache = new Map<Element, RgbaColor>();
    const visitedShadows = new Set<ShadowRoot>();
    const plans: PlannedHeal[] = [];

    const walkAndPlan = (root: ParentNode): void => {
      if (root.nodeType === Node.ELEMENT_NODE) {
        const el = root as Element;
        if (el.localName !== 'body' && el.localName !== 'html') {
          if (isSelfExcluded(el)) {
            return;
          }
          const plan = planElementHeal(el, bgCache, false);
          if (plan) {
            plans.push(plan);
          }
          if (
            el.localName === 'svg' ||
            (el.firstElementChild === null && !el.shadowRoot) ||
            isMediaChildrenExcluded(el)
          ) {
            return;
          }
          if (el.shadowRoot && !visitedShadows.has(el.shadowRoot)) {
            visitedShadows.add(el.shadowRoot);
            walkAndPlan(el.shadowRoot);
          }
        }
      }
      for (const child of root.children) {
        walkAndPlan(child);
      }
    };

    if (env.doc.body && !isBodyMediaExcluded()) {
      walkAndPlan(env.doc.body);
    }
    for (const shadow of env.shadowRoots) {
      if (shadow.host.isConnected && !isOwnUiElement(shadow.host) && !visitedShadows.has(shadow)) {
        visitedShadows.add(shadow);
        walkAndPlan(shadow);
      }
    }
    cancelScheduled();
    pendingQueue.clear();
    return applyPlans(plans);
  };

  scope.add(() => {
    disposed = true;
    cancelScheduled();
    styleScope?.dispose();
    styleScope = undefined;
    clearAllHeals();
  });

  const enqueueDocumentPrioritized = (opts?: { readonly skipHealed?: boolean }): void => {
    const visitedShadows = new Set<ShadowRoot>();
    const completedSubtrees = new Set<Element>();
    const subtreeOpts = {
      visitedShadows,
      completedSubtrees,
      ...(opts?.skipHealed ? { skipHealed: true } : {}),
    };
    if (env.doc.body && !isBodyMediaExcluded()) {
      // Queue visible priority landmarks in two passes: first the newest (last in DOM)
      // visible match for every landmark role so late-mounted SPA push-views (both their
      // `[role="main"]` and `[role="navigation"]` sidebar) heal in the very first slice
      // ahead of large earlier background feeds, then any earlier matching landmarks.
      const earlierLandmarks: Element[] = [];
      const enqueueLandmark = (landmark: Element): void => {
        if (
          !completedSubtrees.has(landmark) &&
          !isEntryExcluded(landmark) &&
          enqueueSubtree(landmark, 800, subtreeOpts)
        ) {
          completedSubtrees.add(landmark);
        }
      };
      for (const selector of PRIORITY_LANDMARK_SELECTORS) {
        const landmarks = env.doc.querySelectorAll(selector);
        let pickedTopmost = false;
        for (let i = landmarks.length - 1; i >= 0; i--) {
          const landmark = landmarks[i];
          if (!landmark || landmark.closest('[hidden], [aria-hidden="true"]') !== null) {
            continue;
          }
          if (pickedTopmost) {
            earlierLandmarks.push(landmark);
          } else {
            pickedTopmost = true;
            enqueueLandmark(landmark);
          }
        }
      }
      for (const landmark of earlierLandmarks) {
        enqueueLandmark(landmark);
      }
      enqueueSubtree(env.doc.body, MAX_PENDING_QUEUE, subtreeOpts);
    }
    for (const shadow of env.shadowRoots) {
      if (shadow.host.isConnected && !isOwnUiElement(shadow.host) && !visitedShadows.has(shadow)) {
        visitedShadows.add(shadow);
        enqueueSubtree(shadow, 400, subtreeOpts);
      }
    }
  };

  return {
    setPalette(palette, hostScheme) {
      const nextHostScheme = palette ? hostScheme : undefined;
      if (
        disposed ||
        (!palette && !activePalette) ||
        (samePalette(palette, activePalette) && nextHostScheme === activeHostScheme)
      ) {
        return;
      }
      cancelScheduled();
      styleScope?.dispose();
      styleScope = undefined;
      clearAllHeals();
      activePalette = palette;
      activeHostScheme = nextHostScheme;
      darkReaderWaitUntil = undefined;
      if (!palette) {
        setWatchersActive(backdropActive);
        if (backdropActive && env.doc.body) {
          enqueueDocumentPrioritized();
        }
        return;
      }
      setWatchersActive(true);
      paletteBgRgba = parseCssColor(palette.background) ?? paletteBgRgba;
      paletteTextRgba = parseCssColor(palette.text) ?? paletteTextRgba;
      paletteMutedRgba = parseCssColor(palette.textMuted) ?? paletteMutedRgba;
      bgRoleRgba = {
        canvas: paletteBgRgba,
        surface: parseCssColor(palette.surface) ?? bgRoleRgba.surface,
        'surface-alt': parseCssColor(palette.surfaceAlt) ?? bgRoleRgba['surface-alt'],
        accent: parseCssColor(palette.accent) ?? bgRoleRgba.accent,
        'accent-soft': parseCssColor(softBrandAccent(palette)) ?? bgRoleRgba['accent-soft'],
        inverted: paletteTextRgba,
      };
      shadowRemapOptions = {
        hostScheme: activeHostScheme,
        brandOklch,
        palette,
        accentRgba: bgRoleRgba.accent,
        softAccentRgba: bgRoleRgba['accent-soft'],
        paletteBgRgba,
        paletteSurfaceRgba: bgRoleRgba.surface,
        neutralMaxChroma,
      };
      syncHealerStyle();
      enqueueDocumentPrioritized();
    },
    setBackdropActive(active) {
      if (disposed || backdropActive === active) {
        return;
      }
      backdropActive = active;
      if (active) {
        for (const el of healedElements) {
          if (el.isConnected && isTransparentShell(el)) {
            stripHealAttr(el, HEAL_BG_ATTR);
          }
        }
      } else {
        for (const el of healedElements) {
          stripHealAttr(el, OVERLAY_ATTR);
        }
      }
      setWatchersActive(isHealerActive());
      if (isHealerActive()) {
        if (env.doc.body) {
          enqueueDocumentPrioritized();
        }
      } else {
        cancelScheduled();
        pendingQueue.clear();
      }
    },
    clearBgHeals(elements) {
      if (disposed) {
        return;
      }
      for (const el of elements) {
        stripHealAttr(el, HEAL_BG_ATTR);
      }
    },
    healNow,
    stats: () => ({
      active: isHealerActive(),
      healedElements: healedElements.size,
      pendingQueue: pendingQueue.size,
      dynamicRings: dynamicRings.size,
    }),
    dispose() {
      scope.dispose();
    },
  };
}
