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
import {
  DEFAULT_CONTENT_SHIELD_STATE,
  getContentShieldTracker,
  hasActiveContentShields,
} from '../../../core/content-signals';
import { addStyle } from '../../../core/dom';
import { testAgeCondition } from '../../../core/filter-engine';
import { watchOptionScope } from '../../../core/options';
import { OWN_ATTR } from '../../../core/surface';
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
import { truthSocialPageType } from '../page';
import { filterStatusSource } from '../statuses';

const REPLY_BAR_STYLE_ID = 'feed_sanity_ts_reply_bar';
const REPLY_BAR_CSS = `
.fs-ts-reply-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  margin: 4px 0 8px;
  border: 1px solid var(--fs-host-border, rgba(128, 128, 160, 0.28));
  border-radius: 12px;
  background: var(--fs-host-surface, rgba(128, 128, 160, 0.08));
  color: var(--fs-host-text, inherit);
  font-size: 12.5px;
  line-height: 1.35;
}
.fs-ts-reply-bar-stats {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
}
.fs-ts-reply-bar-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.fs-ts-reply-pill {
  appearance: none;
  border: 1px solid var(--fs-host-border, rgba(128, 128, 160, 0.34));
  border-radius: 999px;
  padding: 3px 10px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}
.fs-ts-reply-pill:hover {
  border-color: var(--fs-host-accent, #5448ee);
}
.fs-ts-reply-pill[aria-pressed="true"] {
  background: var(--fs-host-accent, #5448ee);
  border-color: var(--fs-host-accent, #5448ee);
  color: var(--fs-host-accent-text, #ffffff);
}
`.trim();

type HideReason = ContentHideReason | 'keyword' | 'custom';

interface ReplyFilterBar {
  readonly root: HTMLDivElement;
  readonly stats: HTMLSpanElement;
  readonly pillNoMediaOnly: HTMLButtonElement;
  readonly pillTextOnly: HTMLButtonElement;
  readonly pillNoTagSpam: HTMLButtonElement;
  readonly pillNoLinks: HTMLButtonElement;
  readonly pillReveal: HTMLButtonElement;
}

function mountReplyFilterBar(
  doc: Document,
  handlers: {
    readonly toggleMediaOnly: () => void;
    readonly toggleTextOnly: () => void;
    readonly toggleTagSpam: () => void;
    readonly toggleLinks: () => void;
    readonly toggleReveal: () => void;
  },
): ReplyFilterBar | null {
  const main = doc.querySelector('main');
  if (!main) {
    return null;
  }
  const root = doc.createElement('div');
  root.className = 'fs-ts-reply-bar';
  root.setAttribute(OWN_ATTR, 'ts-reply-bar');
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Feed Sanity reply filters');

  const stats = doc.createElement('span');
  stats.className = 'fs-ts-reply-bar-stats';

  const pills = doc.createElement('div');
  pills.className = 'fs-ts-reply-bar-pills';

  const makePill = (label: string, onClick: () => void): HTMLButtonElement => {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'fs-ts-reply-pill';
    btn.setAttribute(OWN_ATTR, 'ts-reply-pill');
    btn.setAttribute('aria-pressed', 'false');
    btn.textContent = label;
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return btn;
  };

  const pillNoMediaOnly = makePill('No media-only', handlers.toggleMediaOnly);
  const pillTextOnly = makePill('Text only', handlers.toggleTextOnly);
  const pillNoTagSpam = makePill('No tag spam', handlers.toggleTagSpam);
  const pillNoLinks = makePill('No links', handlers.toggleLinks);
  const pillReveal = makePill('Reveal all', handlers.toggleReveal);

  pills.append(pillNoMediaOnly, pillTextOnly, pillNoTagSpam, pillNoLinks, pillReveal);
  root.append(stats, pills);

  const list = main.querySelector('[data-testid="virtuoso-item-list"]');
  if (list?.parentElement) {
    list.before(root);
  } else {
    main.prepend(root);
  }

  return {
    root,
    stats,
    pillNoMediaOnly,
    pillTextOnly,
    pillNoTagSpam,
    pillNoLinks,
    pillReveal,
  };
}

function updateReplyFilterBar(
  bar: ReplyFilterBar,
  state: {
    readonly hiddenReasons: ReadonlyMap<string | HTMLElement, HideReason>;
    readonly hasHideRule: boolean;
    readonly revealAllActive: boolean;
    readonly shields: ContentShieldState;
  },
): void {
  const counts = { media: 0, tags: 0, links: 0, emoji: 0, other: 0 };
  for (const reason of state.hiddenReasons.values()) {
    if (reason === 'media-only' || reason === 'media') {
      counts.media++;
    } else if (reason === 'tag-only' || reason === 'mention-spam') {
      counts.tags++;
    } else if (reason === 'external-link' || reason === 'internal-link') {
      counts.links++;
    } else if (reason === 'emoji-only' || reason === 'emoji-spam') {
      counts.emoji++;
    } else {
      counts.other++;
    }
  }
  const total = state.hiddenReasons.size;
  if (state.revealAllActive) {
    bar.stats.textContent = 'Reply shields paused (showing all replies)';
  } else if (total > 0) {
    const parts: string[] = [];
    if (counts.media > 0) {
      parts.push(`${counts.media} media`);
    }
    if (counts.tags > 0) {
      parts.push(`${counts.tags} tags`);
    }
    if (counts.links > 0) {
      parts.push(`${counts.links} links`);
    }
    if (counts.emoji > 0) {
      parts.push(`${counts.emoji} emoji`);
    }
    if (counts.other > 0) {
      parts.push(`${counts.other} other`);
    }
    const noun = total === 1 ? 'reply' : 'replies';
    bar.stats.textContent = `Filtered ${total} ${noun} (${parts.join(' · ')})`;
  } else if (state.hasHideRule) {
    bar.stats.textContent = 'Reply shields active (0 hidden)';
  } else {
    bar.stats.textContent = 'Reply shields';
  }

  const active = !state.revealAllActive;
  bar.pillNoMediaOnly.setAttribute(
    'aria-pressed',
    active && state.shields.mediaMode === 'media-only' ? 'true' : 'false',
  );
  bar.pillTextOnly.setAttribute(
    'aria-pressed',
    active && state.shields.mediaMode === 'all' ? 'true' : 'false',
  );
  bar.pillNoTagSpam.setAttribute(
    'aria-pressed',
    active && (state.shields.hideTagOnly || state.shields.limitMentions) ? 'true' : 'false',
  );
  bar.pillNoLinks.setAttribute(
    'aria-pressed',
    active && state.shields.linkMode !== 'allow' ? 'true' : 'false',
  );
  bar.pillReveal.hidden = !state.revealAllActive && total === 0;
  bar.pillReveal.setAttribute('aria-pressed', state.revealAllActive ? 'true' : 'false');
  bar.pillReveal.textContent = state.revealAllActive ? 'Re-hide filtered' : 'Reveal all';
}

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
    let lastRoutePath = location.pathname;

    const hiddenReasons = new Map<string | HTMLElement, HideReason>();
    let shieldHiddenCount = 0;
    const seenReplies = new Set<HTMLElement>();

    const setHiddenReason = (key: string | HTMLElement, reason: HideReason): void => {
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
    let bar: ReplyFilterBar | null = null;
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
      bar?.root.remove();
      bar = null;
      barStyleStop?.();
      barStyleStop = undefined;
    };

    scope.add(() => {
      clearHiddenReasons();
      seenReplies.clear();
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

    /** Updates reply shields from an inline thread bar pill, detaching cleanly from `matchPosts` if needed. */
    const updateReplyShieldsFromBar = (
      patch: (current: ContentShieldState, wasRevealed: boolean) => ContentShieldState,
    ): void => {
      const wasRevealed = revealAllActive;
      revealAllActive = false;
      const next = patch(effectiveShields(), wasRevealed);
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
        (revealAllActive || hasHideRule() || hiddenReasons.size > 0 || seenReplies.size > 0);
      if (wantBar) {
        barStyleStop ??= addStyle(REPLY_BAR_STYLE_ID, REPLY_BAR_CSS, page.doc);
      } else {
        removeBar();
        return;
      }
      if (!bar || !bar.root.isConnected) {
        bar = mountReplyFilterBar(page.doc, {
          toggleMediaOnly: () => {
            updateReplyShieldsFromBar((cur, wasRevealed) => ({
              ...cur,
              mediaMode: !wasRevealed && cur.mediaMode === 'media-only' ? 'allow' : 'media-only',
            }));
          },
          toggleTextOnly: () => {
            updateReplyShieldsFromBar((cur, wasRevealed) => ({
              ...cur,
              mediaMode: !wasRevealed && cur.mediaMode === 'all' ? 'allow' : 'all',
            }));
          },
          toggleTagSpam: () => {
            updateReplyShieldsFromBar((cur, wasRevealed) => {
              const turnOn = wasRevealed || !(cur.hideTagOnly || cur.limitMentions);
              return { ...cur, hideTagOnly: turnOn, limitMentions: turnOn };
            });
          },
          toggleLinks: () => {
            updateReplyShieldsFromBar((cur, wasRevealed) => ({
              ...cur,
              linkMode: wasRevealed || cur.linkMode === 'allow' ? 'all' : 'allow',
            }));
          },
          toggleReveal: () => {
            revealAllActive = !revealAllActive;
            syncAll();
          },
        });
      }
      if (bar) {
        updateReplyFilterBar(bar, {
          hiddenReasons,
          hasHideRule: hasHideRule(),
          revealAllActive,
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
          deleteHiddenReason(key);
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
            replySource.onAdd((status) => {
              seenReplies.add(status.statusElement);
              scheduleBarFlush();
            }),
          );
          routeScope.add(
            replySource.onRemove((status) => {
              seenReplies.delete(status.statusElement);
              scheduleBarFlush();
            }),
          );
          routeScope.add(() => {
            seenReplies.clear();
            removeBar();
          });
        },
      );
    });

    scope.add(
      page.env.watcher.onUrlChange(() => {
        if (location.pathname !== lastRoutePath) {
          lastRoutePath = location.pathname;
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
      syncIfReady();
    });

    ownShieldState = readContentShieldState(options, TS_REPLY_SHIELD_KEYS);
    keywords = readContentShieldKeywords(options, TS_REPLY_SHIELD_KEYS);
    ready = true;
    syncAll();
    emitShieldCount();
  },
});
