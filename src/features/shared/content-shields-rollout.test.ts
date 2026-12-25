import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Badge, Platform } from '../../core/platform';
import { CUSTOM_FILTERS_KEY, newCondition, newFilter } from '../../core/filter-types';
import { startSite } from '../../core/site';
import { createSiteSettings } from '../../core/site-settings';
import { HIDDEN_ATTR } from '../../core/surface';
import { inMemoryStore } from '../../core/testing';
import { createThemeLibrary } from '../../core/theming';
import { instagramSite } from '../../sites/instagram';
import { IG_POST_SHIELD_KEYS } from '../../sites/instagram/content-shields';
import { readInstagramContentSignals } from '../../sites/instagram/feed';
import { redditSite } from '../../sites/reddit';
import { REDDIT_POST_SHIELD_KEYS } from '../../sites/reddit/content-shields';
import { readRedditContentSignals } from '../../sites/reddit/feed';
import { xSite } from '../../sites/x';
import { X_POST_SHIELD_KEYS } from '../../sites/x/content-shields';
import { readXContentSignals } from '../../sites/x/feed';
import { createStandaloneSiteSession } from '../../ui/options-dialog/standalone-site';

function makePlatform(initial: Record<string, unknown>): {
  platform: Platform;
  store: ReturnType<typeof inMemoryStore>;
  badges: Badge[];
} {
  const store = inMemoryStore(initial);
  const badges: Badge[] = [];
  const platform: Platform = {
    store,
    build: 'test',
    onOpenOptions: () => undefined,
    setBadge: (badge) => badges.push(badge),
    installPageWorld: () => Promise.reject(new Error('no page world in unit test')),
  };
  return { platform, store, badges };
}

describe('cross-site Content Shields rollout (X, Instagram, Reddit)', () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    document.body.replaceChildren();
    document.head.replaceChildren();
  });

  afterEach(() => {
    globalThis.dispatchEvent(new Event('pagehide'));
    for (const stop of cleanups.splice(0)) {
      stop();
    }
    document.body.replaceChildren();
    document.head.replaceChildren();
    vi.restoreAllMocks();
  });

  it('X: extracts Twemoji, t.co links, quotes, and hides shielded tweets while honoring Keep rules and tracking counts', async () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('twid=u%3D777');
    history.replaceState({}, '', '/home');

    const root = document.createElement('div');
    // 1. Media-only tweet (photo, no text)
    const mediaOnly = document.createElement('article');
    mediaOnly.dataset.testid = 'tweet';
    mediaOnly.id = 'x-media-only';
    const mediaLink = document.createElement('a');
    mediaLink.href = '/alice/status/101';
    mediaLink.textContent = '1h';
    const photoBox = document.createElement('div');
    photoBox.dataset.testid = 'tweetPhoto';
    photoBox.append(document.createElement('img'));
    mediaOnly.append(mediaLink, photoBox);

    // 2. External t.co link tweet
    const extLink = document.createElement('article');
    extLink.dataset.testid = 'tweet';
    extLink.id = 'x-ext-link';
    const extStatus = document.createElement('a');
    extStatus.href = '/bob/status/102';
    const extText = document.createElement('div');
    extText.dataset.testid = 'tweetText';
    const tco = document.createElement('a');
    tco.href = 'https://t.co/abcdef';
    tco.textContent = 'example.com/post';
    extText.append(document.createTextNode('Read this '), tco);
    extLink.append(extStatus, extText);

    // 3. Twemoji-only tweet
    const emojiOnly = document.createElement('article');
    emojiOnly.dataset.testid = 'tweet';
    emojiOnly.id = 'x-emoji-only';
    const emojiStatus = document.createElement('a');
    emojiStatus.href = '/carol/status/103';
    const emojiText = document.createElement('div');
    emojiText.dataset.testid = 'tweetText';
    const twemoji = document.createElement('img');
    twemoji.alt = '🔥';
    emojiText.append(twemoji);
    emojiOnly.append(emojiStatus, emojiText);

    // 4. Quoted tweet with image inside quote (outer tweet has commentary -> NOT media-only)
    const quoted = document.createElement('article');
    quoted.dataset.testid = 'tweet';
    quoted.id = 'x-quoted';
    const quotedStatus = document.createElement('a');
    quotedStatus.href = '/dan/status/104';
    const quotedText = document.createElement('div');
    quotedText.dataset.testid = 'tweetText';
    quotedText.textContent = 'Interesting take on this';
    const quoteBox = document.createElement('div');
    quoteBox.dataset.testid = 'quoteTweet';
    const quotePhoto = document.createElement('div');
    quotePhoto.dataset.testid = 'tweetPhoto';
    quoteBox.append(quotePhoto);
    quoted.append(quotedStatus, quotedText, quoteBox);

    root.append(mediaOnly, extLink, emojiOnly, quoted);
    document.body.append(root);

    // Verify extractor accuracy directly.
    expect(readXContentSignals(mediaOnly).isMediaOnly).toBe(true);
    expect(readXContentSignals(extLink).hasExternalLink).toBe(true);
    expect(readXContentSignals(emojiOnly).isEmojiOnly).toBe(true);
    expect(readXContentSignals(quoted).hasImage).toBe(false);

    // Start xSite with Content Shields active and a Keep rule exempting @bob.
    const { platform, badges } = makePlatform({
      'v2/x/777/options': {
        x_hide_sponsored: false,
        x_hide_suggested: false,
        [X_POST_SHIELD_KEYS.mediaMode]: 'media-only',
        [X_POST_SHIELD_KEYS.linkMode]: 'external',
        [X_POST_SHIELD_KEYS.emojiMode]: 'emoji-only',
      },
      [`v2/x/777/${CUSTOM_FILTERS_KEY}`]: [
        newFilter({
          name: 'Keep Read this',
          conditions: [{ ...newCondition('body'), values: ['Read this'] }],
          actions: [{ kind: 'keep' }],
        }),
      ],
    });
    const failed = await startSite(xSite, platform);
    expect(failed).toEqual([]);

    await vi.waitFor(() => {
      expect(mediaOnly.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(emojiOnly.hasAttribute(HIDDEN_ATTR)).toBe(true);
      // Keep rule overrides external link shield.
      expect(extLink.hasAttribute(HIDDEN_ATTR)).toBe(false);
      // Quoted tweet without outer media stays visible.
      expect(quoted.hasAttribute(HIDDEN_ATTR)).toBe(false);
    });
    expect(badges.at(-1)).toEqual({ count: 2, failed: false });
  });

  it('Instagram: ignores header avatars, unwraps l.instagram.com redirects, and hides shielded posts', async () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('ds_user_id=888');
    history.replaceState({}, '', '/');

    // 1. Photo-only post (header avatar + body photo + author/audio chrome links, empty caption)
    const photoOnly = document.createElement('article');
    const header = document.createElement('header');
    const avatar = document.createElement('img');
    avatar.src = 'https://cdn.instagram.com/avatar.jpg';
    header.append(avatar);
    const photo = document.createElement('img');
    photo.src = 'https://cdn.instagram.com/post.jpg';
    const permalink = document.createElement('a');
    permalink.href = '/p/POST1234/';
    const authorChrome = document.createElement('a');
    authorChrome.href = '/alice/';
    authorChrome.textContent = 'alice';
    const audioChrome = document.createElement('a');
    audioChrome.href = '/reels/audio/123456/';
    audioChrome.textContent = 'Original audio';
    photoOnly.append(header, photo, permalink, authorChrome, audioChrome);

    // 2. Post with caption & unwrapped l.instagram.com external link
    const linkPost = document.createElement('article');
    const linkH1 = document.createElement('h1');
    const outbound = document.createElement('a');
    outbound.href = 'https://l.instagram.com/?u=https%3A%2F%2Fnews.example.org%2Fstory';
    outbound.textContent = 'news.example.org/story';
    linkH1.append(document.createTextNode('Check our launch '), outbound);
    const linkPerm = document.createElement('a');
    linkPerm.href = '/p/POST5678/';
    linkPost.append(linkH1, linkPerm);

    // 3. Hashtag-only post (zero written words, no photo)
    const tagOnly = document.createElement('article');
    const tagH1 = document.createElement('h1');
    const hash = document.createElement('a');
    hash.href = '/explore/tags/vibes/';
    hash.textContent = '#vibes';
    tagH1.append(hash);
    const tagPerm = document.createElement('a');
    tagPerm.href = '/p/POST9012/';
    tagOnly.append(tagH1, tagPerm);

    document.body.append(photoOnly, linkPost, tagOnly);

    expect(readInstagramContentSignals(photoOnly).isMediaOnly).toBe(true);
    expect(readInstagramContentSignals(linkPost).hasExternalLink).toBe(true);
    expect(readInstagramContentSignals(tagOnly).isTagOnly).toBe(true);

    const { platform, badges } = makePlatform({
      'v2/sites': { instagram: true },
      'v2/instagram/888/options': {
        ig_hide_sponsored: false,
        ig_hide_suggested: false,
        [IG_POST_SHIELD_KEYS.mediaMode]: 'media-only',
        [IG_POST_SHIELD_KEYS.linkMode]: 'external',
        [IG_POST_SHIELD_KEYS.hideTagOnly]: true,
      },
    });
    const failed = await startSite(instagramSite, platform);
    expect(failed).toEqual([]);

    await vi.waitFor(() => {
      expect(photoOnly.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(linkPost.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(tagOnly.hasAttribute(HIDDEN_ATTR)).toBe(true);
    });
    expect(badges.at(-1)).toEqual({ count: 3, failed: false });
  });

  it('Reddit: pierces Shadow DOM, ignores i.redd.it media URLs under linkMode=all, and enforces Content Shields', async () => {
    history.replaceState({}, '', '/');

    // 1. External link post (`post-type="link"`, `content-href="https://example.com/blog"`)
    const linkPost = document.createElement('shreddit-post');
    linkPost.setAttribute('id', 't3_ext1');
    linkPost.setAttribute('post-type', 'link');
    linkPost.setAttribute('post-title', 'New benchmark results');
    linkPost.setAttribute('content-href', 'https://example.com/blog');
    linkPost.setAttribute('permalink', '/r/programming/comments/ext1/new_benchmark/');

    // 2. Reddit-hosted image post (`i.redd.it`) — must NOT trigger linkMode='all', DOES trigger mediaMode='all'
    const imagePost = document.createElement('shreddit-post');
    imagePost.setAttribute('id', 't3_img1');
    imagePost.setAttribute('post-type', 'image');
    imagePost.setAttribute('post-title', 'Sunset over the lake');
    imagePost.setAttribute('content-href', 'https://i.redd.it/sunset.jpg');
    imagePost.setAttribute('permalink', '/r/pics/comments/img1/sunset/');

    // 2b. Reddit self-post on www.reddit.com with `<a slot="text-body">` preview wrapper
    // must NOT count self content-href as an internal link AND must read preview body words!
    const selfPost = document.createElement('shreddit-post');
    selfPost.setAttribute('id', 't3_self1');
    selfPost.setAttribute('post-type', 'text');
    selfPost.setAttribute('post-title', 'Quick update');
    selfPost.setAttribute(
      'content-href',
      'https://www.reddit.com/r/programming/comments/self1/quick_update/',
    );
    selfPost.setAttribute('permalink', '/r/programming/comments/self1/quick_update/');
    const selfPreview = document.createElement('a');
    selfPreview.setAttribute('slot', 'text-body');
    selfPreview.href = '/r/programming/comments/self1/quick_update/';
    const selfP = document.createElement('p');
    selfP.textContent = 'Detailed engineering notes with plenty of written context.';
    selfPreview.append(selfP);
    selfPost.append(selfPreview);

    // 2c. Reddit gallery post (`/gallery/<id>`) must NOT count as an internal link.
    const galleryPost = document.createElement('shreddit-post');
    galleryPost.setAttribute('id', 't3_gal1');
    galleryPost.setAttribute('post-type', 'gallery');
    galleryPost.setAttribute('post-title', 'Trip photos');
    galleryPost.setAttribute('content-href', 'https://www.reddit.com/gallery/gal1');
    galleryPost.setAttribute('permalink', '/r/pics/comments/gal1/trip_photos/');

    // 3. Shadow DOM self-post with u/ mention spam (> 2 mentions)
    const mentionPost = document.createElement('shreddit-post');
    mentionPost.setAttribute('id', 't3_men1');
    mentionPost.setAttribute('post-type', 'text');
    mentionPost.setAttribute('post-title', 'Shoutout');
    const shadow = mentionPost.attachShadow({ mode: 'open' });
    const body = document.createElement('div');
    body.setAttribute('slot', 'text-body');
    for (const handle of ['alice', 'bob', 'carol']) {
      const a = document.createElement('a');
      a.href = `/u/${handle}`;
      a.textContent = `u/${handle}`;
      body.append(a, document.createTextNode(' '));
    }
    body.append(document.createTextNode('thanks everyone'));
    shadow.append(body);

    document.body.append(linkPost, imagePost, selfPost, galleryPost, mentionPost);

    const imgSignals = readRedditContentSignals(imagePost);
    expect(imgSignals.hasImage).toBe(true);
    expect(imgSignals.hasAnyLink).toBe(false);
    const selfSignals = readRedditContentSignals(selfPost);
    expect(selfSignals.hasAnyLink).toBe(false);
    expect(selfSignals.wordCount).toBeGreaterThanOrEqual(8);
    expect(readRedditContentSignals(galleryPost).hasAnyLink).toBe(false);
    expect(readRedditContentSignals(linkPost).hasExternalLink).toBe(true);
    expect(readRedditContentSignals(mentionPost).mentionCount).toBe(3);

    const { platform, badges } = makePlatform({
      'v2/sites': { reddit: true },
      'v2/reddit/anonymous/options': {
        reddit_hide_sponsored: false,
        reddit_hide_suggested: false,
        [REDDIT_POST_SHIELD_KEYS.linkMode]: 'all',
        [REDDIT_POST_SHIELD_KEYS.limitMentions]: true,
        [REDDIT_POST_SHIELD_KEYS.maxMentions]: 2,
      },
    });
    const failed = await startSite(redditSite, platform);
    expect(failed).toEqual([]);

    await vi.waitFor(() => {
      expect(linkPost.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(mentionPost.hasAttribute(HIDDEN_ATTR)).toBe(true);
      // i.redd.it image, www.reddit.com self-post, and /gallery/ stay visible under linkMode='all'!
      expect(imagePost.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(selfPost.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(galleryPost.hasAttribute(HIDDEN_ATTR)).toBe(false);
    });
    expect(badges.at(-1)).toEqual({ count: 2, failed: false });
  });

  it('wires Content Shields into standalone Settings sessions for Facebook, X, Instagram, and Reddit', async () => {
    const store = inMemoryStore();
    const siteSettings = createSiteSettings(store);
    const themeLibrary = createThemeLibrary(store);
    cleanups.push(() => siteSettings.dispose?.());
    cleanups.push(() => themeLibrary.dispose());

    for (const siteId of ['facebook', 'x', 'instagram', 'reddit', 'youtube'] as const) {
      const session = createStandaloneSiteSession({
        siteId,
        storagePrefix: `v2/${siteId}/test`,
        store,
        siteSettings,
        themeLibrary,
      });
      cleanups.push(() => session.dispose());
      await session.ready;
      const filteringPanel = session.panels.find((p) => p.section === 'Filtering');
      const searchIds = (filteringPanel?.searchItems?.() ?? []).map((item) => item.id);
      expect(searchIds, `${siteId} should expose shield:presets in standalone Settings`).toContain(
        'shield:presets',
      );
      expect(searchIds, `${siteId} should expose shield:media in standalone Settings`).toContain(
        'shield:media',
      );
      expect(
        searchIds,
        `${siteId} should expose shield:min-words in standalone Settings`,
      ).toContain('shield:min-words');
    }
  });
});
