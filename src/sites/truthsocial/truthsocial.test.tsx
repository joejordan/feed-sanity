import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeatureRunner } from '../../core/app';
import { CUSTOM_FILTERS_KEY, newAction, newCondition, newFilter } from '../../core/filter-types';
import { Options } from '../../core/options';
import { SavedData } from '../../core/saved';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import { enforceStrictTrustedTypes, inMemoryStore } from '../../core/testing';
import {
  applyThemePreset,
  compileHostThemeCss,
  DEFAULT_THEME_DOCUMENT,
  resolveTheme,
} from '../../core/theming';
import { testFilterAgainstSample } from '../../ui/filters/tester';
import { createTruthSocialPage } from './feature';
import { TRUTHSOCIAL_FILTER_SCHEMA } from './filter-schema';
import { truthSocialFeatures, truthSocialSite } from './index';
import { buildTruthSocialStatus } from './statuses';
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

    // Enable image-only post filter: hides imageOnly, keeps imageWithText and cleanTextQuotingImage.
    session.options.set('ts_posts_hide_image_only', true);
    expect(imageOnly.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(imageWithText.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(cleanTextQuotingImage.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Enable hide-all-images filter: hides imageWithText too, still keeps cleanTextQuotingImage.
    session.options.set('ts_posts_hide_with_images', true);
    expect(imageWithText.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(cleanTextQuotingImage.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Enable emoji-only and emoji-spam (> 3) filters: hides emojiOnly and emojiSpam,
    // while ignoring the 6 emojis inside cleanTextQuotingImage's author display name!
    session.options.set('ts_posts_hide_emoji_only', true);
    session.options.set('ts_posts_hide_emoji_spam', true);
    expect(emojiOnly.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(emojiSpam.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(cleanTextQuotingImage.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Raising threshold to 4 reveals emojiSpam (which has exactly 4 emojis).
    session.options.set('ts_posts_emoji_spam_max', 4);
    expect(emojiSpam.hasAttribute(HIDDEN_ATTR)).toBe(false);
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

    session.options.set('ts_replies_hide_image_only', true);
    session.options.set('ts_replies_hide_emoji_only', true);
    session.options.set('ts_replies_hide_emoji_spam', true);
    session.options.set('ts_replies_min_words', 3);
    session.options.set('ts_replies_highlight_op', true);
    session.options.set('ts_replies_default_sort', 'newest');

    // Focal post at index 0 is never touched by filters.
    expect(focalPost.hasAttribute(HIDDEN_ATTR)).toBe(false);
    // Meme reply (only @mention + image), emoji-only, emoji-spam (>3), and 1-word "THIS!" are collapsed.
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

    // Inline thread filter bar shows live count and Reveal All temporarily restores replies.
    const bar = main.querySelector<HTMLElement>('.fs-ts-reply-bar');
    expect(bar?.textContent).toContain('Filtered 4 replies');
    const revealBtn = Array.from(bar?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent === 'Reveal all',
    );
    expect(revealBtn).toBeDefined();
    revealBtn?.click();
    expect(memeReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(emojiSpamReply.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Clicking "Text only" pill enables ts_replies_hide_with_images and hides imageWithCommentReply too.
    const textOnlyBtn = Array.from(bar?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent === 'Text only',
    );
    textOnlyBtn?.click();
    expect(session.options.get('ts_replies_hide_with_images')).toBe(true);
    expect(imageWithCommentReply.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(opReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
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
    session.options.set('ts_posts_hide_emoji_spam', true);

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

  it('compiles polarity-aware shadcn, Tailwind v4 gray ladder, and em-emoji-picker theme CSS', () => {
    const resolved = resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'))!;
    const css = compileHostThemeCss(resolved, truthSocialThemeMapping);
    expect(css).toContain('--background:');
    expect(css).toContain('--primary:');
    expect(css).toContain('html.dark');
    expect(css).toContain('html:not(.dark)');
    expect(css).toContain('em-emoji-picker');
    expect(css).toContain('--rgb-background:');
    expect(truthSocialSite.id).toBe('truthsocial');
  });
});
