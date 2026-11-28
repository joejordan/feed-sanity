import type { CapablePage, SiteCapabilities } from '../../capabilities';
import type { PageBridge } from '../../core/bridge';
import type { DomEnvironment } from '../../core/dom-env';
import type { Binder, Feature, FeatureDefinition, PageFactory } from '../../core/feature';
import type { Locate, LocatorStats } from '../../core/locator';
import type { OptionSpecs } from '../../core/options';
import type { PageWatcher } from '../../core/page-watcher';
import type { SavedData } from '../../core/saved';
import type { RedditRuntimeStats } from './page-world';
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
import { RedditFeed } from './feed';
import * as selectors from './selectors';
import { RedditVideos } from './videos';

export const REDDIT_LOCATOR_OVERRIDES = 'reddit_locators';

export interface RedditStats {
  readonly locators: {
    stats: () => LocatorStats[];
    names: () => string[];
  };
  readonly feed: RedditFeed;
  readonly bridge: PageBridge;
  readonly env: DomEnvironment;
  readonly runtimeStats: () => RedditRuntimeStats;
}

export interface RedditPage extends CapablePage {
  readonly doc: Document;
  readonly env: DomEnvironment;
  readonly locate: Locate;
  readonly watch: PageWatcher['watch'];
  readonly onUrlChange: (listener: () => void) => () => void;
  readonly feed: Pick<
    RedditFeed,
    'onAdd' | 'onRemove' | 'onReset' | 'onTrack' | 'onUntrack' | 'onUpdate'
  >;
  readonly videos: Pick<RedditVideos, 'around' | 'onAdd' | 'onControls' | 'onRemove'>;
  readonly capabilities: SiteCapabilities;
}

/**
 * Creates Reddit (Shreddit)'s `PageFactory`: owns a shadow-piercing
 * `DomEnvironment`, `Locators`, `PageBridge` wired to `reddit:runtime-stats`
 * and `reddit-active` (while `SHADOW_ATTACHED_EVENT` feeds `DomEnvironment`
 * directly for O(1) Shadow Root discovery), `RedditFeed`, and `RedditVideos`.
 */
export function createRedditPage(
  data: SavedData,
  installPageWorld: () => Promise<void>,
  sharedEnv?: DomEnvironment,
): PageFactory<RedditPage> & { readonly stats: RedditStats } {
  const env: DomEnvironment =
    sharedEnv ?? createDomEnvironment({ pierceShadow: true, log: createLogger('reddit-dom') });
  const locators = new Locators(IDENTITY_RESOLVER, Object.values(selectors).filter(isLocatorSpec));
  const overrides = data.value(REDDIT_LOCATOR_OVERRIDES, readLocatorOverrides);
  locators.override(overrides.get());
  env.scope.add(overrides.onChange((value) => locators.override(value)));

  const locate: Locate = (spec) => locators.locate(spec);
  let feed!: RedditFeed;

  const runtime = createSiteBridgeRuntime<RedditRuntimeStats>({
    env,
    installPageWorld,
    logName: 'reddit-bridge',
    toggleName: 'reddit-active',
    initiallyActive: readSiteEnabledHint('reddit', false),
    statsTopic: 'reddit:runtime-stats',
    initialStats: {
      scannedScripts: 0,
      indexedAds: 0,
      indexedSuggested: 0,
      shadowAttachments: 0,
    },
    scanShadowOnActivate: true,
    activateOnSubscribe: true,
    pinOnSetActive: true,
    parseStats: (payload) => {
      if (
        isObject(payload) &&
        typeof payload.scannedScripts === 'number' &&
        typeof payload.indexedAds === 'number' &&
        typeof payload.indexedSuggested === 'number' &&
        typeof payload.shadowAttachments === 'number'
      ) {
        return {
          scannedScripts: payload.scannedScripts,
          indexedAds: payload.indexedAds,
          indexedSuggested: payload.indexedSuggested,
          shadowAttachments: payload.shadowAttachments,
        };
      }
      return null;
    },
    onStatsAdvance: (next, prev) => {
      // Re-check tracked posts only when SSR hydration newly indexed more ads/recommendations.
      if (next.indexedAds > prev.indexedAds || next.indexedSuggested > prev.indexedSuggested) {
        feed.recheck();
      }
    },
  });

  feed = new RedditFeed(env, locate, runtime.bridge, runtime.subscribeStats);
  const videos = new RedditVideos(env, locate);

  const factory: PageFactory<RedditPage> = (binder: Binder) => {
    runtime.bind(binder);
    const boundFeed = bindFeed(feed, binder);
    const boundVideos = bindVideos(videos, binder);
    const feedWithBridge: RedditPage['feed'] = {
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
    return {
      doc: env.doc,
      env,
      locate: bindLocate(locate, binder),
      watch: bindWatch(env, binder),
      onUrlChange: (listener) => binder.listen((guarded) => env.onUrlChange(guarded), listener),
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

/** Declares a Reddit feature with typed access to `RedditPage`. */
export function defineRedditFeature<S extends OptionSpecs>(
  definition: FeatureDefinition<S, RedditPage>,
): Feature<RedditPage> {
  return defineCoreFeature(definition);
}
