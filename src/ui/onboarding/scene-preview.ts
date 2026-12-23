// Runs a theme's moving scene behind the setup guide. Loaded on demand: the renderers are
// large, and most themes have no scene.

import type { ThemeEffectsConfig } from '../../core/theme-effects/model';
import type { ThemePalette } from '../../core/theming/types';
import { BACKDROP_REGISTRY } from '../../core/theme-effects/backdrops';

/**
 * Runs the backdrop of `effects` in `container` until unmounted. The container has to start at
 * the window's top left corner, which is where scenes measure the pointer from.
 */
export function mountScenePreview(
  container: HTMLElement,
  effects: ThemeEffectsConfig,
  palette: ThemePalette | null,
): () => void {
  const { backdrop } = effects;
  if (backdrop === 'none') {
    return () => undefined;
  }
  const running = BACKDROP_REGISTRY[backdrop].mount({
    doc: container.ownerDocument,
    container,
    // Frost and snowflakes stay in the scene too, behind the guide's own buttons.
    foregroundParent: container,
    palette,
    // With no palette of its own, the theme keeps this page's colors, which follow the system.
    hostScheme:
      palette?.colorScheme ??
      (globalThis.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
    effects,
  });
  return () => running.destroy();
}
