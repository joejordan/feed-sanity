// Truth Social reply/comment spam filtering & thread reading aids:
// - Unified Content Shields (photos & videos, external/internal links,
//   tag-only replies, @mention spam thresholds, emojis, minimum written words,
//   and muted words — optionally mirroring Feed Posts shields)
// - Optional [OP] badge next to replies by the original post author
// - Optional default reply sort switcher (Newest / Oldest / Controversial)
//   to escape Truth Social's media-heavy Trending default
// - Optional inline thread filter bar showing live hidden breakdown & quick toggles
//
// Uses 1 px `collapse` hiding on Virtuoso `[data-index]` wrappers so
// `react-virtuoso` never logs zero-size warnings, and stays 100% Trusted Types safe.

import type { ContentHideReason, ContentShieldState } from '../../../core/content-signals';
import type { OptionSpec } from '../../../core/options';
import type { Scope } from '../../../core/scope';
import type { HiddenTargetTracker } from '../../../core/surface';
import type { TruthSocialStatus } from '../statuses';
import {
  DEFAULT_CONTENT_SHIELD_STATE,
  evaluateContentShields,
  getContentShieldTracker,
  hasActiveContentShields,
} from '../../../core/content-signals';
import { addStyle } from '../../../core/dom';
import { getNerdStatsRecorder } from '../../../core/nerd-stats';
import { watchOnce } from '../../../core/page-watcher';
import { createHiddenTargetTracker, OWN_ATTR } from '../../../core/surface';
import { parseKeywords } from '../../../features/shared/apply-filter-outcome';
import {
  buildContentShieldOptionSpecs,
  readContentShieldState,
  watchContentShieldOptions,
  writeContentShieldState,
} from '../../../features/shared/content-shields';
import { TS_REPLIES_MATCH_POSTS_KEY, TS_REPLY_SHIELD_KEYS } from '../content-shields';
import { defineTruthSocialFeature } from '../feature';
import { truthSocialPageType } from '../page';
import { TS_ACCOUNT_SELECTOR, TS_STATUS_SELECTOR } from '../selectors';

const REPLY_UI_STYLE_ID = 'feed_sanity_ts_reply_ui';
const REPLY_UI_CSS = `
.fs-ts-op-badge {
  display: inline-flex;
  align-items: center;
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: 0.02em;
  vertical-align: middle;
  background: var(--fs-host-accent, #5448ee);
  color: var(--fs-host-accent-text, #ffffff);
}
.fs-ts-reply-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 8px 12px;
  padding: 8px 12px;
  border-radius: 12px;
  border: 1px solid var(--fs-host-border, rgba(128, 128, 160, 0.28));
  background: var(--fs-host-surface-alt, rgba(84, 72, 238, 0.08));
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

type HideReason = ContentHideReason | 'keyword';
type ReplySortTarget = 'newest' | 'oldest' | 'controversial';
type ReplySortChoice = 'default' | ReplySortTarget;

const VALID_REPLY_SORTS: ReadonlySet<string> = new Set<ReplySortTarget>([
  'newest',
  'oldest',
  'controversial',
]);

function parseReplySort(raw: string): ReplySortChoice {
  return VALID_REPLY_SORTS.has(raw) ? (raw as ReplySortTarget) : 'default';
}

function readPostOpHandle(loc: Pick<Location, 'pathname'> = location): string | null {
  const match = /^\/@([A-Za-z0-9_.-]+)\/(?:posts\/)?\d+/.exec(loc.pathname);
  return match?.[1]?.toLowerCase() ?? null;
}

const SORT_MENU_OPTION_SELECTOR =
  '[role="menuitem"], [role="option"], [role="menu"] button, [role="listbox"] button';
const SORT_MENU_WAIT_MS = 1500;
const SORT_TRIGGER_WAIT_MS = 4000;

function classifyReplySortButton(
  btn: HTMLButtonElement,
  targetSort: ReplySortTarget,
  ignoreButton: HTMLButtonElement | null,
): 'done' | 'trigger' | null {
  if (btn.hasAttribute(OWN_ATTR) || btn.closest(TS_STATUS_SELECTOR) !== null) {
    return null;
  }
  const text = (btn.textContent ?? '').trim().toLowerCase();
  if (text === targetSort) {
    return btn === ignoreButton ? null : 'done';
  }
  if (text === 'trending' || VALID_REPLY_SORTS.has(text) || text.startsWith('sort by')) {
    return 'trigger';
  }
  return null;
}

function trySelectReplySortButton(
  doc: Document,
  btn: HTMLButtonElement,
  targetSort: ReplySortTarget,
  ignoreButton: HTMLButtonElement | null,
): { readonly status: 'done' | 'clicked' | 'missing'; readonly button: HTMLButtonElement | null } {
  const match = classifyReplySortButton(btn, targetSort, ignoreButton);
  if (match === 'done') {
    return { status: 'done', button: btn };
  }
  if (match !== 'trigger') {
    return { status: 'missing', button: null };
  }
  btn.click();
  for (const opt of doc.querySelectorAll<HTMLElement>(SORT_MENU_OPTION_SELECTOR)) {
    if ((opt.textContent ?? '').trim().toLowerCase() === targetSort) {
      opt.click();
      return { status: 'done', button: btn };
    }
  }
  return { status: 'clicked', button: btn };
}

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
  const list = doc.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]');
  const mountParent = list?.parentElement ?? doc.querySelector<HTMLElement>('main');
  if (!mountParent) {
    return null;
  }
  const root = doc.createElement('div');
  root.className = 'fs-ts-reply-bar';
  root.setAttribute(OWN_ATTR, 'ts-reply-bar');

  const stats = doc.createElement('span');
  stats.className = 'fs-ts-reply-bar-stats';

  const pills = doc.createElement('div');
  pills.className = 'fs-ts-reply-bar-pills';

  const makePill = (label: string, onClick: () => void): HTMLButtonElement => {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'fs-ts-reply-pill';
    btn.setAttribute(OWN_ATTR, 'ts-reply-pill');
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
  if (list && list.parentElement === mountParent) {
    list.before(root);
  } else {
    mountParent.prepend(root);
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
    readonly hiddenReasons: ReadonlyMap<HTMLElement, HideReason>;
    readonly hasHideRule: boolean;
    readonly revealAllActive: boolean;
    readonly shields: ContentShieldState;
  },
): void {
  let mediaCount = 0;
  let tagCount = 0;
  let linkCount = 0;
  let emojiCount = 0;
  let otherCount = 0;
  for (const reason of state.hiddenReasons.values()) {
    if (reason === 'media-only' || reason === 'media') {
      mediaCount++;
    } else if (reason === 'tag-only' || reason === 'mention-spam') {
      tagCount++;
    } else if (reason === 'external-link' || reason === 'internal-link') {
      linkCount++;
    } else if (reason === 'emoji-only' || reason === 'emoji-spam') {
      emojiCount++;
    } else {
      otherCount++;
    }
  }
  const totalHidden = state.hiddenReasons.size;
  if (state.revealAllActive) {
    bar.stats.textContent = 'Reply filters paused for this thread';
  } else if (totalHidden === 0) {
    bar.stats.textContent = state.hasHideRule
      ? 'Reply filter active · 0 hidden'
      : 'Reply quick filters';
  } else {
    const breakdown: string[] = [];
    if (mediaCount > 0) {
      breakdown.push(`${mediaCount} media`);
    }
    if (tagCount > 0) {
      breakdown.push(`${tagCount} tags`);
    }
    if (linkCount > 0) {
      breakdown.push(`${linkCount} links`);
    }
    if (emojiCount > 0) {
      breakdown.push(`${emojiCount} emoji`);
    }
    if (otherCount > 0) {
      breakdown.push(`${otherCount} other`);
    }
    bar.stats.textContent = `Filtered ${totalHidden} ${totalHidden === 1 ? 'reply' : 'replies'} (${breakdown.join(' · ')})`;
  }
  const active = !state.revealAllActive;
  bar.pillNoMediaOnly.setAttribute(
    'aria-pressed',
    String(active && state.shields.mediaMode === 'media-only'),
  );
  bar.pillTextOnly.setAttribute(
    'aria-pressed',
    String(active && state.shields.mediaMode === 'all'),
  );
  bar.pillNoTagSpam.setAttribute(
    'aria-pressed',
    String(active && (state.shields.hideTagOnly || state.shields.limitMentions)),
  );
  bar.pillNoLinks.setAttribute(
    'aria-pressed',
    String(active && state.shields.linkMode !== 'allow'),
  );
  bar.pillReveal.setAttribute('aria-pressed', String(state.revealAllActive));
  bar.pillReveal.textContent = state.revealAllActive ? 'Resume filter' : 'Reveal all';
  bar.pillReveal.hidden = !state.revealAllActive && totalHidden === 0;
}

const REPLY_OPTIONS: Record<string, OptionSpec> = {
  [TS_REPLIES_MATCH_POSTS_KEY]: {
    section: 'Filtering',
    group: 'Content Shields',
    hiddenInList: true,
    title: 'Match Feed Posts shields for replies',
    description: 'Automatically apply your Feed Posts content shields to thread replies as well.',
    keywords: ['reply', 'replies', 'match', 'sync', 'posts', 'comments'],
    default: false,
  },
  ...buildContentShieldOptionSpecs(TS_REPLY_SHIELD_KEYS, {
    section: 'Filtering',
    group: 'Content Shields',
    nounSingular: 'reply',
    nounPlural: 'replies',
  }),
  ts_replies_default_sort: {
    section: 'Comments',
    group: 'Thread Reading Aids',
    title: 'Default reply sort',
    description:
      'Automatically switch post threads away from Trending (which surfaces media-only replies first).',
    keywords: ['sort', 'newest', 'oldest', 'controversial', 'trending', 'replies'],
    default: 'default',
    choices: [
      { value: 'default', label: 'Keep Truth Social default (Trending)' },
      { value: 'newest', label: 'Newest' },
      { value: 'oldest', label: 'Oldest' },
      { value: 'controversial', label: 'Controversial' },
    ],
  },
  ts_replies_highlight_op: {
    section: 'Comments',
    group: 'Thread Reading Aids',
    title: 'Highlight OP replies',
    description: 'Show an [OP] badge next to replies written by the original post author.',
    keywords: ['op', 'author', 'badge', 'highlight', 'replies'],
    default: false,
  },
  ts_replies_show_filter_bar: {
    section: 'Comments',
    group: 'Thread Reading Aids',
    title: 'Show inline thread filter bar',
    description:
      'Display a compact summary bar above replies on post pages with live hidden counts and quick one-click toggles.',
    keywords: ['bar', 'summary', 'quick', 'reveal', 'replies', 'comments'],
    default: true,
  },
};

export default defineTruthSocialFeature({
  id: 'ts_reply_filters',
  options: REPLY_OPTIONS,
  setup({ page, options, data, scope, badge }) {
    const statsRecorder = getNerdStatsRecorder(data);
    const shieldTracker = getContentShieldTracker(data);

    let matchPosts = false;
    let ownShieldState: ContentShieldState = DEFAULT_CONTENT_SHIELD_STATE;
    let defaultSort: ReplySortChoice = 'default';
    let highlightOp = false;
    let showFilterBar = true;
    let keywords: string[] = [];

    let revealAllActive = false;
    let lastRoutePath = location.pathname;
    let sortAttemptedForPath: string | null = null;
    let lastAppliedSortButton: HTMLButtonElement | null = null;
    let lastBadge = -1;

    const replies = new Map<HTMLElement, TruthSocialStatus>();
    const hiddenReasons = new Map<HTMLElement, HideReason>();
    const opBadges = new Map<HTMLElement, HTMLSpanElement>();

    let watchScope: Scope | undefined;
    let tracker: HiddenTargetTracker | undefined;
    let uiStyleStop: (() => void) | undefined;
    let bar: ReplyFilterBar | null = null;
    let uiFlushQueued = false;

    const effectiveShields = (): ContentShieldState =>
      matchPosts
        ? (shieldTracker.stateFor('posts') ?? DEFAULT_CONTENT_SHIELD_STATE)
        : ownShieldState;

    const hasHideRule = (): boolean =>
      hasActiveContentShields(effectiveShields()) || keywords.length > 0;

    const emitBadge = (next: number): void => {
      if (next !== lastBadge) {
        lastBadge = next;
        badge(next);
      }
      if (!scope.disposed) {
        shieldTracker.setScopeCount('replies', next);
      }
    };

    scope.add(() => shieldTracker.clearScope('replies'));

    const removeOpBadge = (statusEl: HTMLElement): void => {
      const existing = opBadges.get(statusEl);
      if (existing) {
        existing.remove();
        opBadges.delete(statusEl);
      }
    };

    const removeBar = (): void => {
      bar?.root.remove();
      bar = null;
    };

    const classifyReplyHide = (status: TruthSocialStatus): HideReason | null => {
      if (revealAllActive) {
        return null;
      }
      const shields = effectiveShields();
      if (hasActiveContentShields(shields)) {
        const shieldReason = evaluateContentShields(status.signals, shields);
        if (shieldReason !== null) {
          return shieldReason;
        }
      }
      if (keywords.length > 0) {
        const lower = status.readLowerText();
        if (keywords.some((kw) => lower.includes(kw))) {
          return 'keyword';
        }
      }
      return null;
    };

    /** Updates reply shields from an inline thread bar pill, detaching cleanly from `matchPosts` if needed. */
    const updateReplyShieldsFromBar = (
      patch: (current: ContentShieldState, wasRevealed: boolean) => ContentShieldState,
    ): void => {
      const wasRevealed = revealAllActive;
      revealAllActive = false;
      const next = patch(effectiveShields(), wasRevealed);
      const writes: Promise<void>[] = [
        writeContentShieldState(options, TS_REPLY_SHIELD_KEYS, next),
      ];
      if (matchPosts) {
        writes.push(options.set(TS_REPLIES_MATCH_POSTS_KEY, false));
      }
      void Promise.all(writes);
      if (wasRevealed) {
        reevaluateAll();
      }
    };

    const flushUi = (): void => {
      if (scope.disposed || !watchScope) {
        return;
      }
      const onPostPage = truthSocialPageType() === 'post';
      const wantStyle = highlightOp || (showFilterBar && onPostPage);
      if (wantStyle) {
        uiStyleStop ??= addStyle(REPLY_UI_STYLE_ID, REPLY_UI_CSS, page.doc);
      } else {
        uiStyleStop?.();
        uiStyleStop = undefined;
      }

      emitBadge(hiddenReasons.size);
      maybeApplyDefaultSort();

      if (!showFilterBar || !onPostPage || (!hasHideRule() && replies.size === 0)) {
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
            reevaluateAll();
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

    const scheduleUiFlush = (): void => {
      if (uiFlushQueued) {
        return;
      }
      uiFlushQueued = true;
      queueMicrotask(() => {
        uiFlushQueued = false;
        flushUi();
      });
    };

    const syncOpBadge = (status: TruthSocialStatus, opHandle: string | null): void => {
      const isOp =
        opHandle !== null && status.author !== null && status.author.toLowerCase() === opHandle;
      if (!isOp) {
        removeOpBadge(status.statusElement);
        return;
      }
      const existing = opBadges.get(status.statusElement);
      if (existing?.isConnected) {
        return;
      }
      const accountEl = status.statusElement.querySelector(TS_ACCOUNT_SELECTOR);
      const nameAnchor =
        accountEl?.querySelector('a[href^="/@"] p') ?? accountEl?.querySelector('a[href^="/@"]');
      if (!nameAnchor) {
        return;
      }
      const badgeEl = page.doc.createElement('span');
      badgeEl.className = 'fs-ts-op-badge';
      badgeEl.setAttribute(OWN_ATTR, 'ts-op-badge');
      badgeEl.textContent = 'OP';
      nameAnchor.after(badgeEl);
      opBadges.set(status.statusElement, badgeEl);
    };

    const forgetReply = (statusEl: HTMLElement): void => {
      if (!replies.delete(statusEl)) {
        return;
      }
      hiddenReasons.delete(statusEl);
      tracker?.releaseFor(statusEl);
      removeOpBadge(statusEl);
    };

    const evaluateReply = (
      status: TruthSocialStatus,
      opHandle: string | null = highlightOp ? readPostOpHandle() : null,
    ): void => {
      const reason = classifyReplyHide(status);
      if (reason) {
        hiddenReasons.set(status.statusElement, reason);
        tracker?.hide(status.statusElement, status.element);
        statsRecorder.recordHidden(status.element, 'custom', status.id);
      } else {
        hiddenReasons.delete(status.statusElement);
        tracker?.releaseFor(status.statusElement);
        statsRecorder.recordSeen(status.element, status.id);
      }
      syncOpBadge(status, opHandle);
    };

    const reevaluateAll = (): void => {
      const opHandle = highlightOp ? readPostOpHandle() : null;
      for (const status of replies.values()) {
        evaluateReply(status, opHandle);
      }
      flushUi();
    };

    let sortWaitScope: Scope | undefined;

    const watchTimedOnce = (
      selector: string,
      timeoutMs: number,
      onMatch: (el: Element) => boolean | (() => void),
    ): void => {
      sortWaitScope?.dispose();
      if (!watchScope || watchScope.disposed) {
        return;
      }
      const waitScope = watchScope.child();
      sortWaitScope = waitScope;
      let timer: ReturnType<typeof setTimeout> | undefined;
      waitScope.add(() => {
        if (timer !== undefined) {
          globalThis.clearTimeout(timer);
          timer = undefined;
        }
        if (sortWaitScope === waitScope) {
          sortWaitScope = undefined;
        }
      });
      let matched = false;
      let afterMatch: (() => void) | undefined;
      waitScope.add(
        watchOnce(page.watch, selector, (el) => {
          const outcome = onMatch(el);
          if (!outcome) {
            return false;
          }
          matched = true;
          if (typeof outcome === 'function') {
            afterMatch = outcome;
          }
          waitScope.dispose();
          afterMatch?.();
          afterMatch = undefined;
          return true;
        }),
      );
      if (!matched && !waitScope.disposed) {
        timer = globalThis.setTimeout(() => waitScope.dispose(), timeoutMs);
      }
    };

    const waitForSortMenuOption = (targetSort: ReplySortTarget, path: string): void => {
      watchTimedOnce(SORT_MENU_OPTION_SELECTOR, SORT_MENU_WAIT_MS, (opt) => {
        if (location.pathname !== path || defaultSort !== targetSort) {
          return true;
        }
        if ((opt.textContent ?? '').trim().toLowerCase() !== targetSort) {
          return false;
        }
        if (opt instanceof HTMLElement) {
          opt.click();
        }
        return true;
      });
    };

    const maybeApplyDefaultSort = (): void => {
      if (
        defaultSort === 'default' ||
        truthSocialPageType() !== 'post' ||
        sortAttemptedForPath === location.pathname
      ) {
        return;
      }
      const targetSort = defaultSort;
      const path = location.pathname;
      sortAttemptedForPath = path;
      // Run a single initial scan via `watchOnce` and wait briefly if the sort button mounts late.
      watchTimedOnce('main button', SORT_TRIGGER_WAIT_MS, (el) => {
        if (location.pathname !== path || defaultSort !== targetSort) {
          return true;
        }
        if (!(el instanceof HTMLButtonElement)) {
          return false;
        }
        const result = trySelectReplySortButton(page.doc, el, targetSort, lastAppliedSortButton);
        if (result.status === 'missing') {
          return false;
        }
        lastAppliedSortButton = result.button;
        return result.status === 'clicked' ? () => waitForSortMenuOption(targetSort, path) : true;
      });
    };

    const shouldWatchCurrentRoute = (): boolean =>
      hasHideRule() ||
      highlightOp ||
      ((showFilterBar || defaultSort !== 'default') && truthSocialPageType() === 'post');

    const ensureWatching = (): void => {
      if (!shouldWatchCurrentRoute()) {
        watchScope?.dispose();
        watchScope = undefined;
        emitBadge(0);
        return;
      }
      if (watchScope) {
        reevaluateAll();
        return;
      }
      watchScope = scope.child();
      tracker = createHiddenTargetTracker(watchScope, 'collapse');
      watchScope.add(() => {
        tracker = undefined;
        lastAppliedSortButton = null;
        for (const badgeEl of opBadges.values()) {
          badgeEl.remove();
        }
        opBadges.clear();
        replies.clear();
        hiddenReasons.clear();
        removeBar();
        uiStyleStop?.();
        uiStyleStop = undefined;
        emitBadge(0);
      });

      const onReply = (status: TruthSocialStatus): void => {
        if (!status.isReply) {
          if (replies.has(status.statusElement)) {
            forgetReply(status.statusElement);
            scheduleUiFlush();
          }
          return;
        }
        replies.set(status.statusElement, status);
        evaluateReply(status);
        scheduleUiFlush();
      };

      watchScope.add(page.statuses.onAdd(onReply));
      watchScope.add(page.statuses.onUpdate(onReply));
      watchScope.add(
        page.statuses.onRemove((status) => {
          if (replies.has(status.statusElement)) {
            forgetReply(status.statusElement);
            scheduleUiFlush();
          }
        }),
      );

      flushUi();
    };

    scope.add(
      page.env.watcher.onUrlChange(() => {
        if (location.pathname !== lastRoutePath) {
          lastRoutePath = location.pathname;
          revealAllActive = false;
          sortAttemptedForPath = null;
          lastAppliedSortButton = null;
          sortWaitScope?.dispose();
          queueMicrotask(() => {
            if (!scope.disposed) {
              ensureWatching();
            }
          });
          return;
        }
        ensureWatching();
      }),
    );

    let ready = false;
    const syncIfReady = (): void => {
      if (ready) {
        ensureWatching();
      }
    };

    let lastSeenPostState = shieldTracker.stateFor('posts');
    scope.add(
      shieldTracker.onChange(() => {
        const nextPostState = shieldTracker.stateFor('posts');
        if (nextPostState === lastSeenPostState) {
          return;
        }
        lastSeenPostState = nextPostState;
        if (nextPostState === undefined) {
          return;
        }
        if (matchPosts) {
          syncIfReady();
        }
      }),
    );

    options.watch(TS_REPLIES_MATCH_POSTS_KEY, (val) => {
      matchPosts = val === true;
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

    options.watch('ts_replies_default_sort', (val) => {
      const next = parseReplySort(String(val ?? 'default'));
      if (next !== defaultSort) {
        defaultSort = next;
        sortAttemptedForPath = null;
        lastAppliedSortButton = null;
        sortWaitScope?.dispose();
      }
      syncIfReady();
    });
    options.watch('ts_replies_highlight_op', (val) => {
      highlightOp = val === true;
      syncIfReady();
    });
    options.watch('ts_replies_show_filter_bar', (val) => {
      showFilterBar = val === true;
      syncIfReady();
    });

    ownShieldState = readContentShieldState(options, TS_REPLY_SHIELD_KEYS);
    keywords = parseKeywords(String(options.get(TS_REPLY_SHIELD_KEYS.keywords ?? '') ?? ''));
    ready = true;
    ensureWatching();
  },
});
