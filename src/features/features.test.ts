import { expect, it } from 'vitest';
import { Options } from '../core/options';
import { extensionStore } from '../platform/extension-store';
import { groupSectionOptions } from '../ui/options-dialog/option-row';
import { features } from '.';

function registerFeatureOptions(): Options {
  const options = new Options(extensionStore, 'u/options');
  for (const feature of features) {
    options.register(feature.options ?? {});
  }
  return options;
}

it('gives every feature its own id', () => {
  const ids = features.map((feature) => feature.id);
  expect(new Set(ids).size).toBe(ids.length);
});

// Two features defining the same key would stop every feature from starting.
it('has no option key defined by two features', () => {
  registerFeatureOptions();
});

it('orders Facebook Home Feed options with stop_feed_refresh second and omits keep_feed_posts options', () => {
  const options = registerFeatureOptions();
  const feedReading = options.list().filter(([, spec]) => spec.section === 'Feed & Reading');
  const homeFeed = groupSectionOptions(feedReading).find((bucket) => bucket.group === 'Home Feed');

  expect(homeFeed?.primary.map(([key]) => key)).toEqual([
    'home_feed',
    'stop_feed_refresh',
    'home_feed_menu',
    'home_feed_composer',
    'home_feed_rails',
  ]);
  expect(homeFeed?.advanced).toEqual([]);
});
