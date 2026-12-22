// Runs a theme's moving scene inside one element, here the sample feed's pane. Loaded on
// demand: the renderers are large, and most themes have no scene.

import type { ThemeEffectsConfig } from '../../core/theme-effects/model';
import type { BackdropInstance } from '../../core/theme-effects/renderers/types';
import type { ThemePalette } from '../../core/theming/types';
import { BACKDROP_REGISTRY } from '../../core/theme-effects/backdrops';

/** Runs the backdrop of `effects` in `container` for as long as the container is on screen. */
export function mountScenePreview(
  container: HTMLElement,
  effects: ThemeEffectsConfig,
  palette: ThemePalette | null,
): () => void {
  const { backdrop } = effects;
  if (backdrop === 'none') {
    return () => undefined;
  }
  let running: BackdropInstance | null = null;
  const stop = (): void => {
    running?.destroy();
    running = null;
  };
  // Small windows hide the pane on some steps, and a hidden scene would draw at window size.
  const observer = new ResizeObserver(() => {
    if (container.clientWidth === 0) {
      stop();
      return;
    }
    running ??= BACKDROP_REGISTRY[backdrop].mount({
      doc: container.ownerDocument,
      container,
      foregroundParent: container.parentElement ?? undefined,
      palette,
      // With no palette of its own, the theme keeps this page's colors, which follow the system.
      hostScheme:
        palette?.colorScheme ??
        (globalThis.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
      // Scenes measure the pointer against the whole window, which this one doesn't fill.
      effects: { ...effects, interactive: false },
    });
  });
  observer.observe(container);
  return () => {
    observer.disconnect();
    stop();
  };
}
