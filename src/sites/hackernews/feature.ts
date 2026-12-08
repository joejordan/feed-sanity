import type { CapablePage, SiteCapabilities } from '../../capabilities';
import type { DomEnvironment } from '../../core/dom-env';
import type { Binder, Feature, FeatureDefinition, PageFactory } from '../../core/feature';
import type { Locate, LocatorStats } from '../../core/locator';
import type { OptionSpecs } from '../../core/options';
import type { PageWatcher } from '../../core/page-watcher';
import type { SavedData } from '../../core/saved';
import { bindLocate, bindWatch } from '../../core/bind';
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
import { HackerNewsStoryList } from './stories';

export const HACKERNEWS_LOCATOR_OVERRIDES = 'hackernews_locators';

export interface HackerNewsStats {
  readonly locators: {
    stats: () => LocatorStats[];
    names: () => string[];
  };
  readonly stories: HackerNewsStoryList;
}

export interface HackerNewsPage extends CapablePage {
  readonly doc: Document;
  readonly env: DomEnvironment;
  readonly locate: Locate;
  readonly watch: PageWatcher['watch'];
  readonly stories: Pick<HackerNewsStoryList, 'onAdd' | 'onUpdate' | 'onRemove'>;
  readonly capabilities: SiteCapabilities;
}

/**
 * Creates Hacker News's `PageFactory`: zero React, zero MAIN-world bridge, and
 * strictly Trusted Types safe. Shares the site's `DomEnvironment` when passed
 * by `startSite`.
 */
export function createHackerNewsPage(
  data: SavedData,
  _installPageWorld?: () => Promise<void>,
  sharedEnv?: DomEnvironment,
): PageFactory<HackerNewsPage> & { readonly stats: HackerNewsStats } {
  const env: DomEnvironment =
    sharedEnv ??
    createDomEnvironment({
      log: createLogger('hackernews-dom'),
    });
  const locators = new Locators(IDENTITY_RESOLVER, Object.values(selectors).filter(isLocatorSpec));
  const overrides = data.value(HACKERNEWS_LOCATOR_OVERRIDES, readLocatorOverrides);
  locators.override(overrides.get());
  env.scope.add(overrides.onChange((value) => locators.override(value)));

  const locate: Locate = (spec) => locators.locate(spec);
  const stories = new HackerNewsStoryList(env, locate);

  const factory: PageFactory<HackerNewsPage> = (binder: Binder) => ({
    doc: env.doc,
    env,
    locate: bindLocate(locate, binder),
    watch: bindWatch(env, binder),
    stories: {
      onAdd: (listener) => binder.listen((guarded) => stories.onAdd(guarded), listener),
      onUpdate: (listener) => binder.listen((guarded) => stories.onUpdate(guarded), listener),
      onRemove: (listener) => binder.listen((guarded) => stories.onRemove(guarded), listener),
    },
    capabilities: {},
  });

  return Object.assign(factory, {
    stats: {
      locators,
      stories,
    },
  });
}

/** Declares a Hacker News feature with typed access to `HackerNewsPage`. */
export function defineHackerNewsFeature<S extends OptionSpecs>(
  definition: FeatureDefinition<S, HackerNewsPage>,
): Feature<HackerNewsPage> {
  return defineCoreFeature(definition);
}
