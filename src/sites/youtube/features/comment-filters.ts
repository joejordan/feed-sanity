// YouTube Watch comment thread filtering & inline thread filter bar:
// - Unified Content Shields (external/internal links including `youtube.com/redirect`,
//   tag-only comments, @mention spam, emojis including YouTube custom emoji `<img>`s,
//   minimum written words, and muted comment keywords)
// - Full Custom Filter Rules (`Keep` overrides built-in comment shields; author/text/link_urls
//   apply while video-only fields stay empty)
// - Strictly reads each thread's top-level comment (`#comment`) so nested `#replies`
//   never leak into parent comment signals

import type { BodySignalExtractOptions, ContentSignals } from '../../../core/content-signals';
import type { FilterFields } from '../../../core/filter-engine';
import type { CommentFilterItem } from '../../../features/shared/comment-filters';
import type { YouTubePage } from '../feature';
import {
  classifyContentSignals,
  classifyUrl,
  extractBodySignals,
} from '../../../core/content-signals';
import { readCustomEmojiAlt } from '../../../core/emoji';
import { createLazyFields, listPart } from '../../../core/filter-engine';
import { OWN_ATTR } from '../../../core/surface';
import { createCommentFiltersFeature } from '../../../features/shared/comment-filters';
import { classifyContentShieldItem } from '../../../features/shared/content-shields';
import { YT_COMMENT_SHIELD_KEYS } from '../content-shields';
import { youtubePageType } from '../page';
import { YT_COMMENT_THREAD, YT_DOCK_OBSTACLE_SELECTOR } from '../selectors';

const YT_INTERNAL_HOSTS: readonly string[] = ['youtube.com', 'youtu.be'];
const YT_COMMENT_ROOT_SELECTOR = 'ytd-comment-view-model#comment, ytd-comment-renderer#comment';
const YT_COMMENT_BODY_SELECTOR = '#content-text';
const YT_COMMENT_AUTHOR_SELECTOR = '#author-text, a[href^="/@"], a[href^="/channel/"]';
const YT_COMMENT_TEXT_PARTS: readonly string[] = ['text', 'body', 'channel', 'author'];

function unwrapYouTubeRedirect(href: string): string | null {
  if (!href.includes('/redirect')) {
    return null;
  }
  try {
    const parsed = new URL(href, 'https://www.youtube.com/');
    const host = parsed.hostname.toLowerCase();
    if (
      (host === 'youtube.com' || host.endsWith('.youtube.com')) &&
      parsed.pathname === '/redirect'
    ) {
      return parsed.searchParams.get('q')?.trim() || null;
    }
  } catch {
    // Ignore malformed hrefs.
  }
  return null;
}

function isYouTubeEmojiImage(img: Element): boolean {
  if (img.classList.contains('yt-core-attributed-string__image-element')) {
    return true;
  }
  const src = (img.getAttribute('src') ?? '').toLowerCase();
  return src.includes('emoji') || src.includes('ytimg.com/s/gaming');
}

const YT_BODY_SIGNAL_OPTIONS: BodySignalExtractOptions = {
  internalHosts: YT_INTERNAL_HOSTS,
  skipAttr: OWN_ATTR,
  resolveHref: unwrapYouTubeRedirect,
  isHashtagAnchor: (_anchor, text, href) => text.startsWith('#') || href.startsWith('/hashtag/'),
  isMentionAnchor: (_anchor, text, href) => text.startsWith('@') || href.startsWith('/@'),
  readImgAlt: (img) => readCustomEmojiAlt(img, isYouTubeEmojiImage),
};

const EMPTY_YT_COMMENT_SIGNALS: ContentSignals = classifyContentSignals({
  writtenText: '',
  hasImage: false,
  hasVideo: false,
  isQuoted: false,
  hasLinkCard: false,
  externalLinkCount: 0,
  internalLinkCount: 0,
  mentionCount: 0,
  hashtagCount: 0,
});

function readCommentAuthor(commentRoot: Element): string {
  return commentRoot.querySelector(YT_COMMENT_AUTHOR_SELECTOR)?.textContent?.trim() ?? '';
}

function readCommentId(commentRoot: Element): string | null {
  const link = commentRoot.querySelector<HTMLAnchorElement>('a[href*="lc="]');
  const href = link?.getAttribute('href');
  if (!href) {
    return null;
  }
  try {
    const lc = new URL(href, 'https://www.youtube.com/').searchParams.get('lc')?.trim();
    return lc || null;
  } catch {
    return null;
  }
}

function readCommentSignals(bodyEl: Element | null): ContentSignals {
  if (!bodyEl) {
    return EMPTY_YT_COMMENT_SIGNALS;
  }
  const body = extractBodySignals([bodyEl], YT_BODY_SIGNAL_OPTIONS);
  return classifyContentSignals({
    writtenText: body.writtenText,
    hasImage: false,
    hasVideo: false,
    isQuoted: false,
    hasLinkCard: false,
    externalLinkCount: body.externalLinkUrls.size,
    internalLinkCount: body.internalLinkUrls.size,
    mentionCount: body.mentionCount,
    hashtagCount: body.hashtagCount,
  });
}

function readCommentLinkUrls(bodyEl: Element | null): readonly string[] | null {
  if (!bodyEl) {
    return null;
  }
  const urls: string[] = [];
  for (const link of bodyEl.querySelectorAll('a[href]')) {
    const raw = link.getAttribute('href') ?? '';
    const unwrapped = unwrapYouTubeRedirect(raw) ?? raw;
    if (classifyUrl(unwrapped, YT_INTERNAL_HOSTS).kind === 'external') {
      urls.push(unwrapped);
    }
  }
  return listPart(urls);
}

function youtubeWatchRouteKey(doc: Document): string {
  const loc = doc.defaultView?.location ?? location;
  const videoId = new URLSearchParams(loc.search).get('v')?.trim();
  return videoId || loc.pathname;
}

function parseYouTubeComment(thread: HTMLElement): CommentFilterItem | null {
  if (youtubePageType() !== 'watch') {
    return null;
  }
  const commentRoot = thread.querySelector(YT_COMMENT_ROOT_SELECTOR) ?? thread;
  const queryBodyEl = (): Element | null => commentRoot.querySelector(YT_COMMENT_BODY_SELECTOR);
  const readAuthor = (): string => readCommentAuthor(commentRoot);

  return {
    element: thread,
    id: readCommentId(commentRoot),
    readSignals: () => readCommentSignals(queryBodyEl()),
    evalShields: (state, keywords) => {
      let cachedBodyEl: Element | null | undefined;
      const getBodyEl = (): Element | null => {
        if (cachedBodyEl === undefined) {
          cachedBodyEl = queryBodyEl();
        }
        return cachedBodyEl;
      };
      return classifyContentShieldItem(
        state,
        keywords,
        () => readCommentSignals(getBodyEl()),
        () => `${readAuthor()} ${getBodyEl()?.textContent?.trim() ?? ''}`.trim().toLowerCase(),
      );
    },
    readFields: (): FilterFields => {
      let cachedBodyEl: Element | null | undefined;
      const getBodyEl = (): Element | null => {
        if (cachedBodyEl === undefined) {
          cachedBodyEl = queryBodyEl();
        }
        return cachedBodyEl;
      };
      const fields = createLazyFields(
        {
          text: () => `${fields.get('channel') ?? ''} ${fields.get('body') ?? ''}`.trim(),
          body: () => getBodyEl()?.textContent?.trim() ?? '',
          channel: readAuthor,
          author: readAuthor,
          link_urls: () => readCommentLinkUrls(getBodyEl()),
        },
        YT_COMMENT_TEXT_PARTS,
      );
      return fields;
    },
  };
}

export default createCommentFiltersFeature<YouTubePage>({
  id: 'yt_comment_filters',
  logName: 'yt-comments',
  target: YT_COMMENT_THREAD,
  parse: parseYouTubeComment,
  shieldKeys: YT_COMMENT_SHIELD_KEYS,
  showBarKey: 'yt_comments_show_filter_bar',
  barDescription:
    'Display a unified comment filter bar above YouTube Watch comments that morphs into a compact lower-right dock on scroll with presets, live counts, and shield controls.',
  pierceShadow: false,
  isOnRoute: () => youtubePageType() === 'watch',
  routeKey: youtubeWatchRouteKey,
  tagPrefix: 'yt-comment',
  dockObstacleSelector: YT_DOCK_OBSTACLE_SELECTOR,
  dockObstacleAttributes: ['active'],
  mountInline: (doc, bar) => {
    const comments = doc.querySelector('ytd-comments#comments');
    const contents = comments?.querySelector('#contents');
    if (contents?.parentElement) {
      contents.before(bar);
      return true;
    }
    if (comments) {
      comments.prepend(bar);
      return true;
    }
    return false;
  },
});
