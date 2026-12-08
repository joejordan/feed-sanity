// Virtualized-aware Truth Social status reader built on semantic DOM observation
// (zero MAIN-world bridge, strictly Trusted Types safe).
//
// Tracks `div[data-testid="status"]` elements across feeds, profiles, groups,
// search results, post threads, and the Watch viewer. Resolves the enclosing
// `react-virtuoso` `[data-index]` wrapper as the hide target so hiding collapses
// items to 1 px without triggering Virtuoso's zero-size warning, and re-parses
// recycled DOM nodes whenever `[data-id]`, text, media, or counts mutate.

import type { FeedStats } from '../../capabilities';
import type { ContentSignals } from '../../core/content-signals';
import type { DomEnvironment } from '../../core/dom-env';
import type { FilterFields } from '../../core/filter-engine';
import type { Locate } from '../../core/locator';
import type { FilterableItem, ItemFilterSource } from '../../features/shared/item-filters';
import { classifyContentSignals, classifyUrl } from '../../core/content-signals';
import { deepTextContent } from '../../core/dom';
import { createLazyFields, listPart } from '../../core/filter-engine';
import { callSafely, Listeners } from '../../core/listeners';
import { createLogger } from '../../core/log';
import { OWN_ATTR } from '../../core/surface';
import { truthSocialPageType } from './page';
import {
  TS_ACCOUNT_SELECTOR,
  TS_ACTION_BAR_SELECTOR,
  TS_MARKUP_SELECTOR,
  TS_MEDIA_IMAGE_SELECTOR,
  TS_QUOTED_STATUS_SELECTOR,
  TS_STATUS,
  TS_STATUS_CONTENT_SELECTOR,
  TS_STATUS_SELECTOR,
  TS_VIDEO_CONTAINER_SELECTOR,
  TS_VIRTUOSO_ITEM_SELECTOR,
} from './selectors';

const log = createLogger('truthsocial-statuses');

export type TruthSocialStatusKind = 'post' | 'reply' | 'group';

export interface TruthSocialStatus extends FilterableItem {
  /** Hide target element (`[data-index]` wrapper inside Virtuoso, or the status card). */
  readonly element: HTMLElement;
  /** The inner `div[data-testid="status"]` element. */
  readonly statusElement: HTMLElement;
  /** Whether `element` is a `react-virtuoso` `[data-index]` wrapper requiring 1 px collapse. */
  readonly isVirtualized: boolean;
  readonly id: string | null;
  readonly kind: TruthSocialStatusKind;
  readonly isReply: boolean;
  readonly isGroup: boolean;
  readonly isAd: boolean;
  readonly isBoosted: boolean;
  readonly isReTruth: boolean;
  readonly isQuoted: boolean;
  readonly hasPoll: boolean;
  readonly hasLinkCard: boolean;
  readonly isVerified: boolean;
  readonly isPremium: boolean;
  readonly author: string | null;
  readonly authorName: string | null;
  readonly bodyText: string;
  readonly hashtags: readonly string[];
  readonly mentions: readonly string[];
  readonly linkUrls: readonly string[];
  readonly linkCardText: string | null;
  readonly quotedText: string | null;
  readonly imageCount: number;
  readonly hasImage: boolean;
  readonly hasVideo: boolean;
  readonly mediaCount: number;
  /** Canonical content-shield signal snapshot for unified built-in filtering. */
  readonly signals: ContentSignals;
  readonly replies: number | null;
  readonly retruths: number | null;
  readonly likes: number | null;
  readonly postedAt: Date | null;
  readonly signature: string;
  readonly readLowerText: () => string;
  readonly readFields: () => FilterFields;
}

const STATUS_TEXT_PARTS: readonly string[] = ['text', 'body', 'link_card', 'quoted_text'];
// Exclude @mentions, #hashtags, and inline URLs when measuring genuine written prose.
const NON_PROSE_EXCLUDE_SELECTOR = 'span.h-card, a.mention, a.hashtag, a[href]';
const DEFAULT_TS_HOSTNAME = 'truthsocial.com';

const MONTH_INDEX: Readonly<Record<string, number>> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

const TITLE_TIMESTAMP_RE =
  /^([A-Za-z]{3})\s+(\d{1,2}),\s+(\d{4}),\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i;

/**
 * Parses Truth Social's `time[title]` format (`"Dec 07, 2026, 1:23 PM"`) or an
 * ISO `datetime` fallback into a `Date`. Returns `null` when absent or invalid.
 */
export function parseTruthSocialTimestamp(raw: string | null | undefined): Date | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const match = TITLE_TIMESTAMP_RE.exec(trimmed);
  if (match) {
    const month = MONTH_INDEX[(match[1] ?? '').toLowerCase()];
    const day = Number.parseInt(match[2] ?? '', 10);
    const year = Number.parseInt(match[3] ?? '', 10);
    let hour = Number.parseInt(match[4] ?? '', 10);
    const minute = Number.parseInt(match[5] ?? '', 10);
    const second = match[6] ? Number.parseInt(match[6], 10) : 0;
    const meridiem = (match[7] ?? '').toUpperCase();
    if (month === undefined || hour < 1 || hour > 12 || minute > 59 || day < 1 || day > 31) {
      return null;
    }
    if (meridiem === 'AM') {
      hour = hour === 12 ? 0 : hour;
    } else {
      hour = hour === 12 ? 12 : hour + 12;
    }
    const date = new Date(year, month, day, hour, minute, second);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

/**
 * Parses compact engagement counts (`"46"`, `"1,234"`, `"1.6k"`, `"8.07k"`, `"1.2M"`).
 * Returns `null` when empty or not numeric.
 */
export function parseCompactCount(raw: string | null | undefined): number | null {
  if (!raw) {
    return null;
  }
  const cleaned = raw.trim().replaceAll(',', '');
  if (!cleaned) {
    return null;
  }
  const match = /^(\d+(?:\.\d+)?)\s*([kmb])?$/i.exec(cleaned);
  if (!match?.[1]) {
    return null;
  }
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num)) {
    return null;
  }
  const suffix = (match[2] ?? '').toLowerCase();
  if (suffix === 'k') {
    return Math.round(num * 1000);
  }
  if (suffix === 'm') {
    return Math.round(num * 1_000_000);
  }
  if (suffix === 'b') {
    return Math.round(num * 1_000_000_000);
  }
  return Math.round(num);
}

/** Returns the first descendant matching `selector` outside `quotedEl` (O(1) fast path when unquoted). */
function queryTopLevel<T extends Element = Element>(
  statusRoot: Element,
  selector: string,
  quotedEl: Element | null,
): T | null {
  if (!quotedEl) {
    return statusRoot.querySelector<T>(selector);
  }
  for (const el of statusRoot.querySelectorAll<T>(selector)) {
    if (!quotedEl.contains(el)) {
      return el;
    }
  }
  return null;
}

/** Counts descendants matching `selector` outside `quotedEl`. */
function countTopLevel(statusRoot: Element, selector: string, quotedEl: Element | null): number {
  const matches = statusRoot.querySelectorAll(selector);
  if (!quotedEl) {
    return matches.length;
  }
  let count = 0;
  for (const el of matches) {
    if (!quotedEl.contains(el)) {
      count++;
    }
  }
  return count;
}

/**
 * Resolves the hideable wrapper for a `div[data-testid="status"]`:
 * - Inside `react-virtuoso`, returns the direct `[data-index]` wrapper so
 *   hiding collapses it cleanly to 1 px.
 * - Outside Virtuoso, returns the status card itself.
 */
export function resolveStatusContainer(statusElement: HTMLElement): {
  readonly element: HTMLElement;
  readonly isVirtualized: boolean;
} {
  const virtuosoItem = statusElement.closest<HTMLElement>(TS_VIRTUOSO_ITEM_SELECTOR);
  if (virtuosoItem) {
    return { element: virtuosoItem, isVirtualized: true };
  }
  return { element: statusElement, isVirtualized: false };
}

function readHandleFromHref(href: string | null | undefined): string | null {
  if (!href) {
    return null;
  }
  const match = /^\/@([A-Za-z0-9_.-]+)(?:\/|$)/.exec(href.trim());
  return match?.[1] ?? null;
}

function extractMarkupEntities(
  markupEl: Element | null,
  currentHostname: string,
): {
  readonly hashtags: readonly string[];
  readonly mentions: readonly string[];
  readonly externalLinkUrls: Set<string>;
  readonly internalLinkUrls: Set<string>;
} {
  const hashtagSet = new Set<string>();
  const mentionSet = new Set<string>();
  const externalLinkUrls = new Set<string>();
  const internalLinkUrls = new Set<string>();
  if (!markupEl) {
    return { hashtags: [], mentions: [], externalLinkUrls, internalLinkUrls };
  }
  for (const anchor of markupEl.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = anchor.getAttribute('href') ?? '';
    const text = (anchor.textContent ?? '').trim();
    if (anchor.classList.contains('hashtag') || text.startsWith('#')) {
      const tag = text.replace(/^#/, '').trim();
      if (tag) {
        hashtagSet.add(tag);
      }
    } else if (anchor.classList.contains('mention') || anchor.closest('span.h-card') !== null) {
      const handle = readHandleFromHref(href) ?? text.replace(/^@/, '').trim();
      if (handle) {
        mentionSet.add(handle);
      }
    } else {
      const { kind, resolvedUrl } = classifyUrl(href, currentHostname);
      if (kind === 'external' && resolvedUrl) {
        externalLinkUrls.add(resolvedUrl);
      } else if (kind === 'internal' && resolvedUrl) {
        internalLinkUrls.add(resolvedUrl);
      }
    }
  }
  return {
    hashtags: [...hashtagSet],
    mentions: [...mentionSet],
    externalLinkUrls,
    internalLinkUrls,
  };
}

function readActionBarCounts(
  statusRoot: Element,
  quotedEl: Element | null,
): {
  readonly replies: number | null;
  readonly retruths: number | null;
  readonly likes: number | null;
} {
  const bar = queryTopLevel(statusRoot, TS_ACTION_BAR_SELECTOR, quotedEl);
  if (!bar) {
    return { replies: null, retruths: null, likes: null };
  }
  let replies: number | null = null;
  let retruths: number | null = null;
  let likes: number | null = null;
  for (const btn of bar.querySelectorAll('button')) {
    const label = (btn.getAttribute('aria-label') ?? '').toLowerCase();
    const count = parseCompactCount(btn.textContent) ?? 0;
    if (label.startsWith('reply')) {
      replies = count;
    } else if (label.includes('retruth')) {
      retruths = count;
    } else if (label.includes('like')) {
      likes = count;
    }
  }
  return { replies, retruths, likes };
}

function detectReTruth(statusRoot: Element, container: HTMLElement): boolean {
  // `container` is always `statusRoot` or an ancestor, so querying it subsumes `statusRoot`.
  if (
    container.querySelector('[data-testid="reblog-header"], [data-testid="retruth-header"]') !==
    null
  ) {
    return true;
  }
  const prevSibling = statusRoot.previousElementSibling;
  if (prevSibling && /\bReTruthed\b/i.test(prevSibling.textContent ?? '')) {
    return true;
  }
  const firstChild = statusRoot.firstElementChild;
  if (
    firstChild &&
    !firstChild.matches('.status-public, .status-reply, .status-group') &&
    /\bReTruthed\b/i.test(firstChild.textContent ?? '')
  ) {
    return true;
  }
  return false;
}

function collectStatusTypeFlags(flagsInput: {
  readonly kind: TruthSocialStatusKind;
  readonly isAd: boolean;
  readonly isBoosted: boolean;
  readonly isReTruth: boolean;
  readonly isQuoted: boolean;
  readonly hasPoll: boolean;
  readonly hasLinkCard: boolean;
  readonly isVerified: boolean;
  readonly isPremium: boolean;
  readonly signals: ContentSignals;
}): readonly string[] {
  const { signals } = flagsInput;
  const flags: string[] = [flagsInput.kind];
  if (flagsInput.isAd) {
    flags.push('ad');
  }
  if (flagsInput.isBoosted) {
    flags.push('boosted');
  }
  if (flagsInput.isReTruth) {
    flags.push('retruth');
  }
  if (flagsInput.isQuoted) {
    flags.push('quote');
  }
  if (flagsInput.hasPoll) {
    flags.push('poll');
  }
  if (flagsInput.hasLinkCard) {
    flags.push('link-card');
  }
  if (signals.hasExternalLink) {
    flags.push('external-link');
  }
  if (signals.hasInternalLink) {
    flags.push('internal-link');
  }
  if (signals.hasImage) {
    flags.push('image');
  }
  if (signals.hasVideo) {
    flags.push('video');
  }
  flags.push(signals.hasMedia ? 'media' : 'text-only');
  if (signals.isMediaOnly) {
    flags.push('media-only');
  }
  if (signals.isMediaOnly && signals.hasImage && !signals.hasVideo) {
    flags.push('image-only');
  }
  if (signals.isTagOnly) {
    flags.push('tag-only');
  }
  if (signals.isEmojiOnly) {
    flags.push('emoji-only');
  }
  if (flagsInput.isVerified) {
    flags.push('verified');
  }
  if (flagsInput.isPremium) {
    flags.push('premium');
  }
  return flags;
}

/** Reads a complete `TruthSocialStatus` metadata snapshot from a `div[data-testid="status"]`. */
export function buildTruthSocialStatus(statusElement: HTMLElement): TruthSocialStatus {
  const { element, isVirtualized } = resolveStatusContainer(statusElement);
  // Query quoted status once up front so all top-level queries fast-path when unquoted.
  const quotedEl = statusElement.querySelector(TS_QUOTED_STATUS_SELECTOR);
  const inner =
    statusElement.querySelector<HTMLElement>('.status-public, .status-reply, .status-group') ??
    statusElement.querySelector<HTMLElement>('[data-id]');

  const isReply =
    statusElement.classList.contains('status-reply') ||
    inner?.classList.contains('status-reply') === true;
  const isGroup =
    statusElement.classList.contains('status-group') ||
    inner?.classList.contains('status-group') === true;
  let kind: TruthSocialStatusKind = 'post';
  if (isReply) {
    kind = 'reply';
  } else if (isGroup) {
    kind = 'group';
  }

  const accountEl = queryTopLevel(statusElement, TS_ACCOUNT_SELECTOR, quotedEl);
  const profileLink = accountEl?.querySelector<HTMLAnchorElement>('a[href^="/@"]') ?? null;
  const author = readHandleFromHref(profileLink?.getAttribute('href'));
  const authorName =
    profileLink?.querySelector('p')?.textContent?.trim() ||
    profileLink?.textContent?.trim() ||
    null;
  const isVerified = Boolean(accountEl?.querySelector('[data-testid="verified-badge"]'));
  const isPremium = Boolean(accountEl?.querySelector('[data-testid="premium-badge"]'));

  let id =
    inner?.getAttribute('data-id')?.trim() || /^status-(\d+)$/.exec(statusElement.id)?.[1] || null;
  if (!id && accountEl) {
    const postLink = accountEl.querySelector<HTMLAnchorElement>('a[href*="/posts/"]');
    id = /\/posts\/(\d+)/.exec(postLink?.getAttribute('href') ?? '')?.[1] ?? null;
  }

  const timeEl = accountEl?.querySelector('time') ?? queryTopLevel(statusElement, 'time', quotedEl);
  const postedAt =
    parseTruthSocialTimestamp(timeEl?.getAttribute('title')) ??
    parseTruthSocialTimestamp(timeEl?.getAttribute('datetime'));

  const contentEl = queryTopLevel(statusElement, TS_STATUS_CONTENT_SELECTOR, quotedEl);
  const markupEl =
    contentEl?.querySelector(TS_MARKUP_SELECTOR) ??
    queryTopLevel(statusElement, TS_MARKUP_SELECTOR, quotedEl);
  const bodyText = (markupEl?.textContent ?? '').replaceAll(/\s+/g, ' ').trim();
  const hasMarkupElements = markupEl !== null && markupEl.firstElementChild !== null;
  const writtenText = hasMarkupElements
    ? deepTextContent(markupEl, {
        excludeSelector: NON_PROSE_EXCLUDE_SELECTOR,
        pierceShadow: false,
      }).replaceAll(/\s+/g, ' ')
    : bodyText;

  const {
    hashtags,
    mentions,
    externalLinkUrls: externalLinkSet,
    internalLinkUrls: internalLinkSet,
  } = hasMarkupElements
    ? extractMarkupEntities(markupEl, DEFAULT_TS_HOSTNAME)
    : {
        hashtags: [] as string[],
        mentions: [] as string[],
        externalLinkUrls: new Set<string>(),
        internalLinkUrls: new Set<string>(),
      };

  let cardTitleEl: Element | null = null;
  let cardDescEl: Element | null = null;
  let cardImageEl: Element | null = null;
  let hasPoll = false;
  let isBoosted = false;
  for (const el of statusElement.querySelectorAll(
    '[data-testid="status-card-title"], [data-testid="status-card-description"], [data-testid="status-card-image"], [data-testid="poll"], [data-testid="boost-status-badge"]',
  )) {
    if (quotedEl?.contains(el)) {
      continue;
    }
    switch (el.getAttribute('data-testid')) {
      case 'status-card-title':
        cardTitleEl ??= el;
        break;
      case 'status-card-description':
        cardDescEl ??= el;
        break;
      case 'status-card-image':
        cardImageEl ??= el;
        break;
      case 'poll':
        hasPoll = true;
        break;
      case 'boost-status-badge':
        isBoosted = true;
        break;
    }
  }
  const cardTitle = cardTitleEl?.textContent?.trim() ?? '';
  const cardDesc = cardDescEl?.textContent?.trim() ?? '';
  const hasLinkCard = cardImageEl !== null || cardTitle.length > 0 || cardDesc.length > 0;
  const linkCardText = [cardTitle, cardDesc].filter(Boolean).join(' ') || null;
  let cardFallbackExternal = false;
  if (hasLinkCard) {
    const cardHref = (cardTitleEl ?? cardImageEl ?? cardDescEl)
      ?.closest<HTMLAnchorElement>('a[href]')
      ?.getAttribute('href');
    const classified = classifyUrl(cardHref, DEFAULT_TS_HOSTNAME);
    if (classified.kind === 'internal' && classified.resolvedUrl) {
      internalLinkSet.add(classified.resolvedUrl);
    } else if (classified.kind === 'external' && classified.resolvedUrl) {
      externalLinkSet.add(classified.resolvedUrl);
    } else {
      // Link preview card without an explicit anchor href represents an external preview URL.
      cardFallbackExternal = true;
    }
  }

  const isQuoted = quotedEl !== null;
  const quotedText =
    quotedEl?.querySelector(TS_MARKUP_SELECTOR)?.textContent?.replaceAll(/\s+/g, ' ').trim() ||
    null;

  const imageCount = countTopLevel(statusElement, TS_MEDIA_IMAGE_SELECTOR, quotedEl);
  const hasImage = imageCount > 0;
  const hasVideo =
    queryTopLevel(
      statusElement,
      `${TS_VIDEO_CONTAINER_SELECTOR}, video[data-testid="video"]`,
      quotedEl,
    ) !== null;
  const mediaCount = imageCount + (hasVideo ? 1 : 0);

  const isAd =
    isBoosted ||
    statusElement.closest('[data-testid="ad-status-container"]') !== null ||
    element.querySelector('[data-testid="ad-status-container"]') !== null;
  const isReTruth = detectReTruth(statusElement, element);

  const linkUrls = [...externalLinkSet, ...internalLinkSet];
  const signals = classifyContentSignals({
    writtenText,
    hasImage,
    hasVideo,
    isQuoted,
    hasLinkCard,
    externalLinkCount: externalLinkSet.size + (cardFallbackExternal ? 1 : 0),
    internalLinkCount: internalLinkSet.size,
    mentionCount: mentions.length,
    hashtagCount: hashtags.length,
  });

  const { replies, retruths, likes } = readActionBarCounts(statusElement, quotedEl);

  const signature = [
    id ?? '',
    kind,
    author ?? '',
    bodyText,
    String(imageCount),
    hasVideo ? '1' : '0',
    String(signals.mentionCount),
    String(signals.hashtagCount),
    String(signals.externalLinkCount),
    String(signals.internalLinkCount),
    isAd ? '1' : '0',
    isBoosted ? '1' : '0',
    isReTruth ? '1' : '0',
    isQuoted ? '1' : '0',
    quotedText ?? '',
    hasLinkCard ? '1' : '0',
    linkCardText ?? '',
    hasPoll ? '1' : '0',
    isVerified ? '1' : '0',
    isPremium ? '1' : '0',
    String(likes ?? ''),
    String(retruths ?? ''),
    String(replies ?? ''),
  ].join('|');

  let cachedCombined: string | undefined;
  const readCombinedText = (): string => {
    cachedCombined ??= [
      authorName,
      author ? `@${author}` : null,
      bodyText,
      linkCardText,
      quotedText,
    ]
      .filter(Boolean)
      .join(' ');
    return cachedCombined;
  };
  let cachedLower: string | undefined;
  const readLowerText = (): string => {
    cachedLower ??= readCombinedText().toLowerCase();
    return cachedLower;
  };

  let cachedTypes: readonly string[] | undefined;
  const readTypes = (): readonly string[] => {
    cachedTypes ??= collectStatusTypeFlags({
      kind,
      isAd,
      isBoosted,
      isReTruth,
      isQuoted,
      hasPoll,
      hasLinkCard,
      isVerified,
      isPremium,
      signals,
    });
    return cachedTypes;
  };

  let cachedFields: FilterFields | undefined;
  const readFields = (): FilterFields => {
    cachedFields ??= createLazyFields(
      {
        text: readCombinedText,
        body: () => bodyText || null,
        author: () => {
          const parts = [author, authorName].filter((v): v is string => Boolean(v));
          return listPart(parts);
        },
        hashtags: () => listPart(hashtags),
        mentions: () => listPart(mentions),
        link_urls: () => listPart(linkUrls),
        link_card: () => linkCardText,
        quoted_text: () => quotedText,
        type: () => listPart(readTypes()),
        likes: () => (likes === null ? null : String(likes)),
        retruths: () => (retruths === null ? null : String(retruths)),
        replies: () => (replies === null ? null : String(replies)),
        emoji_count: () => String(signals.emojiCount),
        media_count: () => String(mediaCount),
        word_count: () => String(signals.wordCount),
        mention_count: () => String(signals.mentionCount),
        hashtag_count: () => String(signals.hashtagCount),
        external_link_count: () => String(signals.externalLinkCount),
        internal_link_count: () => String(signals.internalLinkCount),
      },
      STATUS_TEXT_PARTS,
    );
    return cachedFields;
  };

  return {
    element,
    statusElement,
    isVirtualized,
    id,
    kind,
    isReply,
    isGroup,
    isAd,
    isBoosted,
    isReTruth,
    isQuoted,
    hasPoll,
    hasLinkCard,
    isVerified,
    isPremium,
    author,
    authorName,
    bodyText,
    hashtags,
    mentions,
    linkUrls,
    linkCardText,
    quotedText,
    imageCount,
    hasImage,
    hasVideo,
    mediaCount,
    signals,
    replies,
    retruths,
    likes,
    postedAt,
    signature,
    readLowerText,
    readFields,
  };
}

function isFocalPostOnPermalink(statusEl: HTMLElement): boolean {
  if (!location.pathname.startsWith('/@') || truthSocialPageType() !== 'post') {
    return false;
  }
  const { element, isVirtualized } = resolveStatusContainer(statusEl);
  if (!isVirtualized || element.getAttribute('data-index') !== '0') {
    return false;
  }
  return (
    !statusEl.classList.contains('status-reply') && statusEl.querySelector('.status-reply') === null
  );
}

export class TruthSocialStatusList implements ItemFilterSource<TruthSocialStatus> {
  readonly #env: DomEnvironment;
  readonly #locate: Locate;
  /** Keyed by the inner `div[data-testid="status"]` element. */
  readonly #tracked = new Map<HTMLElement, TruthSocialStatus>();
  readonly #dirty = new Set<HTMLElement>();
  readonly #addListeners = new Listeners<[TruthSocialStatus]>(log);
  readonly #updateListeners = new Listeners<[TruthSocialStatus]>(log);
  readonly #removeListeners = new Listeners<[TruthSocialStatus]>(log);
  readonly #resetListeners = new Listeners<[]>(log);

  #stopWatch: (() => void) | undefined;
  #stopAttrWatch: (() => void) | undefined;
  #stopTree: (() => void) | undefined;
  #stopUrl: (() => void) | undefined;
  #flushQueued = false;

  constructor(env: DomEnvironment, locate: Locate) {
    this.#env = env;
    this.#locate = locate;
  }

  onAdd(listener: (status: TruthSocialStatus) => void): () => void {
    for (const status of this.#tracked.values()) {
      callSafely(log, listener, status);
    }
    const remove = this.#addListeners.add(listener);
    this.#ensureStarted();
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  onUpdate(listener: (status: TruthSocialStatus) => void): () => void {
    const remove = this.#updateListeners.add(listener);
    this.#ensureStarted();
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  onRemove(listener: (status: TruthSocialStatus) => void): () => void {
    const remove = this.#removeListeners.add(listener);
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  onReset(listener: () => void): () => void {
    const remove = this.#resetListeners.add(listener);
    this.#ensureStarted();
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  stats(): FeedStats {
    let withId = 0;
    for (const status of this.#tracked.values()) {
      if (status.id !== null) {
        withId++;
      }
    }
    return {
      started: this.#stopWatch !== undefined,
      tracked: this.#tracked.size,
      withId,
      withoutId: this.#tracked.size - withId,
      identifying: this.#dirty.size,
      unrecognised: 0,
    };
  }

  #ensureStarted(): void {
    if (this.#stopWatch) {
      return;
    }
    this.#stopWatch = this.#env.watch(this.#locate(TS_STATUS), {
      added: (el) => {
        if (el instanceof HTMLElement) {
          this.#enter(el);
        }
      },
      removed: (el) => {
        if (el instanceof HTMLElement) {
          this.#leave(el);
        }
      },
    });
    // Catch Virtuoso in-place DOM recycling where React mutates `[data-id]` or visibility
    // classes via `setAttribute` alongside `Text.nodeValue` updates (no `childList` mutation).
    this.#stopAttrWatch = this.#env.watch(
      '[data-id]',
      {
        changed: (el) => {
          if (this.#tracked.size === 0) {
            return;
          }
          const statusEl = this.#findTrackedStatus(el);
          if (!statusEl) {
            return;
          }
          const prev = this.#tracked.get(statusEl);
          if (prev) {
            const nextId = el.getAttribute('data-id')?.trim() || null;
            const nextIsReply =
              statusEl.classList.contains('status-reply') || el.classList.contains('status-reply');
            const nextIsGroup =
              statusEl.classList.contains('status-group') || el.classList.contains('status-group');
            if (
              nextId === prev.id &&
              nextIsReply === prev.isReply &&
              nextIsGroup === prev.isGroup
            ) {
              return;
            }
          }
          this.#dirty.add(statusEl);
          this.#scheduleFlush();
        },
      },
      { attributes: ['data-id', 'class'] },
    );
    // Re-evaluate Virtuoso-recycled status elements when React mutates children.
    this.#stopTree = this.#env.watcher.watchTree({
      mutated: (parent) => {
        if (this.#tracked.size === 0) {
          return;
        }
        const statusEl = this.#findTrackedStatus(parent);
        if (statusEl) {
          this.#dirty.add(statusEl);
          this.#scheduleFlush();
        }
      },
    });
    this.#stopUrl = this.#env.watcher.onUrlChange(() => {
      for (const [statusEl, status] of [...this.#tracked]) {
        if (!statusEl.isConnected) {
          this.#tracked.delete(statusEl);
          this.#dirty.delete(statusEl);
          this.#removeListeners.emit(status);
        }
      }
      this.#resetListeners.emit();
    });
  }

  #findTrackedStatus(node: Element): HTMLElement | null {
    if (node instanceof HTMLElement && this.#tracked.has(node)) {
      return node;
    }
    const closest = node.closest<HTMLElement>(TS_STATUS_SELECTOR);
    if (closest && this.#tracked.has(closest)) {
      return closest;
    }
    return null;
  }

  #scheduleFlush(): void {
    if (this.#flushQueued) {
      return;
    }
    this.#flushQueued = true;
    queueMicrotask(() => {
      this.#flushQueued = false;
      if (this.#stopWatch === undefined) {
        this.#dirty.clear();
        return;
      }
      for (const statusEl of [...this.#dirty]) {
        this.#dirty.delete(statusEl);
        const prev = this.#tracked.get(statusEl);
        if (!prev || !statusEl.isConnected) {
          continue;
        }
        const next = buildTruthSocialStatus(statusEl);
        if (next.signature !== prev.signature || next.element !== prev.element) {
          this.#tracked.set(statusEl, next);
          this.#updateListeners.emit(next);
        }
      }
    });
  }

  #maybeStop(): void {
    const active =
      this.#addListeners.size +
      this.#updateListeners.size +
      this.#removeListeners.size +
      this.#resetListeners.size;
    if (active > 0) {
      return;
    }
    this.#stopWatch?.();
    this.#stopWatch = undefined;
    this.#stopAttrWatch?.();
    this.#stopAttrWatch = undefined;
    this.#stopTree?.();
    this.#stopTree = undefined;
    this.#stopUrl?.();
    this.#stopUrl = undefined;
    this.#tracked.clear();
    this.#dirty.clear();
  }

  #enter(statusEl: HTMLElement): void {
    if (
      this.#tracked.has(statusEl) ||
      statusEl.hasAttribute(OWN_ATTR) ||
      statusEl.closest(TS_QUOTED_STATUS_SELECTOR) !== null ||
      isFocalPostOnPermalink(statusEl)
    ) {
      return;
    }
    const status = buildTruthSocialStatus(statusEl);
    this.#tracked.set(statusEl, status);
    this.#addListeners.emit(status);
  }

  #leave(statusEl: HTMLElement): void {
    this.#dirty.delete(statusEl);
    const status = this.#tracked.get(statusEl);
    if (!status) {
      return;
    }
    this.#tracked.delete(statusEl);
    this.#removeListeners.emit(status);
  }
}
