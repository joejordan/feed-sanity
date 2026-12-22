import type { PageBridge } from '../../core/bridge';
import type { ContentSignals } from '../../core/content-signals';
import type { DomEnvironment } from '../../core/dom-env';
import type { FilterFields } from '../../core/filter-engine';
import type { Locate } from '../../core/locator';
import type { SiteFeedItem } from '../shared/feed';
import type { XTweetAttachments } from './page-world';
import {
  classifyContentSignals,
  classifyUrl,
  extractBodySignals,
} from '../../core/content-signals';
import { hasBadgeText } from '../../core/dom';
import { createLazyFields, listPart } from '../../core/filter-engine';
import { OWN_ATTR } from '../../core/surface';
import { SiteFeed } from '../shared/feed';
import { X_TWEET } from './selectors';

export type XTweet = SiteFeedItem;

const STATUS_LINK = /\/status\/(\d+)/;

function extractTweetId(article: Element): string | null {
  const link = article.querySelector('a[href*="/status/"]');
  const href = link?.getAttribute('href');
  if (!href) {
    return null;
  }
  return STATUS_LINK.exec(href)?.[1] ?? null;
}

function hasDomAdSignal(article: Element): boolean {
  // `[data-testid="placementTracking"]` is no sign of an ad: X wraps ordinary video players in it.
  // Ignore ordinary tweet body text whose content happens to be "Ad" or "Promoted".
  return hasBadgeText(article, (raw) => raw === 'Ad' || raw === 'Promoted', {
    maxLength: 16,
    excludeSelector: '[data-testid="tweetText"]',
    skipAttr: OWN_ATTR,
    pierceShadow: false,
  });
}

/** Parts whose text a filter's replace action rewrites on screen. */
const X_TEXT_PARTS: readonly string[] = ['text', 'body', 'author', 'hashtags'];
const X_INTERNAL_HOSTS: readonly string[] = ['x.com', 'twitter.com'];
const X_VIDEO_SELECTOR = 'video, [data-testid="videoPlayer"], [data-testid="videoComponent"]';

function findQuotedTweetRoot(article: HTMLElement): Element | null {
  const explicit = article.querySelector('[data-testid="quoteTweet"]');
  if (explicit) {
    return explicit;
  }
  const userNames = article.querySelectorAll('[data-testid="User-Name"]');
  const second = userNames[1];
  if (!second) {
    return null;
  }
  const wrapper = second.closest('[role="link"], [tabindex="0"]');
  return wrapper && wrapper !== article && article.contains(wrapper) ? wrapper : second;
}

function firstOutsideQuote(
  article: HTMLElement,
  selector: string,
  quoteRoot: Element | null,
): Element | null {
  if (!quoteRoot) {
    return article.querySelector(selector);
  }
  for (const el of article.querySelectorAll(selector)) {
    if (!quoteRoot.contains(el)) {
      return el;
    }
  }
  return null;
}

/**
 * Lazily extracts canonical Content Signals from an X tweet card. `meta` is the page-world
 * reader's answer, which knows the media and link card before X draws them.
 */
export function readXContentSignals(
  article: HTMLElement,
  meta?: Partial<XTweetAttachments>,
): ContentSignals {
  const quoteRoot = findQuotedTweetRoot(article);
  const tweetTextEl = firstOutsideQuote(article, '[data-testid="tweetText"]', quoteRoot);
  const body = extractBodySignals(tweetTextEl ? [tweetTextEl] : [], {
    internalHosts: X_INTERNAL_HOSTS,
    skipAttr: OWN_ATTR,
    readImgAlt: (img) => img.getAttribute('alt'),
    isHashtagAnchor: (_anchor, text, href) => text.startsWith('#') || href.startsWith('/hashtag/'),
  });

  const hasImage =
    meta?.hasImage === true ||
    firstOutsideQuote(article, '[data-testid="tweetPhoto"]', quoteRoot) !== null;
  const hasVideo =
    meta?.hasVideo === true || firstOutsideQuote(article, X_VIDEO_SELECTOR, quoteRoot) !== null;

  let cardEl: Element | null = null;
  for (const el of article.querySelectorAll('[data-testid="card.wrapper"]')) {
    if (
      (!quoteRoot || !quoteRoot.contains(el)) &&
      el.querySelector('[data-testid="cardPoll"]') === null
    ) {
      cardEl = el;
      break;
    }
  }

  let externalLinkCount = body.externalLinkUrls.size;
  let internalLinkCount = body.internalLinkUrls.size;
  const cardHref =
    cardEl?.querySelector<HTMLAnchorElement>('a[href]')?.getAttribute('href') ?? meta?.linkCardUrl;
  const hasLinkCard = cardEl !== null || Boolean(cardHref);
  if (hasLinkCard) {
    const classified = classifyUrl(cardHref, X_INTERNAL_HOSTS);
    if (classified.kind === 'external' && classified.resolvedUrl) {
      if (!body.externalLinkUrls.has(classified.resolvedUrl)) {
        externalLinkCount++;
      }
    } else if (classified.kind === 'internal' && classified.resolvedUrl) {
      if (!body.internalLinkUrls.has(classified.resolvedUrl)) {
        internalLinkCount++;
      }
    } else {
      externalLinkCount++;
    }
  }

  return classifyContentSignals({
    writtenText: body.writtenText,
    hasImage,
    hasVideo,
    isQuoted: quoteRoot !== null,
    hasLinkCard,
    externalLinkCount,
    internalLinkCount,
    mentionCount: body.mentionCount,
    hashtagCount: body.hashtagCount,
  });
}

function allOutsideQuote(
  article: HTMLElement,
  selector: string,
  quoteRoot: Element | null,
): Element[] {
  const matches = [...article.querySelectorAll(selector)];
  return quoteRoot ? matches.filter((el) => !quoteRoot.contains(el)) : matches;
}

function isFocalTweet(article: HTMLElement, id: string | null): boolean {
  const pathMatch = STATUS_LINK.exec(article.ownerDocument.defaultView?.location.pathname ?? '');
  if (!pathMatch) {
    return false;
  }
  const routeId = pathMatch[1];
  if (id !== null) {
    return id === routeId;
  }
  return article.querySelector(`a[href*="/status/${routeId}"]`) !== null;
}

function readXFields(
  article: HTMLElement,
  signals: { readonly isAd: boolean; readonly isSuggested: boolean },
): FilterFields {
  let cachedQuoteRoot: Element | null | undefined;
  const getQuoteRoot = (): Element | null => {
    if (cachedQuoteRoot === undefined) {
      cachedQuoteRoot = findQuotedTweetRoot(article);
    }
    return cachedQuoteRoot;
  };
  const fields = createLazyFields(
    {
      text: () => article.textContent ?? '',
      body: () => {
        const direct = firstOutsideQuote(
          article,
          '[data-testid="tweetText"]',
          getQuoteRoot(),
        )?.textContent;
        return direct || (fields.get('text') as string);
      },
      author: () =>
        firstOutsideQuote(article, '[data-testid="User-Name"]', getQuoteRoot())?.textContent ?? '',
      hashtags: () =>
        listPart(
          allOutsideQuote(article, 'a[href^="/hashtag/"]', getQuoteRoot()).map((a) =>
            (a.textContent ?? '').trim().replace(/^#/, ''),
          ),
        ),
      link_urls: () =>
        listPart(
          allOutsideQuote(article, 'a[href]', getQuoteRoot())
            .map((a) => a.getAttribute('href') ?? '')
            .filter((href) => href.startsWith('http')),
        ),
      image_text: () =>
        listPart(
          allOutsideQuote(article, 'img[alt]', getQuoteRoot())
            .map((img) => img.getAttribute('alt')?.trim() ?? '')
            .filter((alt) => alt !== 'Image'),
        ),
      sponsored: () => (signals.isAd ? 'sponsored' : null),
      suggested: () => (signals.isSuggested ? 'suggested' : null),
    },
    X_TEXT_PARTS,
  );
  return fields;
}

/**
 * Tracks `article[data-testid="tweet"]` cards on X.com via shared `SiteFeed`
 * and enriches them with React fiber `promotedContent` / `socialContext`
 * metadata over `PageBridge`.
 */
export class XFeed extends SiteFeed {
  constructor(
    env: DomEnvironment,
    locate: Locate,
    bridge: PageBridge,
    onBridgeActive?: () => void,
  ) {
    super(
      env,
      locate,
      bridge,
      {
        logName: 'x-feed',
        itemSpec: X_TWEET,
        readerName: 'x-tweet-meta',
        readDomSignals: (element) => ({
          id: extractTweetId(element),
          isAd: hasDomAdSignal(element),
          isSuggested: false,
        }),
        readText: (element) => {
          const textEl = element.querySelector('[data-testid="tweetText"]');
          const text = textEl?.textContent;
          return text && text.length > 0 ? text : null;
        },
        readFields: readXFields,
        readSignals: (element, { meta }) => readXContentSignals(element, meta),
        isPermalink: isFocalTweet,
      },
      onBridgeActive,
    );
  }
}
