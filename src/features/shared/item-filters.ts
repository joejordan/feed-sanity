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
  /** Optional hook called when an item is removed or filtering pauses. */
  readonly onForgotten?: (item: Item) => void;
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
  onFlush,
  classifyHidden,
  testCondition: getTestCondition,
  conceal,
  hideMode = 'none',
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
    // Controller-private tokens prevent two controllers sharing one `FilterHitTracker`
    // from erasing each other's hits when a virtualized DOM element migrates between them.
    const hitTokens = new Map<HTMLElement, object>();
    let hiddenCount = 0;
    let lastBadge = -1;

    const hitTokenFor = (el: HTMLElement): object => {
      let token = hitTokens.get(el);
      if (!token) {
        token = {};
        hitTokens.set(el, token);
      }
      return token;
    };

    const forgetHitToken = (el: HTMLElement): void => {
      const token = hitTokens.get(el);
      if (token) {
        hitTokens.delete(el);
        hitTracker.forgetItem(token);
      }
    };

    const flushBatch = (): void => {
      if (hiddenCount !== lastBadge) {
        lastBadge = hiddenCount;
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
      for (const [el, item] of tracked) {
        forgetHitToken(el);
        onForgotten?.(item);
      }
      hitTokens.clear();
      applied.clear();
      checkedRemovers.clear();
      tracked.clear();
      hiddenCount = 0;
      lastBadge = 0;
      badge(0);
      onFlush?.();
    });

    const clearApplied = (element: HTMLElement): void => {
      const prev = applied.get(element);
      if (!prev) {
        return;
      }
      if (prev.hidden) {
        hiddenCount--;
      }
      prev.dispose();
      applied.delete(element);
    };

    const applyOptions: ApplyFilterOutcomeOptions = {
      ...(onHide ? { onHide } : {}),
      hideMode,
    };

    const evaluateOne = (item: Item): void => {
      // Dispose prior DOM mutations (such as `replace` text redactions) before
      // re-evaluating rules so text-matching filters stay idempotent.
      clearApplied(item.element);
      const rawBuiltIn = shouldBuiltInHide(item);
      const builtInHide = Boolean(rawBuiltIn);
      let outcome = EMPTY_OUTCOME;
      if (customFilters.length > 0) {
        const matchedFilters: Filter[] = [];
        const itemTestCondition = getTestCondition?.(item);
        outcome = runFilters(customFilters, {
          fields: item.readFields ? item.readFields() : fallbackFields(item),
          element: item.element,
          itemNoun,
          ...(itemTestCondition ? { testCondition: itemTestCondition } : {}),
          onFilterMatch: (filter) => matchedFilters.push(filter),
        });
        hitTracker.setItemMatches(hitTokenFor(item.element), matchedFilters);
      } else {
        forgetHitToken(item.element);
      }
      const willHide = outcome.hiding !== null || (builtInHide && !outcome.kept);
      const settled = willHide || item.pending !== true;
      if (conceal && settled && !checkedRemovers.has(item.element)) {
        checkedRemovers.set(
          item.element,
          markElement(subScope, item.element, conceal.checkedAttr, '1'),
        );
      }
      const next = applyFilterOutcome(subScope, item.element, outcome, builtInHide, applyOptions);
      const hidden = Boolean(next?.hidden);
      if (hidden) {
        hiddenCount++;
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
      });
    };

    const forgetOne = (item: Item): void => {
      tracked.delete(item.element);
      forgetHitToken(item.element);
      clearApplied(item.element);
      const unmark = checkedRemovers.get(item.element);
      if (unmark) {
        unmark();
        checkedRemovers.delete(item.element);
      }
      onForgotten?.(item);
    };

    const onItem = (item: Item): void => {
      tracked.set(item.element, item);
      evaluateOne(item);
      flushBatch();
    };

    subScope.add(source.onAdd(onItem));
    if (source.onUpdate) {
      subScope.add(source.onUpdate(onItem));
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
          for (const item of tracked.values()) {
            if (!item.element.isConnected) {
              forgetOne(item);
            }
          }
          flushBatch();
        }),
      );
    }

    return () => {
      for (const item of tracked.values()) {
        evaluateOne(item);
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
