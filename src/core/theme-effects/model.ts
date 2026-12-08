// Core Theme & Effects Studio configuration types, defaults, validation,
// option metadata, and shader-free Live Theme descriptors.

import type {
  BackdropEffectId,
  ClickEffectId,
  EffectParamValues,
  SurfaceFinishId,
} from './param-specs';
import type { CustomSceneSpec, CustomShaderSpec } from './scene-schema';
import { isRecord } from '../storage';
import {
  BACKDROP_EFFECT_IDS,
  CLICK_EFFECT_IDS,
  getActiveBackdropParamSpecs,
  getClickParamSpecs,
  getSurfaceParamSpecs,
  SURFACE_FINISH_IDS,
  THEME_EFFECT_BOUNDS,
  validateEffectParams,
} from './param-specs';
import { isOneOf, parseCustomScene, parseCustomShader, readClampedNumber } from './scene-schema';

export type {
  BackdropEffectId,
  ClickEffectId,
  EffectParamSpec,
  EffectParamUnit,
  EffectParamValue,
  EffectParamValues,
  SurfaceFinishId,
} from './param-specs';
export {
  AURORA_PARAM_SPECS,
  BACKDROP_EFFECT_IDS,
  BACKDROP_PARAM_SPECS,
  CANOPY_PARAM_SPECS,
  CLICK_EFFECT_IDS,
  CLICK_PARAM_SPECS,
  CYBER_GRID_PARAM_SPECS,
  DIGITAL_RAIN_PARAM_SPECS,
  DOT_SPOTLIGHT_PARAM_SPECS,
  deriveEffectParams,
  getActiveBackdropParamSpecs,
  getBackdropParamSpecs,
  getClickParamSpecs,
  getSurfaceParamSpecs,
  NEBULA_PARAM_SPECS,
  PENNY_CANDY_PARAM_SPECS,
  PRISM_BEAMS_PARAM_SPECS,
  RAIN_CHARSET_NAMES,
  RAIN_INTRO_NAMES,
  RAIN_LOOK_NAMES,
  resolveEffectParams,
  SHORELINE_PARAM_SPECS,
  SILK_PARAM_SPECS,
  SNOWY_LANE_PARAM_SPECS,
  SUNSET_HORIZON_PARAM_SPECS,
  SURFACE_FINISH_IDS,
  SURFACE_PARAM_SPECS,
  sameEffectParams,
  THEME_EFFECT_BOUNDS,
  validateEffectParams,
} from './param-specs';

function mergeScopedParams<T>(
  baseId: T | undefined,
  patchId: T | undefined,
  baseParams: EffectParamValues | undefined,
  patchParams: EffectParamValues | undefined,
): EffectParamValues | undefined {
  if (baseId !== undefined && patchId !== undefined && patchId !== baseId) {
    return patchParams;
  }
  if (patchParams !== undefined) {
    return { ...baseParams, ...patchParams };
  }
  return baseParams;
}

/**
 * Merges a partial `ThemeEffectsConfig` update into `base`, preserving existing
 * `backdropParams`, `surfaceParams`, and `clickParams` when staying on the same
 * effect and resetting them when switching.
 */
export function mergeEffectsPatch(
  base: ThemeEffectsConfig,
  patch: Partial<ThemeEffectsConfig>,
): ThemeEffectsConfig;
export function mergeEffectsPatch(
  base: Partial<ThemeEffectsConfig>,
  patch: Partial<ThemeEffectsConfig>,
): Partial<ThemeEffectsConfig>;
export function mergeEffectsPatch(
  base: Partial<ThemeEffectsConfig>,
  patch: Partial<ThemeEffectsConfig>,
): Partial<ThemeEffectsConfig> {
  const nextBackdropParams = mergeScopedParams(
    base.backdrop,
    patch.backdrop,
    base.backdropParams,
    patch.backdropParams,
  );
  const nextSurfaceParams = mergeScopedParams(
    base.surface,
    patch.surface,
    base.surfaceParams,
    patch.surfaceParams,
  );
  const nextClickParams = mergeScopedParams(
    base.click,
    patch.click,
    base.clickParams,
    patch.clickParams,
  );
  const nextBackdrop = patch.backdrop ?? base.backdrop;
  const nextCustomScene =
    nextBackdrop === 'custom-scene' ? (patch.customScene ?? base.customScene) : undefined;
  const nextCustomShader =
    nextBackdrop === 'custom-shader' ? (patch.customShader ?? base.customShader) : undefined;
  const {
    backdropParams: _baseParams,
    surfaceParams: _baseSurfaceParams,
    clickParams: _baseClickParams,
    customScene: _baseScene,
    customShader: _baseShader,
    ...restBase
  } = base;
  const {
    backdropParams: _patchParams,
    surfaceParams: _patchSurfaceParams,
    clickParams: _patchClickParams,
    customScene: _patchScene,
    customShader: _patchShader,
    ...restPatch
  } = patch;
  return {
    ...restBase,
    ...restPatch,
    ...(nextBackdropParams ? { backdropParams: nextBackdropParams } : {}),
    ...(nextSurfaceParams ? { surfaceParams: nextSurfaceParams } : {}),
    ...(nextClickParams ? { clickParams: nextClickParams } : {}),
    ...(nextCustomScene ? { customScene: nextCustomScene } : {}),
    ...(nextCustomShader ? { customShader: nextCustomShader } : {}),
  };
}

export interface ThemeEffectsConfig {
  readonly backdrop: BackdropEffectId;
  /** Backdrop opacity multiplier (`0.15..1`). */
  readonly intensity: number;
  /** Motion speed multiplier (`0.25..2`). */
  readonly speed: number;
  /** Card translucency when a backdrop is active (`0..0.65`, clamped for safe contrast). */
  readonly glassStrength: number;
  /** Freezes motion onto a single still frame. */
  readonly paused: boolean;
  /** Enables pointer time-warp, spotlights, and parallax where supported. */
  readonly interactive: boolean;
  /** Validated plugin-specific parameters for the active `backdrop` engine. */
  readonly backdropParams?: EffectParamValues;
  /** Tier 2 declarative multi-layer scene spec when `backdrop === 'custom-scene'`. */
  readonly customScene?: CustomSceneSpec;
  /** Tier 3 opt-in WebGL GLSL shader spec when `backdrop === 'custom-shader'`. */
  readonly customShader?: CustomShaderSpec;
  /** Card, header, and CTA surface treatment. */
  readonly surface: SurfaceFinishId;
  /** Validated plugin-specific parameters for the active `surface` finish. */
  readonly surfaceParams?: EffectParamValues;
  /** Interactive micro-effect triggered on primary clicks. */
  readonly click: ClickEffectId;
  /** Validated plugin-specific parameters for the active `click` effect. */
  readonly clickParams?: EffectParamValues;
}

export const EFFECTS_MODES = ['full', 'calm'] as const;
export type EffectsMode = (typeof EFFECTS_MODES)[number];
export const DEFAULT_EFFECTS_MODE: EffectsMode = 'full';
/** Speed multiplier applied to live backdrop motion in Calm mode. */
export const CALM_MOTION_SPEED_SCALE = 0.45;

export interface EffectsModeOptionMeta {
  readonly value: EffectsMode;
  readonly label: string;
  readonly summary: string;
  readonly toast: string;
}

export const EFFECTS_MODE_OPTIONS: readonly EffectsModeOptionMeta[] = [
  {
    value: 'full',
    label: 'Full',
    summary: 'Full — animated scenes, pointer reactivity, and click effects.',
    toast: 'Live FX: Full',
  },
  {
    value: 'calm',
    label: 'Calm',
    summary: 'Calm — click effects off, lower background motion, and no pointer reactivity.',
    toast: 'Live FX: Calm (clicks off)',
  },
];

/** Returns the metadata descriptor for `mode`. */
export function getEffectsModeMeta(mode: EffectsMode): EffectsModeOptionMeta {
  return EFFECTS_MODE_OPTIONS[mode === 'calm' ? 1 : 0]!;
}

/** Scales a backdrop motion speed for Calm mode while staying inside valid speed bounds. */
export function scaleCalmSpeed(speed: number): number {
  return clampNumber(
    speed * CALM_MOTION_SPEED_SCALE,
    THEME_EFFECT_BOUNDS.speed.min,
    THEME_EFFECT_BOUNDS.speed.max,
    THEME_EFFECT_BOUNDS.speed.min,
  );
}

/** Applies runtime `mode` (`'full'` or `'calm'`) to a `ThemeEffectsConfig`. */
export function applyEffectsMode(
  effects: ThemeEffectsConfig,
  mode: EffectsMode,
): ThemeEffectsConfig {
  if (mode !== 'calm') {
    return effects;
  }
  const { clickParams: _droppedClickParams, ...rest } = effects;
  return {
    ...rest,
    speed: scaleCalmSpeed(effects.speed),
    interactive: false,
    click: 'none',
  };
}

export const DEFAULT_THEME_EFFECTS: ThemeEffectsConfig = {
  backdrop: 'none',
  intensity: 0.8,
  speed: 1,
  glassStrength: 0.22,
  paused: false,
  interactive: true,
  surface: 'default',
  click: 'none',
};

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  return readClampedNumber(value, min, max) ?? fallback;
}

function readEnum<T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T {
  return isOneOf(raw, allowed) ? raw : fallback;
}

/** Validates and clamps `ThemeEffectsConfig` (including active plugin `backdropParams`) safely. */
export function readThemeEffectsConfig(raw: unknown): ThemeEffectsConfig {
  if (!isRecord(raw)) {
    return { ...DEFAULT_THEME_EFFECTS };
  }
  let backdrop = readEnum(raw.backdrop, BACKDROP_EFFECT_IDS, DEFAULT_THEME_EFFECTS.backdrop);
  const customScene = backdrop === 'custom-scene' ? parseCustomScene(raw.customScene) : undefined;
  const parsedShader =
    backdrop === 'custom-shader' ? parseCustomShader(raw.customShader) : undefined;
  const customShader = parsedShader?.errors.length === 0 ? parsedShader.shader : undefined;
  if (
    (backdrop === 'custom-scene' && !customScene) ||
    (backdrop === 'custom-shader' && !customShader)
  ) {
    backdrop = 'none';
  }
  const paramSpecs = getActiveBackdropParamSpecs({
    backdrop,
    ...(customShader ? { customShader } : {}),
  });
  const backdropParams = validateEffectParams(raw.backdropParams, paramSpecs);
  const surface = readEnum(raw.surface, SURFACE_FINISH_IDS, DEFAULT_THEME_EFFECTS.surface);
  const click = readEnum(raw.click, CLICK_EFFECT_IDS, DEFAULT_THEME_EFFECTS.click);
  const surfaceParams = validateEffectParams(raw.surfaceParams, getSurfaceParamSpecs(surface));
  const clickParams = validateEffectParams(raw.clickParams, getClickParamSpecs(click));
  return {
    backdrop,
    intensity: clampNumber(
      raw.intensity,
      THEME_EFFECT_BOUNDS.intensity.min,
      THEME_EFFECT_BOUNDS.intensity.max,
      DEFAULT_THEME_EFFECTS.intensity,
    ),
    speed: clampNumber(
      raw.speed,
      THEME_EFFECT_BOUNDS.speed.min,
      THEME_EFFECT_BOUNDS.speed.max,
      DEFAULT_THEME_EFFECTS.speed,
    ),
    glassStrength: clampNumber(
      raw.glassStrength,
      THEME_EFFECT_BOUNDS.glassStrength.min,
      THEME_EFFECT_BOUNDS.glassStrength.max,
      DEFAULT_THEME_EFFECTS.glassStrength,
    ),
    paused: typeof raw.paused === 'boolean' ? raw.paused : DEFAULT_THEME_EFFECTS.paused,
    interactive:
      typeof raw.interactive === 'boolean' ? raw.interactive : DEFAULT_THEME_EFFECTS.interactive,
    ...(backdropParams ? { backdropParams } : {}),
    ...(customScene ? { customScene } : {}),
    ...(customShader ? { customShader } : {}),
    surface,
    ...(surfaceParams ? { surfaceParams } : {}),
    click,
    ...(clickParams ? { clickParams } : {}),
  };
}

/** True when any backdrop, surface finish, or click effect is enabled. */
export function hasActiveEffects(
  effects: ThemeEffectsConfig | undefined,
): effects is ThemeEffectsConfig {
  if (!effects) {
    return false;
  }
  return effects.backdrop !== 'none' || effects.surface !== 'default' || effects.click !== 'none';
}

export interface BackdropOptionMeta {
  readonly id: BackdropEffectId;
  readonly name: string;
  readonly tagline: string;
  readonly preview: string;
}

export const BACKDROP_OPTIONS: readonly BackdropOptionMeta[] = [
  {
    id: 'none',
    name: 'None',
    tagline: 'Clean solid canvas',
    preview: 'linear-gradient(135deg, #1f2937, #111827)',
  },
  {
    id: 'digital-rain',
    name: 'Digital Rain',
    tagline: 'Interactive falling glyphs & cascades',
    preview: 'linear-gradient(180deg, #031508 0%, #0a3d1c 55%, #1fdf64 100%)',
  },
  {
    id: 'sunset-horizon',
    name: 'Sunset Horizon',
    tagline: 'Retro dusk, Deco skyline, ocean & palms',
    preview:
      'radial-gradient(circle at 50% 62%, #ffd056 0 16%, transparent 17%), linear-gradient(180deg, #1f0e45 0%, #5a1a62 38%, #f0625a 60%, #ffa24f 66%, #3a1252 67%, #080411 100%)',
  },
  {
    id: 'aurora',
    name: 'Aurora',
    tagline: 'Billowing northern-lights curtains',
    preview:
      'radial-gradient(ellipse 80% 60% at 30% 0%, #22e58b 0%, transparent 70%), radial-gradient(ellipse 70% 60% at 80% 10%, #8b5cf6 0%, transparent 70%), #0b1026',
  },
  {
    id: 'silk',
    name: 'Silk',
    tagline: 'Slow liquid satin folds in your palette',
    preview:
      'linear-gradient(128deg, #12060b 0%, #6d1430 32%, #e48aa0 47%, #8f1d3a 58%, #2a0a14 100%)',
  },
  {
    id: 'nebula',
    name: 'Nebula',
    tagline: 'Gas clouds, a galaxy core & shooting stars',
    preview:
      'radial-gradient(1.5px 1.5px at 22% 30%, #fff, transparent), radial-gradient(1px 1px at 62% 22%, #fff, transparent), radial-gradient(circle at 80% 72%, #ffd9a0 0%, rgb(255 198 128 / 0%) 22%), radial-gradient(ellipse 46% 60% at 84% 70%, #ff5fa8 0%, rgb(255 95 168 / 0%) 72%), radial-gradient(ellipse 58% 76% at 16% 26%, #4f6bff 0%, rgb(79 107 255 / 0%) 74%), #050616',
  },
  {
    id: 'cyber-grid',
    name: 'Cyber Grid',
    tagline: 'Outrun perspective grid & horizon glow',
    preview:
      'repeating-linear-gradient(90deg, transparent 0 14px, rgb(0 240 255 / 45%) 14px 15px), linear-gradient(180deg, #070b1a 0%, #3b0764 55%, #ff2a85 56%, #070b1a 57%)',
  },
  {
    id: 'prism-beams',
    name: 'Prism Beams',
    tagline: 'Volumetric light rays & drifting dust',
    preview:
      'conic-gradient(from 150deg at 50% -10%, transparent 0deg, #28d7ff 12deg, transparent 22deg, #c084fc 32deg, transparent 44deg, #ff3b8d 56deg, transparent 66deg), #090814',
  },
  {
    id: 'dot-spotlight',
    name: 'Dot Spotlight',
    tagline: 'Architectural dots lit by your cursor',
    preview:
      'radial-gradient(circle at 50% 45%, rgb(59 130 246 / 55%) 0%, transparent 60%), radial-gradient(rgb(255 255 255 / 35%) 1px, transparent 1.4px) 0 0 / 8px 8px, #111827',
  },
  {
    id: 'jungle-canopy',
    name: 'Jungle Canopy',
    tagline: 'Leaf-cast sunbeams, mist & fireflies',
    preview:
      'radial-gradient(ellipse 60% 70% at 0% 100%, #06120c 0%, transparent 70%), radial-gradient(ellipse 60% 70% at 100% 100%, #06120c 0%, transparent 70%), conic-gradient(from 152deg at 34% -20%, transparent 0deg, rgb(244 201 93 / 55%) 9deg, transparent 18deg, rgb(244 201 93 / 38%) 30deg, transparent 42deg, transparent 360deg), linear-gradient(180deg, #2c6b47 0%, #123524 60%, #06120c 100%)',
  },
  {
    id: 'coral-shoreline',
    name: 'Coral Shoreline',
    tagline: 'Aerial lagoon caustics, lacy surf & palms',
    preview:
      'radial-gradient(ellipse 42% 48% at 72% 38%, rgb(255 250 225 / 55%) 0%, transparent 70%), linear-gradient(104deg, #f3e6cf 0%, #dcc5a0 24%, #ffffff 28%, #8be8df 36%, #24b9be 68%, #0a6f87 100%)',
  },
  {
    id: 'penny-candy',
    name: 'Penny Candy',
    tagline: 'Drifting sweets & a gumball pile you can shove',
    preview:
      'radial-gradient(circle at 22% 78%, #3fb8ff 0 9%, transparent 10%), radial-gradient(circle at 42% 84%, #ffd23f 0 8%, transparent 9%), radial-gradient(circle at 78% 80%, #3ddbb4 0 10%, transparent 11%), radial-gradient(circle at 66% 30%, #ff5c97 0 13%, #ffffff 14% 17%, transparent 18%), repeating-linear-gradient(115deg, #fff1f6 0 12px, #ffdbe8 12px 24px)',
  },
  {
    id: 'snowy-lane',
    name: 'Snowy Lane',
    tagline: 'A lit neighborhood under falling snow, with a train, cars & a sleigh',
    preview:
      'radial-gradient(circle at 24% 26%, #fdf6dd 0 9%, transparent 10%), radial-gradient(circle at 18% 66%, #ff4136 0 4%, transparent 5%), radial-gradient(circle at 39% 58%, #ffb02e 0 4%, transparent 5%), radial-gradient(circle at 61% 58%, #2ecc71 0 4%, transparent 5%), radial-gradient(circle at 82% 66%, #3d8bff 0 4%, transparent 5%), radial-gradient(circle at 38% 80%, #ffd27a 0 5%, transparent 6%), radial-gradient(circle at 62% 80%, #ffd27a 0 5%, transparent 6%), radial-gradient(1.5px 1.5px at 60% 24%, #fff, transparent), radial-gradient(2px 2px at 82% 38%, #fff, transparent), radial-gradient(ellipse 80% 30% at 50% 108%, #e8f0ff 0 60%, transparent 62%), linear-gradient(180deg, #0a1230 0%, #1f2f5e 70%, #3a4a7c 100%)',
  },
];

const BACKDROP_OPTION_BY_ID: ReadonlyMap<BackdropEffectId, BackdropOptionMeta> = new Map(
  BACKDROP_OPTIONS.map((option) => [option.id, option]),
);

/** Returns metadata for `id` in O(1) time. */
export function findBackdropOption(id: BackdropEffectId): BackdropOptionMeta | undefined {
  return BACKDROP_OPTION_BY_ID.get(id);
}

/** Returns a human-friendly display name for built-in, custom-scene, or custom-shader backdrops. */
export function getBackdropDisplayName(id: BackdropEffectId): string | undefined {
  if (id === 'custom-scene') {
    return 'Custom Scene';
  }
  if (id === 'custom-shader') {
    return 'GPU Shader';
  }
  return BACKDROP_OPTION_BY_ID.get(id)?.name;
}

export const SURFACE_FINISH_OPTIONS: ReadonlyArray<{
  readonly value: SurfaceFinishId;
  readonly label: string;
  readonly summary: string;
}> = [
  { value: 'default', label: 'Solid', summary: 'Crisp opaque cards' },
  { value: 'glass', label: 'Glass', summary: 'Frosted translucent blur' },
  { value: 'gradient', label: 'Gradient', summary: 'Rich directional sheen' },
  { value: 'neon', label: 'Neon', summary: 'Luminous accent borders' },
  { value: 'prism', label: 'Prism', summary: 'Pointer-tracked specular sheen' },
  { value: 'moonlit', label: 'Moonlit', summary: 'Top-lit sheen & luminous underglow' },
  { value: 'dappled', label: 'Dappled', summary: 'Sunlight through leaves & canopy glow' },
  { value: 'caustic', label: 'Sea Glass', summary: 'Refracted caustic light & sea-glass rims' },
  {
    value: 'glaze',
    label: 'Candy Glaze',
    summary: 'Dripping icing, a sugar shine & gummy buttons',
  },
  {
    value: 'snowcap',
    label: 'Snowcap',
    summary: 'Snow & icicles along the top, candlelight below',
  },
];

export const CLICK_EFFECT_OPTIONS: ReadonlyArray<{
  readonly value: ClickEffectId;
  readonly label: string;
}> = [
  { value: 'none', label: 'Off' },
  { value: 'ripple', label: 'Ripple' },
  { value: 'spark', label: 'Sparks' },
  { value: 'matrix-burst', label: 'Glyphs' },
  { value: 'glow-pulse', label: 'Glow' },
  { value: 'supernova', label: 'Supernova' },
  { value: 'tide', label: 'Tide' },
  { value: 'petals', label: 'Petals' },
  { value: 'seafoam', label: 'Seafoam' },
  { value: 'stardust', label: 'Stardust' },
  { value: 'sprinkles', label: 'Sprinkles' },
  { value: 'snowflakes', label: 'Snowflakes' },
];

const SURFACE_FINISH_LABEL_BY_ID: ReadonlyMap<SurfaceFinishId, string> = new Map(
  SURFACE_FINISH_OPTIONS.map((option) => [option.value, option.label]),
);

const CLICK_EFFECT_LABEL_BY_ID: ReadonlyMap<ClickEffectId, string> = new Map(
  CLICK_EFFECT_OPTIONS.map((option) => [option.value, option.label]),
);

/** Returns the human-friendly surface finish label (e.g. `Glass`) in O(1) time. */
export function getSurfaceFinishLabel(id: SurfaceFinishId): string | undefined {
  return SURFACE_FINISH_LABEL_BY_ID.get(id);
}

/** Returns the human-friendly click effect label (e.g. `Sparks`) in O(1) time. */
export function getClickEffectLabel(id: ClickEffectId): string | undefined {
  return CLICK_EFFECT_LABEL_BY_ID.get(id);
}

declare const LIVE_THEME_META_BRAND: unique symbol;

interface LiveThemeMetaData {
  readonly id: string;
  readonly name: string;
  readonly tagline: string;
  readonly preset: string;
  readonly font?: string;
  readonly swatch: string;
  readonly effects: Partial<Omit<ThemeEffectsConfig, 'customShader'>>;
}

/**
 * Shader-free Live Theme descriptor used for matching, naming, and clearing Live Themes
 * without bundling GLSL shaders. Nominally distinct from `LiveTheme` so a
 * shader-less descriptor cannot be passed to `applyLiveTheme` / `liveThemeToDocument`.
 */
export interface LiveThemeMeta extends LiveThemeMetaData {
  readonly [LIVE_THEME_META_BRAND]: true;
}

export interface LiveTheme {
  readonly [LIVE_THEME_META_BRAND]?: never;
  readonly id: string;
  readonly name: string;
  readonly tagline: string;
  readonly preset: string;
  readonly font?: string;
  readonly swatch: string;
  readonly effects: Partial<ThemeEffectsConfig>;
}

const RAW_LIVE_THEME_METAS: readonly LiveThemeMetaData[] = [
  {
    id: 'luminous-tide',
    name: 'Luminous Tide',
    tagline: 'Glowing moonlit surf, live lunar phase & tidal ripples',
    preset: 'luminous-tide',
    swatch:
      'radial-gradient(circle at 14% 34%, #f1f8ff 0 4px, rgb(241 248 255 / 0%) 5px), radial-gradient(ellipse 62% 24% at 58% 76%, #45d8ff 0%, rgb(69 216 255 / 0%) 72%), linear-gradient(180deg, #050d18 0%, #0c2a40 62%, #06121f 100%)',
    effects: {
      backdrop: 'custom-shader',
      intensity: 0.96,
      speed: 1,
      glassStrength: 0.3,
      surface: 'moonlit',
      click: 'tide',
      paused: false,
      interactive: true,
    },
  },
  {
    id: 'christmas-eve',
    name: 'Christmas Eve',
    tagline: 'A snowy neighborhood at night: lit houses, a sleigh across the moon & snowcaps',
    preset: 'christmas-eve',
    font: 'serif',
    swatch:
      'radial-gradient(circle at 24% 26%, #fdf6dd 0 6px, rgb(253 246 221 / 0%) 7px), radial-gradient(circle at 18% 66%, #ff4136 0 3px, rgb(255 65 54 / 0%) 5px), radial-gradient(circle at 39% 58%, #ffb02e 0 3px, rgb(255 176 46 / 0%) 5px), radial-gradient(circle at 61% 58%, #2ecc71 0 3px, rgb(46 204 113 / 0%) 5px), radial-gradient(circle at 82% 66%, #3d8bff 0 3px, rgb(61 139 255 / 0%) 5px), radial-gradient(circle at 38% 80%, #ffd27a 0 3px, rgb(255 210 122 / 0%) 5px), radial-gradient(circle at 62% 80%, #ffd27a 0 3px, rgb(255 210 122 / 0%) 5px), radial-gradient(ellipse 90% 34% at 50% 112%, #e8f0ff 0%, #e8f0ff 60%, rgb(232 240 255 / 0%) 63%), linear-gradient(180deg, #0a1230 0%, #1f2f5e 72%, #3a4a7c 100%)',
    effects: {
      backdrop: 'snowy-lane',
      intensity: 0.96,
      speed: 1,
      glassStrength: 0.3,
      surface: 'snowcap',
      click: 'snowflakes',
      paused: false,
      interactive: true,
    },
  },
  {
    id: 'sweet-shop',
    name: 'Sweet Shop',
    tagline: 'Drifting sweets, a gumball pile to shove around, icing-dripped cards & sprinkles',
    preset: 'sweet-shop',
    font: 'rounded',
    swatch:
      'radial-gradient(circle at 20% 80%, #3fb8ff 0 5px, rgb(63 184 255 / 0%) 6px), radial-gradient(circle at 42% 86%, #ffd23f 0 5px, rgb(255 210 63 / 0%) 6px), radial-gradient(circle at 80% 82%, #3ddbb4 0 6px, rgb(61 219 180 / 0%) 7px), repeating-linear-gradient(115deg, #fff1f6 0 9px, #ffd3e3 9px 18px)',
    effects: {
      backdrop: 'penny-candy',
      intensity: 0.95,
      speed: 1,
      glassStrength: 0.2,
      surface: 'glaze',
      click: 'sprinkles',
      paused: false,
      interactive: true,
    },
  },
  {
    id: 'rainforest-canopy',
    name: 'Rainforest Canopy',
    tagline: 'Leaf-cast sunbeams, drifting fireflies, dappled cards & petals',
    preset: 'rainforest-canopy',
    swatch:
      'radial-gradient(ellipse 46% 74% at 0% 100%, #06120c 0%, rgb(6 18 12 / 0%) 72%), radial-gradient(ellipse 46% 74% at 100% 100%, #06120c 0%, rgb(6 18 12 / 0%) 72%), conic-gradient(from 150deg at 30% -24%, rgb(244 201 93 / 0%) 0deg, rgb(244 201 93 / 60%) 8deg, rgb(244 201 93 / 0%) 17deg, rgb(244 201 93 / 42%) 28deg, rgb(244 201 93 / 0%) 40deg, rgb(244 201 93 / 0%) 360deg), linear-gradient(180deg, #2f7a4f 0%, #134029 58%, #06120c 100%)',
    effects: {
      backdrop: 'jungle-canopy',
      intensity: 0.92,
      speed: 1,
      glassStrength: 0.28,
      surface: 'dappled',
      click: 'petals',
      paused: false,
      interactive: true,
    },
  },
  {
    id: 'coral-lagoon',
    name: 'Coral Lagoon',
    tagline: 'Aerial turquoise cove, dancing caustics, sea-glass cards & seafoam',
    preset: 'coral-lagoon',
    swatch:
      'radial-gradient(ellipse 42% 48% at 72% 38%, rgb(255 250 225 / 55%) 0%, rgb(255 250 225 / 0%) 70%), linear-gradient(106deg, #f3e6cf 0%, #ddc7a3 24%, #ffffff 28%, #8be8df 36%, #24b9be 68%, #0a6f87 100%)',
    effects: {
      backdrop: 'coral-shoreline',
      intensity: 0.92,
      speed: 1,
      glassStrength: 0.24,
      surface: 'caustic',
      click: 'seafoam',
      paused: false,
      interactive: true,
    },
  },
  {
    id: 'event-horizon',
    name: 'Event Horizon',
    tagline: 'WebGL gravitational black hole, prism sheen & shockwaves',
    preset: 'event-horizon',
    swatch:
      'radial-gradient(circle at 38% 52%, #05050a 0%, #05050a 17%, #fef3c7 22%, #f59e0b 32%, #a855f7 56%, #130b24 80%, #05050a 100%)',
    effects: {
      backdrop: 'custom-shader',
      intensity: 0.94,
      speed: 0.95,
      glassStrength: 0.28,
      surface: 'prism',
      click: 'supernova',
      paused: false,
      interactive: true,
    },
  },
  {
    id: 'deep-space',
    name: 'Deep Space',
    tagline: 'Glowing nebulae, a galaxy core, a planet horizon, meteors & stardust',
    preset: 'deep-space',
    swatch:
      'radial-gradient(ellipse 62% 130% at 14% 190%, #050616 0%, #050616 84%, #7fd6ff 86.5%, rgb(127 214 255 / 0%) 100%), radial-gradient(circle at 80% 70%, #ffd9a0 0%, rgb(255 198 128 / 0%) 20%), radial-gradient(ellipse 44% 58% at 84% 68%, #ff5fa8 0%, rgb(255 95 168 / 0%) 72%), radial-gradient(ellipse 56% 74% at 16% 24%, #4f6bff 0%, rgb(79 107 255 / 0%) 74%), radial-gradient(ellipse 26% 34% at 92% 10%, rgb(64 200 220 / 55%) 0%, rgb(64 200 220 / 0%) 72%), #050616',
    effects: {
      backdrop: 'nebula',
      intensity: 0.96,
      speed: 0.85,
      glassStrength: 0.3,
      surface: 'glass',
      click: 'stardust',
      paused: false,
      interactive: true,
    },
  },
  {
    id: 'phosphor-rain',
    name: 'Phosphor Rain',
    tagline: 'Phosphor rain, frosted glass & glyph bursts',
    preset: 'hacker-terminal',
    font: 'mono',
    swatch: 'linear-gradient(135deg, #040c06 0%, #0d3b1b 50%, #1fdf64 100%)',
    effects: {
      backdrop: 'digital-rain',
      backdropParams: {
        look: 'phosphor',
        charset: 'matrix',
        density: 0.46,
        intro: 'rain-in',
      },
      intensity: 0.8,
      speed: 1,
      glassStrength: 0.26,
      surface: 'glass',
      click: 'matrix-burst',
      paused: false,
      interactive: true,
    },
  },
  {
    id: 'miami-coast',
    name: 'Miami Coast',
    tagline: 'Sliced sunset, Deco skyline, palms & sparks',
    preset: 'miami-sunset',
    swatch: 'linear-gradient(135deg, #1f0e45 0%, #b3306c 45%, #ff6b4a 75%, #ffc46b 100%)',
    effects: {
      backdrop: 'sunset-horizon',
      intensity: 0.92,
      speed: 0.9,
      glassStrength: 0.24,
      surface: 'gradient',
      click: 'spark',
      paused: false,
      interactive: true,
    },
  },
  {
    id: 'prism-dream',
    name: 'Prism Dream',
    tagline: 'Aurora curtains, gradient cards & sparks',
    preset: 'prism-aurora',
    swatch:
      'linear-gradient(135deg, #ff3b8d 0%, #ffe600 33%, #22e58b 62%, #28d7ff 82%, #8b5cf6 100%)',
    effects: {
      backdrop: 'aurora',
      intensity: 0.85,
      speed: 0.85,
      glassStrength: 0.24,
      surface: 'gradient',
      click: 'spark',
      paused: false,
      interactive: true,
    },
  },
  {
    id: 'velvet-silk',
    name: 'Velvet Silk',
    tagline: 'Liquid satin folds, frosted glass & ripples',
    preset: 'crimson-velvet',
    swatch:
      'linear-gradient(128deg, #12060b 0%, #6d1430 34%, #e48aa0 50%, #8f1d3a 62%, #1c1016 100%)',
    effects: {
      backdrop: 'silk',
      intensity: 0.85,
      speed: 0.8,
      glassStrength: 0.26,
      surface: 'glass',
      click: 'ripple',
      paused: false,
      interactive: true,
    },
  },
  {
    id: 'midnight-grid',
    name: 'Midnight Grid',
    tagline: 'Outrun horizon grid, neon rims & ripples',
    preset: 'cyber-neon',
    swatch: 'linear-gradient(135deg, #060913 0%, #00f0ff 50%, #ff2a85 100%)',
    effects: {
      backdrop: 'cyber-grid',
      intensity: 0.82,
      speed: 1,
      glassStrength: 0.22,
      surface: 'neon',
      click: 'ripple',
      paused: false,
      interactive: true,
    },
  },
  {
    id: 'blueprint-studio',
    name: 'Blueprint Studio',
    tagline: 'Daylight cobalt ink rain & crisp ripples',
    preset: 'royal-cobalt',
    swatch: 'linear-gradient(135deg, #ebf0fa 0%, #93c5fd 55%, #1d4ed8 100%)',
    effects: {
      backdrop: 'digital-rain',
      backdropParams: {
        look: 'blueprint',
        charset: 'binary',
        density: 0.32,
        intro: 'filled',
      },
      intensity: 0.6,
      speed: 0.8,
      glassStrength: 0.18,
      surface: 'glass',
      click: 'ripple',
      paused: false,
      interactive: true,
    },
  },
];

/**
 * Shader-free Live Theme metadata for matching, naming, and clearing Live Themes
 * without pulling flagship WebGL GLSL shader sources into lightweight bundles
 * (such as `popup.html`). Full `LIVE_THEMES` with `customShader` attached live
 * in `./live-themes.ts`.
 */
export const LIVE_THEME_METAS: readonly LiveThemeMeta[] =
  RAW_LIVE_THEME_METAS as readonly LiveThemeMeta[];
