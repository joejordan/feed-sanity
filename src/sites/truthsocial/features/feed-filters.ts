// Truth Social feed & post filtering:
// - Zero-flash 1 px Virtuoso-safe ad, GPT slot, HTML card ad, promoted post,
//   paid boost ("Sponsored Truth"), and logged-out interstitial hiding
// - Platform Quick Shields for ReTruths, quotes, and group posts
// - Unified Content Shields (photos & videos, external/internal links,
//   tag-only posts, @mention spam thresholds, emojis, minimum written words,
//   and muted words) + full custom Filter Rules

import type { OptionSpec } from '../../../core/options';
import type { Scope } from '../../../core/scope';
import type { ScopeHideReason } from '../../../features/shared/page-tally';
import type { QuickToggleSpec } from '../../../features/shared/quick-toggles';
import type { TruthSocialStatus } from '../statuses';
import { addStyle } from '../../../core/dom';
import { testAgeCondition } from '../../../core/filter-engine';
import { getNerdStatsRecorder } from '../../../core/nerd-stats';
import { COLLAPSE_HIDE_DECLARATIONS } from '../../../core/surface';
import { pauseMediaIn } from '../../../features/shared/apply-filter-outcome';
import {
  bindContentShieldScope,
  buildContentShieldOptionSpecs,
  createShieldPatchHandler,
  isContentShieldReason,
} from '../../../features/shared/content-shields';
import { createItemFilterController } from '../../../features/shared/item-filters';
import {
  buildQuickToggleOptionSpecs,
  createQuickToggleGroup,
} from '../../../features/shared/quick-toggles';
import { createScopeFilterHost } from '../../../features/shared/scope-filter-bar';
import { classifyStatusContentShield, TS_POST_SHIELD_KEYS } from '../content-shields';
import { defineTruthSocialFeature } from '../feature';
import { onTruthSocialRouteChange, truthSocialPageType } from '../page';
import {
  TS_AD_ITEM_SELECTOR,
  TS_AD_SLOT,
  TS_INTERSTITIAL_AD_SELECTOR,
  TS_MESSAGES_TRIGGER_SELECTOR,
  TS_NON_STATUS_AD_MARKERS,
  TS_TOP_BANNER_AD_SELECTOR,
  TS_VIRTUOSO_ITEM_SELECTOR,
  TS_VIRTUOSO_LIST_SELECTOR,
} from '../selectors';
import { filterStatusSource } from '../statuses';

const AD_HIDE_STYLE_ID = 'feed_sanity_ts_hide_ads';
const TS_HOME_TAB_SELECTOR = 'main [role="tablist"] [role="tab"]';

/**
 * True only when browsing main feeds (`Home` / `Discover`) where cross-posted
 * group posts are unwanted — never inside `/groups`, `/groups/discover`,
 * `/group/<slug>`, profiles, bookmarks, or the Home "Groups" tab.
 */
function shouldHideGroupPostsOnCurrentFeed(doc: Document): boolean {
  const kind = truthSocialPageType();
  if (kind !== 'home' && kind !== 'discover') {
    return false;
  }
  if (kind === 'home') {
    const activeTab = doc.querySelector(`${TS_HOME_TAB_SELECTOR}[aria-selected="true"]`);
    if (activeTab?.textContent?.trim().toLowerCase() === 'groups') {
      return false;
    }
  }
  return true;
}
// Collapse Virtuoso ad wrappers to 1 px instead of `display: none` so
// `react-virtuoso` never logs "Zero-sized element, this should not happen".
// Keep each non-Virtuoso marker selector top-level (no `:is(...)`) for O(1) CSS bucketing.
const NON_VIRTUOSO_AD_SELECTORS = [
  TS_TOP_BANNER_AD_SELECTOR,
  TS_INTERSTITIAL_AD_SELECTOR,
  ...TS_NON_STATUS_AD_MARKERS.map((sel) => `${sel}:not(${TS_VIRTUOSO_LIST_SELECTOR} *)`),
];
const AD_HIDE_CSS = [
  `${TS_AD_ITEM_SELECTOR} { ${COLLAPSE_HIDE_DECLARATIONS} }`,
  `${NON_VIRTUOSO_AD_SELECTORS.join(',\n')} { display: none !important; }`,
].join('\n');

const TS_AD_TOGGLE = {
  id: 'ads',
  optionKey: 'ts_hide_ads',
  group: 'Platform quick shields',
  title: 'Hide ads, sponsored posts & interstitials',
  dockLabel: 'Hide ads & promoted posts',
  description:
    'Collapse ad slots, Sponsored Truth boosts, and logged-out ad popups cleanly without breaking timeline scrolling.',
  keywords: ['ad', 'ads', 'sponsored', 'boost', 'boosted', 'promoted', 'gpt', 'interstitial'],
  default: true,
  reason: 'ad',
  statsCategory: 'ad',
  matches: (status: TruthSocialStatus) => status.isAd && truthSocialPageType() !== 'boosts',
} satisfies QuickToggleSpec<TruthSocialStatus>;

const TS_FEED_TOGGLES: readonly QuickToggleSpec<TruthSocialStatus>[] = [
  TS_AD_TOGGLE,
  {
    id: 'retruths',
    optionKey: 'ts_hide_retruths',
    group: 'Platform quick shields',
    title: 'Hide ReTruths',
    description: 'Hide posts shared via ReTruth from timelines and feeds.',
    keywords: ['retruth', 'retruths', 'reblog', 'retweet', 'repost', 'boost'],
    reason: 'retruth',
    matches: (status) => status.isReTruth,
  },
  {
    id: 'quotes',
    optionKey: 'ts_hide_quotes',
    group: 'Platform quick shields',
    title: 'Hide quote posts',
    description: 'Hide posts that embed a quoted Truth.',
    keywords: ['quote', 'quotes', 'quoted', 'repost'],
    reason: 'quote',
    matches: (status) => status.isQuoted,
  },
  {
    id: 'groups',
    optionKey: 'ts_hide_group_posts',
    group: 'Platform quick shields',
    title: 'Hide group posts in main feeds',
    description: 'Hide posts cross-posted from Groups while browsing Home or Discover.',
    keywords: ['group', 'groups', 'community'],
    reason: 'group',
    matches: (status) =>
      status.isGroup && shouldHideGroupPostsOnCurrentFeed(status.element.ownerDocument ?? document),
  },
];

const FEED_FILTER_OPTIONS: Record<string, OptionSpec> = {
  ...buildQuickToggleOptionSpecs(TS_FEED_TOGGLES),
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
    const routeChange = (listener: () => void): (() => void) =>
      onTruthSocialRouteChange(page.env.watcher, listener);

    let showDock = options.get('ts_posts_show_filter_dock') === true;

    const syncAll = (): void => {
      syncAdSlots();
      syncHomeGroupTabWatch();
      controller.sync();
      dockHost.flush();
    };

    const shieldBinding = bindContentShieldScope(options, scope, {
      keys: TS_POST_SHIELD_KEYS,
      onChange: syncAll,
    });

    const toggles = createQuickToggleGroup(options, scope, TS_FEED_TOGGLES, {
      onAfterToggle: () => controller.setPaused(false),
      onChange: () => syncAll(),
    });

    // Track Virtuoso GPT ad rows cumulatively by `data-index` on the current page
    // so scrolling past ad slots never drops the hidden count; non-Virtuoso ad slots
    // (top banners, interstitials) stay ref-counted while mounted.
    const seenVirtuosoAdIndices = new Set<string>();
    const adNodeToWrapper = new Map<Element, HTMLElement>();
    const wrapperRefCounts = new Map<HTMLElement, number>();
    let adSlotScope: Scope | undefined;

    const publishAdSlotCount = (): void => {
      controller.setAuxCount('ad-slots', seenVirtuosoAdIndices.size + wrapperRefCounts.size, 'ad');
    };

    const syncAdSlots = (): void => {
      // Keep non-status ad slots (top banner, GPT rows, interstitials) hidden
      // during automatic `runawayGuard` pauses; only manual "Show all" reveals them.
      const wantAdSlots =
        toggles.isEnabled('ts_hide_ads') && (!controller.isPaused() || controller.isGuardTripped());
      if (wantAdSlots && !adSlotScope && !scope.disposed) {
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
                  publishAdSlotCount();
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
                publishAdSlotCount();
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
                publishAdSlotCount();
              } else {
                wrapperRefCounts.set(wrapper, nextCount);
              }
            },
          }),
        );
        adSlotScope.add(
          routeChange(() => {
            if (seenVirtuosoAdIndices.size > 0) {
              seenVirtuosoAdIndices.clear();
              publishAdSlotCount();
            }
          }),
        );
        adSlotScope.add(() => {
          seenVirtuosoAdIndices.clear();
          adNodeToWrapper.clear();
          wrapperRefCounts.clear();
          publishAdSlotCount();
        });
      } else if (!wantAdSlots && adSlotScope) {
        adSlotScope.dispose();
        adSlotScope = undefined;
      }
    };

    let groupTabScope: Scope | undefined;
    const syncHomeGroupTabWatch = (): void => {
      const wantWatch = toggles.isEnabled('ts_hide_group_posts');
      if (wantWatch && !groupTabScope && !scope.disposed) {
        groupTabScope = scope.child();
        let lastAllowHide = shouldHideGroupPostsOnCurrentFeed(page.doc);
        const onTabStateChange = (): void => {
          const nextAllowHide = shouldHideGroupPostsOnCurrentFeed(page.doc);
          if (nextAllowHide === lastAllowHide) {
            return;
          }
          lastAllowHide = nextAllowHide;
          if (truthSocialPageType() === 'home') {
            controller.sync();
            dockHost.flush();
          }
        };
        groupTabScope.add(
          page.watch(
            TS_HOME_TAB_SELECTOR,
            { added: onTabStateChange, changed: onTabStateChange },
            { attributes: ['aria-selected'] },
          ),
        );
        groupTabScope.add(
          routeChange(() => {
            lastAllowHide = shouldHideGroupPostsOnCurrentFeed(page.doc);
          }),
        );
      } else if (!wantWatch && groupTabScope) {
        groupTabScope.dispose();
        groupTabScope = undefined;
      }
    };

    const controller = createItemFilterController<TruthSocialStatus, ScopeHideReason | null>({
      source: filterStatusSource(page.statuses, (status) => !status.isReply),
      data,
      scope,
      badge,
      itemNoun: 'post',
      hideMode: 'collapse',
      pierceShadow: false,
      onRouteChange: routeChange,
      onPauseChange: () => syncAdSlots(),
      runawayGuard: { doc: page.doc },
      shieldScope: {
        scopeId: 'posts',
        isShieldReason: (reason) => isContentShieldReason(reason, true),
      },
      hasBuiltInRules: () => toggles.hasActive() || shieldBinding.hasActive(),
      shouldBuiltInHide: (status, adsOnly) => {
        if (adsOnly) {
          return toggles.isEnabled('ts_hide_ads') && TS_AD_TOGGLE.matches(status) ? 'ad' : null;
        }
        return (
          toggles.match(status) ??
          classifyStatusContentShield(status, shieldBinding.getState(), shieldBinding.getKeywords())
        );
      },
      fallbackFields: (status) => status.readFields(),
      classifyHidden: (_status, result) => {
        if (result.customHidden || result.builtInReason === 'keyword') {
          return 'custom';
        }
        return (
          (result.builtInReason === null ? null : toggles.statsCategoryFor(result.builtInReason)) ??
          'other'
        );
      },
      onHide: (el) => pauseMediaIn(el, false),
      testCondition: (status) => (condition, ctx) =>
        condition.kind === 'age'
          ? testAgeCondition(condition, status.postedAt, ctx.now)
          : undefined,
    });

    const dockHost = createScopeFilterHost({
      doc: page.doc,
      scope,
      env: page.env,
      controller,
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
        patchShields: createShieldPatchHandler(shieldBinding, controller.isPaused, () =>
          controller.setPaused(false),
        ),
      },
      shouldMount: () =>
        // On post pages, `ts_reply_filters` owns the lower-right dock slot.
        showDock &&
        truthSocialPageType() !== 'post' &&
        (controller.isPaused() || controller.ledger.totalCount > 0),
      canSchedule: () => showDock && truthSocialPageType() !== 'post',
      getExtraState: () => ({
        shields: shieldBinding.getState(),
        extraToggles: toggles.dockItems(),
      }),
    });

    scope.add(routeChange(() => dockHost.scheduleFlush()));

    scope.add(
      options.watch('ts_posts_show_filter_dock', (val) => {
        const next = val === true;
        if (next === showDock) {
          return;
        }
        showDock = next;
        dockHost.flush();
      }),
    );

    syncAll();
  },
});
