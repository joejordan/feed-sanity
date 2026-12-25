import type { DomEnvironment } from '../../../core/dom-env';
import type { Options } from '../../../core/options';
import type { PageWatcher } from '../../../core/page-watcher';
import type { Scope } from '../../../core/scope';
import type { ContentShieldScopeBinding } from '../content-shields';
import type { FilterableItem, ItemFilterController, ItemFilterSource } from '../item-filters';
import type {
  ScopeExtraToggleItem,
  ScopeFilterHost,
  ScopeFilterHostController,
  ScopeFilterHostExtraState,
  ScopeFilterInstrumentConfig,
  ScopeFilterInstrumentController,
  ScopeFilterInstrumentHandlers,
} from './types';
import { watchOptionScope } from '../../../core/options';
import { getDiagnosticsHubForDoc } from '../../../diagnostics/hub';
import { createShieldPatchHandler } from '../content-shields';
import { mountScopeFilterInstrument } from './instrument';
import { createUnmountedDockDiagnostics } from './placement';

export interface ScopeFilterObstacleEnv {
  readonly watch?: PageWatcher['watch'];
  readonly queryAll?: DomEnvironment['queryAll'];
}

function withObstacleEnv(
  config: ScopeFilterInstrumentConfig,
  env?: ScopeFilterObstacleEnv,
): ScopeFilterInstrumentConfig {
  if (!env || !config.dockObstacleSelector) {
    return config;
  }
  const { queryAll, watch } = env;
  const queryObstacles =
    config.queryObstacles ?? (queryAll ? (sel: string) => queryAll(sel) : undefined);
  const watchObstacles =
    config.watchObstacles ??
    (watch
      ? (sel: string, onChange: () => void, attributes?: readonly string[]) => {
          // Skip the synchronous initial `added` pass since mount already measured initial obstacles.
          let armed = false;
          const notify = (): void => {
            if (armed) {
              onChange();
            }
          };
          const stop = watch(
            sel,
            { added: notify, removed: notify },
            attributes && attributes.length > 0 ? { attributes } : undefined,
          );
          armed = true;
          return stop;
        }
      : undefined);
  if (!queryObstacles && !watchObstacles) {
    return config;
  }
  return {
    ...config,
    ...(queryObstacles ? { queryObstacles } : {}),
    ...(watchObstacles ? { watchObstacles } : {}),
  };
}

/**
 * Manages a `ScopeFilterInstrument`'s mount/reconnect, version-gated
 * controller-flush subscription, default `toggleReveal` handler, auto-resume on
 * unmount while paused, and `Scope`-bound teardown lifecycle.
 */
export function createScopeFilterHost(opts: {
  readonly doc: Document;
  readonly scope: Scope;
  readonly config: ScopeFilterInstrumentConfig;
  readonly controller: ScopeFilterHostController;
  readonly env?: ScopeFilterObstacleEnv;
  readonly handlers?: ScopeFilterInstrumentHandlers;
  /**
   * What has to be there besides `canSchedule`. By default a rule with items to check, even
   * before one is hidden, so a floating dock's quick toggles are reachable.
   */
  readonly shouldMount?: () => boolean;
  /** Option and route gate. */
  readonly canSchedule?: () => boolean;
  readonly getExtraState?: () => ScopeFilterHostExtraState;
}): ScopeFilterHost {
  const resolvedConfig = withObstacleEnv(opts.config, opts.env);
  let instrument: ScopeFilterInstrumentController | null = null;
  let flushQueued = false;
  let lastRenderedVersion = -1;
  let lastRenderedPaused = false;
  let lastRenderedGuard = false;
  let lastRenderedActive = false;

  const isConnected = (): boolean => Boolean(instrument?.root.isConnected);

  const hasContent =
    opts.shouldMount ??
    ((): boolean =>
      opts.controller.isPaused() ||
      opts.controller.ledger.totalCount > 0 ||
      opts.controller.hasItems?.() === true);
  // Keep a connected open popover mounted when the user turns off the last rule inside it
  // so controls don't vanish mid-edit; `onPopoverClose` re-checks once dismissed.
  const shouldMount = (): boolean =>
    opts.canSchedule?.() !== false &&
    (hasContent() || (isConnected() && instrument?.isPopoverOpen?.() === true));

  const remove = (): void => {
    flushQueued = false;
    lastRenderedVersion = -1;
    instrument?.dispose();
    instrument = null;
  };

  const resolvedHandlers: ScopeFilterInstrumentHandlers = {
    toggleReveal: () => {
      opts.controller.togglePaused();
      flush();
    },
    ...opts.handlers,
    onPopoverClose: () => {
      scheduleIfChanged();
      opts.handlers?.onPopoverClose?.();
    },
  };

  const flush = (): void => {
    flushQueued = false;
    if (opts.scope.disposed) {
      return;
    }
    if (!shouldMount()) {
      remove();
      // Preserve automatic `runawayGuard` pauses even when the dock is suppressed on this route.
      if (opts.controller.isPaused() && !opts.controller.isGuardTripped?.()) {
        opts.controller.setPaused(false);
      }
      return;
    }
    if (!instrument || !instrument.root.isConnected) {
      instrument?.dispose();
      instrument = mountScopeFilterInstrument(opts.doc, resolvedConfig, resolvedHandlers);
    }
    if (!instrument) {
      lastRenderedVersion = -1;
      return;
    }
    const paused = opts.controller.isPaused();
    const guardTripped = opts.controller.isGuardTripped?.() === true;
    const active = opts.controller.hasActiveRules();
    lastRenderedVersion = opts.controller.ledger.version;
    lastRenderedPaused = paused;
    lastRenderedGuard = guardTripped;
    lastRenderedActive = active;
    instrument.update({
      ledger: opts.controller.ledger,
      hasHideRule: active,
      revealAllActive: paused,
      guardTripped,
      ...opts.getExtraState?.(),
    });
  };

  const scheduleFlush = (): void => {
    if (flushQueued || opts.scope.disposed) {
      return;
    }
    if (!instrument && opts.canSchedule && !opts.canSchedule()) {
      return;
    }
    flushQueued = true;
    queueMicrotask(() => {
      if (flushQueued) {
        flush();
      }
    });
  };

  const scheduleIfChanged = (): void => {
    if (
      opts.controller.ledger.version !== lastRenderedVersion ||
      opts.controller.isPaused() !== lastRenderedPaused ||
      (opts.controller.isGuardTripped?.() === true) !== lastRenderedGuard ||
      opts.controller.hasActiveRules() !== lastRenderedActive ||
      shouldMount() !== isConnected()
    ) {
      scheduleFlush();
    }
  };

  if (opts.controller.onFlush) {
    opts.scope.add(opts.controller.onFlush(scheduleIfChanged));
  }
  const diagHub = getDiagnosticsHubForDoc(opts.doc);
  if (diagHub) {
    opts.scope.add(
      diagHub.registerDock(
        resolvedConfig.tagPrefix,
        (detailed) =>
          instrument?.diagnostics?.(detailed) ??
          createUnmountedDockDiagnostics(resolvedConfig.tagPrefix),
      ),
    );
  }
  opts.scope.add(remove);

  return {
    flush,
    scheduleFlush,
    scheduleIfChanged,
    remove,
    isConnected,
  };
}

/**
 * Wires a route-scoped thread filter bar (`bar-and-dock`) with:
 * - `showBarKey` option scoping via `watchOptionScope`
 * - route-scoped item presence tracking (`env.whileOnRoute` + `source.onAdd`)
 * - Content Shield popover patching & `matchPrimary` status reflection
 * - phased `'teardown'` route transitions so outgoing bars/controllers always
 *   reset before `whileOnRoute` / item sources refresh on incoming routes
 */
export function createRouteThreadBarHost<Item extends FilterableItem>(opts: {
  readonly doc: Document;
  readonly env: Pick<DomEnvironment, 'whileOnRoute'> & ScopeFilterObstacleEnv;
  readonly options: Pick<Options, 'get' | 'watch'>;
  readonly scope: Scope;
  readonly controller: ItemFilterController;
  readonly source: Pick<ItemFilterSource<Item>, 'onAdd'>;
  readonly shieldBinding: ContentShieldScopeBinding;
  readonly showBarKey: string;
  readonly isOnRoute: () => boolean;
  /** Optional stable identity for the current thread (e.g. post/status ID) so same-thread hash/query/lightbox URL changes keep the bar mounted. */
  readonly routeKey?: () => string;
  readonly onRouteChange: PageWatcher['onUrlChange'];
  readonly config: ScopeFilterInstrumentConfig;
  readonly getExtraToggles?: () => readonly ScopeExtraToggleItem[];
  /** When true, syncs the controller's route activation state (`controller.sync(false)`) on route changes. */
  readonly syncRouteActive?: boolean;
}): ScopeFilterHost {
  const resolveRouteKey = (onRoute: boolean): string => {
    if (!onRoute) {
      return '';
    }
    return opts.routeKey ? opts.routeKey() : 'on';
  };

  let showFilterBar = opts.options.get(opts.showBarKey) === true;
  let hadItemsOnRoute = false;
  let wasOnRoute = opts.isOnRoute();
  let lastRouteKey = resolveRouteKey(wasOnRoute);

  const barHost = createScopeFilterHost({
    doc: opts.doc,
    scope: opts.scope,
    controller: opts.controller,
    env: opts.env,
    config: opts.config,
    handlers: {
      patchShields: createShieldPatchHandler(opts.shieldBinding, opts.controller.isPaused, () =>
        opts.controller.setPaused(false),
      ),
    },
    shouldMount: () =>
      opts.controller.isPaused() ||
      opts.controller.hasActiveRules() ||
      opts.controller.ledger.totalCount > 0 ||
      hadItemsOnRoute,
    canSchedule: () => showFilterBar && opts.isOnRoute(),
    getExtraState: () => ({
      matchPrimary: opts.shieldBinding.isMatchingPrimary(),
      shields: opts.shieldBinding.getState(),
      ...(opts.getExtraToggles ? { extraToggles: opts.getExtraToggles() } : {}),
    }),
  });

  // Subscribe in `'teardown'` phase so outgoing route resets always execute strictly
  // before `whileOnRoute` activates/replays and before item sources refresh.
  opts.scope.add(
    opts.onRouteChange(
      () => {
        const onRoute = opts.isOnRoute();
        const nextKey = resolveRouteKey(onRoute);
        if (!onRoute && !wasOnRoute) {
          return;
        }
        if (onRoute && wasOnRoute && nextKey === lastRouteKey) {
          // Same thread URL tweak (e.g. `#hash`, `?sort=`, or `/photo/1` lightbox): keep `hadItemsOnRoute` and bar intact.
          if (showFilterBar && !barHost.isConnected()) {
            barHost.scheduleFlush();
          }
          return;
        }
        wasOnRoute = onRoute;
        lastRouteKey = nextKey;
        hadItemsOnRoute = false;
        barHost.remove();
        if (opts.syncRouteActive) {
          opts.controller.sync(false);
        }
        if (onRoute) {
          barHost.scheduleFlush();
        }
      },
      { phase: 'teardown' },
    ),
  );

  watchOptionScope(opts.options, opts.scope, opts.showBarKey, (barOptScope) => {
    showFilterBar = true;
    opts.env.whileOnRoute(barOptScope, opts.isOnRoute, (routeScope) => {
      routeScope.add(
        opts.source.onAdd(() => {
          const shouldFlush = !hadItemsOnRoute || !barHost.isConnected();
          hadItemsOnRoute = true;
          if (shouldFlush) {
            barHost.scheduleFlush();
          }
        }),
      );
      routeScope.add(() => {
        hadItemsOnRoute = false;
        barHost.remove();
      });
    });
    barOptScope.add(() => {
      showFilterBar = false;
      barHost.flush();
    });
    barHost.flush();
  });

  return barHost;
}
