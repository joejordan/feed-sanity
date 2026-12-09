import type { DomEnvironment } from '../../../core/dom-env';
import type { OptionSpec } from '../../../core/options';
import type { Scope } from '../../../core/scope';
import type { FilterableItem, ItemFilterController } from '../../../features/shared/item-filters';
import type { ScopeHideReason } from '../../../features/shared/page-tally';
import type { QuickToggleSpec } from '../../../features/shared/quick-toggles';
import { addStyle } from '../../../core/dom';
import {
  classifyEmojiText,
  countUnicodeEmojis,
  countUnicodeEmojisUpTo,
  DEFAULT_EMOJI_SPAM_MAX,
  isEmojiOnlyText,
  normalizeEmojiSpamMax,
} from '../../../core/emoji';
import { createLogger } from '../../../core/log';
import { watchOptionChange, watchOptionScope } from '../../../core/options';
import { HIDDEN_ATTR } from '../../../core/surface';
import { parseKeywords } from '../../../features/shared/apply-filter-outcome';
import { createItemFilterController } from '../../../features/shared/item-filters';
import { createLazyItemSource } from '../../../features/shared/item-stream';
import {
  buildQuickToggleOptionSpecs,
  createQuickToggleGroup,
} from '../../../features/shared/quick-toggles';
import { createScopeFilterHost } from '../../../features/shared/scope-filter-bar';
import { defineYouTubeFeature } from '../feature';
import {
  YT_LIVE_CHAT_MESSAGE_SELECTOR,
  YT_LIVE_CHAT_OBSTACLE_SELECTOR,
  YT_LIVE_CHAT_PAID_SELECTOR,
  YT_LIVE_CHAT_REACTIONS_SELECTOR,
} from '../selectors';

export { countUnicodeEmojis, isEmojiOnlyText, normalizeEmojiSpamMax };

const log = createLogger('yt-live-chat');
const HIDE_CHAT_PAID_STYLE_ID = 'feed_sanity_yt_hide_chat_paid';
const HIDE_CHAT_REACTIONS_STYLE_ID = 'feed_sanity_yt_hide_chat_reactions';
const HIDE_UNCHECKED_CHAT_STYLE_ID = 'feed_sanity_yt_chat_prehide';
const CHECKED_CHAT_ATTR = 'data-feed-sanity-chat-checked';
const HIDE_UNCHECKED_CHAT_CSS = `${YT_LIVE_CHAT_MESSAGE_SELECTOR}:not([${CHECKED_CHAT_ATTR}]) { display: none !important; }`;
const CHAT_BOTTOM_SLACK_PX = 24;
const EMOTE_ALT_RE = /^:[a-zA-Z0-9_+-]+:$/;

interface ChatMessageItem extends FilterableItem {
  readonly container: Element | null;
}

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

/** Single-pass classifier returning `'emoji-spam'`, `'emoji-only'`, or `null`. */
function classifyChatEmoji(
  row: Element,
  hideEmojiOnly: boolean,
  hideEmojiSpam: boolean,
  emojiSpamMax: number,
): 'emoji-only' | 'emoji-spam' | null {
  if (!hideEmojiOnly && !hideEmojiSpam) {
    return null;
  }
  const container = resolveMessageContainer(row);
  if (!container) {
    return null;
  }
  if (!hideEmojiSpam) {
    return isEmojiOnlyContainer(container, container.textContent ?? '') ? 'emoji-only' : null;
  }
  const spamThreshold = emojiSpamMax + 1;
  if (!hideEmojiOnly) {
    const imgCount = countEmojiImagesUpTo(container, spamThreshold);
    if (imgCount >= spamThreshold) {
      return 'emoji-spam';
    }
    return imgCount +
      countUnicodeEmojisUpTo(container.textContent ?? '', spamThreshold - imgCount) >=
      spamThreshold
      ? 'emoji-spam'
      : null;
  }
  let imgCount = 0;
  let hasNonEmojiImg = false;
  if (container.childElementCount > 0) {
    for (const img of container.querySelectorAll('img')) {
      if (isEmojiImage(img)) {
        imgCount++;
        if (imgCount >= spamThreshold) {
          return 'emoji-spam';
        }
      } else {
        hasNonEmojiImg = true;
      }
    }
  }
  const text = container.textContent ?? '';
  if (hasNonEmojiImg) {
    return imgCount + countUnicodeEmojisUpTo(text, spamThreshold - imgCount) >= spamThreshold
      ? 'emoji-spam'
      : null;
  }
  const { unicodeCount, hasOtherText } = classifyEmojiText(text, spamThreshold - imgCount);
  if (imgCount + unicodeCount >= spamThreshold) {
    return 'emoji-spam';
  }
  return !hasOtherText && (imgCount > 0 || unicodeCount > 0) ? 'emoji-only' : null;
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

function findItemsContainer(row: Element): Element | null {
  return row.parentElement?.id === 'items' ? row.parentElement : row.closest('#items');
}

function isHtmlElement(el: Element | null): el is HTMLElement {
  return el !== null && el.nodeType === 1 && 'style' in el;
}

/**
 * Lazy `ItemFilterSource` for one YouTube Live Chat iframe: pre-hides unchecked
 * rows via `HIDE_UNCHECKED_CHAT_CSS` while active, caches `ChatMessageItem`s and
 * `#items` containers, and coalesces late Polymer `#message` child mutations
 * without adding duplicate `MutationObserver`s. Tears down completely when idle.
 */
function createChatMessageStream(
  childEnv: DomEnvironment,
  lifecycle: {
    readonly onStart: () => void;
    readonly onRemoved: (row: HTMLElement) => void;
    readonly onStop: (containers: readonly Element[]) => void;
  },
) {
  const rows = new Map<HTMLElement, ChatMessageItem>();
  const itemsContainers = new Map<Element, number>();

  const releaseRow = (row: HTMLElement): void => {
    const existing = rows.get(row);
    rows.delete(row);
    const container = existing?.container;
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

  const retainRow = (row: HTMLElement): ChatMessageItem => {
    if (rows.has(row)) {
      releaseRow(row);
    }
    const container = findItemsContainer(row);
    const item: ChatMessageItem = { element: row, id: row.id || null, container };
    rows.set(row, item);
    if (container) {
      itemsContainers.set(container, (itemsContainers.get(container) ?? 0) + 1);
    }
    return item;
  };

  const findTrackedRow = (el: Element): HTMLElement | null => {
    if (isHtmlElement(el) && rows.has(el)) {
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
        if (isHtmlElement(cur) && rows.has(cur)) {
          return cur;
        }
      }
      return null;
    }
    return null;
  };

  const { source } = createLazyItemSource<ChatMessageItem>(log, (hub) => {
    lifecycle.onStart();
    const stopPrehideStyle = addStyle(
      HIDE_UNCHECKED_CHAT_STYLE_ID,
      HIDE_UNCHECKED_CHAT_CSS,
      childEnv.doc,
    );
    const pendingMutated = new Set<HTMLElement>();
    let mutationFlushQueued = false;

    const flushMutated = (): void => {
      mutationFlushQueued = false;
      if (!hub.isStarted() || pendingMutated.size === 0) {
        pendingMutated.clear();
        return;
      }
      const batch = [...pendingMutated];
      pendingMutated.clear();
      for (const row of batch) {
        if (!hub.isStarted()) {
          break;
        }
        const cached = rows.get(row);
        if (cached && row.isConnected) {
          const nextId = row.id || null;
          if (nextId === cached.id) {
            hub.upsert(row, cached);
          } else {
            const refreshed: ChatMessageItem = { ...cached, id: nextId };
            rows.set(row, refreshed);
            hub.upsert(row, refreshed);
          }
        }
      }
    };

    const stopWatch = childEnv.watch(YT_LIVE_CHAT_MESSAGE_SELECTOR, {
      added: (el) => {
        if (!isHtmlElement(el)) {
          return;
        }
        hub.upsert(el, retainRow(el));
      },
      removed: (el) => {
        if (!isHtmlElement(el)) {
          return;
        }
        pendingMutated.delete(el);
        releaseRow(el);
        el.removeAttribute(CHECKED_CHAT_ATTR);
        lifecycle.onRemoved(el);
        hub.evict(el);
      },
    });

    // Coalesce late Polymer `#message` hydration (Text nodes or emote `<img>` elements) and
    // recycled-row child swaps without duplicating MutationObservers or walking outside `#items`.
    const stopTree = childEnv.watcher.watchTree({
      mutated: (parent) => {
        if (rows.size === 0 || itemsContainers.has(parent)) {
          return;
        }
        const row = findTrackedRow(parent);
        if (!row) {
          return;
        }
        pendingMutated.add(row);
        if (!mutationFlushQueued) {
          mutationFlushQueued = true;
          queueMicrotask(flushMutated);
        }
      },
    });

    return () => {
      mutationFlushQueued = false;
      pendingMutated.clear();
      stopTree();
      stopWatch();
      stopPrehideStyle();
      for (const row of rows.keys()) {
        row.removeAttribute(CHECKED_CHAT_ATTR);
      }
      const stoppedContainers = [...itemsContainers.keys()];
      rows.clear();
      itemsContainers.clear();
      lifecycle.onStop(stoppedContainers);
    };
  });

  return {
    source,
    containerOf: (row: HTMLElement): Element | null => rows.get(row)?.container ?? null,
    containers: (): Iterable<Element> => itemsContainers.keys(),
  };
}

const CHAT_FILTER_TOGGLES: readonly QuickToggleSpec[] = [
  {
    id: 'emoji-only',
    optionKey: 'yt_hide_chat_emoji_only',
    section: 'Live Chat',
    group: 'Chat Filtering',
    title: 'Hide emoji-only messages',
    description:
      'Automatically hide Live Chat comments that contain only emojis or YouTube emotes without any text.',
    keywords: ['emoji', 'emote', 'emotes', 'spam', 'chat', 'filter', 'icons', 'stickers'],
  },
  {
    id: 'emoji-spam',
    optionKey: 'yt_hide_chat_emoji_spam',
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
  },
  {
    id: 'paid',
    optionKey: 'yt_hide_chat_paid',
    section: 'Live Chat',
    group: 'Live Streams',
    title: 'Hide Super Chats, Jewels & ticker',
    description:
      'Hide paid Super Chat messages, Jewels gift rows, and the top paid ticker inside Live Chat.',
    keywords: ['super chat', 'jewels', 'gifts', 'ticker', 'paid', 'monetization'],
  },
  {
    id: 'reactions',
    optionKey: 'yt_hide_chat_reactions',
    section: 'Live Chat',
    group: 'Live Streams',
    title: 'Hide floating Live Chat reactions',
    description: 'Hide the floating emoji fountain and reaction panel inside Live Chat.',
    keywords: ['reactions', 'emoji', 'hearts', 'fountain', 'chat'],
  },
];

const CHAT_OPTIONS: Record<string, OptionSpec> = {
  ...buildQuickToggleOptionSpecs(CHAT_FILTER_TOGGLES),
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
  yt_chat_show_filter_dock: {
    section: 'Live Chat',
    group: 'Chat Filtering',
    title: 'Show floating Live Chat filter dock',
    description:
      'Show a compact lower-right filter pill inside Live Chat with live filtered counts and quick toggles.',
    keywords: ['dock', 'floating', 'toolbar', 'pill', 'counter', 'chat'],
    default: true,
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
};

function isMessageToggleKey(key: string): boolean {
  return key === 'yt_hide_chat_emoji_only' || key === 'yt_hide_chat_emoji_spam';
}

/**
 * YouTube Live Chat controls operating cleanly inside the same-origin
 * `iframe#chatframe.contentDocument` (via `DomEnvironment.onIframe`) with zero
 * WebSocket tapping, strict `#items` scoping so pinned banners stay intact,
 * unified `ScopeLedger` + compact floating dock, and zero idle frame setups or
 * observers when all message filters are inactive.
 */
export default defineYouTubeFeature({
  id: 'yt_live_chat',
  options: CHAT_OPTIONS,
  setup({ page, options, data, scope }) {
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

    let emojiSpamMax = normalizeEmojiSpamMax(Number(options.get('yt_chat_emoji_spam_max')));
    let rawKeywords = String(options.get('yt_chat_keywords') ?? '');
    let keywords: readonly string[] = parseKeywords(rawKeywords);
    let showDock = options.get('yt_chat_show_filter_dock') === true;

    let messageFilterScope: Scope | undefined;
    const frameControllers = new Set<{
      readonly controller: ItemFilterController;
      readonly flushDock: () => void;
    }>();

    const toggles = createQuickToggleGroup(options, scope, CHAT_FILTER_TOGGLES, {
      onAfterToggle: (key) => {
        if (!isMessageToggleKey(key)) {
          return;
        }
        for (const entry of frameControllers) {
          entry.controller.setPaused(false);
        }
      },
      onChange: (key) => {
        if (isMessageToggleKey(key)) {
          syncMessageFilters();
        } else {
          for (const entry of frameControllers) {
            entry.flushDock();
          }
        }
      },
    });

    const hasMessageRules = (): boolean =>
      toggles.isEnabled('yt_hide_chat_emoji_only') ||
      toggles.isEnabled('yt_hide_chat_emoji_spam') ||
      keywords.length > 0;

    const attachMessageFilterFrame = (childEnv: DomEnvironment, frameScope: Scope): void => {
      // Snapshots each evaluated row's pre-hide visibility during `shouldBuiltInHide`
      // so `onFlush` can stamp `CHECKED_CHAT_ATTR` after `applyFilterOutcome` and only
      // sync `#item-offset` when visibility actually changed.
      const pendingCheck = new Map<HTMLElement, boolean>();
      const lastHiddenRows = new Set<HTMLElement>();
      const dirtyContainers = new Set<Element>();
      const pendingStopContainers = new Set<Element>();
      let needInitialOffsetSync = false;

      const flushContainers = (containers: Set<Element>): void => {
        for (const container of containers) {
          syncChatOffsetHeight(container);
        }
        containers.clear();
      };

      // Registered FIRST so LIFO `frameScope.dispose()` runs it LAST — after `controller`
      // and `chatStream` have removed every hidden mark and pre-hide style — letting us
      // re-sync `#item-offset` to the true restored height when all chat filters disable.
      frameScope.add(() => {
        if (pendingStopContainers.size > 0) {
          flushContainers(pendingStopContainers);
        }
      });

      const chatStream = createChatMessageStream(childEnv, {
        onStart: () => {
          needInitialOffsetSync = true;
        },
        onRemoved: (row) => {
          pendingCheck.delete(row);
          lastHiddenRows.delete(row);
        },
        onStop: (containers) => {
          pendingCheck.clear();
          lastHiddenRows.clear();
          needInitialOffsetSync = false;
          for (const container of containers) {
            pendingStopContainers.add(container);
          }
        },
      });

      const controller = createItemFilterController<ChatMessageItem, ScopeHideReason | null>({
        source: chatStream.source,
        data,
        scope: frameScope,
        badge: () => undefined,
        itemNoun: 'message',
        pierceShadow: false,
        useCustomFilters: false,
        hasBuiltInRules: hasMessageRules,
        shouldBuiltInHide: (item) => {
          const row = item.element;
          const wasChecked = row.hasAttribute(CHECKED_CHAT_ATTR);
          pendingCheck.set(row, wasChecked && !lastHiddenRows.has(row));

          const emojiReason = classifyChatEmoji(
            row,
            toggles.isEnabled('yt_hide_chat_emoji_only'),
            toggles.isEnabled('yt_hide_chat_emoji_spam'),
            emojiSpamMax,
          );
          if (emojiReason !== null) {
            return emojiReason;
          }
          if (keywords.length > 0) {
            const text = (row.textContent ?? '').toLowerCase();
            if (keywords.some((kw) => text.includes(kw))) {
              return 'keyword';
            }
          }
          return null;
        },
        classifyHidden: (_item, result) =>
          result.builtInReason === 'keyword' ? 'custom' : 'other',
      });

      // Runs after every `applyFilterOutcome` child scope has applied/removed `HIDDEN_ATTR`
      // so `#item-offset` always measures final height (including pause/resume transitions).
      frameScope.add(
        controller.onFlush(() => {
          if (
            pendingCheck.size === 0 &&
            pendingStopContainers.size === 0 &&
            !needInitialOffsetSync
          ) {
            return;
          }
          for (const [row, wasVisible] of pendingCheck) {
            if (!row.isConnected) {
              lastHiddenRows.delete(row);
              continue;
            }
            if (!row.hasAttribute(CHECKED_CHAT_ATTR)) {
              row.setAttribute(CHECKED_CHAT_ATTR, '');
            }
            const isHidden = row.getAttribute(HIDDEN_ATTR) === 'none';
            if (isHidden) {
              lastHiddenRows.add(row);
            } else {
              lastHiddenRows.delete(row);
            }
            if (wasVisible !== !isHidden) {
              const container = chatStream.containerOf(row);
              if (container) {
                dirtyContainers.add(container);
              }
            }
          }
          pendingCheck.clear();
          if (needInitialOffsetSync) {
            needInitialOffsetSync = false;
            for (const container of chatStream.containers()) {
              dirtyContainers.add(container);
            }
          }
          for (const container of pendingStopContainers) {
            dirtyContainers.add(container);
          }
          pendingStopContainers.clear();
          flushContainers(dirtyContainers);
        }),
      );

      const dockHost = createScopeFilterHost({
        doc: childEnv.doc,
        scope: frameScope,
        env: childEnv,
        controller,
        config: {
          mode: 'floating',
          tagPrefix: 'yt-chat',
          popoverId: 'fs-yt-chat-popover',
          nounSingular: 'message',
          nounPlural: 'messages',
          scopeTitle: 'Live Chat',
          dockObstacleSelector: YT_LIVE_CHAT_OBSTACLE_SELECTOR,
        },
        shouldMount: () => showDock && (controller.isPaused() || controller.ledger.totalCount > 0),
        canSchedule: () => showDock,
        getExtraState: () => ({
          extraToggles: toggles.dockItems(),
        }),
      });

      const entry = {
        controller,
        flushDock: () => dockHost.flush(),
      };
      frameControllers.add(entry);
      frameScope.add(() => {
        frameControllers.delete(entry);
      });

      controller.sync();
      dockHost.flush();
    };

    const syncMessageFilters = (): void => {
      if (!hasMessageRules()) {
        messageFilterScope?.dispose();
        messageFilterScope = undefined;
        return;
      }
      if (messageFilterScope) {
        for (const entry of frameControllers) {
          entry.controller.sync();
          entry.flushDock();
        }
        return;
      }
      if (scope.disposed) {
        return;
      }
      messageFilterScope = scope.child();
      onChatFrame(messageFilterScope, attachMessageFilterFrame);
    };

    watchOptionChange(options, scope, 'yt_chat_emoji_spam_max', (val) => {
      const next = normalizeEmojiSpamMax(Number(val));
      if (next === emojiSpamMax) {
        return;
      }
      emojiSpamMax = next;
      if (toggles.isEnabled('yt_hide_chat_emoji_spam')) {
        syncMessageFilters();
      }
    });

    watchOptionChange(options, scope, 'yt_chat_keywords', (val) => {
      const nextRaw = String(val ?? '');
      if (nextRaw === rawKeywords) {
        return;
      }
      rawKeywords = nextRaw;
      keywords = parseKeywords(rawKeywords);
      syncMessageFilters();
    });

    watchOptionChange(options, scope, 'yt_chat_show_filter_dock', (val) => {
      const next = val === true;
      if (next === showDock) {
        return;
      }
      showDock = next;
      for (const entry of frameControllers) {
        entry.flushDock();
      }
    });

    syncMessageFilters();
  },
});
