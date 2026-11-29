import { useSyncExternalStore } from 'react';
import type { Logger } from '../../core/log';
import type { Scope } from '../../core/scope';
import type { FacebookPage } from '../../facebook/feature';
import type { Post } from '../../facebook/posts';
import type { Watched } from '../../ui/watched';
import { mountSlot } from '../../core/surface';
import { FEED_CONTAINER, FEED_POSITION } from '../../facebook/selectors';
import { HOST_TAG, renderInShadow } from '../../ui/mount';
import { watchedValue } from '../../ui/watched';
import css from './filter-status.css?inline';

export const FILTER_STATUS_HOST_ID = 'feed_sanity_filter_status';

/** Minimum consecutive silently-hidden feed posts before showing the loading card. */
export const FILTER_STATUS_THRESHOLD = 2;

/** How long after the last silently-hidden post before the loading card hides on idle. */
export const SILENT_STREAK_IDLE_MS = 4500;

function FilterStatusCard({ count }: { count: Watched<number> }) {
  const hidden = useSyncExternalStore(count.subscribe, count.get);
  if (hidden < FILTER_STATUS_THRESHOLD) {
    return null;
  }
  return (
    <div className="card" role="status" aria-live="polite">
      <div className="header">
        <span className="spinner" aria-hidden="true" />
        <div className="copy">
          <span className="title">Filtering feed…</span>
          <span className="subtitle">Hid {hidden} posts in a row while loading more</span>
        </div>
      </div>
      <div className="skeleton" aria-hidden="true">
        <span className="bar bar-wide" />
        <span className="bar bar-short" />
      </div>
    </div>
  );
}

export interface FilterStatusController {
  /** Records a feed post hidden without a visible note. */
  recordSilentHide: (post: Post) => void;
  /** Records a confirmed visible feed post (or post with a visible note). */
  recordVisible: (post: Post) => void;
  /** Drops a detached post from the active silent streak. */
  forget: (element: HTMLElement) => void;
  /** Clears the active streak and unmounts any status card (preserving visible-frontier tracking). */
  clear: () => void;
  /** Resets all state, including the visible-frontier watermark (for feed switches and teardown). */
  reset: () => void;
}

/**
 * Tracks consecutive silently-hidden feed posts and mounts an inline
 * Facebook-styled loading card right after the active `FEED_CONTAINER`
 * (`[role=main] [role=feed]`) once `FILTER_STATUS_THRESHOLD` posts have been
 * hidden in a row without a newer visible post arriving. Mounts zero DOM nodes
 * and watchers while inactive.
 */
export function createFilterStatus(
  scope: Scope,
  page: Pick<FacebookPage, 'locate'>,
  log: Logger,
): FilterStatusController {
  const count = watchedValue<number>(0, log);
  const streak = new Map<HTMLElement, number>();
  let activeFeed: Element | null = null;
  let mountedFeed: Element | null = null;
  let maxHiddenNumber = 0;
  let maxVisibleNumber = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let mountScope: Scope | undefined;

  const stopTimer = (): void => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const unmount = (): void => {
    mountScope?.dispose();
    mountScope = undefined;
    mountedFeed = null;
  };

  const clear = (): void => {
    stopTimer();
    streak.clear();
    maxHiddenNumber = 0;
    unmount();
    if (count.get() !== 0) {
      count.set(0);
    }
  };

  const reset = (): void => {
    clear();
    activeFeed = null;
    maxVisibleNumber = 0;
  };

  const ensureMounted = (feed: Element): void => {
    if (scope.disposed || !feed.isConnected) {
      return;
    }
    if (mountScope && mountedFeed === feed) {
      return;
    }
    unmount();
    const activeScope = scope.child();
    mountScope = activeScope;
    mountedFeed = feed;
    const host = document.createElement(HOST_TAG);
    host.id = FILTER_STATUS_HOST_ID;
    host.style.display = 'block';
    host.style.width = '100%';
    mountSlot(activeScope, feed, 'after', host);
    activeScope.add(renderInShadow(host, <FilterStatusCard count={count} />, css));
  };

  const syncCount = (): void => {
    if (scope.disposed) {
      return;
    }
    const next = streak.size;
    if (next < FILTER_STATUS_THRESHOLD || !activeFeed?.isConnected) {
      unmount();
      if (count.get() !== 0) {
        count.set(0);
      }
      return;
    }
    // Set count before mounting so the initial shadow render draws the card in one pass.
    if (count.get() !== next) {
      count.set(next);
    }
    ensureMounted(activeFeed);
  };

  const scheduleIdle = (): void => {
    stopTimer();
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      clear();
    }, SILENT_STREAK_IDLE_MS);
  };

  const recomputeMaxHidden = (): void => {
    let highest = 0;
    for (const num of streak.values()) {
      if (num > highest) {
        highest = num;
      }
    }
    maxHiddenNumber = highest;
  };

  const dropFromStreak = (element: HTMLElement): void => {
    const removedNum = streak.get(element);
    if (removedNum === undefined) {
      return;
    }
    streak.delete(element);
    if (streak.size === 0) {
      clear();
      return;
    }
    if (removedNum === maxHiddenNumber) {
      recomputeMaxHidden();
    }
    syncCount();
  };

  const feedOf = (element: Element): Element | null => page.locate(FEED_CONTAINER).closest(element);

  scope.add(reset);

  return {
    recordSilentHide(post: Post) {
      if (scope.disposed || streak.has(post.element) || !post.element.hasAttribute(FEED_POSITION)) {
        return;
      }
      const feed = feedOf(post.element);
      if (!feed) {
        return;
      }
      if (activeFeed !== null && activeFeed !== feed) {
        reset();
      }
      activeFeed = feed;
      if (post.number <= maxVisibleNumber) {
        return;
      }
      streak.set(post.element, post.number);
      if (post.number > maxHiddenNumber) {
        maxHiddenNumber = post.number;
      }
      scheduleIdle();
      syncCount();
    },
    recordVisible(post: Post) {
      if (scope.disposed || !post.element.hasAttribute(FEED_POSITION)) {
        return;
      }
      const feed = feedOf(post.element);
      if (!feed) {
        return;
      }
      if (activeFeed !== null && activeFeed !== feed) {
        reset();
      }
      activeFeed = feed;
      if (post.number > maxVisibleNumber) {
        maxVisibleNumber = post.number;
      }
      if (streak.size === 0) {
        return;
      }
      if (post.number >= maxHiddenNumber) {
        clear();
        return;
      }
      // Prune this post and any older hidden entries now separated by a visible post.
      let changed = false;
      for (const [el, num] of [...streak]) {
        if (el === post.element || num <= post.number) {
          streak.delete(el);
          changed = true;
        }
      }
      if (!changed) {
        return;
      }
      if (streak.size === 0) {
        clear();
      } else {
        recomputeMaxHidden();
        syncCount();
      }
    },
    forget(element: HTMLElement) {
      dropFromStreak(element);
    },
    clear,
    reset,
  };
}
