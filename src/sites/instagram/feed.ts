import type { PageBridge } from '../../core/bridge';
import type { ContentSignals } from '../../core/content-signals';
import type { DomEnvironment } from '../../core/dom-env';
import type { FilterFields } from '../../core/filter-engine';
import type { Locate } from '../../core/locator';
import type { SiteFeedItem } from '../shared/feed';
import { classifyContentSignals, extractBodySignals } from '../../core/content-signals';
import { walkDeepTextNodes } from '../../core/dom';
import { createLazyFields, listPart } from '../../core/filter-engine';
import { OWN_ATTR } from '../../core/surface';
import { SiteFeed } from '../shared/feed';
import { IG_FEED_POST } from './selectors';

export type InstagramPost = SiteFeedItem;

const SHORTCODE_LINK = /\/(?:p|reel|reels)\/([A-Za-z0-9_-]{4,})/;
const SHORTCODE_SELECTOR = 'a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]';

function extractShortcode(article: Element): string | null {
  const link = article.querySelector(SHORTCODE_SELECTOR);
  const href = link?.getAttribute('href');
  if (!href) {
    return null;
  }
  return SHORTCODE_LINK.exec(href)?.[1] ?? null;
}

// Exclude post captions and comment bodies so user-authored text reading
// "Sponsored" or "Suggested for you" never false-positives as an ad/suggestion badge.
const IG_CAPTION_EXCLUDE = 'h1, [data-testid="post-comment-root"]';

function readInstagramDomSignals(article: HTMLElement): {
  id: string | null;
  isAd: boolean;
  isSuggested: boolean;
} {
  let isAd = false;
  let isSuggested = false;
  walkDeepTextNodes(
    article,
    (node) => {
      const raw = (node.nodeValue ?? '').trim();
      if (!raw || raw.length > 32) {
        return;
      }
      if (/^Sponsored$/i.test(raw)) {
        isAd = true;
      } else if (/^Suggested for you$/i.test(raw)) {
        isSuggested = true;
      }
      return isAd && isSuggested ? true : undefined;
    },
    {
      excludeSelector: IG_CAPTION_EXCLUDE,
      skipAttr: OWN_ATTR,
      pierceShadow: false,
    },
  );
  return {
    id: extractShortcode(article),
    isAd,
    isSuggested,
  };
}

/** Parts whose text a filter's replace action rewrites on screen. */
const INSTAGRAM_TEXT_PARTS: readonly string[] = ['text', 'body', 'author', 'hashtags'];
export const IG_INTERNAL_HOSTS: readonly string[] = ['instagram.com', 'instagr.am'];
const OWN_SELECTOR = `[${OWN_ATTR}]`;
const IG_EXPLICIT_CAPTION_SELECTOR = 'h1, [data-testid="post-caption"]';

function findExplicitCaptions(article: HTMLElement): Element[] {
  const captions: Element[] = [];
  for (const el of article.querySelectorAll(IG_EXPLICIT_CAPTION_SELECTOR)) {
    if (!el.closest(OWN_SELECTOR)) {
      captions.push(el);
    }
  }
  return captions;
}
const IG_FALLBACK_SKIP_SELECTOR = `header, footer, button, [role="button"], time, form, nav, [data-testid="post-comment-root"], ${SHORTCODE_SELECTOR}`;
const IG_REDIRECT_HOST_RE = /l\.instagram\.com/i;
const IG_CHROME_INTERNAL_PATH_RE =
  /^\/(?:[A-Za-z0-9._]+|explore\/locations\/[^/]+|reels\/audio\/[^/]+|p\/[^/]+\/liked_by)\/?$/i;

export function isInstagramChromeInternalUrl(resolvedUrl: string): boolean {
  try {
    return IG_CHROME_INTERNAL_PATH_RE.test(new URL(resolvedUrl).pathname);
  } catch {
    return false;
  }
}

export function unwrapInstagramHref(href: string): string | null {
  if (!IG_REDIRECT_HOST_RE.test(href)) {
    return null;
  }
  try {
    const parsed = new URL(href, 'https://instagram.com/');
    if (parsed.hostname.toLowerCase() === 'l.instagram.com') {
      return parsed.searchParams.get('u');
    }
  } catch {
    // Ignore malformed hrefs.
  }
  return null;
}

/** Lazily extracts canonical Content Signals from an Instagram `<article>` post. */
export function readInstagramContentSignals(article: HTMLElement): ContentSignals {
  const hasVideo = article.querySelector('video') !== null;
  let hasImage = false;
  for (const img of article.querySelectorAll('img')) {
    if (!img.closest('header') && !img.closest(OWN_SELECTOR)) {
      hasImage = true;
      break;
    }
  }
  const explicitCaptions = findExplicitCaptions(article);
  const useFallback = explicitCaptions.length === 0;
  const body = extractBodySignals(useFallback ? [article] : explicitCaptions, {
    internalHosts: IG_INTERNAL_HOSTS,
    resolveHref: unwrapInstagramHref,
    skipAttr: OWN_ATTR,
    ...(useFallback ? { skipSelector: IG_FALLBACK_SKIP_SELECTOR } : {}),
    isHashtagAnchor: (_anchor, text, href) =>
      text.startsWith('#') || href.includes('/explore/tags/'),
  });

  let internalLinkCount = 0;
  if (useFallback) {
    for (const url of body.internalLinkUrls) {
      if (!isInstagramChromeInternalUrl(url)) {
        internalLinkCount++;
      }
    }
  } else {
    internalLinkCount = body.internalLinkUrls.size;
  }

  return classifyContentSignals({
    writtenText: body.writtenText,
    hasImage,
    hasVideo,
    isQuoted: false,
    hasLinkCard: false,
    externalLinkCount: body.externalLinkUrls.size,
    internalLinkCount,
    mentionCount: body.mentionCount,
    hashtagCount: body.hashtagCount,
  });
}

function readExplicitCaptionText(article: HTMLElement): string {
  const parts: string[] = [];
  for (const el of findExplicitCaptions(article)) {
    const text = (el.textContent ?? '').trim();
    if (text) {
      parts.push(text);
    }
  }
  return parts.join('\n');
}

const SINGLE_POST_ROUTE = /^\/(?:p|reel)\/([A-Za-z0-9_-]{4,})(?:\/|$)/;

function isFocalInstagramPost(article: HTMLElement): boolean {
  const pathMatch = SINGLE_POST_ROUTE.exec(
    article.ownerDocument.defaultView?.location.pathname ?? '',
  );
  if (!pathMatch) {
    return false;
  }
  const routeCode = pathMatch[1];
  // Compare against the DOM shortcode directly so MAIN-world PK enrichment
  // (which replaces `item.id` with a numeric media PK) never breaks focal detection.
  const domCode = extractShortcode(article);
  if (domCode !== null) {
    return domCode === routeCode;
  }
  // A single-post view or modal dialog `<article>` may omit a self-referential link;
  // only treat it as focal when it lives inside the post dialog or is the primary `<main>` article.
  return (
    article.closest('[role="dialog"]') !== null ||
    article.ownerDocument.querySelector('main article') === article
  );
}

function readInstagramFields(
  article: HTMLElement,
  signals: { readonly isAd: boolean; readonly isSuggested: boolean },
): FilterFields {
  const fields = createLazyFields(
    {
      text: () => article.textContent ?? '',
      body: () => readExplicitCaptionText(article) || (fields.get('text') as string),
      author: () =>
        article.querySelector('header a[href^="/"]')?.textContent?.trim() ??
        article.querySelector('a[role="link"]')?.textContent?.trim() ??
        '',
      hashtags: () =>
        listPart(
          [...article.querySelectorAll('a[href*="/explore/tags/"]')].map((a) =>
            (a.textContent ?? '').trim().replace(/^#/, ''),
          ),
        ),
      image_text: () =>
        listPart(
          [...article.querySelectorAll('img[alt]')].map(
            (img) => img.getAttribute('alt')?.trim() ?? '',
          ),
        ),
      sponsored: () => (signals.isAd ? 'sponsored' : null),
      suggested: () => (signals.isSuggested ? 'suggested' : null),
    },
    INSTAGRAM_TEXT_PARTS,
  );
  return fields;
}

/**
 * Tracks Instagram `<article>` feed posts via shared `SiteFeed` and enriches
 * each post with React fiber + Network Tap ad/suggested metadata over the
 * `PageBridge`.
 */
export class InstagramFeed extends SiteFeed {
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
        logName: 'ig-feed',
        itemSpec: IG_FEED_POST,
        readerName: 'ig-post-meta',
        readDomSignals: readInstagramDomSignals,
        readFields: readInstagramFields,
        readSignals: readInstagramContentSignals,
        isPermalink: isFocalInstagramPost,
      },
      onBridgeActive,
    );
  }
}
