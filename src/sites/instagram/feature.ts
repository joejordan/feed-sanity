import type { CapablePage, MediaSources, SiteCapabilities } from '../../capabilities';
import type { BridgeStatus, PageBridge } from '../../core/bridge';
import type { DomEnvironment } from '../../core/dom-env';
import type { Binder, Feature, FeatureDefinition, PageFactory } from '../../core/feature';
import type { Locate, LocatorStats } from '../../core/locator';
import type { OptionSpecs } from '../../core/options';
import type { PageWatcher } from '../../core/page-watcher';
import type { SavedData } from '../../core/saved';
import type { VideoDownloadBridge } from '../../features/shared/video-download';
import type { InstagramNetworkStats } from './page-world';
import {
  bindFeed,
  bindLocate,
  bindUrlChange,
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
import { getDiagnosticsHub } from '../../diagnostics/hub';
import { createZeroMatchTapSnapshot, parseNetworkTapDiagnostics } from '../../engines/network-tap';
import { isObject } from '../../engines/react';
import { InstagramFeed } from './feed';
import * as selectors from './selectors';
import { isInstagramMediaAddress } from './urls';
import { InstagramVideos } from './videos';

export const IG_LOCATOR_OVERRIDES = 'ig_locators';
const SAFE_VIDEO_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface InstagramStats {
  readonly locators: {
    stats: () => LocatorStats[];
    names: () => string[];
  };
  readonly feed: InstagramFeed;
  readonly bridge: PageBridge;
  readonly networkStats: () => InstagramNetworkStats;
}

export interface InstagramPage extends CapablePage {
  readonly doc: Document;
  readonly env: DomEnvironment;
  readonly locate: Locate;
  readonly watch: PageWatcher['watch'];
  readonly onUrlChange: PageWatcher['onUrlChange'];
  readonly bridge: VideoDownloadBridge;
  readonly feed: Pick<
    InstagramFeed,
    'onAdd' | 'onRemove' | 'onReset' | 'onTrack' | 'onUntrack' | 'onUpdate'
  >;
  readonly videos: Pick<InstagramVideos, 'around' | 'onAdd' | 'onControls' | 'onRemove'>;
  readonly capabilities: SiteCapabilities;
}

/**
 * Creates Instagram's `PageFactory`: owns a `DomEnvironment`, `Locators`,
 * lazy `PageBridge` (subscribing to MAIN-world `ig:network-stats` only once a
 * feature uses the bridge and re-checking tracked posts on fresh captures),
 * `InstagramFeed`, and `InstagramVideos`. Every feature subscription is bound
 * to its `Binder` for error guarding and scope cleanup.
 */
export function createInstagramPage(
  data: SavedData,
  installPageWorld: () => Promise<void>,
  sharedEnv?: DomEnvironment,
): PageFactory<InstagramPage> & { readonly stats: InstagramStats } {
  const env: DomEnvironment = sharedEnv ?? createDomEnvironment({ log: createLogger('ig-dom') });
  const locators = new Locators(IDENTITY_RESOLVER, Object.values(selectors).filter(isLocatorSpec));
  const overrides = data.value(IG_LOCATOR_OVERRIDES, readLocatorOverrides);
  locators.override(overrides.get());
  env.scope.add(overrides.onChange((value) => locators.override(value)));

  const locate: Locate = (spec) => locators.locate(spec);
  let feed!: InstagramFeed;

  const runtime = createSiteBridgeRuntime<InstagramNetworkStats>({
    env,
    installPageWorld,
    logName: 'ig-bridge',
    toggleName: 'ig-active',
    initiallyActive: readSiteEnabledHint('instagram', false),
    statsTopic: 'ig:network-stats',
    initialStats: { matchedResponses: 0, cachedItems: 0 },
    activateOnSubscribe: true,
    parseStats: (payload) => {
      if (
        isObject(payload) &&
        typeof payload.matchedResponses === 'number' &&
        typeof payload.cachedItems === 'number'
      ) {
        const tap = parseNetworkTapDiagnostics(payload.tap);
        return {
          matchedResponses: payload.matchedResponses,
          cachedItems: payload.cachedItems,
          ...(typeof payload.errors === 'number' ? { errors: payload.errors } : {}),
          ...(tap ? { tap } : {}),
        };
      }
      return null;
    },
    onStatsAdvance: (next, prev) => {
      if (next.cachedItems > prev.cachedItems || next.matchedResponses > prev.matchedResponses) {
        feed.recheck();
      }
    },
  });

  feed = new InstagramFeed(env, locate, runtime.bridge, runtime.subscribeStats);
  const videos = new InstagramVideos(env, locate);

  const hub = getDiagnosticsHub(data);
  if (hub) {
    env.scope.add(
      hub.registerNetworkTap(() => {
        const tap = runtime.stats().tap;
        if (tap) {
          return tap;
        }
        if (runtime.bridge.status().state !== 'connected') {
          return null;
        }
        return createZeroMatchTapSnapshot('ig-feed-metadata', 'observe');
      }),
    );
  }

  const readVideoSources = async (
    element: HTMLVideoElement,
    signal?: AbortSignal,
  ): Promise<MediaSources | null> => {
    runtime.subscribeStats();
    const raw = await runtime.bridge.ask(element, 'ig-video-sources', signal);
    if (!isObject(raw)) {
      return null;
    }
    const file = typeof raw.url === 'string' && isInstagramMediaAddress(raw.url) ? raw.url : null;
    const videoId =
      typeof raw.videoId === 'string' && SAFE_VIDEO_ID.test(raw.videoId) ? raw.videoId : null;
    if (!file && !videoId) {
      return null;
    }
    return { file, manifest: !file, videoId };
  };

  const factory: PageFactory<InstagramPage> = (binder: Binder) => {
    runtime.bind(binder);
    const boundFeed = bindFeed(feed, binder);
    const boundVideos = bindVideos(videos, binder);
    return {
      doc: env.doc,
      env,
      locate: bindLocate(locate, binder),
      watch: bindWatch(env, binder),
      onUrlChange: bindUrlChange(env, binder),
      bridge: {
        status: () => runtime.bridge.status(),
        onStatus: (listener: (status: BridgeStatus) => void) =>
          binder.listen((guarded) => runtime.bridge.onStatus(guarded), listener),
        videoSources: readVideoSources,
      },
      feed: boundFeed,
      videos: boundVideos,
      capabilities: {
        feed: boundFeed,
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
      networkStats: runtime.stats,
    },
  });
}

/** Declares an Instagram feature with typed access to `InstagramPage`. */
export function defineInstagramFeature<S extends OptionSpecs>(
  definition: FeatureDefinition<S, InstagramPage>,
): Feature<InstagramPage> {
  return defineCoreFeature(definition);
}
