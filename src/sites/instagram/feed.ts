import type { PageBridge } from '../../core/bridge';
import type { DomEnvironment } from '../../core/dom-env';
import type { FilterFields } from '../../core/filter-engine';
import type { Locate } from '../../core/locator';
import type { SiteFeedItem } from '../shared/feed';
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

function readInstagramFields(
  article: HTMLElement,
  signals: { readonly isAd: boolean; readonly isSuggested: boolean },
): FilterFields {
  const fields = createLazyFields(
    {
      text: () => article.textContent ?? '',
      body: () => fields.get('text'),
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
      },
      onBridgeActive,
    );
  }
}
