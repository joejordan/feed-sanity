// Tier 2 Declarative Scene Layer Renderer delegated directly to the unified
// coalesced backdrop render graph (`src/core/theme-engine/backdrop-graph.ts`).

import type { BackdropSpec, NonShaderBackdropLayerSpec } from '../../theme-engine/types';
import type { CustomSceneSpec, GradientSceneLayer } from '../scene-schema';
import type { ScenePalette } from './palette';
import type { BackdropContext, BackdropInstance } from './types';
import { mountBackdropGraph } from '../../theme-engine/backdrop-graph';
import { hexRgb, rgbCss } from './palette';

function resolveFallbackColor(
  ref: string,
  palette: ScenePalette,
): readonly [number, number, number] {
  if (
    ref === 'accent' ||
    ref === 'alt' ||
    ref === 'background' ||
    ref === 'surface' ||
    ref === 'text'
  ) {
    return palette[ref];
  }
  return hexRgb(ref);
}

function buildSceneCssFallback(spec: CustomSceneSpec | undefined, palette: ScenePalette): string {
  const firstGradient = spec?.layers.find(
    (layer): layer is GradientSceneLayer => layer.kind === 'gradient',
  );
  if (firstGradient && firstGradient.colors.length >= 2) {
    const stops = firstGradient.colors.map((ref) =>
      rgbCss(resolveFallbackColor(ref, palette), 0.72),
    );
    return `linear-gradient(${firstGradient.angle ?? 180}deg, ${stops.join(', ')})`;
  }
  return `radial-gradient(ellipse 75% 65% at 50% 35%, ${rgbCss(palette.accent, 0.28)} 0%, ${rgbCss(palette.background, 0.92)} 100%)`;
}

function toUnifiedBackdropSpec(spec: CustomSceneSpec | undefined): BackdropSpec {
  const layers = (spec?.layers ?? []).map((layer): NonShaderBackdropLayerSpec => {
    // Legacy Tier 2 gradient layers default to gentle drift (`0.2`) so they animate on Canvas 2D.
    if (layer.kind === 'gradient' && layer.drift === undefined) {
      return { ...layer, drift: 0.2 };
    }
    return layer;
  });
  return {
    fps: spec?.fps ?? 24,
    layers,
  };
}

function sameSceneSpec(a: CustomSceneSpec | undefined, b: CustomSceneSpec | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Mounts a Tier 2 declarative multi-layer Canvas 2D scene backdrop via `mountBackdropGraph`. */
export function mountCustomSceneBackdrop(initial: BackdropContext): BackdropInstance {
  let activeSpec = initial.effects.customScene;

  const mountInner = (ctx: BackdropContext): BackdropInstance =>
    mountBackdropGraph(ctx, {
      spec: toUnifiedBackdropSpec(activeSpec),
      params: [],
      paramValues: {},
      signals: {},
      resources: {},
      cssFallback: (palette) => buildSceneCssFallback(activeSpec, palette),
    });

  let host = mountInner(initial);

  return {
    update(next) {
      const nextSpec = next.effects.customScene;
      if (!sameSceneSpec(activeSpec, nextSpec)) {
        host.destroy();
        activeSpec = nextSpec;
        host = mountInner(next);
        return;
      }
      host.update(next);
    },
    burst(normX, normY) {
      host.burst?.(normX, normY);
    },
    destroy() {
      host.destroy();
    },
  };
}
