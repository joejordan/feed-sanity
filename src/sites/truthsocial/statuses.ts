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
import { createLazyFields, listPart } from '../../core/filter-engine';
import { callSafely, Listeners } from '../../core/listeners';
import { createLogger } from '../../core/log';
import { OWN_ATTR } from '../../core/surface';
import { onTruthSocialRouteChange, truthSocialPageType } from './page';
import {
  TS_MARKUP_SELECTOR,
  TS_QUOTED_STATUS_SELECTOR,
  TS_STATUS,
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
const DEFAULT_TS_HOSTNAME = 'truthsocial.com';
const TRACKED_WALK_STOP_TAGS = new Set([
  'main',
  'aside',
  'nav',
  'header',
  'footer',
  'body',
  'html',
]);
const NON_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg']);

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

const STATUS_PERMALINK_ID_RE = /(?:^|\/)(?:@[^/?#]+\/(?:posts\/)?|statuses\/)(\d+)(?:[/?#]|$)/;
const STATUS_DOM_ID_RE = /^status-(\d+)$/;

/**
 * Zero-allocation pruned walk testing whether `container` holds a second non-quoted
 * `div[data-testid="status"]` beside `self` (pruning `self` and `quoted-status` subtrees).
 */
function hasSiblingStatusInContainer(container: Element, self: HTMLElement): boolean {
  const walk = (parent: Element): boolean => {
    for (let el = parent.firstElementChild; el !== null; el = el.nextElementSibling) {
      if (el === self) {
        continue;
      }
      const testId = el.getAttribute('data-testid');
      if (testId === 'quoted-status') {
        continue;
      }
      if (testId === 'status' && el.localName === 'div') {
        return true;
      }
      if (el.firstElementChild !== null && walk(el)) {
        return true;
      }
    }
    return false;
  };
  return walk(container);
}

/**
 * Resolves the hideable wrapper for a `div[data-testid="status"]`:
 * - Inside `react-virtuoso`, returns the direct `[data-index]` wrapper when it
 *   wraps a single status card so hiding collapses it cleanly to 1 px.
 * - When a Virtuoso slot wraps a grouped multi-reply thread (multiple non-quoted
 *   status cards) or outside Virtuoso, returns the status card itself so sibling
 *   replies never collide on the same container key.
 */
export function resolveStatusContainer(statusElement: HTMLElement): {
  readonly element: HTMLElement;
  readonly isVirtualized: boolean;
  readonly virtuosoItem: HTMLElement | null;
} {
  const virtuosoItem = statusElement.closest<HTMLElement>(TS_VIRTUOSO_ITEM_SELECTOR);
  if (virtuosoItem && !hasSiblingStatusInContainer(virtuosoItem, statusElement)) {
    return { element: virtuosoItem, isVirtualized: true, virtuosoItem };
  }
  return { element: statusElement, isVirtualized: false, virtuosoItem };
}

function readStatusIdFromHref(href: string | null | undefined): string | null {
  if (!href) {
    return null;
  }
  return STATUS_PERMALINK_ID_RE.exec(href.trim())?.[1] ?? null;
}

function readAncestorDataId(statusElement: HTMLElement, boundary: HTMLElement): string | null {
  for (let cur: Element | null = statusElement; cur !== null; cur = cur.parentElement) {
    const raw = cur.getAttribute('data-id')?.trim();
    if (raw) {
      return raw;
    }
    if (cur === boundary || TRACKED_WALK_STOP_TAGS.has(cur.localName)) {
      break;
    }
  }
  return null;
}

function fnv1a32Hex(input: string): string {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function readHandleFromHref(href: string | null | undefined): string | null {
  if (!href) {
    return null;
  }
  const match = /^\/@([A-Za-z0-9_.-]+)(?:\/|$)/.exec(href.trim());
  return match?.[1] ?? null;
}

/**
 * Extracts `bodyText`, `writtenText` (excluding `@mentions`, `#hashtags`, and
 * inline links), and link/tag entities from `markupEl` in a single DOM walk.
 */
function extractMarkup(
  markupEl: Element | null,
  currentHostname: string,
): {
  readonly bodyText: string;
  readonly writtenText: string;
  readonly hashtags: readonly string[];
  readonly mentions: readonly string[];
  readonly externalLinkUrls: Set<string>;
  readonly internalLinkUrls: Set<string>;
} {
  const externalLinkUrls = new Set<string>();
  const internalLinkUrls = new Set<string>();
  if (!markupEl) {
    return {
      bodyText: '',
      writtenText: '',
      hashtags: [],
      mentions: [],
      externalLinkUrls,
      internalLinkUrls,
    };
  }
  if (markupEl.firstElementChild === null) {
    const bodyText = (markupEl.textContent ?? '').replaceAll(/\s+/g, ' ').trim();
    return {
      bodyText,
      writtenText: bodyText,
      hashtags: [],
      mentions: [],
      externalLinkUrls,
      internalLinkUrls,
    };
  }

  const bodyParts: string[] = [];
  const writtenParts: string[] = [];
  const hashtagSet = new Set<string>();
  const mentionSet = new Set<string>();

  const walk = (node: Node, excluded: boolean, inHCard: boolean): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const val = node.nodeValue;
      if (val) {
        bodyParts.push(val);
        if (!excluded) {
          const trimmed = val.trim();
          if (trimmed) {
            writtenParts.push(trimmed);
          }
        }
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }
    const el = node as Element;
    const tag = el.localName;
    if (NON_TEXT_TAGS.has(tag)) {
      return;
    }
    const nextInHCard = inHCard || (tag === 'span' && el.classList.contains('h-card'));
    const isAnchorWithHref = tag === 'a' && el.hasAttribute('href');
    const isNonProse =
      excluded ||
      nextInHCard ||
      isAnchorWithHref ||
      (tag === 'a' && (el.classList.contains('mention') || el.classList.contains('hashtag')));

    if (isAnchorWithHref) {
      const href = el.getAttribute('href') ?? '';
      const rawText = el.textContent ?? '';
      if (rawText) {
        bodyParts.push(rawText);
      }
      const text = rawText.trim();
      if (el.classList.contains('hashtag') || text.startsWith('#')) {
        const tagText = text.replace(/^#/, '').trim();
        if (tagText) {
          hashtagSet.add(tagText);
        }
      } else if (el.classList.contains('mention') || nextInHCard) {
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
      // HTML forbids nested `<a>` and anchor text is already excluded from `writtenText`.
      return;
    }

    for (let child = el.firstChild; child !== null; child = child.nextSibling) {
      walk(child, isNonProse, nextInHCard);
    }
  };

  for (let child = markupEl.firstChild; child !== null; child = child.nextSibling) {
    walk(child, false, false);
  }

  return {
    bodyText: bodyParts.join('').replaceAll(/\s+/g, ' ').trim(),
    writtenText: writtenParts.join(' ').replaceAll(/\s+/g, ' '),
    hashtags: [...hashtagSet],
    mentions: [...mentionSet],
    externalLinkUrls,
    internalLinkUrls,
  };
}

interface ScannedStatusNodes {
  inner: HTMLElement | null;
  fallbackDataIdEl: HTMLElement | null;
  permalinkId: string | null;
  accountEl: Element | null;
  quotedEl: Element | null;
  contentMarkupEl: Element | null;
  fallbackMarkupEl: Element | null;
  cardTitleEl: Element | null;
  cardDescEl: Element | null;
  cardImageEl: Element | null;
  actionBarEl: Element | null;
  fallbackTimeEl: Element | null;
  hasPoll: boolean;
  isBoosted: boolean;
  hasVideo: boolean;
  hasInnerAd: boolean;
  hasInnerReblog: boolean;
  imageCount: number;
}

function isInnerStatusCard(el: Element): boolean {
  return (
    el.classList.contains('status-public') ||
    el.classList.contains('status-reply') ||
    el.classList.contains('status-group')
  );
}

function isReblogMarker(el: Element | null): boolean {
  if (!el) {
    return false;
  }
  const testId = el.getAttribute('data-testid');
  return testId === 'reblog-header' || testId === 'retruth-header';
}

/**
 * Discovers all top-level status sub-elements in a single recursive pass,
 * pruning descent at `[data-testid="quoted-status"]` and non-structural subtrees
 * (`<svg>`, video containers, action bars, and markup paragraphs).
 */
function scanStatusNodes(statusElement: HTMLElement): ScannedStatusNodes {
  const result: ScannedStatusNodes = {
    inner: null,
    fallbackDataIdEl: null,
    permalinkId: null,
    accountEl: null,
    quotedEl: null,
    contentMarkupEl: null,
    fallbackMarkupEl: null,
    cardTitleEl: null,
    cardDescEl: null,
    cardImageEl: null,
    actionBarEl: null,
    fallbackTimeEl: null,
    hasPoll: false,
    isBoosted: false,
    hasVideo: false,
    hasInnerAd: false,
    hasInnerReblog: false,
    imageCount: 0,
  };

  const walk = (
    parent: Element,
    inContent: boolean,
    inGallery: boolean,
    inStill: boolean,
  ): void => {
    for (let el = parent.firstElementChild; el !== null; el = el.nextElementSibling) {
      const tag = el.localName;
      if (tag === 'svg') {
        continue;
      }
      const testId = el.getAttribute('data-testid');
      if (testId === 'quoted-status') {
        result.quotedEl ??= el;
        continue;
      }
      if ((!result.inner || !result.fallbackDataIdEl) && el instanceof HTMLElement) {
        if (!result.inner && isInnerStatusCard(el)) {
          result.inner = el;
        }
        if (!result.fallbackDataIdEl && el !== result.inner && el.getAttribute('data-id')?.trim()) {
          result.fallbackDataIdEl = el;
        }
      }

      if (tag === 'a' && !inContent && !result.permalinkId) {
        result.permalinkId = readStatusIdFromHref(el.getAttribute('href'));
      } else if (tag === 'time' && !result.fallbackTimeEl) {
        result.fallbackTimeEl = el;
      } else if (tag === 'img' && inGallery && inStill) {
        result.imageCount++;
      } else if (tag === 'video' && testId === 'video') {
        result.hasVideo = true;
      }

      let nextInContent = inContent;
      const nextInGallery = inGallery || el.classList.contains('media-gallery');
      let nextInStill = inStill;
      let skipChildren = false;

      if (testId) {
        switch (testId) {
          case 'account':
            result.accountEl ??= el;
            break;
          case 'status-content':
            nextInContent = true;
            break;
          case 'markup':
            if (tag === 'p') {
              if (inContent) {
                result.contentMarkupEl ??= el;
              } else {
                result.fallbackMarkupEl ??= el;
              }
              skipChildren = true;
            }
            break;
          case 'status-card-title':
            result.cardTitleEl ??= el;
            break;
          case 'status-card-description':
            result.cardDescEl ??= el;
            break;
          case 'status-card-image':
            result.cardImageEl ??= el;
            break;
          case 'status-action-bar':
            result.actionBarEl ??= el;
            skipChildren = true;
            break;
          case 'poll':
            result.hasPoll = true;
            break;
          case 'boost-status-badge':
            result.isBoosted = true;
            break;
          case 'video-container':
            result.hasVideo = true;
            skipChildren = true;
            break;
          case 'still-image-container':
            nextInStill = true;
            break;
          case 'ad-status-container':
            result.hasInnerAd = true;
            break;
          case 'reblog-header':
          case 'retruth-header':
            result.hasInnerReblog = true;
            break;
        }
      }

      if (!skipChildren && el.firstElementChild !== null) {
        walk(el, nextInContent, nextInGallery, nextInStill);
      }
    }
  };

  walk(statusElement, false, false, false);
  return result;
}

function readActionBarCounts(bar: Element | null): {
  readonly replies: number | null;
  readonly retruths: number | null;
  readonly likes: number | null;
} {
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

function inspectWrapperContext(
  statusRoot: HTMLElement,
  container: HTMLElement,
  hasInnerAd: boolean,
  hasInnerReblog: boolean,
): { readonly isWrapperAd: boolean; readonly isReTruth: boolean } {
  let isWrapperAd = hasInnerAd;
  let isReTruth = hasInnerReblog;
  if (isWrapperAd && isReTruth) {
    return { isWrapperAd, isReTruth };
  }

  // Bounded ancestor walk: check `ad-status-container` up to stop-tags, and only check
  // `previousElementSibling` reblog headers strictly inside `container` (or on `statusRoot`).
  let passedContainer = false;
  for (let cur: Element | null = statusRoot; cur !== null; cur = cur.parentElement) {
    if (!isWrapperAd && cur.getAttribute('data-testid') === 'ad-status-container') {
      isWrapperAd = true;
    }
    const atBoundary = cur === container;
    if (
      !isReTruth &&
      !passedContainer &&
      (cur === statusRoot || !atBoundary) &&
      isReblogMarker(cur.previousElementSibling)
    ) {
      isReTruth = true;
    }
    if (atBoundary) {
      passedContainer = true;
    }
    if ((isWrapperAd && isReTruth) || TRACKED_WALK_STOP_TAGS.has(cur.localName)) {
      break;
    }
    if (passedContainer && isWrapperAd) {
      break;
    }
  }

  if ((!isWrapperAd || !isReTruth) && container !== statusRoot) {
    for (
      let child = container.firstElementChild;
      child !== null;
      child = child.nextElementSibling
    ) {
      if (child === statusRoot || child.contains(statusRoot)) {
        continue;
      }
      if (!isWrapperAd && child.getAttribute('data-testid') === 'ad-status-container') {
        isWrapperAd = true;
      }
      if (!isReTruth && isReblogMarker(child)) {
        isReTruth = true;
      }
      if (isWrapperAd && isReTruth) {
        break;
      }
    }
  }

  if (!isReTruth) {
    const prevSibling = statusRoot.previousElementSibling;
    if (prevSibling && /\bReTruthed\b/i.test(prevSibling.textContent ?? '')) {
      isReTruth = true;
    } else {
      const firstChild = statusRoot.firstElementChild;
      if (
        firstChild &&
        !isInnerStatusCard(firstChild) &&
        /\bReTruthed\b/i.test(firstChild.textContent ?? '')
      ) {
        isReTruth = true;
      }
    }
  }

  return { isWrapperAd, isReTruth };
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
export function buildTruthSocialStatus(
  statusElement: HTMLElement,
  resolvedContainer?: { readonly element: HTMLElement; readonly isVirtualized: boolean },
): TruthSocialStatus {
  const { element, isVirtualized } = resolvedContainer ?? resolveStatusContainer(statusElement);
  const scanned = scanStatusNodes(statusElement);
  const inner = scanned.inner ?? scanned.fallbackDataIdEl;
  const { accountEl, quotedEl, cardTitleEl, cardDescEl, cardImageEl, hasPoll, isBoosted } = scanned;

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

  const profileLink = accountEl?.querySelector<HTMLAnchorElement>('a[href^="/@"]') ?? null;
  const author = readHandleFromHref(profileLink?.getAttribute('href'));
  const authorName =
    profileLink?.querySelector('p')?.textContent?.trim() ||
    profileLink?.textContent?.trim() ||
    null;
  const isVerified = Boolean(accountEl?.querySelector('[data-testid="verified-badge"]'));
  const isPremium = Boolean(accountEl?.querySelector('[data-testid="premium-badge"]'));

  const timeEl = accountEl?.querySelector('time') ?? scanned.fallbackTimeEl;
  const rawTimeTitle = timeEl?.getAttribute('title') ?? null;
  const rawTimeDatetime = timeEl?.getAttribute('datetime') ?? null;

  let id =
    readAncestorDataId(statusElement, element) ||
    scanned.inner?.getAttribute('data-id')?.trim() ||
    scanned.fallbackDataIdEl?.getAttribute('data-id')?.trim() ||
    STATUS_DOM_ID_RE.exec(statusElement.id)?.[1] ||
    STATUS_DOM_ID_RE.exec(scanned.inner?.id ?? '')?.[1] ||
    readStatusIdFromHref(timeEl?.closest<HTMLAnchorElement>('a[href]')?.getAttribute('href')) ||
    scanned.permalinkId ||
    null;

  const markupEl = scanned.contentMarkupEl ?? scanned.fallbackMarkupEl;
  const {
    bodyText,
    writtenText,
    hashtags,
    mentions,
    externalLinkUrls: externalLinkSet,
    internalLinkUrls: internalLinkSet,
  } = extractMarkup(markupEl, DEFAULT_TS_HOSTNAME);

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

  const { imageCount, hasVideo } = scanned;
  const hasImage = imageCount > 0;
  const mediaCount = imageCount + (hasVideo ? 1 : 0);

  const { isWrapperAd, isReTruth } = inspectWrapperContext(
    statusElement,
    element,
    scanned.hasInnerAd,
    scanned.hasInnerReblog,
  );
  const isAd = isBoosted || isWrapperAd;

  const externalLinkCount = externalLinkSet.size + (cardFallbackExternal ? 1 : 0);
  const internalLinkCount = internalLinkSet.size;
  const linkUrls = [...externalLinkSet, ...internalLinkSet];

  // Lazily compute Unicode emoji/word signals and Date timestamp on first read so
  // default ad-blocking feeds avoid per-post regex and Date parsing overhead.
  let cachedSignals: ContentSignals | undefined;
  const readSignals = (): ContentSignals => {
    cachedSignals ??= classifyContentSignals({
      writtenText,
      hasImage,
      hasVideo,
      isQuoted,
      hasLinkCard,
      externalLinkCount,
      internalLinkCount,
      mentionCount: mentions.length,
      hashtagCount: hashtags.length,
    });
    return cachedSignals;
  };

  let postedAtParsed = false;
  let cachedPostedAt: Date | null = null;
  const readPostedAt = (): Date | null => {
    if (!postedAtParsed) {
      postedAtParsed = true;
      cachedPostedAt =
        parseTruthSocialTimestamp(rawTimeTitle) ?? parseTruthSocialTimestamp(rawTimeDatetime);
    }
    return cachedPostedAt;
  };

  const { replies, retruths, likes } = readActionBarCounts(scanned.actionBarEl);

  const isEmptyShell =
    accountEl === null &&
    markupEl === null &&
    mediaCount === 0 &&
    !hasLinkCard &&
    !isQuoted &&
    !hasPoll;

  // Fallback content-identity key when a reply DOM lacks explicit `data-id`/permalink
  // attributes so virtualized unmounts preserve cumulative filtered counts across scrolls.
  if (!id && !isEmptyShell && (author || rawTimeTitle || rawTimeDatetime)) {
    const fpSource = [
      kind,
      author ?? '',
      rawTimeTitle ?? rawTimeDatetime ?? '',
      bodyText,
      mediaCount > 0 ? '1' : '0',
      hasLinkCard ? '1' : '',
      isQuoted ? '1' : '',
    ].join('\u001f');
    id = `ts-fp:${fnv1a32Hex(fpSource)}:${fpSource.length}`;
  }

  const signature = [
    id ?? '',
    kind,
    author ?? '',
    bodyText,
    String(imageCount),
    hasVideo ? '1' : '0',
    String(mentions.length),
    String(hashtags.length),
    String(externalLinkCount),
    String(internalLinkCount),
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
      signals: readSignals(),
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
        emoji_count: () => String(readSignals().emojiCount),
        media_count: () => String(mediaCount),
        word_count: () => String(readSignals().wordCount),
        mention_count: () => String(mentions.length),
        hashtag_count: () => String(hashtags.length),
        external_link_count: () => String(externalLinkCount),
        internal_link_count: () => String(internalLinkCount),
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
    pending: isEmptyShell,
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
    get signals() {
      return readSignals();
    },
    replies,
    retruths,
    likes,
    get postedAt() {
      return readPostedAt();
    },
    signature,
    readLowerText,
    readFields,
  };
}

function isFocalPostOnPermalink(
  statusEl: HTMLElement,
  resolved: { readonly element: HTMLElement; readonly isVirtualized: boolean },
): boolean {
  if (!location.pathname.startsWith('/@') || truthSocialPageType() !== 'post') {
    return false;
  }
  if (!resolved.isVirtualized || resolved.element.getAttribute('data-index') !== '0') {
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
  /** Maps a claimed Virtuoso `[data-index]` wrapper to the sole status element owning it. */
  readonly #claimedWrappers = new Map<HTMLElement, HTMLElement>();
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
    // Catch Virtuoso in-place DOM recycling where React mutates `[data-id]` via
    // `setAttribute` alongside `Text.nodeValue` updates (no `childList` mutation).
    // Observe only `data-id` (never `class`) to avoid waking on every Tailwind class toggle.
    this.#stopAttrWatch = this.#env.watch(
      '[data-id]',
      {
        changed: (el) => {
          if (this.#tracked.size === 0) {
            return;
          }
          const statusEl = this.#findTrackedStatus(el, false);
          if (!statusEl) {
            return;
          }
          const prev = this.#tracked.get(statusEl);
          if (prev && (el.getAttribute('data-id')?.trim() || null) === prev.id) {
            return;
          }
          this.#dirty.add(statusEl);
          this.#scheduleFlush();
        },
      },
      { attributes: ['data-id'] },
    );
    // Re-evaluate Virtuoso-recycled status elements when React mutates children.
    this.#stopTree = this.#env.watcher.watchTree({
      mutated: (parent) => {
        if (this.#tracked.size === 0) {
          return;
        }
        const statusEl = this.#findTrackedStatus(parent, true);
        if (statusEl) {
          this.#dirty.add(statusEl);
          this.#scheduleFlush();
        }
      },
    });
    this.#stopUrl = onTruthSocialRouteChange(this.#env.watcher, () => {
      for (const [statusEl, status] of [...this.#tracked]) {
        if (!statusEl.isConnected) {
          this.#tracked.delete(statusEl);
          if (status.isVirtualized && this.#claimedWrappers.get(status.element) === statusEl) {
            this.#claimedWrappers.delete(status.element);
          }
          this.#dirty.delete(statusEl);
          this.#removeListeners.emit(status);
        }
      }
      this.#resetListeners.emit();
    });
  }

  #findTrackedStatus(node: Element, skipVolatile: boolean): HTMLElement | null {
    let sawVideoContainer = false;
    for (let cur: Element | null = node; cur !== null; cur = cur.parentElement) {
      if (cur instanceof HTMLElement) {
        const tracked = this.#tracked.get(cur);
        if (tracked) {
          return skipVolatile && sawVideoContainer && tracked.hasVideo ? null : cur;
        }
      }
      if (TRACKED_WALK_STOP_TAGS.has(cur.localName) || cur.hasAttribute('data-index')) {
        return null;
      }
      if (skipVolatile) {
        const testId = cur.getAttribute('data-testid');
        if (testId === 'dropdown-menu') {
          return null;
        }
        if (testId === 'video-container') {
          sawVideoContainer = true;
        } else if (cur.getAttribute('role') === 'tooltip') {
          return null;
        }
      }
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
          if (prev.isVirtualized && this.#claimedWrappers.get(prev.element) === statusEl) {
            this.#claimedWrappers.delete(prev.element);
          }
          if (next.isVirtualized) {
            this.#claimedWrappers.set(next.element, statusEl);
          }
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
    this.#claimedWrappers.clear();
    this.#dirty.clear();
  }

  #enter(statusEl: HTMLElement): void {
    if (
      this.#tracked.has(statusEl) ||
      statusEl.hasAttribute(OWN_ATTR) ||
      statusEl.closest(TS_QUOTED_STATUS_SELECTOR) !== null
    ) {
      return;
    }
    const resolved = resolveStatusContainer(statusEl);
    if (isFocalPostOnPermalink(statusEl, resolved)) {
      return;
    }
    // If a second status mounts inside a Virtuoso wrapper that an earlier sibling
    // previously claimed as its hide container, re-evaluate that sibling in O(1)
    // so it releases the shared `[data-index]` wrapper cleanly.
    if (!resolved.isVirtualized && resolved.virtuosoItem) {
      const ownerEl = this.#claimedWrappers.get(resolved.virtuosoItem);
      if (ownerEl) {
        this.#claimedWrappers.delete(resolved.virtuosoItem);
        this.#dirty.add(ownerEl);
        this.#scheduleFlush();
      }
    }
    const status = buildTruthSocialStatus(statusEl, resolved);
    this.#tracked.set(statusEl, status);
    if (status.isVirtualized) {
      this.#claimedWrappers.set(status.element, statusEl);
    }
    this.#addListeners.emit(status);
  }

  #leave(statusEl: HTMLElement): void {
    this.#dirty.delete(statusEl);
    const status = this.#tracked.get(statusEl);
    if (!status) {
      return;
    }
    this.#tracked.delete(statusEl);
    if (status.isVirtualized && this.#claimedWrappers.get(status.element) === statusEl) {
      this.#claimedWrappers.delete(status.element);
    }
    this.#removeListeners.emit(status);
  }
}

/**
 * Multi-subscriber-safe filtered view over `TruthSocialStatusList` (e.g.
 * top-level posts vs replies). Emits `onRemove` when a Virtuoso-recycled item
 * flips out of `predicate` and `onAdd` when it flips in.
 */
export function filterStatusSource(
  source: Pick<TruthSocialStatusList, 'onAdd' | 'onUpdate' | 'onRemove' | 'onReset'>,
  predicate: (status: TruthSocialStatus) => boolean,
): ItemFilterSource<TruthSocialStatus> {
  const included = new Map<HTMLElement, TruthSocialStatus>();
  const addListeners = new Listeners<[TruthSocialStatus]>(log);
  const updateListeners = new Listeners<[TruthSocialStatus]>(log);
  const removeListeners = new Listeners<[TruthSocialStatus]>(log);
  const resetListeners = new Listeners<[]>(log);

  let started = false;
  const stops: Array<() => void> = [];

  const evict = (statusEl: HTMLElement): void => {
    const prev = included.get(statusEl);
    if (prev) {
      included.delete(statusEl);
      removeListeners.emit(prev);
    }
  };

  const ensureStarted = (): void => {
    if (started) {
      return;
    }
    started = true;
    const syncStatus = (status: TruthSocialStatus): void => {
      const prev = included.get(status.statusElement);
      if (!predicate(status)) {
        evict(status.statusElement);
        return;
      }
      if (prev && prev.element !== status.element) {
        // Hide container changed (e.g. Virtuoso wrapper swap): release the old container first.
        included.delete(status.statusElement);
        removeListeners.emit(prev);
        included.set(status.statusElement, status);
        addListeners.emit(status);
        return;
      }
      included.set(status.statusElement, status);
      if (prev) {
        updateListeners.emit(status);
      } else {
        addListeners.emit(status);
      }
    };
    const register = (stop: () => void): void => {
      if (!started) {
        stop();
        return;
      }
      stops.push(stop);
    };
    register(source.onAdd(syncStatus));
    if (!started) {
      return;
    }
    register(source.onUpdate(syncStatus));
    register(source.onRemove((status) => evict(status.statusElement)));
    register(
      source.onReset(() => {
        for (const el of [...included.keys()]) {
          if (!el.isConnected) {
            evict(el);
          }
        }
        resetListeners.emit();
      }),
    );
  };

  const maybeStop = (): void => {
    if (addListeners.size + updateListeners.size + removeListeners.size + resetListeners.size > 0) {
      return;
    }
    started = false;
    for (const stop of stops.splice(0)) {
      stop();
    }
    included.clear();
  };

  const subscribe = <Args extends unknown[]>(
    listeners: Listeners<Args>,
    listener: (...args: Args) => void,
  ): (() => void) => {
    const remove = listeners.add(listener);
    ensureStarted();
    return () => {
      remove();
      maybeStop();
    };
  };

  return {
    onAdd(listener) {
      for (const status of included.values()) {
        callSafely(log, listener, status);
      }
      return subscribe(addListeners, listener);
    },
    onUpdate: (listener) => subscribe(updateListeners, listener),
    onRemove: (listener) => subscribe(removeListeners, listener),
    onReset: (listener) => subscribe(resetListeners, listener),
  };
}
