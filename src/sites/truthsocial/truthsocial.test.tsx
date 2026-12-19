import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeatureRunner } from '../../core/app';
import { getContentShieldTracker } from '../../core/content-signals';
import { getFilterHitTracker } from '../../core/filter-hits';
import { CUSTOM_FILTERS_KEY, newAction, newCondition, newFilter } from '../../core/filter-types';
import { Options } from '../../core/options';
import { SavedData } from '../../core/saved';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import { enforceStrictTrustedTypes, inMemoryStore } from '../../core/testing';
import { LIVE_THEMES } from '../../core/theme-effects';
import {
  applyLiveTheme,
  applyThemePreset,
  compileHostThemeCss,
  DEFAULT_THEME_DOCUMENT,
  resolveTheme,
} from '../../core/theming';
import { testFilterAgainstSample } from '../../ui/filters/tester';
import { createTruthSocialPage } from './feature';
import tsFeedFilters from './features/feed-filters';
import tsReplyFilters from './features/reply-filters';
import tsThreadAids from './features/thread-aids';
import { TRUTHSOCIAL_FILTER_SCHEMA } from './filter-schema';
import { truthSocialFeatures, truthSocialSite } from './index';
import {
  TS_DROPDOWN_MENU_SELECTOR,
  TS_INTERSTITIAL_AD_SELECTOR,
  TS_NON_STATUS_AD_MARKERS,
  TS_VIRTUOSO_LIST_SELECTOR,
} from './selectors';
import { buildTruthSocialStatus, filterStatusSource } from './statuses';
import { truthSocialThemeMapping } from './theme-mapping';
import { readTruthSocialVideoSources } from './videos';

interface StatusFixtureOptions {
  readonly index: number;
  readonly id: string;
  readonly author?: string;
  readonly authorName?: string;
  readonly bodyHtml?: string | null;
  readonly isReply?: boolean;
  readonly isGroup?: boolean;
  readonly isReTruth?: boolean;
  readonly isBoosted?: boolean;
  readonly isPromoted?: boolean;
  readonly hasImage?: boolean;
  readonly imageCount?: number;
  readonly hasVideo?: boolean;
  readonly videoSrc?: string;
  readonly hasLinkCard?: boolean;
  readonly quotedBody?: string;
  readonly quotedHasImage?: boolean;
  readonly timestamp?: string;
  readonly replies?: string;
  readonly retruths?: string;
  readonly likes?: string;
}

function buildStatusItem(opts: StatusFixtureOptions): HTMLDivElement {
  const item = document.createElement('div');
  item.setAttribute('data-index', String(opts.index));
  item.setAttribute('data-item-index', String(opts.index));
  item.setAttribute('data-known-size', '180');

  let hostParent: HTMLElement = item;
  if (opts.isPromoted) {
    const adWrap = document.createElement('div');
    adWrap.setAttribute('data-testid', 'ad-status-container');
    item.append(adWrap);
    hostParent = adWrap;
  }

  if (opts.isReTruth) {
    const reblog = document.createElement('div');
    reblog.setAttribute('data-testid', 'reblog-header');
    reblog.textContent = 'Bob ReTruthed';
    hostParent.append(reblog);
  }

  const status = document.createElement('div');
  status.setAttribute('data-testid', 'status');
  status.setAttribute('role', 'link');
  if (opts.isReply) {
    status.id = `status-${opts.id}`;
  }

  const inner = document.createElement('div');
  let kindClass = 'status-public';
  if (opts.isReply) {
    kindClass = 'status-reply';
  } else if (opts.isGroup) {
    kindClass = 'status-group';
  }
  inner.className = kindClass;
  inner.setAttribute('data-id', opts.id);

  // Account header
  const account = document.createElement('div');
  account.setAttribute('data-testid', 'account');
  const handle = opts.author ?? 'alice';
  const profileLink = document.createElement('a');
  profileLink.setAttribute('href', `/@${handle}`);
  const displayP = document.createElement('p');
  displayP.textContent = opts.authorName ?? 'Alice';
  profileLink.append(displayP);
  const timeLink = document.createElement('a');
  timeLink.setAttribute('href', `/@${handle}/posts/${opts.id}`);
  const timeEl = document.createElement('time');
  timeEl.setAttribute('title', opts.timestamp ?? 'Dec 07, 2026, 1:23 PM');
  timeEl.textContent = '2h';
  timeLink.append(timeEl);
  account.append(profileLink, timeLink);
  if (opts.isBoosted) {
    const boostBadge = document.createElement('span');
    boostBadge.setAttribute('data-testid', 'boost-status-badge');
    boostBadge.textContent = 'Sponsored Truth';
    account.append(boostBadge);
  }
  inner.append(account);

  // Body content
  const content = document.createElement('div');
  content.setAttribute('data-testid', 'status-content');
  if (opts.bodyHtml !== null && opts.bodyHtml !== undefined) {
    const markup = document.createElement('p');
    markup.setAttribute('data-testid', 'markup');
    // Test helper only: parse markup fragments safely via DOMParser.
    const parsed = new DOMParser().parseFromString(`<div>${opts.bodyHtml}</div>`, 'text/html');
    const frag = parsed.body.firstElementChild;
    if (frag) {
      markup.append(...Array.from(frag.childNodes));
    }
    content.append(markup);
  }
  inner.append(content);

  // Link card
  if (opts.hasLinkCard) {
    const cardLink = document.createElement('a');
    cardLink.setAttribute('href', 'https://example.org/article');
    const title = document.createElement('div');
    title.setAttribute('data-testid', 'status-card-title');
    title.textContent = 'Quarterly Grid Report';
    const desc = document.createElement('div');
    desc.setAttribute('data-testid', 'status-card-description');
    desc.textContent = 'Deep dive into energy production.';
    cardLink.append(title, desc);
    inner.append(cardLink);
  }

  // Media gallery images
  const imgTotal = opts.imageCount ?? (opts.hasImage ? 1 : 0);
  if (imgTotal > 0) {
    const gallery = document.createElement('div');
    gallery.className = 'media-gallery';
    for (let i = 0; i < imgTotal; i++) {
      const container = document.createElement('div');
      container.setAttribute('data-testid', 'still-image-container');
      const img = document.createElement('img');
      img.setAttribute('src', `https://static-assets-1.truthsocial.com/img-${i}.jpg`);
      container.append(img);
      gallery.append(container);
    }
    inner.append(gallery);
  }

  // Video attachment
  if (opts.hasVideo) {
    const videoWrap = document.createElement('div');
    videoWrap.setAttribute('data-testid', 'video-container');
    const video = document.createElement('video');
    video.setAttribute('data-testid', 'video');
    const source = document.createElement('source');
    source.setAttribute('src', opts.videoSrc ?? 'https://v1.cdn.rumble.cloud/videos/demo-clip.mp4');
    video.append(source);
    videoWrap.append(video);
    inner.append(videoWrap);
  }

  // Quoted status
  if (opts.quotedBody !== undefined || opts.quotedHasImage) {
    const quoted = document.createElement('div');
    quoted.setAttribute('data-testid', 'quoted-status');
    if (opts.quotedBody !== undefined) {
      const qMarkup = document.createElement('p');
      qMarkup.setAttribute('data-testid', 'markup');
      qMarkup.textContent = opts.quotedBody;
      quoted.append(qMarkup);
    }
    if (opts.quotedHasImage) {
      const qGallery = document.createElement('div');
      qGallery.className = 'media-gallery';
      const qImgWrap = document.createElement('div');
      qImgWrap.setAttribute('data-testid', 'still-image-container');
      const qImg = document.createElement('img');
      qImg.setAttribute('src', 'https://static-assets-1.truthsocial.com/quoted.jpg');
      qImgWrap.append(qImg);
      qGallery.append(qImgWrap);
      quoted.append(qGallery);
    }
    inner.append(quoted);
  }

  // Action bar
  const bar = document.createElement('div');
  bar.setAttribute('data-testid', 'status-action-bar');
  const makeAction = (label: string, count: string): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-label', label);
    btn.textContent = count;
    return btn;
  };
  bar.append(
    makeAction('Reply', opts.replies ?? '12'),
    makeAction('ReTruth', opts.retruths ?? '45'),
    makeAction('Like', opts.likes ?? '1.6k'),
  );
  inner.append(bar);

  status.append(inner);
  hostParent.append(status);
  return item;
}

function buildAdSlotItem(index: number, kind: 'gpt' | 'html'): HTMLDivElement {
  const item = document.createElement('div');
  item.setAttribute('data-index', String(index));
  if (kind === 'gpt') {
    const slot = document.createElement('div');
    slot.setAttribute('data-testid', 'gpt-slot');
    slot.id = `gpt-slot-${index}`;
    item.append(slot);
  } else {
    const frame = document.createElement('iframe');
    frame.setAttribute('title', 'sponsored-content');
    item.append(frame);
  }
  return item;
}

function mountShell(pathname = '/'): { main: HTMLElement; list: HTMLDivElement } {
  history.replaceState({}, '', pathname);
  document.body.textContent = '';
  document.head.textContent = '';

  const main = document.createElement('main');
  main.className = 'md:col-span-12 lg:col-span-9 xl:col-span-6';
  const list = document.createElement('div');
  list.setAttribute('data-testid', 'virtuoso-item-list');
  main.append(list);
  document.body.append(main);
  return { main, list };
}

async function bootTruthSocial(initialStore: Record<string, unknown> = {}) {
  const store = inMemoryStore(initialStore);
  const options = new Options(store, 'v2/truthsocial/test/options');
  const data = new SavedData(store, 'v2/truthsocial/test');
  const page = createTruthSocialPage(data);
  const runner = new FeatureRunner(truthSocialFeatures, options, page, data);
  await runner.start();
  return {
    store,
    options,
    data,
    page,
    runner,
    dispose: () => {
      runner.stop();
      options.dispose();
      data.dispose();
    },
  };
}

describe('truthSocialSite adapter', () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    document.body.textContent = '';
    document.head.textContent = '';
    history.replaceState({}, '', '/');
    cleanups.push(enforceStrictTrustedTypes());
  });

  afterEach(() => {
    for (const fn of cleanups.splice(0)) {
      fn();
    }
  });

  it('collapses Virtuoso ads/boosts with 1px mode, closes interstitials, and filters image/emoji posts accurately', async () => {
    const { list } = mountShell('/');

    const gptAd = buildAdSlotItem(0, 'gpt');
    const boosted = buildStatusItem({
      index: 1,
      id: '101',
      bodyHtml: 'Buy widgets today!',
      isBoosted: true,
    });
    const imageOnly = buildStatusItem({
      index: 2,
      id: '102',
      bodyHtml: null,
      hasImage: true,
    });
    const imageWithText = buildStatusItem({
      index: 3,
      id: '103',
      bodyHtml: 'Check out this chart from the report.',
      hasImage: true,
    });
    const emojiSpam = buildStatusItem({
      index: 4,
      id: '104',
      bodyHtml: 'Whoa 🔥🔥🔥🔥',
    });
    const emojiOnly = buildStatusItem({
      index: 5,
      id: '105',
      bodyHtml: '🇺🇸🔥',
    });
    // Author display name has 6 emojis & quotes an image, but body is pure text -> MUST STAY VISIBLE!
    const cleanTextQuotingImage = buildStatusItem({
      index: 6,
      id: '106',
      authorName: 'Patriot 🇺🇸🇺🇸🇺🇸🔥🔥🔥',
      bodyHtml: 'Solid written commentary on the policy proposal.',
      quotedBody: 'Original post with chart',
      quotedHasImage: true,
      likes: '2.4k',
    });
    list.append(
      gptAd,
      boosted,
      imageOnly,
      imageWithText,
      emojiSpam,
      emojiOnly,
      cleanTextQuotingImage,
    );

    // Logged-out interstitial ad modal
    const modal = document.createElement('div');
    modal.setAttribute('data-testid', 'modal');
    const closeBtn = document.createElement('button');
    closeBtn.setAttribute('data-testid', 'close-modal');
    const onClose = vi.fn();
    closeBtn.addEventListener('click', onClose);
    const modalAd = document.createElement('div');
    modalAd.setAttribute('data-testid', 'gpt-slot');
    modal.append(closeBtn, modalAd);
    document.body.append(modal);

    const session = await bootTruthSocial();
    cleanups.push(session.dispose);

    // Ads enabled by default: boosted post collapsed with 1px mode, interstitial closed, CSS installed.
    expect(boosted.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector('#feed_sanity_ts_hide_ads')?.textContent).toContain(
      'height: 1px !important',
    );
    expect(imageOnly.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Enable media-only post filter: hides imageOnly, keeps imageWithText and cleanTextQuotingImage.
    session.options.set('ts_posts_media_mode', 'media-only');
    expect(imageOnly.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(imageWithText.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(cleanTextQuotingImage.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Enable hide-all-media filter: hides imageWithText too, still keeps cleanTextQuotingImage.
    session.options.set('ts_posts_media_mode', 'all');
    expect(imageWithText.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(cleanTextQuotingImage.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Enable emoji-only and then emoji-limit (> 3) filters: hides emojiOnly and emojiSpam,
    // while ignoring the 6 emojis inside cleanTextQuotingImage's author display name!
    session.options.set('ts_posts_emoji_mode', 'emoji-only');
    expect(emojiOnly.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(emojiSpam.hasAttribute(HIDDEN_ATTR)).toBe(false);

    session.options.set('ts_posts_emoji_mode', 'limit');
    expect(emojiSpam.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(cleanTextQuotingImage.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Raising threshold to 4 reveals emojiSpam (which has exactly 4 emojis).
    session.options.set('ts_posts_emoji_spam_max', 4);
    expect(emojiSpam.hasAttribute(HIDDEN_ATTR)).toBe(false);
  });

  it('filters video media, external vs internal links, tag-only posts, @mention spam, and respects Keep custom rules', async () => {
    const { list } = mountShell('/');
    const videoOnly = buildStatusItem({
      index: 0,
      id: '150',
      author: 'clipper',
      bodyHtml: '',
      hasVideo: true,
    });
    const videoWithText = buildStatusItem({
      index: 1,
      id: '151',
      author: 'reporter',
      bodyHtml: 'Watch the full town hall briefing below.',
      hasVideo: true,
    });
    const externalLinkPost = buildStatusItem({
      index: 2,
      id: '152',
      author: 'linker',
      bodyHtml:
        'Full writeup at <a href="https://example.org/report">example.org/report</a> today.',
    });
    const internalLinkPost = buildStatusItem({
      index: 3,
      id: '153',
      author: 'crossposter',
      bodyHtml:
        'See the earlier thread <a href="https://truthsocial.com/@alice/posts/10">here</a>.',
    });
    const tagOnlyPost = buildStatusItem({
      index: 4,
      id: '154',
      author: 'tagger',
      bodyHtml:
        '<a class="hashtag" href="/tags/news">#news</a> <a class="mention" href="/@bob">@bob</a> 🔥',
    });
    const mentionSpamPost = buildStatusItem({
      index: 5,
      id: '155',
      author: 'spammer',
      bodyHtml:
        'Check this out <a class="mention" href="/@a">@a</a> <a class="mention" href="/@b">@b</a> <a class="mention" href="/@c">@c</a> <a class="mention" href="/@d">@d</a> <a class="mention" href="/@e">@e</a>',
    });
    const vipVideoOnly = buildStatusItem({
      index: 6,
      id: '156',
      author: 'vip_friend',
      bodyHtml: '',
      hasVideo: true,
    });

    list.append(
      videoOnly,
      videoWithText,
      externalLinkPost,
      internalLinkPost,
      tagOnlyPost,
      mentionSpamPost,
      vipVideoOnly,
    );

    const session = await bootTruthSocial({
      [`v2/truthsocial/test/${CUSTOM_FILTERS_KEY}`]: [
        newFilter({
          name: 'Keep VIP',
          conditions: [{ ...newCondition('author'), values: ['vip_friend'] }],
          actions: [newAction('keep')],
          stopAfter: true,
        }),
      ],
    });
    cleanups.push(session.dispose);

    // Media filter covers videos too (media-only hides videoOnly, keeps videoWithText; Keep overrides for VIP)
    session.options.set('ts_posts_media_mode', 'media-only');
    expect(videoOnly.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(videoWithText.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(vipVideoOnly.hasAttribute(HIDDEN_ATTR)).toBe(false);

    session.options.set('ts_posts_media_mode', 'all');
    expect(videoWithText.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(vipVideoOnly.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Link filter distinguishes external vs internal links
    session.options.set('ts_posts_link_mode', 'external');
    expect(externalLinkPost.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(internalLinkPost.hasAttribute(HIDDEN_ATTR)).toBe(false);

    session.options.set('ts_posts_link_mode', 'all');
    expect(internalLinkPost.getAttribute(HIDDEN_ATTR)).toBe('collapse');

    // Tag-only and @mention spam (> 4 distinct accounts)
    session.options.set('ts_posts_hide_tag_only', true);
    session.options.set('ts_posts_limit_mentions', true);
    session.options.set('ts_posts_max_mentions', 4);
    expect(tagOnlyPost.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(mentionSpamPost.getAttribute(HIDDEN_ATTR)).toBe('collapse');

    // Raising max mentions to 5 reveals mentionSpamPost (exactly 5 distinct @mentions)
    session.options.set('ts_posts_max_mentions', 5);
    expect(mentionSpamPost.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Verify new FilterSchema fields on extracted status
    const extracted = buildTruthSocialStatus(mentionSpamPost);
    expect(extracted?.readFields().get('mention_count')).toBe('5');
    const extractedTag = buildTruthSocialStatus(tagOnlyPost);
    expect(extractedTag?.readFields().get('type')).toContain('tag-only');
    expect(extractedTag?.readFields().get('hashtag_count')).toBe('1');
    const extractedExt = buildTruthSocialStatus(externalLinkPost);
    expect(extractedExt?.readFields().get('external_link_count')).toBe('1');
    expect(extractedExt?.readFields().get('type')).toContain('external-link');
    const extractedInt = buildTruthSocialStatus(internalLinkPost);
    expect(extractedInt?.readFields().get('internal_link_count')).toBe('1');
    expect(extractedInt?.readFields().get('type')).toContain('internal-link');
  });

  it('supports custom Filter Rules with numeric counts, age, and in-item reveal notes preserving Virtuoso children', async () => {
    const { list } = mountShell('/');
    const oldLowLikes = buildStatusItem({
      index: 0,
      id: '201',
      bodyHtml: 'Short note about crypto.',
      likes: '12',
      timestamp: 'Jan 01, 2024, 9:00 AM',
    });
    const viralPost = buildStatusItem({
      index: 1,
      id: '202',
      bodyHtml: 'Detailed economic analysis with supporting tables and sources.',
      likes: '8.07k',
      timestamp: 'Dec 07, 2026, 11:00 AM',
    });
    list.append(oldLowLikes, viralPost);

    const session = await bootTruthSocial({
      [`v2/truthsocial/test/${CUSTOM_FILTERS_KEY}`]: [
        newFilter({
          name: 'Mute crypto with note',
          conditions: [{ ...newCondition('text'), values: ['crypto'] }],
          actions: [{ ...newAction('hide'), note: true, noteText: 'Muted “{match}”' }],
        }),
        newFilter({
          name: 'Highlight viral',
          conditions: [{ kind: 'number', part: 'likes', test: 'gte', value: 5000 }],
          actions: [{ kind: 'style', css: 'border-left: 3px solid gold' }],
        }),
      ],
    });
    cleanups.push(session.dispose);

    // In-item note keeps virtuoso-item-list child count at 2 (never inserts a sibling into the list).
    expect(list.children.length).toBe(2);
    expect(oldLowLikes.getAttribute(HIDDEN_ATTR)).toBe('children');
    expect(oldLowLikes.querySelector(`button[${OWN_ATTR}="filter-note"]`)).not.toBeNull();
    expect(viralPost.style.getPropertyValue('border-left')).toContain('gold');
  });

  it('filters image-only, image, emoji-only, emoji-spam, and short replies with OP badges and inline thread bar', async () => {
    const { main, list } = mountShell('/@original_op/posts/9001');

    // Add Trending sort button + menu
    const sortBtn = document.createElement('button');
    sortBtn.type = 'button';
    sortBtn.textContent = 'Trending';
    const onNewestClick = vi.fn(() => {
      sortBtn.textContent = 'Newest';
    });
    sortBtn.addEventListener('click', () => {
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      const newestOpt = document.createElement('button');
      newestOpt.setAttribute('role', 'menuitem');
      newestOpt.textContent = 'Newest';
      newestOpt.addEventListener('click', onNewestClick);
      menu.append(newestOpt);
      document.body.append(menu);
    });
    main.prepend(sortBtn);

    const focalPost = buildStatusItem({
      index: 0,
      id: '9001',
      author: 'original_op',
      bodyHtml: 'What are your thoughts on the new transit plan?',
      hasImage: true,
    });
    const memeReply = buildStatusItem({
      index: 1,
      id: '9002',
      author: 'memer',
      bodyHtml:
        '<span class="h-card"><a class="mention" href="/@original_op">@original_op</a></span>',
      isReply: true,
      hasImage: true,
    });
    const imageWithCommentReply = buildStatusItem({
      index: 2,
      id: '9003',
      author: 'analyst',
      bodyHtml: 'Here is the updated ridership map for comparison.',
      isReply: true,
      hasImage: true,
    });
    const emojiOnlyReply = buildStatusItem({
      index: 3,
      id: '9004',
      author: 'clapper',
      bodyHtml: '👏👏👏',
      isReply: true,
    });
    const emojiSpamReply = buildStatusItem({
      index: 4,
      id: '9005',
      author: 'spammer',
      bodyHtml: 'Great plan 🔥🔥🔥🔥🔥',
      isReply: true,
    });
    const shortReply = buildStatusItem({
      index: 5,
      id: '9006',
      author: 'shorty',
      bodyHtml: 'THIS!',
      isReply: true,
    });
    const opReply = buildStatusItem({
      index: 6,
      id: '9007',
      author: 'original_op',
      authorName: 'Original OP',
      bodyHtml: 'Thanks everyone, I posted the full PDF link in my bio as well.',
      isReply: true,
    });

    list.append(
      focalPost,
      memeReply,
      imageWithCommentReply,
      emojiOnlyReply,
      emojiSpamReply,
      shortReply,
      opReply,
    );

    const session = await bootTruthSocial();
    cleanups.push(session.dispose);

    session.options.set('ts_replies_media_mode', 'media-only');
    session.options.set('ts_replies_emoji_mode', 'limit');
    session.options.set('ts_replies_min_words', 3);
    session.options.set('ts_replies_highlight_op', true);
    session.options.set('ts_replies_default_sort', 'newest');

    // Focal post at index 0 is never touched by filters.
    expect(focalPost.hasAttribute(HIDDEN_ATTR)).toBe(false);
    // Meme reply (only @mention + image), emoji-only (0 words < 3), emoji-spam (>3), and 1-word "THIS!" are collapsed.
    expect(memeReply.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(emojiOnlyReply.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(emojiSpamReply.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(shortReply.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    // Written replies (including image+text and OP's reply) remain visible!
    expect(imageWithCommentReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(opReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    // OP badge rendered on original_op's reply.
    expect(opReply.querySelector('.fs-ts-op-badge')?.textContent).toBe('OP');
    // Default reply sort switched to Newest.
    expect(onNewestClick).toHaveBeenCalledTimes(1);

    // Inline thread filter bar shows live count badge, named breakdown chips (zero "other"),
    // one-click Show all, and shared settings popover with Presets + Hide all media.
    const bar = main.querySelector<HTMLElement>('.fs-rf-bar');
    expect(bar?.querySelector('[data-feed-sanity="ts-reply-bar-badge"]')?.textContent).toBe('4');
    expect(bar?.textContent).toContain('short');
    expect(bar?.textContent).not.toContain('other');
    const showAllBtn = bar?.querySelector<HTMLButtonElement>(
      '[data-feed-sanity="ts-reply-reveal"]',
    );
    expect(showAllBtn?.textContent).toBe('Show all');
    showAllBtn?.click();
    expect(memeReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(emojiSpamReply.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Open the shared popover downward from the top bar: saved selections stay intact while paused,
    // and clicking the "Text-First" preset resumes and hides imageWithCommentReply too.
    const modeBtn = bar?.querySelector<HTMLButtonElement>(
      '[data-feed-sanity="ts-reply-bar-trigger"]',
    );
    modeBtn?.click();
    const barPopover = document.querySelector<HTMLDivElement>(
      '[data-feed-sanity="ts-reply-popover"]',
    );
    expect(barPopover?.hidden).toBe(false);
    expect(barPopover?.getAttribute('data-placement')).toBe('down');
    expect(barPopover?.querySelector('.fs-rf-popover-rows')?.getAttribute('data-paused')).toBe(
      'true',
    );
    const textFirstPreset = Array.from(
      barPopover?.querySelectorAll<HTMLButtonElement>('[data-feed-sanity="ts-reply-preset"]') ?? [],
    ).find((b) => b.textContent === 'Text-First');
    textFirstPreset?.click();
    expect(session.options.get('ts_replies_media_mode')).toBe('all');
    expect(imageWithCommentReply.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(opReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
  });

  it('mirrors Feed Posts shields into Replies when ts_replies_match_posts is enabled and detaches cleanly on thread-bar click', async () => {
    const { main, list } = mountShell('/@original_op/posts/9100');
    const focalPost = buildStatusItem({
      index: 0,
      id: '9100',
      author: 'original_op',
      bodyHtml: 'Focal post text.',
    });
    const tagOnlyReply = buildStatusItem({
      index: 1,
      id: '9101',
      author: 'bot1',
      bodyHtml: '<a class="hashtag" href="/tags/promo">#promo</a>',
      isReply: true,
    });
    const linkReply = buildStatusItem({
      index: 2,
      id: '9102',
      author: 'bot2',
      bodyHtml: 'Click <a href="https://spam.example.com">here</a> for deals.',
      isReply: true,
    });
    list.append(focalPost, tagOnlyReply, linkReply);

    const session = await bootTruthSocial();
    cleanups.push(session.dispose);

    session.options.set('ts_posts_hide_tag_only', true);
    session.options.set('ts_replies_match_posts', true);

    expect(tagOnlyReply.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(linkReply.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Opening the shared popover from the top bar and setting Links -> Hide all detaches from
    // match-posts and hides linkReply while preserving tag-only!
    const bar = main.querySelector<HTMLElement>('.fs-rf-bar');
    bar?.querySelector<HTMLButtonElement>('[data-feed-sanity="ts-reply-bar-trigger"]')?.click();
    const popover = document.querySelector<HTMLDivElement>('[data-feed-sanity="ts-reply-popover"]');
    expect(popover?.textContent).toContain('Mirroring Feed Posts shields');
    const linksGroup = popover?.querySelector<HTMLElement>('[role="group"][aria-label="Links"]');
    const hideAllLinksBtn = Array.from(
      linksGroup?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    ).find((b) => b.textContent === 'Hide all');
    hideAllLinksBtn?.click();
    await vi.waitFor(() => {
      expect(session.options.get('ts_replies_match_posts')).toBe(false);
      expect(session.options.get('ts_replies_link_mode')).toBe('all');
      expect(session.options.get('ts_replies_hide_tag_only')).toBe(true);
    });
    expect(linkReply.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(tagOnlyReply.getAttribute(HIDDEN_ATTR)).toBe('collapse');
  });

  it('re-evaluates Virtuoso-recycled items when React swaps [data-id] and content in place', async () => {
    const { list } = mountShell('/');
    const recycled = buildStatusItem({
      index: 0,
      id: '301',
      bodyHtml: 'Normal written post.',
    });
    list.append(recycled);

    const session = await bootTruthSocial();
    cleanups.push(session.dispose);
    session.options.set('ts_posts_emoji_mode', 'limit');

    expect(recycled.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Simulate React/Virtuoso in-place DOM recycling (`setAttribute('data-id', ...)` +
    // `Text.nodeValue` mutation — zero `childList` mutation!).
    const inner = recycled.querySelector('[data-id]')!;
    const markup = recycled.querySelector('p[data-testid="markup"]')!;
    const textNode = markup.firstChild as Text;
    textNode.nodeValue = 'Spam 🔥🔥🔥🔥🔥';
    inner.setAttribute('data-id', '302');

    await vi.waitFor(() => {
      expect(recycled.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    });
  });

  it('hides Truth+ promos including the Truth+ left-nav button, applies default Home tab, and guards video autoplay & downloads', async () => {
    const { main, list } = mountShell('/');
    const leftRail = document.createElement('aside');
    const truthPlusBtn = document.createElement('button');
    truthPlusBtn.type = 'button';
    truthPlusBtn.textContent = 'Truth+';
    const bookmarksBtn = document.createElement('button');
    bookmarksBtn.type = 'button';
    bookmarksBtn.textContent = 'Bookmarks';
    leftRail.append(truthPlusBtn, bookmarksBtn);
    document.body.prepend(leftRail);

    const followingTab = document.createElement('button');
    followingTab.type = 'button';
    followingTab.setAttribute('role', 'tab');
    followingTab.textContent = 'Following';
    const onFollowingClick = vi.fn();
    followingTab.addEventListener('click', onFollowingClick);
    main.prepend(followingTab);

    const videoPost = buildStatusItem({
      index: 0,
      id: '501',
      bodyHtml: 'Watch this clip',
      hasVideo: true,
      videoSrc: 'https://v1.cdn.rumble.cloud/videos/clip-501.mp4',
    });
    list.append(videoPost);
    const videoEl = videoPost.querySelector<HTMLVideoElement>('video[data-testid="video"]')!;
    const pauseSpy = vi.spyOn(videoEl, 'pause').mockImplementation(() => undefined);

    const session = await bootTruthSocial();
    cleanups.push(session.dispose);

    // Truth+ hidden by default (including button in left nav), Bookmarks untouched.
    expect(truthPlusBtn.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(bookmarksBtn.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(document.querySelector('#feed_sanity_ts_hide_truth_plus')).not.toBeNull();

    // Default Home tab switches to Following (deferred one microtask past pushState).
    session.options.set('ts_default_home_tab', 'following');
    await vi.waitFor(() => {
      expect(onFollowingClick).toHaveBeenCalledTimes(1);
    });

    // DOM-only video source reader resolves Rumble CDN MP4 without page world.
    expect(readTruthSocialVideoSources(videoEl)).toEqual({
      file: 'https://v1.cdn.rumble.cloud/videos/clip-501.mp4',
      manifest: null,
      videoId: '501',
    });

    // Stop autoplay pauses unsolicited play events, then allows play after user pointerdown
    // even when `ts_video_click_pauses` (default on) intercepts pointerdown at window capture!
    session.options.set('ts_stop_autoplay', true);
    videoEl.dispatchEvent(new Event('play'));
    expect(pauseSpy).toHaveBeenCalledTimes(1);

    const pointerDown = new PointerEvent('pointerdown', {
      bubbles: true,
      composed: true,
      isPrimary: true,
      button: 0,
    });
    videoEl.dispatchEvent(pointerDown);
    videoEl.dispatchEvent(new Event('play'));
    expect(pauseSpy).toHaveBeenCalledTimes(1);
  });

  it('exempts /settings/boosts, lets custom keep rules beat ads, handles missing account headers, and tests list schema targets', async () => {
    // Missing [data-testid="account"] must report isVerified/isPremium as false (not undefined !== null).
    const bareStatus = document.createElement('div');
    bareStatus.setAttribute('data-testid', 'status');
    const parsedBare = buildTruthSocialStatus(bareStatus);
    expect(parsedBare.isVerified).toBe(false);
    expect(parsedBare.isPremium).toBe(false);

    // Filter Tester list targets (`hashtags`, `type`) match exact items from comma-separated `sampleItem`.
    const sample = TRUTHSOCIAL_FILTER_SCHEMA.sampleItem!;
    const tagMatch = testFilterAgainstSample(
      newFilter({
        name: 'Match Energy tag',
        conditions: [{ ...newCondition('hashtags'), test: 'is', values: ['Energy'] }],
        actions: [newAction('hide')],
      }),
      sample,
      TRUTHSOCIAL_FILTER_SCHEMA,
    );
    expect(tagMatch.matched).toBe(true);
    const verifiedMatch = testFilterAgainstSample(
      newFilter({
        name: 'Match verified type',
        conditions: [{ ...newCondition('type'), test: 'is', values: ['verified'] }],
        actions: [newAction('hide')],
      }),
      sample,
      TRUTHSOCIAL_FILTER_SCHEMA,
    );
    expect(verifiedMatch.matched).toBe(true);

    // On /settings/boosts, boosted statuses stay visible (not collapsed by CSS or JS).
    const { list } = mountShell('/settings/boosts');
    const myBoost = buildStatusItem({
      index: 0,
      id: '701',
      author: 'me',
      bodyHtml: 'My own boosted post',
      isBoosted: true,
    });
    list.append(myBoost);

    const boostsSession = await bootTruthSocial();
    cleanups.push(boostsSession.dispose);
    expect(myBoost.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(document.querySelector('#feed_sanity_ts_hide_ads')?.textContent).not.toContain(
      'boost-status-badge',
    );
    boostsSession.dispose();

    // On Home, a custom `keep` rule for an author beats built-in `ts_hide_ads` on a boosted post.
    const home = mountShell('/');
    const keptBoost = buildStatusItem({
      index: 0,
      id: '702',
      author: 'fav_author',
      bodyHtml: 'Fav author boosted post',
      isBoosted: true,
    });
    home.list.append(keptBoost);
    const homeSession = await bootTruthSocial({
      [`v2/truthsocial/test/${CUSTOM_FILTERS_KEY}`]: [
        newFilter({
          name: 'Keep fav_author',
          stopAfter: true,
          conditions: [{ ...newCondition('author'), values: ['fav_author'] }],
          actions: [newAction('keep')],
        }),
      ],
    });
    cleanups.push(homeSession.dispose);
    expect(keptBoost.hasAttribute(HIDDEN_ATTR)).toBe(false);
  });

  it('compiles polarity-aware shadcn, Tailwind v4 gray ladder, zero-flash utilities, CTAs, and em-emoji-picker theme CSS', () => {
    const darkResolved = resolveTheme(
      applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'),
    )!;
    const darkCss = compileHostThemeCss(darkResolved, truthSocialThemeMapping);
    expect(darkCss).toContain('--background:');
    expect(darkCss).toContain('--primary:');
    expect(darkCss).toContain('html.dark');
    expect(darkCss).toContain('html:not(.dark)');
    expect(darkCss).toContain('html:not(.dark) img[alt="Logo"][src^="data:image/svg+xml"]');
    expect(darkCss).toContain('[data-testid="dropdown-menu"]');
    expect(darkCss).toContain(':is(a, button).bg-secondary-500');
    expect(darkCss).toContain(
      ':is(a, button).bg-primary-500:hover:not(:disabled, [aria-disabled="true"])',
    );
    expect(darkCss).toContain('--color-primary-900:');
    expect(darkCss).toContain('--color-secondary-600:');
    expect(darkCss).toContain('aside:not(main + aside)');
    expect(darkCss).toContain('em-emoji-picker');
    expect(darkCss).toContain('--rgb-background:');

    // Live Theme with a primaryCta material also emits hover/active brightness shifts.
    const liveResolved = resolveTheme(applyLiveTheme(DEFAULT_THEME_DOCUMENT, LIVE_THEMES[0]!))!;
    const liveCss = compileHostThemeCss(liveResolved, truthSocialThemeMapping);
    expect(liveCss).toContain('filter: brightness(');

    const lightResolved = resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper'))!;
    const lightCss = compileHostThemeCss(lightResolved, truthSocialThemeMapping);
    expect(lightCss).toContain('html.dark img[alt="Logo"][src^="data:image/svg+xml"]');
    expect(lightCss).toContain(
      ':where(html.dark) :is(.dark\\:bg-gray-900, .dark\\:bg-gray-900\\!)',
    );
    expect(lightCss).toContain(':where(html.dark) .dark\\:bg-gray-900\\/90');
    expect(lightCss).toContain(':where(html.dark) .dark\\:via-gray-900');
    expect(lightCss).toContain('span.bg-secondary-500');

    expect(truthSocialThemeMapping.adaptive?.neutralMaxChroma).toBe(0.065);
    expect(truthSocialThemeMapping.surfaces?.overlayScopes).toContain(
      '[data-testid="modal-component"]',
    );
    expect(truthSocialThemeMapping.surfaces?.popups).not.toContain(
      '[data-testid="modal-component"]',
    );
    expect(truthSocialThemeMapping.surfaces?.popups).not.toContain('[role="dialog"]');
    const modalCardSelector =
      '[data-testid="modal-component"] > div.rounded-2xl:not(:has([data-testid="video-container"]))';
    expect(truthSocialThemeMapping.surfaces?.popups).toContain(modalCardSelector);
    expect(truthSocialThemeMapping.surfaces?.popups).toContain('[data-testid="dropdown-menu"]');
    expect(truthSocialThemeMapping.surfaces?.searchContainers).toContain(
      'form > div.rounded-2xl:has(textarea)',
    );
    expect(truthSocialThemeMapping.surfaces?.primaryCtas).toContain(
      ':is(a, button).bg-secondary-500',
    );
    expect(lightCss).toContain('.animate-pulse.dark\\:text-gray-800\\!');
    expect(lightCss).toContain(
      '[data-testid="spinner"] .animate-spinner:not(.after\\:bg-white)::after',
    );
    expect(lightCss).toContain(
      'textarea:not(:where([data-feed-sanity], .bg-transparent, .border-0))',
    );
    expect(lightCss).toContain('textarea.border-0:not(:where([data-feed-sanity]))');
    expect(lightCss).toContain(`--fs-cutout-bg: ${lightResolved.palette!.background};`);
    expect(lightCss).toContain(`--fs-cutout-bg: ${lightResolved.palette!.surface};`);
    expect(lightCss).toContain('form > div.rounded-2xl:has(textarea) textarea');
    expect(lightCss).toContain('button[title="Close"]');
    expect(lightCss).toContain('box-shadow: inset 0 0 0 1px');
    expect(lightCss).toContain('[role="switch"], [role="switch"] *');
    // Keep in-feed status and quoted-status cards out of `leafCards` so single-column timeline
    // posts never wear inconsistent Snowcap/Glaze trims or virtualized Glass blur on scroll.
    expect(truthSocialThemeMapping.surfaces?.leafCards).not.toContain(
      '[data-testid="quoted-status"]',
    );
    expect(truthSocialThemeMapping.surfaces?.leafCards).not.toContain('div[data-testid="status"]');
    expect(truthSocialThemeMapping.surfaces?.feedCards).toContain('div[data-testid="status"]');
    const christmasEve = LIVE_THEMES.find((vibe) => vibe.id === 'christmas-eve')!;
    const snowcapCss = compileHostThemeCss(
      resolveTheme(applyLiveTheme(DEFAULT_THEME_DOCUMENT, christmasEve))!,
      truthSocialThemeMapping,
    );
    const finishLayer = snowcapCss.slice(snowcapCss.indexOf('@layer fs-finish'));
    expect(finishLayer).toContain('[data-testid="truth-plus-panel"]');
    expect(finishLayer).toContain('div[data-testid="status"]:hover');
    expect(finishLayer).not.toContain('[data-testid="quoted-status"]');
    const rightRailLeafCardSel = truthSocialThemeMapping.surfaces?.leafCards?.find((s) =>
      s.includes('main + aside'),
    );
    expect(rightRailLeafCardSel).toBeDefined();
    if (rightRailLeafCardSel) {
      const mainEl = document.createElement('main');
      const asideEl = document.createElement('aside');
      const plainSection = document.createElement('section');
      const plusSection = document.createElement('section');
      const plusPanel = document.createElement('div');
      plusPanel.setAttribute('data-testid', 'truth-plus-panel');
      plusSection.append(plusPanel);
      const nestedOuter = document.createElement('section');
      const nestedInner = document.createElement('section');
      nestedOuter.append(nestedInner);
      asideEl.append(plainSection, plusSection, nestedOuter);
      document.body.append(mainEl, asideEl);
      expect(plainSection.matches(rightRailLeafCardSel)).toBe(true);
      expect(plusSection.matches(rightRailLeafCardSel)).toBe(false);
      expect(nestedOuter.matches(rightRailLeafCardSel)).toBe(false);
      expect(nestedInner.matches(rightRailLeafCardSel)).toBe(true);
    }
    expect(lightCss).not.toMatch(
      /\[data-testid="modal-component"\](?:\s*,|\s*\{)[^{}]*\{[^}]*background-color:/,
    );
    expect(lightCss).not.toMatch(/\[data-testid="modal-component"\]\s*\{[^}]*background-color:/);

    // Verify modal-card selector matches regular dialog cards while excluding the full-viewport
    // overlay wrapper and Watch video theater modals.
    const modalComp = document.createElement('div');
    modalComp.setAttribute('data-testid', 'modal-component');
    const dialogCard = document.createElement('div');
    dialogCard.className = 'rounded-2xl';
    modalComp.append(dialogCard);
    expect(modalComp.matches(modalCardSelector)).toBe(false);
    expect(dialogCard.matches(modalCardSelector)).toBe(true);
    const watchVideo = document.createElement('div');
    watchVideo.setAttribute('data-testid', 'video-container');
    dialogCard.append(watchVideo);
    expect(dialogCard.matches(modalCardSelector)).toBe(false);

    // Live theme backdrop reveal binds `--fs-reveal-canvas: transparent` cleanly on `:root`
    // without `!important` (never on `.dark` portal children) and re-binds it to opaque surface
    // color on universal portal scopes and runtime-detected `[data-fs-overlay]` floating menus.
    expect(liveCss).toContain(':root {\n  --fs-reveal-canvas: transparent;\n}');
    expect(liveCss).not.toMatch(/\.dark\s*\{[^}]*--fs-reveal-canvas:\s*transparent/);
    expect(liveCss).toContain('[data-radix-popper-content-wrapper]');
    expect(liveCss).toContain('reach-portal');
    expect(liveCss).toContain('[data-popper-placement]');
    expect(liveCss).toContain('[data-fs-overlay]');
    expect(liveCss).toMatch(/--fs-reveal-canvas: rgb\(\d+ \d+ \d+ \/ 100%\);/);

    expect(truthSocialSite.id).toBe('truthsocial');
  });

  it('hides logged-out interstitial ad modals while keeping Watch video modals containing in-thread GPT slots visible', async () => {
    mountShell('/?watch=true');

    // 1. Watch modal with video + thread container + in-thread Virtuoso GPT ad slot.
    const watchModal = document.createElement('div');
    watchModal.setAttribute('data-testid', 'modal');
    const watchClose = vi.fn();
    const watchCloseBtn = document.createElement('button');
    watchCloseBtn.setAttribute('data-testid', 'close-modal');
    watchCloseBtn.addEventListener('click', watchClose);
    const videoContainer = document.createElement('div');
    videoContainer.setAttribute('data-testid', 'video-container');
    videoContainer.append(document.createElement('video'));
    const threadContainer = document.createElement('div');
    threadContainer.setAttribute('data-testid', 'thread-container');
    const threadList = document.createElement('div');
    threadList.setAttribute('data-testid', 'virtuoso-item-list');
    const threadAdItem = document.createElement('div');
    threadAdItem.setAttribute('data-index', '0');
    const threadGptSlot = document.createElement('div');
    threadGptSlot.setAttribute('data-testid', 'gpt-slot');
    threadAdItem.append(threadGptSlot);
    threadList.append(threadAdItem);
    threadContainer.append(threadList);
    watchModal.append(watchCloseBtn, videoContainer, threadContainer);
    document.body.append(watchModal);

    // 2. Pure logged-out interstitial ad modal (no video, status, or thread).
    const adModal = document.createElement('div');
    adModal.setAttribute('data-testid', 'modal');
    const adClose = vi.fn();
    const adCloseBtn = document.createElement('button');
    adCloseBtn.setAttribute('data-testid', 'close-modal');
    adCloseBtn.addEventListener('click', adClose);
    const adGptSlot = document.createElement('div');
    adGptSlot.setAttribute('data-testid', 'gpt-slot');
    adModal.append(adCloseBtn, adGptSlot);
    document.body.append(adModal);

    expect(watchModal.matches(TS_INTERSTITIAL_AD_SELECTOR)).toBe(false);
    expect(adModal.matches(TS_INTERSTITIAL_AD_SELECTOR)).toBe(true);

    const session = await bootTruthSocial();
    cleanups.push(session.dispose);

    expect(watchClose).not.toHaveBeenCalled();
    expect(adClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector('#feed_sanity_ts_hide_ads')?.textContent).toContain(
      TS_INTERSTITIAL_AD_SELECTOR,
    );
  });

  it('preserves word boundaries across <br> and inline links, detects promoted/ReTruth wrappers, and catches late rail/sort elements', async () => {
    const { main, list } = mountShell('/@op/posts/8888');

    const multiLine = buildStatusItem({
      index: 0,
      id: '8888',
      bodyHtml: 'First<br>Second<a href="https://example.org">link</a>Third',
    });
    const promoted = buildStatusItem({
      index: 1,
      id: '8889',
      bodyHtml: 'Promoted offer.',
      isPromoted: true,
    });
    const retruth = buildStatusItem({
      index: 2,
      id: '8890',
      bodyHtml: 'Shared post.',
      isReTruth: true,
    });
    list.append(multiLine, promoted, retruth);

    const parsedMulti = buildTruthSocialStatus(multiLine.querySelector('[data-testid="status"]')!);
    expect(parsedMulti.signals.wordCount).toBe(3);
    const parsedPromoted = buildTruthSocialStatus(
      promoted.querySelector('[data-testid="status"]')!,
    );
    expect(parsedPromoted.isAd).toBe(true);
    const parsedReTruth = buildTruthSocialStatus(retruth.querySelector('[data-testid="status"]')!);
    expect(parsedReTruth.isReTruth).toBe(true);

    // Right rail with dynamically added "Live" section and late-mounted sort button + async menu.
    const rightRail = document.createElement('aside');
    const railInner = document.createElement('div');
    rightRail.append(railInner);
    main.after(rightRail);

    const session = await bootTruthSocial();
    cleanups.push(session.dispose);

    const liveCard = document.createElement('div');
    const liveHeading = document.createElement('h2');
    liveHeading.textContent = 'Live';
    liveCard.append(liveHeading);
    railInner.append(liveCard);

    await vi.waitFor(() => {
      expect(liveCard.hasAttribute(HIDDEN_ATTR)).toBe(true);
    });

    session.options.set('ts_replies_default_sort', 'newest');
    const onNewest = vi.fn();
    const lateSortBtn = document.createElement('button');
    lateSortBtn.type = 'button';
    lateSortBtn.textContent = 'Trending';
    lateSortBtn.addEventListener('click', () => {
      queueMicrotask(() => {
        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        const newest = document.createElement('button');
        newest.setAttribute('role', 'menuitem');
        newest.textContent = 'Newest';
        newest.addEventListener('click', onNewest);
        menu.append(newest);
        document.body.append(menu);
      });
    });
    main.prepend(lateSortBtn);

    await vi.waitFor(() => {
      expect(onNewest).toHaveBeenCalledTimes(1);
    });
  });

  it('applies custom Keep/Hide rules and video pausing on replies without wiping shared FilterHitTracker counts or counting ads as shields', async () => {
    const { list } = mountShell('/@op/posts/9999');

    const focalPost = buildStatusItem({
      index: 0,
      id: '9999',
      author: 'op',
      bodyHtml: 'Focal thread post.',
    });
    const adPost = buildStatusItem({
      index: 1,
      id: '9001',
      author: 'sponsor',
      bodyHtml: 'Buy now!',
      isPromoted: true,
    });
    const emojiPost = buildStatusItem({
      index: 2,
      id: '9002',
      author: 'emojiuser',
      bodyHtml: '🔥🔥🔥',
    });
    const customHiddenPost = buildStatusItem({
      index: 3,
      id: '9003',
      author: 'spammer',
      bodyHtml: 'Check out this spamword offer today',
    });
    const keptImageReply = buildStatusItem({
      index: 4,
      id: '9004',
      author: 'vip',
      bodyHtml: null,
      hasImage: true,
      isReply: true,
    });
    const customHiddenReply = buildStatusItem({
      index: 5,
      id: '9005',
      author: 'replyspam',
      bodyHtml: 'Another spamword reply here',
      isReply: true,
    });
    const videoOnlyReply = buildStatusItem({
      index: 6,
      id: '9006',
      author: 'clipper',
      bodyHtml: null,
      hasVideo: true,
      isReply: true,
    });
    const replyVideo = videoOnlyReply.querySelector('video')!;
    Object.defineProperty(replyVideo, 'paused', { value: false, configurable: true });
    const pauseSpy = vi.spyOn(replyVideo, 'pause').mockImplementation(() => undefined);

    list.append(
      focalPost,
      adPost,
      emojiPost,
      customHiddenPost,
      keptImageReply,
      customHiddenReply,
      videoOnlyReply,
    );

    const keepVip = newFilter({
      name: 'Keep VIP',
      conditions: [{ ...newCondition('author'), values: ['vip'] }],
      actions: [newAction('keep')],
    });
    const hideSpamword = newFilter({
      name: 'Hide spamword',
      conditions: [{ ...newCondition('text'), values: ['spamword'] }],
      actions: [newAction('hide')],
    });

    const store = inMemoryStore({
      'v2/truthsocial/test/options': {
        ts_hide_ads: true,
        ts_posts_emoji_mode: 'emoji-only',
        ts_replies_media_mode: 'media-only',
      },
      [`v2/truthsocial/test/${CUSTOM_FILTERS_KEY}`]: [keepVip, hideSpamword],
    });
    const options = new Options(store, 'v2/truthsocial/test/options');
    const data = new SavedData(store, 'v2/truthsocial/test');
    const page = createTruthSocialPage(data);
    const feedRunner = new FeatureRunner([tsFeedFilters], options, page, data);
    const replyRunner = new FeatureRunner([tsReplyFilters], options, page, data);
    await feedRunner.start();
    await replyRunner.start();
    cleanups.push(() => {
      replyRunner.stop();
      feedRunner.stop();
      options.dispose();
      data.dispose();
    });

    // Custom Keep overrides Reply Content Shields; custom Hide hides matching replies;
    // collapsed video replies pause playback automatically.
    await vi.waitFor(() => {
      expect(adPost.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(emojiPost.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(customHiddenPost.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(keptImageReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(customHiddenReply.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(videoOnlyReply.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(pauseSpy).toHaveBeenCalled();
    });

    // ContentShieldTracker counts only Content-Shield-hidden items (excludes ads & custom rules).
    const shieldTracker = getContentShieldTracker(data);
    expect(shieldTracker.countFor('posts')).toBe(1);
    expect(shieldTracker.countFor('replies')).toBe(1);

    // Shared FilterHitTracker accumulates hits across both posts and replies.
    const hitTracker = getFilterHitTracker(data);
    expect(hitTracker.countFor(hideSpamword)).toBe(2);

    // Clicking "Show all" on the inline thread bar pauses BOTH reply shields and custom
    // rules on replies (leaving feed post hits untouched) and restores them on "Resume".
    await vi.waitFor(() => {
      expect(document.querySelector('.fs-rf-bar')).not.toBeNull();
    });
    const revealBtn = document.querySelector<HTMLButtonElement>(
      '.fs-rf-bar [data-feed-sanity="ts-reply-reveal"]',
    );
    expect(revealBtn?.textContent).toBe('Show all');
    revealBtn?.click();
    expect(revealBtn?.textContent).toBe('Resume');
    expect(customHiddenReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(videoOnlyReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(hitTracker.countFor(hideSpamword)).toBe(1);
    expect(shieldTracker.countFor('replies')).toBe(0);
    revealBtn?.click();
    expect(customHiddenReply.hasAttribute(HIDDEN_ATTR)).toBe(true);
    expect(videoOnlyReply.hasAttribute(HIDDEN_ATTR)).toBe(true);
    expect(hitTracker.countFor(hideSpamword)).toBe(2);
    expect(shieldTracker.countFor('replies')).toBe(1);

    // Turning off reply shields drops reply shield count to 0 without wiping custom filter hits.
    options.set('ts_replies_media_mode', 'allow');
    expect(videoOnlyReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(shieldTracker.countFor('replies')).toBe(0);
    expect(hitTracker.countFor(hideSpamword)).toBe(2);

    // Stopping `ts_reply_filters` forgets only reply elements, leaving feed post hit count intact.
    replyRunner.stop();
    expect(hitTracker.countFor(hideSpamword)).toBe(1);
  });

  it('runs ts_thread_aids (OP badge & post-to-post SPA sort) independently of ts_reply_filters and mirrors ts_posts_* without ts_feed_filters', async () => {
    const { main, list } = mountShell('/@alice/posts/7777');
    const opReply = buildStatusItem({
      index: 0,
      id: '7778',
      author: 'alice',
      bodyHtml: 'Original poster clarification.',
      isReply: true,
    });
    const emojiReply = buildStatusItem({
      index: 1,
      id: '7779',
      author: 'bob',
      bodyHtml: '🔥🔥🔥',
      isReply: true,
    });
    list.append(opReply, emojiReply);

    // Sort trigger for post 1 (`Trending` -> `Newest`).
    const sortBtn1 = document.createElement('button');
    sortBtn1.type = 'button';
    sortBtn1.textContent = 'Trending';
    sortBtn1.addEventListener('click', () => {
      sortBtn1.textContent = 'Newest';
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      const newest = document.createElement('button');
      newest.setAttribute('role', 'menuitem');
      newest.textContent = 'Newest';
      newest.addEventListener('click', () => menu.remove());
      menu.append(newest);
      document.body.append(menu);
    });
    main.prepend(sortBtn1);

    const store = inMemoryStore({
      'v2/truthsocial/test/options': {
        ts_replies_highlight_op: true,
        ts_replies_default_sort: 'newest',
        ts_replies_match_posts: true,
        ts_posts_emoji_mode: 'allow',
      },
    });
    const options = new Options(store, 'v2/truthsocial/test/options');
    // Register `tsFeedFilters` option specs without running `tsFeedFilters` itself.
    if (tsFeedFilters.options) {
      options.register(tsFeedFilters.options);
    }
    const data = new SavedData(store, 'v2/truthsocial/test');
    const page = createTruthSocialPage(data);
    const replyRunner = new FeatureRunner([tsReplyFilters], options, page, data);
    const aidsRunner = new FeatureRunner([tsThreadAids], options, page, data);
    await replyRunner.start();
    await aidsRunner.start();
    cleanups.push(() => {
      replyRunner.stop();
      aidsRunner.stop();
      options.dispose();
      data.dispose();
    });

    await vi.waitFor(() => {
      expect(opReply.querySelector('.fs-ts-op-badge')?.textContent).toBe('OP');
      expect(emojiReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(sortBtn1.textContent).toBe('Newest');
    });

    // Changing `ts_posts_emoji_mode` updates replies directly via options without `ts_feed_filters`.
    options.set('ts_posts_emoji_mode', 'emoji-only');
    await vi.waitFor(() => {
      expect(emojiReply.hasAttribute(HIDDEN_ATTR)).toBe(true);
    });

    // Stopping `ts_reply_filters` leaves `ts_thread_aids`'s OP badge intact.
    replyRunner.stop();
    expect(opReply.querySelector('.fs-ts-op-badge')?.textContent).toBe('OP');

    // Post-to-post SPA navigation: stale `sortBtn1` ("Newest") is still mounted at `pushState`
    // time, so `lastAppliedSortButton` must ignore it until post 2's "Trending" button mounts;
    // OP badge must move from `@alice` to `@bob`.
    history.pushState({}, '', '/@bob/posts/8888');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await new Promise((resolve) => setTimeout(resolve, 10));

    sortBtn1.remove();
    const onPost2Newest = vi.fn();
    const sortBtn2 = document.createElement('button');
    sortBtn2.type = 'button';
    sortBtn2.textContent = 'Trending';
    sortBtn2.addEventListener('click', () => {
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      const newest = document.createElement('button');
      newest.setAttribute('role', 'menuitem');
      newest.textContent = 'Newest';
      newest.addEventListener('click', onPost2Newest);
      menu.append(newest);
      document.body.append(menu);
    });
    main.prepend(sortBtn2);

    await vi.waitFor(() => {
      expect(onPost2Newest).toHaveBeenCalledTimes(1);
      expect(opReply.querySelector('.fs-ts-op-badge')).toBeNull();
      expect(emojiReply.querySelector('.fs-ts-op-badge')?.textContent).toBe('OP');
    });
  });

  it('filterStatusSource handles predicate flips, container swaps, multi-subscriber replay, and ref-counted teardown', () => {
    type Listener<T> = (value: T) => void;
    const adds = new Set<Listener<ReturnType<typeof buildTruthSocialStatus>>>();
    const updates = new Set<Listener<ReturnType<typeof buildTruthSocialStatus>>>();
    const removes = new Set<Listener<ReturnType<typeof buildTruthSocialStatus>>>();
    const resets = new Set<() => void>();
    let upstreamStarts = 0;
    let upstreamStops = 0;

    const stubSource = {
      onAdd(fn: Listener<ReturnType<typeof buildTruthSocialStatus>>) {
        upstreamStarts++;
        adds.add(fn);
        return () => {
          adds.delete(fn);
          upstreamStops++;
        };
      },
      onUpdate(fn: Listener<ReturnType<typeof buildTruthSocialStatus>>) {
        updates.add(fn);
        return () => updates.delete(fn);
      },
      onRemove(fn: Listener<ReturnType<typeof buildTruthSocialStatus>>) {
        removes.add(fn);
        return () => removes.delete(fn);
      },
      onReset(fn: () => void) {
        resets.add(fn);
        return () => resets.delete(fn);
      },
    };

    const { list } = mountShell('/');
    const wrapA = buildStatusItem({ index: 0, id: '1', bodyHtml: 'Hello', isReply: false });
    const wrapB = document.createElement('div');
    wrapB.setAttribute('data-index', '9');
    list.append(wrapA, wrapB);
    const statusEl = wrapA.querySelector<HTMLElement>('[data-testid="status"]')!;

    const replyView = filterStatusSource(stubSource, (s) => s.isReply);
    const events1: string[] = [];
    const events2: string[] = [];

    const stop1 = [
      replyView.onAdd((s) => events1.push(`add:${s.id}:${s.element.getAttribute('data-index')}`)),
      replyView.onUpdate!((s) => events1.push(`upd:${s.id}`)),
      replyView.onRemove((s) =>
        events1.push(`rem:${s.id}:${s.element.getAttribute('data-index')}`),
      ),
    ];
    expect(upstreamStarts).toBe(1);

    // 1. Initial non-reply ignored; predicate flip to reply emits `onAdd`.
    const asPost = buildTruthSocialStatus(statusEl);
    for (const fn of adds) {
      fn(asPost);
    }
    expect(events1).toEqual([]);

    const asReply = { ...asPost, isReply: true };
    for (const fn of updates) {
      fn(asReply);
    }
    expect(events1).toEqual(['add:1:0']);

    // 2. Second subscriber receives replay without double-notifying subscriber 1.
    const stop2 = replyView.onAdd((s) => events2.push(`add:${s.id}`));
    expect(events2).toEqual(['add:1']);
    expect(events1).toEqual(['add:1:0']);

    // 3. Container swap (`element` changes) emits `onRemove(prev)` then `onAdd(next)`.
    const swapped = { ...asReply, element: wrapB };
    for (const fn of updates) {
      fn(swapped);
    }
    expect(events1).toEqual(['add:1:0', 'rem:1:0', 'add:1:9']);

    // 4. Predicate flip back to non-reply emits `onRemove`.
    const flippedBack = { ...swapped, isReply: false };
    for (const fn of updates) {
      fn(flippedBack);
    }
    expect(events1).toEqual(['add:1:0', 'rem:1:0', 'add:1:9', 'rem:1:9']);

    // 5. Ref-counted teardown: upstream stays alive until final subscriber unsubscribes.
    stop2();
    expect(upstreamStops).toBe(0);
    for (const stop of stop1) {
      stop();
    }
    expect(upstreamStops).toBe(1);
  });

  it('tracks cumulative filtered counts across virtualized scroll unmount/remount until settings change or page navigation', async () => {
    const { list } = mountShell('/@trump/posts/10000');

    const focal = buildStatusItem({
      index: 0,
      id: '10000',
      author: 'trump',
      bodyHtml: 'Main announcement post.',
    });
    const gptAd = buildAdSlotItem(1, 'gpt');
    const r1 = buildStatusItem({
      index: 2,
      id: '10001',
      author: 'u1',
      bodyHtml: null,
      hasImage: true,
      isReply: true,
    });
    const r2 = buildStatusItem({
      index: 3,
      id: '10002',
      author: 'u2',
      bodyHtml: '🔥🔥🔥',
      isReply: true,
    });
    const r3 = buildStatusItem({
      index: 4,
      id: '10003',
      author: 'u3',
      bodyHtml: 'Buy promo spamtoken now',
      isReply: true,
    });
    list.append(focal, gptAd, r1, r2, r3);

    const hideSpamToken = newFilter({
      name: 'Hide spamtoken',
      conditions: [{ ...newCondition('text'), values: ['spamtoken'] }],
      actions: [newAction('hide')],
    });

    const session = await bootTruthSocial({
      'v2/truthsocial/test/options': {
        ts_hide_ads: true,
        ts_replies_media_mode: 'media-only',
        ts_replies_emoji_mode: 'emoji-only',
        ts_replies_show_filter_bar: true,
      },
      [`v2/truthsocial/test/${CUSTOM_FILTERS_KEY}`]: [hideSpamToken],
    });
    cleanups.push(session.dispose);

    const shieldTracker = getContentShieldTracker(session.data);
    const hitTracker = getFilterHitTracker(session.data);

    // Initially: 1 GPT ad + 2 shield-hidden replies + 1 custom-hidden reply = 4 total badge.
    await vi.waitFor(() => {
      expect(session.runner.badge().count).toBe(4);
      expect(shieldTracker.countFor('replies')).toBe(2);
      expect(hitTracker.countFor(hideSpamToken)).toBe(1);
      expect(document.querySelector('[data-feed-sanity="ts-reply-bar-badge"]')?.textContent).toBe(
        '3',
      );
      expect(document.querySelector('.fs-rf-bar')?.textContent).toContain('1 rules');
    });

    // Simulate Virtuoso scrolling down: unmount earlier GPT ad + replies r1, r2, r3,
    // and mount new hidden replies r4 & r5 further down the thread.
    gptAd.remove();
    r1.remove();
    r2.remove();
    r3.remove();
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Cumulative totals must NOT drop when Virtuoso unmounts off-screen items!
    expect(session.runner.badge().count).toBe(4);
    expect(shieldTracker.countFor('replies')).toBe(2);
    expect(hitTracker.countFor(hideSpamToken)).toBe(1);

    const r4 = buildStatusItem({
      index: 5,
      id: '10004',
      author: 'u4',
      bodyHtml: null,
      hasImage: true,
      isReply: true,
    });
    const r5 = buildStatusItem({
      index: 6,
      id: '10005',
      author: 'u5',
      bodyHtml: '🎉🎉',
      isReply: true,
    });
    list.append(r4, r5);

    await vi.waitFor(() => {
      expect(session.runner.badge().count).toBe(6);
      expect(shieldTracker.countFor('replies')).toBe(4);
      expect(hitTracker.countFor(hideSpamToken)).toBe(1);
      expect(document.querySelector('[data-feed-sanity="ts-reply-bar-badge"]')?.textContent).toBe(
        '5',
      );
    });

    // Simulate scrolling back up: remounting previously counted r1 + gptAd must NOT double-count!
    list.prepend(
      buildAdSlotItem(1, 'gpt'),
      buildStatusItem({
        index: 2,
        id: '10001',
        author: 'u1',
        bodyHtml: null,
        hasImage: true,
        isReply: true,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(session.runner.badge().count).toBe(6);
    expect(shieldTracker.countFor('replies')).toBe(4);

    // Changing settings resets stale off-screen tallies and recalculates from mounted items only.
    session.options.set('ts_replies_emoji_mode', 'allow');
    await vi.waitFor(() => {
      // Mounted now: gptAd (1) + r1 (media-only) + r4 (media-only); r5 (emoji) is now visible.
      expect(shieldTracker.countFor('replies')).toBe(2);
      expect(session.runner.badge().count).toBe(3);
      expect(hitTracker.countFor(hideSpamToken)).toBe(0);
    });

    // Navigating to a different post resets scrolled-past tallies cleanly even when React
    // unmounts the previous page's DOM nodes one tick after `pushState`.
    history.pushState({}, '', '/@other/posts/20000');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    list.textContent = '';

    await vi.waitFor(() => {
      expect(session.runner.badge().count).toBe(0);
      expect(shieldTracker.countFor('replies')).toBe(0);
      expect(hitTracker.countFor(hideSpamToken)).toBe(0);
    });
  });

  it('preserves filtered reply counts across same-post URL query/hash changes, missing data-id variants, grouped Virtuoso reply threads, and filter-bar toggles', async () => {
    const { list } = mountShell('/@realDonaldTrump/posts/55555');

    // Reply A: no `data-id` or `id`, only `/@handle/<id>` permalink (without `/posts/`).
    const rShortPermalink = buildStatusItem({
      index: 1,
      id: '70001',
      author: 'alpha',
      bodyHtml: null,
      hasImage: true,
      isReply: true,
    });
    const statusA = rShortPermalink.querySelector<HTMLElement>('[data-testid="status"]')!;
    statusA.removeAttribute('id');
    rShortPermalink.querySelector('.status-reply')?.removeAttribute('data-id');
    rShortPermalink.querySelector('a[href*="/posts/"]')?.setAttribute('href', '/@alpha/70001');

    // Reply B: no `data-id`, no `id`, no status permalink -> falls back to stable content fingerprint.
    const rFingerprintOnly = buildStatusItem({
      index: 2,
      id: '70002',
      author: 'beta',
      timestamp: 'Dec 08, 2026, 4:15 PM',
      bodyHtml: '🔥🔥🔥',
      isReply: true,
    });
    const statusB = rFingerprintOnly.querySelector<HTMLElement>('[data-testid="status"]')!;
    statusB.removeAttribute('id');
    rFingerprintOnly.querySelector('.status-reply')?.removeAttribute('data-id');
    rFingerprintOnly.querySelector('a[href*="/posts/"]')?.removeAttribute('href');

    // Grouped Virtuoso `[data-index]` containing TWO replies: a visible parent + a spam child.
    const groupedSlot = buildStatusItem({
      index: 3,
      id: '70003',
      author: 'parent_user',
      bodyHtml: 'Thoughtful written reply that should stay visible.',
      isReply: true,
    });
    const childReplyWrap = buildStatusItem({
      index: 99,
      id: '70004',
      author: 'child_spammer',
      bodyHtml: null,
      hasImage: true,
      isReply: true,
    });
    const childStatus = childReplyWrap.querySelector<HTMLElement>('[data-testid="status"]')!;
    groupedSlot.append(childStatus);

    list.append(rShortPermalink, rFingerprintOnly, groupedSlot);

    const session = await bootTruthSocial({
      'v2/truthsocial/test/options': {
        ts_replies_media_mode: 'media-only',
        ts_replies_emoji_mode: 'emoji-only',
        ts_replies_show_filter_bar: true,
      },
    });
    cleanups.push(session.dispose);

    await vi.waitFor(() => {
      expect(rShortPermalink.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(rFingerprintOnly.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(groupedSlot.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(childStatus.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(document.querySelector('[data-feed-sanity="ts-reply-bar-badge"]')?.textContent).toBe(
        '3',
      );
    });

    // Unmount rShortPermalink & rFingerprintOnly (simulating scrolling far down),
    // and trigger a same-post hash/query URL update — count must stay at 3!
    rShortPermalink.remove();
    rFingerprintOnly.remove();
    history.replaceState({}, '', '/@realDonaldTrump/posts/55555?sort=newest#reply-70003');
    globalThis.dispatchEvent(new HashChangeEvent('hashchange'));
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(document.querySelector('[data-feed-sanity="ts-reply-bar-badge"]')?.textContent).toBe(
      '3',
    );

    // Toggling the filter bar off and back on must NOT wipe accumulated off-screen counts.
    session.options.set('ts_replies_show_filter_bar', false);
    expect(document.querySelector('.fs-rf-bar')).toBeNull();
    session.options.set('ts_replies_show_filter_bar', true);
    await vi.waitFor(() => {
      expect(document.querySelector('[data-feed-sanity="ts-reply-bar-badge"]')?.textContent).toBe(
        '3',
      );
    });

    // Remounting fresh clones of both the short-permalink reply and the fingerprint-only reply
    // (simulating scrolling back up) must deduplicate and keep the count at 3 (never 5).
    const rShortClone = buildStatusItem({
      index: 1,
      id: '70001',
      author: 'alpha',
      bodyHtml: null,
      hasImage: true,
      isReply: true,
    });
    rShortClone.querySelector<HTMLElement>('[data-testid="status"]')?.removeAttribute('id');
    rShortClone.querySelector('.status-reply')?.removeAttribute('data-id');
    rShortClone.querySelector('a[href*="/posts/"]')?.setAttribute('href', '/@alpha/70001');

    const rFpClone = buildStatusItem({
      index: 2,
      id: '70002',
      author: 'beta',
      timestamp: 'Dec 08, 2026, 4:15 PM',
      bodyHtml: '🔥🔥🔥',
      isReply: true,
    });
    rFpClone.querySelector<HTMLElement>('[data-testid="status"]')?.removeAttribute('id');
    rFpClone.querySelector('.status-reply')?.removeAttribute('data-id');
    rFpClone.querySelector('a[href*="/posts/"]')?.removeAttribute('href');

    list.prepend(rShortClone, rFpClone);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(document.querySelector('[data-feed-sanity="ts-reply-bar-badge"]')?.textContent).toBe(
      '3',
    );

    // Dynamic `#claimedWrappers` split: mount a single hidden reply in a Virtuoso wrapper
    // first (claims `[data-index]`), then dynamically append a visible sibling reply into that
    // same wrapper — the wrapper must release `HIDDEN_ATTR` while only the spam card stays hidden.
    const dynamicSlot = buildStatusItem({
      index: 4,
      id: '70005',
      author: 'spam_first',
      bodyHtml: null,
      hasImage: true,
      isReply: true,
    });
    const dynamicSpamStatus = dynamicSlot.querySelector<HTMLElement>('[data-testid="status"]')!;
    list.append(dynamicSlot);
    await vi.waitFor(() => {
      expect(dynamicSlot.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(document.querySelector('[data-feed-sanity="ts-reply-bar-badge"]')?.textContent).toBe(
        '4',
      );
    });
    const lateVisibleWrap = buildStatusItem({
      index: 98,
      id: '70006',
      author: 'visible_second',
      bodyHtml: 'Second sibling mounted into the same Virtuoso slot.',
      isReply: true,
    });
    const lateVisibleStatus = lateVisibleWrap.querySelector<HTMLElement>('[data-testid="status"]')!;
    dynamicSlot.append(lateVisibleStatus);
    await vi.waitFor(() => {
      expect(dynamicSlot.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(dynamicSpamStatus.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(lateVisibleStatus.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(document.querySelector('[data-feed-sanity="ts-reply-bar-badge"]')?.textContent).toBe(
        '4',
      );
    });

    // Empty loading-skeleton remount (`pending: true`) carrying an existing `data-id` must NOT
    // wipe previously tallied reply counts or get falsely collapsed even when `minWords > 0`.
    session.options.set('ts_replies_min_words', 3);
    const shortKnown = buildStatusItem({
      index: 5,
      id: '70007',
      author: 'short_author',
      bodyHtml: 'Hi!',
      isReply: true,
    });
    list.append(shortKnown);
    await vi.waitFor(() => {
      expect(shortKnown.hasAttribute(HIDDEN_ATTR)).toBe(true);
    });
    const countBeforeSkeleton = document.querySelector('.fs-rf-bar')?.textContent ?? '';
    shortKnown.remove();
    const skeletonWrap = document.createElement('div');
    skeletonWrap.setAttribute('data-index', '5');
    const skeletonStatus = document.createElement('div');
    skeletonStatus.setAttribute('data-testid', 'status');
    const skeletonInner = document.createElement('div');
    skeletonInner.className = 'status-reply';
    skeletonInner.setAttribute('data-id', '70007');
    skeletonStatus.append(skeletonInner);
    skeletonWrap.append(skeletonStatus);
    list.append(skeletonWrap);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(skeletonWrap.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(document.querySelector('.fs-rf-bar')?.textContent).toBe(countBeforeSkeleton);
  });

  it('morphs the top reply bar into a lower-right floating filter dock on scroll, exposes live filter settings in a popover, and flies back at the top', async () => {
    const { list } = mountShell('/@realDonaldTrump/posts/88888');

    // Stub IntersectionObserver so we can drive scrolling past the top bar and back cleanly.
    const origObserver = globalThis.IntersectionObserver;
    let ioCallback: ((entries: IntersectionObserverEntry[]) => void) | null = null;
    const observedTargets = new Set<Element>();
    class MockIntersectionObserver {
      constructor(cb: (entries: IntersectionObserverEntry[]) => void) {
        ioCallback = cb;
      }
      observe(target: Element): void {
        observedTargets.add(target);
      }
      unobserve(target: Element): void {
        observedTargets.delete(target);
      }
      disconnect(): void {
        observedTargets.clear();
      }
    }
    globalThis.IntersectionObserver =
      MockIntersectionObserver as unknown as typeof IntersectionObserver;
    cleanups.push(() => {
      globalThis.IntersectionObserver = origObserver;
    });

    const origW = globalThis.innerWidth;
    const origH = globalThis.innerHeight;
    Object.defineProperty(globalThis, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(globalThis, 'innerHeight', { value: 720, configurable: true });
    cleanups.push(() => {
      Object.defineProperty(globalThis, 'innerWidth', { value: origW, configurable: true });
      Object.defineProperty(globalThis, 'innerHeight', { value: origH, configurable: true });
    });

    const msgTrigger = document.createElement('div');
    msgTrigger.className = 'messages-trigger';
    msgTrigger.getBoundingClientRect = () => new DOMRect(1100, 668, 160, 52);
    document.body.append(msgTrigger);

    const mediaReply = buildStatusItem({
      index: 1,
      id: '81001',
      author: 'img_user',
      bodyHtml: null,
      hasImage: true,
      isReply: true,
    });
    const linkReply = buildStatusItem({
      index: 2,
      id: '81002',
      author: 'link_user',
      bodyHtml: 'Check out <a href="https://example.org/promo">this link</a> right now',
      isReply: true,
    });
    const shortReply = buildStatusItem({
      index: 3,
      id: '81003',
      author: 'short_user',
      bodyHtml: 'Yes!',
      isReply: true,
    });
    list.append(mediaReply, linkReply, shortReply);

    const session = await bootTruthSocial({
      'v2/truthsocial/test/options': {
        ts_replies_media_mode: 'media-only',
        ts_replies_show_filter_bar: true,
      },
    });
    cleanups.push(session.dispose);

    await vi.waitFor(() => {
      expect(document.querySelector('.fs-rf-bar')).not.toBeNull();
      expect(document.querySelector('.fs-rf-dock')).not.toBeNull();
    });

    const topBar = document.querySelector<HTMLDivElement>('.fs-rf-bar')!;
    const dock = document.querySelector<HTMLDivElement>('.fs-rf-dock')!;
    const dockTrigger = dock.querySelector<HTMLButtonElement>('.fs-rf-dock-trigger')!;
    const popover = document.querySelector<HTMLDivElement>(
      '[data-feed-sanity="ts-reply-popover"]',
    )!;

    topBar.getBoundingClientRect = () => new DOMRect(200, 120, 620, 44);
    dock.getBoundingClientRect = () => new DOMRect(1080, 620, 160, 38);
    const dockAnimate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null }) as unknown as Animation);
    const barAnimate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null }) as unknown as Animation);
    dock.animate = dockAnimate;
    topBar.animate = barAnimate;

    const makeIoEntry = (
      target: Element,
      isIntersecting: boolean,
      rect: DOMRect,
    ): IntersectionObserverEntry => ({
      target,
      isIntersecting,
      boundingClientRect: rect,
      intersectionRatio: isIntersecting ? 1 : 0,
      intersectionRect: isIntersecting ? rect : new DOMRect(0, 0, 0, 0),
      rootBounds: new DOMRect(0, 0, 1280, 720),
      time: 0,
    });

    // Initial observation at top of post: dock stays hidden.
    expect(observedTargets.has(topBar)).toBe(true);
    ioCallback!([makeIoEntry(topBar, true, new DOMRect(200, 120, 620, 44))]);
    expect(dock.hidden).toBe(true);
    expect(topBar.classList.contains('fs-rf-bar--docked')).toBe(false);

    // Scroll down past the permanent top bar -> whimsical FLIP morph into lower-right dock!
    topBar.getBoundingClientRect = () => new DOMRect(200, -40, 620, 44);
    ioCallback!([makeIoEntry(topBar, false, new DOMRect(200, -40, 620, 44))]);
    expect(dock.hidden).toBe(false);
    expect(dock.style.bottom).toBe('64px');
    expect(topBar.classList.contains('fs-rf-bar--docked')).toBe(true);
    expect(dockAnimate).toHaveBeenCalledTimes(1);
    expect(dockTrigger.textContent).toContain('Filtered');
    expect(dockTrigger.textContent).toContain('1');

    // Open the lower-right popup settings menu and toggle Links -> External & Min words -> 2+.
    dockTrigger.click();
    expect(popover.hidden).toBe(false);
    expect(dockTrigger.getAttribute('aria-expanded')).toBe('true');

    const externalLinkBtn = Array.from(
      popover.querySelectorAll<HTMLButtonElement>('.fs-rf-seg-btn'),
    ).find((b) => b.textContent === 'External')!;
    externalLinkBtn.click();

    await vi.waitFor(() => {
      expect(linkReply.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(dockTrigger.textContent).toContain('2');
      expect(popover.textContent).toContain('Filtered 2 replies');
    });

    const incMinWords = popover.querySelector<HTMLButtonElement>(
      'button[aria-label="Increase minimum written words"]',
    )!;
    incMinWords.click();
    incMinWords.click();
    await vi.waitFor(() => {
      expect(shortReply.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(dockTrigger.textContent).toContain('3');
      expect(popover.textContent).toContain('2+');
    });

    // Clicking an already-selected segmented button is a no-op and must NOT clear off-screen counts.
    mediaReply.remove();
    await new Promise((resolve) => setTimeout(resolve, 15));
    const mediaOnlySegBtn = Array.from(
      popover.querySelectorAll<HTMLButtonElement>('.fs-rf-seg-btn'),
    ).find((b) => b.textContent === 'Media-only')!;
    mediaOnlySegBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(dockTrigger.textContent).toContain('3');

    // Clicking outside the dock dismisses the popover; pressing Escape also dismisses it.
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(popover.hidden).toBe(true);
    dockTrigger.click();
    expect(popover.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(popover.hidden).toBe(true);
    expect(dockTrigger.getAttribute('aria-expanded')).toBe('false');

    // Re-open, then scroll back up to the top bar -> popover closes, dock hides, top bar flies back!
    dockTrigger.click();
    expect(popover.hidden).toBe(false);
    expect(popover.getAttribute('data-placement')).toBe('up');
    expect(popover.textContent).toContain('1 short');
    expect(popover.textContent).not.toContain('other');
    topBar.getBoundingClientRect = () => new DOMRect(200, 80, 620, 44);
    ioCallback!([makeIoEntry(topBar, true, new DOMRect(200, 80, 620, 44))]);
    expect(popover.hidden).toBe(true);
    expect(dock.hidden).toBe(true);
    expect(topBar.classList.contains('fs-rf-bar--docked')).toBe(false);
    expect(barAnimate).toHaveBeenCalledTimes(1);
    expect(topBar.querySelector('[data-feed-sanity="ts-reply-bar-badge"]')?.textContent).toBe('3');
    expect(topBar.textContent).toContain('1 short');
    expect(topBar.textContent).toContain('Custom (3)');

    // Clicking the top bar's mode button opens the SAME viewport-level shared popover downward.
    const barModeBtn = topBar.querySelector<HTMLButtonElement>(
      '[data-feed-sanity="ts-reply-bar-trigger"]',
    )!;
    barModeBtn.getBoundingClientRect = () => new DOMRect(690, 90, 110, 30);
    barModeBtn.click();
    expect(popover.hidden).toBe(false);
    expect(popover.parentElement).toBe(document.body);
    expect(popover.getAttribute('data-placement')).toBe('down');
    expect(barModeBtn.getAttribute('aria-expanded')).toBe('true');

    // Inside click keeps popover open; outside pointerdown closes it and resets aria-expanded.
    popover.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(popover.hidden).toBe(false);
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(popover.hidden).toBe(true);
    expect(barModeBtn.getAttribute('aria-expanded')).toBe('false');

    // Reopen from top bar: ArrowLeft/ArrowRight on preset radiogroup wraps cleanly with roving tabindex.
    barModeBtn.click();
    const presetButtons = Array.from(
      popover.querySelectorAll<HTMLButtonElement>('[data-feed-sanity="ts-reply-preset"]'),
    );
    const [offPreset, antiSpamPreset, textFirstPreset] = presetButtons;
    expect(offPreset?.tabIndex).toBe(0);
    expect(antiSpamPreset?.tabIndex).toBe(-1);
    offPreset?.focus();
    offPreset?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await vi.waitFor(() => {
      expect(barModeBtn.textContent).toContain('Text-First');
      expect(textFirstPreset?.getAttribute('aria-checked')).toBe('true');
      expect(textFirstPreset?.tabIndex).toBe(0);
      expect(offPreset?.tabIndex).toBe(-1);
    });
    textFirstPreset?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    await vi.waitFor(() => {
      expect(barModeBtn.textContent).toContain('Filters · Off');
      expect(offPreset?.getAttribute('aria-checked')).toBe('true');
      expect(topBar.querySelector('[data-feed-sanity="ts-reply-bar-badge"]')?.textContent).toBe(
        'Off',
      );
      expect(mediaReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    });
    antiSpamPreset?.click();
    await vi.waitFor(() => {
      expect(barModeBtn.textContent).toContain('Anti-Spam');
      expect(antiSpamPreset?.getAttribute('aria-checked')).toBe('true');
    });

    // Escape closes top-bar popover and restores focus to barModeBtn.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(popover.hidden).toBe(true);
    expect(document.activeElement).toBe(barModeBtn);

    // Paused switch toggle + 4+ bucket `+N more` chip overflow parity:
    const tagOnlyReply = buildStatusItem({
      index: 4,
      id: '81004',
      author: 'tag_user',
      bodyHtml: '<a class="hashtag" href="/tags/promo">#promo</a>',
      isReply: true,
    });
    const emojiReply = buildStatusItem({
      index: 5,
      id: '81005',
      author: 'emoji_user',
      bodyHtml: '🔥🔥🔥',
      isReply: true,
    });
    const mutedReply = buildStatusItem({
      index: 6,
      id: '81006',
      author: 'muted_user',
      bodyHtml: 'Secret bannedphrase reply content',
      isReply: true,
    });
    list.append(tagOnlyReply, emojiReply, mutedReply);
    session.options.set('ts_reply_keywords', 'bannedphrase');
    session.options.set('ts_replies_link_mode', 'external');
    session.options.set('ts_replies_min_words', 2);

    // 4+ distinct buckets -> top bar caps at 3 + `+N more` with full breakdown tooltip,
    // while popover renders all buckets unclipped.
    await vi.waitFor(() => {
      const inlineChips = Array.from(
        topBar.querySelectorAll<HTMLElement>('[data-feed-sanity="ts-reply-chip"]'),
      );
      expect(inlineChips.length).toBe(4);
      expect(inlineChips[3]?.textContent).toMatch(/^\+\d+ more$/);
      expect(inlineChips[3]?.title).toContain('muted');
      expect(inlineChips[3]?.title).not.toContain('other');
    });
    barModeBtn.click();
    const popChips = Array.from(
      popover.querySelectorAll<HTMLElement>('[data-feed-sanity="ts-reply-chip"]'),
    );
    expect(popChips.length).toBeGreaterThanOrEqual(4);
    expect(popChips.some((c) => c.textContent?.includes('more'))).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    // Dropping `minWords` and `linkMode` back to 0/'allow' prunes the overflow chip (<= 3 buckets)
    // and lets us verify paused switch toggle cleanly.
    session.options.set('ts_replies_min_words', 0);
    session.options.set('ts_replies_link_mode', 'allow');
    await vi.waitFor(() => {
      const chipsAfterDrop = Array.from(
        topBar.querySelectorAll<HTMLElement>('[data-feed-sanity="ts-reply-chip"]'),
      );
      expect(chipsAfterDrop.some((c) => c.textContent?.includes('more'))).toBe(false);
    });

    topBar.querySelector<HTMLButtonElement>('[data-feed-sanity="ts-reply-reveal"]')?.click();
    barModeBtn.click();
    const tagOnlySwitch = popover.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Hide tag-only replies"]',
    )!;
    expect(tagOnlySwitch.getAttribute('aria-checked')).toBe('true');
    expect(popover.querySelector('.fs-rf-popover-note--paused')?.hasAttribute('hidden')).toBe(
      false,
    );
    tagOnlySwitch.click();
    await vi.waitFor(() => {
      expect(session.options.get('ts_replies_hide_tag_only')).toBe(false);
      expect(tagOnlySwitch.getAttribute('aria-checked')).toBe('false');
      expect(tagOnlyReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(emojiReply.hasAttribute(HIDDEN_ATTR)).toBe(true);
    });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    // Zero-size / detached IntersectionObserver entry (e.g. display:none) must NOT dock falsely.
    ioCallback!([makeIoEntry(topBar, false, new DOMRect(0, 0, 0, 0))]);
    expect(dock.hidden).toBe(true);

    // Post-to-post SPA navigation tears down the previous post's floating dock cleanly.
    ioCallback!([makeIoEntry(topBar, false, new DOMRect(200, -40, 620, 44))]);
    expect(dock.hidden).toBe(false);
    history.pushState({}, '', '/@other/posts/99999');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(() => {
      expect(dock.isConnected).toBe(false);
    });
  });

  it('switches Truth Social [data-testid="dropdown-menu"] reply sort links and dismisses unmatched menus on timeout', async () => {
    const buildDropdownMenu = (
      labels: readonly string[],
      onSelect: (label: string) => void,
      opts?: { closing?: boolean; disabledLabel?: string },
    ): HTMLDivElement => {
      const menu = document.createElement('div');
      menu.setAttribute('data-testid', 'dropdown-menu');
      menu.className = opts?.closing ? 'z-1003 pointer-events-none opacity-0' : 'z-1003';
      const ul = document.createElement('ul');
      labels.forEach((label, idx) => {
        const li = document.createElement('li');
        const link = document.createElement('a');
        link.href = '#';
        link.setAttribute('role', 'button');
        link.tabIndex = 0;
        link.dataset.index = String(idx);
        link.title = label;
        if (opts?.disabledLabel === label) {
          link.setAttribute('aria-disabled', 'true');
        }
        const span = document.createElement('span');
        span.textContent = label;
        link.append(span);
        link.addEventListener('click', (event) => {
          event.preventDefault();
          onSelect(label);
          menu.remove();
        });
        li.append(link);
        ul.append(li);
      });
      menu.append(ul);
      return menu;
    };

    // 1. Real Truth Social Floating UI dropdown portal (`div[data-testid="dropdown-menu"] > ul > li > a[role="button"]`),
    //    ignoring a stale closing menu (`pointer-events-none`) and a disabled item, then selecting the live async menu item.
    const { main } = mountShell('/@realDonaldTrump/posts/117753510317091760');
    const staleSelected = vi.fn();
    const staleMenu = buildDropdownMenu(['Trending', 'Newest', 'Oldest'], staleSelected, {
      closing: true,
    });
    const disabledSelected = vi.fn();
    const disabledMenu = buildDropdownMenu(['Newest'], disabledSelected, {
      disabledLabel: 'Newest',
    });
    document.body.append(staleMenu, disabledMenu);

    const liveSelected = vi.fn();
    const sortBtn = document.createElement('button');
    sortBtn.type = 'button';
    const btnSpan = document.createElement('span');
    btnSpan.textContent = 'Trending';
    sortBtn.append(btnSpan);
    sortBtn.addEventListener('click', () => {
      queueMicrotask(() => {
        const menu = buildDropdownMenu(
          ['Trending', 'Newest', 'Oldest', 'Controversial'],
          (label) => {
            btnSpan.textContent = label;
            liveSelected(label);
          },
        );
        document.body.append(menu);
      });
    });
    main.prepend(sortBtn);

    const session = await bootTruthSocial();
    cleanups.push(session.dispose);
    session.options.set('ts_replies_default_sort', 'newest');

    await vi.waitFor(() => {
      expect(liveSelected).toHaveBeenCalledWith('Newest');
      expect(btnSpan.textContent).toBe('Newest');
      expect(
        document.querySelectorAll(`${TS_DROPDOWN_MENU_SELECTOR}:not(.pointer-events-none)`).length,
      ).toBe(1);
    });
    expect(staleSelected).not.toHaveBeenCalled();
    expect(disabledSelected).not.toHaveBeenCalled();
    staleMenu.remove();
    disabledMenu.remove();

    // 2. Class-transition dropdown: portal mounts with `pointer-events-none` and opens by removing
    //    that class on the next frame (must still be matched via `{ attributes: ['class'] }`).
    sortBtn.remove();
    history.pushState({}, '', '/@realDonaldTrump/posts/117753510317091761');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await new Promise((resolve) => setTimeout(resolve, 10));

    const transitionSelected = vi.fn();
    const transitionBtn = document.createElement('button');
    transitionBtn.type = 'button';
    transitionBtn.textContent = 'Trending';
    transitionBtn.addEventListener('click', () => {
      const menu = buildDropdownMenu(
        ['Trending', 'Newest', 'Oldest'],
        (label) => {
          transitionBtn.textContent = label;
          transitionSelected(label);
        },
        { closing: true },
      );
      document.body.append(menu);
      queueMicrotask(() => {
        menu.classList.remove('pointer-events-none', 'opacity-0');
      });
    });
    main.prepend(transitionBtn);

    await vi.waitFor(() => {
      expect(transitionSelected).toHaveBeenCalledWith('Newest');
      expect(transitionBtn.textContent).toBe('Newest');
    });

    // 3. If the opened dropdown never contains a matching option (e.g. localized labels),
    //    timeout dispatches Escape directly on that opened menu element (never on unrelated
    //    pre-existing open menus) so the Trending menu is never left stuck open.
    vi.useFakeTimers();
    try {
      transitionBtn.remove();
      const unrelatedMenu = buildDropdownMenu(['Profile', 'Settings'], () => undefined);
      const unrelatedEsc = vi.fn();
      unrelatedMenu.addEventListener('keydown', unrelatedEsc);
      document.body.append(unrelatedMenu);
      cleanups.push(() => unrelatedMenu.remove());

      history.pushState({}, '', '/@realDonaldTrump/posts/117753510317091762');
      globalThis.dispatchEvent(new PopStateEvent('popstate'));
      await vi.advanceTimersByTimeAsync(0);

      const unmatchedMenu: { current: HTMLDivElement | null } = { current: null };
      const menuEscTarget = vi.fn();
      const onEscape = (event: KeyboardEvent): void => {
        if (event.key === 'Escape' && unmatchedMenu.current) {
          menuEscTarget(event.target);
          unmatchedMenu.current.remove();
          unmatchedMenu.current = null;
        }
      };
      document.addEventListener('keydown', onEscape);
      cleanups.push(() => document.removeEventListener('keydown', onEscape));

      const localizedBtn = document.createElement('button');
      localizedBtn.type = 'button';
      localizedBtn.textContent = 'Trending';
      localizedBtn.addEventListener('click', () => {
        unmatchedMenu.current = buildDropdownMenu(['Tendencias', 'Más recientes'], () => undefined);
        document.body.append(unmatchedMenu.current);
      });
      main.prepend(localizedBtn);

      await vi.advanceTimersByTimeAsync(10);
      const openedRef = unmatchedMenu.current;
      expect(openedRef?.isConnected).toBe(true);

      await vi.advanceTimersByTimeAsync(1600);
      expect(menuEscTarget).toHaveBeenCalledWith(openedRef);
      expect(unrelatedEsc).not.toHaveBeenCalled();
      expect(unrelatedMenu.isConnected).toBe(true);
      expect(document.querySelectorAll(TS_DROPDOWN_MENU_SELECTOR).length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('exempts /groups/discover, /groups, and the Home Groups tab from ts_hide_group_posts and auto-pauses runaway hidden bursts', async () => {
    const main = document.createElement('main');
    const tablist = document.createElement('div');
    tablist.setAttribute('role', 'tablist');
    const followingTab = document.createElement('button');
    followingTab.setAttribute('role', 'tab');
    followingTab.setAttribute('aria-selected', 'true');
    followingTab.textContent = 'Following';
    const groupsTab = document.createElement('button');
    groupsTab.setAttribute('role', 'tab');
    groupsTab.setAttribute('aria-selected', 'false');
    groupsTab.textContent = 'Groups';
    tablist.append(followingTab, groupsTab);

    const list = document.createElement('div');
    list.dataset.testid = 'virtuoso-item-list';
    main.append(tablist, list);
    document.body.append(main);

    const groupPost = buildStatusItem({
      index: 0,
      id: '95001',
      author: 'group_member',
      bodyHtml: 'Woodworking tips from the group',
      isGroup: true,
    });
    const discoverSentinel = buildStatusItem({
      index: 1,
      id: '95000',
      author: 'spammer',
      bodyHtml: 'Early spam-burst sentinel on groups discover',
    });
    list.append(groupPost, discoverSentinel);

    // 1. On `/groups/discover`, filtering runs (hiding the keyword sentinel) while `ts_hide_group_posts`
    //    must NEVER hide group posts.
    history.replaceState({}, '', '/groups/discover');
    const session = await bootTruthSocial({
      'v2/truthsocial/test/options': {
        ts_hide_group_posts: true,
        ts_keywords: 'spam-burst',
        ts_posts_show_filter_dock: true,
      },
    });
    cleanups.push(session.dispose);

    await vi.waitFor(() => {
      expect(discoverSentinel.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    });
    expect(groupPost.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // 2. Navigating to Home (`/`) with Following tab hides cross-posted group posts.
    history.pushState({}, '', '/');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(() => {
      expect(groupPost.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    });

    // 3. Switching to the Home "Groups" tab re-evaluates existing posts AND exempts newly appended
    //    group posts (proved non-vacuously via a co-appended keyword sentinel).
    followingTab.setAttribute('aria-selected', 'false');
    groupsTab.setAttribute('aria-selected', 'true');
    const homeGroupTabPost = buildStatusItem({
      index: 2,
      id: '95002',
      author: 'group_member_2',
      bodyHtml: 'Another group discussion',
      isGroup: true,
    });
    const groupsTabSentinel = buildStatusItem({
      index: 3,
      id: '95003',
      author: 'spammer_2',
      bodyHtml: 'Active spam-burst sentinel on Groups tab',
    });
    list.append(homeGroupTabPost, groupsTabSentinel);
    await vi.waitFor(() => {
      expect(groupsTabSentinel.getAttribute(HIDDEN_ATTR)).toBe('collapse');
      expect(groupPost.hasAttribute(HIDDEN_ATTR)).toBe(false);
    });
    expect(homeGroupTabPost.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Switching back to Following tab re-hides group posts immediately.
    groupsTab.setAttribute('aria-selected', 'false');
    followingTab.setAttribute('aria-selected', 'true');
    await vi.waitFor(() => {
      expect(groupPost.getAttribute(HIDDEN_ATTR)).toBe('collapse');
      expect(homeGroupTabPost.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    });

    // 4. Mount a top-banner GPT ad + boosted status alongside the feed, then stream 30+
    //    consecutive hidden organic posts with 0 surviving visible posts to trip the runaway guard
    //    (surfacing `Paused · Guard` on the floating dock) to prevent 429s.
    const topBanner = document.createElement('div');
    topBanner.dataset.testid = 'top-banner-ad';
    const topBannerGpt = document.createElement('div');
    topBannerGpt.dataset.testid = 'gpt-slot';
    topBanner.append(topBannerGpt);
    main.prepend(topBanner);

    const boostedAd = buildStatusItem({
      index: 9,
      id: '95999',
      author: 'sponsor_brand',
      bodyHtml: 'Paid promoted message',
      isBoosted: true,
    });
    list.append(boostedAd);
    await vi.waitFor(() => {
      expect(boostedAd.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    });

    for (let i = 0; i < 32; i++) {
      list.append(
        buildStatusItem({
          index: 10 + i,
          id: `960${i}`,
          author: `bot_${i}`,
          bodyHtml: `Auto paginated spam-burst post ${i}`,
        }),
      );
    }

    await vi.waitFor(() => {
      const dock = document.querySelector<HTMLDivElement>('[data-feed-sanity="ts-feed-dock"]');
      expect(dock).not.toBeNull();
      expect(dock!.textContent).toContain('Paused');
      expect(dock!.textContent).toContain('Guard');
    });
    // Organic posts reveal immediately so Virtuoso regains full list height and stops `endReached`,
    // while both CSS ad slots (`#feed_sanity_ts_hide_ads`) and boosted ads stay blocked.
    expect(groupPost.hasAttribute(HIDDEN_ATTR)).toBe(false);
    const adHideStyle = document.querySelector('#feed_sanity_ts_hide_ads');
    expect(adHideStyle).not.toBeNull();
    const adHideCss = adHideStyle?.textContent ?? '';
    for (const marker of TS_NON_STATUS_AD_MARKERS) {
      expect(adHideCss).toContain(`${marker}:not(${TS_VIRTUOSO_LIST_SELECTOR} *)`);
    }
    expect(adHideCss).toContain('[data-testid="top-banner-ad"]');
    expect(adHideCss).not.toContain(`:is(${TS_NON_STATUS_AD_MARKERS.join(', ')})`);
    expect(boostedAd.getAttribute(HIDDEN_ATTR)).toBe('collapse');

    // 5. Resuming from the dock restores organic filtering, and a manual "Show all" pause
    //    tears down `#feed_sanity_ts_hide_ads` and reveals boosted ads cleanly.
    const dockTrigger = document.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="ts-feed-dock-trigger"]`,
    )!;
    dockTrigger.click();
    const popReveal = document.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="ts-feed-pop-reveal"]`,
    )!;
    popReveal.click();
    await vi.waitFor(() => {
      expect(groupPost.getAttribute(HIDDEN_ATTR)).toBe('collapse');
      expect(boostedAd.getAttribute(HIDDEN_ATTR)).toBe('collapse');
      expect(document.querySelector('#feed_sanity_ts_hide_ads')).not.toBeNull();
    });
    popReveal.click();
    await vi.waitFor(() => {
      expect(document.querySelector('#feed_sanity_ts_hide_ads')).toBeNull();
      expect(boostedAd.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(groupPost.hasAttribute(HIDDEN_ATTR)).toBe(false);
    });
  });
});
