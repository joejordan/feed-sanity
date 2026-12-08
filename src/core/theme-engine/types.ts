// Uncompromising clean-slate Theme Engine schema & Compiled IR (`ThemeSpec`).
//
// Unifies Tier 1 (tokens, typography, layout, presets), Tier 2 (composable 2D
// layers, procedural resources, declarative materials, WAAPI interaction
// emitters, signals & mood curves), and Tier 3 (WebGL 2/1 multi-pass shaders
// & scoped `@fs-*` CSS) into one progressive, zero-cliff model.

import type { EffectParamSpec, EffectParamValues } from '../theme-effects/param-specs';
import type { SceneBlendMode } from '../theme-effects/scene-schema';
import type {
  ThemeChromeConfig,
  ThemeColorScheme,
  ThemeFontId,
  ThemePalette,
} from '../theming/types';

export const THEME_SPEC_FORMAT = 'feed-sanity-theme' as const;
export const THEME_SPEC_VERSION = 2 as const;
export const MAX_THEME_SPEC_BYTES = 64 * 1024;
export const MAX_BACKDROP_LAYERS = 8;
export const MAX_BUFFER_PASSES = 2;
export const MAX_THEME_RESOURCES = 6;
export const MAX_THEME_PARAMS = 16;
export const MAX_THEME_SIGNALS = 16;
export const MAX_EMITTER_GROUPS = 3;

export const SITE_IDS = [
  'facebook',
  'x',
  'youtube',
  'instagram',
  'reddit',
  'gmail',
  'hackernews',
  'truthsocial',
] as const;
export type SiteId = (typeof SITE_IDS)[number];

/**
 * Color expression string evaluated against the active palette, params, and signals.
 * Supports:
 * - Hex literals (`#rrggbb`)
 * - Semantic palette tokens (`background`, `surface`, `surfaceAlt`, `text`, `textMuted`,
 *   `border`, `accent`, `accent2`, `accentText`, `danger`, `white`, `black`, `transparent`)
 * - Reactive refs (`$param.<key>`, `$signal.<key>`)
 * - Pure helpers: `alpha(c, a)`, `mix(a, b, t)`, `rotate(c, deg)`, `scheme(dark, light)`
 */
export type ColorExpr = string;

/**
 * Safe numeric expression: literal number, `$param.<key>`, `$signal.<key>`,
 * or bounded arithmetic (`+`, `-`, `*`, `/`, parens, `clamp`, `min`, `max`, `abs`, `mod`).
 */
export type ScalarExpr = number | string;

/* -------------------------------------------------------------------------- */
/* Identity: Palette, Typography, Layout Tokens                               */
/* -------------------------------------------------------------------------- */

export interface PalettePatchSpec {
  /** Optional built-in palette preset ID to inherit from before applying overrides. */
  readonly extends?: string;
  readonly colorScheme?: ThemeColorScheme;
  readonly background?: string;
  readonly surface?: string;
  readonly surfaceAlt?: string;
  readonly text?: string;
  readonly textMuted?: string;
  readonly border?: string;
  readonly accent?: string;
  readonly accentSecondary?: string;
  readonly accentText?: string;
  readonly danger?: string;
  /** Optional polarity-specific overrides applied automatically when dark/light flips. */
  readonly variants?: {
    readonly dark?: Partial<Omit<ThemePalette, 'colorScheme'>>;
    readonly light?: Partial<Omit<ThemePalette, 'colorScheme'>>;
  };
}

/** Palette preset ID, inline palette / patch, or `null` to keep the host site's native colors. */
export type PaletteRef = string | ThemePalette | PalettePatchSpec | null;

export interface TypographySpec {
  readonly preset?: ThemeFontId;
  readonly stack?: string;
  /** Optional relative body font scale (`0.85..1.25`). */
  readonly scale?: number;
  /** Optional line-height multiplier (`1.15..1.9`). */
  readonly lineHeight?: number;
}

export const LAYOUT_DENSITIES = ['compact', 'comfortable', 'spacious'] as const;
export type LayoutDensity = (typeof LAYOUT_DENSITIES)[number];

export const AVATAR_SHAPES = ['circle', 'rounded', 'square'] as const;
export type AvatarShape = (typeof AVATAR_SHAPES)[number];

export const HEADER_STYLES = ['blended', 'solid', 'accent'] as const;
export type HeaderStyle = (typeof HEADER_STYLES)[number];

/** Canonical `[min, max]` bounds for numeric `LayoutTokens` fields. */
export const LAYOUT_TOKEN_BOUNDS = {
  cardRadius: [0, 24] as const,
  feedWidth: [480, 960] as const,
  borderWidth: [0, 3] as const,
} as const;

export interface LayoutTokens {
  readonly density?: LayoutDensity;
  /** Card corner radius in CSS pixels (`0..24`). */
  readonly cardRadius?: number;
  readonly avatarShape?: AvatarShape;
  /** Feed reading column max-width in CSS pixels (`480..960`). */
  readonly feedWidth?: number;
  readonly headerStyle?: HeaderStyle;
  /** Card border thickness in CSS pixels (`0..3`). */
  readonly borderWidth?: number;
}

/* -------------------------------------------------------------------------- */
/* Unified Parameters & Reactive Signals                                      */
/* -------------------------------------------------------------------------- */

export type ThemeParamSpec = EffectParamSpec & {
  /** Optional Studio UI section grouping (e.g. `'Atmosphere'`, `'Surface'`, `'Motion'`). */
  readonly group?: string;
};

export const BUILTIN_SIGNAL_NAMES = [
  'time',
  'dayPhase',
  'moonPhase',
  'lunarTide',
  'pointer.x',
  'pointer.y',
  'pointer.vx',
  'pointer.vy',
  'pointer.presence',
  'pointer.angle',
  'scroll.y',
  'scroll.vel',
  'typing',
  'isDark',
] as const;
export type BuiltinSignalName = (typeof BUILTIN_SIGNAL_NAMES)[number];

export type SignalSource = BuiltinSignalName | `param.${string}`;

export interface SignalExprSpec {
  readonly kind: 'expr';
  /** Safe arithmetic expression over `$signal.*` and `$param.*` (e.g. `'$param.baseAngle + ($signal.pointer.x - 0.5) * $param.sweep'`). */
  readonly expr: string;
  /** Optional step quantization (e.g. `4` for 4-degree CSS sheen updates). */
  readonly quantize?: number;
  /** Optional output range clamp `[min, max]`. */
  readonly clamp?: readonly [number, number];
  /** Optional modulo wrap (e.g. `360` for angles). */
  readonly mod?: number;
  /** Optional CSS unit appended when published as `--fs-sig-*` (`'deg' | 'px' | '%' | ''`). */
  readonly unit?: 'deg' | 'px' | '%' | '';
}

export interface SignalCurveStop {
  /** Numeric phase (`0..1`) or enum option key (when `from` is `param.<enumKey>`). */
  readonly at: number | string;
  readonly value: number | ColorExpr;
}

export interface SignalCurveSpec {
  readonly kind: 'curve';
  readonly from: SignalSource;
  /** Whether curve stops produce `'color'` or `'number'` values. */
  readonly output: 'color' | 'number';
  readonly stops: readonly SignalCurveStop[];
  /** Optional cyclic wrap (`true` for 24-hour `dayPhase` loops). */
  readonly wrap?: boolean;
}

export type SignalSpec = SignalExprSpec | SignalCurveSpec;

/* -------------------------------------------------------------------------- */
/* Procedural Resources (Bake-Once Atlases & Tiles)                           */
/* -------------------------------------------------------------------------- */

export type TextureWrapMode = 'clamp' | 'repeat';
export type TextureFilterMode = 'linear' | 'nearest';

export interface TextureSamplingSpec {
  readonly wrap?: TextureWrapMode;
  readonly filter?: TextureFilterMode;
}

export const NOISE_KINDS = ['simplex', 'fbm', 'voronoi', 'worley', 'white'] as const;
export type NoiseKind = (typeof NOISE_KINDS)[number];

export interface NoiseChannelSpec {
  readonly kind: NoiseKind;
  /** Tileable spatial frequency (`2..32`, default `6`). */
  readonly scale?: number;
  /** Octaves for `fbm` (`1..4`, default `3`). */
  readonly octaves?: number;
  readonly seed?: number;
}

export interface NoiseAtlasResource extends TextureSamplingSpec {
  readonly kind: 'noise-atlas';
  readonly size: 128 | 256 | 512;
  readonly channels: {
    readonly r: NoiseChannelSpec;
    readonly g?: NoiseChannelSpec;
    readonly b?: NoiseChannelSpec;
    readonly a?: NoiseChannelSpec;
  };
}

export interface GlyphAtlasResource extends TextureSamplingSpec {
  readonly kind: 'glyph-atlas';
  readonly charset: string;
  readonly cellSize?: number;
  readonly weight?: 'normal' | 'bold';
  readonly font?: string;
}

export const PATTERN_STYLES = ['dots', 'hex', 'grid', 'scanlines', 'grain'] as const;
export type PatternStyle = (typeof PATTERN_STYLES)[number];

export interface PatternTileResource extends TextureSamplingSpec {
  readonly kind: 'pattern-tile';
  readonly style: PatternStyle;
  readonly size: number;
  readonly color: ColorExpr;
  readonly secondaryColor?: ColorExpr;
  readonly strokeWidth?: number;
  readonly dotRadius?: number;
}

export type AtlasChannel = 'r' | 'g' | 'b' | 'a' | 'rgba';

export interface VectorOpBase {
  readonly channel?: AtlasChannel;
  readonly color?: ColorExpr;
  readonly alpha?: number;
}

export interface VectorPathOp extends VectorOpBase {
  readonly op: 'path';
  /** SVG path `d` command string (parsed via `Path2D`, zero DOM/HTML). */
  readonly d: string;
  readonly fill?: boolean;
  readonly strokeWidth?: number;
  readonly x?: number;
  readonly y?: number;
  readonly scale?: number;
  readonly rotation?: number;
}

export interface VectorEllipseOp extends VectorOpBase {
  readonly op: 'ellipse';
  readonly x: number;
  readonly y: number;
  readonly rx: number;
  readonly ry: number;
  readonly rotation?: number;
  readonly strokeWidth?: number;
}

export interface VectorFrondOp extends VectorOpBase {
  readonly op: 'frond';
  /** Normalized anchor `(0..1)`. */
  readonly x: number;
  readonly y: number;
  /** Direction in radians. */
  readonly angle: number;
  readonly length: number;
  readonly bow?: number;
  readonly leaflets: number;
  readonly leafletLength: number;
  readonly droop?: number;
}

export interface VectorBranchOp extends VectorOpBase {
  readonly op: 'branch';
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly length: number;
  readonly depth: number;
  readonly spread?: number;
  readonly thickness?: number;
}

export interface VectorScatterOp extends VectorOpBase {
  readonly op: 'scatter';
  readonly shape: 'circle' | 'star' | 'shell' | 'petal' | 'ring';
  readonly count: number;
  readonly sizeMin: number;
  readonly sizeMax: number;
  /** Normalized bounding region `[x0, y0, x1, y1]` (default `[0, 0, 1, 1]`). */
  readonly bounds?: readonly [number, number, number, number];
  readonly seed?: number;
}

export type VectorOp =
  | VectorPathOp
  | VectorEllipseOp
  | VectorFrondOp
  | VectorBranchOp
  | VectorScatterOp;

export interface VectorAtlasResource extends TextureSamplingSpec {
  readonly kind: 'vector-atlas';
  readonly size: 256 | 512 | 1024;
  readonly seed?: number;
  readonly ops: readonly VectorOp[];
}

export type ResourceSpec =
  | NoiseAtlasResource
  | GlyphAtlasResource
  | PatternTileResource
  | VectorAtlasResource;

/* -------------------------------------------------------------------------- */
/* Unified Backdrop Graph (Static CSS + 2D Layers + WebGL 2/1 Multi-Pass)     */
/* -------------------------------------------------------------------------- */

export interface BackdropLayerBase {
  readonly id?: string;
  readonly opacity?: ScalarExpr;
  readonly blendMode?: SceneBlendMode;
  readonly parallax?: number;
  /** Optional condition (`'dark'`, `'light'`, `'paramKey'`, `'!paramKey'`, `'key=val'`, `'key!=val'`). */
  readonly when?: string;
}

export interface GradientSpotSpec {
  readonly color: ColorExpr;
  readonly alpha: number;
  readonly x: number;
  readonly y: number;
  readonly radiusX?: number;
  readonly radiusY?: number;
}

export interface GradientLayerSpec extends BackdropLayerBase {
  readonly kind: 'gradient';
  readonly style: 'linear' | 'radial' | 'conic' | 'spots';
  readonly colors?: readonly ColorExpr[];
  /** Multi-spot radial ambient glow stops when `style === 'spots'`. */
  readonly spots?: readonly GradientSpotSpec[];
  readonly angle?: ScalarExpr;
  readonly x?: number;
  readonly y?: number;
  readonly drift?: number;
}

export interface PatternLayerSpec extends BackdropLayerBase {
  readonly kind: 'pattern';
  readonly style?: PatternStyle;
  /** Optional baked `pattern-tile` resource ID to tile instead of synthesizing inline. */
  readonly resource?: string;
  readonly spacing?: ScalarExpr;
  readonly color?: ColorExpr;
  readonly spotlightColor?: ColorExpr;
  readonly spotlightRadius?: ScalarExpr;
}

export interface ParticlesLayerSpec extends BackdropLayerBase {
  readonly kind: 'particles';
  readonly shape: 'circle' | 'glow' | 'petal' | 'snow' | 'rain' | 'star' | 'ring' | 'glyph';
  readonly glyphs?: string;
  readonly count: ScalarExpr;
  readonly sizeMin: number;
  readonly sizeMax: number;
  readonly speed: ScalarExpr;
  readonly angle: number;
  readonly spread: number;
  readonly swirl?: ScalarExpr;
  readonly twinkle?: boolean;
  readonly clickBurst?: boolean;
  readonly constellations?: boolean;
  readonly shootingStars?: boolean;
  readonly color: ColorExpr;
  readonly secondaryColor?: ColorExpr;
}

export interface GlyphRainLayerSpec extends BackdropLayerBase {
  readonly kind: 'glyph-rain';
  readonly charset?: string;
  readonly density?: ScalarExpr;
  readonly trailColor?: ColorExpr;
  readonly headColor?: ColorExpr;
  readonly appearance?: 'emissive' | 'ink' | 'auto';
  readonly intro?: 'filled' | 'rain-in';
  readonly bloom?: number;
}

export interface WavesLayerSpec extends BackdropLayerBase {
  readonly kind: 'waves';
  readonly count: number;
  readonly amplitude: ScalarExpr;
  readonly frequency: number;
  readonly thickness: number;
  readonly y: number;
  readonly color: ColorExpr;
  readonly secondaryColor?: ColorExpr;
}

export interface GridLayerSpec extends BackdropLayerBase {
  readonly kind: 'grid';
  readonly horizon: number;
  readonly spacing: ScalarExpr;
  readonly glow?: number;
  readonly scanPulse?: boolean;
  readonly color: ColorExpr;
  readonly secondaryColor?: ColorExpr;
}

export interface RaysLayerSpec extends BackdropLayerBase {
  readonly kind: 'rays';
  readonly count: number;
  readonly originX: number;
  readonly originY: number;
  readonly spread: ScalarExpr;
  readonly rotationSpeed: number;
  readonly color: ColorExpr;
  readonly secondaryColor?: ColorExpr;
}

export interface SilhouetteLayerSpec extends BackdropLayerBase {
  readonly kind: 'silhouette';
  readonly style: 'mountains' | 'hills' | 'skyline' | 'sun' | 'moon' | 'vector';
  readonly x: number;
  readonly y: number;
  readonly scale: ScalarExpr;
  readonly sliced?: boolean;
  /** Vector ops when `style === 'vector'` (shares the exact same `VectorOp` vocabulary as `vector-atlas`). */
  readonly ops?: readonly VectorOp[];
  readonly color: ColorExpr;
  readonly secondaryColor?: ColorExpr;
}

export type GlslVersion = 100 | 300;

export interface BufferPassSpec extends TextureSamplingSpec {
  /** Uniform identifier exposed to downstream passes as `sampler2D u_<id>`. */
  readonly id: string;
  readonly fragment: string;
  readonly glslVersion?: GlslVersion;
  /** Resolution multiplier relative to viewport (`0.15..0.5`, default `0.35`). */
  readonly scale?: number;
  /** Enables double-buffered feedback, binding the previous frame as `sampler2D u_prev`. */
  readonly pingPong?: boolean;
  /** Resource or upstream buffer IDs bound to `sampler2D u_<uniformName>`. */
  readonly textures?: Readonly<Record<string, string>>;
}

export interface ShaderLayerSpec extends BackdropLayerBase {
  readonly kind: 'shader';
  readonly fragment: string;
  /** GLSL language version (`100` for Shadertoy/ES 1.00 default, `300` for native GLSL ES 3.00). */
  readonly glslVersion?: GlslVersion;
  readonly renderScale?: number;
  /** Named `resources` or backdrop `buffers` bound as `sampler2D u_<uniformName>`. */
  readonly textures?: Readonly<Record<string, string>>;
  /** Declarative Tier 2/1 fallback layers used automatically if WebGL fails or trips watchdog. */
  readonly fallback?: readonly NonShaderBackdropLayerSpec[];
}

export type NonShaderBackdropLayerSpec =
  | GradientLayerSpec
  | PatternLayerSpec
  | ParticlesLayerSpec
  | GlyphRainLayerSpec
  | WavesLayerSpec
  | GridLayerSpec
  | RaysLayerSpec
  | SilhouetteLayerSpec;

export type BackdropLayerSpec = NonShaderBackdropLayerSpec | ShaderLayerSpec;

export interface BackdropSpec {
  /** Optional preset backdrop ID to expand before applying overrides. */
  readonly use?: string;
  /** Optional multi-pass / ping-pong FBO buffers shared across GPU shader layers (max 2). */
  readonly buffers?: readonly BufferPassSpec[];
  readonly layers?: readonly BackdropLayerSpec[];
  /** Frame cap (`0` = static CSS only, `10..30`, default `24`). */
  readonly fps?: number;
  readonly onDemand?: boolean;
  readonly intensity?: number;
  readonly speed?: number;
  readonly paused?: boolean;
  readonly interactive?: boolean;
}

export type BackdropRef = string | BackdropSpec | null;

/* -------------------------------------------------------------------------- */
/* Declarative Surface Materials (`@layer fs-finish`)                         */
/* -------------------------------------------------------------------------- */

export interface MaterialGradientStopSpec {
  readonly color: ColorExpr;
  readonly at?: string;
}

/**
 * Repeats a gradient as a small tile instead of stretching it over the whole surface,
 * which is how a finish draws a shaped trim: a row of icing drips, a snow cap, icicles.
 */
export const TILE_REPEATS = ['repeat', 'repeat-x', 'repeat-y', 'no-repeat'] as const;
export type TileRepeat = (typeof TILE_REPEATS)[number];

export interface MaterialGradientTile {
  /** Tile width and height as two CSS lengths (`'18px 9px'`). */
  readonly size: string;
  /** Direction the tile repeats in (default `'repeat-x'`). */
  readonly repeat?: TileRepeat;
  /** Where the first tile sits, as two lengths or percentages (default `'0 0'`). */
  readonly position?: string;
}

export interface MaterialLinearGradient {
  readonly kind: 'linear';
  /** Angle in degrees, numeric expr, or CSS var (`'var(--fs-sig-sunAngle, 132deg)'`). */
  readonly angle: number | string;
  readonly stops: readonly MaterialGradientStopSpec[];
  readonly tile?: MaterialGradientTile;
}

export interface MaterialRadialGradient {
  readonly kind: 'radial';
  readonly shape: string;
  readonly at: string;
  readonly stops: readonly MaterialGradientStopSpec[];
  readonly tile?: MaterialGradientTile;
}

/**
 * A sweep around a point, which is how a finish draws something that tapers: with the
 * point on the bottom edge of a tile, a narrow sweep either side of straight up is an icicle.
 */
export interface MaterialConicGradient {
  readonly kind: 'conic';
  /** Where the sweep starts, in degrees clockwise from straight up (`0..360`). */
  readonly from: ScalarExpr;
  readonly at: string;
  /** Stops are placed around the sweep, so `at` is an angle (`'12deg'`) or a share of the turn (`'4%'`). */
  readonly stops: readonly MaterialGradientStopSpec[];
  readonly tile?: MaterialGradientTile;
}

export type MaterialGradientSpec =
  | MaterialLinearGradient
  | MaterialRadialGradient
  | MaterialConicGradient;

export interface MaterialShadowSpec {
  readonly inset?: boolean;
  readonly x: number;
  readonly y: number;
  readonly blur?: number;
  readonly spread?: number;
  readonly color: ColorExpr;
}

/** Structurally inset-only shadow enforced for `feedHover` (zero outer scroll repaints). */
export type InsetShadowSpec = Omit<MaterialShadowSpec, 'inset'>;

export interface MaterialSlotStyle {
  readonly gradients?: readonly MaterialGradientSpec[];
  readonly background?: ColorExpr;
  readonly border?: ColorExpr;
  /**
   * The top edge alone, over `border`. A trim drawn across the top of a surface is cut in
   * two by the surface's own border, so clear the edge here and set `gradientsUnderBorder`
   * to let the trim show through it. Painting the edge in the trim's colour only holds for a
   * colour of the theme's own polarity: the healer takes an opaque light border on a dark
   * theme (or a dark one on a light theme) for one the site left unthemed, and repaints all
   * four sides.
   */
  readonly borderTop?: ColorExpr;
  /** Lays the gradients out from the outer edge of the border instead of the inside of it. */
  readonly gradientsUnderBorder?: boolean;
  readonly shadows?: readonly MaterialShadowSpec[];
}

export interface MaterialCardStyle extends MaterialSlotStyle {
  /**
   * Slides every gradient that repeats along a card this many CSS pixels further on
   * every second card, and twice as far on every third, so two cards next to each
   * other do not wear the same stretch of a trim.
   */
  readonly tileStagger?: number;
}

export interface MaterialGlassSpec {
  /** Translucency factor (`0..0.65`, automatically contrast-clamped). */
  readonly strength?: number;
  /** Saturation multiplier (`1..1.8`, default `1.25`). */
  readonly saturation?: ScalarExpr;
  /** Frosted blur applied ONLY to `leafCards` (clamped `<= 10px`). */
  readonly blur?: number;
}

export interface MaterialSpec {
  readonly extends?: string;
  readonly glass?: MaterialGlassSpec;
  /** Maps CSS custom property names (`--fs-sig-*`) to signal keys for throttled live updates. */
  readonly reactiveVars?: Readonly<Record<string, string>>;
  readonly cards?: MaterialCardStyle;
  readonly softSurfaces?: MaterialSlotStyle;
  /** Feed card hover style (enforced inset-only by construction). */
  readonly feedHover?: {
    readonly shadows?: readonly InsetShadowSpec[];
    readonly border?: ColorExpr;
  };
  readonly primaryCta?: MaterialSlotStyle;
  readonly columns?: {
    readonly border?: ColorExpr;
    readonly shadows?: readonly MaterialShadowSpec[];
  };
  readonly search?: {
    readonly background?: ColorExpr;
    readonly border?: ColorExpr;
  };
  readonly focusRing?: readonly MaterialShadowSpec[];
}

export type MaterialRef = string | MaterialSpec | null;

/* -------------------------------------------------------------------------- */
/* Declarative Interaction Emitters (ShadowRoot WAAPI Bursts)                 */
/* -------------------------------------------------------------------------- */

export const EMITTER_SHAPES = [
  'ring',
  'oval',
  'orb',
  'spark',
  'petal',
  'bubble',
  'glyph',
  'sprinkle',
  'swirl',
  'flake',
] as const;
export type EmitterShape = (typeof EMITTER_SHAPES)[number];

export const EMITTER_LAYOUTS = ['center', 'radial', 'golden-spiral', 'fan'] as const;
export type EmitterLayout = (typeof EMITTER_LAYOUTS)[number];

export const EMITTER_MOTIONS = [
  'expand',
  'radiate',
  'rise-wobble',
  'flutter-fall',
  'drift-fall',
  'orbit',
  'drift-up',
  'pop-fall',
  'twirl',
] as const;
export type EmitterMotion = (typeof EMITTER_MOTIONS)[number];

export interface EmitterGroupSpec {
  readonly id?: string;
  readonly shape: EmitterShape;
  readonly layout: EmitterLayout;
  readonly motion: EmitterMotion;
  readonly count: ScalarExpr;
  readonly size: ScalarExpr;
  /** Optional secondary size step for alternating particles (`size + sizeVariance`). */
  readonly sizeVariance?: ScalarExpr;
  /** Aspect ratio (`height / width`) for `oval` rings (e.g. `0.62` for shore ripples). */
  readonly aspectRatio?: number;
  readonly spread?: ScalarExpr;
  /** Optional horizontal origin shift in CSS pixels relative to the click point (`-80..80`). */
  readonly offsetX?: ScalarExpr;
  /** Optional vertical origin shift in CSS pixels relative to the click point (`-80..80`). */
  readonly offsetY?: ScalarExpr;
  /** When true, re-seeds particle scatter, size, timing, and motion on each burst. */
  readonly randomize?: boolean;
  readonly duration: number;
  readonly delay?: number;
  readonly stagger?: number;
  readonly colors: readonly ColorExpr[];
  readonly borderWidth?: number;
  readonly glow?: number;
  readonly glyphs?: string;
  /** Optional enum/boolean condition (`'style!=sparkle'` or param key). */
  readonly when?: string;
}

export interface InteractionSpec {
  readonly extends?: string;
  readonly click?: readonly EmitterGroupSpec[];
  readonly marginClick?: {
    readonly cascadeBackdrop?: boolean;
    readonly emitters?: readonly EmitterGroupSpec[];
  };
  readonly keyPulse?: {
    readonly cascadeBackdrop?: boolean;
    readonly emitters?: readonly EmitterGroupSpec[];
  };
  readonly cascadeBackdrop?: boolean;
}

export type InteractionRef = string | InteractionSpec | null;

/* -------------------------------------------------------------------------- */
/* Scoped Semantic CSS (`@fs-*` + Per-Site Overrides)                         */
/* -------------------------------------------------------------------------- */

export interface ScopedCssSpec {
  /** Portable cross-site CSS supporting `@fs-card`, `@fs-feed-card`, `@fs-cta`, etc. */
  readonly global?: string;
  /** Optional per-site CSS overrides that never bleed onto other sites. */
  readonly sites?: Partial<Record<SiteId, string>>;
}

/* -------------------------------------------------------------------------- */
/* Top-Level `ThemeSpec`, `CompiledTheme`, Diagnostics & Capabilities         */
/* -------------------------------------------------------------------------- */

export interface ThemeSpecMeta {
  readonly name: string;
  readonly description?: string;
  readonly author?: string;
  readonly version?: string;
  readonly license?: string;
  readonly homepage?: string;
  readonly tags?: readonly string[];
  readonly swatches?: readonly string[];
  readonly swatchGradient?: string;
}

export interface ThemeSpec {
  readonly $schema?: string;
  readonly format: typeof THEME_SPEC_FORMAT;
  readonly schemaVersion: typeof THEME_SPEC_VERSION;
  readonly id: string;
  readonly meta: ThemeSpecMeta;
  readonly palette: PaletteRef;
  readonly typography?: TypographySpec;
  readonly layout?: LayoutTokens;
  readonly chrome?: Pick<ThemeChromeConfig, 'ribbon'>;
  readonly params?: readonly ThemeParamSpec[];
  readonly paramValues?: EffectParamValues;
  readonly signals?: Readonly<Record<string, SignalSpec>>;
  readonly resources?: Readonly<Record<string, ResourceSpec>>;
  readonly backdrop?: BackdropRef;
  readonly material?: MaterialRef;
  readonly interactions?: InteractionRef;
  readonly css?: ScopedCssSpec;
}

export type ThemeEngineTrustTier = 'data-only' | 'gpu' | 'css' | 'gpu+css';

export interface ThemeEngineCapabilities {
  readonly trust: ThemeEngineTrustTier;
  readonly hasPalette: boolean;
  readonly colorScheme: ThemeColorScheme | null;
  readonly hasTypography: boolean;
  readonly hasLayout: boolean;
  readonly hasBackdrop: boolean;
  readonly backdropLayerCount: number;
  readonly usesWebgl: boolean;
  readonly usesMultiPass: boolean;
  readonly usesResources: boolean;
  readonly resourceCount: number;
  readonly hasMaterial: boolean;
  readonly usesReactiveCss: boolean;
  readonly hasInteractions: boolean;
  readonly hasCustomCss: boolean;
  readonly hasSiteCss: boolean;
  readonly paramCount: number;
  readonly minContrastRatio: number | null;
  readonly fingerprint: string;
  /** Hash of CSS-relevant slices (palette/typography/layout/chrome/material/css) so pure backdrop param drags skip stylesheet recompiles. */
  readonly cssFingerprint: string;
  /** Structural hash of backdrop/resources/signals/params schema (excludes `paramValues`) for zero-recompile live tuning. */
  readonly backdropFingerprint: string;
}

export interface ThemeDiagnostic {
  readonly path: string;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly line?: number;
}

export interface CompiledTheme {
  readonly spec: ThemeSpec;
  readonly palette: ThemePalette | null;
  readonly paletteVariants?: {
    readonly dark?: ThemePalette;
    readonly light?: ThemePalette;
  };
  readonly typography?: {
    readonly fontFamily?: string;
    readonly scale?: number;
    readonly lineHeight?: number;
  };
  readonly layout?: LayoutTokens;
  readonly chrome?: Pick<ThemeChromeConfig, 'ribbon'>;
  readonly params: readonly ThemeParamSpec[];
  readonly resolvedParams: Readonly<Record<string, string | number | boolean>>;
  readonly signals: Readonly<Record<string, SignalSpec>>;
  readonly resources: Readonly<Record<string, ResourceSpec>>;
  readonly backdrop: BackdropSpec | null;
  readonly material: MaterialSpec | null;
  readonly interactions: InteractionSpec | null;
  readonly css?: ScopedCssSpec;
  readonly capabilities: ThemeEngineCapabilities;
}

export interface ThemeCompileResult {
  readonly ok: boolean;
  readonly compiled?: CompiledTheme;
  readonly diagnostics: readonly ThemeDiagnostic[];
  readonly strippedCssRules: number;
}
