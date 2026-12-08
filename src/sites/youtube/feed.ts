import type { PageBridge } from '../../core/bridge';
import type { DomEnvironment } from '../../core/dom-env';
import type { FilterFields } from '../../core/filter-engine';
import type { Locate } from '../../core/locator';
import type { SiteFeedItem } from '../shared/feed';
import { createLazyFields, listPart } from '../../core/filter-engine';
import { SiteFeed } from '../shared/feed';
import { isYouTubeAdCard } from './dom-signals';
import { YT_FEED_ITEM } from './selectors';

export type YouTubeFeedItem = SiteFeedItem;

const WATCH_ID_RE = /[?&]v=([A-Za-z0-9_-]{6,32})/;
const SHORTS_ID_RE = /\/shorts\/([A-Za-z0-9_-]{6,32})/;
const MIX_LIST_RE = /[?&]list=RD[A-Za-z0-9_-]+/;

const WATCHED_PROGRESS_SELECTOR =
  'yt-thumbnail-overlay-progress-bar-view-model, .ytThumbnailOverlayProgressBarHostWatchedProgressBar, ytd-thumbnail-overlay-resume-playback-renderer';
const LIVE_BADGE_SELECTOR =
  '.ytBadgeShapeLive, .ytBadgeShapeThumbnailLive, [overlay-style="LIVE"], .badge-style-type-live-now, .badge-style-type-live-now-alternate';

function scanCardLinks(element: Element): { readonly id: string | null; readonly isMix: boolean } {
  let id: string | null = null;
  let isMix = false;
  for (const link of element.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href') ?? '';
    if (!id) {
      const watchMatch = WATCH_ID_RE.exec(href);
      if (watchMatch?.[1]) {
        id = watchMatch[1];
      } else {
        const shortsMatch = SHORTS_ID_RE.exec(href);
        if (shortsMatch?.[1]) {
          id = shortsMatch[1];
        }
      }
    }
    if (!isMix && MIX_LIST_RE.test(href)) {
      isMix = true;
    }
    if (id && isMix) {
      break;
    }
  }
  return { id, isMix };
}

function isDomMixCard(element: Element): boolean {
  for (const link of element.querySelectorAll('a[href*="list=RD"]')) {
    if (MIX_LIST_RE.test(link.getAttribute('href') ?? '')) {
      return true;
    }
  }
  return false;
}

/** True when a card carries YouTube's watched progress bar (DOM or MAIN-world ViewModel data). */
export function isWatchedYouTubeCard(
  element: Element,
  meta?: Readonly<Record<string, unknown>>,
): boolean {
  if (meta?.isWatched === true) {
    return true;
  }
  if (typeof meta?.watchedPercent === 'number' && meta.watchedPercent > 0) {
    return true;
  }
  return element.querySelector(WATCHED_PROGRESS_SELECTOR) !== null;
}

function readDomSignals(element: HTMLElement): {
  readonly id: string | null;
  readonly isAd: boolean;
  readonly isSuggested: boolean;
} {
  if (isYouTubeAdCard(element)) {
    return { id: null, isAd: true, isSuggested: false };
  }
  const { id, isMix } = scanCardLinks(element);
  return { id, isAd: false, isSuggested: isMix };
}

function readTitle(element: Element, meta?: Readonly<Record<string, unknown>>): string {
  if (typeof meta?.title === 'string' && meta.title.length > 0) {
    return meta.title;
  }
  const heading = element.querySelector(
    'yt-lockup-metadata-view-model h3, a#video-title, #video-title, h3 a',
  );
  return (heading?.textContent ?? '').trim();
}

function readChannel(element: Element, meta?: Readonly<Record<string, unknown>>): string {
  if (typeof meta?.channel === 'string' && meta.channel.length > 0) {
    return meta.channel;
  }
  const channel = element.querySelector(
    'ytd-channel-name #text, ytd-channel-name a, yt-content-metadata-view-model .yt-content-metadata-view-model__metadata-row:first-child',
  );
  return (channel?.textContent ?? '').trim();
}

function readDuration(element: Element, meta?: Readonly<Record<string, unknown>>): string {
  if (typeof meta?.durationText === 'string' && meta.durationText.length > 0) {
    return meta.durationText;
  }
  const badge = element.querySelector(
    'yt-thumbnail-badge-view-model badge-shape, ytd-thumbnail-overlay-time-status-renderer #text',
  );
  const text = (badge?.textContent ?? '').trim();
  return /^\d+:\d{2}/.test(text) ? text : '';
}

function readViews(element: Element, meta?: Readonly<Record<string, unknown>>): string {
  if (typeof meta?.viewCountText === 'string' && meta.viewCountText.length > 0) {
    return meta.viewCountText;
  }
  const metaLine = element.querySelector('#metadata-line, yt-content-metadata-view-model');
  return (metaLine?.textContent ?? '').trim();
}

function readStatusList(
  element: Element,
  isSuggested: boolean,
  meta?: Readonly<Record<string, unknown>>,
): readonly string[] | null {
  const statuses: string[] = [];
  if (meta?.isLive === true || element.querySelector(LIVE_BADGE_SELECTOR) !== null) {
    statuses.push('live');
  }
  if (isSuggested || meta?.isMix === true || isDomMixCard(element)) {
    statuses.push('mix');
  }
  if (isWatchedYouTubeCard(element, meta)) {
    statuses.push('watched');
  }
  if (
    meta?.contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST' ||
    element.querySelector('yt-collection-thumbnail-view-model') !== null
  ) {
    statuses.push('playlist');
  }
  return listPart(statuses);
}

function readLinkUrls(element: Element): readonly string[] | null {
  return listPart(
    [...element.querySelectorAll('a[href]')]
      .map((link) => link.getAttribute('href') ?? '')
      .filter((href) => href.length > 0),
  );
}

function readYouTubeFields(
  element: HTMLElement,
  {
    isAd,
    isSuggested,
    meta,
  }: {
    readonly isAd: boolean;
    readonly isSuggested: boolean;
    readonly meta?: Readonly<Record<string, unknown>>;
  },
): FilterFields {
  return createLazyFields(
    {
      text: () => (element.textContent ?? '').trim(),
      title: () => readTitle(element, meta),
      channel: () => readChannel(element, meta),
      duration: () => readDuration(element, meta),
      views: () => readViews(element, meta),
      status: () => readStatusList(element, isSuggested, meta),
      link_urls: () => readLinkUrls(element),
      sponsored: () => (isAd ? 'sponsored' : null),
      suggested: () => (isSuggested ? 'suggested' : null),
    },
    ['text', 'title'],
  );
}

/**
 * YouTube `FeedCapability` implementation tracking video & ad cards across
 * Home, Subscriptions, Search, Channel grids, and Watch `#related` via both
 * fast DOM checks and MAIN-world Polymer / ViewModel `yt-item-meta` enrichment.
 */
export class YouTubeFeed extends SiteFeed {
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
        logName: 'youtube-feed',
        itemSpec: YT_FEED_ITEM,
        readerName: 'yt-item-meta',
        readDomSignals,
        readText: (element) => {
          const text = (element.textContent ?? '').trim();
          return text.length > 0 ? text : null;
        },
        readFields: readYouTubeFields,
      },
      onBridgeActive,
    );
  }
}
