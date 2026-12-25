import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { Locate } from '../core/locator';
import type { FacebookPage } from './feature';
import type { Post } from './posts';
import { FeatureRunner } from '../core/app';
import { PageBridge } from '../core/bridge';
import { createDomEnvironment } from '../core/dom-env';
import { Listeners } from '../core/listeners';
import { Locators, readLocatorOverrides } from '../core/locator';
import { createLogger } from '../core/log';
import { Options } from '../core/options';
import { PageWatcher } from '../core/page-watcher';
import { SavedData } from '../core/saved';
import { sleep } from '../core/timing';
import { extensionStore } from '../platform/extension-store';
import {
  bindPage,
  createPage,
  defineFeature,
  FB_STORIES_ATTR,
  FB_STORIES_STAGE_ATTR,
  FB_THEATER_ATTR,
  LOCATOR_OVERRIDES,
} from './feature';
import { POST_HEADER } from './selectors';
import { fakeLocate, installReaders, testBridge } from './testing';
import { Videos } from './videos';

describe('bindPage', () => {
  const log = createLogger('test');
  let added: Listeners<[Post]>;
  let watcher: PageWatcher;
  let options: Options;

  beforeEach(() => {
    fakeBrowser.reset();
    document.body.innerHTML = '';
    added = new Listeners(log);
    watcher = new PageWatcher();
    options = new Options(extensionStore, 'u/options');
  });

  const page = (locate: Locate = fakeLocate, bridge = testBridge()) =>
    bindPage({
      locate,
      posts: {
        onTrack: () => () => undefined,
        onUntrack: () => () => undefined,
        onAdd: (listener) => added.add(listener),
        onRemove: () => () => undefined,
        onReset: () => () => undefined,
        onUpdate: () => () => undefined,
      },
      videos: new Videos(locate, (selector, handlers, watchOptions) =>
        watcher.watch(selector, handlers, watchOptions),
      ),
      bridge,
      watch: (selector, handlers, watchOptions) => watcher.watch(selector, handlers, watchOptions),
    });

  it('ends what a feature watches on the page when the feature is switched off', async () => {
    const video = vi.fn();
    const feature = defineFeature({
      id: 'videos',
      options: {
        videos_enabled: { section: 'General', title: 'Videos', description: '', default: true },
      },
      enabledBy: 'videos_enabled',
      setup: (ctx) => {
        ctx.page.posts.onAdd(() => undefined);
        ctx.page.watch('video', { added: video, removed: video });
      },
    });
    await new FeatureRunner([feature], options, page(), new SavedData(extensionStore, 'u')).start();
    expect(added.size).toBe(1);
    const first = document.createElement('video');
    document.body.append(first);
    await vi.waitFor(() => expect(video).toHaveBeenCalledExactlyOnceWith(first));

    await options.set('videos_enabled', false);
    document.body.append(document.createElement('video'));
    first.remove();
    await sleep(20);

    expect(added.size).toBe(0);
    expect(video).toHaveBeenCalledTimes(1);
  });

  it('counts an error thrown by a watch handler against the feature', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    document.body.innerHTML = '<video></video>';
    const feature = defineFeature({
      id: 'broken_videos',
      setup: (ctx) => {
        ctx.page.watch('video', {
          added: () => {
            throw new Error('no controls');
          },
        });
      },
    });
    const runner = new FeatureRunner(
      [feature],
      options,
      page(),
      new SavedData(extensionStore, 'u'),
    );

    await runner.start();

    expect(runner.statuses()[0]).toMatchObject({ errors: 1, lastError: 'no controls' });
  });

  it('ends what a feature hears from its locators when the feature is switched off', async () => {
    const changed = new Listeners(log);
    const locators = new Locators({
      resolve: (selector) => selector,
      onChange: (listener) => changed.add(listener),
    });
    const heard = vi.fn();
    const feature = defineFeature({
      id: 'videos',
      options: {
        videos_enabled: { section: 'General', title: 'Videos', description: '', default: true },
      },
      enabledBy: 'videos_enabled',
      setup: (ctx) => {
        ctx.page.locate(POST_HEADER).onChange(heard);
      },
    });
    await new FeatureRunner(
      [feature],
      options,
      page(locators.locate),
      new SavedData(extensionStore, 'u'),
    ).start();
    changed.emit();
    expect(heard).toHaveBeenCalledTimes(1);

    await options.set('videos_enabled', false);
    changed.emit();

    expect(heard).toHaveBeenCalledTimes(1);
  });
  describe('bridge', () => {
    const reader = vi.fn(() => ({ hdSrc: 'https://video.xx.fbcdn.net/v/clip.mp4', videoId: '42' }));

    const run = async (bridge: ReturnType<typeof testBridge>) => {
      let facebook: FacebookPage | undefined;
      const feature = defineFeature({
        id: 'downloads',
        options: {
          downloads_on: { section: 'General', title: 'Downloads', description: '', default: true },
        },
        enabledBy: 'downloads_on',
        setup: (ctx) => {
          facebook = ctx.page;
        },
      });
      const data = new SavedData(extensionStore, 'u');
      await new FeatureRunner([feature], options, page(fakeLocate, bridge), data).start();
      if (!facebook) {
        throw new Error('the feature did not start');
      }
      return facebook;
    };

    it("answers a feature's question with the reader's checked answer", async () => {
      const facebook = await run(testBridge({ 'video-sources': reader }));
      const video = document.createElement('video');
      document.body.append(video);

      expect(await facebook.bridge.videoSources(video)).toEqual({
        file: 'https://video.xx.fbcdn.net/v/clip.mp4',
        quality: 'hd',
        manifest: false,
        videoId: '42',
      });
      expect(reader).toHaveBeenCalledWith(video);
    });

    it('withdraws an open question and stops telling the status when the feature stops', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      // A page-world side that never answers.
      const bridge = new PageBridge(() => Promise.resolve(), { connectMs: 20 });
      const facebook = await run(bridge);
      const heard = vi.fn();
      facebook.bridge.onStatus(heard);
      expect(heard).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'connecting' }));
      const video = document.createElement('video');
      document.body.append(video);
      const asked = facebook.bridge.videoSources(video);

      await options.set('downloads_on', false);

      await expect(asked).rejects.toMatchObject({ failure: 'cancelled' });
      await vi.waitFor(() => expect(bridge.status().state).toBe('unavailable'));
      expect(heard).toHaveBeenCalledTimes(1);
    });
  });
});

describe('createPage', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    document.body.innerHTML = '<h5>A header</h5><h6>Another</h6>';
  });

  it("uses the user's saved selectors, and the new ones each time they change", async () => {
    await extensionStore.set(`u/${LOCATOR_OVERRIDES}`, { 'post-header': ['h5'], nonsense: 3 });
    const data = new SavedData(extensionStore, 'u');
    const saved = data.value(LOCATOR_OVERRIDES, readLocatorOverrides);
    let page: FacebookPage | undefined;
    const feature = defineFeature({
      id: 'headers',
      setup: (ctx) => {
        page = ctx.page;
      },
    });
    await new FeatureRunner(
      [feature],
      new Options(extensionStore, 'u/options'),
      createPage(data, installReaders()),
      data,
    ).start();
    await saved.ready;
    const header = () => page?.locate(POST_HEADER).first(document)?.tagName;

    expect(header()).toBe('H5');

    await saved.set({ 'post-header': ['h6'] });
    expect(header()).toBe('H6');

    await extensionStore.set(`u/${LOCATOR_OVERRIDES}`, {});
    await vi.waitFor(() => expect(header()).toBeUndefined());
  });

  const withRoutePage = async (
    run: (ctx: {
      readonly env: ReturnType<typeof createDomEnvironment>;
      readonly navigate: (path: string) => void;
    }) => void | Promise<void>,
  ): Promise<void> => {
    const data = new SavedData(extensionStore, 'u');
    const env = createDomEnvironment();
    const navigate = (path: string): void => {
      history.pushState({}, '', path);
      globalThis.dispatchEvent(new PopStateEvent('popstate'));
    };
    try {
      history.replaceState({}, '', '/');
      createPage(data, installReaders(), env);
      await run({ env, navigate });
    } finally {
      env.dispose();
      data.dispose();
      history.replaceState({}, '', '/');
      document.documentElement.removeAttribute(FB_THEATER_ATTR);
      document.documentElement.removeAttribute(FB_STORIES_ATTR);
    }
  };

  it('stamps FB_THEATER_ATTR on reel routes and FB_STORIES_ATTR on stories routes, tracking SPA navigation and cleaning up on disposal', async () => {
    await withRoutePage(({ env, navigate }) => {
      expect(document.documentElement.hasAttribute(FB_THEATER_ATTR)).toBe(false);
      expect(document.documentElement.hasAttribute(FB_STORIES_ATTR)).toBe(false);

      navigate('/reel/12345');
      expect(document.documentElement.getAttribute(FB_THEATER_ATTR)).toBe('1');
      expect(document.documentElement.hasAttribute(FB_STORIES_ATTR)).toBe(false);

      navigate('/reels/67890');
      expect(document.documentElement.getAttribute(FB_THEATER_ATTR)).toBe('1');
      expect(document.documentElement.hasAttribute(FB_STORIES_ATTR)).toBe(false);

      navigate('/');
      expect(document.documentElement.hasAttribute(FB_THEATER_ATTR)).toBe(false);
      expect(document.documentElement.hasAttribute(FB_STORIES_ATTR)).toBe(false);

      navigate('/stories/67890');
      expect(document.documentElement.hasAttribute(FB_THEATER_ATTR)).toBe(false);
      expect(document.documentElement.getAttribute(FB_STORIES_ATTR)).toBe('1');

      env.dispose();
      expect(document.documentElement.hasAttribute(FB_THEATER_ATTR)).toBe(false);
      expect(document.documentElement.hasAttribute(FB_STORIES_ATTR)).toBe(false);
    });
  });

  it('stamps FB_STORIES_STAGE_ATTR on a push-view Stories dialog stage as it mounts and cleans up when leaving /stories/', async () => {
    document.body.innerHTML = '<div role="main" id="home"><div role="feed">Feed</div></div>';
    await withRoutePage(async ({ navigate }) => {
      navigate('/stories/12345/token/');
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.innerHTML = `
        <div id="flex-shell">
          <div id="stage-pane">
            <div data-id="story-1"><div data-pagelet="StoryLayer"><video></video></div></div>
          </div>
        </div>
      `;
      document.body.append(dialog);

      // Before the sidebar mounts, the push-view dialog itself is marked as the stage.
      await vi.waitFor(() => expect(dialog.getAttribute(FB_STORIES_STAGE_ATTR)).toBe('1'));

      // Once the Stories navigation sidebar mounts inside the dialog, the mark narrows to `#stage-pane`.
      const nav = document.createElement('div');
      nav.setAttribute('role', 'navigation');
      nav.setAttribute('aria-label', 'Stories');
      dialog.querySelector('#flex-shell')?.prepend(nav);
      const stagePane = dialog.querySelector('#stage-pane') as HTMLElement;
      await vi.waitFor(() => {
        expect(stagePane.getAttribute(FB_STORIES_STAGE_ATTR)).toBe('1');
        expect(dialog.hasAttribute(FB_STORIES_STAGE_ATTR)).toBe(false);
        expect(nav.hasAttribute(FB_STORIES_STAGE_ATTR)).toBe(false);
      });

      // Leaving `/stories/` clears the stage marker cleanly.
      navigate('/');
      expect(stagePane.hasAttribute(FB_STORIES_STAGE_ATTR)).toBe(false);
    });
  });

  it('re-syncs Stories stage when a photo story [data-pagelet] mounts lazily and survives transient modals with aria-hidden', async () => {
    document.body.innerHTML = '<div role="main" id="bg-profile">Profile details</div>';
    await withRoutePage(async ({ navigate }) => {
      navigate('/stories/99999/photo/');
      const bgProfile = document.querySelector('#bg-profile') as HTMLElement;
      expect(bgProfile.getAttribute(FB_STORIES_STAGE_ATTR)).toBe('1');

      // Photo story dialog mounts with an empty `[data-id]` before Suspense resolves `[data-pagelet]`.
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.innerHTML = `
        <div id="flex-shell">
          <div role="navigation" aria-label="Stories">All stories</div>
          <div id="photo-stage">
            <div data-id="photo-1" id="photo-card"></div>
          </div>
        </div>
      `;
      document.body.append(dialog);
      const photoStage = dialog.querySelector('#photo-stage') as HTMLElement;
      const photoCard = dialog.querySelector('#photo-card') as HTMLElement;

      const pagelet = document.createElement('div');
      pagelet.setAttribute('data-pagelet', 'StoryLayer');
      pagelet.append(document.createElement('img'));
      photoCard.append(pagelet);

      await vi.waitFor(() => {
        expect(photoStage.getAttribute(FB_STORIES_STAGE_ATTR)).toBe('1');
        expect(bgProfile.hasAttribute(FB_STORIES_STAGE_ATTR)).toBe(false);
      });

      // Opening a transient modal marks the Stories dialog `aria-hidden="true"`, yet the visible
      // stage behind it keeps `FB_STORIES_STAGE_ATTR` intact.
      dialog.setAttribute('aria-hidden', 'true');
      const modal = document.createElement('div');
      modal.setAttribute('role', 'dialog');
      modal.innerHTML = '<h2>Mute story?</h2><button type="button">Cancel</button>';
      document.body.append(modal);
      await Promise.resolve();
      await Promise.resolve();
      expect(photoStage.getAttribute(FB_STORIES_STAGE_ATTR)).toBe('1');
      expect(modal.hasAttribute(FB_STORIES_STAGE_ATTR)).toBe(false);
    });
  });
});
