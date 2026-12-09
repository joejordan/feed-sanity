// Page-scoped cumulative tally for filtered items, per-reason buckets, and
// per-filter hit counts.
//
// Virtualized feeds (react-virtuoso, React/Comet virtualizers) unmount off-screen
// DOM nodes as the user scrolls up or down. Keying hidden items, reasons, and
// FilterHitTracker tokens by stable `item.id` preserves an accurate, deduplicated
// cumulative total for the current page and active settings until navigation
// (`onReset`), settings/filter changes, or teardown. Items without a stable ID
// fall back to live DOM element tracking, and stored IDs are FIFO-capped so
// infinitely scrolled routes never grow memory without bound.

import type { ContentHideReason } from '../../core/content-signals';
import type { FilterHitTracker } from '../../core/filter-hits';
import type { Filter } from '../../core/filter-types';

export type TallyKey = string | HTMLElement;

export const DEFAULT_MAX_TALLY_IDS = 5000;

export type ScopeHideReason =
  | ContentHideReason
  | 'keyword'
  | 'custom'
  | 'ad'
  | 'suggested'
  | 'retruth'
  | 'quote'
  | 'group'
  | 'watched'
  | 'faded'
  | 'paid'
  | 'extra';

// Exhaustive compile-time mapping from every hide reason to its plain-English chip label (zero "other").
export const SCOPE_REASON_BUCKET_LABEL: Readonly<Record<ScopeHideReason, string>> = {
  'media-only': 'media',
  media: 'media',
  'tag-only': 'tags',
  'mention-spam': 'tags',
  'external-link': 'links',
  'internal-link': 'links',
  'emoji-only': 'emoji',
  'emoji-spam': 'emoji',
  short: 'short',
  keyword: 'muted',
  custom: 'rules',
  ad: 'ads',
  suggested: 'suggested',
  retruth: 'retruths',
  quote: 'quotes',
  group: 'groups',
  watched: 'watched',
  faded: 'faded',
  paid: 'paid',
  extra: 'filtered',
};

/** Returns `value` narrowed to `ScopeHideReason` when recognized, otherwise `'extra'`. */
export function normalizeScopeHideReason(value: unknown): ScopeHideReason {
  return typeof value === 'string' && Object.hasOwn(SCOPE_REASON_BUCKET_LABEL, value)
    ? (value as ScopeHideReason)
    : 'extra';
}

/**
 * Evicts the oldest entries (insertion order) from a `Set` or `Map` until its
 * size is at most `maxSize`, running optional cleanup before deleting each key.
 */
export function trimFifo<K>(
  collection: {
    readonly size: number;
    readonly keys: () => IterableIterator<K>;
    readonly delete: (key: K) => boolean;
  },
  maxSize: number,
  onEvict?: (key: K) => void,
): void {
  while (collection.size > maxSize) {
    const oldest = collection.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    onEvict?.(oldest);
    collection.delete(oldest);
  }
}

/** Read-only snapshot interface exposed by `ItemFilterController.ledger` and consumed by `ScopeFilterInstrument`. */
export interface ScopeLedgerView {
  readonly reasons: ReadonlyMap<TallyKey, ScopeHideReason>;
  readonly bucketCounts: ReadonlyMap<string, number>;
  readonly itemCount: number;
  readonly auxCount: number;
  readonly totalCount: number;
  readonly shieldCount: number;
  /** Monotonic revision counter incremented whenever recorded reasons or auxiliary counts change. */
  readonly version: number;
}

export interface ScopeLedgerOptions {
  readonly maxIds?: number;
  /** Optional predicate identifying Content Shield hide reasons for O(1) `shieldCount` tracking. */
  readonly isShieldReason?: (reason: ScopeHideReason) => boolean;
}

/** Shared controller-private `FilterHitTracker` token table with FIFO cap. */
class HitTokenTable {
  readonly #hitTracker: FilterHitTracker;
  readonly #maxIds: number;
  readonly #tokens = new Map<TallyKey, object>();

  constructor(hitTracker: FilterHitTracker, maxIds: number) {
    this.#hitTracker = hitTracker;
    this.#maxIds = maxIds;
  }

  setMatches(
    el: HTMLElement,
    id: string | null | undefined,
    matched: readonly Pick<Filter, 'id'>[],
  ): void {
    const key: TallyKey = id || el;
    if (key !== el) {
      this.forget(el);
    }
    if (matched.length > 0) {
      let token = this.#tokens.get(key);
      if (!token) {
        token = {};
        this.#tokens.set(key, token);
      }
      this.#hitTracker.setItemMatches(token, matched);
      trimFifo(this.#tokens, this.#maxIds, (oldest) => {
        this.forget(oldest);
      });
    } else {
      this.forget(key);
    }
  }

  forget(key: TallyKey): void {
    const token = this.#tokens.get(key);
    if (token) {
      this.#tokens.delete(key);
      this.#hitTracker.forgetItem(token);
    }
  }

  clear(): void {
    if (this.#tokens.size > 0) {
      this.#hitTracker.forgetItems(this.#tokens.values());
      this.#tokens.clear();
    }
  }
}

interface AuxChannelEntry {
  readonly count: number;
  readonly reason: ScopeHideReason;
}

/**
 * Unified, single-source-of-truth cumulative ledger for one filtering scope:
 * tracks deduplicated hidden items + reasons (FIFO-capped), O(1) incremental
 * reason-bucket counts, O(1) Content Shield counts, named auxiliary noise
 * channels (e.g. non-status ad slots), `FilterHitTracker` tokens, and a dirty
 * change flag so scrolling past visible items triggers zero UI work.
 */
export class ScopeLedger implements ScopeLedgerView {
  readonly #maxIds: number;
  readonly #isShieldReason: ((reason: ScopeHideReason) => boolean) | undefined;
  readonly #reasons = new Map<TallyKey, ScopeHideReason>();
  readonly #bucketCounts = new Map<string, number>();
  readonly #auxChannels = new Map<string, AuxChannelEntry>();
  readonly #tokens: HitTokenTable;
  #auxTotal = 0;
  #shieldCount = 0;
  #version = 0;

  constructor(hitTracker: FilterHitTracker, options: ScopeLedgerOptions = {}) {
    this.#maxIds = Math.max(1, options.maxIds ?? DEFAULT_MAX_TALLY_IDS);
    this.#isShieldReason = options.isShieldReason;
    this.#tokens = new HitTokenTable(hitTracker, this.#maxIds);
  }

  get reasons(): ReadonlyMap<TallyKey, ScopeHideReason> {
    return this.#reasons;
  }

  get bucketCounts(): ReadonlyMap<string, number> {
    return this.#bucketCounts;
  }

  get itemCount(): number {
    return this.#reasons.size;
  }

  get auxCount(): number {
    return this.#auxTotal;
  }

  get totalCount(): number {
    return this.#reasons.size + this.#auxTotal;
  }

  get shieldCount(): number {
    return this.#shieldCount;
  }

  get version(): number {
    return this.#version;
  }

  /** Records or clears the hide reason for one mounted element (and optional stable `id`). */
  setItem(el: HTMLElement, id: string | null | undefined, reason: ScopeHideReason | null): void {
    const stableId = id || null;
    const key: TallyKey = stableId ?? el;
    if (stableId !== null) {
      // Migrate off any unidentified live fallback so pending -> identified never double-counts.
      this.#deleteReason(el);
    }
    if (reason === null) {
      this.#deleteReason(key);
    } else {
      this.#setReason(key, reason);
    }
  }

  /** Records the custom filters matched by one mounted element (and optional stable `id`). */
  setMatches(
    el: HTMLElement,
    id: string | null | undefined,
    matched: readonly Pick<Filter, 'id'>[],
  ): void {
    this.#tokens.setMatches(el, id, matched);
  }

  /**
   * Sets a named auxiliary hidden-noise channel (e.g. `'ad-slots'`) with its
   * canonical `ScopeHideReason`. Returns `true` iff the channel changed.
   */
  setAuxCount(channel: string, rawCount: number, reason: ScopeHideReason): boolean {
    const count = Number.isFinite(rawCount) ? Math.max(0, Math.floor(rawCount)) : 0;
    const prev = this.#auxChannels.get(channel);
    if (count === 0) {
      if (!prev) {
        return false;
      }
      this.#removeAuxEntry(channel, prev);
      this.#version++;
      return true;
    }
    if (prev && prev.count === count && prev.reason === reason) {
      return false;
    }
    if (prev) {
      this.#removeAuxEntry(channel, prev);
    }
    this.#auxChannels.set(channel, { count, reason });
    this.#adjustBucket(reason, count);
    this.#auxTotal += count;
    this.#version++;
    return true;
  }

  /**
   * Called when `el` unmounts on the same page: preserves `id`-keyed cumulative
   * entries and auxiliary channels while dropping unidentified live-element fallbacks.
   */
  unmount(el: HTMLElement): void {
    this.#deleteReason(el);
    this.#tokens.forget(el);
  }

  /**
   * Clears all item-stream tallies and filter hit tokens while preserving
   * independently managed auxiliary channels (used on re-eval / item-source reset).
   */
  clearItems(): void {
    if (this.#reasons.size > 0) {
      this.#reasons.clear();
      this.#shieldCount = 0;
      this.#bucketCounts.clear();
      for (const entry of this.#auxChannels.values()) {
        this.#adjustBucket(entry.reason, entry.count);
      }
      this.#version++;
    }
    this.#tokens.clear();
  }

  /** Clears both item-stream tallies and every auxiliary channel (used on full disposal). */
  clearAll(): void {
    if (this.#reasons.size > 0 || this.#auxChannels.size > 0) {
      this.#reasons.clear();
      this.#auxChannels.clear();
      this.#auxTotal = 0;
      this.#shieldCount = 0;
      this.#bucketCounts.clear();
      this.#version++;
    }
    this.#tokens.clear();
  }

  #removeAuxEntry(channel: string, entry: AuxChannelEntry): void {
    this.#adjustBucket(entry.reason, -entry.count);
    this.#auxTotal -= entry.count;
    this.#auxChannels.delete(channel);
  }

  #adjustBucket(reason: ScopeHideReason, delta: number): void {
    if (delta === 0) {
      return;
    }
    const label = SCOPE_REASON_BUCKET_LABEL[reason];
    const next = (this.#bucketCounts.get(label) ?? 0) + delta;
    if (next <= 0) {
      this.#bucketCounts.delete(label);
    } else {
      this.#bucketCounts.set(label, next);
    }
  }

  #adjustItemReason(reason: ScopeHideReason, delta: -1 | 1): void {
    this.#adjustBucket(reason, delta);
    if (this.#isShieldReason?.(reason)) {
      this.#shieldCount += delta;
    }
  }

  #setReason(key: TallyKey, reason: ScopeHideReason): void {
    const prev = this.#reasons.get(key);
    if (prev === reason) {
      return;
    }
    if (prev !== undefined) {
      this.#adjustItemReason(prev, -1);
    }
    this.#adjustItemReason(reason, 1);
    this.#reasons.set(key, reason);
    this.#version++;
    trimFifo(this.#reasons, this.#maxIds, (oldest) => {
      const evicted = this.#reasons.get(oldest);
      if (evicted !== undefined) {
        this.#adjustItemReason(evicted, -1);
      }
      this.#tokens.forget(oldest);
    });
  }

  #deleteReason(key: TallyKey): void {
    const prev = this.#reasons.get(key);
    if (prev === undefined) {
      return;
    }
    this.#adjustItemReason(prev, -1);
    this.#reasons.delete(key);
    this.#version++;
  }
}

/**
 * Tracks deduplicated hidden items, optional per-item hide reasons, and
 * controller-private `FilterHitTracker` tokens for one filtering controller
 * on the current page.
 */
export class PageFilterTally<Reason extends string = string> {
  readonly #maxIds: number;
  readonly #hidden = new Set<TallyKey>();
  readonly #reasons = new Map<TallyKey, Reason>();
  readonly #tokens: HitTokenTable;

  constructor(hitTracker: FilterHitTracker, maxIds = DEFAULT_MAX_TALLY_IDS) {
    this.#maxIds = Math.max(1, maxIds);
    this.#tokens = new HitTokenTable(hitTracker, this.#maxIds);
  }

  /** Total deduplicated hidden items recorded on this page under current settings. */
  get count(): number {
    return this.#hidden.size;
  }

  /** Read-only view of recorded hide reasons keyed by stable ID or mounted element. */
  get reasons(): ReadonlyMap<TallyKey, Reason> {
    return this.#reasons;
  }

  /** Records whether a mounted element (and optional stable `id`) is currently hidden. */
  setHidden(
    el: HTMLElement,
    id: string | null | undefined,
    hidden: boolean,
    reason?: Reason | null,
  ): void {
    const key: TallyKey = id || el;
    let migratedReason: Reason | undefined;
    if (key !== el) {
      // Migrate off any unidentified live fallback so pending -> identified never double-counts.
      this.#hidden.delete(el);
      migratedReason = this.#reasons.get(el);
      this.#reasons.delete(el);
    }
    if (hidden) {
      this.#hidden.add(key);
      if (reason !== undefined) {
        if (reason === null) {
          this.#reasons.delete(key);
        } else {
          this.#reasons.set(key, reason);
        }
      } else if (migratedReason !== undefined && !this.#reasons.has(key)) {
        this.#reasons.set(key, migratedReason);
      }
      this.#trimIfNeeded();
    } else {
      this.#hidden.delete(key);
      this.#reasons.delete(key);
    }
  }

  /** Records the custom filters matched by a mounted element (and optional stable `id`). */
  setMatches(
    el: HTMLElement,
    id: string | null | undefined,
    matched: readonly Pick<Filter, 'id'>[],
  ): void {
    this.#tokens.setMatches(el, id, matched);
  }

  /**
   * Called when `el` unmounts on the same page (e.g. virtualized scroll): preserves
   * `id`-keyed cumulative counts and filter hits while dropping live element fallbacks.
   */
  unmount(el: HTMLElement): void {
    this.#hidden.delete(el);
    this.#reasons.delete(el);
    this.#tokens.forget(el);
  }

  /**
   * Clears all recorded page totals and forgets every controller-owned `FilterHitTracker`
   * token in one batch (used on navigation `onReset`, settings/filter changes, or teardown).
   */
  clear(): void {
    this.#hidden.clear();
    this.#reasons.clear();
    this.#tokens.clear();
  }

  #trimIfNeeded(): void {
    trimFifo(this.#hidden, this.#maxIds, (oldest) => {
      this.#hidden.delete(oldest);
      this.#reasons.delete(oldest);
      this.#tokens.forget(oldest);
    });
  }
}
