// Facebook Content Shields option-key wiring, lazy DOM signal extraction, and
// note labels shared by `post_filters`, `filtersPanel`, and standalone Settings.

import type { ContentHideReason, ContentSignals } from '../../core/content-signals';
import type { Locate } from '../../core/locator';
import type { PostFields } from '../../facebook/post-fields';
import {
  classifyContentSignals,
  classifyUrl,
  extractBodySignals,
} from '../../core/content-signals';
import { outboundTarget } from '../../facebook/post-fields';
import {
  isExcluded,
  notOwnSelector,
  postElements,
  postMessages,
  textSkip,
} from '../../facebook/post-text';
import { POST_HEADER } from '../../facebook/selectors';
import { contentShieldKeys, singleScopeShieldsConfig } from '../shared/content-shields';

export const FB_POST_SHIELD_KEYS = contentShieldKeys('fb_posts');

export const FACEBOOK_CONTENT_SHIELDS_CONFIG = singleScopeShieldsConfig(
  'Facebook',
  FB_POST_SHIELD_KEYS,
  'Feed Posts',
);

const FB_INTERNAL_HOSTS: readonly string[] = ['facebook.com', 'fb.com', 'fb.me'];

const SHIELD_NOTE_LABELS: Readonly<Record<ContentHideReason, string>> = {
  'media-only': 'Hidden by Content Shield (media-only)',
  'media': 'Hidden by Content Shield (photos & videos)',
  'external-link': 'Hidden by Content Shield (external link)',
  'internal-link': 'Hidden by Content Shield (link)',
  'tag-only': 'Hidden by Content Shield (tag-only)',
  'mention-spam': 'Hidden by Content Shield (@mention spam)',
  'emoji-only': 'Hidden by Content Shield (emoji-only)',
  'emoji-spam': 'Hidden by Content Shield (emoji spam)',
  'short': 'Hidden by Content Shield (too few words)',
};

export function shieldNoteLabel(reason: ContentHideReason): string {
  return SHIELD_NOTE_LABELS[reason];
}

function isFacebookEmojiImg(img: HTMLImageElement): boolean {
  const src = img.getAttribute('src') ?? '';
  if (src.includes('emoji.php')) {
    return true;
  }
  const height = img.getAttribute('height');
  const width = img.getAttribute('width');
  return height === '16' && width === '16' && Boolean(img.getAttribute('alt')?.trim());
}

/** Lazily extracts canonical Content Signals from a Facebook feed post. */
export function readFacebookContentSignals(
  content: Element,
  locate: Locate,
  fields: PostFields,
): ContentSignals {
  const excluded = notOwnSelector(locate);
  const headers = postElements(content, locate(POST_HEADER), locate);
  const messages = postMessages(content, locate);
  const body = extractBodySignals(messages, {
    internalHosts: FB_INTERNAL_HOSTS,
    resolveHref: outboundTarget,
    skipSelector: textSkip(locate),
    readImgAlt: (img) => (isFacebookEmojiImg(img) ? img.getAttribute('alt') : null),
    isHashtagAnchor: (_anchor, text, href) => text.startsWith('#') || href.includes('/hashtag/'),
  });

  // `fields.get('link_urls')` is already deduplicated via `distinct()`, but `outboundTarget`
  // treats `fb.com` / `fb.me` as outbound; filter against `FB_INTERNAL_HOSTS` before counting.
  const fieldLinks = (fields.get('link_urls') as readonly string[] | null) ?? [];
  let extraExternalLinks = 0;
  for (const url of fieldLinks) {
    const classified = classifyUrl(url, FB_INTERNAL_HOSTS);
    if (
      classified.kind === 'external' &&
      classified.resolvedUrl &&
      !body.externalLinkUrls.has(classified.resolvedUrl)
    ) {
      extraExternalLinks++;
    }
  }

  let hasVideo = false;
  for (const video of content.querySelectorAll('video')) {
    if (!isExcluded(video, content, excluded)) {
      hasVideo = true;
      break;
    }
  }

  let hasImage = false;
  for (const img of content.querySelectorAll<HTMLImageElement>('img')) {
    if (
      !isFacebookEmojiImg(img) &&
      !isExcluded(img, content, excluded) &&
      !headers.some((header) => header.contains(img))
    ) {
      hasImage = true;
      break;
    }
  }

  return classifyContentSignals({
    writtenText: body.writtenText,
    hasImage,
    hasVideo,
    isQuoted: headers.length > 1,
    hasLinkCard: extraExternalLinks > 0,
    externalLinkCount: body.externalLinkUrls.size + extraExternalLinks,
    internalLinkCount: body.internalLinkUrls.size,
    mentionCount: body.mentionCount,
    hashtagCount: body.hashtagCount,
  });
}
