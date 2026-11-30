// Tactile click micro-effects delegated directly to the unified declarative
// WAAPI emitter engine (`src/core/theme-engine/emitters.ts`).

import type { ThemePalette } from '../theming';
import type { ClickEffectId, EffectParamValues } from './model';
import {
  EASE_OUT,
  isInteractiveClickTarget,
  MAX_ACTIVE_NODES,
  mountInteractionEmitters,
} from '../theme-engine/emitters';

export { EASE_OUT, isInteractiveClickTarget, MAX_ACTIVE_NODES };

export interface ClickEffectOptions {
  /**
   * The backdrop reacts to bursts and pointer reactions are on. Glyph clicks then
   * cascade it: on interactive targets with particles, elsewhere without.
   */
  readonly cascade?: boolean;
  /**
   * Forward primary non-selection clicks to `onBurst` regardless of the active
   * `ClickEffectId` (used by backdrops that react to clicks themselves: Tier 2
   * `custom-scene` click bursts, Tier 3 `u_click`, Jungle Canopy, Coral Shoreline, and Nebula).
   */
  readonly alwaysCascade?: boolean;
  /** Optional validated click-effect parameter overrides (`scale`, `count`, `glyphs`, `style`). */
  readonly params?: EffectParamValues;
}

export interface ClickEffectsController {
  setEffect: (
    effect: ClickEffectId,
    palette: ThemePalette | null,
    options?: ClickEffectOptions,
  ) => void;
  /** Spawns the active effect at viewport coordinates (bypasses target gating). */
  triggerAt: (clientX: number, clientY: number) => void;
  destroy: () => void;
}

export function mountClickEffects(
  doc: Document,
  onBurst?: (normX: number, normY: number) => void,
): ClickEffectsController {
  const emitters = mountInteractionEmitters(doc, onBurst);
  return {
    setEffect(nextEffect, nextPalette, options) {
      emitters.sync({
        spec: nextEffect,
        palette: nextPalette,
        scheme: nextPalette?.colorScheme ?? 'dark',
        ...(options?.params ? { params: options.params } : {}),
        interactive: true,
        canCascade: options?.cascade ?? false,
        alwaysCascade: Boolean(options?.alwaysCascade),
      });
    },
    triggerAt(clientX, clientY) {
      emitters.triggerAt(clientX, clientY);
    },
    destroy() {
      emitters.dispose();
    },
  };
}
