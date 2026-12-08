import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaCapability, MediaItem } from '../../capabilities';
import type { StopAutoplayVideoItem } from './stop-autoplay';
import { anyOf, IDENTITY_RESOLVER, Locators } from '../../core/locator';
import { createLogger } from '../../core/log';
import { Options } from '../../core/options';
import { Scope } from '../../core/scope';
import { OWN_ATTR } from '../../core/surface';
import { inMemoryStore } from '../../core/testing';
import { markVideoUserAllowed, startStopAutoplay } from './stop-autoplay';
import { createVideoControlsFeature } from './video-controls';

interface TestVideoItem extends StopAutoplayVideoItem {
  container: HTMLElement | null;
  readonly surface: 'feed' | 'story';
}

function makeFakeSource() {
  const addListeners = new Set<(item: TestVideoItem) => void>();
  const removeListeners = new Set<(item: TestVideoItem) => void>();
  const controlsListeners = new Set<(item: TestVideoItem) => void>();
  return {
    source: {
      onAdd(fn: (item: TestVideoItem) => void) {
        addListeners.add(fn);
        return () => addListeners.delete(fn);
      },
      onRemove(fn: (item: TestVideoItem) => void) {
        removeListeners.add(fn);
        return () => removeListeners.delete(fn);
      },
      onControls(fn: (item: TestVideoItem) => void) {
        controlsListeners.add(fn);
        return () => controlsListeners.delete(fn);
      },
    },
    emitAdd(item: TestVideoItem) {
      for (const fn of addListeners) {
        fn(item);
      }
    },
    emitRemove(item: TestVideoItem) {
      for (const fn of removeListeners) {
        fn(item);
      }
    },
    emitControls(item: TestVideoItem) {
      for (const fn of controlsListeners) {
        fn(item);
      }
    },
  };
}

function makeVideo(playing = true, container: HTMLElement = document.createElement('div')) {
  const video = document.createElement('video');
  video.autoplay = true;
  Object.defineProperty(video, 'paused', { value: !playing, configurable: true, writable: true });
  const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => {
    Object.defineProperty(video, 'paused', { value: true, configurable: true, writable: true });
  });
  container.append(video);
  if (!container.isConnected) {
    document.body.append(container);
  }
  return { container, video, pauseSpy };
}

describe('startStopAutoplay', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('pauses autoplaying videos until pointerdown, Enter/Space keydown, or markVideoUserAllowed, while skipping unguarded surfaces', () => {
    const scope = new Scope();
    try {
      const fake = makeFakeSource();
      startStopAutoplay(fake.source, scope, {
        shouldGuard: (item) => item.surface !== 'story',
      });

      // 1. Feed video is paused immediately on add and on subsequent host `play` attempts.
      const feed = makeVideo(true);
      fake.emitAdd({ element: feed.video, container: feed.container, surface: 'feed' });
      expect(feed.video.autoplay).toBe(false);
      expect(feed.pauseSpy).toHaveBeenCalledTimes(1);

      feed.video.dispatchEvent(new Event('play'));
      expect(feed.pauseSpy).toHaveBeenCalledTimes(2);

      // Clicking inside the container allows playback from that point on.
      feed.video.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
      feed.video.dispatchEvent(new Event('play'));
      expect(feed.pauseSpy).toHaveBeenCalledTimes(2);

      // 2. Story video is skipped by `shouldGuard`.
      const story = makeVideo(true);
      fake.emitAdd({ element: story.video, container: story.container, surface: 'story' });
      expect(story.pauseSpy).not.toHaveBeenCalled();

      // 3. `markVideoUserAllowed` (used by click-to-pause when toggled at runtime) allows playback.
      const clicked = makeVideo(true);
      fake.emitAdd({ element: clicked.video, container: clicked.container, surface: 'feed' });
      expect(clicked.pauseSpy).toHaveBeenCalledTimes(1);
      markVideoUserAllowed(clicked.video);
      clicked.video.dispatchEvent(new Event('play'));
      expect(clicked.pauseSpy).toHaveBeenCalledTimes(1);

      // 4. Space key inside container allows playback.
      const keyed = makeVideo(true);
      fake.emitAdd({ element: keyed.video, container: keyed.container, surface: 'feed' });
      expect(keyed.pauseSpy).toHaveBeenCalledTimes(1);
      keyed.video.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      keyed.video.dispatchEvent(new Event('play'));
      expect(keyed.pauseSpy).toHaveBeenCalledTimes(1);

      // 5. Removing / disposing cleans up cleanly.
      const removed = makeVideo(false);
      fake.emitAdd({ element: removed.video, container: removed.container, surface: 'feed' });
      fake.emitRemove({ element: removed.video, container: removed.container, surface: 'feed' });
      removed.video.dispatchEvent(new Event('play'));
      expect(removed.pauseSpy).not.toHaveBeenCalled();
    } finally {
      scope.dispose();
    }
  });

  it('handles shared containers without clobbering sibling videos, ignores OWN_ATTR and editable/modifier keys, and tracks promoted containers', () => {
    const scope = new Scope();
    try {
      const fake = makeFakeSource();
      startStopAutoplay(fake.source, scope);

      // 1. Two videos sharing a single container: clicking video A unlocks only A, not B.
      const sharedContainer = document.createElement('div');
      document.body.append(sharedContainer);
      const first = makeVideo(true, sharedContainer);
      const second = makeVideo(true, sharedContainer);
      fake.emitAdd({ element: first.video, container: sharedContainer, surface: 'feed' });
      fake.emitAdd({ element: second.video, container: sharedContainer, surface: 'feed' });
      expect(first.pauseSpy).toHaveBeenCalledTimes(1);
      expect(second.pauseSpy).toHaveBeenCalledTimes(1);

      first.video.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
      first.video.dispatchEvent(new Event('play'));
      second.video.dispatchEvent(new Event('play'));
      expect(first.pauseSpy).toHaveBeenCalledTimes(1);
      expect(second.pauseSpy).toHaveBeenCalledTimes(2);

      // Clicking a Feed Sanity OWN_ATTR overlay inside the shared container does not unlock B.
      const saveBtn = document.createElement('button');
      saveBtn.setAttribute(OWN_ATTR, '');
      sharedContainer.append(saveBtn);
      saveBtn.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
      second.video.dispatchEvent(new Event('play'));
      expect(second.pauseSpy).toHaveBeenCalledTimes(3);

      // Typing Space inside an input or pressing Ctrl+Space does not unlock B.
      const input = document.createElement('input');
      sharedContainer.append(input);
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', bubbles: true, composed: true }),
      );
      second.video.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true, composed: true }),
      );
      second.video.dispatchEvent(new Event('play'));
      expect(second.pauseSpy).toHaveBeenCalledTimes(4);

      // Clicking the shared container itself unlocks remaining video B.
      sharedContainer.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
      second.video.dispatchEvent(new Event('play'));
      expect(second.pauseSpy).toHaveBeenCalledTimes(4);

      // 2. Late container promotion via `onControls` / `loadedmetadata` updates click matching.
      const outerWrapper = document.createElement('div');
      const innerWrapper = document.createElement('div');
      const siblingOverlay = document.createElement('button');
      outerWrapper.append(innerWrapper, siblingOverlay);
      document.body.append(outerWrapper);
      const promoted = makeVideo(true, innerWrapper);
      const promotedItem: TestVideoItem = {
        element: promoted.video,
        container: innerWrapper,
        surface: 'feed',
      };
      fake.emitAdd(promotedItem);
      expect(promoted.pauseSpy).toHaveBeenCalledTimes(1);

      // Promote container to outerWrapper and notify via `onControls`.
      promotedItem.container = outerWrapper;
      fake.emitControls(promotedItem);
      siblingOverlay.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
      promoted.video.dispatchEvent(new Event('play'));
      expect(promoted.pauseSpy).toHaveBeenCalledTimes(1);
    } finally {
      scope.dispose();
    }
  });

  it('allows playback when runtime-toggled stopAutoplay coexists with active clickToPause and honors shouldGuard', async () => {
    const scope = new Scope();
    const prevElementsFromPoint = (
      document as Document & { elementsFromPoint?: (x: number, y: number) => Element[] }
    ).elementsFromPoint;
    try {
      const addListeners = new Set<(item: MediaItem) => void>();
      const removeListeners = new Set<(item: MediaItem) => void>();
      const article = document.createElement('article');
      const container = document.createElement('div');
      const video = document.createElement('video');
      let isPaused = true;
      Object.defineProperty(video, 'paused', {
        get: () => isPaused,
        configurable: true,
      });
      const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => {
        isPaused = true;
      });
      const playSpy = vi.spyOn(video, 'play').mockImplementation(() => {
        isPaused = false;
        video.dispatchEvent(new Event('play'));
        return Promise.resolve();
      });
      vi.spyOn(video, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 320,
        bottom: 180,
        width: 320,
        height: 180,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect);
      container.append(video);
      article.append(container);
      document.body.append(article);
      Object.defineProperty(document, 'elementsFromPoint', {
        value: () => [video],
        configurable: true,
        writable: true,
      });

      const mediaItem: MediaItem = {
        element: video,
        container,
        surface: 'feed',
        onControls: () => () => undefined,
      };
      const media: MediaCapability = {
        onAdd(fn) {
          addListeners.add(fn);
          fn(mediaItem);
          return () => addListeners.delete(fn);
        },
        onRemove(fn) {
          removeListeners.add(fn);
          return () => removeListeners.delete(fn);
        },
        around: () => mediaItem,
      };

      const feature = createVideoControlsFeature({
        id: 'test_video_controls',
        prefix: 'test',
        scrubberDescription: 'Test scrubber',
        scrubberDefault: false,
        clickToPause: {
          description: 'Test click to pause',
          postSelector: 'article',
          controlSpec: anyOf('controls', [{ selector: '[data-control]', seen: '2026' }]),
        },
        stopAutoplay: {
          description: 'Test stop autoplay',
          shouldGuard: (item) => item.surface !== 'story',
        },
      });

      const store = inMemoryStore({
        options: {
          test_video_scrubber: false,
          test_video_click_pauses: true,
          test_stop_autoplay: false,
        },
      });
      const options = new Options(store, 'options');
      options.register(feature.options ?? {});
      await options.load();

      const locators = new Locators(IDENTITY_RESOLVER);
      const page = {
        doc: document,
        locate: locators.locate,
        capabilities: { media },
      };
      feature.setup({
        page,
        options: options as never,
        scope,
        log: createLogger('test'),
        store,
        key: (name: string) => name,
        panel: () => undefined,
      } as never);

      // Enable stopAutoplay at runtime AFTER clickToPause's intercept() is already registered.
      await options.set('test_stop_autoplay', true);
      expect(video.autoplay).toBe(false);

      // Host autoplay attempt while paused is blocked.
      video.dispatchEvent(new Event('play'));
      expect(pauseSpy).toHaveBeenCalledTimes(1);

      // User clicks the video: clickToPause intercepts pointerdown/up/click and calls play().
      // Because clickToPause calls markVideoUserAllowed(el) before el.play(), playback succeeds!
      const makePointerEvent = (type: string): Event => {
        const event = new MouseEvent(type, {
          bubbles: true,
          composed: true,
          button: 0,
          clientX: 100,
          clientY: 90,
        });
        Object.defineProperty(event, 'isPrimary', { value: true });
        Object.defineProperty(event, 'pointerId', { value: 1 });
        return event;
      };
      video.dispatchEvent(makePointerEvent('pointerdown'));
      video.dispatchEvent(makePointerEvent('pointerup'));
      video.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          composed: true,
          button: 0,
          detail: 1,
          clientX: 100,
          clientY: 90,
        }),
      );

      expect(playSpy).toHaveBeenCalledTimes(1);
      // Stop Autoplay must NOT re-pause the user-initiated play event.
      expect(pauseSpy).toHaveBeenCalledTimes(1);
      expect(isPaused).toBe(false);

      // Story video added later is skipped by `shouldGuard`.
      const story = makeVideo(true);
      const storyItem: MediaItem = {
        element: story.video,
        container: story.container,
        surface: 'story',
        onControls: () => () => undefined,
      };
      for (const fn of addListeners) {
        fn(storyItem);
      }
      expect(story.pauseSpy).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(document, 'elementsFromPoint', {
        value: prevElementsFromPoint,
        configurable: true,
        writable: true,
      });
      scope.dispose();
    }
  });
});
