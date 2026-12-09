// Truth Social reply/comment spam filtering & inline thread filter bar:
// - Unified Content Shields (photos & videos, external/internal links,
//   tag-only replies, @mention spam thresholds, emojis, minimum written words,
//   and muted words — optionally mirroring Feed Posts shields directly via `options`)
// - Full Custom Filter Rules (`Keep` overrides built-in reply shields, Quick Mute works on replies)
// - Pauses media inside collapsed video replies (`pauseMediaIn`)
// - Optional inline thread filter bar showing live hidden breakdown & quick toggles
//
// Uses 1 px `collapse` hiding on Virtuoso `[data-index]` wrappers so
// `react-virtuoso` never logs zero-size warnings, and stays 100% Trusted Types safe.

import type { OptionSpec } from '../../../core/options';
import type { ContentShieldHideReason } from '../../../features/shared/content-shields';
import type { TruthSocialStatus } from '../statuses';
import { hasActiveContentShields } from '../../../core/content-signals';
import { testAgeCondition } from '../../../core/filter-engine';
import { watchOptionScope } from '../../../core/options';
import { pauseMediaIn } from '../../../features/shared/apply-filter-outcome';
import {
  bindContentShieldScope,
  buildContentShieldOptionSpecs,
  createShieldPatchHandler,
} from '../../../features/shared/content-shields';
import { createItemFilterController } from '../../../features/shared/item-filters';
import { createScopeFilterHost } from '../../../features/shared/scope-filter-bar';
import {
  classifyStatusContentShield,
  TS_POST_SHIELD_KEYS,
  TS_REPLIES_MATCH_POSTS_KEY,
  TS_REPLY_SHIELD_KEYS,
} from '../content-shields';
import { defineTruthSocialFeature } from '../feature';
import { onTruthSocialRouteChange, truthSocialPageType } from '../page';
import { TS_MESSAGES_TRIGGER_SELECTOR, TS_VIRTUOSO_LIST_SELECTOR } from '../selectors';
import { filterStatusSource } from '../statuses';

const REPLY_FILTER_OPTIONS: Record<string, OptionSpec> = {
  [TS_REPLIES_MATCH_POSTS_KEY]: {
    section: 'Filtering',
    group: 'Content shields',
    hiddenInList: true,
    title: 'Use the same shields as Feed Posts for replies',
    description:
      'Automatically mirror your Feed Posts content shields onto thread replies instead of tuning them separately.',
    keywords: ['replies', 'posts', 'mirror', 'sync', 'same', 'shields'],
    default: false,
  },
  ...buildContentShieldOptionSpecs(TS_REPLY_SHIELD_KEYS, {
    section: 'Filtering',
    group: 'Content shields',
    nounSingular: 'reply',
    nounPlural: 'replies',
  }),
  ts_replies_show_filter_bar: {
    section: 'Comments',
    group: 'Thread Reading Aids',
    title: 'Show inline thread filter bar',
    description:
      'Display a unified reply filter bar above post replies that morphs into a compact lower-right dock on scroll with presets, live counts, and shield controls.',
    keywords: ['bar', 'banner', 'reveal', 'toggle', 'replies', 'toolbar', 'dock'],
    default: true,
  },
};

export default defineTruthSocialFeature({
  id: 'ts_reply_filters',
  options: REPLY_FILTER_OPTIONS,
  setup({ page, options, data, scope, badge }) {
    const routeChange = (listener: () => void): (() => void) =>
      onTruthSocialRouteChange(page.env.watcher, listener);

    let showFilterBar = options.get('ts_replies_show_filter_bar') === true;
    let hadRepliesOnRoute = false;

    const syncAll = (): void => {
      controller.sync();
      barHost.flush();
    };

    const shieldBinding = bindContentShieldScope(options, scope, {
      keys: TS_REPLY_SHIELD_KEYS,
      matchPrimaryKey: TS_REPLIES_MATCH_POSTS_KEY,
      primaryKeys: TS_POST_SHIELD_KEYS,
      onChange: syncAll,
    });

    const replySource = filterStatusSource(page.statuses, (status) => status.isReply);

    const controller = createItemFilterController<
      TruthSocialStatus,
      ContentShieldHideReason | null
    >({
      source: replySource,
      data,
      scope,
      badge,
      itemNoun: 'reply',
      hideMode: 'collapse',
      pierceShadow: false,
      onRouteChange: routeChange,
      shieldScope: {
        scopeId: 'replies',
        isShieldReason: (reason) => reason !== 'custom',
      },
      hasBuiltInRules: () =>
        hasActiveContentShields(shieldBinding.getState()) || shieldBinding.getKeywords().length > 0,
      shouldBuiltInHide: (status) =>
        classifyStatusContentShield(status, shieldBinding.getState(), shieldBinding.getKeywords()),
      fallbackFields: (status) => status.readFields(),
      classifyHidden: (_status, result) =>
        result.customHidden || result.builtInReason === 'keyword' ? 'custom' : 'other',
      onHide: (el) => pauseMediaIn(el, false),
      testCondition: (status) => (condition, ctx) =>
        condition.kind === 'age'
          ? testAgeCondition(condition, status.postedAt, ctx.now)
          : undefined,
    });

    const barHost = createScopeFilterHost({
      doc: page.doc,
      scope,
      controller,
      config: {
        mode: 'bar-and-dock',
        tagPrefix: 'ts-reply',
        popoverId: 'fs-ts-reply-popover',
        nounSingular: 'reply',
        nounPlural: 'replies',
        scopeTitle: 'Reply',
        primaryScopeLabel: 'Feed Posts',
        dockObstacleSelector: TS_MESSAGES_TRIGGER_SELECTOR,
        mountInline: (bar) => {
          const main = page.doc.querySelector('main');
          if (!main) {
            return false;
          }
          const list = main.querySelector(TS_VIRTUOSO_LIST_SELECTOR);
          if (list?.parentElement) {
            list.before(bar);
          } else {
            main.prepend(bar);
          }
          return true;
        },
      },
      handlers: {
        patchShields: createShieldPatchHandler(shieldBinding, controller.isPaused, () =>
          controller.setPaused(false),
        ),
      },
      shouldMount: () =>
        showFilterBar &&
        truthSocialPageType() === 'post' &&
        (controller.isPaused() ||
          controller.hasActiveRules() ||
          controller.ledger.totalCount > 0 ||
          hadRepliesOnRoute),
      canSchedule: () => showFilterBar && truthSocialPageType() === 'post',
      getExtraState: () => ({
        matchPrimary: shieldBinding.isMatchingPrimary(),
        shields: shieldBinding.getState(),
      }),
    });

    // Single unified watcher for `ts_replies_show_filter_bar`: tracks post-thread
    // reply presence only while enabled and flushes/unmounts cleanly on toggle.
    watchOptionScope(options, scope, 'ts_replies_show_filter_bar', (barOptScope) => {
      showFilterBar = true;
      page.env.whileOnRoute(
        barOptScope,
        () => truthSocialPageType() === 'post',
        (routeScope) => {
          routeScope.add(
            replySource.onAdd(() => {
              const shouldFlush = !hadRepliesOnRoute || !barHost.isConnected();
              hadRepliesOnRoute = true;
              if (shouldFlush) {
                barHost.scheduleFlush();
              }
            }),
          );
          routeScope.add(() => {
            hadRepliesOnRoute = false;
            barHost.remove();
          });
        },
      );
      barOptScope.add(() => {
        showFilterBar = false;
        barHost.flush();
      });
      barHost.flush();
    });

    scope.add(
      routeChange(() => {
        hadRepliesOnRoute = false;
        barHost.remove();
        barHost.scheduleFlush();
      }),
    );

    syncAll();
  },
});
