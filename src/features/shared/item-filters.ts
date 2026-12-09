// Shared reactive item-filtering controller backing both `feed-filters.ts`
// (social feed posts) and `thread-filters.ts` (email/inbox thread rows).

import type { DomEnvironment } from '../../core/dom-env';
import type { FilterContext, FilterFields } from '../../core/filter-engine';
import type { Filter } from '../../core/filter-types';
import type { HiddenCategory } from '../../core/nerd-stats';
import type { FeatureData } from '../../core/saved';
import type { Scope } from '../../core/scope';
import type { HideMode } from '../../core/surface';
import type { AppliedFilterState, ApplyFilterOutcomeOptions } from './apply-filter-outcome';
import { EMPTY_OUTCOME, runFilters } from '../../core/filter-engine';
import { getFilterHitTracker } from '../../core/filter-hits';
import { isRunnable, savedFilters } from '../../core/filter-types';
import { getNerdStatsRecorder } from '../../core/nerd-stats';
import { concealPending, markElement } from '../../core/surface';
import { applyFilterOutcome } from './apply-filter-outcome';
import { PageFilterTally } from './page-tally';

const EMPTY_MATCHES: readonly Filter[] = [];

export interface FilterableItem {
  readonly element: HTMLElement;
  readonly id?: string | null;
  readonly pending?: boolean;
  readonly readFields?: () => FilterFields;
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
  /** Fallback `FilterFields` when `item.readFields` is not supplied. */
  readonly fallbackFields: (item: Item) => FilterFields;
  /** Optional side effect run when an item is hidden (e.g. pausing `<video>`/`<audio>`). */
  readonly onHide?: (element: HTMLElement) => void;
  /** Optional hook called after each item is evaluated (e.g. for per-reason UI counters). */
  readonly onEvaluated?: (item: Item, result: ItemEvaluationResult<BuiltIn>) => void;
  /** Optional hook called when a mounted item unmounts from the DOM on the current page. */
  readonly onForgotten?: (item: Item) => void;
  /** Optional hook called when the page-scoped tally resets (navigation, settings change, or teardown). */
  readonly onClearTally?: () => void;
  /** Optional hook called once after a single-item or batch evaluation/removal/teardown pass. */
  readonly onFlush?: () => void;
  /** Optional hidden-item classifier for Stats for Nerds (`'ad' | 'suggested' | 'custom' | 'other'`). */
  readonly classifyHidden?: (item: Item) => HiddenCategory;
  /** Optional site-specific condition hook (e.g. `age` conditions from item timestamps). */
  readonly testCondition?: (item: Item) => FilterContext['testCondition'];
  /** Optional zero-flash pre-paint concealment config. */
  readonly conceal?: ConcealConfig;
  /** Hiding strategy (`'collapse'` leaves a 1 px wrapper for virtualized lists). */
  readonly hideMode?: Extract<HideMode, 'none' | 'collapse'>;
  /**
   * When true (default), items with a stable `id` stay counted across DOM unmounts
   * on the same page (e.g. virtualized feeds) until navigation or reconfiguration.
   * Set to `false` for non-virtualized live lists (e.g. inbox tables) where removal
   * means the item left the view.
   */
  readonly persistAcrossUnmount?: boolean;
}

/**
 * Coordinates reactive item filtering across a stream of DOM items: manages
 * zero-flash concealment, per-item `AppliedFilterState` disposal on re-eval,
 * custom saved `Filter` subscriptions, `FilterHitTracker` reporting, and
 * debounced badge updates. Returns a `sync()` trigger for callers to invoke
 * whenever their built-in option state changes.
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
  fallbackFields,
  onHide,
  onEvaluated,
  onForgotten,
  onClearTally,
  onFlush,
  classifyHidden,
  testCondition: getTestCondition,
  conceal,
  hideMode = 'none',
  persistAcrossUnmount = true,
}: ItemFilterControllerConfig<Item, BuiltIn>): { readonly sync: () => void } {
  const customSaved = savedFilters(data);
  const hitTracker = getFilterHitTracker(data);
  const statsRecorder = getNerdStatsRecorder(data);

  let customFilters: readonly Filter[] = customSaved.get().filter(isRunnable);
  let activeScope: Scope | undefined;
  let reevaluateActive: (() => void) | undefined;

  const startFiltering = (subScope: Scope): (() => void) => {
    const tracked = new Map<HTMLElement, Item>();
    const applied = new Map<HTMLElement, AppliedFilterState>();
    const checkedRemovers = new Map<HTMLElement, () => void>();
    const ephemeralElements = new Set<HTMLElement>();
    const tally = new PageFilterTally(hitTracker);
    let lastBadge = -1;

    const clearTally = (): void => {
      tally.clear();
      onClearTally?.();
    };

    const flushBatch = (): void => {
      const nextBadge = tally.count;
      if (nextBadge !== lastBadge) {
        lastBadge = nextBadge;
        badge(lastBadge);
      }
      onFlush?.();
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

    const applyOptions: ApplyFilterOutcomeOptions = {
      ...(onHide ? { onHide } : {}),
      hideMode,
    };

    const evaluateOne = (item: Item, ephemeral = false): void => {
      // Dispose prior DOM mutations (such as `replace` text redactions) before
      // re-evaluating rules so text-matching filters stay idempotent.
      clearApplied(item.element);
      const rawBuiltIn = shouldBuiltInHide(item);
      const builtInHide = Boolean(rawBuiltIn);
      let outcome = EMPTY_OUTCOME;
      let matchedFilters: readonly Filter[] = EMPTY_MATCHES;
      if (customFilters.length > 0) {
        const matched: Filter[] = [];
        const itemTestCondition = getTestCondition?.(item);
        outcome = runFilters(customFilters, {
          fields: item.readFields ? item.readFields() : fallbackFields(item),
          element: item.element,
          itemNoun,
          ...(itemTestCondition ? { testCondition: itemTestCondition } : {}),
          onFilterMatch: (filter) => matched.push(filter),
        });
        matchedFilters = matched;
      }
      const tallyId = ephemeral || !persistAcrossUnmount ? null : item.id;
      const willHide = outcome.hiding !== null || (builtInHide && !outcome.kept);
      const settled = willHide || item.pending !== true;
      if (settled || !tallyId || matchedFilters.length > 0) {
        tally.setMatches(item.element, tallyId, matchedFilters);
      }
      if (conceal && settled && !checkedRemovers.has(item.element)) {
        checkedRemovers.set(
          item.element,
          markElement(subScope, item.element, conceal.checkedAttr, '1'),
        );
      }
      const next = applyFilterOutcome(subScope, item.element, outcome, builtInHide, applyOptions);
      const hidden = Boolean(next?.hidden);
      if (settled || !tallyId) {
        tally.setHidden(item.element, tallyId, hidden);
      }
      if (hidden) {
        statsRecorder.recordHidden(
          item.element,
          classifyHidden ? classifyHidden(item) : 'custom',
          item.id,
        );
      } else if (settled) {
        statsRecorder.recordSeen(item.element, item.id);
      }
      if (next) {
        applied.set(item.element, next);
      }
      const builtInHidden = builtInHide && !outcome.kept && outcome.hiding === null;
      onEvaluated?.(item, {
        hidden,
        customHidden: outcome.hiding !== null,
        builtInHidden,
        builtInReason: builtInHidden ? (rawBuiltIn as BuiltInHideReason<BuiltIn>) : null,
        ephemeral,
      });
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
      flushBatch();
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
      flushBatch();
    };

    subScope.add(source.onAdd(onAddItem));
    if (source.onUpdate) {
      subScope.add(source.onUpdate(onUpdateItem));
    }
    subScope.add(
      source.onRemove((item) => {
        forgetOne(item);
        flushBatch();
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
          flushBatch();
        }),
      );
    }

    return () => {
      // Rules or settings changed: off-screen IDs were evaluated under the previous
      // configuration, so reset the tally and re-evaluate all mounted items freshly.
      clearTally();
      ephemeralElements.clear();
      for (const item of tracked.values()) {
        evaluateOne(item, false);
      }
      flushBatch();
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
      sync();
    }),
  );

  return { sync };
}
