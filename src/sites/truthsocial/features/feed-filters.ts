// Truth Social feed & post filtering:
// - Zero-flash 1 px Virtuoso-safe ad, GPT slot, HTML card ad, promoted post,
//   paid boost ("Sponsored Truth"), and logged-out interstitial hiding
// - Platform Quick Shields for ReTruths, quotes, and group posts
// - Unified Content Shields (photos & videos, external/internal links,
//   tag-only posts, @mention spam thresholds, emojis, minimum written words,
//   and muted words) + full custom Filter Rules

import type { OptionSpec } from '../../../core/options';
import type { Scope } from '../../../core/scope';
import type { TruthSocialStatus } from '../statuses';
import { hasActiveContentShields } from '../../../core/content-signals';
import { addStyle } from '../../../core/dom';
import { testAgeCondition } from '../../../core/filter-engine';
import { getNerdStatsRecorder } from '../../../core/nerd-stats';
import { COLLAPSE_HIDE_DECLARATIONS } from '../../../core/surface';
import { pauseMediaIn } from '../../../features/shared/apply-filter-outcome';
import {
  bindContentShieldScope,
  buildContentShieldOptionSpecs,
  createShieldScopeTally,
} from '../../../features/shared/content-shields';
import { createItemFilterController } from '../../../features/shared/item-filters';
import { classifyStatusContentShield, TS_POST_SHIELD_KEYS } from '../content-shields';
import { defineTruthSocialFeature } from '../feature';
import { onTruthSocialRouteChange, truthSocialPageType } from '../page';
import {
  TS_AD_ITEM_SELECTOR,
  TS_AD_SLOT,
  TS_INTERSTITIAL_AD_SELECTOR,
  TS_TOP_BANNER_AD_SELECTOR,
  TS_VIRTUOSO_ITEM_SELECTOR,
} from '../selectors';
import { filterStatusSource } from '../statuses';

const AD_HIDE_STYLE_ID = 'feed_sanity_ts_hide_ads';
// Collapse Virtuoso ad wrappers to 1 px instead of `display: none` so
// `react-virtuoso` never logs "Zero-sized element, this should not happen".
const AD_HIDE_CSS = [
  `${TS_AD_ITEM_SELECTOR} { ${COLLAPSE_HIDE_DECLARATIONS} }`,
  `${TS_TOP_BANNER_AD_SELECTOR}, ${TS_INTERSTITIAL_AD_SELECTOR} { display: none !important; }`,
].join('\n');

interface PlatformShieldFlags {
  hideAds: boolean;
  hideReTruths: boolean;
  hideQuotes: boolean;
  hideGroupPosts: boolean;
}

const FEED_FILTER_OPTIONS: Record<string, OptionSpec> = {
  ts_hide_ads: {
    section: 'Filtering',
    group: 'Platform quick shields',
    title: 'Hide ads, sponsored posts & interstitials',
    description:
      'Collapse ad slots, Sponsored Truth boosts, and logged-out ad popups cleanly without breaking timeline scrolling.',
    keywords: ['ad', 'ads', 'sponsored', 'boost', 'boosted', 'promoted', 'gpt', 'interstitial'],
    default: true,
  },
  ts_hide_retruths: {
    section: 'Filtering',
    group: 'Platform quick shields',
    title: 'Hide ReTruths',
    description: 'Hide posts shared via ReTruth from timelines and feeds.',
    keywords: ['retruth', 'retruths', 'reblog', 'retweet', 'repost', 'boost'],
    default: false,
  },
  ts_hide_quotes: {
    section: 'Filtering',
    group: 'Platform quick shields',
    title: 'Hide quote posts',
    description: 'Hide posts that embed a quoted Truth.',
    keywords: ['quote', 'quotes', 'quoted', 'repost'],
    default: false,
  },
  ts_hide_group_posts: {
    section: 'Filtering',
    group: 'Platform quick shields',
    title: 'Hide group posts in main feeds',
    description: 'Hide posts cross-posted from Groups while browsing Home or Discover.',
    keywords: ['group', 'groups', 'community'],
    default: false,
  },
  ...buildContentShieldOptionSpecs(TS_POST_SHIELD_KEYS, {
    section: 'Filtering',
    group: 'Content shields',
    nounSingular: 'post',
    nounPlural: 'posts',
  }),
};

export default defineTruthSocialFeature({
  id: 'ts_feed_filters',
  options: FEED_FILTER_OPTIONS,
  setup({ page, options, data, scope, badge }) {
    const statsRecorder = getNerdStatsRecorder(data);
    const shieldTally = createShieldScopeTally(data, scope, 'posts');

    const flags: PlatformShieldFlags = {
      hideAds: true,
      hideReTruths: false,
      hideQuotes: false,
      hideGroupPosts: false,
    };
    let ready = false;
    let syncController: (() => void) | undefined;
    const syncIfReady = (updateAds = false): void => {
      if (!ready || scope.disposed) {
        return;
      }
      if (updateAds) {
        syncAdSlots();
      }
      syncController?.();
    };

    const shieldBinding = bindContentShieldScope(options, scope, {
      keys: TS_POST_SHIELD_KEYS,
      onChange: () => syncIfReady(),
    });

    let statusBadgeCount = 0;
    // Track Virtuoso GPT ad rows cumulatively by `data-index` on the current page
    // so scrolling past ad slots never drops the hidden count; non-Virtuoso ad slots
    // (top banners, interstitials) stay ref-counted while mounted.
    const seenVirtuosoAdIndices = new Set<string>();
    const adNodeToWrapper = new Map<Element, HTMLElement>();
    const wrapperRefCounts = new Map<HTMLElement, number>();
    let adSlotScope: Scope | undefined;

    const emitBadge = (): void => {
      badge(statusBadgeCount + seenVirtuosoAdIndices.size + wrapperRefCounts.size);
    };

    const syncAdSlots = (): void => {
      if (flags.hideAds && !adSlotScope && !scope.disposed) {
        adSlotScope = scope.child();
        adSlotScope.add(addStyle(AD_HIDE_STYLE_ID, AD_HIDE_CSS, page.doc));
        adSlotScope.add(
          page.watch(page.locate(TS_AD_SLOT), {
            added: (el) => {
              if (adNodeToWrapper.has(el)) {
                return;
              }
              const virtuosoItem = el.closest<HTMLElement>(TS_VIRTUOSO_ITEM_SELECTOR);
              const virtuosoIndex = virtuosoItem?.getAttribute('data-index');
              if (virtuosoItem && virtuosoIndex) {
                if (!seenVirtuosoAdIndices.has(virtuosoIndex)) {
                  seenVirtuosoAdIndices.add(virtuosoIndex);
                  statsRecorder.recordHidden(virtuosoItem, 'ad');
                  emitBadge();
                }
                return;
              }
              const interstitialModal = virtuosoItem
                ? null
                : el.closest<HTMLElement>(TS_INTERSTITIAL_AD_SELECTOR);
              const wrapper =
                virtuosoItem ?? interstitialModal ?? (el instanceof HTMLElement ? el : null);
              if (!wrapper) {
                return;
              }
              if (interstitialModal) {
                interstitialModal
                  .querySelector<HTMLButtonElement>('[data-testid="close-modal"]')
                  ?.click();
              }
              adNodeToWrapper.set(el, wrapper);
              const prevCount = wrapperRefCounts.get(wrapper) ?? 0;
              wrapperRefCounts.set(wrapper, prevCount + 1);
              if (prevCount === 0) {
                statsRecorder.recordHidden(wrapper, 'ad');
                emitBadge();
              }
            },
            removed: (el) => {
              const wrapper = adNodeToWrapper.get(el);
              if (!wrapper) {
                return;
              }
              adNodeToWrapper.delete(el);
              const nextCount = (wrapperRefCounts.get(wrapper) ?? 1) - 1;
              if (nextCount <= 0) {
                wrapperRefCounts.delete(wrapper);
                emitBadge();
              } else {
                wrapperRefCounts.set(wrapper, nextCount);
              }
            },
          }),
        );
        adSlotScope.add(
          onTruthSocialRouteChange(page.env.watcher, () => {
            if (seenVirtuosoAdIndices.size > 0) {
              seenVirtuosoAdIndices.clear();
              emitBadge();
            }
          }),
        );
        adSlotScope.add(() => {
          seenVirtuosoAdIndices.clear();
          adNodeToWrapper.clear();
          wrapperRefCounts.clear();
          emitBadge();
        });
      } else if (!flags.hideAds && adSlotScope) {
        adSlotScope.dispose();
        adSlotScope = undefined;
      }
    };

    const shouldBuiltInHide = (
      status: TruthSocialStatus,
    ): 'ad' | 'platform' | 'shield' | 'keyword' | null => {
      if (flags.hideAds && status.isAd && truthSocialPageType() !== 'boosts') {
        return 'ad';
      }
      if (
        (flags.hideReTruths && status.isReTruth) ||
        (flags.hideQuotes && status.isQuoted) ||
        (flags.hideGroupPosts && status.isGroup && truthSocialPageType() !== 'group')
      ) {
        return 'platform';
      }
      const shieldReason = classifyStatusContentShield(
        status,
        shieldBinding.getState(),
        shieldBinding.getKeywords(),
      );
      if (shieldReason === null) {
        return null;
      }
      return shieldReason === 'keyword' ? 'keyword' : 'shield';
    };

    const { sync } = createItemFilterController<
      TruthSocialStatus,
      'ad' | 'platform' | 'shield' | 'keyword' | null
    >({
      source: filterStatusSource(page.statuses, (status) => !status.isReply),
      data,
      scope,
      badge: (count) => {
        statusBadgeCount = count;
        emitBadge();
      },
      itemNoun: 'post',
      hideMode: 'collapse',
      pierceShadow: false,
      hasBuiltInRules: () =>
        flags.hideAds ||
        flags.hideReTruths ||
        flags.hideQuotes ||
        flags.hideGroupPosts ||
        hasActiveContentShields(shieldBinding.getState()) ||
        shieldBinding.getKeywords().length > 0,
      shouldBuiltInHide,
      ...shieldTally.controllerHooks(
        (result) => result.builtInReason === 'shield' || result.builtInReason === 'keyword',
      ),
      fallbackFields: (status) => status.readFields(),
      classifyHidden: (_status, result) => {
        if (result.customHidden || result.builtInReason === 'keyword') {
          return 'custom';
        }
        if (result.builtInReason === 'ad') {
          return 'ad';
        }
        return 'other';
      },
      onHide: (el) => pauseMediaIn(el, false),
      testCondition: (status) => (condition, ctx) =>
        condition.kind === 'age'
          ? testAgeCondition(condition, status.postedAt, ctx.now)
          : undefined,
    });

    syncController = sync;

    const watchPlatformFlag = (
      optionKey: 'ts_hide_ads' | 'ts_hide_retruths' | 'ts_hide_quotes' | 'ts_hide_group_posts',
      flag: keyof PlatformShieldFlags,
      updateAds = false,
    ): void => {
      options.watch(optionKey, (val) => {
        flags[flag] = val === true;
        syncIfReady(updateAds);
      });
    };

    watchPlatformFlag('ts_hide_ads', 'hideAds', true);
    watchPlatformFlag('ts_hide_retruths', 'hideReTruths');
    watchPlatformFlag('ts_hide_quotes', 'hideQuotes');
    watchPlatformFlag('ts_hide_group_posts', 'hideGroupPosts');

    ready = true;
    syncAdSlots();
    sync();
    emitBadge();
    shieldTally.flush();
  },
});
