import type { DomEnvironment } from '../../../core/dom-env';
import type { Scope } from '../../../core/scope';
import type { HiddenTargetTracker } from '../../../core/surface';
import {
  classifyEmojiText,
  countUnicodeEmojis,
  countUnicodeEmojisUpTo,
  DEFAULT_EMOJI_SPAM_MAX,
  isEmojiOnlyText,
  normalizeEmojiSpamMax,
} from '../../../core/emoji';
import { watchOptionScope } from '../../../core/options';
import { createHiddenTargetTracker, HIDDEN_ATTR } from '../../../core/surface';
import { parseKeywords } from '../../../features/shared/apply-filter-outcome';
import { defineYouTubeFeature } from '../feature';
import {
  YT_LIVE_CHAT_MESSAGE_SELECTOR,
  YT_LIVE_CHAT_PAID_SELECTOR,
  YT_LIVE_CHAT_REACTIONS_SELECTOR,
} from '../selectors';

export { countUnicodeEmojis, isEmojiOnlyText, normalizeEmojiSpamMax };

const HIDE_CHAT_PAID_STYLE_ID = 'feed_sanity_yt_hide_chat_paid';
const HIDE_CHAT_REACTIONS_STYLE_ID = 'feed_sanity_yt_hide_chat_reactions';
const HIDE_UNCHECKED_CHAT_STYLE_ID = 'feed_sanity_yt_chat_prehide';
const CHECKED_CHAT_ATTR = 'data-feed-sanity-chat-checked';
const HIDE_UNCHECKED_CHAT_CSS = `${YT_LIVE_CHAT_MESSAGE_SELECTOR}:not([${CHECKED_CHAT_ATTR}]) { display: none !important; }`;
const CHAT_BOTTOM_SLACK_PX = 24;
const EMOTE_ALT_RE = /^:[a-zA-Z0-9_+-]+:$/;

function isEmojiLabel(raw: string | null): boolean {
  const trimmed = raw?.trim() ?? '';
  return trimmed.length > 0 && (EMOTE_ALT_RE.test(trimmed) || isEmojiOnlyText(trimmed));
}

function isEmojiImage(img: Element): boolean {
  if (img.classList.contains('emoji') || img.hasAttribute('data-emoji-id')) {
    return true;
  }
  return (
    isEmojiLabel(img.getAttribute('alt')) || isEmojiLabel(img.getAttribute('shared-tooltip-text'))
  );
}

function resolveMessageContainer(row: Element): Element | null {
  const messageEl = row.querySelector('#message');
  if (
    !messageEl &&
    row.querySelector('#author-name, #timestamp, yt-live-chat-author-chip') !== null
  ) {
    // Wait for Polymer to stamp `#message` when author/timestamp chrome is already mounted.
    return null;
  }
  return messageEl ?? row;
}

function countEmojiImagesUpTo(container: Element, stopAt: number): number {
  if (stopAt <= 0 || container.childElementCount === 0) {
    return 0;
  }
  let count = 0;
  for (const img of container.querySelectorAll('img')) {
    if (isEmojiImage(img)) {
      count++;
      if (count >= stopAt) {
        break;
      }
    }
  }
  return count;
}

function isEmojiOnlyContainer(container: Element, text: string): boolean {
  const { unicodeCount, hasOtherText } = classifyEmojiText(text);
  if (hasOtherText) {
    return false;
  }
  if (container.childElementCount === 0) {
    return unicodeCount > 0;
  }
  let hasEmojiImg = false;
  for (const img of container.querySelectorAll('img')) {
    if (!isEmojiImage(img)) {
      return false;
    }
    hasEmojiImg = true;
  }
  return hasEmojiImg || unicodeCount > 0;
}

/**
 * True when a YouTube Live Chat text message row contains at least one Unicode emoji or
 * YouTube emote `<img>` and no other visible text. Targets `#message` when present (leaving
 * author names/timestamps excluded) and never hides empty or unhydrated Polymer rows.
 */
export function isEmojiOnlyChatMessage(row: Element): boolean {
  const container = resolveMessageContainer(row);
  if (!container) {
    return false;
  }
  return isEmojiOnlyContainer(container, container.textContent ?? '');
}

/**
 * Counts Unicode emoji sequences and YouTube emote `<img>` elements in a Live Chat text
 * message row (`#message` when present). Returns `0` for empty or unhydrated Polymer rows.
 */
export function countChatMessageEmojis(row: Element): number {
  const container = resolveMessageContainer(row);
  if (!container) {
    return 0;
  }
  return (
    countEmojiImagesUpTo(container, Number.POSITIVE_INFINITY) +
    countUnicodeEmojis(container.textContent ?? '')
  );
}

function isChatFrame(frame: HTMLIFrameElement): boolean {
  return frame.id === 'chatframe' || frame.closest('ytd-live-chat-frame') !== null;
}

/**
 * Syncs YouTube's `#item-offset` height (and bottom scroll lock) after `#items` visibility
 * changes. Because YouTube's `showNewItems_()` microtask runs before our MutationObserver,
 * pre-hiding unchecked rows keeps filtered spam at 0px during `showNewItems_()` (preventing
 * downward `translateY(...)` bounce), and this sync updates `#item-offset` once per batch
 * when kept rows are revealed or toggled.
 */
function syncChatOffsetHeight(container: Element): void {
  if (!container.isConnected) {
    return;
  }
  const offset = container.parentElement;
  if (!offset || offset.id !== 'item-offset') {
    return;
  }
  const height = container.clientHeight;
  if (height === 0 && offset.clientHeight === 0) {
    return;
  }
  const nextHeight = `${height}px`;
  if (offset.style.height === nextHeight) {
    return;
  }
  const scroller =
    offset.parentElement?.id === 'item-scroller'
      ? offset.parentElement
      : offset.closest('#item-scroller');
  const atBottom =
    scroller !== null &&
    scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= CHAT_BOTTOM_SLACK_PX;
  offset.style.height = nextHeight;
  if (atBottom && scroller) {
    scroller.scrollTop = scroller.scrollHeight;
  }
}

/**
 * YouTube Live Chat controls operating cleanly inside the same-origin
 * `iframe#chatframe.contentDocument` (via `DomEnvironment.onIframe`) with zero
 * WebSocket tapping, strict `#items` scoping so pinned banners stay intact, and
 * zero idle watchers when all message filters are inactive.
 */
export default defineYouTubeFeature({
  id: 'yt_live_chat',
  options: {
    yt_hide_chat_paid: {
      section: 'Live Chat',
      group: 'Live Streams',
      title: 'Hide Super Chats, Jewels & ticker',
      description:
        'Hide paid Super Chat messages, Jewels gift rows, and the top paid ticker inside Live Chat.',
      keywords: ['super chat', 'jewels', 'gifts', 'ticker', 'paid', 'monetization'],
      default: false,
    },
    yt_hide_chat_reactions: {
      section: 'Live Chat',
      group: 'Live Streams',
      title: 'Hide floating Live Chat reactions',
      description: 'Hide the floating emoji fountain and reaction panel inside Live Chat.',
      keywords: ['reactions', 'emoji', 'hearts', 'fountain', 'chat'],
      default: false,
    },
    yt_hide_chat_emoji_only: {
      section: 'Live Chat',
      group: 'Chat Filtering',
      title: 'Hide emoji-only messages',
      description:
        'Automatically hide Live Chat comments that contain only emojis or YouTube emotes without any text.',
      keywords: ['emoji', 'emote', 'emotes', 'spam', 'chat', 'filter', 'icons', 'stickers'],
      default: false,
    },
    yt_hide_chat_emoji_spam: {
      section: 'Live Chat',
      group: 'Chat Filtering',
      title: 'Filter emoji spammers',
      description:
        'Automatically hide Live Chat comments that contain more than the allowed number of emojis or YouTube emotes.',
      keywords: [
        'emoji',
        'emote',
        'emotes',
        'spam',
        'spammer',
        'spammers',
        'chat',
        'filter',
        'limit',
        'max',
      ],
      default: false,
    },
    yt_chat_emoji_spam_max: {
      section: 'Live Chat',
      group: 'Chat Filtering',
      dependsOn: 'yt_hide_chat_emoji_spam',
      title: 'Max emojis per comment',
      description:
        'Hide comments with more than this many emojis or YouTube emotes (default 3 hides comments with 4 or more).',
      keywords: ['emoji', 'emote', 'spam', 'limit', 'max', 'threshold', 'count', 'chat'],
      default: DEFAULT_EMOJI_SPAM_MAX,
    },
    yt_chat_keywords: {
      section: 'Live Chat',
      group: 'Chat Filtering',
      advanced: true,
      title: 'Mute Live Chat messages matching keywords',
      description:
        'One word or phrase per line (case-insensitive). Filters `#items` messages without breaking pinned chat banners.',
      keywords: ['chat', 'mute', 'spam', 'filter', 'keywords'],
      default: '',
      multiline: true,
    },
  },
  setup({ page, options, scope }) {
    /** Attaches `attach` to each Live Chat iframe with symmetric parent/child scope teardown. */
    const onChatFrame = (
      parentScope: Scope,
      attach: (childEnv: DomEnvironment, frameScope: Scope) => void,
    ): void => {
      parentScope.add(
        page.env.onIframe((childEnv, frame) => {
          if (!isChatFrame(frame) || parentScope.disposed || childEnv.scope.disposed) {
            return;
          }
          const frameScope = parentScope.child();
          const unbindChild = childEnv.scope.add(() => frameScope.dispose());
          frameScope.add(unbindChild);
          attach(childEnv, frameScope);
        }),
      );
    };

    const mirrorIframeStyle = (optScope: Scope, styleId: string, css: string): void => {
      onChatFrame(optScope, (childEnv, frameScope) => {
        childEnv.addStyle(frameScope, styleId, css);
      });
    };

    watchOptionScope(options, scope, 'yt_hide_chat_paid', (optScope) => {
      mirrorIframeStyle(
        optScope,
        HIDE_CHAT_PAID_STYLE_ID,
        `${YT_LIVE_CHAT_PAID_SELECTOR} { display: none !important; }`,
      );
    });

    watchOptionScope(options, scope, 'yt_hide_chat_reactions', (optScope) => {
      mirrorIframeStyle(
        optScope,
        HIDE_CHAT_REACTIONS_STYLE_ID,
        `${YT_LIVE_CHAT_REACTIONS_SELECTOR} { display: none !important; }`,
      );
    });

    let ready = false;
    let hideEmojiOnly = false;
    let hideEmojiSpam = false;
    let emojiSpamMax = DEFAULT_EMOJI_SPAM_MAX;
    let keywords: readonly string[] = [];
    const reevaluateFrames = new Set<() => void>();

    const shouldHideForEmoji = (row: Element): boolean => {
      if (!hideEmojiOnly && !hideEmojiSpam) {
        return false;
      }
      const container = resolveMessageContainer(row);
      if (!container) {
        return false;
      }
      if (!hideEmojiSpam) {
        return isEmojiOnlyContainer(container, container.textContent ?? '');
      }
      const spamThreshold = emojiSpamMax + 1;
      if (!hideEmojiOnly) {
        const imgCount = countEmojiImagesUpTo(container, spamThreshold);
        if (imgCount >= spamThreshold) {
          return true;
        }
        return (
          imgCount +
            countUnicodeEmojisUpTo(container.textContent ?? '', spamThreshold - imgCount) >=
          spamThreshold
        );
      }
      let imgCount = 0;
      let hasNonEmojiImg = false;
      if (container.childElementCount > 0) {
        for (const img of container.querySelectorAll('img')) {
          if (isEmojiImage(img)) {
            imgCount++;
            if (imgCount >= spamThreshold) {
              return true;
            }
          } else {
            hasNonEmojiImg = true;
          }
        }
      }
      const text = container.textContent ?? '';
      if (hasNonEmojiImg) {
        return imgCount + countUnicodeEmojisUpTo(text, spamThreshold - imgCount) >= spamThreshold;
      }
      const { unicodeCount, hasOtherText } = classifyEmojiText(text, spamThreshold - imgCount);
      if (imgCount + unicodeCount >= spamThreshold) {
        return true;
      }
      return !hasOtherText && (imgCount > 0 || unicodeCount > 0);
    };

    const evaluateRow = (row: Element, tracker: HiddenTargetTracker): boolean => {
      const wasChecked = row.hasAttribute(CHECKED_CHAT_ATTR);
      const wasVisible = wasChecked && row.getAttribute(HIDDEN_ATTR) !== 'none';
      let hide = shouldHideForEmoji(row);
      if (!hide && keywords.length > 0) {
        const text = (row.textContent ?? '').toLowerCase();
        hide = keywords.some((kw) => text.includes(kw));
      }
      if (hide) {
        // Set HIDDEN_ATTR before CHECKED_CHAT_ATTR so newly inserted filtered rows stay
        // `display: none` continuously without ever shifting `#items` height.
        tracker.hide(row, row);
      } else {
        tracker.releaseFor(row);
      }
      if (!wasChecked) {
        row.setAttribute(CHECKED_CHAT_ATTR, '');
      }
      return wasVisible !== !hide;
    };

    let filterScope: Scope | undefined;
    const syncMessageFilters = (): void => {
      if (!hideEmojiOnly && !hideEmojiSpam && keywords.length === 0) {
        filterScope?.dispose();
        filterScope = undefined;
        return;
      }
      if (filterScope) {
        for (const reevaluate of reevaluateFrames) {
          reevaluate();
        }
        return;
      }
      filterScope = scope.child();
      onChatFrame(filterScope, (childEnv, frameScope) => {
        const rows = new Map<Element, Element | null>();
        const pendingRows = new Set<Element>();
        const dirtyContainers = new Set<Element>();
        const itemsContainers = new Map<Element, number>();
        let flushQueued = false;

        // Registered FIRST so LIFO `frameScope.dispose()` runs it LAST — after `tracker`
        // releases all hidden marks and the pre-hide `<style>` is removed — letting us
        // clear `CHECKED_CHAT_ATTR` and re-sync `#item-offset` to the restored height.
        frameScope.add(() => {
          for (const row of rows.keys()) {
            row.removeAttribute(CHECKED_CHAT_ATTR);
          }
          for (const container of itemsContainers.keys()) {
            syncChatOffsetHeight(container);
          }
          rows.clear();
          pendingRows.clear();
          dirtyContainers.clear();
          itemsContainers.clear();
        });

        // Pre-hide newly inserted `#items` text messages until evaluated so YouTube's
        // `showNewItems_()` microtask never measures filtered spam or starts a downward
        // `translateY(...)` bounce before our MutationObserver runs.
        childEnv.addStyle(frameScope, HIDE_UNCHECKED_CHAT_STYLE_ID, HIDE_UNCHECKED_CHAT_CSS);
        const tracker = createHiddenTargetTracker(frameScope);

        const retainRow = (row: Element): void => {
          const container =
            row.parentElement?.id === 'items' ? row.parentElement : row.closest('#items');
          rows.set(row, container);
          if (container) {
            itemsContainers.set(container, (itemsContainers.get(container) ?? 0) + 1);
          }
        };

        const releaseRow = (row: Element): void => {
          const container = rows.get(row);
          rows.delete(row);
          if (!container) {
            return;
          }
          const next = (itemsContainers.get(container) ?? 1) - 1;
          if (next <= 0) {
            itemsContainers.delete(container);
          } else {
            itemsContainers.set(container, next);
          }
        };

        const findTrackedRow = (el: Element): Element | null => {
          if (rows.has(el)) {
            return el;
          }
          for (const container of itemsContainers.keys()) {
            if (!container.isConnected || !container.contains(el)) {
              continue;
            }
            for (
              let cur: Element | null = el.parentElement;
              cur && cur !== container;
              cur = cur.parentElement
            ) {
              if (rows.has(cur)) {
                return cur;
              }
            }
            return null;
          }
          return null;
        };

        const evaluateAndMarkDirty = (row: Element, container: Element | null): boolean => {
          if (!evaluateRow(row, tracker)) {
            return false;
          }
          if (container) {
            dirtyContainers.add(container);
            return true;
          }
          return false;
        };

        const scheduleFlush = (): void => {
          if (flushQueued) {
            return;
          }
          flushQueued = true;
          queueMicrotask(() => {
            flushQueued = false;
            if (frameScope.disposed) {
              pendingRows.clear();
              dirtyContainers.clear();
              return;
            }
            for (const row of pendingRows) {
              if (rows.has(row) && row.isConnected) {
                evaluateAndMarkDirty(row, rows.get(row) ?? null);
              }
            }
            pendingRows.clear();
            for (const container of dirtyContainers) {
              syncChatOffsetHeight(container);
            }
            dirtyContainers.clear();
          });
        };

        const reevaluateAll = (): void => {
          pendingRows.clear();
          for (const [row, container] of rows) {
            evaluateAndMarkDirty(row, container);
          }
          if (dirtyContainers.size > 0) {
            scheduleFlush();
          }
        };
        reevaluateFrames.add(reevaluateAll);
        frameScope.add(() => {
          reevaluateFrames.delete(reevaluateAll);
        });

        frameScope.add(
          childEnv.watch(YT_LIVE_CHAT_MESSAGE_SELECTOR, {
            added: (el) => {
              retainRow(el);
              pendingRows.add(el);
              scheduleFlush();
            },
            removed: (el) => {
              pendingRows.delete(el);
              releaseRow(el);
              tracker.releaseFor(el);
              el.removeAttribute(CHECKED_CHAT_ATTR);
            },
          }),
        );

        // Sync `#item-offset` once after the initial sweep even if every pre-existing row was hidden.
        if (itemsContainers.size > 0) {
          for (const container of itemsContainers.keys()) {
            dirtyContainers.add(container);
          }
          scheduleFlush();
        }

        // Coalesce late Polymer `#message` hydration (Text nodes or emote `<img>` elements) and
        // recycled-row child swaps without duplicating MutationObservers or walking outside `#items`.
        frameScope.add(
          childEnv.watcher.watchTree({
            mutated: (parent) => {
              if (rows.size === 0 || itemsContainers.has(parent)) {
                return;
              }
              const row = findTrackedRow(parent);
              if (row) {
                pendingRows.add(row);
                scheduleFlush();
              }
            },
          }),
        );
      });
    };

    options.watch('yt_hide_chat_emoji_only', (val) => {
      hideEmojiOnly = val;
      if (ready) {
        syncMessageFilters();
      }
    });

    options.watch('yt_hide_chat_emoji_spam', (val) => {
      hideEmojiSpam = val;
      if (ready) {
        syncMessageFilters();
      }
    });

    options.watch('yt_chat_emoji_spam_max', (val) => {
      emojiSpamMax = normalizeEmojiSpamMax(val);
      if (ready && hideEmojiSpam) {
        syncMessageFilters();
      }
    });

    options.watch('yt_chat_keywords', (val) => {
      keywords = parseKeywords(val);
      if (ready) {
        syncMessageFilters();
      }
    });

    ready = true;
    syncMessageFilters();
  },
});
