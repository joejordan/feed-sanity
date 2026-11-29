import type { CapablePage, FeedItem } from '../../capabilities';
import type { DomEnvironment } from '../../core/dom-env';
import type { Feature } from '../../core/feature';
import type { FilterFields } from '../../core/filter-engine';
import type { OptionSpec } from '../../core/options';
import type { Scope } from '../../core/scope';
import { defineCapabilityFeature } from '../../capabilities';
import { queryDeepAll } from '../../core/dom';
import { createLazyFields } from '../../core/filter-engine';
import { OWN_ATTR } from '../../core/surface';
import { parseKeywords } from './apply-filter-outcome';
import { createItemFilterController } from './item-filters';

export interface SharedFeedFiltersConfig<P extends FeedFilterablePage> {
  readonly id: string;
  /** Option key prefix (e.g. `'ig'` -> `ig_hide_sponsored`, `ig_hide_suggested`, `ig_keywords`). */
  readonly prefix: string;
  /** CSS selector matching pending feed items for zero-flash `concealPending`. */
  readonly itemSelector: string;
  readonly sponsoredTitle: string;
  readonly sponsoredDescription: string;
  readonly suggestedTitle: string;
  readonly suggestedDescription: string;
  readonly keywordsDescription?: string;
  /** Optional hook notified whenever the sponsored-hiding toggle changes (e.g. MAIN-world Network Tap). */
  readonly onSponsoredChange?: (page: P, enabled: boolean, scope: Scope) => void;
}

export interface FeedFilterablePage extends CapablePage {
  readonly doc: Document;
  readonly env?: Pick<DomEnvironment, 'doc' | 'onShadowRoot'>;
}

function readItemLowerText(item: FeedItem): string {
  if (item.readLowerText) {
    return item.readLowerText();
  }
  return (item.content.textContent ?? '').toLowerCase();
}

function fallbackFields(item: FeedItem): FilterFields {
  const fields = createLazyFields({
    text: () => item.content.textContent ?? '',
    body: () => fields.get('text'),
    sponsored: () => (item.isAd ? 'sponsored' : null),
    suggested: () => (item.isSuggested ? 'suggested' : null),
  });
  return fields;
}

function pauseMediaIn(root: ParentNode): void {
  for (const media of queryDeepAll(root, 'video, audio', OWN_ATTR)) {
    if (media instanceof HTMLMediaElement && !media.paused) {
      media.pause();
    }
  }
}

function matchesBuiltInHide(
  item: FeedItem,
  hideSponsored: boolean,
  hideSuggested: boolean,
  keywords: readonly string[],
): boolean {
  if ((hideSponsored && item.isAd === true) || (hideSuggested && item.isSuggested === true)) {
    return true;
  }
  if (keywords.length === 0) {
    return false;
  }
  const lower = readItemLowerText(item);
  return keywords.some((kw) => lower.includes(kw));
}

/**
 * Factory for site-agnostic feed filtering built on `defineCapabilityFeature`
 * (`requires: ['feed']`) + `concealPending` + shared `runFilters` +
 * reversible `applyFilterOutcome`. Powers Instagram, X.com, and future
 * feed-based adapters with both quick toggles and custom Filter Rules.
 */
export function createFeedFiltersFeature<P extends FeedFilterablePage>(
  config: SharedFeedFiltersConfig<P>,
): Feature<P> {
  const sponsoredKey = `${config.prefix}_hide_sponsored`;
  const suggestedKey = `${config.prefix}_hide_suggested`;
  const keywordsKey = `${config.prefix}_keywords`;
  const activeAttr = `data-feed-sanity-${config.prefix}-filtering`;
  const checkedAttr = `data-feed-sanity-${config.prefix}-checked`;
  const concealStyleId = `feed_sanity_${config.prefix}_conceal`;

  const optionsSpec: Record<string, OptionSpec> = {
    [sponsoredKey]: {
      section: 'Filtering',
      group: 'Quick Shields',
      title: config.sponsoredTitle,
      description: config.sponsoredDescription,
      keywords: ['ads', 'sponsored', 'promoted'],
      default: true,
    },
    [suggestedKey]: {
      section: 'Filtering',
      group: 'Quick Shields',
      title: config.suggestedTitle,
      description: config.suggestedDescription,
      keywords: ['suggested', 'recommended', 'algorithm'],
      default: true,
    },
    [keywordsKey]: {
      section: 'Filtering',
      group: 'Bulk Keyword Blocklist',
      advanced: true,
      title: 'Hide posts matching keywords',
      description:
        config.keywordsDescription ?? 'One keyword or phrase per line (case-insensitive).',
      keywords: ['mute', 'words', 'blocklist'],
      default: '',
      multiline: true,
    },
  };

  return defineCapabilityFeature<typeof optionsSpec, 'feed', P>({
    id: config.id,
    requires: ['feed'],
    options: optionsSpec,
    setup({ page, caps, options, data, scope, badge }) {
      const { feed } = caps;

      let hideSponsored = options.get(sponsoredKey) === true;
      let hideSuggested = options.get(suggestedKey) === true;
      let rawKeywords = String(options.get(keywordsKey) ?? '');
      let keywords = parseKeywords(rawKeywords);

      const { sync } = createItemFilterController<FeedItem>({
        source: feed,
        data,
        scope,
        badge,
        itemNoun: 'post',
        hasBuiltInRules: () => hideSponsored || hideSuggested || keywords.length > 0,
        shouldBuiltInHide: (item) =>
          matchesBuiltInHide(item, hideSponsored, hideSuggested, keywords),
        fallbackFields,
        onHide: pauseMediaIn,
        classifyHidden: (item) => {
          if (item.isAd === true) {
            return 'ad';
          }
          if (item.isSuggested === true) {
            return 'suggested';
          }
          return 'custom';
        },
        conceal: {
          doc: page.doc,
          ...(page.env ? { env: page.env } : {}),
          activeAttr,
          checkedAttr,
          styleId: concealStyleId,
          itemSelector: config.itemSelector,
          maxMs: 300,
        },
      });

      config.onSponsoredChange?.(page, hideSponsored, scope);
      sync();

      options.watch(sponsoredKey, (val) => {
        const next = val === true;
        if (next === hideSponsored) {
          return;
        }
        hideSponsored = next;
        config.onSponsoredChange?.(page, hideSponsored, scope);
        sync();
      });
      options.watch(suggestedKey, (val) => {
        const next = val === true;
        if (next === hideSuggested) {
          return;
        }
        hideSuggested = next;
        sync();
      });
      options.watch(keywordsKey, (val) => {
        const nextRaw = String(val ?? '');
        if (nextRaw === rawKeywords) {
          return;
        }
        rawKeywords = nextRaw;
        keywords = parseKeywords(rawKeywords);
        sync();
      });
    },
  });
}
