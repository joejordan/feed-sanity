// Truth Social feed & post filtering:
// - Zero-flash 1 px Virtuoso-safe ad, GPT slot, HTML card ad, promoted post,
//   paid boost ("Sponsored Truth"), and logged-out interstitial hiding
// - Built-in shields for ReTruths, quotes, group posts, link cards, image posts,
//   image-only posts, emoji-only posts, and emoji-spam thresholds
// - Bulk keyword blocklist + full custom Filter Rules (including numeric likes,
//   retruths, replies, emoji_count, media_count, word_count, and age conditions)

import type { Scope } from '../../../core/scope';
import type { ItemFilterSource } from '../../../features/shared/item-filters';
import type { TruthSocialPage } from '../feature';
import type { TruthSocialStatus } from '../statuses';
import { addStyle } from '../../../core/dom';
import { DEFAULT_EMOJI_SPAM_MAX, normalizeEmojiSpamMax } from '../../../core/emoji';
import { testAgeCondition } from '../../../core/filter-engine';
import { getNerdStatsRecorder } from '../../../core/nerd-stats';
import { COLLAPSE_HIDE_DECLARATIONS } from '../../../core/surface';
import { parseKeywords, pauseMediaIn } from '../../../features/shared/apply-filter-outcome';
import { createItemFilterController } from '../../../features/shared/item-filters';
import { defineTruthSocialFeature } from '../feature';
import { truthSocialPageType } from '../page';
import {
  TS_AD_ITEM_SELECTOR,
  TS_AD_SLOT,
  TS_INTERSTITIAL_AD_SELECTOR,
  TS_TOP_BANNER_AD_SELECTOR,
  TS_VIRTUOSO_ITEM_SELECTOR,
} from '../selectors';

const AD_HIDE_STYLE_ID = 'feed_sanity_ts_hide_ads';
// Collapse Virtuoso ad wrappers to 1 px instead of `display: none` so
// `react-virtuoso` never logs "Zero-sized element, this should not happen".
const AD_HIDE_CSS = `
${TS_AD_ITEM_SELECTOR} { ${COLLAPSE_HIDE_DECLARATIONS} }
${TS_TOP_BANNER_AD_SELECTOR},
${TS_INTERSTITIAL_AD_SELECTOR} {
  display: none !important;
}
`.trim();

/**
 * Filters `TruthSocialStatus` stream to feed/timeline posts (replies are owned by
 * `ts_reply_filters`) while handling Virtuoso DOM recycling when a tracked node
 * transitions between post and reply kinds.
 */
function createFeedPostSource(
  statuses: TruthSocialPage['statuses'],
): ItemFilterSource<TruthSocialStatus> {
  const activePosts = new Map<HTMLElement, TruthSocialStatus>();
  let addListener: ((status: TruthSocialStatus) => void) | undefined;
  let removeListener: ((status: TruthSocialStatus) => void) | undefined;

  return {
    onAdd(listener) {
      addListener = listener;
      const stop = statuses.onAdd((status) => {
        if (!status.isReply) {
          activePosts.set(status.statusElement, status);
          listener(status);
        }
      });
      return () => {
        addListener = undefined;
        activePosts.clear();
        stop();
      };
    },
    onUpdate(listener) {
      return statuses.onUpdate((status) => {
        const prev = activePosts.get(status.statusElement);
        if (status.isReply) {
          if (prev) {
            activePosts.delete(status.statusElement);
            removeListener?.(prev);
          }
          return;
        }
        if (prev && prev.element !== status.element) {
          activePosts.delete(status.statusElement);
          removeListener?.(prev);
          activePosts.set(status.statusElement, status);
          addListener?.(status);
          return;
        }
        activePosts.set(status.statusElement, status);
        if (prev) {
          listener(status);
        } else {
          addListener?.(status);
        }
      });
    },
    onRemove(listener) {
      removeListener = listener;
      const stop = statuses.onRemove((status) => {
        const prev = activePosts.get(status.statusElement);
        if (prev) {
          activePosts.delete(status.statusElement);
          listener(prev);
        }
      });
      return () => {
        removeListener = undefined;
        stop();
      };
    },
    onReset: (listener) =>
      statuses.onReset(() => {
        for (const [el, status] of [...activePosts]) {
          if (!el.isConnected) {
            activePosts.delete(el);
            removeListener?.(status);
          }
        }
        listener();
      }),
  };
}

interface FeedFilterFlags {
  hideAds: boolean;
  hideReTruths: boolean;
  hideQuotes: boolean;
  hideGroupPosts: boolean;
  hideLinkCards: boolean;
  hideImageOnly: boolean;
  hideWithImages: boolean;
  hideEmojiOnly: boolean;
  hideEmojiSpam: boolean;
}

export default defineTruthSocialFeature({
  id: 'ts_feed_filters',
  options: {
    ts_hide_ads: {
      section: 'Filtering',
      group: 'Quick Shields',
      title: 'Hide ads, boosts & interstitials',
      description:
        'Hide Google ad slots, sponsored cards, promoted posts, paid Boosted Truths, and logged-out ad modals.',
      keywords: ['ads', 'sponsored', 'boost', 'boosted', 'promoted', 'gpt', 'interstitial'],
      default: true,
    },
    ts_hide_retruths: {
      section: 'Filtering',
      group: 'Quick Shields',
      title: 'Hide ReTruths',
      description: 'Hide reposted (ReTruthed) posts from timelines.',
      keywords: ['retruth', 'repost', 'retweet', 'reblog'],
      default: false,
    },
    ts_hide_quotes: {
      section: 'Filtering',
      group: 'Quick Shields',
      title: 'Hide quote-Truths',
      description: 'Hide posts that embed a quoted post.',
      keywords: ['quote', 'quoted', 'repost'],
      default: false,
    },
    ts_hide_group_posts: {
      section: 'Filtering',
      group: 'Quick Shields',
      title: 'Hide group posts in feeds',
      description:
        'Hide posts from Groups on your Home feed and timelines (kept visible inside /group/ pages).',
      keywords: ['group', 'groups', 'communities'],
      default: false,
    },
    ts_hide_link_cards: {
      section: 'Filtering',
      group: 'Quick Shields',
      title: 'Hide link preview posts',
      description: 'Hide posts with external article or website link preview cards.',
      keywords: ['link', 'card', 'preview', 'articles'],
      default: false,
    },
    ts_posts_hide_image_only: {
      section: 'Filtering',
      group: 'Image & Emoji Filters',
      title: 'Hide image-only posts',
      description:
        'Hide timeline posts that attach an image without any written text (ignoring @mentions).',
      keywords: ['image', 'meme', 'photo', 'spam', 'picture', 'text'],
      default: false,
    },
    ts_posts_hide_with_images: {
      section: 'Filtering',
      group: 'Image & Emoji Filters',
      title: 'Hide all posts with images',
      description:
        'Hide every timeline post containing an attached image to focus on written posts.',
      keywords: ['image', 'photo', 'picture', 'media', 'text only'],
      default: false,
    },
    ts_posts_hide_emoji_only: {
      section: 'Filtering',
      group: 'Image & Emoji Filters',
      title: 'Hide emoji-only posts',
      description: 'Hide posts whose body contains only Unicode emojis and no written text.',
      keywords: ['emoji', 'spam', 'icons', 'text'],
      default: false,
    },
    ts_posts_hide_emoji_spam: {
      section: 'Filtering',
      group: 'Image & Emoji Filters',
      title: 'Filter emoji-spam posts',
      description: 'Hide posts containing more than the allowed number of Unicode emojis.',
      keywords: ['emoji', 'spam', 'limit', 'max', 'threshold'],
      default: false,
    },
    ts_posts_emoji_spam_max: {
      section: 'Filtering',
      group: 'Image & Emoji Filters',
      dependsOn: 'ts_posts_hide_emoji_spam',
      title: 'Max emojis per post',
      description:
        'Hide posts with more than this many emojis in the post body (default 3 hides posts with 4 or more).',
      keywords: ['emoji', 'spam', 'limit', 'max', 'threshold', 'count'],
      default: DEFAULT_EMOJI_SPAM_MAX,
    },
    ts_keywords: {
      section: 'Filtering',
      group: 'Bulk Keyword Blocklist',
      advanced: true,
      title: 'Hide posts matching keywords',
      description:
        'One word or phrase per line (case-insensitive). Matches post text, author, link cards, and quoted posts.',
      keywords: ['mute', 'words', 'blocklist', 'keywords', 'filter'],
      default: '',
      multiline: true,
    },
  },
  setup({ page, options, data, scope, badge }) {
    const statsRecorder = getNerdStatsRecorder(data);

    const flags: FeedFilterFlags = {
      hideAds: false,
      hideReTruths: false,
      hideQuotes: false,
      hideGroupPosts: false,
      hideLinkCards: false,
      hideImageOnly: false,
      hideWithImages: false,
      hideEmojiOnly: false,
      hideEmojiSpam: false,
    };
    let emojiSpamMax = DEFAULT_EMOJI_SPAM_MAX;
    let keywords: string[] = [];

    let statusBadgeCount = 0;
    // Map each ad marker element to its Virtuoso/modal wrapper with ref-counting so
    // recycled `[data-index]` wrappers evict cleanly when their inner ad slot unmounts.
    const adNodeToWrapper = new Map<Element, HTMLElement>();
    const wrapperRefCounts = new Map<HTMLElement, number>();
    let adSlotScope: Scope | undefined;

    const emitBadge = (): void => {
      badge(statusBadgeCount + wrapperRefCounts.size);
    };

    const syncAdSlots = (): void => {
      if (flags.hideAds && !adSlotScope && !scope.disposed) {
        adSlotScope = scope.child();
        adSlotScope.add(addStyle(AD_HIDE_STYLE_ID, AD_HIDE_CSS, page.doc));
        adSlotScope.add(
          page.watch(page.locate(TS_AD_SLOT), {
            added: (el) => {
              const wrapper =
                el.closest<HTMLElement>(TS_VIRTUOSO_ITEM_SELECTOR) ??
                el.closest<HTMLElement>('[data-testid="modal"]') ??
                (el instanceof HTMLElement ? el : null);
              if (!wrapper || adNodeToWrapper.has(el)) {
                return;
              }
              if (wrapper.matches('[data-testid="modal"]')) {
                wrapper.querySelector<HTMLButtonElement>('[data-testid="close-modal"]')?.click();
              }
              adNodeToWrapper.set(el, wrapper);
              const prevCount = wrapperRefCounts.get(wrapper) ?? 0;
              wrapperRefCounts.set(wrapper, prevCount + 1);
              if (prevCount === 0) {
                statsRecorder.recordHidden(wrapper, 'ad');
                emitBadge();
              }
            },
            removed: (el) => {
              const wrapper = adNodeToWrapper.get(el);
              if (!wrapper) {
                return;
              }
              adNodeToWrapper.delete(el);
              const nextCount = (wrapperRefCounts.get(wrapper) ?? 1) - 1;
              if (nextCount <= 0) {
                wrapperRefCounts.delete(wrapper);
                emitBadge();
              } else {
                wrapperRefCounts.set(wrapper, nextCount);
              }
            },
          }),
        );
        adSlotScope.add(() => {
          adNodeToWrapper.clear();
          wrapperRefCounts.clear();
          emitBadge();
        });
      } else if (!flags.hideAds && adSlotScope) {
        adSlotScope.dispose();
        adSlotScope = undefined;
      }
    };

    const shouldBuiltInHide = (status: TruthSocialStatus): boolean => {
      if (flags.hideAds && status.isAd && truthSocialPageType() !== 'boosts') {
        return true;
      }
      if (flags.hideReTruths && status.isReTruth) {
        return true;
      }
      if (flags.hideQuotes && status.isQuoted) {
        return true;
      }
      if (flags.hideGroupPosts && status.isGroup && truthSocialPageType() !== 'group') {
        return true;
      }
      if (flags.hideLinkCards && status.hasLinkCard) {
        return true;
      }
      if (flags.hideWithImages && status.hasImage) {
        return true;
      }
      if (flags.hideImageOnly && status.isImageOnly) {
        return true;
      }
      if (flags.hideEmojiOnly && status.isEmojiOnly) {
        return true;
      }
      if (flags.hideEmojiSpam && status.emojiCount > emojiSpamMax) {
        return true;
      }
      if (keywords.length === 0) {
        return false;
      }
      const lower = status.readLowerText();
      return keywords.some((word) => lower.includes(word));
    };

    const { sync } = createItemFilterController<TruthSocialStatus>({
      source: createFeedPostSource(page.statuses),
      data,
      scope,
      badge: (count) => {
        statusBadgeCount = count;
        emitBadge();
      },
      itemNoun: 'post',
      hideMode: 'collapse',
      hasBuiltInRules: () =>
        flags.hideAds ||
        flags.hideReTruths ||
        flags.hideQuotes ||
        flags.hideGroupPosts ||
        flags.hideLinkCards ||
        flags.hideImageOnly ||
        flags.hideWithImages ||
        flags.hideEmojiOnly ||
        flags.hideEmojiSpam ||
        keywords.length > 0,
      shouldBuiltInHide,
      fallbackFields: (status) => status.readFields(),
      classifyHidden: (status) => (status.isAd ? 'ad' : 'custom'),
      onHide: pauseMediaIn,
      testCondition: (status) =>
        status.postedAt
          ? (condition, ctx) =>
              condition.kind === 'age'
                ? testAgeCondition(condition, status.postedAt, ctx.now)
                : undefined
          : undefined,
    });

    let ready = false;
    const syncIfReady = (): void => {
      if (ready) {
        syncAdSlots();
        sync();
      }
    };

    const watchFlag = <K extends keyof FeedFilterFlags>(
      optionKey:
        | 'ts_hide_ads'
        | 'ts_hide_retruths'
        | 'ts_hide_quotes'
        | 'ts_hide_group_posts'
        | 'ts_hide_link_cards'
        | 'ts_posts_hide_image_only'
        | 'ts_posts_hide_with_images'
        | 'ts_posts_hide_emoji_only'
        | 'ts_posts_hide_emoji_spam',
      flag: K,
    ): void => {
      options.watch(optionKey, (val) => {
        flags[flag] = val;
        syncIfReady();
      });
    };

    watchFlag('ts_hide_ads', 'hideAds');
    watchFlag('ts_hide_retruths', 'hideReTruths');
    watchFlag('ts_hide_quotes', 'hideQuotes');
    watchFlag('ts_hide_group_posts', 'hideGroupPosts');
    watchFlag('ts_hide_link_cards', 'hideLinkCards');
    watchFlag('ts_posts_hide_image_only', 'hideImageOnly');
    watchFlag('ts_posts_hide_with_images', 'hideWithImages');
    watchFlag('ts_posts_hide_emoji_only', 'hideEmojiOnly');
    watchFlag('ts_posts_hide_emoji_spam', 'hideEmojiSpam');

    options.watch('ts_posts_emoji_spam_max', (val) => {
      emojiSpamMax = normalizeEmojiSpamMax(val);
      if (ready && flags.hideEmojiSpam) {
        sync();
      }
    });
    options.watch('ts_keywords', (val) => {
      keywords = parseKeywords(val);
      syncIfReady();
    });

    ready = true;
    syncAdSlots();
    sync();
  },
});
