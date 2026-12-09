// Truth Social feed & post filtering:
// - Zero-flash 1 px Virtuoso-safe ad, GPT slot, HTML card ad, promoted post,
//   paid boost ("Sponsored Truth"), and logged-out interstitial hiding
// - Platform Quick Shields for ReTruths, quotes, and group posts
// - Unified Content Shields (photos & videos, external/internal links,
//   tag-only posts, @mention spam thresholds, emojis, minimum written words,
//   and muted words) + full custom Filter Rules

import type { OptionSpec } from '../../../core/options';
import type { Scope } from '../../../core/scope';
import type { ContentShieldHideReason } from '../../../features/shared/content-shields';
import type { ScopeExtraToggleItem } from '../../../features/shared/scope-filter-bar';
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
  createShieldPatchHandler,
  createShieldScopeTally,
  isContentShieldReason,
} from '../../../features/shared/content-shields';
import { createItemFilterController } from '../../../features/shared/item-filters';
import {
  createHiddenReasonLedger,
  createScopeFilterHost,
} from '../../../features/shared/scope-filter-bar';
import { classifyStatusContentShield, TS_POST_SHIELD_KEYS } from '../content-shields';
import { defineTruthSocialFeature } from '../feature';
import { onTruthSocialRouteChange, truthSocialPageType } from '../page';
import {
  TS_AD_ITEM_SELECTOR,
  TS_AD_SLOT,
  TS_INTERSTITIAL_AD_SELECTOR,
  TS_MESSAGES_TRIGGER_SELECTOR,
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
  ts_posts_show_filter_dock: {
    section: 'Filtering',
    group: 'Platform quick shields',
    title: 'Show floating feed filter dock',
    description:
      'Show a compact lower-right filter pill on feeds with live filtered counts, presets, and quick toggles.',
    keywords: ['dock', 'floating', 'toolbar', 'pill', 'counter'],
    default: true,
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
    let showDock = true;
    let revealAllActive = false;
    let ready = false;
    let syncController: (() => void) | undefined;

    type TsFeedBuiltInReason = 'ad' | 'retruth' | 'quote' | 'group' | ContentShieldHideReason;

    const reasonLedger = createHiddenReasonLedger<
      TruthSocialStatus,
      TsFeedBuiltInReason | 'custom'
    >({
      elementOf: (status) => status.statusElement,
    });

    const syncIfReady = (): void => {
      if (!ready || scope.disposed) {
        return;
      }
      syncAdSlots();
      syncController?.();
      dockHost.flush();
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
    let lastExtraAds = -1;

    const extraAdCount = (): number => seenVirtuosoAdIndices.size + wrapperRefCounts.size;

    const hasHideRule = (): boolean =>
      flags.hideAds ||
      flags.hideReTruths ||
      flags.hideQuotes ||
      flags.hideGroupPosts ||
      hasActiveContentShields(shieldBinding.getState()) ||
      shieldBinding.getKeywords().length > 0;

    const quickToggles: Array<{
      readonly flag: keyof PlatformShieldFlags;
      readonly item: {
        readonly id: string;
        readonly label: string;
        checked: boolean;
        readonly onToggle: () => void;
      };
    }> = (
      [
        ['ads', 'Hide ads & promoted posts', 'ts_hide_ads', 'hideAds'],
        ['retruths', 'Hide ReTruths', 'ts_hide_retruths', 'hideReTruths'],
        ['quotes', 'Hide quote posts', 'ts_hide_quotes', 'hideQuotes'],
        ['groups', 'Hide group posts in main feeds', 'ts_hide_group_posts', 'hideGroupPosts'],
      ] as const
    ).map(([id, label, optionKey, flag]) => ({
      flag,
      item: {
        id,
        label,
        checked: flags[flag],
        onToggle: () => {
          revealAllActive = false;
          void options.set(optionKey, !flags[flag]);
        },
      },
    }));
    const quickToggleItems: readonly ScopeExtraToggleItem[] = quickToggles.map((t) => t.item);
    const syncQuickToggles = (): readonly ScopeExtraToggleItem[] => {
      for (const entry of quickToggles) {
        entry.item.checked = flags[entry.flag];
      }
      return quickToggleItems;
    };

    const patchFeedShields = createShieldPatchHandler(
      shieldBinding,
      () => revealAllActive,
      () => {
        revealAllActive = false;
      },
    );

    const dockHost = createScopeFilterHost({
      doc: page.doc,
      scope,
      config: {
        mode: 'floating',
        tagPrefix: 'ts-feed',
        popoverId: 'fs-ts-feed-popover',
        nounSingular: 'post',
        nounPlural: 'posts',
        scopeTitle: 'Feed',
        dockObstacleSelector: TS_MESSAGES_TRIGGER_SELECTOR,
      },
      handlers: {
        toggleReveal: () => {
          revealAllActive = !revealAllActive;
          syncIfReady();
        },
        patchShields: patchFeedShields,
      },
      shouldMount: () => {
        // On post pages, `ts_reply_filters` owns the lower-right dock slot.
        const onFeedRoute = truthSocialPageType() !== 'post';
        const totalHidden = reasonLedger.reasons.size + extraAdCount();
        const want = showDock && onFeedRoute && (revealAllActive || totalHidden > 0);
        if (!want) {
          lastExtraAds = -1;
        }
        return want;
      },
      canSchedule: () => showDock && truthSocialPageType() !== 'post',
      getState: () => {
        const ads = extraAdCount();
        lastExtraAds = ads;
        reasonLedger.markClean();
        return {
          hiddenReasons: reasonLedger.reasons,
          bucketCounts: reasonLedger.bucketCounts,
          extraAdCount: ads,
          hasHideRule: hasHideRule(),
          revealAllActive,
          shields: shieldBinding.getState(),
          extraToggles: syncQuickToggles(),
        };
      },
    });

    const emitBadge = (): void => {
      const ads = extraAdCount();
      badge(statusBadgeCount + ads);
      if (ads !== lastExtraAds || (ads > 0 && !dockHost.isConnected())) {
        dockHost.scheduleFlush();
      }
    };

    const syncAdSlots = (): void => {
      if (flags.hideAds && !revealAllActive && !adSlotScope && !scope.disposed) {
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
      } else if ((!flags.hideAds || revealAllActive) && adSlotScope) {
        adSlotScope.dispose();
        adSlotScope = undefined;
      }
    };

    const shouldBuiltInHide = (status: TruthSocialStatus): TsFeedBuiltInReason | null => {
      if (flags.hideAds && status.isAd && truthSocialPageType() !== 'boosts') {
        return 'ad';
      }
      if (flags.hideReTruths && status.isReTruth) {
        return 'retruth';
      }
      if (flags.hideQuotes && status.isQuoted) {
        return 'quote';
      }
      if (flags.hideGroupPosts && status.isGroup && truthSocialPageType() !== 'group') {
        return 'group';
      }
      return classifyStatusContentShield(
        status,
        shieldBinding.getState(),
        shieldBinding.getKeywords(),
      );
    };

    const shieldHooks = shieldTally.controllerHooks<TruthSocialStatus, TsFeedBuiltInReason | null>(
      (result) => isContentShieldReason(result.builtInReason, true),
    );

    const { sync } = createItemFilterController<TruthSocialStatus, TsFeedBuiltInReason | null>({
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
      isPaused: () => revealAllActive,
      hasBuiltInRules: hasHideRule,
      shouldBuiltInHide,
      onEvaluated: (status, result) => {
        shieldHooks.onEvaluated(status, result);
        reasonLedger.onEvaluated(status, result);
      },
      onForgotten: (status) => {
        shieldHooks.onForgotten(status);
        reasonLedger.onForgotten(status);
      },
      onClearTally: () => {
        shieldHooks.onClearTally();
        reasonLedger.onClearTally();
      },
      onFlush: () => {
        shieldHooks.onFlush();
        if (reasonLedger.isDirty() || (reasonLedger.reasons.size > 0 && !dockHost.isConnected())) {
          dockHost.scheduleFlush();
        }
      },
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

    scope.add(
      onTruthSocialRouteChange(page.env.watcher, () => {
        lastExtraAds = -1;
        if (revealAllActive) {
          revealAllActive = false;
          queueMicrotask(() => syncIfReady());
          return;
        }
        dockHost.scheduleFlush();
      }),
    );

    const watchPlatformFlag = (
      optionKey: 'ts_hide_ads' | 'ts_hide_retruths' | 'ts_hide_quotes' | 'ts_hide_group_posts',
      flag: keyof PlatformShieldFlags,
    ): void => {
      options.watch(optionKey, (val) => {
        const next = val === true;
        if (next === flags[flag]) {
          return;
        }
        flags[flag] = next;
        syncIfReady();
      });
    };

    watchPlatformFlag('ts_hide_ads', 'hideAds');
    watchPlatformFlag('ts_hide_retruths', 'hideReTruths');
    watchPlatformFlag('ts_hide_quotes', 'hideQuotes');
    watchPlatformFlag('ts_hide_group_posts', 'hideGroupPosts');
    options.watch('ts_posts_show_filter_dock', (val) => {
      const next = val === true;
      if (next === showDock) {
        return;
      }
      showDock = next;
      if (!showDock && revealAllActive) {
        revealAllActive = false;
        syncIfReady();
        return;
      }
      if (ready && !scope.disposed) {
        dockHost.flush();
      }
    });

    ready = true;
    syncAdSlots();
    sync();
    dockHost.flush();
    shieldTally.flush();
  },
});
