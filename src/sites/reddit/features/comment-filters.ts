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

import type { ContentSignals } from '../../../core/content-signals';
import type { FilterFields } from '../../../core/filter-engine';
import type { ContentShieldHideReason } from '../../../features/shared/content-shields';
import type { FilterableItem } from '../../../features/shared/item-filters';
import { classifyContentSignals, extractBodySignals } from '../../../core/content-signals';
import { queryDeepFirst } from '../../../core/dom';
import { createLazyFields } from '../../../core/filter-engine';
import { OWN_ATTR } from '../../../core/surface';
import { pauseMediaIn } from '../../../features/shared/apply-filter-outcome';
import {
  bindContentShieldScope,
  buildThreadShieldOptionSpecs,
  classifyContentShieldItem,
} from '../../../features/shared/content-shields';
import { createItemFilterController } from '../../../features/shared/item-filters';
import { createDomItemStream } from '../../../features/shared/item-stream';
import { createRouteThreadBarHost } from '../../../features/shared/scope-filter-bar';
import {
  REDDIT_COMMENT_SHIELD_KEYS,
  REDDIT_COMMENTS_MATCH_POSTS_KEY,
  REDDIT_POST_SHIELD_KEYS,
} from '../content-shields';
import { defineRedditFeature } from '../feature';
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
const NON_ASCII_RE = /[^\x20-\x7e]/;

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

const COMMENT_FILTER_OPTIONS = buildThreadShieldOptionSpecs({
  keys: REDDIT_COMMENT_SHIELD_KEYS,
  matchPrimaryKey: REDDIT_COMMENTS_MATCH_POSTS_KEY,
  showFilterBarKey: 'reddit_comments_show_filter_bar',
  nounSingular: 'comment',
  nounPlural: 'comments',
  matchDescription:
    'Automatically mirror your Feed Posts content shields onto thread comments instead of tuning them separately.',
  barTitle: 'Show inline comment filter bar',
  barDescription:
    'Display a unified comment filter bar above Reddit comment trees that morphs into a compact lower-right dock on scroll with presets, live counts, and shield controls.',
});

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
  const body = extractBodySignals(bodyEls, {
    internalHosts: REDDIT_INTERNAL_HOSTS,
    skipAttr: OWN_ATTR,
    pierceShadow: true,
    isMentionAnchor: isRedditMentionAnchor,
    // Map ASCII `:shortcode:` Snoomojis to a Unicode emoji marker so emoji shields classify them
    // as emojis rather than written words.
    readImgAlt: (img) => {
      if (!isCustomEmojiImage(img)) {
        return null;
      }
      const alt = img.getAttribute('alt')?.trim() ?? '';
      return NON_ASCII_RE.test(alt) ? alt : '🙂';
    },
  });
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

interface RedditCommentItem extends FilterableItem {
  readonly readLowerText: () => string;
}

function parseRedditComment(comment: HTMLElement): RedditCommentItem | null {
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

export default defineRedditFeature({
  id: 'reddit_comment_filters',
  options: COMMENT_FILTER_OPTIONS,
  setup({ page, options, data, scope, badge }) {
    const isOnPostRoute = (): boolean => redditPageType() === 'post';

    const syncAll = (): void => {
      controller.sync();
      barHost.flush();
    };

    const shieldBinding = bindContentShieldScope(options, scope, {
      keys: REDDIT_COMMENT_SHIELD_KEYS,
      matchPrimaryKey: REDDIT_COMMENTS_MATCH_POSTS_KEY,
      primaryKeys: REDDIT_POST_SHIELD_KEYS,
      onChange: syncAll,
    });

    const commentStream = createDomItemStream<RedditCommentItem>({
      logName: 'reddit-comments',
      env: page.env,
      target: page.locate(REDDIT_COMMENT),
      recomputeOnUrlChange: true,
      parse: parseRedditComment,
    });

    const controller = createItemFilterController<
      RedditCommentItem,
      ContentShieldHideReason | null
    >({
      source: commentStream,
      data,
      scope,
      badge,
      itemNoun: 'comment',
      pierceShadow: true,
      isActive: isOnPostRoute,
      onRouteChange: page.onUrlChange,
      shieldScope: {
        scopeId: 'comments',
        isShieldReason: (reason) => reason !== 'custom',
      },
      hasBuiltInRules: shieldBinding.hasActive,
      shouldBuiltInHide: (comment) =>
        classifyContentShieldItem(
          shieldBinding.getState(),
          shieldBinding.getKeywords(),
          comment.readSignals,
          comment.readLowerText,
        ),
      classifyHidden: (_comment, result) =>
        result.customHidden || result.builtInReason === 'keyword' ? 'custom' : 'other',
      onHide: (el) => pauseMediaIn(el, true),
    });

    const barHost = createRouteThreadBarHost({
      doc: page.doc,
      env: page.env,
      options,
      scope,
      controller,
      source: commentStream,
      shieldBinding,
      showBarKey: 'reddit_comments_show_filter_bar',
      isOnRoute: isOnPostRoute,
      routeKey: () => redditPostRouteKey(page.doc),
      onRouteChange: page.onUrlChange,
      syncRouteActive: true,
      config: {
        mode: 'bar-and-dock',
        tagPrefix: 'reddit-comment',
        popoverId: 'fs-reddit-comment-popover',
        nounSingular: 'comment',
        nounPlural: 'comments',
        scopeTitle: 'Comment',
        primaryScopeLabel: 'Feed Posts',
        mountInline: (bar) => {
          const tree = lightDomAnchor(
            queryDeepFirst(
              page.doc,
              'shreddit-comment-tree, [data-testid="comments-page-tree"]',
              OWN_ATTR,
            ),
          );
          if (tree?.parentElement) {
            tree.before(bar);
            return true;
          }
          const firstComment = lightDomAnchor(
            queryDeepFirst(page.doc, 'shreddit-comment', OWN_ATTR),
          );
          if (firstComment?.parentElement) {
            firstComment.before(bar);
            return true;
          }
          const main = page.doc.querySelector('main');
          if (main) {
            main.prepend(bar);
            return true;
          }
          return false;
        },
      },
    });

    syncAll();
  },
});
