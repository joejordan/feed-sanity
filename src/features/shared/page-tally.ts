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

import type { FilterHitTracker } from '../../core/filter-hits';
import type { Filter } from '../../core/filter-types';

export type TallyKey = string | HTMLElement;

export const DEFAULT_MAX_TALLY_IDS = 5000;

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

/**
 * Tracks deduplicated hidden items, optional per-item hide reasons, and
 * controller-private `FilterHitTracker` tokens for one filtering controller
 * on the current page.
 */
export class PageFilterTally<Reason extends string = string> {
  readonly #hitTracker: FilterHitTracker;
  readonly #maxIds: number;
  readonly #hidden = new Set<TallyKey>();
  readonly #reasons = new Map<TallyKey, Reason>();
  readonly #hitTokens = new Map<TallyKey, object>();

  constructor(hitTracker: FilterHitTracker, maxIds = DEFAULT_MAX_TALLY_IDS) {
    this.#hitTracker = hitTracker;
    this.#maxIds = Math.max(1, maxIds);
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
    const key: TallyKey = id || el;
    if (key !== el) {
      this.#forgetToken(el);
    }
    if (matched.length > 0) {
      this.#hitTracker.setItemMatches(this.#tokenFor(key), matched);
      this.#trimTokensIfNeeded();
    } else {
      this.#forgetToken(key);
    }
  }

  /**
   * Called when `el` unmounts on the same page (e.g. virtualized scroll): preserves
   * `id`-keyed cumulative counts and filter hits while dropping live element fallbacks.
   */
  unmount(el: HTMLElement): void {
    this.#hidden.delete(el);
    this.#reasons.delete(el);
    this.#forgetToken(el);
  }

  /**
   * Clears all recorded page totals and forgets every controller-owned `FilterHitTracker`
   * token in one batch (used on navigation `onReset`, settings/filter changes, or teardown).
   */
  clear(): void {
    this.#hidden.clear();
    this.#reasons.clear();
    if (this.#hitTokens.size > 0) {
      this.#hitTracker.forgetItems(this.#hitTokens.values());
      this.#hitTokens.clear();
    }
  }

  #trimIfNeeded(): void {
    trimFifo(this.#hidden, this.#maxIds, (oldest) => {
      this.#hidden.delete(oldest);
      this.#reasons.delete(oldest);
      this.#forgetToken(oldest);
    });
  }

  #trimTokensIfNeeded(): void {
    trimFifo(this.#hitTokens, this.#maxIds, (oldest) => {
      this.#forgetToken(oldest);
    });
  }

  #tokenFor(key: TallyKey): object {
    let token = this.#hitTokens.get(key);
    if (!token) {
      token = {};
      this.#hitTokens.set(key, token);
    }
    return token;
  }

  #forgetToken(key: TallyKey): void {
    const token = this.#hitTokens.get(key);
    if (token) {
      this.#hitTokens.delete(key);
      this.#hitTracker.forgetItem(token);
    }
  }
}
