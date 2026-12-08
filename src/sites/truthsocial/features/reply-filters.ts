// Truth Social reply/comment spam filtering & thread reading aids:
// - Hide image-only replies (no written text), all replies with images,
//   emoji-only replies, replies exceeding an emoji threshold, and short
//   low-effort replies below a minimum written word count
// - Mute replies matching custom keywords
// - Optional [OP] badge next to replies by the original post author
// - Optional default reply sort switcher (Newest / Oldest / Controversial)
//   to escape Truth Social's image-heavy Trending default
// - Optional inline thread filter bar showing live hidden breakdown & quick toggles
//
// Uses 1 px `collapse` hiding on Virtuoso `[data-index]` wrappers so
// `react-virtuoso` never logs zero-size warnings, and stays 100% Trusted Types safe.

import type { Scope } from '../../../core/scope';
import type { HiddenTargetTracker } from '../../../core/surface';
import type { TruthSocialStatus } from '../statuses';
import { addStyle } from '../../../core/dom';
import { DEFAULT_EMOJI_SPAM_MAX, normalizeEmojiSpamMax } from '../../../core/emoji';
import { getNerdStatsRecorder } from '../../../core/nerd-stats';
import { watchOnce } from '../../../core/page-watcher';
import { createHiddenTargetTracker, OWN_ATTR } from '../../../core/surface';
import { parseKeywords } from '../../../features/shared/apply-filter-outcome';
import { defineTruthSocialFeature } from '../feature';
import { truthSocialPageType } from '../page';
import { TS_ACCOUNT_SELECTOR } from '../selectors';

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

type HideReason = 'image-only' | 'image' | 'emoji-only' | 'emoji-spam' | 'short' | 'keyword';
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

function normalizeMinWords(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.floor(value));
}

function readPostOpHandle(loc: Pick<Location, 'pathname'> = location): string | null {
  const match = /^\/@([A-Za-z0-9_.-]+)\/(?:posts\/)?\d+/.exec(loc.pathname);
  return match?.[1]?.toLowerCase() ?? null;
}

/**
 * Attempts once per post URL to open Truth Social's reply sort menu (if still on
 * Trending) and select `targetSort`. Returns `'done'` once selected or already
 * active, `'clicked'` if the menu button was clicked (preventing repeat clicks),
 * or `'missing'` if no sort button has mounted yet.
 */
const SORT_MENU_OPTION_SELECTOR =
  '[role="menuitem"], [role="option"], [role="menu"] button, [role="listbox"] button';
const SORT_MENU_WAIT_MS = 1500;

function trySelectReplySort(
  doc: Document,
  targetSort: ReplySortTarget,
  ignoreButton: HTMLButtonElement | null,
): { readonly status: 'done' | 'clicked' | 'missing'; readonly button: HTMLButtonElement | null } {
  let trigger: HTMLButtonElement | null = null;
  for (const btn of doc.querySelectorAll<HTMLButtonElement>('main button')) {
    if (btn.hasAttribute(OWN_ATTR)) {
      continue;
    }
    const text = (btn.textContent ?? '').trim().toLowerCase();
    if (text === targetSort) {
      if (btn === ignoreButton) {
        continue;
      }
      return { status: 'done', button: btn };
    }
    if (text === 'trending' || VALID_REPLY_SORTS.has(text) || text.startsWith('sort by')) {
      trigger = btn;
      break;
    }
  }
  if (!trigger) {
    return { status: 'missing', button: null };
  }
  trigger.click();
  for (const opt of doc.querySelectorAll<HTMLElement>(SORT_MENU_OPTION_SELECTOR)) {
    if ((opt.textContent ?? '').trim().toLowerCase() === targetSort) {
      opt.click();
      return { status: 'done', button: trigger };
    }
  }
  return { status: 'clicked', button: trigger };
}

interface ReplyFilterBar {
  readonly root: HTMLDivElement;
  readonly stats: HTMLSpanElement;
  readonly pillNoImageOnly: HTMLButtonElement;
  readonly pillNoImages: HTMLButtonElement;
  readonly pillNoEmojiSpam: HTMLButtonElement;
  readonly pillReveal: HTMLButtonElement;
}

function mountReplyFilterBar(
  doc: Document,
  handlers: {
    readonly toggleImageOnly: () => void;
    readonly toggleWithImages: () => void;
    readonly toggleEmojiSpam: () => void;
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

  const pillNoImageOnly = makePill('No image-only', handlers.toggleImageOnly);
  const pillNoImages = makePill('Text only', handlers.toggleWithImages);
  const pillNoEmojiSpam = makePill('No emoji spam', handlers.toggleEmojiSpam);
  const pillReveal = makePill('Reveal all', handlers.toggleReveal);

  pills.append(pillNoImageOnly, pillNoImages, pillNoEmojiSpam, pillReveal);
  root.append(stats, pills);
  if (list && list.parentElement === mountParent) {
    list.before(root);
  } else {
    mountParent.prepend(root);
  }
  return { root, stats, pillNoImageOnly, pillNoImages, pillNoEmojiSpam, pillReveal };
}

function updateReplyFilterBar(
  bar: ReplyFilterBar,
  state: {
    readonly hiddenReasons: ReadonlyMap<HTMLElement, HideReason>;
    readonly hasHideRule: boolean;
    readonly revealAllActive: boolean;
    readonly hideImageOnly: boolean;
    readonly hideWithImages: boolean;
    readonly hideEmojiSpam: boolean;
  },
): void {
  let imgCount = 0;
  let emojiCount = 0;
  let otherCount = 0;
  for (const reason of state.hiddenReasons.values()) {
    if (reason === 'image-only' || reason === 'image') {
      imgCount++;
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
    if (imgCount > 0) {
      breakdown.push(`${imgCount} image`);
    }
    if (emojiCount > 0) {
      breakdown.push(`${emojiCount} emoji`);
    }
    if (otherCount > 0) {
      breakdown.push(`${otherCount} other`);
    }
    bar.stats.textContent = `Filtered ${totalHidden} ${totalHidden === 1 ? 'reply' : 'replies'} (${breakdown.join(' · ')})`;
  }
  bar.pillNoImageOnly.setAttribute(
    'aria-pressed',
    String(!state.revealAllActive && state.hideImageOnly),
  );
  bar.pillNoImages.setAttribute(
    'aria-pressed',
    String(!state.revealAllActive && state.hideWithImages),
  );
  bar.pillNoEmojiSpam.setAttribute(
    'aria-pressed',
    String(!state.revealAllActive && state.hideEmojiSpam),
  );
  bar.pillReveal.setAttribute('aria-pressed', String(state.revealAllActive));
  bar.pillReveal.textContent = state.revealAllActive ? 'Resume filter' : 'Reveal all';
  bar.pillReveal.hidden = !state.revealAllActive && totalHidden === 0;
}

export default defineTruthSocialFeature({
  id: 'ts_reply_filters',
  options: {
    ts_replies_hide_image_only: {
      section: 'Comments',
      group: 'Image & Meme Spam',
      title: 'Hide image-only replies',
      description:
        'Hide comment replies that contain only an image with no written text (the most common spam on Truth Social threads).',
      keywords: ['reply', 'replies', 'comments', 'image', 'meme', 'photo', 'spam'],
      default: false,
    },
    ts_replies_hide_with_images: {
      section: 'Comments',
      group: 'Image & Meme Spam',
      title: 'Hide all replies with images',
      description:
        'Hide every comment reply that attaches an image (even with text) so only written replies remain.',
      keywords: ['reply', 'replies', 'comments', 'image', 'photo', 'picture', 'text only'],
      default: false,
    },
    ts_replies_hide_emoji_only: {
      section: 'Comments',
      group: 'Emoji & Low-Effort Spam',
      title: 'Hide emoji-only replies',
      description: 'Hide comment replies that contain only Unicode emojis and no written words.',
      keywords: ['reply', 'replies', 'comments', 'emoji', 'spam', 'icons'],
      default: false,
    },
    ts_replies_hide_emoji_spam: {
      section: 'Comments',
      group: 'Emoji & Low-Effort Spam',
      title: 'Filter emoji-spam replies',
      description:
        'Hide comment replies containing more than the allowed number of Unicode emojis.',
      keywords: ['reply', 'replies', 'comments', 'emoji', 'spam', 'limit', 'max', 'threshold'],
      default: false,
    },
    ts_replies_emoji_spam_max: {
      section: 'Comments',
      group: 'Emoji & Low-Effort Spam',
      dependsOn: 'ts_replies_hide_emoji_spam',
      title: 'Max emojis per reply',
      description:
        'Hide replies with more than this many emojis in the reply body (default 3 hides replies with 4 or more).',
      keywords: ['reply', 'emoji', 'spam', 'limit', 'max', 'threshold', 'count'],
      default: DEFAULT_EMOJI_SPAM_MAX,
    },
    ts_replies_min_words: {
      section: 'Comments',
      group: 'Emoji & Low-Effort Spam',
      title: 'Minimum written words per reply',
      description:
        'Hide replies with fewer than this many written words, ignoring @mentions and emojis (0 disables).',
      keywords: ['words', 'short', 'filler', 'length', 'quality', 'written', 'comments'],
      default: 0,
    },
    ts_replies_default_sort: {
      section: 'Comments',
      group: 'Thread Reading Aids',
      title: 'Default reply sort',
      description:
        'Automatically switch post threads away from Trending (which surfaces image-only replies first).',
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
    ts_reply_keywords: {
      section: 'Comments',
      group: 'Emoji & Low-Effort Spam',
      advanced: true,
      title: 'Hide replies matching keywords',
      description:
        'One word or phrase per line (case-insensitive). Hides matching replies inside post threads.',
      keywords: ['mute', 'keywords', 'replies', 'comments', 'blocklist'],
      default: '',
      multiline: true,
    },
  },
  setup({ page, options, data, scope, badge }) {
    const statsRecorder = getNerdStatsRecorder(data);

    let hideImageOnly = false;
    let hideWithImages = false;
    let hideEmojiOnly = false;
    let hideEmojiSpam = false;
    let emojiSpamMax = DEFAULT_EMOJI_SPAM_MAX;
    let minWords = 0;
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

    const hasHideRule = (): boolean =>
      hideImageOnly ||
      hideWithImages ||
      hideEmojiOnly ||
      hideEmojiSpam ||
      minWords > 0 ||
      keywords.length > 0;

    const emitBadge = (next: number): void => {
      if (next !== lastBadge) {
        lastBadge = next;
        badge(next);
      }
    };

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
      if (hideWithImages && status.hasImage) {
        return status.isImageOnly ? 'image-only' : 'image';
      }
      if (hideImageOnly && status.isImageOnly) {
        return 'image-only';
      }
      if (hideEmojiOnly && status.isEmojiOnly) {
        return 'emoji-only';
      }
      if (hideEmojiSpam && status.emojiCount > emojiSpamMax) {
        return 'emoji-spam';
      }
      if (minWords > 0 && status.wordCount < minWords) {
        return 'short';
      }
      if (keywords.length > 0) {
        const lower = status.readLowerText();
        if (keywords.some((kw) => lower.includes(kw))) {
          return 'keyword';
        }
      }
      return null;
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
          toggleImageOnly: () => {
            revealAllActive = false;
            options.set('ts_replies_hide_image_only', !hideImageOnly);
          },
          toggleWithImages: () => {
            revealAllActive = false;
            options.set('ts_replies_hide_with_images', !hideWithImages);
          },
          toggleEmojiSpam: () => {
            revealAllActive = false;
            options.set('ts_replies_hide_emoji_spam', !hideEmojiSpam);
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
          hideImageOnly,
          hideWithImages,
          hideEmojiSpam,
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

    const syncOpBadge = (status: TruthSocialStatus): void => {
      const opHandle = highlightOp ? readPostOpHandle() : null;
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

    const evaluateReply = (status: TruthSocialStatus): void => {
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
      syncOpBadge(status);
    };

    const reevaluateAll = (): void => {
      for (const status of replies.values()) {
        evaluateReply(status);
      }
      flushUi();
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
      const { status, button } = trySelectReplySort(page.doc, targetSort, lastAppliedSortButton);
      if (status !== 'missing') {
        sortAttemptedForPath = location.pathname;
        lastAppliedSortButton = button;
      }
      // If React/Radix mounts the sort menu portal asynchronously after clicking `trigger`,
      // watch briefly for the matching option so the dropdown doesn't stay stuck open.
      if (status === 'clicked' && watchScope && !watchScope.disposed) {
        const menuScope = watchScope.child();
        const timer = globalThis.setTimeout(() => menuScope.dispose(), SORT_MENU_WAIT_MS);
        menuScope.add(() => globalThis.clearTimeout(timer));
        menuScope.add(
          watchOnce(page.watch, SORT_MENU_OPTION_SELECTOR, (opt) => {
            if ((opt.textContent ?? '').trim().toLowerCase() !== targetSort) {
              return false;
            }
            if (opt instanceof HTMLElement) {
              opt.click();
            }
            menuScope.dispose();
            return true;
          }),
        );
      }
    };

    // Only keep status watchers alive site-wide when reply hiding or OP badges are active;
    // when only post-page UI aids (`showFilterBar` / `defaultSort`) are enabled, stay idle
    // outside `/@<user>/posts/<id>` routes.
    const shouldWatchCurrentRoute = (): boolean =>
      hasHideRule() ||
      highlightOp ||
      ((showFilterBar || defaultSort !== 'default') && truthSocialPageType() === 'post');

    const ensureWatching = (): void => {
      if (!shouldWatchCurrentRoute()) {
        watchScope?.dispose();
        watchScope = undefined;
        return;
      }
      if (watchScope) {
        reevaluateAll();
        return;
      }
      watchScope = scope.child();
      const activeTracker = createHiddenTargetTracker(watchScope, 'collapse');
      tracker = activeTracker;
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
          // Defer sort switching past synchronous `history.pushState` so an outgoing
          // post's already-switched sort button is never mistaken for the new route's button.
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

    options.watch('ts_replies_hide_image_only', (val) => {
      hideImageOnly = val;
      syncIfReady();
    });
    options.watch('ts_replies_hide_with_images', (val) => {
      hideWithImages = val;
      syncIfReady();
    });
    options.watch('ts_replies_hide_emoji_only', (val) => {
      hideEmojiOnly = val;
      syncIfReady();
    });
    options.watch('ts_replies_hide_emoji_spam', (val) => {
      hideEmojiSpam = val;
      syncIfReady();
    });
    options.watch('ts_replies_emoji_spam_max', (val) => {
      emojiSpamMax = normalizeEmojiSpamMax(val);
      if (ready && hideEmojiSpam) {
        ensureWatching();
      }
    });
    options.watch('ts_replies_min_words', (val) => {
      minWords = normalizeMinWords(val);
      syncIfReady();
    });
    options.watch('ts_replies_default_sort', (val) => {
      const next = parseReplySort(val);
      if (next !== defaultSort) {
        defaultSort = next;
        sortAttemptedForPath = null;
        lastAppliedSortButton = null;
      }
      syncIfReady();
    });
    options.watch('ts_replies_highlight_op', (val) => {
      highlightOp = val;
      syncIfReady();
    });
    options.watch('ts_replies_show_filter_bar', (val) => {
      showFilterBar = val;
      syncIfReady();
    });
    options.watch('ts_reply_keywords', (val) => {
      keywords = parseKeywords(val);
      syncIfReady();
    });

    ready = true;
    ensureWatching();
  },
});
