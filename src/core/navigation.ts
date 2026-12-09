import type { UrlChangeOptions } from './page-watcher';
import { pageWatcher } from './page-watcher';

/**
 * Calls `listener` when the page address changes without a reload, as it does
 * when moving around a single-page app. Returns a function that stops it.
 *
 * The check runs on the content script's shared page watcher; see
 * `PageWatcher.onUrlChange` in `src/core/page-watcher.ts`.
 */
export function onUrlChange(listener: () => void, options?: UrlChangeOptions): () => void {
  return pageWatcher.onUrlChange(listener, options);
}

export interface RedirectGuard {
  /** Records that a redirect just fired at `now` (persisted in `sessionStorage` with an in-memory fallback). */
  readonly noteRedirect: (now?: number) => void;
  /** True while `now` falls within `windowMs` after the last recorded redirect. */
  readonly recentlyRedirected: (now?: number) => boolean;
}

/**
 * Tab-scoped redirect loop guard backed by `sessionStorage` with an in-memory
 * fallback when storage is unavailable or blocked. Prevents redirect loops if
 * a host site redirects back to the original URL.
 */
export function createRedirectGuard(storageKey: string, windowMs: number): RedirectGuard {
  let memoryTimestamp = Number.NEGATIVE_INFINITY;
  let storageWriteFailed = false;

  const readTimestamp = (): number | null => {
    if (storageWriteFailed) {
      return Number.isFinite(memoryTimestamp) ? memoryTimestamp : null;
    }
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw === null) {
        return null;
      }
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : null;
    } catch {
      // sessionStorage unavailable; fall back to in-memory timestamp.
      return Number.isFinite(memoryTimestamp) ? memoryTimestamp : null;
    }
  };

  return {
    noteRedirect(now = Date.now()) {
      memoryTimestamp = now;
      try {
        sessionStorage.setItem(storageKey, String(now));
        storageWriteFailed = false;
      } catch {
        // QuotaExceededError or privacy restrictions; consult in-memory timestamp.
        storageWriteFailed = true;
      }
    },
    recentlyRedirected(now = Date.now()) {
      const at = readTimestamp();
      if (at === null) {
        return false;
      }
      const since = now - at;
      return since >= 0 && since < windowMs;
    },
  };
}
