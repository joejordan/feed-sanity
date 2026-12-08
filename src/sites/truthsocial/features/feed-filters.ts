// Truth Social feed & post filtering:
// - Zero-flash 1 px Virtuoso-safe ad, GPT slot, HTML card ad, promoted post,
//   paid boost ("Sponsored Truth"), and logged-out interstitial hiding
// - Platform Quick Shields for ReTruths, quotes, and group posts
// - Unified Content Shields (photos & videos, external/internal links,
//   tag-only posts, @mention spam thresholds, emojis, minimum written words,
//   and muted words) + full custom Filter Rules

import type { ContentShieldState } from '../../../core/content-signals';
import type { OptionSpec } from '../../../core/options';
import type { Scope } from '../../../core/scope';
import type { ItemFilterSource } from '../../../features/shared/item-filters';
import type { TruthSocialPage } from '../feature';
import type { TruthSocialStatus } from '../statuses';
import {
  DEFAULT_CONTENT_SHIELD_STATE,
  evaluateContentShields,
  getContentShieldTracker,
  hasActiveContentShields,
} from '../../../core/content-signals';
import { addStyle } from '../../../core/dom';
import { testAgeCondition } from '../../../core/filter-engine';
import { getNerdStatsRecorder } from '../../../core/nerd-stats';
import { COLLAPSE_HIDE_DECLARATIONS } from '../../../core/surface';
import { parseKeywords, pauseMediaIn } from '../../../features/shared/apply-filter-outcome';
import {
  buildContentShieldOptionSpecs,
  readContentShieldState,
  watchContentShieldOptions,
} from '../../../features/shared/content-shields';
import { createItemFilterController } from '../../../features/shared/item-filters';
import { TS_POST_SHIELD_KEYS } from '../content-shields';
import { defineTruthSocialFeature } from '../feature';
import { truthSocialPageType } from '../page';
import {
  TS_AD_ITEM_SELECTOR,
  TS_AD_SLOT,
  TS_INTERSTITIAL_AD_SELECTOR,
  TS_TOP_BANNER_AD_SELECTOR,
  TS_VIRTUOSO_ITEM_SELECTOR,
} from '../selectors';

const AD_HIDE_STYLE_ID = 'feed_sanity_ts_hide_ads';
// Collapse Virtuoso ad wrappers to 1 px instead of `display: none` so
// `react-virtuoso` never logs "Zero-sized element, this should not happen".
const AD_HIDE_CSS = `
${TS_AD_ITEM_SELECTOR} { ${COLLAPSE_HIDE_DECLARATIONS} }
${TS_TOP_BANNER_AD_SELECTOR},
${TS_INTERSTITIAL_AD_SELECTOR} {
  display: none !important;
}
`.trim();

/**
 * Filters `TruthSocialStatus` stream to feed/timeline posts (replies are owned by
 * `ts_reply_filters`) while handling Virtuoso DOM recycling when a tracked node
 * transitions between post and reply kinds.
 */
function createFeedPostSource(
  statuses: TruthSocialPage['statuses'],
): ItemFilterSource<TruthSocialStatus> {
  const activePosts = new Map<HTMLElement, TruthSocialStatus>();
  let addListener: ((status: TruthSocialStatus) => void) | undefined;
  let removeListener: ((status: TruthSocialStatus) => void) | undefined;

  return {
    onAdd(listener) {
      addListener = listener;
      const stop = statuses.onAdd((status) => {
        if (!status.isReply) {
          activePosts.set(status.statusElement, status);
          listener(status);
        }
      });
      return () => {
        addListener = undefined;
        activePosts.clear();
        stop();
      };
    },
    onUpdate(listener) {
      return statuses.onUpdate((status) => {
        const prev = activePosts.get(status.statusElement);
        if (status.isReply) {
          if (prev) {
            activePosts.delete(status.statusElement);
            removeListener?.(prev);
          }
          return;
        }
        if (prev && prev.element !== status.element) {
          activePosts.delete(status.statusElement);
          removeListener?.(prev);
          activePosts.set(status.statusElement, status);
          addListener?.(status);
          return;
        }
        activePosts.set(status.statusElement, status);
        if (prev) {
          listener(status);
        } else {
          addListener?.(status);
        }
      });
    },
    onRemove(listener) {
      removeListener = listener;
      const stop = statuses.onRemove((status) => {
        const prev = activePosts.get(status.statusElement);
        if (prev) {
          activePosts.delete(status.statusElement);
          listener(prev);
        }
      });
      return () => {
        removeListener = undefined;
        stop();
      };
    },
    onReset: (listener) =>
      statuses.onReset(() => {
        for (const [el, status] of [...activePosts]) {
          if (!el.isConnected) {
            activePosts.delete(el);
            removeListener?.(status);
          }
        }
        listener();
      }),
  };
}

interface PlatformShieldFlags {
  hideAds: boolean;
  hideReTruths: boolean;
  hideQuotes: boolean;
  hideGroupPosts: boolean;
}

const POST_SHIELD_OPTIONS: Record<string, OptionSpec> = {
  ts_hide_ads: {
    section: 'Filtering',
    group: 'Quick Shields',
    title: 'Hide ads, boosts & interstitials',
    description:
      'Hide Google ad slots, sponsored cards, promoted posts, paid Boosted Truths, and logged-out ad modals.',
    keywords: ['ads', 'sponsored', 'boost', 'boosted', 'promoted', 'gpt', 'interstitial'],
    default: true,
  },
  ts_hide_retruths: {
    section: 'Filtering',
    group: 'Quick Shields',
    title: 'Hide ReTruths',
    description: 'Hide reposted (ReTruthed) posts from timelines.',
    keywords: ['retruth', 'repost', 'retweet', 'reblog'],
    default: false,
  },
  ts_hide_quotes: {
    section: 'Filtering',
    group: 'Quick Shields',
    title: 'Hide quote-Truths',
    description: 'Hide posts that embed a quoted post.',
    keywords: ['quote', 'quoted', 'repost'],
    default: false,
  },
  ts_hide_group_posts: {
    section: 'Filtering',
    group: 'Quick Shields',
    title: 'Hide group posts in feeds',
    description:
      'Hide posts from Groups on your Home feed and timelines (kept visible inside /group/ pages).',
    keywords: ['group', 'groups', 'communities'],
    default: false,
  },
  ...buildContentShieldOptionSpecs(TS_POST_SHIELD_KEYS, {
    section: 'Filtering',
    group: 'Content Shields',
    nounSingular: 'post',
    nounPlural: 'posts',
  }),
};

export default defineTruthSocialFeature({
  id: 'ts_feed_filters',
  options: POST_SHIELD_OPTIONS,
  setup({ page, options, data, scope, badge }) {
    const statsRecorder = getNerdStatsRecorder(data);
    const shieldTracker = getContentShieldTracker(data);

    const flags: PlatformShieldFlags = {
      hideAds: false,
      hideReTruths: false,
      hideQuotes: false,
      hideGroupPosts: false,
    };
    let shieldState: ContentShieldState = DEFAULT_CONTENT_SHIELD_STATE;
    let keywords: string[] = [];

    let statusBadgeCount = 0;
    // Map each ad marker element to its Virtuoso/modal wrapper with ref-counting so
    // recycled `[data-index]` wrappers evict cleanly when their inner ad slot unmounts.
    const adNodeToWrapper = new Map<Element, HTMLElement>();
    const wrapperRefCounts = new Map<HTMLElement, number>();
    let adSlotScope: Scope | undefined;

    const emitBadge = (): void => {
      const total = statusBadgeCount + wrapperRefCounts.size;
      badge(total);
      if (!scope.disposed) {
        shieldTracker.setScopeCount('posts', total);
      }
    };

    scope.add(() => shieldTracker.clearScope('posts'));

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
        adSlotScope.add(() => {
          adNodeToWrapper.clear();
          wrapperRefCounts.clear();
          emitBadge();
        });
      } else if (!flags.hideAds && adSlotScope) {
        adSlotScope.dispose();
        adSlotScope = undefined;
      }
    };

    const shouldBuiltInHide = (status: TruthSocialStatus): boolean => {
      if (flags.hideAds && status.isAd && truthSocialPageType() !== 'boosts') {
        return true;
      }
      if (flags.hideReTruths && status.isReTruth) {
        return true;
      }
      if (flags.hideQuotes && status.isQuoted) {
        return true;
      }
      if (flags.hideGroupPosts && status.isGroup && truthSocialPageType() !== 'group') {
        return true;
      }
      if (evaluateContentShields(status.signals, shieldState) !== null) {
        return true;
      }
      if (keywords.length === 0) {
        return false;
      }
      const lower = status.readLowerText();
      return keywords.some((word) => lower.includes(word));
    };

    const { sync } = createItemFilterController<TruthSocialStatus>({
      source: createFeedPostSource(page.statuses),
      data,
      scope,
      badge: (count) => {
        statusBadgeCount = count;
        emitBadge();
      },
      itemNoun: 'post',
      hideMode: 'collapse',
      hasBuiltInRules: () =>
        flags.hideAds ||
        flags.hideReTruths ||
        flags.hideQuotes ||
        flags.hideGroupPosts ||
        hasActiveContentShields(shieldState) ||
        keywords.length > 0,
      shouldBuiltInHide,
      fallbackFields: (status) => status.readFields(),
      classifyHidden: (status) => (status.isAd ? 'ad' : 'custom'),
      onHide: pauseMediaIn,
      testCondition: (status) => {
        const { postedAt } = status;
        if (!postedAt) {
          return;
        }
        return (condition, ctx) =>
          condition.kind === 'age' ? testAgeCondition(condition, postedAt, ctx.now) : undefined;
      },
    });

    let ready = false;
    const syncIfReady = (updateAds = false): void => {
      if (!ready) {
        return;
      }
      if (updateAds) {
        syncAdSlots();
      }
      sync();
    };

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

    scope.add(
      watchContentShieldOptions(options, TS_POST_SHIELD_KEYS, {
        onState: (next) => {
          shieldState = next;
          shieldTracker.setScopeState('posts', next);
          syncIfReady();
        },
        onKeywords: (next) => {
          keywords = [...next];
          syncIfReady();
        },
      }),
    );

    shieldState = readContentShieldState(options, TS_POST_SHIELD_KEYS);
    keywords = parseKeywords(String(options.get(TS_POST_SHIELD_KEYS.keywords ?? '') ?? ''));
    shieldTracker.setScopeState('posts', shieldState);
    ready = true;
    syncAdSlots();
    sync();
    emitBadge();
  },
});
