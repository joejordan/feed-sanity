import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { FacebookPage, PageWorld } from '../../facebook/feature';
import { FeatureRunner } from '../../core/app';
import { Options } from '../../core/options';
import { pageWatcher } from '../../core/page-watcher';
import { SavedData } from '../../core/saved';
import { bindPage } from '../../facebook/feature';
import { KEEP_FEED_POSTS } from '../../facebook/keep-feed-posts';
import { FEED_POSITION } from '../../facebook/selectors';
import { FakePosts, fakeLocate, makePost, testBridge } from '../../facebook/testing';
import { Videos } from '../../facebook/videos';
import { extensionStore } from '../../platform/extension-store';
import { FILTERED_ATTR, FILTERED_HIDDEN } from '../post-filters/markers';
import { READ_ATTR } from '../read-posts/markers';
import keepFeedPosts, { OFFSCREEN_ATTR, POST_HEIGHT_VAR, STYLE_ID } from './index';

class FakeIntersectionObserver {
  static latest: FakeIntersectionObserver | undefined;
  readonly observed = new Set<Element>();
  readonly options: IntersectionObserverInit | undefined;
  readonly #callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.#callback = callback;
    this.options = options;
    FakeIntersectionObserver.latest = this;
  }

  observe(element: Element): void {
    this.observed.add(element);
  }

  unobserve(element: Element): void {
    this.observed.delete(element);
  }

  disconnect(): void {
    this.observed.clear();
  }

  report(target: Element, isIntersecting: boolean, height = 520): void {
    this.#callback(
      [
        {
          target,
          isIntersecting,
          boundingClientRect: DOMRect.fromRect({ x: 0, y: 0, width: 680, height }),
        } as IntersectionObserverEntry,
      ],
      this as unknown as IntersectionObserver,
    );
  }
}

const keepFeedPostsAnswer = (payload: Record<string, unknown>) => ({
  enabled: payload.enabled === true,
  maxPosts: typeof payload.maxPosts === 'number' ? payload.maxPosts : 0,
  patched: [],
});

function makePlayingVideoSlot(pos: string) {
  const slot = makePost('<p>Video post</p><video></video>');
  slot.element.setAttribute(FEED_POSITION, pos);
  const video = slot.element.querySelector('video') as HTMLVideoElement;
  const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => undefined);
  Object.defineProperty(video, 'paused', { value: false, configurable: true });
  Object.defineProperty(video, 'ended', { value: false, configurable: true });
  return { slot, video, pauseSpy };
}

describe('keep_feed_posts', () => {
  let posts: FakePosts;
  let options: Options;
  let data: SavedData;
  let runner: FeatureRunner<FacebookPage> | undefined;

  beforeEach(() => {
    fakeBrowser.reset();
    document.body.replaceChildren();
    document.head.replaceChildren();
    FakeIntersectionObserver.latest = undefined;
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    posts = new FakePosts();
    options = new Options(extensionStore, 'u/options');
    data = new SavedData(extensionStore, 'u');
  });

  afterEach(() => {
    runner?.stop();
    runner = undefined;
    options.dispose();
    data.dispose();
    vi.unstubAllGlobals();
  });

  const start = async (
    values: Record<string, boolean | number> = {},
    bridge: PageWorld = testBridge(undefined, undefined, undefined, {
      [KEEP_FEED_POSTS]: keepFeedPostsAnswer,
    }),
  ) => {
    const page = bindPage({
      locate: fakeLocate,
      posts: posts.services,
      videos: new Videos(fakeLocate),
      bridge,
      watch: (selector, handlers, watchOptions) =>
        pageWatcher.watch(selector, handlers, watchOptions),
    });
    const instance = new FeatureRunner([keepFeedPosts], options, page, data);
    for (const [key, value] of Object.entries(values)) {
      await options.set(key, value);
    }
    await instance.start();
    runner = instance;
  };

  it('enables page-world post retention with unlimited cap by default, updates maxPosts, and disables on turn-off', async () => {
    const calls: Array<{ enabled: unknown; maxPosts: unknown }> = [];
    const bridge = testBridge(undefined, undefined, undefined, {
      [KEEP_FEED_POSTS]: (payload) => {
        calls.push({ enabled: payload.enabled, maxPosts: payload.maxPosts });
        return keepFeedPostsAnswer(payload);
      },
    });

    await start({}, bridge);
    await vi.waitFor(() => expect(calls).toEqual([{ enabled: true, maxPosts: 0 }]));
    expect(document.querySelector(`#${STYLE_ID}`)).not.toBeNull();

    await options.set('keep_feed_posts_max', 250);
    await vi.waitFor(() => expect(calls).toContainEqual({ enabled: true, maxPosts: 250 }));

    // Negative values normalize to 0 (unlimited).
    await options.set('keep_feed_posts_max', -10);
    await vi.waitFor(() => expect(calls.at(-1)).toEqual({ enabled: true, maxPosts: 0 }));

    // Duplicate normalized values (e.g. -5 -> 0) do not send redundant bridge requests.
    const callsBeforeDuplicate = calls.length;
    await options.set('keep_feed_posts_max', -5);
    expect(calls.length).toBe(callsBeforeDuplicate);

    await options.set('keep_feed_posts', false);
    await vi.waitFor(() => expect(calls.at(-1)).toEqual({ enabled: false, maxPosts: 0 }));
    expect(document.querySelector(`#${STYLE_ID}`)).toBeNull();
  });

  it('marks off-screen feed slots, preserves measured height, pauses playing videos, and cleans up on return or turn-off', async () => {
    await start();
    const observer = FakeIntersectionObserver.latest;
    expect(observer?.options?.rootMargin).toBe('1500px 0px');

    const { slot, pauseSpy } = makePlayingVideoSlot('1');
    const standalone = makePost('<p>Standalone post</p>');

    posts.add(slot);
    posts.add(standalone);
    expect(observer?.observed.has(slot.element)).toBe(true);
    expect(observer?.observed.has(standalone.element)).toBe(false);

    // Scrolls far off-screen: marks offscreen with height and pauses video.
    observer?.report(slot.element, false, 642);
    expect(slot.element.hasAttribute(OFFSCREEN_ATTR)).toBe(true);
    expect(slot.element.style.getPropertyValue(POST_HEIGHT_VAR)).toBe('642px');
    expect(pauseSpy).toHaveBeenCalledTimes(1);

    // Scrolls back within margin: clears offscreen marks.
    observer?.report(slot.element, true, 642);
    expect(slot.element.hasAttribute(OFFSCREEN_ATTR)).toBe(false);
    expect(slot.element.style.getPropertyValue(POST_HEIGHT_VAR)).toBe('');

    // Respects keep_feed_posts_pause_videos = false.
    await options.set('keep_feed_posts_pause_videos', false);
    observer?.report(slot.element, false, 642);
    expect(slot.element.hasAttribute(OFFSCREEN_ATTR)).toBe(true);
    expect(pauseSpy).toHaveBeenCalledTimes(1);

    // Hidden filtered or read slots are never marked off-screen.
    slot.element.setAttribute(FILTERED_ATTR, FILTERED_HIDDEN);
    observer?.report(slot.element, false, 38);
    expect(slot.element.hasAttribute(OFFSCREEN_ATTR)).toBe(false);
    expect(slot.element.style.getPropertyValue(POST_HEIGHT_VAR)).toBe('');

    slot.element.removeAttribute(FILTERED_ATTR);
    slot.element.setAttribute(READ_ATTR, 'hidden');
    observer?.report(slot.element, false, 38);
    expect(slot.element.hasAttribute(OFFSCREEN_ATTR)).toBe(false);
    expect(slot.element.style.getPropertyValue(POST_HEIGHT_VAR)).toBe('');

    // Turning feature off disconnects observer and strips marks.
    slot.element.removeAttribute(READ_ATTR);
    observer?.report(slot.element, false, 642);
    expect(slot.element.hasAttribute(OFFSCREEN_ATTR)).toBe(true);
    await options.set('keep_feed_posts', false);
    expect(slot.element.hasAttribute(OFFSCREEN_ATTR)).toBe(false);
    expect(slot.element.style.getPropertyValue(POST_HEIGHT_VAR)).toBe('');
    expect(observer?.observed.size).toBe(0);
  });

  it('does not pause a video that is in Picture-in-Picture or fullscreen', async () => {
    await start();
    const observer = FakeIntersectionObserver.latest;
    const pipCase = makePlayingVideoSlot('2');
    const fsCase = makePlayingVideoSlot('3');

    Object.defineProperty(document, 'pictureInPictureElement', {
      value: pipCase.video,
      configurable: true,
    });
    Object.defineProperty(document, 'fullscreenElement', {
      value: fsCase.slot.element,
      configurable: true,
    });

    try {
      posts.add(pipCase.slot);
      posts.add(fsCase.slot);
      observer?.report(pipCase.slot.element, false, 500);
      observer?.report(fsCase.slot.element, false, 500);
      expect(pipCase.pauseSpy).not.toHaveBeenCalled();
      expect(fsCase.pauseSpy).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(document, 'pictureInPictureElement', {
        value: null,
        configurable: true,
      });
      Object.defineProperty(document, 'fullscreenElement', {
        value: null,
        configurable: true,
      });
    }
  });
});
