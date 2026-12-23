// Page-world toggles for Facebook's own modules. They run in the page's own
// world, as part of the page-world side of the bridge (see `src/page-world.ts`),
// so this file imports only small page-world helpers and types, and keeps to small,
// reversible patches.
//
// Each Facebook module name and export below was verified live on 2026-12-22:
// - `CometHomeRefreshContext`: the mounted Home feed's `blockStaleFeedRefresh`,
//   which Facebook's own videos call while they play. The feed checks its
//   blockers when it is about to refresh, so this works however late it is taken.
// - `CometFeedStalenessConstantsEntryPointVariables`: holds the timeouts that
//   `useCometHomeStaleFeedRefresh` (`FEED_STALE_TIMEOUT`, `FEED_VISIBILITY_TIMEOUT`)
//   and `useCometFeedPushViewCloseRefresh` (`FEED_STALE_PUSH_VIEW_TIMEOUT`) copy
//   when they render. A feed that rendered first keeps the old timeouts, so
//   overriding these is not enough by itself.
// - `CometReturnToFeedRouteUtils`: `isRouteEligible` gates
//   `useStaleSessionReturnToFeed`, which navigates back to Home from groups,
//   profiles, Marketplace, single posts, stories, search and other pages after
//   the tab has been away.
// - `useGroupsCometCrossFeedRefresh`: refreshes `/groups/feed/` on return from
//   inactivity by calling its `refreshHandler` prop.

import type { PageToggle, PageToggles } from '../core/page-world';
import type { AnyFunction, Loose, PageLoader } from './module-hook';
import { HOME_REFRESH_MODULE, mountedHomeRefresh } from './home-refresh';
import { isObject, observeModules, readModuleEntry, writeProp } from './module-hook';

export type { PageLoader };

/** The toggle that stops Facebook's automatic feed refreshes and return-to-feed redirects. */
export const STOP_FEED_REFRESH = 'stop-feed-refresh';

/** Facebook's module names that drive automatic feed refreshes and stale-session redirects. */
export const STALENESS_MODULE = 'CometFeedStalenessConstantsEntryPointVariables';
export const RETURN_TO_FEED_MODULE = 'CometReturnToFeedRouteUtils';
export const GROUPS_REFRESH_MODULE = 'useGroupsCometCrossFeedRefresh';

const WATCHED_MODULES = [STALENESS_MODULE, RETURN_TO_FEED_MODULE, GROUPS_REFRESH_MODULE] as const;

/**
 * The staleness constants overridden while Anti-Zuck is on. They cover what a
 * block on the mounted feed does not: leaving before the feed is on the page,
 * and the feed Facebook prepares behind an open photo, which ignores blocks.
 *
 * `FEED_STALE_PUSH_VIEW_TIMEOUT` is set to `null` rather than `Infinity`
 * because `useCometFeedPushViewCloseRefresh` guards its block with `!= null`
 * and passes the timeout to `setTimeout`, where `Infinity` would overflow to
 * 0 ms. The other two are only compared with `>`, where `Infinity` never trips.
 */
const STALENESS_OVERRIDES: Readonly<Record<string, number | null>> = {
  FEED_STALE_TIMEOUT: Number.POSITIVE_INFINITY,
  FEED_VISIBILITY_TIMEOUT: Number.POSITIVE_INFINITY,
  FEED_STALE_PUSH_VIEW_TIMEOUT: null,
};

/** What the stop-feed-refresh toggle sends back. The content side checks it. */
export interface StopFeedRefreshAnswer {
  enabled: boolean;
  /** Which Facebook modules are currently patched. */
  patched: string[];
}

export interface DisposablePageToggle extends PageToggle {
  readonly dispose: () => void;
}

export interface StopFeedRefreshOptions {
  /**
   * When true, starts observing and listening at once, and wraps the Groups hook
   * with a pass-through. That hook keeps the handler it was given when it
   * mounted, so waiting for the toggle to arrive could miss a Groups feed that
   * loads first. Extensions such as Disable Page Visibility stop `blur` for
   * listeners on `window` added after their own, so ours must be there first.
   */
  readonly prewarm?: boolean;
}

/**
 * Builds one stateful `stop-feed-refresh` toggle bound to `loader` (which
 * defaults to `globalThis`). Turning it on blocks stale refreshes on the mounted
 * Home feed, then passively observes Facebook's three refresh modules via
 * `engines/meta-comet` and disables their automatic refreshes. Turning it off
 * releases the block and restores every original value and function immediately,
 * except that a prewarmed toggle keeps observing, and leaves its listeners and its
 * pass-through on the Groups hook, which do nothing while it is off. `dispose()`
 * always stops observation and removes both.
 */
export function createStopFeedRefreshToggle(
  loader: PageLoader = globalThis as PageLoader,
  { prewarm = false }: StopFeedRefreshOptions = {},
): DisposablePageToggle {
  let enabled = false;
  let disposed = false;
  let subscribedLazy = false;
  let stopObserving: (() => void) | undefined;

  let stalenessMod: Loose | undefined;
  const originalStaleness = new Map<string, unknown>();

  let returnToFeedMod: Loose | undefined;
  let originalIsRouteEligible: AnyFunction | undefined;

  let groupsRefreshMod: Loose | undefined;
  let groupsRefreshEntry: Loose | undefined;
  let originalGroupsHook: AnyFunction | undefined;
  let wrappedGroupsHook: AnyFunction | undefined;
  // Keeps the wrapped `refreshHandler` reference stable across re-renders so
  // React Compiler's memoization inside `useGroupsCometCrossFeedRefresh` does
  // not tear down and re-subscribe its effect on every render.
  const gatedHandlers = new WeakMap<AnyFunction, AnyFunction>();

  const gateHandler = (handler: AnyFunction): AnyFunction => {
    let gated = gatedHandlers.get(handler);
    if (!gated) {
      gated = (...args: unknown[]) => (enabled ? undefined : handler(...args));
      gatedHandlers.set(handler, gated);
    }
    return gated;
  };

  /** The mounted feed's `blockStaleFeedRefresh` we hold a block from, and that block. */
  let hold: { readonly block: unknown; readonly blocker: Loose } | undefined;

  const releaseHomeFeed = (): void => {
    const blocker = hold?.blocker;
    hold = undefined;
    if (typeof blocker?.dispose === 'function') {
      try {
        blocker.dispose();
      } catch {
        // Facebook's own failure must not keep the other modules from being restored.
      }
    }
  };

  /** Blocks stale refreshes on the Home feed mounted now. Returns whether one is blocked. */
  const holdHomeFeed = (): boolean => {
    const block = mountedHomeRefresh(loader)?.blockStaleFeedRefresh;
    if (typeof block !== 'function') {
      return false;
    }
    if (block !== hold?.block) {
      releaseHomeFeed();
      try {
        const blocker: unknown = block();
        hold = isObject(blocker) ? { block, blocker } : undefined;
      } catch {
        // Facebook's own failure must not keep the other modules from being patched.
      }
    }
    return hold !== undefined;
  };

  // Facebook only calls a feed stale after the window lost focus or the tab was
  // hidden, so taking the block then covers a feed that mounted at any time.
  const onLeave = (event: Event): void => {
    // Capturing on `window` also sees `blur` from every field that loses focus.
    if (enabled && !(event.target instanceof Element)) {
      holdHomeFeed();
    }
  };

  /** Prewarmed, the listeners and the Groups wrapper stay while the toggle is off, and do nothing. */
  const staysInstalled = (): boolean => enabled || (prewarm && !disposed);

  const syncLeaveListeners = (): void => {
    const method = staysInstalled() ? 'addEventListener' : 'removeEventListener';
    // Firefox runs capturing listeners on `window` before the others, whatever the
    // order they were added in, so an extension's capturing one would beat a plain one.
    globalThis[method]('blur', onLeave, true);
    globalThis[method]('visibilitychange', onLeave, true);
  };

  const applyStaleness = (): boolean => {
    if (!stalenessMod) {
      return false;
    }
    let changed = false;
    for (const [key, override] of Object.entries(STALENESS_OVERRIDES)) {
      if (!(key in stalenessMod)) {
        continue;
      }
      if (!originalStaleness.has(key)) {
        originalStaleness.set(key, stalenessMod[key]);
      }
      if (writeProp(stalenessMod, key, enabled ? override : originalStaleness.get(key))) {
        changed = true;
      }
    }
    return changed;
  };

  const applyReturnToFeed = (): boolean => {
    if (!returnToFeedMod) {
      return false;
    }
    if (!originalIsRouteEligible && typeof returnToFeedMod.isRouteEligible === 'function') {
      originalIsRouteEligible = returnToFeedMod.isRouteEligible as AnyFunction;
    }
    if (!originalIsRouteEligible) {
      return false;
    }
    const replacement: AnyFunction = enabled ? () => false : originalIsRouteEligible;
    return writeProp(returnToFeedMod, 'isRouteEligible', replacement);
  };

  const applyGroupsRefresh = (): boolean => {
    if (!groupsRefreshMod && !groupsRefreshEntry) {
      return false;
    }
    if (!groupsRefreshMod && groupsRefreshEntry && isObject(groupsRefreshEntry.exports)) {
      groupsRefreshMod = groupsRefreshEntry.exports;
    }
    if (!originalGroupsHook) {
      if (groupsRefreshEntry && typeof groupsRefreshEntry.defaultExport === 'function') {
        originalGroupsHook = groupsRefreshEntry.defaultExport as AnyFunction;
      } else if (groupsRefreshMod && typeof groupsRefreshMod.default === 'function') {
        originalGroupsHook = groupsRefreshMod.default as AnyFunction;
      }
    }
    if (!originalGroupsHook) {
      return false;
    }
    const baseHook = originalGroupsHook;
    wrappedGroupsHook ??= (props: unknown, ...rest: unknown[]) => {
      if (isObject(props) && typeof props.refreshHandler === 'function') {
        return baseHook(
          { ...props, refreshHandler: gateHandler(props.refreshHandler as AnyFunction) },
          ...rest,
        );
      }
      return baseHook(props, ...rest);
    };
    const wrapped = wrappedGroupsHook;
    const wraps = staysInstalled();
    // Restoring touches only our own wrapper: when the extension reloads, the new
    // page-world side has already put its wrapper here before this one is disposed.
    const write = (target: Loose, key: string): boolean =>
      (wraps || target[key] === wrapped) && writeProp(target, key, wraps ? wrapped : baseHook);
    let changed = false;
    // Facebook's default-import helper reads `entry.defaultExport`, while
    // namespace imports read `entry.exports.default`, so update both when present.
    if (groupsRefreshEntry && write(groupsRefreshEntry, 'defaultExport')) {
      changed = true;
    }
    if (groupsRefreshMod && write(groupsRefreshMod, 'default')) {
      changed = true;
    }
    return changed;
  };

  const applyAll = (): string[] => {
    const patched: string[] = [];
    if (enabled && holdHomeFeed()) {
      patched.push(HOME_REFRESH_MODULE);
    }
    if (applyStaleness() && enabled) {
      patched.push(STALENESS_MODULE);
    }
    if (applyReturnToFeed() && enabled) {
      patched.push(RETURN_TO_FEED_MODULE);
    }
    if (applyGroupsRefresh() && enabled) {
      patched.push(GROUPS_REFRESH_MODULE);
    }
    return patched;
  };

  const stopPolling = (force = false): void => {
    if (!force && subscribedLazy) {
      return;
    }
    stopObserving?.();
    stopObserving = undefined;
  };

  const allCaptured = (): boolean =>
    Boolean(
      stalenessMod && returnToFeedMod && (groupsRefreshMod !== undefined || groupsRefreshEntry),
    );

  const captureStaleness = (loaded: unknown): void => {
    if (!stalenessMod && isObject(loaded)) {
      stalenessMod = loaded;
      if (enabled) {
        applyStaleness();
      }
    }
  };

  const captureReturnToFeed = (loaded: unknown): void => {
    if (!returnToFeedMod && isObject(loaded)) {
      returnToFeedMod = loaded;
      if (enabled) {
        applyReturnToFeed();
      }
    }
  };

  const captureGroups = (loaded: unknown, entry?: Loose): void => {
    if (entry && !groupsRefreshEntry) {
      groupsRefreshEntry = entry;
      if (isObject(entry.exports)) {
        groupsRefreshMod = entry.exports;
      } else if (isObject(loaded)) {
        groupsRefreshMod = loaded;
      }
    } else if (isObject(loaded)) {
      groupsRefreshMod = loaded;
    } else if (typeof loaded === 'function') {
      const found = readModuleEntry(loader, GROUPS_REFRESH_MODULE);
      if (found) {
        groupsRefreshEntry = found;
        if (isObject(found.exports)) {
          groupsRefreshMod = found.exports;
        }
      }
    }
    if (staysInstalled() && (groupsRefreshMod || groupsRefreshEntry)) {
      applyGroupsRefresh();
      // Haste may populate `entry.defaultExport` on the microtask after the factory ran.
      if (groupsRefreshEntry && typeof groupsRefreshEntry.defaultExport !== 'function') {
        queueMicrotask(() => {
          if (staysInstalled()) {
            applyGroupsRefresh();
          }
        });
      }
    }
  };

  const startWatching = (): void => {
    if (allCaptured() || stopObserving || subscribedLazy) {
      return;
    }
    const missing = WATCHED_MODULES.filter((name) => {
      if (name === STALENESS_MODULE) {
        return !stalenessMod;
      }
      if (name === RETURN_TO_FEED_MODULE) {
        return !returnToFeedMod;
      }
      return !(groupsRefreshMod || groupsRefreshEntry);
    });
    if (missing.length === 0) {
      return;
    }
    stopObserving = observeModules(
      loader,
      missing,
      ({ name, exports: exp, loaded, entry }) => {
        const resolved = loaded ?? exp;
        if (name === STALENESS_MODULE) {
          captureStaleness(resolved);
        } else if (name === RETURN_TO_FEED_MODULE) {
          captureReturnToFeed(resolved);
        } else if (name === GROUPS_REFRESH_MODULE) {
          captureGroups(resolved, entry);
        }
        if (allCaptured()) {
          stopPolling(true);
        }
      },
      {
        onRequireLazy: () => {
          subscribedLazy = true;
        },
      },
    );
    if (allCaptured()) {
      stopPolling(true);
    }
  };

  const toggle = (next: boolean): StopFeedRefreshAnswer => {
    enabled = next;
    syncLeaveListeners();
    if (enabled) {
      startWatching();
    } else {
      // A prewarmed toggle keeps looking, so a Groups feed that loads while it is
      // off is wrapped too and can be stopped once it is on again.
      if (!staysInstalled()) {
        stopPolling();
      }
      releaseHomeFeed();
    }
    return { enabled, patched: applyAll() };
  };

  if (prewarm) {
    syncLeaveListeners();
    startWatching();
  }

  return Object.assign(toggle, {
    dispose() {
      disposed = true;
      subscribedLazy = false;
      toggle(false);
    },
  });
}

/** Every toggle the page-world side offers. */
export const PAGE_TOGGLES: PageToggles = {
  [STOP_FEED_REFRESH]: createStopFeedRefreshToggle(),
};
