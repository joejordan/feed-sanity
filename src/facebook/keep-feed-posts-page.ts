// Page-world action that prevents Facebook Comet from permanently clearing or
// unmounting scrolled-past feed posts until the user switches feeds or reloads.
// Runs in the page's own world, so it imports only types and small Meta Comet
// module-observation helpers.
//
// Each Facebook module name and export below was verified live on 2026-11-28:
// - `useCometCappedList(fullList, maxLength, getItemID, ...)`: tracks off-screen
//   feed items and adds excess items to `cappedItemIDs`. Passing `maxLength = 0`
//   preserves identical React hook order and returns `null` (unlimited); passing
//   a positive integer enforces that exact cap natively.
// - `CappedListItemTracker.react`: returns `null` whenever `cappedItemIDs.has(id)`,
//   collapsing the feed unit permanently to 0 px and detaching its visibility
//   observer. Wrapping it defensively guarantees zero permanent wipes in
//   unlimited mode even if a caller captured `useCometCappedList` early.
// - `cometCappedListFactory`: returns `{ CappedListItemTracker, useCometCappedList }`
//   from closure-captured module references; wrapping its return value with
//   WeakMap-cached wrappers keeps React component identity stable across renders.
// - `VirtualizationExperimentSettings`: `isSurfaceEnabled` / `isHidingDisabled`
//   gate `CometHideableComponentExperiment.react` for `comet_feed_unit_card` and
//   `comet_feed_show_case_unit` (leaving Messenger, Marketplace, and photo grids
//   virtualized).
// - `CometVirtualization.react`: belt-and-suspenders wrapper forcing
//   `disableHiding: true` and `unmountHiddenChildren: false` for feed card
//   surfaces even if `CometHideableComponentExperiment` already memoized its
//   settings before our feature activated.

import type { DisposablePageAction, PageAction } from '../core/page-world';
import type { AnyFunction, Loose, PageLoader } from './module-hook';
import { isObject, observeModules, readModuleEntry, writeProp } from './module-hook';

/** The page-world action that keeps scrolled-past Facebook feed posts mounted. */
export const KEEP_FEED_POSTS = 'keep-feed-posts';

export const USE_CAPPED_LIST_MODULE = 'useCometCappedList';
export const CAPPED_LIST_TRACKER_MODULE = 'CappedListItemTracker.react';
export const CAPPED_LIST_FACTORY_MODULE = 'cometCappedListFactory';
export const VIRTUALIZATION_SETTINGS_MODULE = 'VirtualizationExperimentSettings';
export const COMET_VIRTUALIZATION_MODULE = 'CometVirtualization.react';

/** Only news-feed card surfaces are kept mounted; Messenger/Marketplace/photos stay virtualized. */
export const FEED_VIRTUALIZATION_SURFACES: ReadonlySet<string> = new Set([
  'comet_feed_unit_card',
  'comet_feed_show_case_unit',
]);

const SETTINGS_OVERRIDES = [
  ['isSurfaceEnabled', false],
  ['isHidingDisabled', true],
] as const;

export interface KeepFeedPostsAnswer {
  enabled: boolean;
  /** `0` means unlimited; a positive integer overrides `useCometCappedList`'s `maxLength`. */
  maxPosts: number;
  /** Which Facebook modules are currently patched. */
  patched: string[];
}

interface DefaultFunctionSlot {
  readonly name: string;
  readonly wrap: (base: AnyFunction) => AnyFunction;
  /** Keep the single wrapper installed while alive (pass-through when disabled) so React never remounts components. */
  readonly keepIdentity: boolean;
  mod: Loose | undefined;
  entry: Loose | undefined;
  original: AnyFunction | undefined;
  wrapped: AnyFunction | undefined;
}

const isFeedSurface = (surface: unknown): boolean =>
  typeof surface === 'string' && FEED_VIRTUALIZATION_SURFACES.has(surface);

const hasSlot = (slot: DefaultFunctionSlot): boolean => Boolean(slot.mod || slot.entry);

/** Normalizes the requested cap: positive integers stay as-is; 0 / negative / invalid means unlimited (`0`). */
export function normalizeMaxPosts(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return 0;
  }
  return Math.floor(raw);
}

export interface KeepFeedPostsOptions {
  /**
   * When true, starts passively observing Comet's capped-list and feed-card
   * virtualization modules immediately at `document_start` and installs
   * pass-through wrappers as modules initialize, preventing a race where
   * `CometNewsFeed.react` captures unwrapped functions before the content
   * script finishes reading storage and connects the bridge.
   */
  readonly prewarm?: boolean;
}

/**
 * Builds one stateful `keep-feed-posts` page-world action bound to `loader`.
 *
 * Passively observes Comet's capped-list and feed-card virtualization modules
 * via `engines/meta-comet`. Passing `{ enabled: false }` restores original
 * behavior immediately without triggering React component remounts, and
 * `dispose()` restores every patched module export cleanly.
 */
export function createKeepFeedPostsAction(
  loader: PageLoader = globalThis as PageLoader,
  options: KeepFeedPostsOptions = {},
): DisposablePageAction {
  const prewarm = options.prewarm === true;
  let disposed = false;
  let enabled = false;
  let maxPosts = 0;
  let subscribedLazy = false;
  let stopObserving: (() => void) | undefined;

  let settingsMod: Loose | undefined;
  const originalSettings = new Map<string, AnyFunction>();
  const wrappedSettings = new Map<string, AnyFunction>();

  // Identity-stable wrapper caches so React never treats wrapped components
  // returned from `cometCappedListFactory` as new component types across renders.
  const wrappedFunctions = new WeakSet<AnyFunction>();
  const wrappedHooks = new WeakMap<AnyFunction, AnyFunction>();
  const wrappedTrackers = new WeakMap<AnyFunction, AnyFunction>();

  const memoizeWrapper = (
    cache: WeakMap<AnyFunction, AnyFunction>,
    build: (base: AnyFunction) => AnyFunction,
  ): ((base: AnyFunction) => AnyFunction) => {
    return (base: AnyFunction): AnyFunction => {
      if (wrappedFunctions.has(base)) {
        return base;
      }
      let wrapped = cache.get(base);
      if (!wrapped) {
        wrapped = build(base);
        wrappedFunctions.add(wrapped);
        cache.set(base, wrapped);
      }
      return wrapped;
    };
  };

  const getWrappedUseCappedList = memoizeWrapper(
    wrappedHooks,
    (base) =>
      function wrappedUseCometCappedList(
        this: unknown,
        fullList: unknown,
        maxLength: unknown,
        ...rest: unknown[]
      ): unknown {
        return base.call(this, fullList, enabled ? maxPosts : maxLength, ...rest);
      },
  );

  const getWrappedTracker = memoizeWrapper(
    wrappedTrackers,
    (base) =>
      function wrappedCappedListItemTracker(
        this: unknown,
        props: unknown,
        ...rest: unknown[]
      ): unknown {
        if (
          enabled &&
          maxPosts === 0 &&
          isObject(props) &&
          (props.cappedItemIDs != null ||
            props.onItemOffScreen != null ||
            props.onItemOnScreen != null)
        ) {
          return base.call(
            this,
            {
              ...props,
              cappedItemIDs: undefined,
              onItemOffScreen: undefined,
              onItemOnScreen: undefined,
            },
            ...rest,
          );
        }
        return base.call(this, props, ...rest);
      },
  );

  const buildFactoryWrapper = (base: AnyFunction): AnyFunction =>
    function wrappedCappedListFactory(this: unknown, ...args: unknown[]): unknown {
      const result = base.apply(this, args);
      if (!isObject(result)) {
        return result;
      }
      const rawHook = result.useCometCappedList;
      const rawTracker = result.CappedListItemTracker;
      const nextHook =
        typeof rawHook === 'function' ? getWrappedUseCappedList(rawHook as AnyFunction) : rawHook;
      const nextTracker =
        typeof rawTracker === 'function'
          ? getWrappedTracker(rawTracker as AnyFunction)
          : rawTracker;
      if (nextHook === rawHook && nextTracker === rawTracker) {
        return result;
      }
      return {
        ...result,
        useCometCappedList: nextHook,
        CappedListItemTracker: nextTracker,
      };
    };

  const buildVirtualizationWrapper = (base: AnyFunction): AnyFunction =>
    function wrappedCometVirtualization(
      this: unknown,
      props: unknown,
      ...rest: unknown[]
    ): unknown {
      if (
        enabled &&
        isObject(props) &&
        isFeedSurface(props.callingSurface) &&
        (props.disableHiding !== true || props.unmountHiddenChildren !== false)
      ) {
        return base.call(
          this,
          {
            ...props,
            disableHiding: true,
            unmountHiddenChildren: false,
          },
          ...rest,
        );
      }
      return base.call(this, props, ...rest);
    };

  const makeSlot = (
    name: string,
    wrap: (base: AnyFunction) => AnyFunction,
    keepIdentity: boolean,
  ): DefaultFunctionSlot => ({
    name,
    wrap,
    keepIdentity,
    mod: undefined,
    entry: undefined,
    original: undefined,
    wrapped: undefined,
  });

  const defaultSlots: readonly DefaultFunctionSlot[] = [
    makeSlot(USE_CAPPED_LIST_MODULE, getWrappedUseCappedList, false),
    makeSlot(CAPPED_LIST_TRACKER_MODULE, getWrappedTracker, true),
    makeSlot(CAPPED_LIST_FACTORY_MODULE, buildFactoryWrapper, true),
    makeSlot(COMET_VIRTUALIZATION_MODULE, buildVirtualizationWrapper, true),
  ];
  const slotsByName = new Map(defaultSlots.map((slot) => [slot.name, slot]));

  const resolveOriginal = (slot: DefaultFunctionSlot): AnyFunction | undefined => {
    if (slot.original) {
      return slot.original;
    }
    if (slot.entry && typeof slot.entry.defaultExport === 'function') {
      slot.original = slot.entry.defaultExport as AnyFunction;
    } else if (slot.mod && typeof slot.mod.default === 'function') {
      slot.original = slot.mod.default as AnyFunction;
    }
    return slot.original;
  };

  const applyDefaultSlot = (slot: DefaultFunctionSlot, disposing: boolean): boolean => {
    if (!hasSlot(slot)) {
      return false;
    }
    if (!slot.mod && slot.entry && isObject(slot.entry.exports)) {
      slot.mod = slot.entry.exports;
    }
    const base = resolveOriginal(slot);
    if (!base) {
      return false;
    }
    slot.wrapped ??= slot.wrap(base);
    const installWrapper = !disposing && (enabled || prewarm || slot.keepIdentity);
    const targetFn = installWrapper ? slot.wrapped : base;
    let changed = false;
    if (slot.entry && writeProp(slot.entry, 'defaultExport', targetFn)) {
      changed = true;
    }
    if (slot.mod && writeProp(slot.mod, 'default', targetFn)) {
      changed = true;
    }
    return changed;
  };

  const applyVirtualizationSettings = (disposing: boolean): boolean => {
    if (!settingsMod) {
      return false;
    }
    let changed = false;
    const installWrapper = !disposing && (enabled || prewarm);
    for (const [key, feedValue] of SETTINGS_OVERRIDES) {
      let base = originalSettings.get(key);
      if (!base && typeof settingsMod[key] === 'function') {
        base = settingsMod[key] as AnyFunction;
        originalSettings.set(key, base);
      }
      if (!base) {
        continue;
      }
      let nextFn = base;
      if (installWrapper) {
        let wrapped = wrappedSettings.get(key);
        if (!wrapped) {
          const original = base;
          wrapped = function wrappedSetting(this: unknown, surface: unknown): unknown {
            if (!enabled) {
              return original.call(this, surface);
            }
            return isFeedSurface(surface) ? feedValue : original.call(this, surface);
          };
          wrappedSettings.set(key, wrapped);
        }
        nextFn = wrapped;
      }
      if (writeProp(settingsMod, key, nextFn)) {
        changed = true;
      }
    }
    return changed;
  };

  const applyAll = (disposing = false): string[] => {
    const active = enabled && !disposing;
    const patched: string[] = [];
    for (const slot of defaultSlots) {
      if (applyDefaultSlot(slot, disposing) && active) {
        patched.push(slot.name);
      }
    }
    if (applyVirtualizationSettings(disposing) && active) {
      patched.push(VIRTUALIZATION_SETTINGS_MODULE);
    }
    return patched;
  };

  const allCaptured = (): boolean =>
    settingsMod !== undefined && defaultSlots.every((slot) => hasSlot(slot));

  const stopPolling = (force = false): void => {
    if (!force && subscribedLazy) {
      return;
    }
    stopObserving?.();
    stopObserving = undefined;
  };

  const captureDefaultSlot = (
    slot: DefaultFunctionSlot,
    loaded: unknown,
    entry: Loose | undefined,
  ): void => {
    if (entry && !slot.entry) {
      slot.entry = entry;
      if (isObject(entry.exports)) {
        slot.mod = entry.exports;
      } else if (isObject(loaded)) {
        slot.mod = loaded;
      }
    } else if (isObject(loaded)) {
      slot.mod = loaded;
    } else if (typeof loaded === 'function') {
      const found = readModuleEntry(loader, slot.name);
      if (found) {
        slot.entry = found;
        if (isObject(found.exports)) {
          slot.mod = found.exports;
        }
      }
    }
    if ((enabled || prewarm) && hasSlot(slot)) {
      applyDefaultSlot(slot, false);
      // Haste may populate `entry.defaultExport` on the microtask after the factory runs.
      if (slot.entry && typeof slot.entry.defaultExport !== 'function') {
        queueMicrotask(() => {
          if (!disposed && (enabled || prewarm)) {
            applyDefaultSlot(slot, false);
          }
        });
      }
    }
  };

  const startWatching = (): void => {
    if (stopObserving || subscribedLazy) {
      return;
    }
    const missing = defaultSlots.filter((slot) => !hasSlot(slot)).map((slot) => slot.name);
    if (!settingsMod) {
      missing.push(VIRTUALIZATION_SETTINGS_MODULE);
    }
    if (missing.length === 0) {
      return;
    }
    stopObserving = observeModules(
      loader,
      missing,
      ({ name, exports: exp, loaded, entry }) => {
        const resolved = loaded ?? exp;
        if (name === VIRTUALIZATION_SETTINGS_MODULE) {
          if (!settingsMod && isObject(resolved)) {
            settingsMod = resolved;
            if (enabled || prewarm) {
              applyVirtualizationSettings(false);
            }
          }
        } else {
          const slot = slotsByName.get(name);
          if (slot) {
            captureDefaultSlot(slot, resolved, entry);
          }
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

  const run: PageAction = (payload): KeepFeedPostsAnswer => {
    enabled = payload.enabled === true;
    maxPosts = enabled ? normalizeMaxPosts(payload.maxPosts) : 0;
    if (enabled) {
      startWatching();
    } else if (!prewarm) {
      stopPolling();
    }
    return { enabled, maxPosts, patched: applyAll(false) };
  };

  if (prewarm) {
    startWatching();
  }

  const dispose = (): void => {
    disposed = true;
    enabled = false;
    maxPosts = 0;
    subscribedLazy = false;
    stopPolling(true);
    applyAll(true);
    for (const slot of defaultSlots) {
      slot.mod = undefined;
      slot.entry = undefined;
      slot.original = undefined;
      slot.wrapped = undefined;
    }
    settingsMod = undefined;
    originalSettings.clear();
    wrappedSettings.clear();
  };

  return Object.assign(run, { dispose });
}
