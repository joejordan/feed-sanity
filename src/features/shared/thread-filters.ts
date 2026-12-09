// Cross-site capability feature for filtering inbox/messaging thread rows
// (inline Promotions/Social ads, quick keywords, and custom Filter Rules) on
// any site exposing `ThreadListCapability` (Gmail, Proton Mail, Outlook Web).

import type { CapablePage, ThreadRow } from '../../capabilities';
import type { Feature } from '../../core/feature';
import type { FilterFields } from '../../core/filter-engine';
import type { OptionSpec } from '../../core/options';
import { defineCapabilityFeature } from '../../capabilities';
import { createLazyFields } from '../../core/filter-engine';
import { parseKeywords } from './apply-filter-outcome';
import { createItemFilterController } from './item-filters';

export interface ThreadFiltersConfig {
  readonly id: string;
  readonly prefix: string;
  readonly section?: string;
  readonly adsTitle?: string;
  readonly adsDescription?: string;
  readonly adsDefault?: boolean;
  readonly keywordsTitle?: string;
  readonly keywordsDescription?: string;
}

function fallbackRowFields(row: ThreadRow): FilterFields {
  return createLazyFields({
    text: () => row.element.textContent ?? '',
    sponsored: () => (row.isAd ? 'sponsored' : null),
  });
}

/**
 * Declares a site-agnostic thread-list filtering feature built purely on
 * `ThreadListCapability`. Evaluates built-in ad/keyword toggles and saved
 * custom Filter Rules reversibly via `applyFilterOutcome`, reporting hidden
 * count on the toolbar badge.
 */
export function createThreadFiltersFeature<P extends CapablePage>(
  config: ThreadFiltersConfig,
): Feature<P> {
  const adsKey = `${config.prefix}_hide_ads`;
  const keywordsKey = `${config.prefix}_keywords`;
  const section = config.section ?? 'Inbox Filtering';

  const optionsSpec: Record<string, OptionSpec> = {
    [adsKey]: {
      section,
      group: 'Quick Shields',
      title: config.adsTitle ?? 'Hide inbox ads',
      description:
        config.adsDescription ?? 'Hide sponsored ad rows in Promotions and Social inbox tabs.',
      keywords: ['ads', 'sponsored', 'promotions'],
      default: config.adsDefault ?? true,
    },
    [keywordsKey]: {
      section,
      group: 'Bulk Keyword Blocklist',
      advanced: true,
      title: config.keywordsTitle ?? 'Hide threads containing keywords',
      description:
        config.keywordsDescription ??
        'Hide inbox threads whose sender, subject, or snippet matches any keyword (one per line).',
      keywords: ['mute', 'words', 'blocklist'],
      default: '',
      multiline: true,
    },
  };

  return defineCapabilityFeature<typeof optionsSpec, 'threads', P>({
    id: config.id,
    requires: ['threads'],
    options: optionsSpec,
    setup({ caps, options, data, scope, badge }) {
      const { threads } = caps;

      let hideAds = options.get(adsKey) === true;
      let keywords = parseKeywords(String(options.get(keywordsKey) ?? ''));

      const { sync } = createItemFilterController<ThreadRow, 'ad' | 'keyword' | null>({
        source: threads,
        data,
        scope,
        badge,
        itemNoun: 'thread',
        pierceShadow: false,
        hasBuiltInRules: () => hideAds || keywords.length > 0,
        shouldBuiltInHide: (row) => {
          if (hideAds && row.isAd === true) {
            return 'ad';
          }
          if (keywords.length === 0) {
            return null;
          }
          const text = row.readLowerText
            ? row.readLowerText()
            : (row.element.textContent ?? '').toLowerCase();
          return keywords.some((word) => text.includes(word)) ? 'keyword' : null;
        },
        fallbackFields: fallbackRowFields,
        classifyHidden: (_row, result) => (result.builtInReason === 'ad' ? 'ad' : 'custom'),
        persistAcrossUnmount: false,
      });

      options.watch(adsKey, (val) => {
        const next = val === true;
        if (next === hideAds) {
          return;
        }
        hideAds = next;
        sync();
      });

      options.watch(keywordsKey, (val) => {
        const next = parseKeywords(String(val ?? ''));
        if (next.length === keywords.length && next.every((word, i) => word === keywords[i])) {
          return;
        }
        keywords = next;
        sync();
      });

      sync();
    },
  });
}
