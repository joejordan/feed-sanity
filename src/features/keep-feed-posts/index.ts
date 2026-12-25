import { BridgeError } from '../../core/bridge';
import { addStyle } from '../../core/dom';
import { defineFeature } from '../../facebook/feature';
import { FEED_POSITION } from '../../facebook/selectors';
import { FILTERED_ATTR, FILTERED_HIDDEN } from '../post-filters/markers';
import { READ_ATTR } from '../read-posts/markers';

export const STYLE_ID = 'feed_sanity_keep_feed_posts';
export const OFFSCREEN_ATTR = 'data-feed-sanity-offscreen';
export const POST_HEIGHT_VAR = '--fs-post-height';

/** Distance outside the viewport before a kept feed post enters off-screen optimization. */
const OFFSCREEN_ROOT_MARGIN = '1500px 0px';

const KEEP_FEED_POSTS_CSS = `
[${FEED_POSITION}][${OFFSCREEN_ATTR}]:not([${FILTERED_ATTR}="${FILTERED_HIDDEN}"]):not([${READ_ATTR}="hidden"]) {
  content-visibility: auto;
  contain-intrinsic-block-size: auto var(${POST_HEIGHT_VAR}, 500px);
}
`;

const isSlotHidden = (element: Element): boolean =>
  element.getAttribute(FILTERED_ATTR) === FILTERED_HIDDEN ||
  element.getAttribute(READ_ATTR) === 'hidden';

function pauseVideosIn(element: Element): void {
  const videos = element.querySelectorAll('video');
  if (videos.length === 0) {
    return;
  }
  const pip = document.pictureInPictureElement;
  const fullscreen = document.fullscreenElement;
  for (const video of videos) {
    if (video.paused || video.ended || pip === video || fullscreen?.contains(video)) {
      continue;
    }
    try {
      video.pause();
    } catch {
      // Ignore media pause rejections on detached or restricted video elements.
    }
  }
}

/**
 * Prevents Facebook from permanently clearing or unmounting scrolled-past feed
 * posts until the user switches feeds or reloads the page.
 *
 * Page-world hooks (`src/facebook/keep-feed-posts-page.ts`) override Comet's
 * `useCometCappedList` / `CappedListItemTracker` / `cometCappedListFactory`
 * eviction and disable `CometVirtualization` on feed unit cards. On the content
 * side, a single `IntersectionObserver` with a wide viewport margin applies
 * `content-visibility: auto` (with measured intrinsic height) and pauses
 * playing videos far off-screen so long feeds stay fast without unloading media.
 */
export default defineFeature({
  id: 'keep_feed_posts',
  setup({ page, scope, log }) {
    let applied = false;
    let inFlight = false;

    const syncPageWorld = (): void => {
      if (inFlight || applied) {
        return;
      }
      inFlight = true;
      void page.bridge
        .keepFeedPosts(0)
        .then(
          (answer) => {
            if (!scope.disposed && answer?.enabled === true) {
              applied = true;
            }
          },
          (error: unknown) => {
            const failure = error instanceof BridgeError ? error.failure : undefined;
            if (failure === 'cancelled' || failure === 'unavailable') {
              return;
            }
            log.error('could not keep scrolled-past feed posts', error);
          },
        )
        .finally(() => {
          inFlight = false;
        });
    };

    syncPageWorld();

    page.bridge.onStatus((status) => {
      if (status.state === 'connected') {
        syncPageWorld();
      }
    });

    scope.add(addStyle(STYLE_ID, KEEP_FEED_POSTS_CSS));

    if (typeof IntersectionObserver !== 'function') {
      return;
    }

    const observed = new Set<HTMLElement>();
    const offscreen = new Map<HTMLElement, number>();

    const clearOffscreenMarks = (element: HTMLElement): void => {
      if (!offscreen.delete(element)) {
        return;
      }
      element.removeAttribute(OFFSCREEN_ATTR);
      element.style.removeProperty(POST_HEIGHT_VAR);
    };

    const markOffscreen = (element: HTMLElement, height: number): void => {
      const prevHeight = offscreen.get(element);
      if (prevHeight !== height) {
        element.style.setProperty(POST_HEIGHT_VAR, `${height}px`);
      }
      if (prevHeight === undefined) {
        element.setAttribute(OFFSCREEN_ATTR, '');
      }
      offscreen.set(element, height);
    };

    const observeSlot = (element: Element): void => {
      if (!(element instanceof HTMLElement) || observed.has(element)) {
        return;
      }
      observed.add(element);
      observer.observe(element);
    };

    const unobserveSlot = (element: Element): void => {
      if (!(element instanceof HTMLElement) || !observed.delete(element)) {
        return;
      }
      observer.unobserve(element);
      clearOffscreenMarks(element);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const target = entry.target;
          if (!(target instanceof HTMLElement) || !observed.has(target)) {
            continue;
          }
          if (!target.isConnected) {
            unobserveSlot(target);
            continue;
          }
          if (entry.isIntersecting || isSlotHidden(target)) {
            clearOffscreenMarks(target);
            continue;
          }
          const height = Math.round(entry.boundingClientRect.height);
          if (height > 0) {
            markOffscreen(target, height);
          }
          pauseVideosIn(target);
        }
      },
      { rootMargin: OFFSCREEN_ROOT_MARGIN, threshold: 0 },
    );

    scope.add(() => {
      observer.disconnect();
      for (const element of [...offscreen.keys()]) {
        clearOffscreenMarks(element);
      }
      observed.clear();
    });

    page.watch(
      `[${FEED_POSITION}]`,
      { added: observeSlot, removed: unobserveSlot },
      { attributes: [FEED_POSITION] },
    );
  },
});
