import type { CapablePage, SiteCapabilities } from '../../capabilities';
import type { DomEnvironment } from '../../core/dom-env';
import type { Binder, Feature, FeatureDefinition, PageFactory } from '../../core/feature';
import type { Locate, LocatorStats } from '../../core/locator';
import type { OptionSpecs } from '../../core/options';
import type { PageWatcher } from '../../core/page-watcher';
import type { SavedData } from '../../core/saved';
import type { VideoDownloadBridge } from '../../features/shared/video-download';
import { bindLocate, bindVideos, bindWatch } from '../../core/bind';
import { createDomEnvironment } from '../../core/dom-env';
import { defineFeature as defineCoreFeature } from '../../core/feature';
import {
  IDENTITY_RESOLVER,
  isLocatorSpec,
  Locators,
  readLocatorOverrides,
} from '../../core/locator';
import { createLogger } from '../../core/log';
import * as selectors from './selectors';
import { TruthSocialStatusList } from './statuses';
import { createTruthSocialVideoBridge, TruthSocialVideos } from './videos';

export const TRUTHSOCIAL_LOCATOR_OVERRIDES = 'truthsocial_locators';

export interface TruthSocialStats {
  readonly locators: {
    stats: () => LocatorStats[];
    names: () => string[];
  };
  readonly statuses: TruthSocialStatusList;
}

export interface TruthSocialPage extends CapablePage {
  readonly doc: Document;
  readonly env: DomEnvironment;
  readonly locate: Locate;
  readonly watch: PageWatcher['watch'];
  readonly statuses: Pick<TruthSocialStatusList, 'onAdd' | 'onUpdate' | 'onRemove' | 'onReset'>;
  readonly bridge: VideoDownloadBridge;
  readonly capabilities: SiteCapabilities;
}

/**
 * Creates Truth Social's `PageFactory`: strictly Trusted Types safe, zero
 * MAIN-world bridge (compatible with Truth Social's strict script CSP),
 * virtualized-aware `TruthSocialStatusList`, and `TruthSocialVideos` media
 * capability backed by a DOM-only progressive MP4 reader.
 */
export function createTruthSocialPage(
  data: SavedData,
  _installPageWorld?: () => Promise<void>,
  sharedEnv?: DomEnvironment,
): PageFactory<TruthSocialPage> & { readonly stats: TruthSocialStats } {
  const env: DomEnvironment =
    sharedEnv ??
    createDomEnvironment({
      log: createLogger('truthsocial-dom'),
    });
  const locators = new Locators(IDENTITY_RESOLVER, Object.values(selectors).filter(isLocatorSpec));
  const overrides = data.value(TRUTHSOCIAL_LOCATOR_OVERRIDES, readLocatorOverrides);
  locators.override(overrides.get());
  env.scope.add(overrides.onChange((value) => locators.override(value)));

  const locate: Locate = (spec) => locators.locate(spec);
  const statuses = new TruthSocialStatusList(env, locate);
  const videos = new TruthSocialVideos(env, locate);
  const bridge = createTruthSocialVideoBridge();

  const factory: PageFactory<TruthSocialPage> = (binder: Binder) => ({
    doc: env.doc,
    env,
    locate: bindLocate(locate, binder),
    watch: bindWatch(env, binder),
    statuses: {
      onAdd: (listener) => binder.listen((guarded) => statuses.onAdd(guarded), listener),
      onUpdate: (listener) => binder.listen((guarded) => statuses.onUpdate(guarded), listener),
      onRemove: (listener) => binder.listen((guarded) => statuses.onRemove(guarded), listener),
      onReset: (listener) => binder.listen((guarded) => statuses.onReset(guarded), listener),
    },
    bridge,
    capabilities: {
      media: bindVideos(videos, binder),
    },
  });

  return Object.assign(factory, {
    stats: {
      locators,
      statuses,
    },
  });
}

/** Declares a Truth Social feature with typed access to `TruthSocialPage`. */
export function defineTruthSocialFeature<S extends OptionSpecs>(
  definition: FeatureDefinition<S, TruthSocialPage>,
): Feature<TruthSocialPage> {
  return defineCoreFeature(definition);
}
