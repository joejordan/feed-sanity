// Reddit (Shreddit) comment thread filtering & inline thread filter bar:
// - Unified Content Shields (media/GIFs, links, tag-only, @mentions, emojis,
//   minimum written words, and muted comment keywords — optionally mirroring
//   Feed Posts shields via `reddit_comments_match_posts`)
// - Full Custom Filter Rules (`Keep` overrides built-in comment shields;
//   author/text/link_urls rules apply while post-only fields stay empty)
// - Strictly isolates each `<shreddit-comment>` from nested child comments in
//   O(own subtree) without traversing nested `<shreddit-comment>` children
// - Optional inline thread filter bar above `shreddit-comment-tree` morphing
//   into a compact lower-right dock on scroll (`ScopeFilterInstrument`)

import type { BodySignalExtractOptions, ContentSignals } from '../../../core/content-signals';
import type { FilterFields } from '../../../core/filter-engine';
import type { CommentFilterItem } from '../../../features/shared/comment-filters';
import type { RedditPage } from '../feature';
import { classifyContentSignals, extractBodySignals } from '../../../core/content-signals';
import { queryDeepFirst } from '../../../core/dom';
import { readCustomEmojiAlt } from '../../../core/emoji';
import { createLazyFields } from '../../../core/filter-engine';
import { OWN_ATTR } from '../../../core/surface';
import { createCommentFiltersFeature } from '../../../features/shared/comment-filters';
import {
  REDDIT_COMMENT_SHIELD_KEYS,
  REDDIT_COMMENTS_MATCH_POSTS_KEY,
  REDDIT_POST_SHIELD_KEYS,
} from '../content-shields';
import {
  deepTextContent,
  isRedditMentionAnchor,
  REDDIT_INTERNAL_HOSTS,
  REDDIT_VIDEO_SELECTOR,
  readRedditExternalLinkUrls,
} from '../feed';
import { redditPageType } from '../page';
import { REDDIT_COMMENT } from '../selectors';

const COMMENT_BODY_SELECTOR =
  '[slot="comment"], [id$="-comment-rtjson-content"], [data-testid="comment"]';
const COMMENT_TEXT_PARTS: readonly string[] = ['text', 'body', 'author'];
const REDDIT_POST_ID_RE = /\/comments\/([a-z0-9]+)/i;

/** Walks out of any open `ShadowRoot` so inline filter bars always mount in light DOM where styles & outside-click listeners apply. */
function lightDomAnchor(el: Element | null): Element | null {
  let cur = el;
  while (cur) {
    const root = cur.getRootNode();
    if (root === cur.ownerDocument) {
      return cur;
    }
    cur = 'host' in root && root.host instanceof Element ? root.host : null;
  }
  return null;
}

function redditPostRouteKey(doc: Document): string {
  const pathname = doc.defaultView?.location.pathname ?? location.pathname;
  return REDDIT_POST_ID_RE.exec(pathname)?.[1]?.toLowerCase() ?? pathname;
}

/**
 * Walks only `comment`'s own light + open Shadow DOM children, stopping before
 * nested `<shreddit-comment>` children and stopping descent once a body wrapper
 * matches (avoiding both quadratic nested-tree walks and nested body double-counts).
 */
function findOwnCommentBodies(comment: HTMLElement): Element[] {
  const bodies: Element[] = [];
  const visitChildren = (parent: Element | ShadowRoot): void => {
    for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
      if (child.hasAttribute(OWN_ATTR) || child.localName === 'shreddit-comment') {
        continue;
      }
      if (child.matches(COMMENT_BODY_SELECTOR)) {
        bodies.push(child);
        continue;
      }
      if (child.shadowRoot) {
        visitChildren(child.shadowRoot);
      }
      visitChildren(child);
    }
  };
  if (comment.shadowRoot) {
    visitChildren(comment.shadowRoot);
  }
  visitChildren(comment);
  return bodies;
}

function isCustomEmojiImage(img: Element): boolean {
  const src = (img.getAttribute('src') ?? '').toLowerCase();
  if (src.includes('emoji') || src.includes('snoomoji')) {
    return true;
  }
  const alt = (img.getAttribute('alt') ?? '').trim();
  return alt.startsWith(':') && alt.endsWith(':') && alt.length > 2;
}

const REDDIT_COMMENT_BODY_OPTIONS: BodySignalExtractOptions = {
  internalHosts: REDDIT_INTERNAL_HOSTS,
  skipAttr: OWN_ATTR,
  pierceShadow: true,
  isMentionAnchor: isRedditMentionAnchor,
  readImgAlt: (img) => readCustomEmojiAlt(img, isCustomEmojiImage),
};

function readCommentAuthor(comment: HTMLElement): string {
  const attr = comment.getAttribute('author')?.trim();
  if (attr) {
    return attr.startsWith('u/') ? attr : `u/${attr}`;
  }
  return '';
}

function readCommentId(comment: HTMLElement): string | null {
  const raw = comment.getAttribute('thingid') ?? comment.getAttribute('id');
  const trimmed = raw?.trim();
  return trimmed ? trimmed.toLowerCase() : null;
}

function detectCommentMedia(bodyEls: readonly Element[]): {
  readonly hasImage: boolean;
  readonly hasVideo: boolean;
} {
  let hasImage = false;
  let hasVideo = false;
  const visit = (node: Element): void => {
    if (node.hasAttribute(OWN_ATTR)) {
      return;
    }
    if (!hasVideo && node.matches(REDDIT_VIDEO_SELECTOR)) {
      hasVideo = true;
    }
    if (!hasImage) {
      const tag = node.localName;
      if (
        tag === 'shreddit-media-lightbox-listener' ||
        node.getAttribute('data-testid') === 'comment-media' ||
        (tag === 'img' && !isCustomEmojiImage(node))
      ) {
        hasImage = true;
      }
    }
    if (hasImage && hasVideo) {
      return;
    }
    if (node.shadowRoot) {
      for (let child = node.shadowRoot.firstElementChild; child; child = child.nextElementSibling) {
        visit(child);
        if (hasImage && hasVideo) {
          return;
        }
      }
    }
    for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
      visit(child);
      if (hasImage && hasVideo) {
        return;
      }
    }
  };
  for (const root of bodyEls) {
    visit(root);
    if (hasImage && hasVideo) {
      break;
    }
  }
  return { hasImage, hasVideo };
}

function readCommentSignals(bodyEls: readonly Element[]): ContentSignals {
  const body = extractBodySignals(bodyEls, REDDIT_COMMENT_BODY_OPTIONS);
  const { hasImage, hasVideo } = detectCommentMedia(bodyEls);

  return classifyContentSignals({
    writtenText: body.writtenText,
    hasImage,
    hasVideo,
    isQuoted: false,
    hasLinkCard: false,
    externalLinkCount: body.externalLinkUrls.size,
    internalLinkCount: body.internalLinkUrls.size,
    mentionCount: body.mentionCount,
    hashtagCount: body.hashtagCount,
  });
}

function parseRedditComment(comment: HTMLElement): CommentFilterItem | null {
  if (redditPageType() !== 'post') {
    return null;
  }
  const author = readCommentAuthor(comment);
  const readBodyText = (bodies: readonly Element[]): string =>
    bodies
      .map((el) => deepTextContent(el))
      .filter(Boolean)
      .join(' ');

  return {
    element: comment,
    id: readCommentId(comment),
    readLowerText: () =>
      `${author} ${readBodyText(findOwnCommentBodies(comment))}`.trim().toLowerCase(),
    readSignals: () => readCommentSignals(findOwnCommentBodies(comment)),
    readFields: (): FilterFields => {
      let cachedBodies: Element[] | undefined;
      const getBodies = (): Element[] => {
        cachedBodies ??= findOwnCommentBodies(comment);
        return cachedBodies;
      };
      const fields = createLazyFields(
        {
          text: () => `${author} ${fields.get('body') ?? ''}`.trim(),
          body: () => readBodyText(getBodies()),
          author: () => author,
          link_urls: () => readRedditExternalLinkUrls(getBodies()),
        },
        COMMENT_TEXT_PARTS,
      );
      return fields;
    },
  };
}

export default createCommentFiltersFeature<RedditPage>({
  id: 'reddit_comment_filters',
  logName: 'reddit-comments',
  target: REDDIT_COMMENT,
  parse: parseRedditComment,
  shieldKeys: REDDIT_COMMENT_SHIELD_KEYS,
  matchPrimaryKey: REDDIT_COMMENTS_MATCH_POSTS_KEY,
  primaryKeys: REDDIT_POST_SHIELD_KEYS,
  primaryScopeLabel: 'Feed Posts',
  showBarKey: 'reddit_comments_show_filter_bar',
  matchDescription:
    'Automatically mirror your Feed Posts content shields onto thread comments instead of tuning them separately.',
  barDescription:
    'Display a unified comment filter bar above Reddit comment trees that morphs into a compact lower-right dock on scroll with presets, live counts, and shield controls.',
  pierceShadow: true,
  pauseMedia: true,
  isOnRoute: () => redditPageType() === 'post',
  routeKey: redditPostRouteKey,
  tagPrefix: 'reddit-comment',
  mountInline: (doc, bar) => {
    const tree = lightDomAnchor(
      queryDeepFirst(doc, 'shreddit-comment-tree, [data-testid="comments-page-tree"]', OWN_ATTR),
    );
    if (tree?.parentElement) {
      tree.before(bar);
      return true;
    }
    const firstComment = lightDomAnchor(queryDeepFirst(doc, 'shreddit-comment', OWN_ATTR));
    if (firstComment?.parentElement) {
      firstComment.before(bar);
      return true;
    }
    const main = doc.querySelector('main');
    if (main) {
      main.prepend(bar);
      return true;
    }
    return false;
  },
});
