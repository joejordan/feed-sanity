import type { CapablePage, SiteCapabilities } from '../../capabilities';
import type { PageBridge } from '../../core/bridge';
import type { DomEnvironment } from '../../core/dom-env';
import type { Binder, Feature, FeatureDefinition, PageFactory } from '../../core/feature';
import type { Locate, LocatorStats } from '../../core/locator';
import type { OptionSpecs } from '../../core/options';
import type { PageWatcher } from '../../core/page-watcher';
import type { SavedData } from '../../core/saved';
import type { XNetworkStats } from './page-world';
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
import { getNerdStatsRecorder } from '../../core/nerd-stats';
import { readSiteEnabledHint } from '../../core/site-hint';
import { getDiagnosticsHub } from '../../diagnostics/hub';
import { createZeroMatchTapSnapshot, parseNetworkTapDiagnostics } from '../../engines/network-tap';
import { isObject } from '../../engines/react';
import { XFeed } from './feed';
import * as selectors from './selectors';
import { XVideos } from './videos';

export const X_LOCATOR_OVERRIDES = 'x_locators';

export interface XStats {
  readonly locators: {
    stats: () => LocatorStats[];
    names: () => string[];
  };
  readonly feed: XFeed;
  readonly bridge: PageBridge;
  readonly networkStats: () => XNetworkStats;
}

export interface XPage extends CapablePage {
  readonly doc: Document;
  readonly env: DomEnvironment;
  readonly locate: Locate;
  readonly watch: PageWatcher['watch'];
  readonly onUrlChange: PageWatcher['onUrlChange'];
  /** Opens Feed Sanity's Options dialog, optionally jumping straight to `initialSection`. */
  readonly openOptions: (initialSection?: string) => void;
  /** Enables or disables MAIN-world Network Tap stripping of promoted timeline entries. */
  readonly setStripPromoted: (enabled: boolean) => void;
  readonly feed: Pick<
    XFeed,
    'onAdd' | 'onRemove' | 'onReset' | 'onTrack' | 'onUntrack' | 'onUpdate'
  >;
  readonly videos: Pick<XVideos, 'around' | 'onAdd' | 'onControls' | 'onRemove'>;
  readonly capabilities: SiteCapabilities;
}

/**
 * Creates X.com's `PageFactory`: owns a `DomEnvironment`, `Locators`, lazy
 * `PageBridge`, `XFeed`, and `XVideos`. Every feature subscription is bound
 * through `Binder` for error guarding and scope cleanup.
 */
export function createXPage(
  data: SavedData,
  installPageWorld: () => Promise<void>,
  sharedEnv?: DomEnvironment,
  openOptions: (initialSection?: string) => void = () => undefined,
): PageFactory<XPage> & { readonly stats: XStats } {
  const env: DomEnvironment = sharedEnv ?? createDomEnvironment({ log: createLogger('x-dom') });
  const locators = new Locators(IDENTITY_RESOLVER, Object.values(selectors).filter(isLocatorSpec));
  const overrides = data.value(X_LOCATOR_OVERRIDES, readLocatorOverrides);
  locators.override(overrides.get());
  env.scope.add(overrides.onChange((value) => locators.override(value)));

  let stripPromoted = false;
  const runtime = createSiteBridgeRuntime<XNetworkStats>({
    env,
    installPageWorld,
    logName: 'x-bridge',
    toggleName: 'x-active',
    initiallyActive: readSiteEnabledHint('x', true),
    statsTopic: 'x:network-stats',
    initialStats: { matchedResponses: 0, strippedPromoted: 0 },
    scanShadowOnActivate: true,
    pinOnSetActive: true,
    onDeactivate: () => {
      stripPromoted = false;
    },
    onStatsAdvance: (next, prev) => {
      const strippedDelta = next.strippedPromoted - prev.strippedPromoted;
      if (strippedDelta > 0) {
        getNerdStatsRecorder(data).recordPreRenderAds(strippedDelta);
      }
    },
    parseStats: (payload) => {
      if (
        isObject(payload) &&
        typeof payload.matchedResponses === 'number' &&
        typeof payload.strippedPromoted === 'number'
      ) {
        const tap = parseNetworkTapDiagnostics(payload.tap);
        return {
          matchedResponses: payload.matchedResponses,
          strippedPromoted: payload.strippedPromoted,
          ...(typeof payload.errors === 'number' ? { errors: payload.errors } : {}),
          ...(tap ? { tap } : {}),
        };
      }
      return null;
    },
  });

  const locate: Locate = (spec) => locators.locate(spec);
  const feed = new XFeed(env, locate, runtime.bridge, runtime.subscribeStats);
  const videos = new XVideos(env, locate);

  const hub = getDiagnosticsHub(data);
  if (hub) {
    env.scope.add(
      hub.registerNetworkTap(() => {
        const tap = runtime.stats().tap;
        if (tap) {
          return tap;
        }
        if (!stripPromoted || runtime.bridge.status().state !== 'connected') {
          return null;
        }
        return createZeroMatchTapSnapshot('x-strip-promoted', 'transform');
      }),
    );
  }

  const factory: PageFactory<XPage> = (binder: Binder) => {
    runtime.bind(binder);
    const boundFeed = bindFeed(feed, binder);
    const boundVideos = bindVideos(videos, binder);
    return {
      doc: env.doc,
      env,
      locate: bindLocate(locate, binder),
      watch: bindWatch(env, binder),
      onUrlChange: bindUrlChange(env, binder),
      openOptions,
      setStripPromoted: (enabled) => {
        if (enabled === stripPromoted) {
          return;
        }
        stripPromoted = enabled;
        runtime.subscribeStats();
        void runtime.bridge.set('x-strip-promoted', enabled).catch(() => undefined);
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

/** Declares an X.com feature with typed access to `XPage`. */
export function defineXFeature<S extends OptionSpecs>(
  definition: FeatureDefinition<S, XPage>,
): Feature<XPage> {
  return defineCoreFeature(definition);
}
