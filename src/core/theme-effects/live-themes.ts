// Curated Live Themes with flagship WebGL GLSL shaders attached.
// Kept separate from `model.ts` so lightweight consumers (such as `popup.html`)
// can match and display active Live Themes without bundling GLSL shader source strings.

import type { LiveTheme } from './model';
import type { CustomShaderSpec } from './scene-schema';
import { EVENT_HORIZON_SHADER } from './event-horizon-shader';
import { LUMINOUS_TIDE_SHADER } from './luminous-tide-shader';
import { LIVE_THEME_METAS } from './model';

const LIVE_THEME_SHADERS: Readonly<Record<string, CustomShaderSpec>> = {
  'luminous-tide': LUMINOUS_TIDE_SHADER,
  'event-horizon': EVENT_HORIZON_SHADER,
};

/**
 * Curated one-click Live Themes combining palette, live backdrop (including
 * flagship Tier 3 GLSL shaders), surface finish, and click feedback.
 */
export const LIVE_THEMES: readonly LiveTheme[] = LIVE_THEME_METAS.map((meta): LiveTheme => {
  const customShader = LIVE_THEME_SHADERS[meta.id];
  if (meta.effects.backdrop === 'custom-shader' && !customShader) {
    throw new Error(`Missing shader definition for Live Theme "${meta.id}".`);
  }
  const base: Omit<LiveTheme, 'effects'> = {
    id: meta.id,
    name: meta.name,
    tagline: meta.tagline,
    preset: meta.preset,
    swatch: meta.swatch,
    ...(meta.font ? { font: meta.font } : {}),
  };
  return {
    ...base,
    effects: customShader ? { ...meta.effects, customShader } : meta.effects,
  };
});
