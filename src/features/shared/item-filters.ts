// Shared reactive item-filtering controller backing social feeds, thread
// replies, inbox rows, stories, and future multi-scope filtering surfaces.

import type { ContentSignals } from '../../core/content-signals';
import type { DomEnvironment } from '../../core/dom-env';
import type { FilterContext, FilterFields, FilterHiding } from '../../core/filter-engine';
import type { Filter } from '../../core/filter-types';
import type { HiddenCategory } from '../../core/nerd-stats';
import type { FeatureData } from '../../core/saved';
import type { Scope } from '../../core/scope';
import type { HideMode } from '../../core/surface';
import type { AppliedFilterState, ApplyFilterOutcomeOptions } from './apply-filter-outcome';
import {
  CONTENT_SIGNAL_FIELD_NAMES,
  EMPTY_OUTCOME,
  runFilters,
  withContentSignalFields,
} from '../../core/filter-engine';
import { getFilterHitTracker } from '../../core/filter-hits';
import { isRunnable, savedFilters } from '../../core/filter-types';
import { callSafely, Listeners } from '../../core/listeners';
import { createLogger } from '../../core/log';
import { getNerdStatsRecorder } from '../../core/nerd-stats';
import { concealPending, markElement } from '../../core/surface';
import { applyFilterOutcome } from './apply-filter-outcome';
import { DEFAULT_MAX_TALLY_IDS, PageFilterTally } from './page-tally';

const EMPTY_MATCHES: readonly Filter[] = [];
const log = createLogger('item-filters');

export interface FilterableItem {
  readonly element: HTMLElement;
  readonly id?: string | null;
  readonly pending?: boolean;
  /** When true, represents the focal item on a single-item permalink route. */
  readonly permalink?: boolean;
  readonly readFields?: () => FilterFields;
  /** Optional lazy Content Signals reader exposed to custom rules (`word_count`, `emoji_count`, etc.). */
  readonly readSignals?: () => ContentSignals;
}

export interface ItemFilterSource<Item extends FilterableItem> {
  readonly onAdd: (listener: (item: Item) => void) => () => void;
  readonly onUpdate?: (listener: (item: Item) => void) => () => void;
  readonly onRemove: (listener: (item: Item) => void) => () => void;
  readonly onReset?: (listener: () => void) => () => void;
}

export interface ConcealConfig {
  readonly doc: Document;
  readonly env?: Pick<DomEnvironment, 'doc' | 'onShadowRoot'>;
  readonly activeAttr: string;
  readonly checkedAttr: string;
  readonly styleId: string;
  readonly itemSelector: string;
  readonly maxMs?: number;
}

export type BuiltInHideReason<BuiltIn> = Exclude<BuiltIn, false | null | undefined>;

export interface ItemEvaluationResult<BuiltIn = boolean> {
  readonly hidden: boolean;
  readonly customHidden: boolean;
  readonly builtInHidden: boolean;
  /** Non-null iff `builtInHidden` is true, carrying the truthy value returned by `shouldBuiltInHide`. */
  readonly builtInReason: BuiltInHideReason<BuiltIn> | null;
  /** True when re-evaluated on a pre-reset node still connected during `onReset` (must not persist by ID). */
  readonly ephemeral: boolean;
}

export interface ItemFilterControllerConfig<Item extends FilterableItem, BuiltIn = boolean> {
  readonly source: ItemFilterSource<Item>;
  readonly data: FeatureData;
  readonly scope: Scope;
  readonly badge: (count: number) => void;
  readonly itemNoun: string;
  /** Returns true when at least one built-in quick toggle or keyword list is active. */
  readonly hasBuiltInRules: () => boolean;
  /** Optional pause gate (e.g. thread-level "Reveal all"): disposes active hiding while true. */
  readonly isPaused?: () => boolean;
  /** Returns a truthy flag/reason when `item` should be hidden by a built-in quick toggle or keyword. */
  readonly shouldBuiltInHide: (item: Item) => BuiltIn;
  /** Optional custom `FilterHiding` (e.g. revealable note) for a built-in hide reason. */
  readonly builtInHiding?: (
    item: Item,
    reason: BuiltInHideReason<BuiltIn>,
  ) => FilterHiding | null | undefined;
  /** Fallback `FilterFields` when `item.readFields` is not supplied. */
  readonly fallbackFields: (item: Item) => FilterFields;
  /** Optional side effect run when an item is hidden (e.g. pausing `<video>`/`<audio>`). */
  readonly onHide?: (element: HTMLElement) => void;
  /** Optional handler for `set_read` / `set_unread` filter actions. */
  readonly onReadAction?: (item: Item, state: 'read' | 'unread') => void;
  /** Optional hook called after each item is evaluated (e.g. for per-reason UI counters). */
  readonly onEvaluated?: (item: Item, result: ItemEvaluationResult<BuiltIn>) => void;
  /** Optional hook called when a mounted item unmounts from the DOM on the current page. */
  readonly onForgotten?: (item: Item) => void;
  /** Optional hook called when the page-scoped tally resets (navigation, settings change, or teardown). */
  readonly onClearTally?: () => void;
  /** Optional hook called once after a coalesced evaluation/removal/reset/teardown batch. */
  readonly onFlush?: () => void;
  /** Optional hidden-item classifier for Stats for Nerds (`'ad' | 'suggested' | 'custom' | 'other'`). */
  readonly classifyHidden?: (item: Item, result: ItemEvaluationResult<BuiltIn>) => HiddenCategory;
  /** Optional site-specific condition hook (e.g. `age` conditions from item timestamps). */
  readonly testCondition?: (item: Item) => FilterContext['testCondition'];
  /** Optional zero-flash pre-paint concealment config. */
  readonly conceal?: ConcealConfig;
  /** Hiding strategy (`'collapse'` leaves a 1 px wrapper for virtualized lists). */
  readonly hideMode?: Extract<HideMode, 'none' | 'collapse'>;
  /** Whether element conditions, style targets, and text replacements pierce open Shadow DOM (default `true`). */
  readonly pierceShadow?: boolean;
  /** Site-level default for showing hide notes when a rule does not force a note (default `true`). */
  readonly showNotes?: boolean | (() => boolean);
  /** Skip hiding focal permalink items (`item.permalink === true`, default `true`). */
  readonly skipPermalink?: boolean;
  /** Maximum remembered hidden IDs per route before FIFO eviction (default `5000`). */
  readonly maxTallyIds?: number;
  /**
   * When true (default), items with a stable `id` stay counted across DOM unmounts
   * on the same page (e.g. virtualized feeds) until navigation or reconfiguration.
   * Set to `false` for non-virtualized live lists (e.g. inbox tables) where removal
   * means the item left the view.
   */
  readonly persistAcrossUnmount?: boolean;
}

/**
 * Multi-subscriber-safe filtered view over any `ItemFilterSource` (e.g. splitting
 * one DOM stream into top-level posts vs. thread replies). Handles virtualized
 * recycling (`predicate` flipping in/out) and hide-container swaps cleanly.
 */
export function filterItemSource<Item extends FilterableItem>(
  source: ItemFilterSource<Item>,
  predicate: (item: Item) => boolean,
  keyOf: (item: Item) => HTMLElement = (item) => item.element,
): ItemFilterSource<Item> {
  const included = new Map<HTMLElement, Item>();
  const addListeners = new Listeners<[Item]>(log);
  const updateListeners = new Listeners<[Item]>(log);
  const removeListeners = new Listeners<[Item]>(log);
  const resetListeners = new Listeners<[]>(log);

  let started = false;
  const stops: Array<() => void> = [];

  const evict = (key: HTMLElement): void => {
    const prev = included.get(key);
    if (prev) {
      included.delete(key);
      removeListeners.emit(prev);
    }
  };

  const ensureStarted = (): void => {
    if (started) {
      return;
    }
    started = true;
    const syncItem = (item: Item): void => {
      const key = keyOf(item);
      const prev = included.get(key);
      if (!predicate(item)) {
        evict(key);
        return;
      }
      if (prev && prev.element !== item.element) {
        // Hide container changed (e.g. Virtuoso wrapper swap): release the old container first.
        included.delete(key);
        removeListeners.emit(prev);
        included.set(key, item);
        addListeners.emit(item);
        return;
      }
      included.set(key, item);
      if (prev) {
        updateListeners.emit(item);
      } else {
        addListeners.emit(item);
      }
    };
    const register = (stop: () => void): void => {
      if (!started) {
        stop();
        return;
      }
      stops.push(stop);
    };
    register(source.onAdd(syncItem));
    if (!started) {
      return;
    }
    if (source.onUpdate) {
      register(source.onUpdate(syncItem));
    }
    register(source.onRemove((item) => evict(keyOf(item))));
    if (source.onReset) {
      register(
        source.onReset(() => {
          for (const key of [...included.keys()]) {
            if (!key.isConnected) {
              evict(key);
            }
          }
          resetListeners.emit();
        }),
      );
    }
  };

  const maybeStop = (): void => {
    if (addListeners.size + updateListeners.size + removeListeners.size + resetListeners.size > 0) {
      return;
    }
    started = false;
    for (const stop of stops.splice(0)) {
      stop();
    }
    included.clear();
  };

  const subscribe = <Args extends unknown[]>(
    listeners: Listeners<Args>,
    listener: (...args: Args) => void,
  ): (() => void) => {
    const remove = listeners.add(listener);
    ensureStarted();
    return () => {
      remove();
      maybeStop();
    };
  };

  return {
    onAdd(listener) {
      for (const item of included.values()) {
        callSafely(log, listener, item);
      }
      return subscribe(addListeners, listener);
    },
    onUpdate: (listener) => subscribe(updateListeners, listener),
    onRemove: (listener) => subscribe(removeListeners, listener),
    onReset: (listener) => subscribe(resetListeners, listener),
  };
}

function filtersUseContentSignals(filters: readonly Filter[]): boolean {
  for (const filter of filters) {
    for (const condition of filter.conditions) {
      if (
        (condition.kind === 'text' || condition.kind === 'number') &&
        CONTENT_SIGNAL_FIELD_NAMES.has(condition.part)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Coordinates reactive item filtering across a stream of DOM items: manages
 * zero-flash concealment, per-item `AppliedFilterState` disposal on re-eval,
 * custom saved `Filter` subscriptions, `FilterHitTracker` reporting, and
 * microtask-coalesced badge/UI flushes. Returns a `sync()` trigger for callers
 * to invoke whenever their built-in option state changes.
 */
export function createItemFilterController<Item extends FilterableItem, BuiltIn = boolean>({
  source,
  data,
  scope,
  badge,
  itemNoun,
  hasBuiltInRules,
  isPaused,
  shouldBuiltInHide,
  builtInHiding,
  fallbackFields,
  onHide,
  onReadAction,
  onEvaluated,
  onForgotten,
  onClearTally,
  onFlush,
  classifyHidden,
  testCondition: getTestCondition,
  conceal,
  hideMode = 'none',
  pierceShadow = true,
  showNotes = true,
  skipPermalink = true,
  maxTallyIds = DEFAULT_MAX_TALLY_IDS,
  persistAcrossUnmount = true,
}: ItemFilterControllerConfig<Item, BuiltIn>): { readonly sync: () => void } {
  const customSaved = savedFilters(data);
  const hitTracker = getFilterHitTracker(data);
  const statsRecorder = getNerdStatsRecorder(data);

  let customFilters: readonly Filter[] = customSaved.get().filter(isRunnable);
  let customUsesSignalFields = filtersUseContentSignals(customFilters);
  let activeScope: Scope | undefined;
  let reevaluateActive: (() => void) | undefined;

  const reportDiagnostic = (message: string, error?: unknown): void => {
    log.debug(message, error);
  };

  const staticApplyOptions: ApplyFilterOutcomeOptions | undefined =
    typeof showNotes === 'function'
      ? undefined
      : {
          ...(onHide ? { onHide } : {}),
          hideMode,
          pierceShadow,
          showNotes,
        };

  const resolveApplyOptions = (): ApplyFilterOutcomeOptions =>
    staticApplyOptions ?? {
      ...(onHide ? { onHide } : {}),
      hideMode,
      pierceShadow,
      showNotes: (showNotes as () => boolean)(),
    };

  const startFiltering = (subScope: Scope): (() => void) => {
    const tracked = new Map<HTMLElement, Item>();
    const applied = new Map<HTMLElement, AppliedFilterState>();
    const checkedRemovers = new Map<HTMLElement, () => void>();
    const ephemeralElements = new Set<HTMLElement>();
    const tally = new PageFilterTally(hitTracker, maxTallyIds);
    let lastBadge = -1;
    let flushQueued = false;
    let initializing = true;

    const clearTally = (): void => {
      tally.clear();
      onClearTally?.();
    };

    const flushBatchNow = (): void => {
      flushQueued = false;
      if (subScope.disposed) {
        return;
      }
      const nextBadge = tally.count;
      if (nextBadge !== lastBadge) {
        lastBadge = nextBadge;
        badge(lastBadge);
      }
      onFlush?.();
    };

    const scheduleFlush = (): void => {
      if (initializing || flushQueued || subScope.disposed) {
        return;
      }
      flushQueued = true;
      queueMicrotask(() => {
        if (flushQueued) {
          flushBatchNow();
        }
      });
    };

    if (conceal) {
      if (conceal.doc.documentElement) {
        markElement(subScope, conceal.doc.documentElement, conceal.activeAttr);
      }
      concealPending(
        subScope,
        {
          id: conceal.styleId,
          activeAttr: conceal.activeAttr,
          pendingSelector: `:is(${conceal.itemSelector}):not([${conceal.checkedAttr}])`,
          maxMs: conceal.maxMs ?? 300,
        },
        conceal.env,
      );
    }

    subScope.add(() => {
      flushQueued = false;
      if (activeScope === subScope) {
        activeScope = undefined;
        reevaluateActive = undefined;
      }
      clearTally();
      for (const item of tracked.values()) {
        onForgotten?.(item);
      }
      applied.clear();
      checkedRemovers.clear();
      ephemeralElements.clear();
      tracked.clear();
      lastBadge = 0;
      badge(0);
      onFlush?.();
    });

    const clearApplied = (element: HTMLElement): void => {
      const prev = applied.get(element);
      if (!prev) {
        return;
      }
      prev.dispose();
      applied.delete(element);
    };

    const markChecked = (element: HTMLElement): void => {
      if (conceal && !checkedRemovers.has(element)) {
        checkedRemovers.set(element, markElement(subScope, element, conceal.checkedAttr, '1'));
      }
    };

    const evaluateOne = (item: Item, ephemeral = false): void => {
      // Dispose prior DOM mutations (such as `replace` text redactions) before
      // re-evaluating rules so text-matching filters stay idempotent.
      clearApplied(item.element);
      const tallyId = ephemeral || !persistAcrossUnmount ? null : item.id;

      // Never hide the focal item on a single-item permalink route.
      if (skipPermalink && item.permalink === true) {
        markChecked(item.element);
        tally.setMatches(item.element, tallyId, EMPTY_MATCHES);
        tally.setHidden(item.element, tallyId, false);
        statsRecorder.recordSeen(item.element, item.id);
        onEvaluated?.(item, {
          hidden: false,
          customHidden: false,
          builtInHidden: false,
          builtInReason: null,
          ephemeral,
        });
        return;
      }

      const rawBuiltIn = shouldBuiltInHide(item);
      const builtInHide = Boolean(rawBuiltIn);
      let outcome = EMPTY_OUTCOME;
      let matchedFilters: readonly Filter[] = EMPTY_MATCHES;
      if (customFilters.length > 0) {
        let matched: Filter[] | undefined;
        const itemTestCondition = getTestCondition?.(item);
        const baseFields = item.readFields ? item.readFields() : fallbackFields(item);
        const fields =
          customUsesSignalFields && item.readSignals
            ? withContentSignalFields(baseFields, item.readSignals)
            : baseFields;
        outcome = runFilters(customFilters, {
          fields,
          element: item.element,
          pierceShadow,
          itemNoun,
          ...(itemTestCondition ? { testCondition: itemTestCondition } : {}),
          onFilterMatch: (filter) => {
            matched ??= [];
            matched.push(filter);
          },
          report: reportDiagnostic,
        });
        if (matched) {
          matchedFilters = matched;
        }
      }
      if (outcome.read && onReadAction) {
        onReadAction(item, outcome.read);
      }
      const builtInHidden = builtInHide && !outcome.kept && outcome.hiding === null;
      const builtInReason = builtInHidden ? (rawBuiltIn as BuiltInHideReason<BuiltIn>) : null;
      const willHide = outcome.hiding !== null || builtInHidden;
      const settled = willHide || item.pending !== true;
      if (settled || !tallyId || matchedFilters.length > 0) {
        tally.setMatches(item.element, tallyId, matchedFilters);
      }
      if (settled) {
        markChecked(item.element);
      }
      let next: AppliedFilterState | null = null;
      if (willHide || outcome !== EMPTY_OUTCOME) {
        const builtInSpec: boolean | FilterHiding =
          builtInReason !== null && builtInHiding
            ? (builtInHiding(item, builtInReason) ?? true)
            : builtInHidden;
        next = applyFilterOutcome(
          subScope,
          item.element,
          outcome,
          builtInSpec,
          resolveApplyOptions(),
        );
      }
      const hidden = Boolean(next?.hidden);
      if (settled || !tallyId) {
        tally.setHidden(item.element, tallyId, hidden);
      }
      const needEvalResult = onEvaluated !== undefined || (hidden && classifyHidden !== undefined);
      const evalResult: ItemEvaluationResult<BuiltIn> | undefined = needEvalResult
        ? {
            hidden,
            customHidden: outcome.hiding !== null,
            builtInHidden,
            builtInReason,
            ephemeral,
          }
        : undefined;
      if (hidden) {
        statsRecorder.recordHidden(
          item.element,
          classifyHidden && evalResult ? classifyHidden(item, evalResult) : 'custom',
          item.id,
        );
      } else if (settled) {
        statsRecorder.recordSeen(item.element, item.id);
      }
      if (next) {
        applied.set(item.element, next);
      }
      if (onEvaluated && evalResult) {
        onEvaluated(item, evalResult);
      }
    };

    const forgetOne = (item: Item): void => {
      tracked.delete(item.element);
      ephemeralElements.delete(item.element);
      tally.unmount(item.element);
      clearApplied(item.element);
      const unmark = checkedRemovers.get(item.element);
      if (unmark) {
        unmark();
        checkedRemovers.delete(item.element);
      }
      onForgotten?.(item);
    };

    const onAddItem = (item: Item): void => {
      ephemeralElements.delete(item.element);
      tracked.set(item.element, item);
      evaluateOne(item, false);
      scheduleFlush();
    };

    const onUpdateItem = (item: Item): void => {
      const prev = tracked.get(item.element);
      // Pre-reset nodes awaiting SPA unmount stay ephemeral across late in-flight updates
      // unless recycled in-place to a brand-new item ID.
      let ephemeral = ephemeralElements.has(item.element);
      if (ephemeral && prev?.id && item.id && prev.id !== item.id) {
        ephemeralElements.delete(item.element);
        ephemeral = false;
      }
      tracked.set(item.element, item);
      evaluateOne(item, ephemeral);
      scheduleFlush();
    };

    subScope.add(source.onAdd(onAddItem));
    if (source.onUpdate) {
      subScope.add(source.onUpdate(onUpdateItem));
    }
    subScope.add(
      source.onRemove((item) => {
        forgetOne(item);
        scheduleFlush();
      }),
    );
    if (source.onReset) {
      subScope.add(
        source.onReset(() => {
          // Route/page changed: drop off-screen IDs from the previous page immediately.
          // Any still-connected DOM nodes are re-recorded ephemerally (by element, not ID)
          // so SPA unmounts occurring a frame later never contaminate the new page's tally.
          clearTally();
          ephemeralElements.clear();
          for (const item of tracked.values()) {
            if (item.element.isConnected) {
              ephemeralElements.add(item.element);
              evaluateOne(item, true);
            } else {
              forgetOne(item);
            }
          }
          flushBatchNow();
        }),
      );
    }

    initializing = false;
    flushBatchNow();

    return () => {
      // Rules or settings changed: off-screen IDs were evaluated under the previous
      // configuration, so reset the tally and re-evaluate all mounted items freshly.
      clearTally();
      ephemeralElements.clear();
      for (const item of tracked.values()) {
        evaluateOne(item, false);
      }
      flushBatchNow();
    };
  };

  const sync = (): void => {
    if (scope.disposed) {
      return;
    }
    const want = !isPaused?.() && (hasBuiltInRules() || customFilters.length > 0);
    if (want && !activeScope) {
      activeScope = scope.child();
      reevaluateActive = startFiltering(activeScope);
    } else if (!want && activeScope) {
      activeScope.dispose();
      activeScope = undefined;
      reevaluateActive = undefined;
    } else if (want) {
      reevaluateActive?.();
    } else {
      badge(0);
    }
  };

  scope.add(
    customSaved.onChange((next) => {
      customFilters = next.filter(isRunnable);
      customUsesSignalFields = filtersUseContentSignals(customFilters);
      sync();
    }),
  );

  return { sync };
}
