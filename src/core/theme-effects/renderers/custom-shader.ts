// Tier 3 Opt-In Custom GLSL Fragment Shader Runner delegated to the unified
// WebGL 2 (with automatic WebGL 1 fallback) shader engine (`src/core/theme-engine/`).

import type { EffectParamValue } from '../model';
import type { CustomShaderParamSpec, CustomShaderSpec } from '../scene-schema';
import type { ScenePalette } from './palette';
import type { BackdropContext, BackdropInstance } from './types';
import { buildEngineFragmentProgram } from '../../theme-engine/glsl';
import { createMultiPassWebglFactory } from '../../theme-engine/webgl2';
import { resolveEffectParams } from '../model';
import { hexRgb, rgbCss, rgbUnit } from './palette';
import { BUILTIN_SHADER_WATCHDOG, mountScene } from './scene-host';

/**
 * Wraps a validated `CustomShaderSpec` into a complete GLSL fragment source
 * with standard uniforms, noise & math helpers, custom `u_<key>` param uniforms,
 * and a Shadertoy `mainImage(...)` adapter when used.
 */
export function buildCustomFragmentSource(spec: CustomShaderSpec): string | null {
  return (
    buildEngineFragmentProgram({
      fragment: spec.fragment,
      glslVersion: 100,
      targetVersion: 100,
      ...(spec.params ? { params: spec.params } : {}),
    })?.source ?? null
  );
}

/**
 * Encodes one resolved param value as the float components uploaded to its
 * `u_<key>` uniform: an enum as its option index, a boolean as `0` or `1`, a
 * color as unit RGB. Returns `null` when the value does not fit the param kind.
 */
export function encodeShaderParam(
  param: CustomShaderParamSpec,
  value: EffectParamValue | undefined,
): readonly [number] | readonly [number, number, number] | null {
  switch (param.kind) {
    case 'color':
      return typeof value === 'string' ? rgbUnit(hexRgb(value)) : null;
    case 'boolean':
      return [value === true ? 1 : 0];
    case 'enum':
      return typeof value === 'string' ? [Math.max(param.options.indexOf(value), 0)] : null;
    case 'number':
      return typeof value === 'number' ? [value] : null;
  }
}

function buildShaderCssFallback(spec: CustomShaderSpec | undefined, palette: ScenePalette): string {
  if (spec?.fallbackColors) {
    return `linear-gradient(135deg, ${spec.fallbackColors[0]} 0%, ${spec.fallbackColors[1]} 100%)`;
  }
  return `radial-gradient(ellipse 80% 65% at 50% 35%, ${rgbCss(palette.accent, 0.3)} 0%, ${rgbCss(palette.background, 0.94)} 100%)`;
}

function sameShaderSpec(a: CustomShaderSpec | undefined, b: CustomShaderSpec | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  if (a.fragment !== b.fragment || a.renderScale !== b.renderScale || a.fps !== b.fps) {
    return false;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Mounts a Tier 3 opt-in WebGL 2 (with automatic WebGL 1 fallback) custom fragment
 * shader backdrop with watchdog fallback and live param uniform updates.
 */
export function mountCustomShaderBackdrop(initial: BackdropContext): BackdropInstance {
  let activeSpec = initial.effects.customShader;
  let lastBackdropParams = initial.effects.backdropParams;
  let activeParamSpecs: readonly CustomShaderParamSpec[] = activeSpec?.params ?? [];
  let cachedResolvedParams = resolveEffectParams(activeParamSpecs, lastBackdropParams);

  const mountInner = (
    ctx: BackdropContext,
    spec: CustomShaderSpec | undefined,
  ): BackdropInstance => {
    activeParamSpecs = spec?.params ?? [];
    cachedResolvedParams = resolveEffectParams(activeParamSpecs, ctx.effects.backdropParams);
    lastBackdropParams = ctx.effects.backdropParams;
    const factories = spec
      ? [
          createMultiPassWebglFactory({
            buffers: [],
            shader: {
              kind: 'shader',
              glslVersion: 100,
              fragment: spec.fragment,
              ...(spec.renderScale === undefined ? {} : { renderScale: spec.renderScale }),
            },
            params: activeParamSpecs,
            signals: {},
            resources: new Map(),
            getParams: () => cachedResolvedParams,
          }),
        ]
      : [];

    return mountScene(ctx, {
      factories,
      cssFallback: (palette) => buildShaderCssFallback(spec, palette),
      fps: spec?.fps ?? 24,
      startTime: 2,
      trackScroll: true,
      acceptsBursts: true,
      watchdog: BUILTIN_SHADER_WATCHDOG,
    });
  };

  let inner = mountInner(initial, activeSpec);

  return {
    update(next) {
      const nextSpec = next.effects.customShader;
      if (!sameShaderSpec(activeSpec, nextSpec)) {
        inner.destroy();
        activeSpec = nextSpec;
        inner = mountInner(next, activeSpec);
        return;
      }
      if (next.effects.backdropParams !== lastBackdropParams) {
        lastBackdropParams = next.effects.backdropParams;
        cachedResolvedParams = resolveEffectParams(activeParamSpecs, lastBackdropParams);
      }
      inner.update(next);
    },
    burst(normX, normY) {
      inner.burst?.(normX, normY);
    },
    destroy() {
      inner.destroy();
    },
  };
}
