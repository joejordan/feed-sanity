// Page-scoped cumulative tally for filtered items and per-filter hit counts.
//
// Virtualized feeds (react-virtuoso, React/Comet virtualizers) unmount off-screen
// DOM nodes as the user scrolls up or down. Keying hidden items and FilterHitTracker
// tokens by stable `item.id` preserves an accurate, deduplicated cumulative total for
// the current page and active settings until navigation (`onReset`), settings/filter
// changes, or teardown. Items without a stable ID fall back to live DOM element tracking.

import type { FilterHitTracker } from '../../core/filter-hits';
import type { Filter } from '../../core/filter-types';

type TallyKey = string | HTMLElement;

/**
 * Tracks deduplicated hidden items and controller-private `FilterHitTracker`
 * tokens for one filtering controller on the current page.
 */
export class PageFilterTally {
  readonly #hitTracker: FilterHitTracker;
  readonly #hidden = new Set<TallyKey>();
  readonly #hitTokens = new Map<TallyKey, object>();

  constructor(hitTracker: FilterHitTracker) {
    this.#hitTracker = hitTracker;
  }

  /** Total deduplicated hidden items recorded on this page under current settings. */
  get count(): number {
    return this.#hidden.size;
  }

  /** Records whether a mounted element (and optional stable `id`) is currently hidden. */
  setHidden(el: HTMLElement, id: string | null | undefined, hidden: boolean): void {
    const key: TallyKey = id || el;
    if (key !== el) {
      // Migrate off any unidentified live fallback so pending -> identified never double-counts.
      this.#hidden.delete(el);
    }
    if (hidden) {
      this.#hidden.add(key);
    } else {
      this.#hidden.delete(key);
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
    this.#forgetToken(el);
  }

  /**
   * Clears all recorded page totals and forgets every controller-owned `FilterHitTracker`
   * token in one batch (used on navigation `onReset`, settings/filter changes, or teardown).
   */
  clear(): void {
    this.#hidden.clear();
    if (this.#hitTokens.size > 0) {
      this.#hitTracker.forgetItems(this.#hitTokens.values());
      this.#hitTokens.clear();
    }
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
