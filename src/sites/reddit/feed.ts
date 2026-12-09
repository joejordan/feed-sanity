import type { PageBridge } from '../../core/bridge';
import type { ContentSignals } from '../../core/content-signals';
import type { DomEnvironment } from '../../core/dom-env';
import type { FilterFields } from '../../core/filter-engine';
import type { Locate } from '../../core/locator';
import type { SiteFeedItem } from '../shared/feed';
import {
  classifyContentSignals,
  classifyUrl,
  extractBodySignals,
} from '../../core/content-signals';
import { deepTextContent as collectDeepText, queryDeepAll, queryDeepFirst } from '../../core/dom';
import { createLazyFields, listPart } from '../../core/filter-engine';
import { OWN_ATTR } from '../../core/surface';
import { SiteFeed } from '../shared/feed';
import { REDDIT_POST } from './selectors';

export type RedditPost = SiteFeedItem;

const COMMENTS_LINK = /\/comments\/([a-z0-9]+)/i;
const SUBREDDIT_LINK = /\/(r\/[A-Za-z0-9_]+)/;
const AUTHOR_LINK = /\/u(?:ser)?\/([A-Za-z0-9_-]+)/;
const SUGGESTED_PHRASE =
  /\b(?:because you visited|popular near you|similar to|recommended for you)\b/i;

/**
 * Collects readable text across both light DOM and arbitrarily nested open
 * Shadow Roots inside `root`, skipping `<script>`/`<style>` and Feed Sanity's
 * own injected overlays (`OWN_ATTR`).
 */
export function deepTextContent(root: Node): string {
  return collectDeepText(root, { skipAttr: OWN_ATTR });
}

const CREDIT_BAR_SELECTOR =
  '[slot="credit-bar"], .credit-bar, [data-testid="promoted-badge"], [data-testid="recommendation-reason"]';

function extractPostId(element: Element): string | null {
  const direct =
    element.getAttribute('id') ??
    element.getAttribute('thing-id') ??
    element.getAttribute('post-id');
  if (direct && /^t3_[a-z0-9_-]+$/i.test(direct.trim())) {
    return direct.trim().toLowerCase();
  }
  const permalink =
    element.getAttribute('permalink') ??
    queryDeepFirst(element, 'a[href*="/comments/"]', OWN_ATTR)?.getAttribute('href');
  const match = permalink ? COMMENTS_LINK.exec(permalink) : null;
  return match?.[1] ? `t3_${match[1].toLowerCase()}` : null;
}

function readDomSignals(element: Element): {
  readonly id: string | null;
  readonly isAd: boolean;
  readonly isSuggested: boolean;
} {
  const tag = element.localName;
  let isAd =
    tag === 'shreddit-ad-post' ||
    tag === 'shreddit-dynamic-ad-link' ||
    element.hasAttribute('promoted') ||
    element.getAttribute('is-promoted') === 'true' ||
    element.getAttribute('ad-events') !== null;

  let isSuggested =
    element.hasAttribute('is-recommended') ||
    element.getAttribute('recommendation-source') !== null ||
    element.getAttribute('feed-reason') !== null;

  if (!isAd || !isSuggested) {
    const credit = queryDeepFirst(element, CREDIT_BAR_SELECTOR, OWN_ATTR);
    if (credit) {
      const text = deepTextContent(credit);
      if (!isAd && /\bPromoted\b/.test(text)) {
        isAd = true;
      }
      if (!isSuggested && SUGGESTED_PHRASE.test(text)) {
        isSuggested = true;
      }
    }
  }

  return {
    id: extractPostId(element),
    isAd,
    isSuggested,
  };
}

function readSubreddit(element: Element): string {
  const prefixed = element.getAttribute('subreddit-prefixed-name')?.trim();
  if (prefixed) {
    return prefixed;
  }
  const name = element.getAttribute('subreddit-name')?.trim();
  if (name) {
    return name.startsWith('r/') ? name : `r/${name}`;
  }
  const link = queryDeepFirst(element, 'a[href*="/r/"]', OWN_ATTR);
  const href = link?.getAttribute('href') ?? '';
  const match = SUBREDDIT_LINK.exec(href);
  return match?.[1] ?? '';
}

function readAuthor(element: Element): string {
  const attr = element.getAttribute('author')?.trim();
  if (attr) {
    return attr.startsWith('u/') ? attr : `u/${attr}`;
  }
  const link = queryDeepFirst(element, 'a[href*="/user/"], a[href*="/u/"]', OWN_ATTR);
  const href = link?.getAttribute('href') ?? '';
  const match = AUTHOR_LINK.exec(href);
  return match?.[1] ? `u/${match[1]}` : '';
}

function readTitle(element: Element): string {
  const attr = element.getAttribute('post-title')?.trim();
  if (attr) {
    return attr;
  }
  const heading = queryDeepFirst(
    element,
    '[slot="title"], [data-testid="post-title"], h1, h2, h3',
    OWN_ATTR,
  );
  return heading ? deepTextContent(heading) : '';
}

function readDomain(element: Element): string {
  const attr = element.getAttribute('domain')?.trim();
  if (attr) {
    return attr;
  }
  const link = queryDeepFirst(element, 'a[href^="http"]', OWN_ATTR);
  const href = link?.getAttribute('href');
  if (!href) {
    return '';
  }
  try {
    return new URL(href).hostname;
  } catch {
    return '';
  }
}

function readFlair(element: Element): string {
  const attr = element.getAttribute('flair-text')?.trim();
  if (attr) {
    return attr;
  }
  const flair = queryDeepFirst(
    element,
    '[slot="post-flair"], [data-testid="post-flair"], shreddit-post-flair',
    OWN_ATTR,
  );
  return flair ? deepTextContent(flair) : '';
}

export const REDDIT_INTERNAL_HOSTS: readonly string[] = [
  'reddit.com',
  'redd.it',
  'redditmedia.com',
  'redditstatic.com',
];
const REDDIT_MEDIA_HOST =
  /^(?:i|v|preview|external-preview)\.redd\.it$|(?:^|\.)(?:redditmedia\.com|redditstatic\.com)$/i;
const REDDIT_MENTION_TEXT = /^u\/[A-Za-z0-9_-]+$/i;
const REDDIT_MENTION_HREF = /^\/u(?:ser)?\/[A-Za-z0-9_-]+\/?$/i;

/** True when a link inside Reddit post or comment prose represents a `@user` / `u/user` mention. */
export function isRedditMentionAnchor(_anchor: Element, text: string, href: string): boolean {
  return text.startsWith('@') || REDDIT_MENTION_TEXT.test(text) || REDDIT_MENTION_HREF.test(href);
}

export const REDDIT_VIDEO_SELECTOR = 'video, shreddit-player, shreddit-player-2';
const REDDIT_IMAGE_SELECTOR =
  '[slot="post-media-container"] img, gallery-carousel, shreddit-aspect-ratio img, img[alt*="Post image"]';
const REDDIT_CROSSPOST_SELECTOR = '[slot="crosspost-content"], shreddit-crosspost';
const REDDIT_BODY_SELECTOR = '[slot="text-body"], [data-click-id="text"], .post-body';
const REDDIT_LINK_SELECTOR =
  '[data-testid="outbound-link"], [slot="post-media-container"] a[href^="http"]';
const REDDIT_SIGNAL_SCAN_SELECTOR = [
  REDDIT_VIDEO_SELECTOR,
  REDDIT_IMAGE_SELECTOR,
  REDDIT_CROSSPOST_SELECTOR,
  REDDIT_BODY_SELECTOR,
  REDDIT_LINK_SELECTOR,
].join(', ');

function normalizedPathname(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  try {
    return new URL(rawUrl, 'https://reddit.com/').pathname.replace(/\/+$/, '').toLowerCase() || '/';
  } catch {
    return null;
  }
}

function isRedditMediaUrl(resolvedUrl: string): boolean {
  try {
    const parsed = new URL(resolvedUrl);
    if (REDDIT_MEDIA_HOST.test(parsed.hostname)) {
      return true;
    }
    return parsed.pathname.toLowerCase().startsWith('/gallery/');
  } catch {
    return false;
  }
}

/** Lazily extracts canonical Content Signals from a Reddit `shreddit-post` (piercing open Shadow DOM). */
export function readRedditContentSignals(element: HTMLElement): ContentSignals {
  const postType = (element.getAttribute('post-type') ?? '').trim().toLowerCase();
  const selfPermalinkPath = normalizedPathname(element.getAttribute('permalink'));
  const isSelfPermalink = (url: string): boolean =>
    selfPermalinkPath !== null && normalizedPathname(url) === selfPermalinkPath;
  const isCountableInternalUrl = (url: string): boolean =>
    !isSelfPermalink(url) && !isRedditMediaUrl(url);

  let hasVideo = postType === 'video';
  let hasImage = postType === 'image' || postType === 'gallery';
  let isQuoted = postType === 'crosspost';
  const bodyEls: Element[] = [];
  const outboundLinks: Element[] = [];

  // Single shadow-piercing pass instead of 5 separate full-tree walks.
  for (const node of queryDeepAll(element, REDDIT_SIGNAL_SCAN_SELECTOR, OWN_ATTR)) {
    if (!hasVideo && node.matches(REDDIT_VIDEO_SELECTOR)) {
      hasVideo = true;
    }
    if (!hasImage && node.matches(REDDIT_IMAGE_SELECTOR)) {
      hasImage = true;
    }
    if (!isQuoted && node.matches(REDDIT_CROSSPOST_SELECTOR)) {
      isQuoted = true;
    }
    if (node.matches(REDDIT_BODY_SELECTOR)) {
      bodyEls.push(node);
    }
    if (node.matches(REDDIT_LINK_SELECTOR)) {
      outboundLinks.push(node);
    }
  }

  const body = extractBodySignals(bodyEls, {
    internalHosts: REDDIT_INTERNAL_HOSTS,
    skipAttr: OWN_ATTR,
    pierceShadow: true,
    isMentionAnchor: isRedditMentionAnchor,
    unwrapAnchor: (_anchor, href) => {
      const classified = classifyUrl(href, REDDIT_INTERNAL_HOSTS);
      return (
        classified.kind === 'internal' &&
        classified.resolvedUrl !== null &&
        isSelfPermalink(classified.resolvedUrl)
      );
    },
  });

  let extraExternalUrls: Set<string> | undefined;
  let internalUrls: Set<string> | undefined;
  for (const url of body.internalLinkUrls) {
    if (isCountableInternalUrl(url)) {
      internalUrls ??= new Set();
      internalUrls.add(url);
    }
  }

  let hasExternalCard = false;
  const recordHref = (href: string | null | undefined): void => {
    const trimmed = href?.trim();
    if (!trimmed) {
      return;
    }
    const classified = classifyUrl(trimmed, REDDIT_INTERNAL_HOSTS);
    if (classified.kind === 'external' && classified.resolvedUrl) {
      hasExternalCard = true;
      if (!body.externalLinkUrls.has(classified.resolvedUrl)) {
        extraExternalUrls ??= new Set();
        extraExternalUrls.add(classified.resolvedUrl);
      }
    } else if (
      classified.kind === 'internal' &&
      classified.resolvedUrl &&
      isCountableInternalUrl(classified.resolvedUrl)
    ) {
      internalUrls ??= new Set();
      internalUrls.add(classified.resolvedUrl);
    }
  };

  recordHref(element.getAttribute('content-href'));
  for (const link of outboundLinks) {
    recordHref(link.getAttribute('href'));
  }

  const hasLinkCard = postType === 'link' || hasExternalCard;
  const titleText = readTitle(element);
  let writtenText = body.writtenText;
  if (titleText && body.writtenText) {
    writtenText = `${titleText} ${body.writtenText}`;
  } else if (titleText) {
    writtenText = titleText;
  }

  return classifyContentSignals({
    writtenText,
    hasImage,
    hasVideo,
    isQuoted,
    hasLinkCard,
    externalLinkCount: body.externalLinkUrls.size + (extraExternalUrls?.size ?? 0),
    internalLinkCount: internalUrls?.size ?? 0,
    mentionCount: body.mentionCount,
    hashtagCount: body.hashtagCount,
  });
}

/** Absolute link targets inside one or more Reddit subtrees that leave Reddit. */
export function readRedditExternalLinkUrls(roots: readonly Element[]): readonly string[] | null {
  const urls: string[] = [];
  for (const root of roots) {
    for (const link of queryDeepAll(root, 'a[href^="http"]', OWN_ATTR)) {
      const href = link.getAttribute('href') ?? '';
      if (classifyUrl(href, REDDIT_INTERNAL_HOSTS).kind === 'external') {
        urls.push(href);
      }
    }
  }
  return listPart(urls);
}

/** Parts whose text a filter's replace action rewrites on screen. */
const REDDIT_TEXT_PARTS: readonly string[] = [
  'text',
  'body',
  'title',
  'author',
  'subreddit',
  'flair',
];

function readRedditFields(
  element: HTMLElement,
  signals: { readonly isAd: boolean; readonly isSuggested: boolean },
): FilterFields {
  const fields = createLazyFields(
    {
      text: () =>
        [
          fields.get('title'),
          fields.get('subreddit'),
          fields.get('author'),
          fields.get('domain'),
          deepTextContent(element),
        ]
          .filter(Boolean)
          .join(' '),
      title: () => readTitle(element),
      body: () => fields.get('title'),
      subreddit: () => readSubreddit(element),
      author: () => readAuthor(element),
      domain: () => readDomain(element),
      link_urls: () => readRedditExternalLinkUrls([element]),
      flair: () => readFlair(element),
      sponsored: () => (signals.isAd ? 'sponsored' : null),
      suggested: () => (signals.isSuggested ? 'suggested' : null),
    },
    REDDIT_TEXT_PARTS,
  );
  return fields;
}

function isFocalRedditPost(element: HTMLElement, id: string | null): boolean {
  const pathname = element.ownerDocument.defaultView?.location.pathname ?? '';
  const routeMatch = COMMENTS_LINK.exec(pathname);
  if (!routeMatch?.[1]) {
    return false;
  }
  const routePostId = `t3_${routeMatch[1].toLowerCase()}`;
  const resolvedId = id ?? extractPostId(element);
  return resolvedId !== null && resolvedId.toLowerCase() === routePostId;
}

/**
 * Tracks Reddit Shreddit post Web Components (`shreddit-post`,
 * `shreddit-ad-post`, nested open Shadow DOM posts) via shared `SiteFeed`,
 * reading both custom-element attributes and nested open Shadow Root text.
 */
export class RedditFeed extends SiteFeed {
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
        logName: 'reddit-feed',
        itemSpec: REDDIT_POST,
        readerName: 'reddit-post-meta',
        readDomSignals,
        readText: (element) => {
          const combined = [
            element.getAttribute('post-title') ?? '',
            element.getAttribute('subreddit-prefixed-name') ?? '',
            element.getAttribute('author') ?? '',
            deepTextContent(element),
          ]
            .filter(Boolean)
            .join(' ');
          return combined.length > 0 ? combined : null;
        },
        readFields: readRedditFields,
        readSignals: readRedditContentSignals,
        isPermalink: isFocalRedditPost,
      },
      onBridgeActive,
    );
  }
}
