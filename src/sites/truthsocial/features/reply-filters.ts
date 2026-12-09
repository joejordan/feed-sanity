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

import type { ContentShieldState } from '../../../core/content-signals';
import type { OptionSpec } from '../../../core/options';
import type { ContentShieldHideReason } from '../../../features/shared/content-shields';
import type { TruthSocialStatus } from '../statuses';
import type { ReplyBarHideReason, ReplyFilterBarController } from './reply-filter-bar';
import {
  getContentShieldTracker,
  hasActiveContentShields,
  sameContentShieldState,
} from '../../../core/content-signals';
import { addStyle } from '../../../core/dom';
import { testAgeCondition } from '../../../core/filter-engine';
import { watchOptionScope } from '../../../core/options';
import { pauseMediaIn } from '../../../features/shared/apply-filter-outcome';
import {
  bindContentShieldScope,
  buildContentShieldOptionSpecs,
} from '../../../features/shared/content-shields';
import { createItemFilterController } from '../../../features/shared/item-filters';
import {
  classifyStatusContentShield,
  TS_POST_SHIELD_KEYS,
  TS_REPLIES_MATCH_POSTS_KEY,
  TS_REPLY_SHIELD_KEYS,
} from '../content-shields';
import { defineTruthSocialFeature } from '../feature';
import { onTruthSocialRouteChange, truthSocialPageType } from '../page';
import { filterStatusSource } from '../statuses';
import { mountReplyFilterBar, REPLY_BAR_CSS, REPLY_BAR_STYLE_ID } from './reply-filter-bar';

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
    const shieldTracker = getContentShieldTracker(data);

    let showFilterBar = true;
    let revealAllActive = false;
    let ready = false;
    const syncIfReady = (): void => {
      if (ready && !scope.disposed) {
        syncAll();
      }
    };

    const shieldBinding = bindContentShieldScope(options, scope, {
      keys: TS_REPLY_SHIELD_KEYS,
      matchPrimaryKey: TS_REPLIES_MATCH_POSTS_KEY,
      primaryKeys: TS_POST_SHIELD_KEYS,
      onChange: syncIfReady,
    });

    const hiddenReasons = new Map<string | HTMLElement, ReplyBarHideReason>();
    let shieldHiddenCount = 0;
    let hadRepliesOnRoute = false;

    const setHiddenReason = (key: string | HTMLElement, reason: ReplyBarHideReason): void => {
      const prev = hiddenReasons.get(key);
      if (prev === reason) {
        return;
      }
      if (prev !== undefined && prev !== 'custom') {
        shieldHiddenCount--;
      }
      if (reason !== 'custom') {
        shieldHiddenCount++;
      }
      hiddenReasons.set(key, reason);
    };

    const deleteHiddenReason = (key: string | HTMLElement): void => {
      const prev = hiddenReasons.get(key);
      if (prev === undefined) {
        return;
      }
      if (prev !== 'custom') {
        shieldHiddenCount--;
      }
      hiddenReasons.delete(key);
    };

    const clearHiddenReasons = (): void => {
      hiddenReasons.clear();
      shieldHiddenCount = 0;
    };
    let barStyleStop: (() => void) | undefined;
    let bar: ReplyFilterBarController | null = null;
    let uiFlushQueued = false;

    const hasHideRule = (): boolean =>
      hasActiveContentShields(shieldBinding.getState()) || shieldBinding.getKeywords().length > 0;

    const emitShieldCount = (): void => {
      if (!scope.disposed) {
        shieldTracker.setScopeCount('replies', shieldHiddenCount);
      }
    };

    const removeBar = (): void => {
      bar?.dispose();
      bar = null;
      barStyleStop?.();
      barStyleStop = undefined;
    };

    scope.add(() => {
      clearHiddenReasons();
      hadRepliesOnRoute = false;
      removeBar();
      shieldTracker.clearScope('replies');
    });

    const classifyReplyHide = (status: TruthSocialStatus): ContentShieldHideReason | null =>
      classifyStatusContentShield(status, shieldBinding.getState(), shieldBinding.getKeywords());

    /** Updates reply shields from the top bar or floating dock, detaching cleanly from `matchPosts` if needed. */
    const updateReplyShieldsFromBar = (
      patch: (current: ContentShieldState) => ContentShieldState,
    ): void => {
      const wasRevealed = revealAllActive;
      const cur = shieldBinding.getState();
      const next = patch(cur);
      if (!wasRevealed && sameContentShieldState(cur, next)) {
        return;
      }
      revealAllActive = false;
      void shieldBinding.writeOwnState(next);
    };

    const flushBar = (): void => {
      uiFlushQueued = false;
      if (scope.disposed) {
        return;
      }
      const onPostPage = truthSocialPageType() === 'post';
      const wantBar =
        showFilterBar &&
        onPostPage &&
        (revealAllActive || hasHideRule() || hiddenReasons.size > 0 || hadRepliesOnRoute);
      if (wantBar) {
        barStyleStop ??= addStyle(REPLY_BAR_STYLE_ID, REPLY_BAR_CSS, page.doc);
      } else {
        removeBar();
        return;
      }
      if (!bar || !bar.root.isConnected) {
        bar?.dispose();
        bar = mountReplyFilterBar(page.doc, {
          toggleReveal: () => {
            revealAllActive = !revealAllActive;
            syncAll();
          },
          patchShields: updateReplyShieldsFromBar,
        });
      }
      if (bar) {
        bar.update({
          hiddenReasons,
          hasHideRule: hasHideRule(),
          revealAllActive,
          matchPosts: shieldBinding.isMatchingPrimary(),
          shields: shieldBinding.getState(),
        });
      }
    };

    const scheduleBarFlush = (): void => {
      if (uiFlushQueued || (!bar && (!showFilterBar || truthSocialPageType() !== 'post'))) {
        return;
      }
      uiFlushQueued = true;
      queueMicrotask(() => {
        if (uiFlushQueued) {
          flushBar();
        }
      });
    };

    const replySource = filterStatusSource(page.statuses, (status) => status.isReply);

    const { sync } = createItemFilterController<TruthSocialStatus, ContentShieldHideReason | null>({
      source: replySource,
      data,
      scope,
      badge,
      itemNoun: 'reply',
      hideMode: 'collapse',
      pierceShadow: false,
      hasBuiltInRules: hasHideRule,
      isPaused: () => revealAllActive,
      shouldBuiltInHide: classifyReplyHide,
      onEvaluated: (status, result) => {
        const stableId = !result.ephemeral && status.id ? status.id : null;
        const key: string | HTMLElement = stableId ?? status.statusElement;
        if (stableId !== null) {
          deleteHiddenReason(status.statusElement);
        }
        if (result.customHidden) {
          setHiddenReason(key, 'custom');
        } else if (result.builtInReason === null) {
          if (!status.pending || stableId === null) {
            deleteHiddenReason(key);
          }
        } else {
          setHiddenReason(key, result.builtInReason);
        }
      },
      onForgotten: (status) => {
        deleteHiddenReason(status.statusElement);
      },
      onClearTally: clearHiddenReasons,
      onFlush: () => {
        emitShieldCount();
        scheduleBarFlush();
      },
      fallbackFields: (status) => status.readFields(),
      classifyHidden: (_status, result) =>
        result.customHidden || result.builtInReason === 'keyword' ? 'custom' : 'other',
      onHide: (el) => pauseMediaIn(el, false),
      testCondition: (status) => (condition, ctx) =>
        condition.kind === 'age'
          ? testAgeCondition(condition, status.postedAt, ctx.now)
          : undefined,
    });

    const syncAll = (): void => {
      sync();
      flushBar();
    };

    // Only track post-thread reply presence when the inline filter bar is enabled, so
    // turning off both reply rules and the bar leaves zero active status-list observers.
    watchOptionScope(options, scope, 'ts_replies_show_filter_bar', (barOptScope) => {
      page.env.whileOnRoute(
        barOptScope,
        () => truthSocialPageType() === 'post',
        (routeScope) => {
          routeScope.add(
            replySource.onAdd(() => {
              const shouldFlush = !hadRepliesOnRoute || !bar?.root.isConnected;
              hadRepliesOnRoute = true;
              if (shouldFlush) {
                scheduleBarFlush();
              }
            }),
          );
          routeScope.add(() => {
            hadRepliesOnRoute = false;
            removeBar();
          });
        },
      );
    });

    scope.add(
      onTruthSocialRouteChange(page.env.watcher, () => {
        hadRepliesOnRoute = false;
        removeBar();
        const wasRevealed = revealAllActive;
        revealAllActive = false;
        if (wasRevealed) {
          queueMicrotask(() => {
            if (!scope.disposed) {
              syncAll();
            }
          });
          return;
        }
        scheduleBarFlush();
      }),
    );

    options.watch('ts_replies_show_filter_bar', (val) => {
      showFilterBar = val === true;
      if (ready && !scope.disposed) {
        flushBar();
      }
    });

    ready = true;
    syncAll();
    emitShieldCount();
  },
});
