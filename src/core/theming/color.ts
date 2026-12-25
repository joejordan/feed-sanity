// Unified pure color math: CSS color parsing (hex/rgb/hsl/named), OKLCH
// perceptual classification, WCAG 2.1 contrast, palette hydration/equality,
// and WCAG-AA palette generation & polarity flipping. Zero DOM dependencies.

import type { ThemeColorScheme, ThemePalette } from './types';

export interface RgbaColor {
  /** 0..255 */
  readonly r: number;
  /** 0..255 */
  readonly g: number;
  /** 0..255 */
  readonly b: number;
  /** 0..1 */
  readonly a: number;
}

export interface OklchColor {
  /** Perceptual lightness 0..1 */
  readonly L: number;
  /** Perceptual chroma >= 0 (~0..0.37 for sRGB) */
  readonly C: number;
  /** Hue angle in degrees 0..360 */
  readonly H: number;
}

export type PaintPropertyKind = 'background' | 'border' | 'text';

export const WCAG_AA_TEXT_CONTRAST = 4.5;
export const WCAG_AA_ACCENT_CONTRAST = 3;

/**
 * Sunbeam gold for effects that paint sunlight (the Dappled finish, Jungle
 * Canopy). A palette's secondary accent plays the sun when it has one; without
 * one the usual fallback is `danger`, and red sunlight reads as an error, so
 * those palettes get this gold instead.
 */
export const SUNLIGHT = { dark: '#f4c95d', light: '#c98a1b' } as const;

/** Sea-glass lagoon aqua highlight shared by the Sea Glass (`caustic`) finish and Shadow DOM UI. */
export const SEA_GLASS_TINT = { dark: '#67e8f9', light: '#5eead4' } as const;

/**
 * One sweet of every flavour: raspberry, orange, lemon, mint, blue raspberry, grape. Shared by
 * the Penny Candy backdrop and the Sprinkles click effect, so a burst matches the shop behind it.
 */
export const CANDY_COLORS = [
  '#ff5c97',
  '#ff9140',
  '#ffd23f',
  '#3ddbb4',
  '#3fb8ff',
  '#a56bff',
] as const;

/**
 * Snow for the Snowcap finish and Shadow DOM UI: near white on a dark surface, and a cold
 * blue-white on a light one, where white snow would not show.
 */
export const SNOW_TINT = { dark: '#f4f8ff', light: '#cfdcf2' } as const;

export const PALETTE_MOODS = [
  'midnight',
  'soft-dark',
  'neon',
  'warm-paper',
  'crisp-light',
  'pastel',
] as const;

export type PaletteMood = (typeof PALETTE_MOODS)[number];

const HEX6 = /^#([0-9a-f]{6})$/i;
const HEX3 = /^#([0-9a-f]{3})$/i;
const MAX_COLOR_CACHE = 512;
const parseCache = new Map<string, RgbaColor | null>();

const NAMED_COLORS: Record<string, RgbaColor> = {
  transparent: { r: 0, g: 0, b: 0, a: 0 },
  black: { r: 0, g: 0, b: 0, a: 1 },
  white: { r: 255, g: 255, b: 255, a: 1 },
  gray: { r: 128, g: 128, b: 128, a: 1 },
  grey: { r: 128, g: 128, b: 128, a: 1 },
  silver: { r: 192, g: 192, b: 192, a: 1 },
  darkgray: { r: 169, g: 169, b: 169, a: 1 },
  darkgrey: { r: 169, g: 169, b: 169, a: 1 },
  lightgray: { r: 211, g: 211, b: 211, a: 1 },
  lightgrey: { r: 211, g: 211, b: 211, a: 1 },
  dimgray: { r: 105, g: 105, b: 105, a: 1 },
  dimgrey: { r: 105, g: 105, b: 105, a: 1 },
  whitesmoke: { r: 245, g: 245, b: 245, a: 1 },
  gainsboro: { r: 220, g: 220, b: 220, a: 1 },
};

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const clamp255 = (v: number): number => Math.min(255, Math.max(0, Math.round(v)));

/** Validates and normalizes `#rgb` or `#rrggbb` to lowercase `#rrggbb`, or returns `null`. */
export function normalizeHex(input: string): string | null {
  const trimmed = input.trim();
  if (HEX6.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  const short = HEX3.exec(trimmed);
  if (short?.[1]) {
    const [r, g, b] = short[1];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return null;
}

function parseHexRgb(hex: string, fallback = '#000000'): [number, number, number] {
  const norm = normalizeHex(hex) ?? fallback;
  return [
    Number.parseInt(norm.slice(1, 3), 16),
    Number.parseInt(norm.slice(3, 5), 16),
    Number.parseInt(norm.slice(5, 7), 16),
  ];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (channel: number): string => clamp255(channel).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp01(s);
  const lig = clamp01(l);
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    [r, g, b] = [c, x, 0];
  } else if (hue < 120) {
    [r, g, b] = [x, c, 0];
  } else if (hue < 180) {
    [r, g, b] = [0, c, x];
  } else if (hue < 240) {
    [r, g, b] = [0, x, c];
  } else if (hue < 300) {
    [r, g, b] = [x, 0, c];
  } else {
    [r, g, b] = [c, 0, x];
  }
  return [clamp255((r + m) * 255), clamp255((g + m) * 255), clamp255((b + m) * 255)];
}

function hslToHex(h: number, s: number, l: number): string {
  const [r, g, b] = hslToRgb(h, s, l);
  return rgbToHex(r, g, b);
}

function hexToHsl(hex: string): [number, number, number] {
  const [ri, gi, bi] = parseHexRgb(hex);
  const r = ri / 255;
  const g = gi / 255;
  const b = bi / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) {
      h = (g - b) / d + (g < b ? 6 : 0);
    } else if (max === g) {
      h = (b - r) / d + 2;
    } else {
      h = (r - g) / d + 4;
    }
    h *= 60;
  }
  return [((h % 360) + 360) % 360, s, l];
}

/** Converts `#rrggbb` into a bare `R, G, B` triplet (e.g. `'30, 30, 46'`). */
export function hexToRgbTriplet(hex: string): string {
  const [r, g, b] = parseHexRgb(hex);
  return `${r}, ${g}, ${b}`;
}

/** Converts `#rrggbb` into a bare `H S% L%` triplet (e.g. `'220 20% 15%'`). */
export function hexToHslTriplet(hex: string): string {
  const [h, s, l] = hexToHsl(hex);
  return `${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

/** Mixes two `#rrggbb` colors by `weight` (`0` = `a`, `1` = `b`) into `#rrggbb`. */
export function mixHex(a: string, b: string, weight: number): string {
  const [ra, ga, ba] = parseHexRgb(a, '#000000');
  const [rb, gb, bb] = parseHexRgb(b, '#ffffff');
  const w = clamp01(weight);
  return rgbToHex(ra + (rb - ra) * w, ga + (gb - ga) * w, ba + (bb - ba) * w);
}

const STRICT_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const STRICT_PERCENT_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)%$/;
const STRICT_HSL_ANGLE_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:deg|grad|rad|turn)?$/;
const STRICT_HEX_BODY_RE = /^[0-9a-f]{3,4}$|^[0-9a-f]{6}$|^[0-9a-f]{8}$/;

function parseAlpha(token: string | undefined): number | null {
  if (token === undefined || token === '') {
    return 1;
  }
  if (STRICT_PERCENT_RE.test(token)) {
    const pct = Number.parseFloat(token.slice(0, -1));
    return Number.isFinite(pct) ? clamp01(pct / 100) : null;
  }
  if (!STRICT_NUMBER_RE.test(token)) {
    return null;
  }
  const num = Number.parseFloat(token);
  return Number.isFinite(num) ? clamp01(num) : null;
}

function parseRgbChannel(token: string): number | null {
  if (STRICT_PERCENT_RE.test(token)) {
    const pct = Number.parseFloat(token.slice(0, -1));
    return Number.isFinite(pct) ? clamp255((pct / 100) * 255) : null;
  }
  if (!STRICT_NUMBER_RE.test(token)) {
    return null;
  }
  const num = Number.parseFloat(token);
  return Number.isFinite(num) ? clamp255(num) : null;
}

function parseHexColor(raw: string): RgbaColor | null {
  let hex = raw.slice(1);
  if (!STRICT_HEX_BODY_RE.test(hex)) {
    return null;
  }
  if (hex.length === 3 || hex.length === 4) {
    hex = [...hex].map((ch) => ch + ch).join('');
  }
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a };
}

const OK_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/;
const OK_PERCENT_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%$/;

function linearToSrgbChannel(value: number): number {
  const clamped = clamp01(value);
  const gamma = clamped <= 0.003_130_8 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return clamp255(gamma * 255);
}

function oklabToRgb(l: number, a: number, b: number): [number, number, number] | null {
  const l_ = l + 0.396_337_777_4 * a + 0.215_803_757_3 * b;
  const m_ = l - 0.105_561_345_8 * a - 0.063_854_172_8 * b;
  const s_ = l - 0.089_484_177_5 * a - 1.291_485_548 * b;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  const rLin = 4.076_741_662_1 * l3 - 3.307_711_591_3 * m3 + 0.230_969_929_2 * s3;
  const gLin = -1.268_438_004_6 * l3 + 2.609_757_401_1 * m3 - 0.341_319_396_5 * s3;
  const bLin = -0.004_196_086_3 * l3 - 0.703_418_614_7 * m3 + 1.707_614_701 * s3;

  if (!Number.isFinite(rLin) || !Number.isFinite(gLin) || !Number.isFinite(bLin)) {
    return null;
  }
  return [linearToSrgbChannel(rLin), linearToSrgbChannel(gLin), linearToSrgbChannel(bLin)];
}

function oklchToRgb(l: number, c: number, hDeg: number): [number, number, number] | null {
  const rad = (hDeg * Math.PI) / 180;
  return oklabToRgb(l, c * Math.cos(rad), c * Math.sin(rad));
}

function parseAngleDegrees(raw: string): number | null {
  if (raw === 'none') {
    return 0;
  }
  if (!STRICT_HSL_ANGLE_RE.test(raw)) {
    return null;
  }
  let deg = Number.parseFloat(raw);
  if (raw.endsWith('turn')) {
    deg *= 360;
  } else if (raw.endsWith('rad')) {
    deg = (deg * 180) / Math.PI;
  } else if (raw.endsWith('grad')) {
    deg *= 0.9;
  }
  return Number.isFinite(deg) ? deg : null;
}

function parseOkComponent(raw: string, percentScale: number): number | null {
  if (raw === 'none') {
    return 0;
  }
  let value: number;
  if (OK_PERCENT_RE.test(raw)) {
    value = (Number.parseFloat(raw.slice(0, -1)) / 100) * percentScale;
  } else if (OK_NUMBER_RE.test(raw)) {
    value = Number.parseFloat(raw);
  } else {
    return null;
  }
  return Number.isFinite(value) ? value : null;
}

function parseOklchColor(mainParts: readonly string[], a: number): RgbaColor | null {
  const l = parseOkComponent(mainParts[0] ?? '', 1);
  // CSS Color 4: 100% chroma maps to 0.4 in oklch().
  const c = parseOkComponent(mainParts[1] ?? '', 0.4);
  const h = parseAngleDegrees(mainParts[2] ?? '');
  if (l === null || c === null || h === null || c < 0) {
    return null;
  }
  const rgb = oklchToRgb(clamp01(l), c, h);
  return rgb ? { r: rgb[0], g: rgb[1], b: rgb[2], a } : null;
}

function parseOklabColor(mainParts: readonly string[], alpha: number): RgbaColor | null {
  const l = parseOkComponent(mainParts[0] ?? '', 1);
  // CSS Color 4: ±100% maps to ±0.4 for Oklab a and b axes.
  const aAxis = parseOkComponent(mainParts[1] ?? '', 0.4);
  const bAxis = parseOkComponent(mainParts[2] ?? '', 0.4);
  if (l === null || aAxis === null || bAxis === null) {
    return null;
  }
  const rgb = oklabToRgb(clamp01(l), aAxis, bAxis);
  return rgb ? { r: rgb[0], g: rgb[1], b: rgb[2], a: alpha } : null;
}

function parseColorUncached(input: string): RgbaColor | null {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed || trimmed.includes('var(') || trimmed.includes('calc(')) {
    return null;
  }
  const named = NAMED_COLORS[trimmed];
  if (named) {
    return named;
  }
  if (trimmed.startsWith('#')) {
    return parseHexColor(trimmed);
  }
  const fnMatch = /^(rgba?|hsla?|oklch|oklab)\(([^)]+)\)$/.exec(trimmed);
  if (!fnMatch) {
    return null;
  }
  const fn = fnMatch[1] ?? '';
  const inner = (fnMatch[2] ?? '').trim();
  const slashParts = inner.split('/');
  if (slashParts.length > 2) {
    return null;
  }
  const mainParts = (slashParts[0] ?? '')
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  const hasSlash = slashParts.length === 2;
  const alphaToken = hasSlash ? slashParts[1]?.trim() : mainParts[3];
  if (
    hasSlash ? mainParts.length !== 3 || !alphaToken : mainParts.length < 3 || mainParts.length > 4
  ) {
    return null;
  }
  const a = parseAlpha(alphaToken);
  if (a === null) {
    return null;
  }
  if (fn === 'oklch') {
    return parseOklchColor(mainParts, a);
  }
  if (fn === 'oklab') {
    return parseOklabColor(mainParts, a);
  }
  if (fn === 'rgb' || fn === 'rgba') {
    const r = parseRgbChannel(mainParts[0] ?? '');
    const g = parseRgbChannel(mainParts[1] ?? '');
    const b = parseRgbChannel(mainParts[2] ?? '');
    if (r === null || g === null || b === null) {
      return null;
    }
    return { r, g, b, a };
  }
  const hRaw = mainParts[0] ?? '';
  const sRaw = mainParts[1] ?? '';
  const lRaw = mainParts[2] ?? '';
  if (!STRICT_PERCENT_RE.test(sRaw) || !STRICT_PERCENT_RE.test(lRaw)) {
    return null;
  }
  const h = parseAngleDegrees(hRaw);
  const s = Number.parseFloat(sRaw.slice(0, -1)) / 100;
  const l = Number.parseFloat(lRaw.slice(0, -1)) / 100;
  if (h === null || !Number.isFinite(s) || !Number.isFinite(l)) {
    return null;
  }
  const [r, g, b] = hslToRgb(h, s, l);
  return { r, g, b, a };
}

/** Parses any standard CSS hex/rgb/rgba/hsl/hsla/oklch/oklab/named color into RGBA. */
export function parseCssColor(input: string): RgbaColor | null {
  const cached = parseCache.get(input);
  if (cached !== undefined) {
    return cached;
  }
  const parsed = parseColorUncached(input);
  if (parseCache.size >= MAX_COLOR_CACHE) {
    const oldest = parseCache.keys().next().value;
    if (oldest !== undefined) {
      parseCache.delete(oldest);
    }
  }
  parseCache.set(input, parsed);
  return parsed;
}

/** Formats `#rrggbb` with alpha (`0..1`) as modern CSS `rgb(r g b / pct%)`. */
export function hexWithAlpha(hex: string, alpha: number): string {
  const parsed = parseCssColor(hex);
  const r = parsed?.r ?? 0;
  const g = parsed?.g ?? 0;
  const b = parsed?.b ?? 0;
  const pct = Math.round(clamp01(alpha) * 100);
  return `rgb(${r} ${g} ${b} / ${pct}%)`;
}

const SRGB_LINEAR_LUT: readonly number[] = Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function srgbChannelToLinear(channel: number): number {
  const rounded = Math.round(channel);
  if (rounded === channel && rounded >= 0 && rounded <= 255) {
    return SRGB_LINEAR_LUT[rounded] ?? 0;
  }
  const c = channel / 255;
  return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2.1 relative luminance (0 = black, 1 = white). */
export function rgbaLuminance(color: RgbaColor): number {
  return (
    0.2126 * srgbChannelToLinear(color.r) +
    0.7152 * srgbChannelToLinear(color.g) +
    0.0722 * srgbChannelToLinear(color.b)
  );
}

/** Computes WCAG 2.1 relative luminance (`0..1`) for a CSS hex color. */
export function relativeLuminance(hex: string): number {
  const parsed = parseCssColor(hex);
  return parsed ? rgbaLuminance(parsed) : 0;
}

/** Porter-Duff source-over alpha compositing of `top` onto opaque `bottom`. */
export function compositeOver(top: RgbaColor, bottom: RgbaColor): RgbaColor {
  const a = top.a;
  if (a >= 1) {
    return top;
  }
  if (a <= 0) {
    return bottom;
  }
  const inv = 1 - a;
  return {
    r: clamp255(top.r * a + bottom.r * inv),
    g: clamp255(top.g * a + bottom.g * inv),
    b: clamp255(top.b * a + bottom.b * inv),
    a: clamp01(a + bottom.a * inv),
  };
}

/** WCAG 2.1 contrast ratio (`1..21`) between two opaque/composited RGBA colors. */
export function rgbaContrastRatio(fg: RgbaColor, bg: RgbaColor): number {
  const compositedFg = fg.a < 1 ? compositeOver(fg, bg) : fg;
  const l1 = rgbaLuminance(compositedFg);
  const l2 = rgbaLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Computes the WCAG 2.1 contrast ratio (`1..21`) between two `#rrggbb` colors. */
export function contrastRatio(a: string, b: string): number {
  const fg = parseCssColor(a);
  const bg = parseCssColor(b);
  return fg && bg ? rgbaContrastRatio(fg, bg) : 1;
}

/** Picks `#ffffff` or `#111111` for maximum contrast on top of `backgroundHex`. */
export const contrastingText = (backgroundHex: string): string =>
  relativeLuminance(backgroundHex) > 0.42 ? '#111111' : '#ffffff';

/** Returns the lower WCAG 2.1 contrast ratio of `text` against both `background` and `surface`. */
export function minTextContrast(text: string, background: string, surface: string): number {
  if (background === surface) {
    return contrastRatio(text, background);
  }
  return Math.min(contrastRatio(text, background), contrastRatio(text, surface));
}

/** Picks `#ffffff` or `#111111` for the highest worst-case contrast across `background` and `surface`. */
export function pickAccessibleText(background: string, surface: string): string {
  const whiteMin = minTextContrast('#ffffff', background, surface);
  const darkMin = minTextContrast('#111111', background, surface);
  if (whiteMin === darkMin) {
    return contrastingText(background);
  }
  return whiteMin > darkMin ? '#ffffff' : '#111111';
}

const OKLCH_CACHE_MAX = 512;
const oklchCache = new Map<number, OklchColor>();

/** Converts sRGB (`0..255`) into perceptual OKLCH (`L: 0..1`, `C >= 0`, `H: 0..360`). */
export function rgbToOklch(color: RgbaColor): OklchColor {
  const ri = Math.round(color.r);
  const gi = Math.round(color.g);
  const bi = Math.round(color.b);
  const cacheable =
    ri === color.r &&
    gi === color.g &&
    bi === color.b &&
    ri >= 0 &&
    ri <= 255 &&
    gi >= 0 &&
    gi <= 255 &&
    bi >= 0 &&
    bi <= 255;
  const cacheKey = cacheable ? (ri << 16) | (gi << 8) | bi : -1;
  if (cacheable) {
    const cached = oklchCache.get(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const r = srgbChannelToLinear(color.r);
  const g = srgbChannelToLinear(color.g);
  const b = srgbChannelToLinear(color.b);

  const l = Math.cbrt(0.412_221_470_8 * r + 0.536_332_536_3 * g + 0.051_445_992_9 * b);
  const m = Math.cbrt(0.211_903_498_2 * r + 0.680_699_545_1 * g + 0.107_396_956_6 * b);
  const s = Math.cbrt(0.088_302_461_9 * r + 0.281_718_837_6 * g + 0.629_978_700_5 * b);

  const L = 0.210_454_255_3 * l + 0.793_617_785 * m - 0.004_072_046_8 * s;
  const a = 1.977_998_495_1 * l - 2.428_592_205 * m + 0.450_593_709_9 * s;
  const bLab = 0.025_904_037_1 * l + 0.782_771_766_2 * m - 0.808_675_766 * s;

  const C = Math.hypot(a, bLab);
  const H = C < 1e-5 ? 0 : ((Math.atan2(bLab, a) * 180) / Math.PI + 360) % 360;
  const result: OklchColor = { L: clamp01(L), C, H };
  if (cacheable) {
    if (oklchCache.size >= OKLCH_CACHE_MAX) {
      oklchCache.clear();
    }
    oklchCache.set(cacheKey, result);
  }
  return result;
}

export const DEFAULT_NEUTRAL_MAX_CHROMA = 0.045;

/**
 * True for achromatic and low-chroma UI chrome neutrals (greys, slates, X's
 * Dim `#15202b` navy-grey has `C ≈ 0.029`, while brand/status hues have `C > 0.10`).
 */
export function isNeutralColor(
  color: RgbaColor,
  maxChroma = DEFAULT_NEUTRAL_MAX_CHROMA,
  oklch: OklchColor = rgbToOklch(color),
): boolean {
  return oklch.C <= maxChroma;
}

/**
 * True when an opaque neutral color belongs to the opposite polarity of the
 * active theme (`L < 0.42` on a light theme — covering X Dim `#38444d` and dark
 * chrome `#3e4144` — or `L > 0.80` on a dark theme).
 */
export function isOppositePolarityNeutral(
  color: RgbaColor,
  colorScheme: ThemeColorScheme,
  oklch?: OklchColor,
  maxChroma = DEFAULT_NEUTRAL_MAX_CHROMA,
): boolean {
  if (color.a < 0.5) {
    return false;
  }
  const lch = oklch ?? rgbToOklch(color);
  if (!isNeutralColor(color, maxChroma, lch)) {
    return false;
  }
  return colorScheme === 'light' ? lch.L < 0.42 : lch.L > 0.8;
}

/**
 * True when a dark color sits on a confirmed light host under a light theme —
 * intentional dark islands (video/Stories stages, media lightboxes, dark tooltips)
 * that Layers 1, 2, and 3 must preserve rather than wash out to light surfaces.
 */
export function isPreservedLightHostDarkSurface(
  color: RgbaColor,
  hostScheme: ThemeColorScheme | undefined,
  themeScheme: ThemeColorScheme,
  oklch?: OklchColor,
): boolean {
  return (
    hostScheme === 'light' && themeScheme === 'light' && colorSchemeOf(color, oklch) === 'dark'
  );
}

/**
 * Single cross-layer predicate for whether an opaque neutral surface is an
 * unthemed opposite-polarity leak that Layer 2 should heal and Layer 3 should flag.
 *
 * Keeps Layer 2 (`healer.ts`) and Layer 3 (`audit.ts`) aligned with Layer 1
 * (`mapHostNeutralToPalette`): dark islands on a confirmed light host under a
 * light theme return `false`, while unconfirmed (`hostScheme === undefined`),
 * cross-polarity, and dark-on-dark stray light surfaces fall through to
 * `isOppositePolarityNeutral`.
 */
export function isOppositePolaritySurfaceLeak(
  color: RgbaColor,
  hostScheme: ThemeColorScheme | undefined,
  themeScheme: ThemeColorScheme,
  oklch?: OklchColor,
  maxChroma = DEFAULT_NEUTRAL_MAX_CHROMA,
): boolean {
  if (color.a < 0.5) {
    return false;
  }
  // On a confirmed light host under a light theme, every neutral matching `L < 0.42`
  // is a dark surface (`isPreservedLightHostDarkSurface`), so short-circuit before OKLCH.
  if (hostScheme === 'light' && themeScheme === 'light') {
    return false;
  }
  return isOppositePolarityNeutral(color, themeScheme, oklch, maxChroma);
}

/** Shortest angular distance between two hues in degrees (`0..180`). */
function hueDistance(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

export type BrandMatchKind = 'solid' | 'soft';

/**
 * Classifies whether a chromatic `color` matches one of a site's declared
 * primary brand accent colors in OKLCH space: `'solid'` for primary brand fills,
 * text, borders, and rings, or `'soft'` for noticeably lighter/softer brand tints
 * (such as an active toggle switch track behind a solid brand thumb).
 */
export function classifyBrandMatch(
  color: RgbaColor,
  brandOklch: readonly OklchColor[],
  oklch?: OklchColor,
  hostScheme?: ThemeColorScheme,
): BrandMatchKind | null {
  if (brandOklch.length === 0 || color.a <= 0.005) {
    return null;
  }
  const lch = oklch ?? rgbToOklch(color);
  if (lch.C < 0.07) {
    return null;
  }
  let matchedSoft = false;
  for (const brand of brandOklch) {
    if (hueDistance(lch.H, brand.H) <= 22 && Math.abs(lch.L - brand.L) <= 0.22) {
      const lighterTint = lch.L > brand.L + 0.08;
      const darkerTint = hostScheme === 'dark' && lch.L < brand.L - 0.1;
      if ((lighterTint || darkerTint) && lch.C < brand.C * 0.85) {
        matchedSoft = true;
      } else {
        return 'solid';
      }
    }
  }
  return matchedSoft ? 'soft' : null;
}

/**
 * True when a chromatic `color` closely matches one of a site's declared
 * primary brand accent colors (in OKLCH hue + chroma).
 */
export function matchesBrandHue(
  color: RgbaColor,
  brandOklch: readonly OklchColor[],
  oklch?: OklchColor,
  hostScheme?: ThemeColorScheme,
): boolean {
  return classifyBrandMatch(color, brandOklch, oklch, hostScheme) !== null;
}

/** Soft brand accent tint derived from `palette` (keeps active switch tracks distinct from solid thumbs). */
export function softBrandAccent(palette: ThemePalette): string {
  return mixHex(palette.accent, palette.surface, 0.5);
}

/**
 * Computes a perceptible hover/active shade for an accent fill: darkens bright
 * accents (and mid-tone accents on light themes, matching Tailwind `500 -> 600`),
 * and brightens mid/dark accents on dark themes so interactive buttons always
 * shift visibly without washing out.
 */
export function accentHoverColor(
  accentHex: string,
  scheme: ThemeColorScheme,
  amount = 0.14,
): string {
  if (scheme !== 'dark') {
    return mixHex(accentHex, '#000000', amount);
  }
  const parsed = parseCssColor(accentHex);
  const lighten = parsed !== null && rgbToOklch(parsed).L < 0.72;
  return mixHex(accentHex, lighten ? '#ffffff' : '#000000', amount);
}

/** Parses site-declared brand hex strings into OKLCH colors for brand-hue matching. */
export function parseBrandColorsOklch(brandColors: readonly string[] | undefined): OklchColor[] {
  if (!brandColors || brandColors.length === 0) {
    return [];
  }
  const result: OklchColor[] = [];
  for (const hex of brandColors) {
    const parsed = parseCssColor(hex);
    if (parsed) {
      result.push(rgbToOklch(parsed));
    }
  }
  return result;
}

/**
 * Classifies `color` against `brandOklch` and returns the match kind only when
 * `color` is not already close to either the active solid or soft palette accent
 * (`accentRgba` / `softAccentRgba`).
 */
export function matchUnmappedBrand(
  color: RgbaColor,
  brandOklch: readonly OklchColor[],
  accentRgba?: RgbaColor,
  softAccentRgba?: RgbaColor,
  oklch?: OklchColor,
  hostScheme?: ThemeColorScheme,
): BrandMatchKind | null {
  if (brandOklch.length === 0 || color.a <= 0.005) {
    return null;
  }
  if (
    (accentRgba && sameRgbaApprox(color, accentRgba, 12)) ||
    (softAccentRgba && sameRgbaApprox(color, softAccentRgba, 12))
  ) {
    return null;
  }
  return classifyBrandMatch(color, brandOklch, oklch, hostScheme);
}

/**
 * Maps a brand-matched color onto `palette.accent` (preserving translucency and
 * keeping `'soft'` brand tints visibly distinct from solid `'solid'` accents).
 */
export function mapBrandColorToPalette(
  color: RgbaColor,
  match: BrandMatchKind,
  palette: ThemePalette,
): string {
  const base = match === 'soft' ? softBrandAccent(palette) : palette.accent;
  return color.a < 0.99 ? hexWithAlpha(base, color.a) : base;
}

const SHADOW_COLOR_TOKEN_RE =
  /#[0-9a-f]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)|okl(?:ch|ab)\([^)]+\)/gi;
const SAFE_BOX_SHADOW_RE = /^[a-z0-9\t ,.()%#/+_-]+$/i;
const UNSAFE_BOX_SHADOW_RE = /\b(?:var|url|expression)\s*\(|\/\*|\*\//i;

/** Strict CSS-injection safety gate for `box-shadow` values before emitting into `<style>` rules. */
export function isSafeBoxShadowValue(rawShadow: string): boolean {
  if (!rawShadow || rawShadow === 'none') {
    return false;
  }
  const trimmed = rawShadow.trim();
  return (
    trimmed.length > 0 &&
    trimmed !== 'none' &&
    SAFE_BOX_SHADOW_RE.test(trimmed) &&
    !UNSAFE_BOX_SHADOW_RE.test(trimmed)
  );
}

/** Fast pre-filter returning true when a safe `box-shadow` string contains any chromatic color token. */
export function hasChromaticShadowColor(rawShadow: string): boolean {
  if (!isSafeBoxShadowValue(rawShadow)) {
    return false;
  }
  for (const match of rawShadow.matchAll(SHADOW_COLOR_TOKEN_RE)) {
    const parsed = parseCssColor(match[0]);
    if (parsed && parsed.a > 0.005 && !isNeutralColor(parsed, 0.065)) {
      return true;
    }
  }
  return false;
}

export interface RemappedBoxShadow {
  readonly css: string;
  readonly hasBrand: boolean;
  /** Set when every visible color token across all shadow layers mapped to the exact same color value. */
  readonly uniformColor?: string;
  /** Number of visible color tokens rewritten across all shadow layers. */
  readonly mappedCount?: number;
}

const SHADOW_LENGTH_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:px)?$/i;

function splitTopLevelCommas(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (ch === ',' && depth === 0) {
      parts.push(raw.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = raw.slice(start).trim();
  if (tail) {
    parts.push(tail);
  }
  return parts;
}

const CANVAS_BG_CUTOFF_DARK = 0.2;
export const CANVAS_BG_CUTOFF_LIGHT = 0.015;

interface ShadowLayerGeometry {
  readonly x: number;
  readonly y: number;
  readonly blur: number;
  readonly spread: number;
}

function parseShadowLayerGeometry(layerWithoutColor: string): ShadowLayerGeometry | null {
  const tokens = layerWithoutColor.trim().split(/\s+/);
  let x = 0;
  let y = 0;
  let blur = 0;
  let spread = 0;
  let count = 0;
  for (const tok of tokens) {
    if (!tok || tok.toLowerCase() === 'inset') {
      continue;
    }
    if (!SHADOW_LENGTH_RE.test(tok)) {
      return null;
    }
    const val = Number.parseFloat(tok);
    if (count === 0) {
      x = val;
    } else if (count === 1) {
      y = val;
    } else if (count === 2) {
      blur = val;
    } else if (count === 3) {
      spread = val;
    }
    count++;
  }
  return count >= 2 ? { x, y, blur, spread } : null;
}

function isCenteredCutoutRing(geom: ShadowLayerGeometry): boolean {
  return (
    geom.blur === 0 &&
    geom.x === 0 &&
    geom.y === 0 &&
    Math.abs(geom.spread) >= 3 &&
    Math.abs(geom.spread) <= 8
  );
}

function resolveSoftAccentRgba(
  palette: ThemePalette,
  accentRgba?: RgbaColor,
  softAccentRgba?: RgbaColor,
): RgbaColor | undefined {
  return (
    softAccentRgba ??
    (accentRgba ? (parseCssColor(softBrandAccent(palette)) ?? accentRgba) : undefined)
  );
}

function remapDarkPopoverGlow(
  color: RgbaColor,
  oklch: OklchColor,
  geom: ShadowLayerGeometry,
  hostScheme: ThemeColorScheme,
  palette: ThemePalette,
): string | null {
  // Opposite-polarity blurred white popover glow (e.g. dark-mode X `rgba(255, 255, 255, 0.2) 0 0 15px`
  // under a light theme) remaps to soft dark elevation ink so popovers stay crisp in light mode.
  if (
    hostScheme === 'dark' &&
    palette.colorScheme === 'light' &&
    oklch.L > 0.75 &&
    geom.blur >= 4
  ) {
    return hexWithAlpha('#000000', Math.min(0.24, Math.max(0.08, color.a * 0.7)));
  }
  return null;
}

function classifyNeutralShadowLayer(
  layerWithoutColor: string,
  color: RgbaColor,
  oklch: OklchColor,
  hostScheme: ThemeColorScheme,
  palette: ThemePalette,
  maxChroma = DEFAULT_NEUTRAL_MAX_CHROMA,
): string | null {
  const geom = parseShadowLayerGeometry(layerWithoutColor);
  if (!geom) {
    return null;
  }
  const { x, y, blur, spread } = geom;

  // Zero-blur 1–2px hairline shadow borders (e.g. `rgb(47, 51, 54) 0px 0px 0px 1px inset`,
  // `rgb(47, 51, 54) 0px -1px 0px`) map via `mapHostNeutralToPalette(..., 'border')`, while
  // centered 3–8px cutout rings (e.g. `shadow-[0_0_0_4px_var(--color-white)]`) only remap
  // canvas-tier host cutouts so inactive opposite-mode rules and intentional high-contrast
  // rings (`0 0 0 4px #fff` on dark hosts) are never downgraded to `palette.border`.
  const isHairline = blur === 0 && Math.abs(x) <= 2 && Math.abs(y) <= 2 && Math.abs(spread) <= 2;
  const isCutout = isCenteredCutoutRing(geom);
  if (isCutout) {
    return isCanvasTierNeutral(color, oklch, hostScheme, maxChroma) ? palette.background : null;
  }
  if (isHairline && (x !== 0 || y !== 0 || spread !== 0)) {
    return mapHostNeutralToPalette(color, hostScheme, 'border', palette, oklch);
  }

  return remapDarkPopoverGlow(color, oklch, geom, hostScheme, palette);
}

type ShadowTokenRemapper = (
  parsed: RgbaColor,
  oklch: OklchColor,
  getStrippedLayer: () => string,
) => { readonly value: string; readonly isBrand?: boolean } | null;

function rewriteBoxShadowLayers(
  rawShadow: string,
  remapToken: ShadowTokenRemapper,
): RemappedBoxShadow | null {
  if (!isSafeBoxShadowValue(rawShadow)) {
    return null;
  }
  const layers = rawShadow.includes(',') ? splitTopLevelCommas(rawShadow) : [rawShadow];
  let changed = false;
  let hasBrand = false;
  let mappedCount = 0;
  let uniformColor: string | null | undefined;
  let outLayers: string[] | undefined;

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i] ?? '';
    let layerChanged = false;
    const rewritten = layer.replace(SHADOW_COLOR_TOKEN_RE, (token, offset: number) => {
      const parsed = parseCssColor(token);
      if (!parsed || parsed.a <= 0.005) {
        return token;
      }
      const oklch = rgbToOklch(parsed);
      const mapped = remapToken(parsed, oklch, () =>
        `${layer.slice(0, offset)} ${layer.slice(offset + token.length)}`.trim(),
      );
      if (!mapped) {
        uniformColor = null;
        return token;
      }
      layerChanged = true;
      mappedCount++;
      if (mapped.isBrand) {
        hasBrand = true;
      }
      if (uniformColor === undefined) {
        uniformColor = mapped.value;
      } else if (uniformColor !== mapped.value) {
        uniformColor = null;
      }
      return mapped.value;
    });
    if (layerChanged) {
      if (!outLayers) {
        outLayers = layers.slice(0, i);
      }
      changed = true;
      outLayers.push(rewritten);
    } else if (outLayers) {
      outLayers.push(layer);
    }
  }
  if (!changed || !outLayers) {
    return null;
  }
  return {
    css: outLayers.length === 1 ? (outLayers[0] ?? '') : outLayers.join(', '),
    hasBrand,
    ...(uniformColor ? { uniformColor } : {}),
    mappedCount,
  };
}

/**
 * Rewrites brand-accent tokens AND neutral hairline/ring/popover-glow shadows
 * in a validated `box-shadow` value while preserving all geometry and standard
 * neutral drop shadows.
 */
export function remapBoxShadow(
  rawShadow: string,
  hostScheme: ThemeColorScheme,
  brandOklch: readonly OklchColor[],
  palette: ThemePalette,
  maxChroma = DEFAULT_NEUTRAL_MAX_CHROMA,
): RemappedBoxShadow | null {
  return rewriteBoxShadowLayers(rawShadow, (parsed, oklch, getStrippedLayer) => {
    const brandMatch = classifyBrandMatch(parsed, brandOklch, oklch, hostScheme);
    if (brandMatch) {
      return { value: mapBrandColorToPalette(parsed, brandMatch, palette), isBrand: true };
    }
    if (!isNeutralColor(parsed, maxChroma, oklch)) {
      return null;
    }
    const neutralMapped = classifyNeutralShadowLayer(
      getStrippedLayer(),
      parsed,
      oklch,
      hostScheme,
      palette,
      maxChroma,
    );
    return neutralMapped ? { value: neutralMapped } : null;
  });
}

export interface HealedBoxShadowOptions {
  readonly hostScheme?: ThemeColorScheme | undefined;
  readonly brandOklch: readonly OklchColor[];
  readonly palette: ThemePalette;
  readonly accentRgba?: RgbaColor | undefined;
  readonly softAccentRgba?: RgbaColor | undefined;
  readonly paletteBgRgba?: RgbaColor | undefined;
  readonly paletteSurfaceRgba?: RgbaColor | undefined;
  readonly neutralMaxChroma?: number | undefined;
}

function classifyHealedNeutralShadowLayer(
  parsed: RgbaColor,
  oklch: OklchColor,
  getStrippedLayer: () => string,
  options: HealedBoxShadowOptions,
  samePolarityHost: boolean,
  maxChroma: number,
): string | null {
  const { hostScheme, palette, paletteBgRgba, paletteSurfaceRgba } = options;
  if (samePolarityHost && hostScheme) {
    // Under a same-polarity tinted theme (e.g. Warm Paper on a light host), remap pure
    // host-canvas cutout rings (`0 0 0 4px #fff` / `#000`) to `palette.background` while
    // preserving intentional high-contrast rings (`#fff` on dark host), subtle hairlines,
    // and cutouts already matching `palette.background` or `palette.surface`.
    const t = hostScheme === 'dark' ? oklch.L : 1 - oklch.L;
    if (
      parsed.a < 0.99 ||
      t > CANVAS_BG_CUTOFF_LIGHT ||
      (paletteBgRgba && sameRgbaApprox(parsed, paletteBgRgba, 6)) ||
      (paletteSurfaceRgba && sameRgbaApprox(parsed, paletteSurfaceRgba, 6))
    ) {
      return null;
    }
    const geom = parseShadowLayerGeometry(getStrippedLayer());
    return geom && isCenteredCutoutRing(geom) ? palette.background : null;
  }

  const effectiveHostScheme = hostScheme ?? colorSchemeOf(parsed, oklch);
  if (isOppositePolarityNeutral(parsed, palette.colorScheme, oklch, maxChroma)) {
    return classifyNeutralShadowLayer(
      getStrippedLayer(),
      parsed,
      oklch,
      effectiveHostScheme,
      palette,
      maxChroma,
    );
  }
  if (effectiveHostScheme === 'dark' && palette.colorScheme === 'light' && oklch.L > 0.75) {
    // Only blurred dark-host white popover glows (`blur >= 4`) cross this path;
    // never route already-themed light hairlines, cutouts, or zero-blur specular
    // highlights back through `classifyNeutralShadowLayer`.
    const geom = parseShadowLayerGeometry(getStrippedLayer());
    return geom ? remapDarkPopoverGlow(parsed, oklch, geom, effectiveHostScheme, palette) : null;
  }
  return null;
}

/**
 * Runtime (`ThemeHealer`) box-shadow remapper for live computed `box-shadow` values.
 * Remaps unmapped brand-accent shadow rings (skipping colors already close to the active
 * palette accent) as well as opposite-polarity neutral rings/hairlines/popover glows and
 * same-polarity pure canvas cutout rings (`#fff` / `#000` under a tinted theme) when
 * cross-origin stylesheets, inline styles, or dynamic wrappers bypass Layer 1 compilation.
 */
export function remapHealedBoxShadow(
  rawShadow: string,
  options: HealedBoxShadowOptions,
): RemappedBoxShadow | null {
  const { hostScheme, brandOklch, palette, accentRgba, softAccentRgba } = options;
  const maxChroma = options.neutralMaxChroma ?? DEFAULT_NEUTRAL_MAX_CHROMA;
  const resolvedSoftRgba = resolveSoftAccentRgba(palette, accentRgba, softAccentRgba);
  const samePolarityHost = hostScheme !== undefined && hostScheme === palette.colorScheme;

  return rewriteBoxShadowLayers(rawShadow, (parsed, oklch, getStrippedLayer) => {
    const brandMatch = matchUnmappedBrand(
      parsed,
      brandOklch,
      accentRgba,
      resolvedSoftRgba,
      oklch,
      hostScheme,
    );
    if (brandMatch) {
      return { value: mapBrandColorToPalette(parsed, brandMatch, palette), isBrand: true };
    }
    if (!isNeutralColor(parsed, maxChroma, oklch)) {
      return null;
    }
    const neutralMapped = classifyHealedNeutralShadowLayer(
      parsed,
      oklch,
      getStrippedLayer,
      options,
      samePolarityHost,
      maxChroma,
    );
    return neutralMapped ? { value: neutralMapped } : null;
  });
}

/**
 * Rewrites any brand-accent color tokens inside a validated `box-shadow` value to
 * the active palette's accent while preserving all shadow geometry, inset keywords,
 * and neutral shadow layers. Returns `null` when unsafe or when no token needs remapping.
 */
export function remapBrandBoxShadow(
  rawShadow: string,
  brandOklch: readonly OklchColor[],
  palette: ThemePalette,
  accentRgba?: RgbaColor,
  softAccentRgba?: RgbaColor,
  hostScheme?: ThemeColorScheme,
): string | null {
  if (brandOklch.length === 0 || !isSafeBoxShadowValue(rawShadow)) {
    return null;
  }
  const resolvedSoftRgba = resolveSoftAccentRgba(palette, accentRgba, softAccentRgba);
  let changed = false;
  const remapped = rawShadow.replace(SHADOW_COLOR_TOKEN_RE, (token) => {
    const parsed = parseCssColor(token);
    if (!parsed || parsed.a <= 0.005) {
      return token;
    }
    const brandMatch = matchUnmappedBrand(
      parsed,
      brandOklch,
      accentRgba,
      resolvedSoftRgba,
      undefined,
      hostScheme,
    );
    if (!brandMatch) {
      return token;
    }
    changed = true;
    return mapBrandColorToPalette(parsed, brandMatch, palette);
  });
  return changed ? remapped : null;
}

/** True when an opaque neutral matches the host's base page-canvas tier. */
export function isCanvasTierNeutral(
  color: RgbaColor,
  oklch: OklchColor,
  hostScheme: ThemeColorScheme,
  maxChroma = DEFAULT_NEUTRAL_MAX_CHROMA,
): boolean {
  if (color.a < 0.99 || !isNeutralColor(color, maxChroma, oklch)) {
    return false;
  }
  const t = hostScheme === 'dark' ? oklch.L : 1 - oklch.L;
  const bgCutoff = hostScheme === 'dark' ? CANVAS_BG_CUTOFF_DARK : CANVAS_BG_CUTOFF_LIGHT;
  return t <= bgCutoff;
}

/**
 * Maps a host UI neutral color onto the corresponding semantic token in
 * `palette`, preserving translucency (`alpha < 1`) so frosted sticky headers
 * and hover washes retain their visual depth.
 */
export function mapHostNeutralToPalette(
  color: RgbaColor,
  hostScheme: ThemeColorScheme,
  kind: PaintPropertyKind,
  palette: ThemePalette,
  oklch?: OklchColor,
): string | null {
  if (color.a <= 0.005) {
    return null;
  }
  const lch = oklch ?? rgbToOklch(color);
  const t = hostScheme === 'dark' ? lch.L : 1 - lch.L;

  // Translucent neutral washes (`rgba(255,255,255,0.1)`) and hairline borders (`rgba(255,255,255,0.2)`)
  // derive their subtlety from alpha over foreground ink; mapping them onto low-contrast
  // `palette.border` or opaque surfaces with the same low alpha would double-attenuate them.
  if (kind !== 'text' && color.a < 0.35) {
    return hexWithAlpha(t > 0.5 ? palette.text : palette.background, color.a);
  }

  let baseHex: string;
  if (kind === 'background') {
    // Explicit cross-layer guardrail matching Layer 2/3 (even if `surfaceAltCutoff` changes).
    if (isPreservedLightHostDarkSurface(color, hostScheme, palette.colorScheme, lch)) {
      return null;
    }
    const bgCutoff = hostScheme === 'dark' ? CANVAS_BG_CUTOFF_DARK : CANVAS_BG_CUTOFF_LIGHT;
    const surfaceCutoff = hostScheme === 'dark' ? 0.32 : 0.07;
    const surfaceAltCutoff = hostScheme === 'dark' ? 0.55 : 0.25;
    if (t <= bgCutoff) {
      baseHex = palette.background;
    } else if (t <= surfaceCutoff) {
      baseHex = palette.surface;
    } else if (t <= surfaceAltCutoff) {
      baseHex = palette.surfaceAlt;
    } else {
      return null;
    }
  } else if (kind === 'border') {
    // Pure canvas-matched borders (`#000` on dark hosts, `#fff` on light hosts,
    // used for avatar cutouts and hidden button borders) stay matched to canvas
    // rather than lighting up as visible divider strokes.
    baseHex = t <= CANVAS_BG_CUTOFF_LIGHT ? palette.background : palette.border;
  } else if (t >= 0.72) {
    baseHex = palette.text;
  } else if (t >= 0.36) {
    baseHex = palette.textMuted;
  } else {
    return null;
  }

  return color.a < 0.99 ? hexWithAlpha(baseHex, color.a) : baseHex;
}

/** Minimum OKLCH lightness separation between `palette.surface` and an inset fill (e.g. chat bubble). */
export const MIN_INSET_SURFACE_DELTA_L = 0.032;

/**
 * Returns a subtle inset fill color (`palette.surfaceAlt`) guaranteed to stay
 * visually distinct from `palette.surface` for nested elements such as chat
 * bubbles and reply quotes. Falls back to a slight tint toward `palette.text`
 * when `surfaceAlt` is nearly identical to `surface` (e.g. near-white generated
 * or flat custom themes).
 */
export function insetSurfaceColor(palette: ThemePalette): string {
  if (palette.surface !== palette.surfaceAlt) {
    const surf = parseCssColor(palette.surface);
    const alt = parseCssColor(palette.surfaceAlt);
    if (
      surf &&
      alt &&
      Math.abs(rgbToOklch(surf).L - rgbToOklch(alt).L) >= MIN_INSET_SURFACE_DELTA_L
    ) {
      return palette.surfaceAlt;
    }
  }
  return mixHex(palette.surface, palette.text, palette.colorScheme === 'dark' ? 0.09 : 0.065);
}

/** Classifies an opaque color as `'dark'` or `'light'` using perceptual OKLCH lightness. */
export function colorSchemeOf(
  color: RgbaColor,
  oklch: OklchColor = rgbToOklch(color),
): ThemeColorScheme {
  return oklch.L < 0.5 ? 'dark' : 'light';
}

/** True when two RGBA colors match within per-channel RGB (and optional alpha) tolerance. */
export function sameRgbaApprox(
  a: RgbaColor,
  b: RgbaColor,
  rgbTolerance = 2,
  alphaTolerance?: number,
): boolean {
  if (
    Math.abs(a.r - b.r) > rgbTolerance ||
    Math.abs(a.g - b.g) > rgbTolerance ||
    Math.abs(a.b - b.b) > rgbTolerance
  ) {
    return false;
  }
  return alphaTolerance === undefined || Math.abs(a.a - b.a) <= alphaTolerance;
}

/** Shallow value equality for two optional `ThemePalette` objects. */
export function samePalette(a: ThemePalette | null, b: ThemePalette | null): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return (
    a.colorScheme === b.colorScheme &&
    a.background === b.background &&
    a.surface === b.surface &&
    a.surfaceAlt === b.surfaceAlt &&
    a.text === b.text &&
    a.textMuted === b.textMuted &&
    a.border === b.border &&
    a.accent === b.accent &&
    a.accentSecondary === b.accentSecondary &&
    a.accentText === b.accentText &&
    a.danger === b.danger
  );
}

/**
 * Deterministically hydrates omitted optional palette tokens (`surfaceAlt`, `textMuted`,
 * `border`, `accentSecondary`, `accentText`, `danger`) from the 4 required hex tokens.
 */
export function hydratePalette(
  raw: Partial<ThemePalette> &
    Pick<ThemePalette, 'colorScheme' | 'background' | 'surface' | 'text' | 'accent'>,
): ThemePalette {
  const isLight = raw.colorScheme === 'light';
  const background = normalizeHex(raw.background) ?? (isLight ? '#f4efe6' : '#0b0f17');
  const surface = normalizeHex(raw.surface) ?? (isLight ? '#ffffff' : '#131926');
  const text = normalizeHex(raw.text) ?? (isLight ? '#111111' : '#f8fafc');
  const accent = normalizeHex(raw.accent) ?? (isLight ? '#1d4ed8' : '#3b82f6');

  const surfaceAlt =
    normalizeHex(raw.surfaceAlt ?? '') ??
    mixHex(surface, isLight ? background : text, isLight ? 0.55 : 0.08);
  const textMuted =
    normalizeHex(raw.textMuted ?? '') ?? mixHex(text, surface, isLight ? 0.32 : 0.36);
  const border = normalizeHex(raw.border ?? '') ?? mixHex(surface, text, isLight ? 0.16 : 0.14);
  const accentText = normalizeHex(raw.accentText ?? '') ?? pickAccessibleText(accent, accent);
  const danger = normalizeHex(raw.danger ?? '') ?? (isLight ? '#dc2626' : '#f87171');
  const accentSecondary = normalizeHex(raw.accentSecondary ?? '');

  return {
    colorScheme: raw.colorScheme,
    background,
    surface,
    surfaceAlt,
    text,
    textMuted,
    border,
    accent,
    ...(accentSecondary ? { accentSecondary } : {}),
    accentText,
    danger,
  };
}

/** Returns custom swatches when provided, otherwise derives swatches from `palette`. */
export function getPaletteSwatches(
  palette: ThemePalette | null,
  customSwatches?: readonly string[],
  includeSecondaryAccent = false,
): readonly string[] {
  if (customSwatches && customSwatches.length >= 2) {
    return customSwatches;
  }
  if (!palette) {
    return [];
  }
  return [
    palette.background,
    palette.surface,
    palette.text,
    palette.accent,
    ...(includeSecondaryAccent && palette.accentSecondary ? [palette.accentSecondary] : []),
  ];
}

function ensureAccentContrast(
  h: number,
  s: number,
  initialL: number,
  background: string,
  surface: string,
  isLight: boolean,
): string {
  let l = initialL;
  let candidate = hslToHex(h, s, l);
  for (let step = 0; step < 12; step++) {
    if (minTextContrast(candidate, background, surface) >= WCAG_AA_ACCENT_CONTRAST) {
      return candidate;
    }
    l = isLight ? Math.max(0.14, l - 0.04) : Math.min(0.88, l + 0.04);
    candidate = hslToHex(h, s, l);
  }
  return candidate;
}

/**
 * Generates a harmonious, WCAG-AA-verified `ThemePalette` from a single seed
 * hex color and aesthetic `mood`.
 */
export function generateThemePalette(seedHex: string, mood: PaletteMood): ThemePalette {
  const seed = normalizeHex(seedHex) ?? '#3b82f6';
  const [h, rawSat] = hexToHsl(seed);
  const sat = Math.max(0.32, rawSat);

  let colorScheme: 'dark' | 'light';
  let background: string;
  let surface: string;
  let text: string;
  let accentSat: number;
  let accentLightness: number;
  let accentSecondary: string;

  switch (mood) {
    case 'midnight':
      colorScheme = 'dark';
      background = hslToHex(h, Math.min(0.38, sat * 0.45), 0.08);
      surface = hslToHex(h, Math.min(0.32, sat * 0.4), 0.13);
      text = hslToHex(h, 0.2, 0.94);
      accentSat = Math.max(0.58, sat);
      accentLightness = 0.62;
      accentSecondary = hslToHex(h + 38, Math.max(0.55, sat), 0.64);
      break;
    case 'soft-dark':
      colorScheme = 'dark';
      background = hslToHex(h, Math.min(0.22, sat * 0.3), 0.13);
      surface = hslToHex(h, Math.min(0.2, sat * 0.28), 0.18);
      text = hslToHex(h, 0.14, 0.92);
      accentSat = Math.min(0.76, Math.max(0.45, sat));
      accentLightness = 0.66;
      accentSecondary = hslToHex(h + 32, 0.55, 0.68);
      break;
    case 'neon':
      colorScheme = 'dark';
      background = hslToHex(h + 15, 0.36, 0.06);
      surface = hslToHex(h + 15, 0.32, 0.11);
      text = hslToHex(h, 0.24, 0.96);
      accentSat = 0.92;
      accentLightness = 0.62;
      accentSecondary = hslToHex(h + 145, 0.9, 0.6);
      break;
    case 'warm-paper':
      colorScheme = 'light';
      background = hslToHex(36, 0.36, 0.94);
      surface = hslToHex(38, 0.44, 0.98);
      text = hslToHex(h, 0.2, 0.14);
      accentSat = Math.max(0.54, sat);
      accentLightness = 0.4;
      accentSecondary = hslToHex(h + 35, 0.58, 0.44);
      break;
    case 'crisp-light':
      colorScheme = 'light';
      background = hslToHex(h, Math.min(0.28, sat * 0.35), 0.95);
      surface = '#ffffff';
      text = hslToHex(h, 0.24, 0.13);
      accentSat = Math.max(0.58, sat);
      accentLightness = 0.42;
      accentSecondary = hslToHex(h + 42, 0.62, 0.46);
      break;
    case 'pastel':
      colorScheme = 'light';
      background = hslToHex(h, Math.min(0.46, sat * 0.55), 0.93);
      surface = hslToHex(h, Math.min(0.38, sat * 0.45), 0.97);
      text = hslToHex(h, 0.28, 0.16);
      accentSat = Math.max(0.56, sat);
      accentLightness = 0.44;
      accentSecondary = hslToHex(h + 55, 0.6, 0.48);
      break;
  }

  const accent = ensureAccentContrast(
    h,
    accentSat,
    accentLightness,
    background,
    surface,
    colorScheme === 'light',
  );
  if (minTextContrast(text, background, surface) < WCAG_AA_TEXT_CONTRAST) {
    text = pickAccessibleText(background, surface);
  }
  return hydratePalette({
    colorScheme,
    background,
    surface,
    text,
    accent,
    accentSecondary,
  });
}

/**
 * Flips a palette between dark and light polarity while preserving its accent
 * identity and WCAG-AA readability.
 */
export function flipPaletteScheme(palette: ThemePalette): ThemePalette {
  const targetMood: PaletteMood = palette.colorScheme === 'dark' ? 'crisp-light' : 'midnight';
  const flipped = generateThemePalette(palette.accent, targetMood);
  if (!palette.accentSecondary) {
    return flipped;
  }
  const [secH, secS] = hexToHsl(palette.accentSecondary);
  const adaptedSecondary = hslToHex(
    secH,
    Math.max(0.45, secS),
    flipped.colorScheme === 'dark' ? 0.64 : 0.44,
  );
  return { ...flipped, accentSecondary: adaptedSecondary };
}
