// Instagram post & reel comment filtering & inline thread filter bar:
// - Unified Content Shields for `/p/<shortcode>` and `/reel/<shortcode>` comments
//   (GIF/media stickers, external/internal links including `l.instagram.com`,
//   tag-only comments, @mention spam, emojis, minimum written words, and muted
//   comment keywords — optionally mirroring Feed Posts shields via `ig_comments_match_posts`)
// - Full Custom Filter Rules (`Keep` overrides built-in comment shields)
// - Walks only each comment's own subtree in O(own nodes), stopping before nested
//   child comments and Feed Sanity overlays (`OWN_ATTR`)

import type { ContentSignals, ExtractedBodySignals } from '../../../core/content-signals';
import type { FilterFields } from '../../../core/filter-engine';
import type { CommentFilterItem } from '../../../features/shared/comment-filters';
import type { InstagramPage } from '../feature';
import {
  classifyContentSignals,
  classifyUrl,
  extractBodySignals,
} from '../../../core/content-signals';
import { createLazyFields, listPart } from '../../../core/filter-engine';
import { OWN_ATTR } from '../../../core/surface';
import { createCommentFiltersFeature } from '../../../features/shared/comment-filters';
import { classifyContentShieldItem } from '../../../features/shared/content-shields';
import {
  IG_COMMENT_SHIELD_KEYS,
  IG_COMMENTS_MATCH_POSTS_KEY,
  IG_POST_SHIELD_KEYS,
} from '../content-shields';
import { IG_INTERNAL_HOSTS, isInstagramChromeInternalUrl, unwrapInstagramHref } from '../feed';
import { instagramPageType } from '../page';
import { IG_COMMENT, IG_DOCK_OBSTACLE_SELECTOR } from '../selectors';

const IG_COMMENT_SELECTOR = '[data-testid="post-comment-root"], [data-testid="post-comment-item"]';
const IG_COMMENT_SKIP_SELECTOR = 'button, [role="button"], time, nav, form';
const IG_COMMENT_BODY_SKIP_SELECTOR = `${IG_COMMENT_SKIP_SELECTOR}, ${IG_COMMENT_SELECTOR}`;
const IG_COMMENT_TEXT_PARTS: readonly string[] = ['text', 'body', 'author', 'hashtags'];
const IG_POST_ROUTE_RE = /^\/(?:p|reel)\/([A-Za-z0-9_-]+)/;
const IG_AUTHOR_HREF_RE = /^\/([A-Za-z0-9._]+)\/?$/;
const IG_COMMENT_ID_RE = /\/c\/(\d+)/;
const IG_RESERVED_PATHS = new Set(['p', 'reel', 'reels', 'explore', 'direct', 'stories', 'tags']);

const isInstagramHashtagAnchor = (
  _anchor: HTMLAnchorElement,
  text: string,
  href: string,
): boolean => text.startsWith('#') || href.startsWith('/explore/tags/');

function instagramPostRouteKey(doc: Document): string {
  const pathname = doc.defaultView?.location.pathname ?? location.pathname;
  return IG_POST_ROUTE_RE.exec(pathname)?.[1] ?? pathname;
}

/**
 * Top-down traversal of `comment`'s own descendant elements, skipping nested
 * child comments and `OWN_ATTR` overlays without quadratic ancestor walks.
 * Return `true` from `visit` to stop traversal early.
 */
function walkOwnCommentElements(
  comment: HTMLElement,
  visit: (el: Element) => boolean | undefined,
): void {
  const walk = (parent: Element): boolean => {
    for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
      if (child.hasAttribute(OWN_ATTR) || child.matches(IG_COMMENT_SELECTOR)) {
        continue;
      }
      if (visit(child) === true) {
        return true;
      }
      if (walk(child)) {
        return true;
      }
    }
    return false;
  };
  walk(comment);
}

function readCommentAuthorLink(comment: HTMLElement): HTMLAnchorElement | null {
  let found: HTMLAnchorElement | null = null;
  walkOwnCommentElements(comment, (el) => {
    if (el.localName !== 'a') {
      return;
    }
    const href = el.getAttribute('href') ?? '';
    const match = IG_AUTHOR_HREF_RE.exec(href);
    if (match?.[1] && !IG_RESERVED_PATHS.has(match[1].toLowerCase())) {
      found = el as HTMLAnchorElement;
      return true;
    }
  });
  return found;
}

function readCommentAuthorFromLink(link: HTMLAnchorElement | null): string {
  if (!link) {
    return '';
  }
  const text = link.textContent?.trim();
  if (text) {
    return text;
  }
  return IG_AUTHOR_HREF_RE.exec(link.getAttribute('href') ?? '')?.[1] ?? '';
}

function readCommentId(comment: HTMLElement): string | null {
  const explicit = (comment.getAttribute('data-comment-id') ?? comment.id).trim();
  if (explicit) {
    return explicit;
  }
  let matchId: string | null = null;
  walkOwnCommentElements(comment, (el) => {
    if (el.localName !== 'a') {
      return;
    }
    const href = el.getAttribute('href');
    const match = href ? IG_COMMENT_ID_RE.exec(href) : null;
    if (match?.[1]) {
      matchId = `c_${match[1]}`;
      return true;
    }
  });
  return matchId;
}

function hasCommentMedia(comment: HTMLElement): {
  readonly hasImage: boolean;
  readonly hasVideo: boolean;
} {
  let hasImage = false;
  let hasVideo = false;
  walkOwnCommentElements(comment, (el) => {
    if (el.localName === 'video') {
      hasVideo = true;
    } else if (
      !hasImage &&
      el.localName === 'img' &&
      !el.closest('header, a[href]') &&
      !(el.getAttribute('alt') ?? '').toLowerCase().includes('profile picture')
    ) {
      hasImage = true;
    }
    return hasImage && hasVideo ? true : undefined;
  });
  return { hasImage, hasVideo };
}

function isCommentChromeAnchor(el: Element, authorLink: HTMLAnchorElement | null): boolean {
  if (el === authorLink) {
    return true;
  }
  if (el.localName !== 'a') {
    return false;
  }
  const href = el.getAttribute('href') ?? '';
  if (IG_COMMENT_ID_RE.test(href) || el.querySelector('time') !== null) {
    return true;
  }
  // Avatar / profile links wrapping an image or repeating the author profile handle are chrome, not links.
  if (IG_AUTHOR_HREF_RE.test(href)) {
    const authorHref = authorLink?.getAttribute('href');
    if ((authorHref && href === authorHref) || el.querySelector('img') !== null) {
      return true;
    }
  }
  return false;
}

function collectOwnCommentRoots(
  comment: HTMLElement,
  authorLink: HTMLAnchorElement | null,
): Element[] {
  const roots: Element[] = [];
  for (let child = comment.firstElementChild; child; child = child.nextElementSibling) {
    if (
      isCommentChromeAnchor(child, authorLink) ||
      child.hasAttribute(OWN_ATTR) ||
      child.matches(IG_COMMENT_BODY_SKIP_SELECTOR)
    ) {
      continue;
    }
    roots.push(child);
  }
  return roots;
}

function extractCommentBody(
  comment: HTMLElement,
  authorLink: HTMLAnchorElement | null,
): ExtractedBodySignals {
  return extractBodySignals(collectOwnCommentRoots(comment, authorLink), {
    internalHosts: IG_INTERNAL_HOSTS,
    skipAttr: OWN_ATTR,
    skipSelector: IG_COMMENT_BODY_SKIP_SELECTOR,
    skipElement: (el) => isCommentChromeAnchor(el, authorLink),
    resolveHref: unwrapInstagramHref,
    isHashtagAnchor: isInstagramHashtagAnchor,
    isMentionAnchor: (anchor, text) => anchor !== authorLink && text.startsWith('@'),
  });
}

/** Reads full own-comment body text (keeping `#hashtags`, `@mentions`, and link labels for keyword & custom rules). */
function readOwnCommentRawText(comment: HTMLElement, authorLink: HTMLAnchorElement | null): string {
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue?.trim();
      if (text) {
        parts.push(text);
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }
    const el = node as Element;
    if (
      isCommentChromeAnchor(el, authorLink) ||
      el.hasAttribute(OWN_ATTR) ||
      el.matches(IG_COMMENT_BODY_SKIP_SELECTOR)
    ) {
      return;
    }
    for (let child = el.firstChild; child; child = child.nextSibling) {
      walk(child);
    }
  };
  for (const root of collectOwnCommentRoots(comment, authorLink)) {
    walk(root);
  }
  return parts.join(' ');
}

function readCommentSignals(comment: HTMLElement, body: ExtractedBodySignals): ContentSignals {
  const { hasImage, hasVideo } = hasCommentMedia(comment);
  let internalLinkCount = 0;
  for (const url of body.internalLinkUrls) {
    if (!isInstagramChromeInternalUrl(url) && !IG_COMMENT_ID_RE.test(url)) {
      internalLinkCount++;
    }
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

function readCommentHashtags(comment: HTMLElement): readonly string[] | null {
  const tags: string[] = [];
  walkOwnCommentElements(comment, (el) => {
    if (el.localName !== 'a' || !(el.getAttribute('href') ?? '').startsWith('/explore/tags/')) {
      return;
    }
    const text = (el.textContent ?? '').trim().replace(/^#/, '');
    if (text) {
      tags.push(text);
    }
  });
  return listPart(tags);
}

function readCommentLinkUrls(comment: HTMLElement): readonly string[] | null {
  const urls: string[] = [];
  walkOwnCommentElements(comment, (el) => {
    if (el.localName !== 'a' || !el.hasAttribute('href')) {
      return;
    }
    const raw = el.getAttribute('href') ?? '';
    const unwrapped = unwrapInstagramHref(raw) ?? raw;
    if (classifyUrl(unwrapped, IG_INTERNAL_HOSTS).kind === 'external') {
      urls.push(unwrapped);
    }
  });
  return listPart(urls);
}

function parseInstagramComment(comment: HTMLElement): CommentFilterItem | null {
  if (instagramPageType() !== 'post') {
    return null;
  }

  return {
    element: comment,
    id: readCommentId(comment),
    readSignals: () =>
      readCommentSignals(comment, extractCommentBody(comment, readCommentAuthorLink(comment))),
    evalShields: (state, keywords) => {
      let cachedAuthorLink: HTMLAnchorElement | null | undefined;
      let cachedBody: ExtractedBodySignals | undefined;
      const getAuthorLink = (): HTMLAnchorElement | null => {
        if (cachedAuthorLink === undefined) {
          cachedAuthorLink = readCommentAuthorLink(comment);
        }
        return cachedAuthorLink;
      };
      const getBody = (): ExtractedBodySignals => {
        cachedBody ??= extractCommentBody(comment, getAuthorLink());
        return cachedBody;
      };
      return classifyContentShieldItem(
        state,
        keywords,
        () => readCommentSignals(comment, getBody()),
        () =>
          `${readCommentAuthorFromLink(getAuthorLink())} ${readOwnCommentRawText(comment, getAuthorLink())}`
            .trim()
            .toLowerCase(),
      );
    },
    readFields: (): FilterFields => {
      let cachedAuthorLink: HTMLAnchorElement | null | undefined;
      const getAuthorLink = (): HTMLAnchorElement | null => {
        if (cachedAuthorLink === undefined) {
          cachedAuthorLink = readCommentAuthorLink(comment);
        }
        return cachedAuthorLink;
      };
      const fields = createLazyFields(
        {
          text: () => `${fields.get('author') ?? ''} ${fields.get('body') ?? ''}`.trim(),
          body: () => readOwnCommentRawText(comment, getAuthorLink()),
          author: () => readCommentAuthorFromLink(getAuthorLink()),
          hashtags: () => readCommentHashtags(comment),
          link_urls: () => readCommentLinkUrls(comment),
        },
        IG_COMMENT_TEXT_PARTS,
      );
      return fields;
    },
  };
}

export default createCommentFiltersFeature<InstagramPage>({
  id: 'ig_comment_filters',
  logName: 'ig-comments',
  target: IG_COMMENT,
  parse: parseInstagramComment,
  shieldKeys: IG_COMMENT_SHIELD_KEYS,
  matchPrimaryKey: IG_COMMENTS_MATCH_POSTS_KEY,
  primaryKeys: IG_POST_SHIELD_KEYS,
  primaryScopeLabel: 'Feed Posts',
  showBarKey: 'ig_comments_show_filter_bar',
  matchDescription:
    'Automatically mirror your Feed Posts content shields onto post and reel comments instead of tuning them separately.',
  barDescription:
    'Display a unified comment filter bar on Instagram post and reel pages that morphs into a compact lower-right dock on scroll with presets, live counts, and shield controls.',
  pierceShadow: false,
  pauseMedia: true,
  isOnRoute: () => instagramPageType() === 'post',
  routeKey: instagramPostRouteKey,
  tagPrefix: 'ig-comment',
  dockObstacleSelector: IG_DOCK_OBSTACLE_SELECTOR,
  mountInline: (doc, bar) => {
    const firstComment = doc.querySelector(IG_COMMENT_SELECTOR);
    const listContainer = firstComment?.closest('ul');
    if (listContainer?.parentElement) {
      listContainer.before(bar);
      return true;
    }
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
