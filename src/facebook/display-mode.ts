import type { PageBridge } from '../core/bridge';
import type { HostModeSync } from '../core/site';
import type { ThemeColorScheme } from '../core/theming';
import { SET_DISPLAY_MODE } from './display-mode-page';

/**
 * Coalesces quick theme changes (hovering across previews) so Facebook re-renders once
 * per settled choice, as its own toggle does.
 */
export const DISPLAY_MODE_DELAY_MS = 150;

/**
 * Sends the active theme's polarity to the page-world `set-display-mode` action, so
 * Facebook renders in the same light or dark mode as the theme; `null` (Site Default,
 * site off) puts back the account's own setting. The latest request wins.
 */
export function createDisplayModeSync(
  bridge: Pick<PageBridge, 'run'>,
  delayMs = DISPLAY_MODE_DELAY_MS,
): HostModeSync {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Facebook starts in the account's own mode, so there is nothing to restore until a
  // theme polarity has been sent.
  // `undefined` means unknown (a request failed), so the next request always goes through.
  let sent: ThemeColorScheme | null | undefined = null;
  let disposed = false;

  const send = (mode: ThemeColorScheme | null): void => {
    if (mode === sent) {
      return;
    }
    sent = mode;
    // The page world applies the mode (or keeps retrying while Facebook boots) and stamps
    // `<html>` itself, and requests arrive in order, so the answer carries nothing needed here.
    void bridge.run(SET_DISPLAY_MODE, { mode }).catch(() => {
      if (sent === mode) {
        sent = undefined;
      }
    });
  };

  return {
    set(scheme) {
      if (disposed) {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(send, delayMs, scheme);
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
