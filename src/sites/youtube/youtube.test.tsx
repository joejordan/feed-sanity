import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Filter } from '../../core/filter-types';
import type { Badge, Platform } from '../../core/platform';
import { CUSTOM_FILTERS_KEY, newAction, newCondition, newFilter } from '../../core/filter-types';
import { startSite } from '../../core/site';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import { enforceStrictTrustedTypes, inMemoryStore } from '../../core/testing';
import { applyThemePreset, DEFAULT_THEME_DOCUMENT } from '../../core/theming';
import { setUserThemeCss } from '../../ui/mount';
import { youtubeSite } from '.';
import { YT_COMMENT_SHIELD_KEYS } from './content-shields';
import {
  countChatMessageEmojis,
  countChatMessageWords,
  countUnicodeEmojis,
  isEmojiOnlyChatMessage,
  isEmojiOnlyText,
  normalizeEmojiSpamMax,
} from './features/live-chat';
import { startYouTubePageWorld } from './page-world';

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 40));
}

function mountChatFrame(): Document {
  const chatHost = document.createElement('ytd-live-chat-frame');
  chatHost.id = 'chat';
  const iframe = document.createElement('iframe');
  iframe.id = 'chatframe';
  const chatDoc = document.implementation.createHTMLDocument('chat');
  Object.defineProperty(iframe, 'contentDocument', { value: chatDoc, configurable: true });
  chatHost.append(iframe);
  document.body.append(chatHost);
  return chatDoc;
}

function makeChatRow(
  chatDoc: Document,
  author: string,
  buildMessage?: (msg: HTMLSpanElement) => void,
): HTMLElement {
  const row = chatDoc.createElement('yt-live-chat-text-message-renderer');
  const authorEl = chatDoc.createElement('span');
  authorEl.id = 'author-name';
  authorEl.textContent = author;
  row.append(authorEl);
  if (buildMessage) {
    const msg = chatDoc.createElement('span');
    msg.id = 'message';
    buildMessage(msg);
    row.append(msg);
  }
  return row;
}

function makeChatEmote(chatDoc: Document, alt: string): HTMLImageElement {
  const img = chatDoc.createElement('img');
  img.className = 'emoji';
  img.setAttribute('alt', alt);
  return img;
}

async function setYouTubeOptions(
  platform: Platform,
  value: Record<string, unknown>,
): Promise<void> {
  await platform.store.set('v2/youtube/anonymous/options', value);
  await flush();
}

function makeRichCard(opts: {
  id: string;
  title: string;
  channel: string;
  isAd?: boolean;
  isMix?: boolean;
  isWatched?: boolean;
}): HTMLElement {
  const item = document.createElement('ytd-rich-item-renderer');
  if (opts.isAd) {
    const adSlot = document.createElement('ytd-ad-slot-renderer');
    const badge = document.createElement('ad-badge-view-model');
    badge.textContent = 'Sponsored';
    adSlot.append(badge);
    item.append(adSlot);
    return item;
  }
  const lockup = document.createElement('yt-lockup-view-model');
  const link = document.createElement('a');
  link.href = opts.isMix
    ? `https://www.youtube.com/watch?v=${opts.id}&list=RD${opts.id}`
    : `https://www.youtube.com/watch?v=${opts.id}`;
  const heading = document.createElement('h3');
  heading.textContent = opts.title;
  const meta = document.createElement('yt-content-metadata-view-model');
  const row = document.createElement('div');
  row.className = 'yt-content-metadata-view-model__metadata-row';
  row.textContent = opts.channel;
  meta.append(row);
  if (opts.isWatched) {
    const bar = document.createElement('yt-thumbnail-overlay-progress-bar-view-model');
    lockup.append(bar);
  }
  lockup.append(link, heading, meta);
  item.append(lockup);
  return item;
}

describe('youtubeSite adapter (Polymer/ViewModel, strict Trusted Types, Watch QoL, iframe Live Chat)', () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    document.body.replaceChildren();
    document.head.replaceChildren();
    setUserThemeCss('');
    globalThis.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    for (const stop of cleanups.splice(0).reverse()) {
      stop();
    }
    setUserThemeCss('');
    document.body.replaceChildren();
    document.head.replaceChildren();
    vi.restoreAllMocks();
  });

  const makePlatform = (
    initialStore: Record<string, unknown>,
  ): { readonly platform: Platform; readonly badges: Badge[] } => {
    const store = inMemoryStore(initialStore);
    const badges: Badge[] = [];
    let pwHandle: ReturnType<typeof startYouTubePageWorld> | undefined;
    const platform: Platform = {
      store,
      build: 'test',
      onOpenOptions: () => undefined,
      setBadge: (badge) => badges.push(badge),
      installPageWorld: async () => {
        if (!pwHandle) {
          pwHandle = startYouTubePageWorld(globalThis, document, { startActive: true });
          cleanups.push(() => pwHandle?.dispose());
        }
      },
    };
    return { platform, badges };
  };

  it('filters ads, Mixes, watched videos, and custom rules under strict Trusted Types and refreshes across [hidden] SPA swaps', async () => {
    const browse = document.createElement('ytd-browse');
    browse.setAttribute('page-subtype', 'home');
    const adCard = makeRichCard({ id: 'ad1', title: 'Buy Stuff', channel: 'Brand', isAd: true });
    const mixCard = makeRichCard({
      id: 'mix1',
      title: 'Mix - Beats',
      channel: 'Auto',
      isMix: true,
    });
    const watchedCard = makeRichCard({
      id: 'w1',
      title: 'Already Seen Video',
      channel: 'Creator A',
      isWatched: true,
    });
    const keptCard = makeRichCard({
      id: 'k1',
      title: 'Spoiler Talk',
      channel: 'Favorite Creator',
    });
    const mutedCard = makeRichCard({
      id: 'm1',
      title: 'Spoiler Talk',
      channel: 'Random Creator',
    });
    browse.append(adCard, mixCard, watchedCard, keptCard, mutedCard);

    // Second cached container initially hidden (simulating cached YouTube SPA view)
    const search = document.createElement('ytd-search');
    search.setAttribute('hidden', '');
    const cachedSearchAd = document.createElement('ytd-ad-slot-renderer');
    search.append(cachedSearchAd);

    document.body.append(browse, search);

    cleanups.push(enforceStrictTrustedTypes());

    const keepRule: Filter = newFilter({
      name: 'Keep Favorite',
      conditions: [{ ...newCondition('channel'), values: ['Favorite Creator'] }],
      actions: [newAction('keep')],
      stopAfter: true,
    });

    const { platform, badges } = makePlatform({
      'v2/youtube/anonymous/options': {
        yt_hide_sponsored: true,
        yt_hide_suggested: true,
        yt_hide_watched: true,
        yt_keywords: 'spoiler',
      },
      [`v2/youtube/anonymous/${CUSTOM_FILTERS_KEY}`]: [keepRule],
    });

    const failed = await startSite(youtubeSite, platform);
    await flush();

    expect(failed).toEqual([]);
    expect(adCard.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(mixCard.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(watchedCard.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(mutedCard.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(keptCard.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(badges.at(-1)?.count).toBe(4);

    // Simulate SPA navigation: Home gets `[hidden]` and cached Search reveals!
    browse.setAttribute('hidden', '');
    search.removeAttribute('hidden');
    await flush();
    expect(cachedSearchAd.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(badges.at(-1)?.count).toBe(1);
  });

  it('hides AI Ask without hiding Save, auto-mutes/dims ads, and handles speed/autoplay/theater/quality across reused Watch <video>', async () => {
    globalThis.history.replaceState({}, '', '/watch?v=testVideo123');
    const flexy = document.createElement('ytd-watch-flexy');
    const player = document.createElement('div');
    player.id = 'movie_player';
    player.className = 'html5-video-player ytp-live';
    const setQuality = vi.fn();
    Object.assign(player, { setPlaybackQualityRange: setQuality });

    // Live-edge DVR badge carries `disabled="true"`!
    const liveBadge = document.createElement('button');
    liveBadge.className = 'ytp-live-badge';
    liveBadge.setAttribute('disabled', 'true');

    const autonavBtn = document.createElement('button');
    autonavBtn.className = 'ytp-autonav-toggle-button';
    autonavBtn.setAttribute('aria-checked', 'true');
    const autonavClick = vi.fn(() => autonavBtn.setAttribute('aria-checked', 'false'));
    autonavBtn.addEventListener('click', autonavClick);

    const sizeBtn = document.createElement('button');
    sizeBtn.className = 'ytp-size-button';
    const sizeClick = vi.fn(() => flexy.setAttribute('theater', ''));
    sizeBtn.addEventListener('click', sizeClick);

    const video = document.createElement('video');
    video.className = 'video-stream html5-main-video';
    video.muted = false;
    video.playbackRate = 1;
    Object.defineProperty(video, 'duration', { value: 50_390, configurable: true });
    player.append(video, liveBadge, autonavBtn, sizeBtn);

    const watchMeta = document.createElement('ytd-watch-metadata');
    const flexBtns = document.createElement('div');
    flexBtns.id = 'flexible-item-buttons';
    const askWrap = document.createElement('yt-button-view-model');
    const askBtn = document.createElement('button');
    askBtn.setAttribute('aria-label', 'Ask');
    askBtn.textContent = 'Ask';
    askWrap.append(askBtn);
    const saveWrap = document.createElement('yt-button-view-model');
    const saveBtn = document.createElement('button');
    saveBtn.setAttribute('aria-label', 'Save to playlist');
    saveBtn.textContent = 'Save';
    saveWrap.append(saveBtn);
    flexBtns.append(askWrap, saveWrap);
    watchMeta.append(flexBtns);

    flexy.append(player, watchMeta);
    document.body.append(flexy);

    cleanups.push(enforceStrictTrustedTypes());

    const { platform } = makePlatform({
      'v2/youtube/anonymous/options': {
        yt_hide_ai_ask: true,
        yt_ad_auto_mute: true,
        yt_disable_autoplay: true,
        yt_default_theater: true,
        yt_preferred_speed: '2.5',
        yt_preferred_quality: 'hd1080',
      },
    });

    const failed = await startSite(youtubeSite, platform);
    await flush();

    expect(failed).toEqual([]);
    expect(askWrap.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(saveWrap.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(autonavClick).toHaveBeenCalledTimes(1);
    expect(sizeClick).toHaveBeenCalledTimes(1);
    expect(setQuality).toHaveBeenCalledWith('hd1080', 'hd1080');

    // Live-edge DVR stream (finite duration 50390 + ytp-live + disabled live badge) must NOT be sped up!
    expect(video.playbackRate).toBe(1);

    // Reusing the SAME `<video>` on SPA transition from Live -> VOD applies custom 2.5x speed!
    player.classList.remove('ytp-live');
    video.dispatchEvent(new Event('loadedmetadata'));
    await flush();
    expect(video.playbackRate).toBe(2.5);

    // Simulate pre-roll ad starting via class mutation
    player.classList.add('ad-showing', 'ad-interrupting');
    await flush();
    expect(video.muted).toBe(true);
    expect(player.hasAttribute('data-fs-yt-ad-active')).toBe(true);

    // Simulate ad ending (`ad-created` lingers, `ad-showing` & `ad-interrupting` drop)
    player.classList.remove('ad-showing', 'ad-interrupting');
    player.classList.add('ad-created');
    await flush();
    expect(video.muted).toBe(false);
    expect(player.hasAttribute('data-fs-yt-ad-active')).toBe(false);
  });

  it('defaults Home to Subscriptions via guide click and auto-skips Shorts ads cleanly', async () => {
    const miniGuide = document.createElement('ytd-mini-guide-entry-renderer');
    const subsLink = document.createElement('a');
    subsLink.setAttribute('href', '/feed/subscriptions');
    const subsClick = vi.fn((e: Event) => e.preventDefault());
    subsLink.addEventListener('click', subsClick);
    miniGuide.append(subsLink);
    document.body.append(miniGuide);

    const { platform } = makePlatform({
      'v2/youtube/anonymous/options': {
        yt_default_subscriptions: true,
        yt_skip_shorts_ads: true,
      },
    });

    const failed = await startSite(youtubeSite, platform);
    await flush();
    expect(failed).toEqual([]);
    expect(subsClick).toHaveBeenCalledTimes(1);

    // Navigate to Shorts and mount an ad inside `#ads-overlay`
    globalThis.history.pushState({}, '', '/shorts/abc123XYZ99');
    const shorts = document.createElement('ytd-shorts');
    const nextWrap = document.createElement('div');
    nextWrap.id = 'navigation-button-down';
    const nextBtn = document.createElement('button');
    const nextClick = vi.fn();
    nextBtn.addEventListener('click', nextClick);
    nextWrap.append(nextBtn);
    const adsOverlay = document.createElement('div');
    adsOverlay.id = 'ads-overlay';
    shorts.append(nextWrap, adsOverlay);
    document.body.append(shorts);
    await flush();
    expect(nextClick).not.toHaveBeenCalled();

    const adSlot = document.createElement('ytd-ad-slot-renderer');
    adsOverlay.append(adSlot);
    await flush();
    expect(nextClick).toHaveBeenCalledTimes(1);
  });

  it('filters Live Chat inside same-origin iframe#chatframe (#items only) and mirrors theme CSS into it', async () => {
    const chatDoc = mountChatFrame();

    const banner = chatDoc.createElement('yt-live-chat-banner-manager');
    const pinnedCopy = chatDoc.createElement('yt-live-chat-text-message-renderer');
    pinnedCopy.textContent = 'Pinned spam notice';
    banner.append(pinnedCopy);

    const items = chatDoc.createElement('div');
    items.id = 'items';
    const spamRow = chatDoc.createElement('yt-live-chat-text-message-renderer');
    spamRow.textContent = 'Buy spam tokens now';
    const normalRow = chatDoc.createElement('yt-live-chat-text-message-renderer');
    normalRow.textContent = 'Hello everyone!';
    items.append(spamRow, normalRow);
    chatDoc.body.append(banner, items);

    cleanups.push(enforceStrictTrustedTypes());

    const { platform } = makePlatform({
      'v2/youtube/anonymous/options': {
        yt_hide_chat_paid: true,
        yt_chat_keywords: 'spam',
      },
      'v2/youtube/anonymous/theme': applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'),
    });

    const failed = await startSite(youtubeSite, platform);
    await flush();

    expect(failed).toEqual([]);
    // `#items` spam row is hidden, normal row stays visible, pinned banner copy outside `#items` is untouched!
    expect(spamRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(normalRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(pinnedCopy.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Paid chat hide stylesheet (including Super Stickers & memberships) and theme stylesheet both mirrored into iframe#chatframe
    const paidCss = chatDoc.querySelector('#feed_sanity_yt_hide_chat_paid')?.textContent ?? '';
    expect(paidCss).toContain('yt-live-chat-paid-message-renderer');
    expect(paidCss).toContain('yt-live-chat-paid-sticker-renderer');
    expect(paidCss).toContain('yt-live-chat-membership-item-renderer');
    expect(paidCss).toContain('yt-live-chat-donation-announcement-renderer');
    await vi.waitFor(() =>
      expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain(
        '--yt-sys-color-baseline--base-background',
      ),
    );
    await vi.waitFor(() =>
      expect(chatDoc.querySelector('#feed_sanity_user_theme')?.textContent).toContain(
        '--yt-sys-color-baseline--base-background',
      ),
    );
  });

  it('keeps Watch sidebar recommendations and comments visible by default and hides each only when its toggle is enabled', async () => {
    globalThis.history.replaceState({}, '', '/watch?v=watchDefault1');
    const flexy = document.createElement('ytd-watch-flexy');
    const related = document.createElement('div');
    related.id = 'related';
    const recLockup = document.createElement('yt-lockup-view-model');
    const recLink = document.createElement('a');
    recLink.href = '/watch?v=nextVid12345';
    recLockup.append(recLink);
    related.append(recLockup);

    const comments = document.createElement('ytd-comments');
    comments.id = 'comments';
    comments.textContent = 'Viewer comments';

    flexy.append(related, comments);
    document.body.append(flexy);

    const { platform } = makePlatform({});
    const failed = await startSite(youtubeSite, platform);
    await flush();

    expect(failed).toEqual([]);
    // With default settings, neither `#related` nor `ytd-comments#comments` is hidden.
    expect(document.querySelector('#feed_sanity_clutter_yt_hide_related')).toBeNull();
    expect(document.querySelector('#feed_sanity_clutter_yt_hide_comments')).toBeNull();
    expect(recLockup.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Enabling each option injects only its own scoped hide rule; turning it back off removes it.
    await platform.store.set('v2/youtube/anonymous/options', { yt_hide_related: true });
    await flush();
    expect(document.querySelector('#feed_sanity_clutter_yt_hide_related')?.textContent).toContain(
      'ytd-watch-flexy #related',
    );
    expect(document.querySelector('#feed_sanity_clutter_yt_hide_comments')).toBeNull();

    await platform.store.set('v2/youtube/anonymous/options', {
      yt_hide_related: true,
      yt_hide_comments: true,
    });
    await flush();
    expect(document.querySelector('#feed_sanity_clutter_yt_hide_comments')?.textContent).toContain(
      'ytd-watch-flexy ytd-comments#comments',
    );

    await platform.store.set('v2/youtube/anonymous/options', {
      yt_hide_related: false,
      yt_hide_comments: false,
    });
    await flush();
    expect(document.querySelector('#feed_sanity_clutter_yt_hide_related')).toBeNull();
    expect(document.querySelector('#feed_sanity_clutter_yt_hide_comments')).toBeNull();
  });

  it('classifies Unicode and YouTube <img> emoji-only Live Chat messages accurately and toggles live in iframe#chatframe', async () => {
    // Pure Unicode emoji sequences (modifiers, ZWJ, minimally-qualified ZWJ, flags, keycaps, tags, VS16)
    expect(isEmojiOnlyText('🔥')).toBe(true);
    expect(isEmojiOnlyText('😂😂  👍🏽  ❤️‍🔥')).toBe(true);
    expect(isEmojiOnlyText('👨‍👩‍👧‍👦 🇺🇸 1️⃣ #️⃣ 🏴󠁧󠁢󠁥󠁮󠁧󠁿')).toBe(true);
    expect(isEmojiOnlyText('©️ ®️ ™️ ⁉️')).toBe(true);
    expect(
      isEmojiOnlyText('\u{1F937}\u200D\u2642 \u2764\u200D\u{1F525} \u{1F3F4}\u200D\u2620'),
    ).toBe(true);

    // Text-default symbols without VS16, explicit VS15 text selector, unpaired regional indicators,
    // ASCII digits/symbols, punctuation, non-Latin scripts, and empty strings must NOT be hidden.
    expect(isEmojiOnlyText('')).toBe(false);
    expect(isEmojiOnlyText('   \u200B  ')).toBe(false);
    expect(isEmojiOnlyText('©')).toBe(false);
    expect(isEmojiOnlyText('®')).toBe(false);
    expect(isEmojiOnlyText('™')).toBe(false);
    expect(isEmojiOnlyText('⁉')).toBe(false);
    expect(isEmojiOnlyText('♂')).toBe(false);
    expect(isEmojiOnlyText('♀')).toBe(false);
    expect(isEmojiOnlyText('🔥\uFE0E')).toBe(false);
    expect(isEmojiOnlyText('©\uFE0E')).toBe(false);
    expect(isEmojiOnlyText('🇺')).toBe(false);
    expect(isEmojiOnlyText('🇺🇸🇺')).toBe(false);
    expect(isEmojiOnlyText('!!!')).toBe(false);
    expect(isEmojiOnlyText('???')).toBe(false);
    expect(isEmojiOnlyText('12345')).toBe(false);
    expect(isEmojiOnlyText('#1')).toBe(false);
    expect(isEmojiOnlyText('***')).toBe(false);
    expect(isEmojiOnlyText('🔥 Great stream!')).toBe(false);
    expect(isEmojiOnlyText('🔥?')).toBe(false);
    expect(isEmojiOnlyText('草')).toBe(false);
    expect(isEmojiOnlyText('ㅋㅋㅋ')).toBe(false);

    const chatDoc = mountChatFrame();
    const createRow = (author: string, buildMessage?: (msg: HTMLSpanElement) => void) =>
      makeChatRow(chatDoc, author, buildMessage);

    // Exercise `isEmojiImage` fallback paths (without `.emoji` class) and mixed emoji + non-emoji images.
    const dataIdEmoteRow = createRow('U1', (msg) => {
      const img = chatDoc.createElement('img');
      img.setAttribute('data-emoji-id', 'UC_custom_1');
      msg.append(img);
    });
    const altShortcodeRow = createRow('U2', (msg) => {
      const img = chatDoc.createElement('img');
      img.setAttribute('alt', ':wave:');
      msg.append(img);
    });
    const tooltipEmojiRow = createRow('U3', (msg) => {
      const img = chatDoc.createElement('img');
      img.setAttribute('shared-tooltip-text', '🔥');
      msg.append(img);
    });
    const mixedEmojiAndNonEmojiImgRow = createRow('U4', (msg) => {
      const emote = makeChatEmote(chatDoc, '🔥');
      const photo = chatDoc.createElement('img');
      photo.setAttribute('alt', 'Thumbnail');
      msg.append(emote, photo);
    });
    expect(isEmojiOnlyChatMessage(dataIdEmoteRow)).toBe(true);
    expect(isEmojiOnlyChatMessage(altShortcodeRow)).toBe(true);
    expect(isEmojiOnlyChatMessage(tooltipEmojiRow)).toBe(true);
    expect(isEmojiOnlyChatMessage(mixedEmojiAndNonEmojiImgRow)).toBe(false);

    const banner = chatDoc.createElement('yt-live-chat-banner-manager');
    const pinnedEmoji = createRow('Streamer', (msg) => {
      msg.textContent = '🎉🎉🎉';
    });
    banner.append(pinnedEmoji);

    const items = chatDoc.createElement('div');
    items.id = 'items';

    const unicodeEmojiRow = createRow('Alice', (msg) => {
      msg.textContent = '🔥🔥 😂👍🏽';
    });
    const imgEmoteRow = createRow('Bob', (msg) => {
      const img = chatDoc.createElement('img');
      img.className = 'emoji yt-formatted-string';
      img.setAttribute('alt', ':pog:');
      img.setAttribute('shared-tooltip-text', ':pog:');
      msg.append(img);
    });
    const mixedImgTextRow = createRow('Carol', (msg) => {
      msg.append(makeChatEmote(chatDoc, '🔥'), chatDoc.createTextNode(' Let us go!'));
    });
    const numbersRow = createRow('Dave', (msg) => {
      msg.textContent = '12345';
    });
    const emptyMessageRow = createRow('Eve', (msg) => {
      msg.textContent = '   ';
    });
    const nonEmojiImgRow = createRow('Frank', (msg) => {
      const img = chatDoc.createElement('img');
      img.setAttribute('alt', 'Screenshot');
      img.setAttribute('shared-tooltip-text', 'Member (1 year)');
      msg.append(img);
    });
    const keywordRow = createRow('Spammer', (msg) => {
      msg.textContent = 'Free spam coins';
    });
    // Polymer row inserted before `#message` is stamped.
    const lateHydratedRow = createRow('Grace');
    // Polymer row with an empty `#message` that later hydrates via Text node and recycles to plain text.
    const recycledRow = createRow('Heidi', () => {
      // Starts empty.
    });

    expect(isEmojiOnlyChatMessage(unicodeEmojiRow)).toBe(true);
    expect(isEmojiOnlyChatMessage(imgEmoteRow)).toBe(true);
    expect(isEmojiOnlyChatMessage(mixedImgTextRow)).toBe(false);
    expect(isEmojiOnlyChatMessage(numbersRow)).toBe(false);
    expect(isEmojiOnlyChatMessage(emptyMessageRow)).toBe(false);
    expect(isEmojiOnlyChatMessage(nonEmojiImgRow)).toBe(false);
    expect(isEmojiOnlyChatMessage(lateHydratedRow)).toBe(false);
    expect(isEmojiOnlyChatMessage(recycledRow)).toBe(false);

    items.append(
      unicodeEmojiRow,
      imgEmoteRow,
      mixedImgTextRow,
      numbersRow,
      emptyMessageRow,
      nonEmojiImgRow,
      keywordRow,
      lateHydratedRow,
      recycledRow,
    );
    chatDoc.body.append(banner, items);

    // Start with both message filters OFF: nothing is hidden until enabled live.
    const { platform } = makePlatform({});

    const failed = await startSite(youtubeSite, platform);
    await flush();

    expect(failed).toEqual([]);
    expect(unicodeEmojiRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(imgEmoteRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(keywordRow.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Enabling `yt_hide_chat_emoji_only` + `yt_chat_keywords` live hides matching rows immediately.
    await setYouTubeOptions(platform, {
      yt_hide_chat_emoji_only: true,
      yt_chat_keywords: 'spam',
    });

    expect(unicodeEmojiRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(imgEmoteRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(keywordRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(mixedImgTextRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(numbersRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(emptyMessageRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(nonEmojiImgRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(lateHydratedRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(recycledRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(pinnedEmoji.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Dynamically appended emoji-only row hides automatically, and removing it cleans up cleanly.
    const dynamicRow = createRow('Ivan', (msg) => {
      msg.textContent = '💯';
    });
    items.append(dynamicRow);
    await flush();
    expect(dynamicRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    dynamicRow.remove();
    await flush();

    // Late Polymer hydration of `#message` with an emoji `<img>` automatically hides the row.
    const lateMsg = chatDoc.createElement('span');
    lateMsg.id = 'message';
    lateMsg.append(makeChatEmote(chatDoc, '💀'));
    lateHydratedRow.append(lateMsg);
    await flush();
    expect(lateHydratedRow.getAttribute(HIDDEN_ATTR)).toBe('none');

    // Late Text-node hydration of an empty `#message` hides the row, and Polymer row recycling
    // back to plain text automatically reveals it again.
    const recycledMsg = recycledRow.querySelector('#message')!;
    recycledMsg.append(chatDoc.createTextNode('🔥🔥'));
    await flush();
    expect(recycledRow.getAttribute(HIDDEN_ATTR)).toBe('none');

    recycledMsg.textContent = 'Hello everyone!';
    await flush();
    expect(recycledRow.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Mount-before-unmount `#items` swap (e.g. "Top chat" <-> "Live chat"): hydrating a row
    // inside the newly mounted `#items` after the old `#items` unmounts still hides it cleanly.
    const swappedItems = chatDoc.createElement('div');
    swappedItems.id = 'items';
    const swappedRow = createRow('Judy', () => {
      // Starts empty.
    });
    swappedItems.append(swappedRow);
    chatDoc.body.append(swappedItems);
    items.remove();
    await flush();
    swappedRow.querySelector('#message')!.append(chatDoc.createTextNode('🎉'));
    await flush();
    expect(swappedRow.getAttribute(HIDDEN_ATTR)).toBe('none');

    // Disabling `yt_hide_chat_emoji_only` reveals emoji-only rows while keeping keyword-muted rows hidden.
    await setYouTubeOptions(platform, {
      yt_hide_chat_emoji_only: false,
      yt_chat_keywords: 'spam',
    });
    expect(swappedRow.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Clearing keywords too disposes the chat filter scope cleanly.
    await setYouTubeOptions(platform, {
      yt_hide_chat_emoji_only: false,
      yt_chat_keywords: '',
    });
    expect(swappedRow.getAttribute(HIDDEN_ATTR)).toBeNull();
  });

  it('filters YouTube Live Chat comments exceeding the emoji spam threshold (default 3)', async () => {
    expect(normalizeEmojiSpamMax(3)).toBe(3);
    expect(normalizeEmojiSpamMax(0)).toBe(0);
    expect(normalizeEmojiSpamMax(-4)).toBe(0);
    expect(normalizeEmojiSpamMax(3.9)).toBe(3);
    expect(normalizeEmojiSpamMax(Number.NaN)).toBe(3);
    expect(normalizeEmojiSpamMax(Number.POSITIVE_INFINITY)).toBe(3);

    expect(countUnicodeEmojis('')).toBe(0);
    expect(countUnicodeEmojis('hello 123 #1 ***')).toBe(0);
    expect(countUnicodeEmojis('©®™⁉♂♀ \u2764\uFE0E \u26A1\uFE0E')).toBe(0);
    expect(countUnicodeEmojis('👨‍👩‍👧‍👦')).toBe(1);
    expect(countUnicodeEmojis('🤷‍♂')).toBe(1);
    expect(countUnicodeEmojis('❤‍🔥')).toBe(1);
    expect(countUnicodeEmojis('👍🏽')).toBe(1);
    expect(countUnicodeEmojis('🏴󠁧󠁢󠁥󠁮󠁧󠁿')).toBe(1);
    expect(countUnicodeEmojis('🇺🇸🇯🇵🇺')).toBe(2);
    expect(countUnicodeEmojis('W stream 🔥🔥 😂👍🏽')).toBe(4);
    expect(countUnicodeEmojis('1️⃣2️⃣3️⃣4️⃣')).toBe(4);

    const chatDoc = mountChatFrame();
    const createRow = (author: string, buildMessage?: (msg: HTMLSpanElement) => void) =>
      makeChatRow(chatDoc, author, buildMessage);
    const makeEmote = (alt: string) => makeChatEmote(chatDoc, alt);

    const banner = chatDoc.createElement('yt-live-chat-banner-manager');
    const pinnedSpam = createRow('Streamer', (msg) => {
      msg.textContent = 'Pinned hype 🔥🔥🔥🔥🔥';
    });
    banner.append(pinnedSpam);

    const items = chatDoc.createElement('div');
    items.id = 'items';

    const unicodeSpamRow = createRow('Spammer1', (msg) => {
      msg.textContent = 'W stream 🔥🔥🔥🔥';
    });
    const combinedSpamRow = createRow('Spammer2', (msg) => {
      msg.append(
        chatDoc.createTextNode('Let us go 🔥🔥 '),
        makeEmote(':pog:'),
        makeEmote(':hype:'),
      );
    });
    const emoteWallRow = createRow('Spammer3', (msg) => {
      msg.append(
        makeEmote(':a:'),
        makeEmote(':b:'),
        makeEmote(':c:'),
        makeEmote(':d:'),
        chatDoc.createTextNode(' wow'),
      );
    });
    const atLimitRow = createRow('Viewer1', (msg) => {
      msg.textContent = 'Nice 🔥🔥🔥';
    });
    const zwjAtLimitRow = createRow('Viewer2', (msg) => {
      msg.textContent = 'Family 👨‍👩‍👧‍👦🔥🔥';
    });
    const authorEmojiRow = createRow('🔥😂💯🎉👍', (msg) => {
      const photo = chatDoc.createElement('img');
      photo.setAttribute('alt', 'Thumbnail');
      msg.append(photo, chatDoc.createTextNode(' Only two 🔥🔥'));
    });
    const oneEmojiRow = createRow('Viewer3', (msg) => {
      msg.textContent = 'GG 🔥';
    });
    const plainTextRow = createRow('Viewer4', (msg) => {
      msg.textContent = 'Great commentary today';
    });
    const unhydratedRow = createRow('Viewer5');
    const lateSpamRow = createRow('Viewer6', (msg) => {
      msg.textContent = 'Wait for it 🔥🔥';
    });

    expect(countChatMessageEmojis(unicodeSpamRow)).toBe(4);
    expect(countChatMessageEmojis(combinedSpamRow)).toBe(4);
    expect(countChatMessageEmojis(emoteWallRow)).toBe(4);
    expect(countChatMessageEmojis(atLimitRow)).toBe(3);
    expect(countChatMessageEmojis(zwjAtLimitRow)).toBe(3);
    expect(countChatMessageEmojis(authorEmojiRow)).toBe(2);
    expect(countChatMessageEmojis(unhydratedRow)).toBe(0);

    items.append(
      unicodeSpamRow,
      combinedSpamRow,
      emoteWallRow,
      atLimitRow,
      zwjAtLimitRow,
      authorEmojiRow,
      oneEmojiRow,
      plainTextRow,
      unhydratedRow,
      lateSpamRow,
    );
    chatDoc.body.append(banner, items);

    // Off by default: nothing is hidden.
    const { platform } = makePlatform({});
    const failed = await startSite(youtubeSite, platform);
    await flush();
    expect(failed).toEqual([]);
    expect(unicodeSpamRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(combinedSpamRow.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Enabling `yt_hide_chat_emoji_spam` with default max (3) hides 4+ emoji comments only.
    await setYouTubeOptions(platform, {
      yt_hide_chat_emoji_spam: true,
    });

    expect(unicodeSpamRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(combinedSpamRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(emoteWallRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(atLimitRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(zwjAtLimitRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(authorEmojiRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(oneEmojiRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(plainTextRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(lateSpamRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(pinnedSpam.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Late hydration pushing a comment from 2 to 4 emojis hides it immediately.
    lateSpamRow.querySelector('#message')!.append(makeEmote(':a:'), makeEmote(':b:'));
    await flush();
    expect(lateSpamRow.getAttribute(HIDDEN_ATTR)).toBe('none');

    // Lowering max to 2 hides the 3-emoji comments live.
    await setYouTubeOptions(platform, {
      yt_hide_chat_emoji_spam: true,
      yt_chat_emoji_spam_max: 2,
    });
    expect(atLimitRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(zwjAtLimitRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(authorEmojiRow.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Setting max to 0 hides any comment with >= 1 emoji while keeping plain text visible.
    await setYouTubeOptions(platform, {
      yt_hide_chat_emoji_spam: true,
      yt_chat_emoji_spam_max: 0,
    });
    expect(oneEmojiRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(plainTextRow.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Raising max to 5 reveals the 4-emoji comments live.
    await setYouTubeOptions(platform, {
      yt_hide_chat_emoji_spam: true,
      yt_chat_emoji_spam_max: 5,
    });
    expect(unicodeSpamRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(combinedSpamRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(emoteWallRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(atLimitRow.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Enabling BOTH emoji-only and emoji-spam together hides emoji-only (<= max) and spam (> max)
    // while keeping mixed text+emoji (<= max) visible.
    const emojiOnlyShortRow = createRow('Viewer7', (msg) => {
      msg.textContent = '🔥🔥';
    });
    const cjkMixedShortRow = createRow('Viewer8', (msg) => {
      msg.textContent = '草 🔥🔥';
    });
    const cjkMixedSpamRow = createRow('Viewer9', (msg) => {
      msg.textContent = '草 🔥🔥🔥🔥';
    });
    items.append(emojiOnlyShortRow, cjkMixedShortRow, cjkMixedSpamRow);
    await setYouTubeOptions(platform, {
      yt_hide_chat_emoji_only: true,
      yt_hide_chat_emoji_spam: true,
      yt_chat_emoji_spam_max: 3,
    });
    expect(emojiOnlyShortRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(cjkMixedShortRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(cjkMixedSpamRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(unicodeSpamRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(atLimitRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(authorEmojiRow.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Disabling both emoji filters disposes cleanly and keeps everything visible.
    await setYouTubeOptions(platform, {
      yt_hide_chat_emoji_only: false,
      yt_hide_chat_emoji_spam: false,
      yt_chat_emoji_spam_max: 1,
    });
    expect(unicodeSpamRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(atLimitRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(emojiOnlyShortRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(cjkMixedSpamRow.getAttribute(HIDDEN_ATTR)).toBeNull();
  });

  it('pre-hides unchecked Live Chat rows to prevent smooth-scroll jitter and syncs #item-offset height', async () => {
    const chatDoc = mountChatFrame();
    const scroller = chatDoc.createElement('div');
    scroller.id = 'item-scroller';
    const offset = chatDoc.createElement('div');
    offset.id = 'item-offset';
    const items = chatDoc.createElement('div');
    items.id = 'items';
    offset.append(items);
    scroller.append(offset);
    chatDoc.body.append(scroller);

    // Simulate YouTube's layout geometry (`clientHeight` / `scrollHeight` / `scrollTop`).
    let itemsHeight = 400;
    let offsetHeight = 400;
    offset.style.height = '400px';
    Object.defineProperty(items, 'clientHeight', { get: () => itemsHeight, configurable: true });
    Object.defineProperty(offset, 'clientHeight', { get: () => offsetHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(scroller, 'scrollHeight', {
      get: () => offsetHeight,
      configurable: true,
    });
    let scrollTop = 100; // At bottom (`scrollHeight - scrollTop - clientHeight = 0`).
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v;
      },
      configurable: true,
    });

    const initialSpam = makeChatRow(chatDoc, 'Spammer', (msg) => {
      msg.textContent = '🔥🔥🔥🔥';
    });
    items.append(initialSpam);

    const { platform } = makePlatform({});
    const failed = await startSite(youtubeSite, platform);
    await flush();
    expect(failed).toEqual([]);
    expect(chatDoc.querySelector('#feed_sanity_yt_chat_prehide')).toBeNull();

    // Enabling a filter mounts the pre-hide stylesheet and syncs `#item-offset` even when every
    // pre-existing row is hidden (`itemsHeight` drops to 0).
    itemsHeight = 0;
    await setYouTubeOptions(platform, { yt_hide_chat_emoji_only: true });
    const prehideStyle = chatDoc.querySelector('#feed_sanity_yt_chat_prehide');
    expect(prehideStyle?.textContent).toContain(
      '#items yt-live-chat-text-message-renderer:not([data-feed-sanity-chat-checked])',
    );
    expect(prehideStyle?.textContent).toContain('display: none !important');
    expect(initialSpam.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(initialSpam.hasAttribute('data-feed-sanity-chat-checked')).toBe(true);
    expect(offset.style.height).toBe('0px');
    offsetHeight = 0;

    // Newly inserted visible row marks checked, updates `#item-offset`, and pins scrollTop at bottom.
    itemsHeight = 520;
    offsetHeight = 520;
    scrollTop = 220;
    offset.style.height = '468px';
    const visibleRow = makeChatRow(chatDoc, 'Viewer', (msg) => {
      msg.textContent = 'Great stream!';
    });
    items.append(visibleRow);
    await flush();
    expect(visibleRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(visibleRow.hasAttribute('data-feed-sanity-chat-checked')).toBe(true);
    expect(offset.style.height).toBe('520px');
    expect(scrollTop).toBe(520);

    // When scrolled up reading older chat, revealing a new row updates `#item-offset` height
    // without hijacking `scrollTop`.
    scrollTop = 40;
    itemsHeight = 572;
    offsetHeight = 520;
    const secondVisibleRow = makeChatRow(chatDoc, 'Viewer2', (msg) => {
      msg.textContent = 'Nice play!';
    });
    items.append(secondVisibleRow);
    await flush();
    expect(offset.style.height).toBe('572px');
    expect(scrollTop).toBe(40);

    // Late Polymer hydration flipping a visible row to hidden re-syncs `#item-offset`.
    itemsHeight = 532;
    offsetHeight = 572;
    secondVisibleRow.querySelector('#message')!.textContent = '🔥🔥';
    await flush();
    expect(secondVisibleRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(offset.style.height).toBe('532px');

    // Changing filter options while `filterScope` stays active (`reevaluateAll`) re-syncs `#item-offset`.
    itemsHeight = 492;
    offsetHeight = 532;
    await setYouTubeOptions(platform, {
      yt_hide_chat_emoji_only: true,
      yt_chat_keywords: 'great stream',
    });
    expect(visibleRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(offset.style.height).toBe('492px');

    // Collapsed/hidden chat panel (`itemsHeight === 0 && offsetHeight === 0`) preserves `offset.style.height`.
    offset.style.height = '492px';
    itemsHeight = 0;
    offsetHeight = 0;
    await setYouTubeOptions(platform, {
      yt_hide_chat_emoji_only: true,
      yt_chat_keywords: '',
    });
    expect(visibleRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(offset.style.height).toBe('492px');

    // Newly inserted spam row stays hidden from birth (`0px -> 0px`) and does not touch `#item-offset`.
    offset.style.height = '600px';
    offsetHeight = 600;
    itemsHeight = 572;
    const incomingSpam = makeChatRow(chatDoc, 'Spammer2', (msg) => {
      msg.textContent = '🔥🔥';
    });
    items.append(incomingSpam);
    await flush();
    expect(incomingSpam.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(incomingSpam.hasAttribute('data-feed-sanity-chat-checked')).toBe(true);
    expect(offset.style.height).toBe('600px');

    // Removing a row strips `data-feed-sanity-chat-checked` so re-inserted nodes start pre-hidden.
    incomingSpam.remove();
    await flush();
    expect(incomingSpam.hasAttribute('data-feed-sanity-chat-checked')).toBe(false);

    // Disabling all filters removes the pre-hide stylesheet, strips checked attrs, and re-syncs height.
    // First verify the floating Live Chat dock mounted inside the chat iframe with live count,
    // pause `#item-offset` height sync, and CSS-only toggle isolation.
    const chatDock = chatDoc.querySelector('[data-feed-sanity="yt-chat-dock"]');
    expect(chatDock).not.toBeNull();
    chatDock!
      .querySelector<HTMLButtonElement>('[data-feed-sanity="yt-chat-dock-trigger"]')!
      .click();
    const chatPop = chatDoc.querySelector<HTMLDivElement>('#fs-yt-chat-popover')!;
    expect(chatPop.textContent).toContain('emoji');

    itemsHeight = 620;
    chatPop.querySelector<HTMLButtonElement>('[data-feed-sanity="yt-chat-pop-reveal"]')!.click();
    expect(initialSpam.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(chatDoc.querySelector('#feed_sanity_yt_chat_prehide')).toBeNull();
    expect(initialSpam.hasAttribute('data-feed-sanity-chat-checked')).toBe(false);
    expect(offset.style.height).toBe('620px');

    // Toggling CSS-only `yt_hide_chat_paid` while paused must NOT unpause message filters.
    chatPop.querySelector<HTMLButtonElement>('[data-feed-sanity="yt-chat-extra-paid"]')!.click();
    await flush();
    expect(initialSpam.getAttribute(HIDDEN_ATTR)).toBeNull();

    itemsHeight = 580;
    chatPop.querySelector<HTMLButtonElement>('[data-feed-sanity="yt-chat-pop-reveal"]')!.click();
    expect(initialSpam.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(chatDoc.querySelector('#feed_sanity_yt_chat_prehide')).not.toBeNull();
    expect(offset.style.height).toBe('580px');

    itemsHeight = 640;
    await setYouTubeOptions(platform, { yt_hide_chat_emoji_only: false });
    // Message stream & pre-hide CSS tear down and re-sync height, while the dock stays reachable (`Filters · Off`) until disabled.
    expect(chatDoc.querySelector('[data-feed-sanity="yt-chat-dock"]')).not.toBeNull();
    expect(chatDoc.querySelector('#fs-yt-chat-popover')).not.toBeNull();
    expect(chatDoc.querySelector('#feed_sanity_yt_chat_prehide')).toBeNull();
    expect(visibleRow.hasAttribute('data-feed-sanity-chat-checked')).toBe(false);
    expect(initialSpam.hasAttribute('data-feed-sanity-chat-checked')).toBe(false);
    expect(offset.style.height).toBe('640px');

    await setYouTubeOptions(platform, {
      yt_hide_chat_emoji_only: false,
      yt_chat_show_filter_dock: false,
    });
    expect(chatDoc.querySelector('[data-feed-sanity="yt-chat-dock"]')).toBeNull();
    expect(chatDoc.querySelector('#fs-yt-chat-popover')).toBeNull();
  });

  it('applies Truth Social-style Content Shields (emoji limit + minimum written words + presets) in YouTube Live Chat and its floating dock', async () => {
    const chatDoc = mountChatFrame();
    const items = chatDoc.createElement('div');
    items.id = 'items';

    const oneWordRow = makeChatRow(chatDoc, 'Viewer1', (msg) => {
      msg.textContent = 'W';
    });
    const mentionShortRow = makeChatRow(chatDoc, 'Viewer1b', (msg) => {
      msg.textContent = '@kaan_ozdn np';
    });
    const shortEmojiRow = makeChatRow(chatDoc, 'Viewer2', (msg) => {
      msg.append(makeChatEmote(chatDoc, ':pog:'), chatDoc.createTextNode(' nice'));
    });
    const punctOnlyRow = makeChatRow(chatDoc, 'Viewer3', (msg) => {
      msg.textContent = '!!! ???';
    });
    const linkOnlyRow = makeChatRow(chatDoc, 'Viewer4', (msg) => {
      const a = chatDoc.createElement('a');
      a.href = 'https://example.com/clip';
      a.textContent = 'https://example.com/clip';
      msg.append(a);
    });
    const substantiveRow = makeChatRow(chatDoc, 'Viewer5', (msg) => {
      msg.append(
        makeChatEmote(chatDoc, '🔥'),
        chatDoc.createTextNode(' Really great breakdown of the benchmark'),
      );
    });
    const emojiWallRow = makeChatRow(chatDoc, 'Viewer6', (msg) => {
      msg.append(
        chatDoc.createTextNode('This is such a fun stream '),
        makeChatEmote(chatDoc, ':a:'),
        makeChatEmote(chatDoc, ':b:'),
        makeChatEmote(chatDoc, ':c:'),
        makeChatEmote(chatDoc, ':d:'),
      );
    });
    const unhydratedRow = makeChatRow(chatDoc, 'Viewer7');
    const emptyMsgRow = makeChatRow(chatDoc, 'Viewer8', (msg) => {
      msg.textContent = '   ';
    });

    expect(countChatMessageWords(oneWordRow)).toBe(1);
    expect(countChatMessageWords(mentionShortRow)).toBe(1);
    expect(countChatMessageWords(shortEmojiRow)).toBe(1);
    expect(countChatMessageWords(punctOnlyRow)).toBe(0);
    expect(countChatMessageWords(linkOnlyRow)).toBe(0);
    expect(countChatMessageWords(substantiveRow)).toBe(6);
    expect(countChatMessageWords(emojiWallRow)).toBe(6);
    expect(countChatMessageWords(unhydratedRow)).toBe(0);
    expect(countChatMessageWords(emptyMsgRow)).toBe(0);

    items.append(
      oneWordRow,
      mentionShortRow,
      shortEmojiRow,
      punctOnlyRow,
      linkOnlyRow,
      substantiveRow,
      emojiWallRow,
      unhydratedRow,
      emptyMsgRow,
    );
    chatDoc.body.append(items);

    const { platform } = makePlatform({
      'v2/youtube/anonymous/options': {
        yt_chat_emoji_mode: 'limit',
        yt_chat_emoji_spam_max: 3,
        yt_chat_min_words: 2,
      },
    });
    const failed = await startSite(youtubeSite, platform);
    await flush();
    expect(failed).toEqual([]);

    // Messages with < 2 written words or > 3 emojis hide; substantive message & unhydrated/empty Polymer rows stay visible.
    expect(oneWordRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(mentionShortRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(shortEmojiRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(punctOnlyRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(linkOnlyRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(emojiWallRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(substantiveRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(unhydratedRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(emptyMsgRow.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Floating Live Chat dock popover renders capability-scoped shields (Emojis + Max emojis + Min written words) and updates live.
    const dockTrigger = chatDoc.querySelector<HTMLButtonElement>(
      '[data-feed-sanity="yt-chat-dock-trigger"]',
    )!;
    dockTrigger.click();
    const pop = chatDoc.querySelector<HTMLDivElement>('#fs-yt-chat-popover')!;
    expect(pop.hidden).toBe(false);
    expect(pop.textContent).toContain('short');
    expect(pop.textContent).toContain('emoji');
    expect(pop.textContent).toContain('Max emojis');
    expect(pop.textContent).toContain('Min written words');
    expect(pop.textContent).not.toContain('Photos & videos');

    // Raising Max emojis from 3 -> 4 via dock stepper reveals `emojiWallRow` live.
    pop.querySelector<HTMLButtonElement>('button[aria-label="Increase maximum emojis"]')!.click();
    await flush();
    expect(emojiWallRow.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Clicking Anti-Spam preset switches to emoji-only (minWords = 0) and reveals short text rows while hiding emoji-only.
    const emojiOnlyRow = makeChatRow(chatDoc, 'Viewer9', (msg) => {
      msg.textContent = '🔥🔥';
    });
    items.append(emojiOnlyRow);
    await flush();

    const antiSpamRadio = [...pop.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent === 'Anti-Spam',
    )!;
    antiSpamRadio.click();
    await flush();
    expect(oneWordRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(shortEmojiRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(emojiOnlyRow.getAttribute(HIDDEN_ATTR)).toBe('none');
  });

  it('filters YouTube Watch comments with Content Shields, isolates top-level comments from replies, supports Keep rules, mounts bar-and-dock, and yields feed dock on /watch', async () => {
    history.replaceState({}, '', '/watch?v=abc123def45');

    const watch = document.createElement('ytd-watch-flexy');
    const comments = document.createElement('ytd-comments');
    comments.id = 'comments';
    const contents = document.createElement('div');
    contents.id = 'contents';

    const makeThread = (
      id: string,
      author: string,
      buildBody: (body: HTMLElement) => void,
      replyLink?: string,
    ) => {
      const thread = document.createElement('ytd-comment-thread-renderer');
      const comment = document.createElement('ytd-comment-view-model');
      comment.id = 'comment';
      const authorEl = document.createElement('a');
      authorEl.id = 'author-text';
      authorEl.href = `/@${author}`;
      authorEl.textContent = `@${author}`;
      const permalink = document.createElement('a');
      permalink.href = `/watch?v=abc123def45&lc=${id}`;
      const body = document.createElement('span');
      body.id = 'content-text';
      buildBody(body);
      comment.append(authorEl, permalink, body);
      thread.append(comment);
      if (replyLink) {
        const replies = document.createElement('ytd-comment-replies-renderer');
        replies.id = 'replies';
        const replyAnchor = document.createElement('a');
        replyAnchor.href = replyLink;
        replyAnchor.textContent = 'reply spam link';
        replies.append(replyAnchor);
        thread.append(replies);
      }
      return thread;
    };

    // Parent comment is clean, while its nested #replies contains an external link (must NOT leak!).
    const cleanWithReplyLink = makeThread(
      'lc_clean',
      'devviewer',
      (body) => {
        body.textContent = 'Really clear explanation of the memory model.';
      },
      'https://example.com/spam-in-reply',
    );
    // Comment with YouTube redirect external link AND an external `/redirect?q=` spoof attempt.
    const externalRedirect = makeThread('lc_ext', 'spambot', (body) => {
      const a = document.createElement('a');
      a.href = 'https://www.youtube.com/redirect?q=https%3A%2F%2Fexample.com%2Fscam';
      a.textContent = 'Check my profile link';
      body.append('Click here ', a);
    });
    const spoofRedirect = makeThread('lc_spoof', 'phisher', (body) => {
      const a = document.createElement('a');
      a.href = 'https://spam.example/redirect?q=';
      a.textContent = 'Empty q redirect';
      body.append('Open ', a);
    });
    // Custom YouTube emoji-only comment (`img.yt-core-attributed-string__image-element`).
    const customEmojiOnly = makeThread('lc_emoji', 'reactbot', (body) => {
      const img = document.createElement('img');
      img.className = 'yt-core-attributed-string__image-element';
      img.src = 'https://yt3.ggpht.com/emoji.png';
      img.alt = ':custom_fire:';
      body.append(img);
    });
    // Keyword-matched comment vs allowlisted Keep comment.
    const keywordComment = makeThread('lc_kw', 'shill', (body) => {
      body.textContent = 'Free airdrop giveaway in bio';
    });
    const keptComment = makeThread('lc_kept', 'creator', (body) => {
      body.textContent = 'Warning: ignore any airdrop scams in replies!';
    });

    // Include a hidden Watch `#related` ad card so `yt_feed_filters` has `totalCount > 0`,
    // making the "feed dock yields on /watch" assertion non-vacuous.
    const related = document.createElement('div');
    related.id = 'related';
    const relatedAd = document.createElement('ytd-ad-slot-renderer');
    relatedAd.textContent = 'Sponsored sidebar card';
    related.append(relatedAd);

    contents.append(
      cleanWithReplyLink,
      externalRedirect,
      spoofRedirect,
      customEmojiOnly,
      keywordComment,
      keptComment,
    );
    comments.append(contents);
    watch.append(comments, related);
    document.body.append(watch);

    const { platform } = makePlatform({
      'v2/youtube/anonymous/options': {
        yt_hide_sponsored: true,
        [YT_COMMENT_SHIELD_KEYS.linkMode]: 'external',
        [YT_COMMENT_SHIELD_KEYS.emojiMode]: 'emoji-only',
        [YT_COMMENT_SHIELD_KEYS.keywords!]: 'airdrop',
      },
      [`v2/youtube/anonymous/${CUSTOM_FILTERS_KEY}`]: [
        newFilter({
          name: 'Keep creator',
          conditions: [{ ...newCondition(), part: 'channel', values: ['@creator'] }],
          actions: [{ kind: 'keep' }],
        }),
      ],
    });

    const failed = await startSite(youtubeSite, platform);
    expect(failed).toEqual([]);

    // Watch `#related` ad IS hidden by `yt_feed_filters`, yet `yt-feed-dock` yields cleanly on `/watch`
    // while `yt-comment-bar` mounts before `ytd-comments#comments #contents`.
    expect(relatedAd.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(document.querySelector(`[${OWN_ATTR}="yt-feed-dock"]`)).toBeNull();
    const bar = document.querySelector<HTMLElement>(`[${OWN_ATTR}="yt-comment-bar"]`)!;
    expect(bar).not.toBeNull();
    expect(bar.nextElementSibling).toBe(contents);

    expect(cleanWithReplyLink.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(keptComment.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(externalRedirect.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(spoofRedirect.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(customEmojiOnly.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(keywordComment.getAttribute(HIDDEN_ATTR)).toBe('none');

    // "Show all" pauses and "Resume" re-hides synchronously.
    const revealBtn = bar.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="yt-comment-reveal"]`)!;
    revealBtn.click();
    expect(externalRedirect.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(customEmojiOnly.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(revealBtn.textContent).toBe('Resume');

    revealBtn.click();
    expect(externalRedirect.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(customEmojiOnly.getAttribute(HIDDEN_ATTR)).toBe('none');

    // Navigating away to `/` tears down comment filtering and unmounts `yt-comment-bar`.
    history.pushState({}, '', '/');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(() => {
      expect(document.querySelector(`[${OWN_ATTR}="yt-comment-bar"]`)).toBeNull();
      expect(externalRedirect.hasAttribute(HIDDEN_ATTR)).toBe(false);
    });
  });
});
