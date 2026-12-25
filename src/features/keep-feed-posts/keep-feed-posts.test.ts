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
    await instance.start();
    runner = instance;
  };

  it('always enables page-world post retention with unlimited cap without registering options and disables on stop', async () => {
    const calls: Array<{ enabled: unknown; maxPosts: unknown }> = [];
    const bridge = testBridge(undefined, undefined, undefined, {
      [KEEP_FEED_POSTS]: (payload) => {
        calls.push({ enabled: payload.enabled, maxPosts: payload.maxPosts });
        return keepFeedPostsAnswer(payload);
      },
    });

    await start(bridge);
    expect(options.list()).toEqual([]);
    await vi.waitFor(() => expect(calls).toEqual([{ enabled: true, maxPosts: 0 }]));
    expect(document.querySelector(`#${STYLE_ID}`)).not.toBeNull();

    runner?.stop();
    await vi.waitFor(() => expect(calls.at(-1)).toEqual({ enabled: false, maxPosts: 0 }));
    expect(document.querySelector(`#${STYLE_ID}`)).toBeNull();
  });

  it('marks off-screen feed slots, preserves measured height, pauses playing videos, and cleans up on return, removal, or stop', async () => {
    await start();
    const observer = FakeIntersectionObserver.latest;
    expect(observer?.options?.rootMargin).toBe('1500px 0px');

    const { slot, pauseSpy } = makePlayingVideoSlot('1');
    const standalone = makePost('<p>Standalone post</p>');

    await vi.waitFor(() => expect(observer?.observed.has(slot.element)).toBe(true));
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

    // Removing FEED_POSITION from an off-screen slot unobserves it and clears offscreen marks.
    slot.element.removeAttribute(READ_ATTR);
    observer?.report(slot.element, false, 642);
    expect(slot.element.hasAttribute(OFFSCREEN_ATTR)).toBe(true);
    slot.element.removeAttribute(FEED_POSITION);
    await vi.waitFor(() => expect(observer?.observed.has(slot.element)).toBe(false));
    expect(slot.element.hasAttribute(OFFSCREEN_ATTR)).toBe(false);
    expect(slot.element.style.getPropertyValue(POST_HEIGHT_VAR)).toBe('');

    // Removing an off-screen slot from the DOM unobserves it and clears offscreen marks.
    const removable = makePlayingVideoSlot('4').slot;
    await vi.waitFor(() => expect(observer?.observed.has(removable.element)).toBe(true));
    observer?.report(removable.element, false, 510);
    expect(removable.element.hasAttribute(OFFSCREEN_ATTR)).toBe(true);
    removable.element.remove();
    await vi.waitFor(() => expect(observer?.observed.has(removable.element)).toBe(false));
    expect(removable.element.hasAttribute(OFFSCREEN_ATTR)).toBe(false);
    expect(removable.element.style.getPropertyValue(POST_HEIGHT_VAR)).toBe('');

    // Stopping the runner disconnects observer and strips marks.
    slot.element.setAttribute(FEED_POSITION, '1');
    await vi.waitFor(() => expect(observer?.observed.has(slot.element)).toBe(true));
    observer?.report(slot.element, false, 642);
    expect(slot.element.hasAttribute(OFFSCREEN_ATTR)).toBe(true);
    runner?.stop();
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
      await vi.waitFor(() => {
        expect(observer?.observed.has(pipCase.slot.element)).toBe(true);
        expect(observer?.observed.has(fsCase.slot.element)).toBe(true);
      });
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
