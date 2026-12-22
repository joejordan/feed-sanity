// Shared contracts between the effects layer controller and backdrop renderers.

import type { ThemeColorScheme, ThemePalette } from '../../theming';
import type { ThemeEffectsConfig } from '../model';

export interface BackdropContext {
  readonly doc: Document;
  readonly container: HTMLElement;
  readonly palette: ThemePalette | null;
  readonly hostScheme: ThemeColorScheme;
  readonly effects: ThemeEffectsConfig;
  /** True when Calm FX mode is active (suppress foreground overlays & soften lively motion). */
  readonly calm?: boolean;
  /**
   * Where decorations in front of the page go, for a scene shown in one part of the window.
   * It must be positioned. Defaults to the whole page.
   */
  readonly foregroundParent?: HTMLElement | undefined;
}

export interface BackdropInstance {
  update: (ctx: BackdropContext) => void;
  burst?: (normX: number, normY: number) => void;
  /**
   * Called once when the backdrop starts crossfading out. Its host fades by itself; this is
   * for anything the backdrop keeps outside the host, such as decorations in front of the page.
   */
  retire?: () => void;
  destroy: () => void;
}
