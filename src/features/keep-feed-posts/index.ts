import { BridgeError } from '../../core/bridge';
import { addStyle } from '../../core/dom';
import { defineFeature } from '../../facebook/feature';
import { normalizeMaxPosts } from '../../facebook/keep-feed-posts';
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
  options: {
    keep_feed_posts: {
      section: 'Feed & Reading',
      group: 'Home Feed',
      title: 'Keep scrolled-past posts in the feed',
      description:
        'Stops Facebook from clearing or unloading posts you already scrolled past (including filtered posts) until you switch feeds or refresh the page.',
      keywords: ['scroll', 'virtualization', 'clear', 'forget', 'history', 'capped', 'keep'],
      default: true,
    },
    keep_feed_posts_max: {
      section: 'Feed & Reading',
      group: 'Home Feed',
      advanced: true,
      dependsOn: 'keep_feed_posts',
      title: 'Maximum posts to keep in memory',
      description:
        'Limits how many feed posts stay mounted at once. Set to 0 to keep every post until you switch feeds or refresh.',
      keywords: ['limit', 'cap', 'memory', 'ram', 'max', 'posts'],
      default: 0,
    },
    keep_feed_posts_pause_videos: {
      section: 'Feed & Reading',
      group: 'Home Feed',
      advanced: true,
      dependsOn: 'keep_feed_posts',
      title: 'Pause videos scrolled far off-screen',
      description:
        'Automatically pauses videos in posts scrolled well above or below the viewport without unloading them, keeping long feeds lighter.',
      keywords: ['video', 'pause', 'offscreen', 'memory', 'performance'],
      default: true,
    },
  },
  enabledBy: 'keep_feed_posts',
  setup({ options, page, scope, log }) {
    let lastMaxPosts: number | undefined;
    let appliedMaxPosts: number | undefined;
    let inFlight: AbortController | undefined;

    const syncPageWorld = (maxPosts: number): void => {
      inFlight?.abort();
      const controller = new AbortController();
      inFlight = controller;
      void page.bridge.keepFeedPosts(maxPosts, controller.signal).then(
        (answer) => {
          if (!controller.signal.aborted && answer?.enabled === true) {
            appliedMaxPosts = maxPosts;
          }
        },
        (error: unknown) => {
          const failure = error instanceof BridgeError ? error.failure : undefined;
          if (failure === 'cancelled' || failure === 'unavailable') {
            return;
          }
          log.error('could not keep scrolled-past feed posts', error);
        },
      );
    };

    scope.add(() => {
      inFlight?.abort();
      inFlight = undefined;
    });

    page.bridge.onStatus((status) => {
      if (
        status.state === 'connected' &&
        lastMaxPosts !== undefined &&
        appliedMaxPosts !== lastMaxPosts
      ) {
        syncPageWorld(lastMaxPosts);
      }
    });

    options.watch('keep_feed_posts_max', (rawMax) => {
      const maxPosts = normalizeMaxPosts(rawMax);
      if (maxPosts === lastMaxPosts) {
        return;
      }
      lastMaxPosts = maxPosts;
      syncPageWorld(maxPosts);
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

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const target = entry.target;
          if (!(target instanceof HTMLElement) || !observed.has(target)) {
            continue;
          }
          if (!target.isConnected) {
            observer.unobserve(target);
            observed.delete(target);
            clearOffscreenMarks(target);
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
          if (options.get('keep_feed_posts_pause_videos')) {
            pauseVideosIn(target);
          }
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

    page.posts.onTrack((post) => {
      const { element } = post;
      if (!element.hasAttribute(FEED_POSITION) || observed.has(element)) {
        return;
      }
      observed.add(element);
      observer.observe(element);
    });

    page.posts.onUntrack((post) => {
      const { element } = post;
      if (!observed.delete(element)) {
        return;
      }
      observer.unobserve(element);
      clearOffscreenMarks(element);
    });
  },
});
