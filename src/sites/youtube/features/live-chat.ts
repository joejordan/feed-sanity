import type { LiveChatCssToggleSpec } from '../../../features/shared/live-chat-filters';
import type { YouTubePage } from '../feature';
import {
  createLiveChatFiltersFeature,
  readLiveChatMessageSignals,
} from '../../../features/shared/live-chat-filters';
import { YT_LIVE_CHAT_SHIELD_KEYS } from '../content-shields';
import {
  YT_LIVE_CHAT_MESSAGE_SELECTOR,
  YT_LIVE_CHAT_OBSTACLE_SELECTOR,
  YT_LIVE_CHAT_PAID_SELECTOR,
  YT_LIVE_CHAT_REACTIONS_SELECTOR,
} from '../selectors';

export { countUnicodeEmojis, isEmojiOnlyText, normalizeEmojiSpamMax } from '../../../core/emoji';

const HIDE_CHAT_PAID_STYLE_ID = 'feed_sanity_yt_hide_chat_paid';
const HIDE_CHAT_REACTIONS_STYLE_ID = 'feed_sanity_yt_hide_chat_reactions';
const HIDE_UNCHECKED_CHAT_STYLE_ID = 'feed_sanity_yt_chat_prehide';
const CHECKED_CHAT_ATTR = 'data-feed-sanity-chat-checked';
const CHAT_BOTTOM_SLACK_PX = 24;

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

/**
 * True when a YouTube Live Chat text message row contains at least one Unicode emoji or
 * YouTube emote `<img>` and no other visible text. Targets `#message` when present (leaving
 * author names/timestamps excluded) and never hides empty or unhydrated Polymer rows.
 */
export function isEmojiOnlyChatMessage(row: Element): boolean {
  return readLiveChatMessageSignals(row, { resolveMessageContainer })?.isEmojiOnly === true;
}

/**
 * Counts Unicode emoji sequences and YouTube emote `<img>` elements in a Live Chat text
 * message row (`#message` when present). Returns `0` for empty or unhydrated Polymer rows.
 */
export function countChatMessageEmojis(row: Element): number {
  return readLiveChatMessageSignals(row, { resolveMessageContainer })?.emojiCount ?? 0;
}

/**
 * Counts substantive written words in a Live Chat text message row (`#message` when
 * present), excluding Unicode emojis, YouTube emote `<img>` elements, and links.
 * Returns `0` for empty or unhydrated Polymer rows.
 */
export function countChatMessageWords(row: Element): number {
  return readLiveChatMessageSignals(row, { resolveMessageContainer })?.wordCount ?? 0;
}

function isChatFrame(frame: HTMLIFrameElement): boolean {
  return frame.id === 'chatframe' || frame.closest('ytd-live-chat-frame') !== null;
}

function findItemsContainer(row: Element): Element | null {
  return row.parentElement?.id === 'items' ? row.parentElement : row.closest('#items');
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

const YT_LIVE_CHAT_CSS_TOGGLES: readonly LiveChatCssToggleSpec[] = [
  {
    id: 'paid',
    optionKey: 'yt_hide_chat_paid',
    section: 'Live Chat',
    group: 'Live Streams',
    title: 'Hide Super Chats, Stickers, Gifts & ticker',
    description:
      'Hide paid Super Chats, Super Stickers, channel memberships/gifts, donations, Jewels rows, and the top paid ticker inside Live Chat.',
    keywords: [
      'super chat',
      'super sticker',
      'sticker',
      'donation',
      'donations',
      'membership',
      'memberships',
      'jewels',
      'gifts',
      'ticker',
      'paid',
      'monetization',
    ],
    styleId: HIDE_CHAT_PAID_STYLE_ID,
    css: `${YT_LIVE_CHAT_PAID_SELECTOR} { display: none !important; }`,
  },
  {
    id: 'reactions',
    optionKey: 'yt_hide_chat_reactions',
    section: 'Live Chat',
    group: 'Live Streams',
    title: 'Hide floating Live Chat reactions',
    description: 'Hide the floating emoji fountain and reaction panel inside Live Chat.',
    keywords: ['reactions', 'emoji', 'hearts', 'fountain', 'chat'],
    styleId: HIDE_CHAT_REACTIONS_STYLE_ID,
    css: `${YT_LIVE_CHAT_REACTIONS_SELECTOR} { display: none !important; }`,
  },
];

/**
 * YouTube Live Chat controls built on `createLiveChatFiltersFeature`:
 * operates inside the same-origin `iframe#chatframe.contentDocument` (via
 * `DomEnvironment.onIframe`) with zero WebSocket tapping, strict `#items`
 * scoping so pinned banners stay intact, unified Content Shields (emojis,
 * minimum written words, muted words), compact floating dock, and zero idle
 * observers when all message shields are inactive.
 */
export default createLiveChatFiltersFeature<YouTubePage>({
  id: 'yt_live_chat',
  logName: 'yt-live-chat',
  shieldKeys: YT_LIVE_CHAT_SHIELD_KEYS,
  migrations: {
    emojiMode: (saved) => {
      if (saved.yt_hide_chat_emoji_spam === true) {
        return 'limit';
      }
      if (saved.yt_hide_chat_emoji_only === true) {
        return 'emoji-only';
      }
      if (saved.yt_hide_chat_emoji_spam === false || saved.yt_hide_chat_emoji_only === false) {
        return 'allow';
      }
    },
    // `emojiMode` picks either `'emoji-only'` or `'limit'`, so `minWords: 1` preserves hiding
    // emoji-only rows alongside an emoji cap for users who previously enabled both legacy flags.
    minWords: (saved) => {
      if (saved.yt_hide_chat_emoji_only === true && saved.yt_hide_chat_emoji_spam === true) {
        return 1;
      }
      if (
        typeof saved.yt_hide_chat_emoji_only === 'boolean' ||
        typeof saved.yt_hide_chat_emoji_spam === 'boolean'
      ) {
        return 0;
      }
    },
  },
  showDockKey: 'yt_chat_show_filter_dock',
  messageSelector: YT_LIVE_CHAT_MESSAGE_SELECTOR,
  resolveMessageContainer,
  findListContainer: findItemsContainer,
  prehide: {
    styleId: HIDE_UNCHECKED_CHAT_STYLE_ID,
    checkedAttr: CHECKED_CHAT_ATTR,
  },
  onContainersChanged: (containers) => {
    for (const container of containers) {
      syncChatOffsetHeight(container);
    }
  },
  forEachChatEnv: (page, parentScope, onEnv) => {
    parentScope.add(
      page.env.onIframe((childEnv, frame) => {
        if (isChatFrame(frame)) {
          onEnv(childEnv);
        }
      }),
    );
  },
  cssToggles: YT_LIVE_CHAT_CSS_TOGGLES,
  tagPrefix: 'yt-chat',
  dockObstacleSelector: YT_LIVE_CHAT_OBSTACLE_SELECTOR,
});
