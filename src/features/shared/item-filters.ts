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
import type { TrackedItemInspector } from '../../diagnostics/hub';
import type { AppliedFilterState, ApplyFilterOutcomeOptions } from './apply-filter-outcome';
import type { ScopeHideReason, ScopeLedgerView } from './page-tally';
import { getContentShieldTracker } from '../../core/content-signals';
import {
  CONTENT_SIGNAL_FIELD_NAMES,
  EMPTY_OUTCOME,
  runFilters,
  withContentSignalFields,
} from '../../core/filter-engine';
import { getFilterHitTracker } from '../../core/filter-hits';
import { isRunnable, savedFilters } from '../../core/filter-types';
import { Listeners } from '../../core/listeners';
import { createLogger, recordDiagnosticEvent } from '../../core/log';
import { getNerdStatsRecorder } from '../../core/nerd-stats';
import { concealPending, HIDDEN_ATTR, markElement } from '../../core/surface';
import { getDiagnosticsHub } from '../../diagnostics/hub';
import { applyFilterOutcome } from './apply-filter-outcome';
import { createLazyItemSource } from './item-stream';
import {
  DEFAULT_MAX_TALLY_IDS,
  normalizeScopeHideReason,
  ScopeLedger,
  snapshotLedgerDiagnostics,
} from './page-tally';

const ITEM_BOOLEAN_FLAG_KEYS = [
  'isAd',
  'isBoosted',
  'isSponsored',
  'isSuggested',
  'isReTruth',
  'isQuoted',
  'isGroup',
  'isReply',
  'pending',
  'permalink',
] as const;

function readSafeItemFlags(item: object): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  const rec = item as Record<string, unknown>;
  for (const key of ITEM_BOOLEAN_FLAG_KEYS) {
    if (typeof rec[key] === 'boolean') {
      flags[key] = rec[key];
    }
  }
  return flags;
}

const EMPTY_MATCHES: readonly Filter[] = [];
const EMPTY_FIELDS: FilterFields = { get: () => null };
const log = createLogger('item-filters');
const DEFAULT_GUARD_MAX_BURST_HIDDEN = 30;
const DEFAULT_GUARD_WINDOW_MS = 8000;
const DEFAULT_GUARD_MIN_VISIBLE = 3;
const SCROLL_INTENT_KEYS: ReadonlySet<string> = new Set([
  'ArrowDown',
  'PageDown',
  ' ',
  'End',
  'j',
  'J',
]);

export interface RunawayFilterGuardConfig {
  /**
   * Maximum newly hidden items within `windowMs` without user scroll input or at least
   * `minVisibleItems` surviving visible items before auto-pausing to stop virtualized /
   * infinite-scroll pagination fetch storms (default `30`).
   */
  readonly maxBurstHidden?: number;
  /** Rolling burst window in ms (default `8000`). */
  readonly windowMs?: number;
  /** Minimum surviving visible items in the burst that confirm the feed fills the viewport (default `3`). */
  readonly minVisibleItems?: number;
  /** Document whose window resets the burst on passive user scroll input (defaults to `globalThis.document`). */
  readonly doc?: Document;
}

interface RunawayGuard {
  readonly attach: (subScope: Scope) => void;
  readonly reset: () => void;
  readonly snapshot: () => {
    readonly hidden: number;
    readonly visible: number;
    readonly windowMs: number;
  };
  readonly record: (
    itemId: string | null,
    hidden: boolean,
    wasHidden: boolean,
    prevId: string | null,
  ) => void;
}

interface GuardBurstSnapshot {
  readonly hidden: number;
  readonly visible: number;
  readonly windowMs: number;
}

function createRunawayGuard(
  config: RunawayFilterGuardConfig,
  onTrip: (burst: GuardBurstSnapshot) => void,
): RunawayGuard {
  const maxBurst = Math.max(1, config.maxBurstHidden ?? DEFAULT_GUARD_MAX_BURST_HIDDEN);
  const windowMs = Math.max(1000, config.windowMs ?? DEFAULT_GUARD_WINDOW_MS);
  const minVisible = Math.max(1, config.minVisibleItems ?? DEFAULT_GUARD_MIN_VISIBLE);
  const burstIds = new Set<string>();
  let burstHidden = 0;
  let burstVisible = 0;
  let burstStartMs = 0;

  const reset = (): void => {
    if (burstStartMs === 0) {
      return;
    }
    burstHidden = 0;
    burstVisible = 0;
    burstStartMs = 0;
    burstIds.clear();
  };

  return {
    reset,
    snapshot: () => ({ hidden: burstHidden, visible: burstVisible, windowMs }),
    attach(subScope) {
      reset();
      const guardDoc = config.doc ?? globalThis.document;
      const guardView = guardDoc?.defaultView ?? globalThis;
      const onKeyScrollIntent = (event: KeyboardEvent): void => {
        if (SCROLL_INTENT_KEYS.has(event.key)) {
          reset();
        }
      };
      guardView.addEventListener('wheel', reset, { passive: true });
      guardView.addEventListener('touchmove', reset, { passive: true });
      guardView.addEventListener('keydown', onKeyScrollIntent, { passive: true });
      subScope.add(() => {
        guardView.removeEventListener('wheel', reset);
        guardView.removeEventListener('touchmove', reset);
        guardView.removeEventListener('keydown', onKeyScrollIntent);
        reset();
      });
    },
    record(itemId, hidden, wasHidden, prevId) {
      if (itemId !== null && burstIds.has(itemId)) {
        return;
      }
      const now = Date.now();
      if (burstStartMs === 0 || now - burstStartMs > windowMs) {
        reset();
        burstStartMs = now;
      }
      if (hidden) {
        if (wasHidden && (itemId === null || prevId === itemId)) {
          return;
        }
        if (itemId !== null) {
          burstIds.add(itemId);
        }
        burstHidden++;
        if (burstHidden >= maxBurst) {
          const tripped: GuardBurstSnapshot = {
            hidden: burstHidden,
            visible: burstVisible,
            windowMs,
          };
          reset();
          onTrip(tripped);
        }
        return;
      }
      if (itemId !== null) {
        burstIds.add(itemId);
      }
      burstVisible++;
      if (burstVisible >= minVisible) {
        reset();
      }
    },
  };
}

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
  /** When false, evaluates only built-in rules and skips subscribing to site-wide custom Filter Rules (default `true`). */
  readonly useCustomFilters?: boolean;
  /** Returns true when at least one built-in quick toggle or keyword list is active. */
  readonly hasBuiltInRules: () => boolean;
  /** Optional route/context gate; when false, filtering and pre-paint conceal pause/teardown cleanly. */
  readonly isActive?: () => boolean;
  /** Optional route-change stream (e.g. `page.env?.onUrlChange`) that auto-resumes when paused. */
  readonly onRouteChange?: (listener: () => void) => () => void;
  /** Optional callback fired synchronously whenever controller pause state changes via `setPaused`. */
  readonly onPauseChange?: (paused: boolean) => void;
  /** Optional Content Shield tracker integration backed by the controller's unified `ScopeLedger`. */
  readonly shieldScope?: {
    readonly scopeId?: string;
    readonly isShieldReason: (reason: ScopeHideReason) => boolean;
  };
  /** Optional resolver for companion/descendant elements hidden and revealed alongside `item.element`. */
  readonly cascadeHide?: (item: Item) => readonly HTMLElement[];
  /** Returns a truthy flag/reason when `item` should be hidden by a built-in quick toggle or keyword. When `adsOnly` is true (during automatic `runawayGuard` pause), callers may fast-path to ad checks only. */
  readonly shouldBuiltInHide: (item: Item, adsOnly?: boolean) => BuiltIn;
  /** Optional custom `FilterHiding` (e.g. revealable note) for a built-in hide reason. */
  readonly builtInHiding?: (
    item: Item,
    reason: BuiltInHideReason<BuiltIn>,
  ) => FilterHiding | null | undefined;
  /** Fallback `FilterFields` when `item.readFields` is not supplied (unneeded when `useCustomFilters: false`). */
  readonly fallbackFields?: (item: Item) => FilterFields;
  /** Optional side effect run when an item is hidden (e.g. pausing `<video>`/`<audio>`). */
  readonly onHide?: (element: HTMLElement) => void;
  /** Optional handler for `set_read` / `set_unread` filter actions. */
  readonly onReadAction?: (item: Item, state: 'read' | 'unread') => void;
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
  /**
   * Optional circuit breaker for virtualized / infinite-scroll feeds: auto-pauses filtering
   * if too many consecutive newly arrived items are hidden without user scroll input or
   * surviving visible content, preventing host infinite-scroll fetch storms & 429 rate limits.
   */
  readonly runawayGuard?: RunawayFilterGuardConfig;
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
  return createLazyItemSource<Item>(log, (hub) => {
    const stops: Array<() => void> = [];
    const allItems = new Map<HTMLElement, Item>();
    const syncItem = (item: Item): void => {
      const key = keyOf(item);
      allItems.set(key, item);
      if (predicate(item)) {
        hub.upsert(key, item);
      } else {
        hub.evict(key);
      }
    };
    const register = (stop: () => void): void => {
      if (!hub.isStarted()) {
        stop();
        return;
      }
      stops.push(stop);
    };

    register(source.onAdd(syncItem));
    if (hub.isStarted() && source.onUpdate) {
      register(source.onUpdate(syncItem));
    }
    if (hub.isStarted()) {
      register(
        source.onRemove((item) => {
          const key = keyOf(item);
          allItems.delete(key);
          hub.evict(key);
        }),
      );
    }
    if (hub.isStarted() && source.onReset) {
      register(
        source.onReset(() => {
          for (const key of allItems.keys()) {
            if (!key.isConnected) {
              allItems.delete(key);
            }
          }
          hub.pruneDisconnected();
          // Phase 1: evict items whose route/context predicate turned false before resetting tallies.
          for (const [key, item] of [...hub.items]) {
            if (!hub.isStarted()) {
              return;
            }
            if (!predicate(item)) {
              hub.evict(key);
            }
          }
          hub.reset();
          // Phase 2: promote already-connected items whose predicate turned true on the new route.
          for (const [key, item] of [...allItems]) {
            if (!hub.isStarted()) {
              return;
            }
            if (!hub.items.has(key) && predicate(item)) {
              hub.upsert(key, item);
            }
          }
        }),
      );
    }

    return () => {
      allItems.clear();
      for (const stop of stops.splice(0)) {
        stop();
      }
    };
  }).source;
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

export interface ItemFilterController {
  /** Re-syncs active state and (unless `reevaluate === false`) re-evaluates tracked items. */
  readonly sync: (reevaluate?: boolean) => void;
  /** Unified read-only cumulative ledger (reasons, O(1) buckets, aux channels, shield count, monotonic version). */
  readonly ledger: ScopeLedgerView;
  /** Subscribes to coalesced post-evaluation/aux/pause flush notifications. */
  readonly onFlush: (listener: () => void) => () => void;
  /** True when at least one built-in rule or runnable custom filter is active. */
  readonly hasActiveRules: () => boolean;
  /** True when filtering is currently paused via `setPaused(true)` or auto-paused by `runawayGuard`. */
  readonly isPaused: () => boolean;
  /** True when the active pause was triggered automatically by `runawayGuard`. */
  readonly isGuardTripped: () => boolean;
  /** Updates controller pause state, fires `onPauseChange`, syncs filtering, and flushes UI. */
  readonly setPaused: (paused: boolean) => void;
  readonly togglePaused: () => void;
  /** Updates a named auxiliary hidden-noise channel (e.g. non-status ad slots) on the unified ledger. */
  readonly setAuxCount: (channel: string, count: number, reason: ScopeHideReason) => void;
}

/**
 * Coordinates reactive item filtering across a stream of DOM items: manages
 * zero-flash concealment, per-item `AppliedFilterState` disposal on re-eval,
 * custom saved `Filter` subscriptions, a unified `ScopeLedger`, controller-owned
 * pause/resume, auxiliary noise channels, `ContentShieldTracker` publishing,
 * `FilterHitTracker` reporting, and microtask-coalesced badge/UI flushes.
 */
export function createItemFilterController<Item extends FilterableItem, BuiltIn = boolean>({
  source,
  data,
  scope,
  badge,
  itemNoun,
  useCustomFilters = true,
  hasBuiltInRules,
  isActive,
  onRouteChange,
  onPauseChange,
  shieldScope,
  cascadeHide,
  shouldBuiltInHide,
  builtInHiding,
  fallbackFields,
  onHide,
  onReadAction,
  classifyHidden,
  testCondition: getTestCondition,
  conceal,
  hideMode = 'none',
  pierceShadow = true,
  showNotes = true,
  skipPermalink = true,
  maxTallyIds = DEFAULT_MAX_TALLY_IDS,
  persistAcrossUnmount = true,
  runawayGuard,
}: ItemFilterControllerConfig<Item, BuiltIn>): ItemFilterController {
  const customSaved = useCustomFilters ? savedFilters(data) : undefined;
  const hitTracker = getFilterHitTracker(data);
  const statsRecorder = getNerdStatsRecorder(data);
  const shieldTracker = shieldScope ? getContentShieldTracker(data) : undefined;
  const shieldScopeId = shieldScope?.scopeId ?? 'posts';
  const ledger = new ScopeLedger(hitTracker, {
    maxIds: maxTallyIds,
    ...(shieldScope ? { isShieldReason: shieldScope.isShieldReason } : {}),
  });
  const flushListeners = new Listeners<[]>(log);

  let customFilters: readonly Filter[] = customSaved ? customSaved.get().filter(isRunnable) : [];
  let customUsesSignalFields = filtersUseContentSignals(customFilters);
  let paused = false;
  let guardTripped = false;
  let activeScope: Scope | undefined;
  let lastGuardTripBurst: GuardBurstSnapshot | undefined;
  const guard = runawayGuard
    ? createRunawayGuard(runawayGuard, (burst) => {
        lastGuardTripBurst = burst;
        guardTripped = true;
        recordDiagnosticEvent(
          'guard',
          shieldScopeId,
          `runawayGuard auto-paused ${itemNoun} filters after burst`,
        );
        setPaused(true);
      })
    : undefined;
  let reevaluateActive: (() => void) | undefined;
  let lastBadge = -1;
  let lastShieldCount = -1;
  let flushQueued = false;
  let initializing = false;
  let stopRouteWatch: (() => void) | undefined;

  const hasActiveRules = (): boolean => hasBuiltInRules() || customFilters.length > 0;
  const isGuardTripped = (): boolean => paused && guardTripped;
  const isManuallyPaused = (): boolean => paused && !guardTripped;

  const emitBadgeAndShield = (): void => {
    const nextBadge = isManuallyPaused() ? 0 : ledger.totalCount;
    if (nextBadge !== lastBadge) {
      lastBadge = nextBadge;
      badge(nextBadge);
    }
    if (shieldTracker) {
      const nextShield = paused ? 0 : ledger.shieldCount;
      if (nextShield !== lastShieldCount) {
        lastShieldCount = nextShield;
        shieldTracker.setScopeCount(shieldScopeId, nextShield);
      }
    }
  };

  const flushNow = (): void => {
    flushQueued = false;
    if (scope.disposed) {
      return;
    }
    emitBadgeAndShield();
    flushListeners.emit();
  };

  const scheduleFlush = (): void => {
    if (initializing || flushQueued || scope.disposed) {
      return;
    }
    flushQueued = true;
    queueMicrotask(() => {
      if (flushQueued) {
        flushNow();
      }
    });
  };

  scope.add(() => {
    flushQueued = false;
    stopRouteWatch?.();
    stopRouteWatch = undefined;
    ledger.clearAll();
    shieldTracker?.clearScope(shieldScopeId);
    if (lastBadge !== 0) {
      lastBadge = 0;
      badge(0);
    }
  });

  const reportDiagnostic = (message: string, error?: unknown): void => {
    log.debug(message, error);
  };

  const resolveShowNotes = typeof showNotes === 'function' ? showNotes : undefined;
  const staticApplyOptions: ApplyFilterOutcomeOptions | undefined = resolveShowNotes
    ? undefined
    : {
        ...(onHide ? { onHide } : {}),
        hideMode,
        pierceShadow,
        showNotes: showNotes as boolean,
      };

  const resolveApplyOptions = (item: Item, includeCascade: boolean): ApplyFilterOutcomeOptions => {
    const base = staticApplyOptions ?? {
      ...(onHide ? { onHide } : {}),
      hideMode,
      pierceShadow,
      showNotes: resolveShowNotes!(),
    };
    if (!includeCascade || !cascadeHide) {
      return base;
    }
    const extraElements = cascadeHide(item);
    return extraElements.length > 0 ? { ...base, extraElements } : base;
  };

  const diagHub = getDiagnosticsHub(data);
  const diagScopeId = shieldScope?.scopeId ?? `${itemNoun}s`;
  let inspectActiveTracked: TrackedItemInspector | undefined;

  const startFiltering = (subScope: Scope): (() => void) => {
    const tracked = new Map<HTMLElement, Item>();
    const applied = new Map<HTMLElement, AppliedFilterState>();
    const checkedRemovers = new Map<HTMLElement, () => void>();
    const ephemeralElements = new Set<HTMLElement>();
    const lastVerdicts = new Map<
      HTMLElement,
      { readonly hideReason: string | null; readonly matchCount: number }
    >();
    inspectActiveTracked = (el) => {
      let cur: Element | null = el;
      while (cur) {
        const item = tracked.get(cur as HTMLElement);
        if (item) {
          const verdict = lastVerdicts.get(cur as HTMLElement);
          return {
            scope: diagScopeId,
            flags: readSafeItemFlags(item),
            hideReason: verdict?.hideReason ?? null,
            matchedCustomRuleCount: verdict?.matchCount ?? 0,
            hasHiddenAttr: cur.getAttribute(HIDDEN_ATTR),
          };
        }
        cur =
          cur.parentElement ??
          (cur.getRootNode() instanceof ShadowRoot ? (cur.getRootNode() as ShadowRoot).host : null);
      }
      return null;
    };
    initializing = true;
    try {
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

      guard?.attach(subScope);

      subScope.add(() => {
        if (activeScope === subScope) {
          activeScope = undefined;
          reevaluateActive = undefined;
          inspectActiveTracked = undefined;
        }
        ledger.clearItems();
        applied.clear();
        checkedRemovers.clear();
        ephemeralElements.clear();
        lastVerdicts.clear();
        tracked.clear();
        if (!scope.disposed) {
          flushNow();
        }
      });

      const clearApplied = (element: HTMLElement): boolean => {
        const prev = applied.get(element);
        if (!prev) {
          return false;
        }
        const wasHidden = prev.hidden;
        prev.dispose();
        applied.delete(element);
        return wasHidden;
      };

      const markChecked = (element: HTMLElement): void => {
        if (conceal && !checkedRemovers.has(element)) {
          checkedRemovers.set(element, markElement(subScope, element, conceal.checkedAttr, '1'));
        }
      };

      const evaluateOne = (
        item: Item,
        ephemeral = false,
        trackGuard = false,
        prevId: string | null = null,
      ): void => {
        // Dispose prior DOM mutations (such as `replace` text redactions) before
        // re-evaluating rules so text-matching filters stay idempotent.
        const wasHidden = clearApplied(item.element);
        const itemId = item.id ?? null;
        const tallyId = ephemeral || !persistAcrossUnmount ? null : itemId;

        // Never hide the focal item on a single-item permalink route.
        if (skipPermalink && item.permalink === true) {
          markChecked(item.element);
          ledger.setMatches(item.element, tallyId, EMPTY_MATCHES);
          ledger.setItem(item.element, tallyId, null);
          lastVerdicts.delete(item.element);
          statsRecorder.recordSeen(item.element, item.id);
          return;
        }

        const guardPaused = isGuardTripped();
        const rawBuiltIn = shouldBuiltInHide(item, guardPaused);
        const builtInHide = guardPaused ? rawBuiltIn === 'ad' : Boolean(rawBuiltIn);
        let outcome = EMPTY_OUTCOME;
        let matchedFilters: readonly Filter[] = EMPTY_MATCHES;
        if (!guardPaused && customFilters.length > 0) {
          let matched: Filter[] | undefined;
          const itemTestCondition = getTestCondition?.(item);
          const baseFields = item.readFields?.() ?? fallbackFields?.(item) ?? EMPTY_FIELDS;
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
          ledger.setMatches(item.element, tallyId, matchedFilters);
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
            resolveApplyOptions(item, willHide),
          );
        }
        const hidden = Boolean(next?.hidden);
        let ledgerReason: ScopeHideReason | null = null;
        if (hidden) {
          ledgerReason =
            outcome.hiding === null ? normalizeScopeHideReason(builtInReason) : 'custom';
        }
        if (settled || !tallyId) {
          ledger.setItem(item.element, tallyId, ledgerReason);
        }
        if (ledgerReason !== null || matchedFilters.length > 0) {
          lastVerdicts.set(item.element, {
            hideReason: ledgerReason,
            matchCount: matchedFilters.length,
          });
        } else {
          lastVerdicts.delete(item.element);
        }
        if (hidden) {
          const category = classifyHidden
            ? classifyHidden(item, {
                hidden,
                customHidden: outcome.hiding !== null,
                builtInHidden,
                builtInReason,
                ephemeral,
              })
            : 'custom';
          statsRecorder.recordHidden(item.element, category, item.id);
        } else if (settled) {
          statsRecorder.recordSeen(item.element, item.id);
        }
        if (next) {
          applied.set(item.element, next);
        }

        if (
          trackGuard &&
          guard &&
          !ephemeral &&
          !initializing &&
          !paused &&
          settled &&
          ledgerReason !== 'ad'
        ) {
          guard.record(itemId, hidden, wasHidden, prevId);
        }
      };

      const forgetOne = (item: Item): void => {
        tracked.delete(item.element);
        ephemeralElements.delete(item.element);
        lastVerdicts.delete(item.element);
        ledger.unmount(item.element);
        clearApplied(item.element);
        const unmark = checkedRemovers.get(item.element);
        if (unmark) {
          unmark();
          checkedRemovers.delete(item.element);
        }
      };

      const ensureStillActive = (): boolean => {
        if (isActive && !isActive()) {
          if (!initializing) {
            sync(false);
          }
          return false;
        }
        return !subScope.disposed;
      };

      const onAddItem = (item: Item): void => {
        if (!ensureStillActive()) {
          return;
        }
        const prevId = tracked.get(item.element)?.id ?? null;
        ephemeralElements.delete(item.element);
        tracked.set(item.element, item);
        evaluateOne(item, false, true, prevId);
        if (!subScope.disposed) {
          scheduleFlush();
        }
      };

      const onUpdateItem = (item: Item): void => {
        if (!ensureStillActive()) {
          return;
        }
        const prev = tracked.get(item.element);
        const prevId = prev?.id ?? null;
        // Pre-reset nodes awaiting SPA unmount stay ephemeral across late in-flight updates
        // unless recycled in-place to a brand-new item ID.
        let ephemeral = ephemeralElements.has(item.element);
        if (ephemeral && prev?.id && item.id && prev.id !== item.id) {
          ephemeralElements.delete(item.element);
          ephemeral = false;
        }
        tracked.set(item.element, item);
        evaluateOne(item, ephemeral, true, prevId);
        if (!subScope.disposed) {
          scheduleFlush();
        }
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
            if (!ensureStillActive()) {
              return;
            }
            // Route/page changed: drop off-screen IDs from the previous page immediately.
            // Any still-connected DOM nodes are re-recorded ephemerally (by element, not ID)
            // so SPA unmounts occurring a frame later never contaminate the new page's tally.
            ledger.clearItems();
            ephemeralElements.clear();
            guard?.reset();
            for (const item of tracked.values()) {
              if (item.element.isConnected) {
                ephemeralElements.add(item.element);
                evaluateOne(item, true);
              } else {
                forgetOne(item);
              }
            }
            flushNow();
          }),
        );
      }

      return () => {
        // Rules or settings changed: off-screen IDs were evaluated under the previous
        // configuration, so reset the tally and re-evaluate all mounted items freshly.
        ledger.clearItems();
        ephemeralElements.clear();
        guard?.reset();
        for (const item of tracked.values()) {
          evaluateOne(item, false);
        }
        flushNow();
      };
    } finally {
      initializing = false;
      if (!subScope.disposed) {
        flushNow();
      }
    }
  };

  const sync = (reevaluate = true): void => {
    if (scope.disposed) {
      return;
    }
    const routeActive = isActive ? isActive() : true;
    if (paused && (!hasActiveRules() || !routeActive)) {
      setPaused(false);
      return;
    }
    // Keep `activeScope` mounted during automatic `runawayGuard` pauses when
    // built-in rules exist so ad blocking (`'ad'`) stays active while organic
    // content filters and custom rules pause to stop pagination storms.
    const want = routeActive && (paused ? guardTripped && hasBuiltInRules() : hasActiveRules());
    if (want && !activeScope) {
      activeScope = scope.child();
      reevaluateActive = startFiltering(activeScope);
    } else if (!want && activeScope) {
      activeScope.dispose();
      activeScope = undefined;
      reevaluateActive = undefined;
    } else if (reevaluate) {
      if (want) {
        reevaluateActive?.();
      } else {
        flushNow();
      }
    }
  };

  const setPaused = (nextPaused: boolean): void => {
    if (scope.disposed || nextPaused === paused) {
      return;
    }
    paused = nextPaused;
    if (!paused) {
      guardTripped = false;
      lastGuardTripBurst = undefined;
      guard?.reset();
    }
    if (paused && onRouteChange && !stopRouteWatch) {
      stopRouteWatch = onRouteChange(() => {
        if (!paused) {
          return;
        }
        queueMicrotask(() => {
          if (!scope.disposed && paused) {
            setPaused(false);
          }
        });
      });
    } else if (!paused && stopRouteWatch) {
      stopRouteWatch();
      stopRouteWatch = undefined;
    }
    onPauseChange?.(paused);
    sync();
  };

  const setAuxCount = (channel: string, count: number, reason: ScopeHideReason): void => {
    if (scope.disposed) {
      return;
    }
    if (!ledger.setAuxCount(channel, count, reason)) {
      return;
    }
    scheduleFlush();
  };

  if (customSaved) {
    scope.add(
      customSaved.onChange((next) => {
        customFilters = next.filter(isRunnable);
        customUsesSignalFields = filtersUseContentSignals(customFilters);
        sync();
      }),
    );
  }

  if (diagHub) {
    scope.add(
      diagHub.registerFilterScope(diagScopeId, () => {
        const guardBurst = isGuardTripped() ? lastGuardTripBurst : guard?.snapshot();
        return {
          scope: diagScopeId,
          active: activeScope !== undefined,
          paused,
          guardTripped: isGuardTripped(),
          ...(guardBurst ? { guardBurst } : {}),
          ledger: snapshotLedgerDiagnostics(ledger),
        };
      }),
    );
    scope.add(
      diagHub.registerItemInspector(diagScopeId, (el) => inspectActiveTracked?.(el) ?? null),
    );
  }

  return {
    sync,
    ledger,
    onFlush: (listener) => flushListeners.add(listener),
    hasActiveRules,
    isPaused: () => paused,
    isGuardTripped,
    setPaused,
    togglePaused: () => setPaused(!paused),
    setAuxCount,
  };
}
