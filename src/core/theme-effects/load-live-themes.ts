// Loads the Live Themes with their shader source on first use. Light surfaces such as
// the quick menu list Live Themes from `LIVE_THEME_METAS` and call this only when one
// is about to be applied or previewed, so the shaders stay out of their startup bundle.

import type { LiveTheme } from './model';

let loaded: readonly LiveTheme[] | undefined;
let loading: Promise<readonly LiveTheme[]> | undefined;

export function loadLiveThemes(): Promise<readonly LiveTheme[]> {
  loading ??= import('./live-themes').then(
    (module) => {
      loaded = module.LIVE_THEMES;
      return loaded;
    },
    (error: unknown) => {
      // Let the next call try again.
      loading = undefined;
      throw error;
    },
  );
  return loading;
}

/** The Live Themes if they have already loaded. */
export function peekLiveThemes(): readonly LiveTheme[] | undefined {
  return loaded;
}
