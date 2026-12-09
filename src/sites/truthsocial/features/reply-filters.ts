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

import type { ContentHideReason, ContentShieldState } from '../../../core/content-signals';
import type { OptionSpec } from '../../../core/options';
import type { TruthSocialStatus } from '../statuses';
import type { ReplyBarHideReason, ReplyFilterBarController } from './reply-filter-bar';
import {
  DEFAULT_CONTENT_SHIELD_STATE,
  getContentShieldTracker,
  hasActiveContentShields,
  sameContentShieldState,
} from '../../../core/content-signals';
import { addStyle } from '../../../core/dom';
import { testAgeCondition } from '../../../core/filter-engine';
import { watchOptionScope } from '../../../core/options';
import { pauseMediaIn } from '../../../features/shared/apply-filter-outcome';
import {
  buildContentShieldOptionSpecs,
  readContentShieldKeywords,
  readContentShieldState,
  watchContentShieldOptions,
  writeContentShieldState,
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
      'Display a compact bar above post replies showing how many replies were filtered with one-click Reveal all and quick shield toggles.',
    keywords: ['bar', 'banner', 'reveal', 'toggle', 'replies', 'toolbar'],
    default: true,
  },
};

export default defineTruthSocialFeature({
  id: 'ts_reply_filters',
  options: REPLY_FILTER_OPTIONS,
  setup({ page, options, data, scope, badge }) {
    const shieldTracker = getContentShieldTracker(data);

    let matchPosts = false;
    let postShieldState: ContentShieldState = DEFAULT_CONTENT_SHIELD_STATE;
    let ownShieldState: ContentShieldState = DEFAULT_CONTENT_SHIELD_STATE;
    let keywords: string[] = [];
    let showFilterBar = true;
    let revealAllActive = false;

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

    const effectiveShields = (): ContentShieldState =>
      matchPosts ? postShieldState : ownShieldState;

    const hasHideRule = (): boolean =>
      hasActiveContentShields(effectiveShields()) || keywords.length > 0;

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

    const classifyReplyHide = (status: TruthSocialStatus): ContentHideReason | 'keyword' | null =>
      classifyStatusContentShield(status, effectiveShields(), keywords);

    let ready = false;
    let batching = false;
    const syncIfReady = (): void => {
      if (ready && !batching && !scope.disposed) {
        syncAll();
      }
    };

    /** Updates reply shields from the top bar or floating dock, detaching cleanly from `matchPosts` if needed. */
    const updateReplyShieldsFromBar = (
      patch: (current: ContentShieldState, wasRevealed: boolean) => ContentShieldState,
    ): void => {
      const wasRevealed = revealAllActive;
      const cur = effectiveShields();
      const next = patch(cur, wasRevealed);
      if (!wasRevealed && sameContentShieldState(cur, next)) {
        return;
      }
      revealAllActive = false;
      batching = true;
      try {
        const writes: Promise<void>[] = [
          writeContentShieldState(options, TS_REPLY_SHIELD_KEYS, next),
        ];
        if (matchPosts) {
          writes.push(options.set(TS_REPLIES_MATCH_POSTS_KEY, false));
        }
        void Promise.all(writes);
      } finally {
        batching = false;
      }
      syncAll();
    };

    const flushBar = (): void => {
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
          matchPosts,
          shields: effectiveShields(),
        });
      }
    };

    const scheduleBarFlush = (): void => {
      if (uiFlushQueued || (!bar && (!showFilterBar || truthSocialPageType() !== 'post'))) {
        return;
      }
      uiFlushQueued = true;
      queueMicrotask(() => {
        uiFlushQueued = false;
        flushBar();
      });
    };

    const replySource = filterStatusSource(page.statuses, (status) => status.isReply);

    const { sync } = createItemFilterController<
      TruthSocialStatus,
      ContentHideReason | 'keyword' | null
    >({
      source: replySource,
      data,
      scope,
      badge,
      itemNoun: 'reply',
      hideMode: 'collapse',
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
      classifyHidden: () => 'custom',
      onHide: pauseMediaIn,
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

    // Watch `TS_POST_SHIELD_KEYS` directly ONLY while `matchPosts` is enabled (no dependency
    // on `ts_feed_filters`, zero wasted work when `matchPosts` is off).
    watchOptionScope(options, scope, TS_REPLIES_MATCH_POSTS_KEY, (matchScope) => {
      matchPosts = true;
      postShieldState = readContentShieldState(options, TS_POST_SHIELD_KEYS);
      matchScope.add(
        watchContentShieldOptions(options, TS_POST_SHIELD_KEYS, {
          onState: (next) => {
            postShieldState = next;
            syncIfReady();
          },
        }),
      );
      matchScope.add(() => {
        matchPosts = false;
        syncIfReady();
      });
      syncIfReady();
    });

    scope.add(
      watchContentShieldOptions(options, TS_REPLY_SHIELD_KEYS, {
        onState: (next) => {
          ownShieldState = next;
          if (!matchPosts) {
            syncIfReady();
          }
        },
        onKeywords: (next) => {
          keywords = [...next];
          syncIfReady();
        },
      }),
    );

    options.watch('ts_replies_show_filter_bar', (val) => {
      showFilterBar = val === true;
      if (ready && !scope.disposed) {
        flushBar();
      }
    });

    ownShieldState = readContentShieldState(options, TS_REPLY_SHIELD_KEYS);
    keywords = readContentShieldKeywords(options, TS_REPLY_SHIELD_KEYS);
    ready = true;
    syncAll();
    emitShieldCount();
  },
});
