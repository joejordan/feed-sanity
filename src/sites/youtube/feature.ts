import type { CapablePage, SiteCapabilities } from '../../capabilities';
import type { PageBridge } from '../../core/bridge';
import type { DomEnvironment } from '../../core/dom-env';
import type { Binder, Feature, FeatureDefinition, PageFactory } from '../../core/feature';
import type { Locate, LocatorStats } from '../../core/locator';
import type { OptionSpecs } from '../../core/options';
import type { PageWatcher } from '../../core/page-watcher';
import type { SavedData } from '../../core/saved';
import type { YouTubeRuntimeStats } from './page-world';
import {
  bindFeed,
  bindLocate,
  bindVideos,
  bindWatch,
  createSiteBridgeRuntime,
} from '../../core/bind';
import { createDomEnvironment } from '../../core/dom-env';
import { defineFeature as defineCoreFeature } from '../../core/feature';
import {
  IDENTITY_RESOLVER,
  isLocatorSpec,
  Locators,
  readLocatorOverrides,
} from '../../core/locator';
import { createLogger } from '../../core/log';
import { readSiteEnabledHint } from '../../core/site-hint';
import { isObject } from '../../engines/react';
import { YouTubeFeed } from './feed';
import * as selectors from './selectors';
import { YouTubeVideos } from './videos';

export const YOUTUBE_LOCATOR_OVERRIDES = 'youtube_locators';

export interface YouTubeStats {
  readonly locators: {
    stats: () => LocatorStats[];
    names: () => string[];
  };
  readonly feed: YouTubeFeed;
  readonly bridge: PageBridge;
  readonly env: DomEnvironment;
  readonly runtimeStats: () => YouTubeRuntimeStats;
}

export interface YouTubePage extends CapablePage {
  readonly doc: Document;
  readonly env: DomEnvironment;
  readonly bridge: PageBridge;
  readonly locate: Locate;
  readonly watch: PageWatcher['watch'];
  readonly onUrlChange: (listener: () => void) => () => void;
  readonly onNavigate: (listener: (pageType: string | null) => void) => () => void;
  readonly runPlayerCommand: (payload: Record<string, unknown>) => Promise<unknown>;
  readonly feed: Pick<
    YouTubeFeed,
    'onAdd' | 'onRemove' | 'onReset' | 'onTrack' | 'onUntrack' | 'onUpdate'
  >;
  readonly videos: Pick<YouTubeVideos, 'around' | 'onAdd' | 'onControls' | 'onRemove'>;
  readonly capabilities: SiteCapabilities;
}

/**
 * Creates YouTube's `PageFactory`: owns an iframe-aware `DomEnvironment`
 * (`includeIframes: true` so same-origin `iframe#chatframe` receives live
 * theming and Live Chat filtering), `Locators`, `PageBridge` wired to
 * `youtube:runtime-stats` and `youtube-active`, `YouTubeFeed`, and `YouTubeVideos`.
 */
export function createYouTubePage(
  data: SavedData,
  installPageWorld: () => Promise<void>,
  sharedEnv?: DomEnvironment,
): PageFactory<YouTubePage> & { readonly stats: YouTubeStats } {
  const env: DomEnvironment =
    sharedEnv ?? createDomEnvironment({ includeIframes: true, log: createLogger('youtube-dom') });
  const locators = new Locators(IDENTITY_RESOLVER, Object.values(selectors).filter(isLocatorSpec));
  const overrides = data.value(YOUTUBE_LOCATOR_OVERRIDES, readLocatorOverrides);
  locators.override(overrides.get());
  env.scope.add(overrides.onChange((value) => locators.override(value)));

  const locate: Locate = (spec) => locators.locate(spec);

  const runtime = createSiteBridgeRuntime<YouTubeRuntimeStats>({
    env,
    installPageWorld,
    logName: 'youtube-bridge',
    toggleName: 'youtube-active',
    initiallyActive: readSiteEnabledHint('youtube', true),
    statsTopic: 'youtube:runtime-stats',
    initialStats: {
      navigations: 0,
      lockupsRead: 0,
      legacyCardsRead: 0,
      adsRead: 0,
      isPremium: false,
    },
    activateOnSubscribe: true,
    pinOnSetActive: true,
    parseStats: (payload) => {
      if (
        isObject(payload) &&
        typeof payload.navigations === 'number' &&
        typeof payload.lockupsRead === 'number' &&
        typeof payload.legacyCardsRead === 'number' &&
        typeof payload.adsRead === 'number' &&
        typeof payload.isPremium === 'boolean'
      ) {
        return {
          navigations: payload.navigations,
          lockupsRead: payload.lockupsRead,
          legacyCardsRead: payload.legacyCardsRead,
          adsRead: payload.adsRead,
          isPremium: payload.isPremium,
        };
      }
      return null;
    },
  });

  const feed = new YouTubeFeed(env, locate, runtime.bridge, runtime.subscribeStats);
  const videos = new YouTubeVideos(env, locate);

  // YouTube keeps cached `ytd-browse` / `ytd-search` / `ytd-watch-flexy` views
  // mounted and toggles `[hidden]` across SPA hops. Refresh the feed watcher on
  // container visibility toggles and `yt-navigate-finish` so revealed cards are
  // filtered and hidden-route cards drop out of tracked/badge counts.
  env.scope.add(
    env.watch(
      'ytd-browse, ytd-search, ytd-watch-flexy',
      {
        added: () => feed.refresh(),
        changed: () => feed.refresh(),
      },
      { attributes: ['hidden'] },
    ),
  );
  env.scope.add(runtime.bridge.on('youtube:navigate', () => feed.refresh()));

  const factory: PageFactory<YouTubePage> = (binder: Binder) => {
    runtime.bind(binder);
    const boundFeed = bindFeed(feed, binder);
    const boundVideos = bindVideos(videos, binder);
    const feedWithBridge: YouTubePage['feed'] = {
      ...boundFeed,
      onAdd(listener) {
        runtime.subscribeStats();
        return boundFeed.onAdd(listener);
      },
      onTrack(listener) {
        runtime.subscribeStats();
        return boundFeed.onTrack(listener);
      },
    };
    const onNavigate = (listener: (pageType: string | null) => void): (() => void) => {
      runtime.subscribeStats();
      return binder.listen(
        (guarded) =>
          runtime.bridge.on('youtube:navigate', (payload) => {
            const pageType =
              isObject(payload) && typeof payload.pageType === 'string' ? payload.pageType : null;
            guarded(pageType);
          }),
        listener,
      );
    };
    const runPlayerCommand = (payload: Record<string, unknown>): Promise<unknown> => {
      runtime.subscribeStats();
      return runtime.bridge.run('yt-player-command', payload).catch(() => null);
    };

    return {
      doc: env.doc,
      env,
      bridge: runtime.bridge,
      locate: bindLocate(locate, binder),
      watch: bindWatch(env, binder),
      onUrlChange: (listener) => binder.listen((guarded) => env.onUrlChange(guarded), listener),
      onNavigate,
      runPlayerCommand,
      feed: feedWithBridge,
      videos: boundVideos,
      capabilities: {
        feed: feedWithBridge,
        media: boundVideos,
      },
    };
  };

  return Object.assign(factory, {
    setActive: runtime.setActive,
    stats: {
      locators,
      feed,
      bridge: runtime.bridge,
      env,
      runtimeStats: runtime.stats,
    },
  });
}

/** Declares a YouTube feature with typed access to `YouTubePage`. */
export function defineYouTubeFeature<S extends OptionSpecs>(
  definition: FeatureDefinition<S, YouTubePage>,
): Feature<YouTubePage> {
  return defineCoreFeature(definition);
}
