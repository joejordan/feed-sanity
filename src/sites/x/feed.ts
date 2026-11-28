import type { PageBridge } from '../../core/bridge';
import type { DomEnvironment } from '../../core/dom-env';
import type { FilterFields } from '../../core/filter-engine';
import type { Locate } from '../../core/locator';
import type { SiteFeedItem } from '../shared/feed';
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
  if (article.querySelector('[data-testid="placementTracking"]') !== null) {
    return true;
  }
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

function readXFields(
  article: HTMLElement,
  signals: { readonly isAd: boolean; readonly isSuggested: boolean },
): FilterFields {
  const fields = createLazyFields(
    {
      text: () => article.textContent ?? '',
      body: () => {
        const direct = article.querySelector('[data-testid="tweetText"]')?.textContent;
        return direct || (fields.get('text') as string);
      },
      author: () => article.querySelector('[data-testid="User-Name"]')?.textContent ?? '',
      hashtags: () =>
        listPart(
          [...article.querySelectorAll('a[href^="/hashtag/"]')].map((a) =>
            (a.textContent ?? '').trim().replace(/^#/, ''),
          ),
        ),
      link_urls: () =>
        listPart(
          [...article.querySelectorAll('a[href]')]
            .map((a) => a.getAttribute('href') ?? '')
            .filter((href) => href.startsWith('http')),
        ),
      image_text: () =>
        listPart(
          [...article.querySelectorAll('img[alt]')]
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
      },
      onBridgeActive,
    );
  }
}
