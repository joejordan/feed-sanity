import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Badge, Platform } from '../../core/platform';
import type { NetworkTapHost } from '../../engines/network-tap';
import { CUSTOM_FILTERS_KEY, newCondition, newFilter } from '../../core/filter-types';
import { startSite } from '../../core/site';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import { inMemoryStore } from '../../core/testing';
import { xSite } from '.';
import {
  X_POST_SHIELD_KEYS,
  X_REPLIES_MATCH_POSTS_KEY,
  X_REPLY_SHIELD_KEYS,
} from './content-shields';
import { startXPageWorld } from './page-world';

function fakePlatform(
  initial: Record<string, unknown> = {},
  installPageWorld: () => Promise<void> = () =>
    Promise.reject(new Error('no page world in unit test')),
): {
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
    installPageWorld,
  };
  return { platform, store, badges };
}

describe('xSite adapter and features', () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('twid=u%3D424242');
    history.replaceState({}, '', '/home');
  });

  afterEach(() => {
    for (const stop of cleanups.splice(0)) {
      stop();
    }
    vi.restoreAllMocks();
  });

  it('strips promoted timeline API entries, hides DOM/keyword tweets, hides clutter, and defaults to Following tab', async () => {
    const timelineJson = JSON.stringify({
      instructions: [
        {
          entries: [{ entryId: 'tweet-1' }, { entryId: 'promoted-tweet-2' }],
        },
      ],
    });
    const baseFetch = vi.fn(() => Promise.resolve(new Response(timelineJson, { status: 200 })));
    const netHost: NetworkTapHost = { fetch: baseFetch as unknown as typeof globalThis.fetch };

    document.body.innerHTML = `
      <nav>
        <a href="/i/grok">Grok</a>
        <a data-testid="premium-hub-tab" href="/i/premium">Premium</a>
        <a data-testid="AppTabBar_Explore_Link" href="/explore">Explore</a>
      </nav>
      <div data-testid="GrokDrawer">Grok Drawer</div>
      <div data-testid="primaryColumn">
        <div role="tablist">
          <a role="tab" aria-selected="true">For you</a>
          <a id="following-tab" role="tab" aria-selected="false">Following</a>
        </div>
        <article id="t-organic" data-testid="tweet">
          <a href="/alice/status/111">1h</a>
          <button id="grok-actions-btn" type="button" aria-label="Grok actions">
            Grok
          </button>
          <button id="grok-explain-btn" type="button" aria-label="Explain this post with Grok">
            Explain
          </button>
          <div id="grok-img-btn" data-testid="grokImgGen">
            Edit with Grok
          </div>
          <a id="grok-deep-link" href="/i/grok?focus=1&post=111">
            Ask Grok
          </a>
          <div data-testid="tweetText">Great systems engineering post</div>
        </article>
        <article id="t-reply" data-testid="tweet">
          <div id="grok-reply-btn" role="button" aria-label="Grok actions">
            Grok
          </div>
          <div data-testid="tweetText">Reply mentioning Grok in plain text</div>
        </article>
        <article id="t-ad" data-testid="tweet">
          <div data-testid="placementTracking"><span>Ad</span></div>
          <div data-testid="tweetText">Buy now</div>
        </article>
        <article id="t-kw" data-testid="tweet">
          <a href="/bob/status/222">2h</a>
          <div data-testid="tweetText">Check out this airdrop promo</div>
        </article>
        <article id="t-vid" data-testid="tweet">
          <div id="player" data-testid="videoPlayer"><video></video></div>
        </article>
      </div>
      <div data-testid="sidebarColumn">What's happening</div>
    `;

    const followingTab = document.querySelector('#following-tab') as HTMLElement;
    const followingClick = vi.fn(() => followingTab.setAttribute('aria-selected', 'true'));
    followingTab.addEventListener('click', followingClick);

    const { platform, store, badges } = fakePlatform(
      {
        'v2/x/424242/options': {
          x_default_following: true,
          x_hide_sponsored: true,
          x_hide_suggested: true,
          x_keywords: 'airdrop\n',
          x_hide_grok: true,
          x_hide_premium: true,
          x_hide_sidebar: true,
          x_video_scrubber: true,
          custom_stylesheet_url: 'https://example.com/x.css',
        },
      },
      async () => {
        const handle = startXPageWorld(netHost);
        cleanups.push(handle.dispose);
      },
    );

    const failed = await startSite(xSite, platform);
    expect(failed).toEqual([]);

    // Following tab automatically clicked once on `/home`, and stays silent on extra DOM tab mutations.
    expect(followingClick).toHaveBeenCalledTimes(1);
    const extraTab = document.createElement('a');
    extraTab.setAttribute('role', 'tab');
    extraTab.textContent = 'Following';
    document.querySelector('[role="tablist"]')?.append(extraTab);
    await new Promise((r) => setTimeout(r, 0));
    expect(followingClick).toHaveBeenCalledTimes(1);

    // Leaving `/home` and returning re-arms the one-shot switch when Following is unselected.
    history.pushState({}, '', '/explore');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    followingTab.setAttribute('aria-selected', 'false');
    history.pushState({}, '', '/home');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    expect(followingClick).toHaveBeenCalledTimes(2);
    // Re-entering when already `aria-selected="true"` does not click again.
    history.pushState({}, '', '/explore');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    history.pushState({}, '', '/home');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    expect(followingClick).toHaveBeenCalledTimes(2);

    // Organic tweet stays visible; ad and keyword tweets are hidden and counted on badge.
    expect(document.querySelector('#t-organic')?.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(document.querySelector('#t-ad')?.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(document.querySelector('#t-kw')?.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(badges.at(-1)).toEqual({ count: 2, failed: false });

    // MAIN-world Network Tap toggle is enabled and strips promoted entries before render!
    await vi.waitFor(() => expect(netHost.fetch).not.toBe(baseFetch));
    const res = await netHost.fetch?.('https://x.com/i/api/graphql/xyz/HomeTimeline');
    const json = (await res?.json()) as {
      instructions: Array<{ entries: Array<{ entryId: string }> }>;
    };
    expect(json.instructions[0]?.entries.map((e) => e.entryId)).toEqual(['tweet-1']);

    // Chrome clutter toggles inject scoped CSS rules for Grok (nav, drawer, and post/reply buttons),
    // Premium, and Sidebar while leaving Explore and organic post content untouched.
    const grokStyle = document.querySelector('#feed_sanity_clutter_x_hide_grok')?.textContent ?? '';
    expect(grokStyle).toContain('display: none !important');
    const grokSelector = grokStyle.replace(/\s*\{[\s\S]*$/, '').trim();
    for (const id of [
      '#grok-actions-btn',
      '#grok-explain-btn',
      '#grok-img-btn',
      '#grok-deep-link',
      '#grok-reply-btn',
    ]) {
      expect(document.querySelector(id)?.matches(grokSelector), id).toBe(true);
    }
    expect(document.querySelector('#t-reply')?.matches(grokSelector)).toBe(false);
    expect(document.querySelector('#t-organic')?.matches(grokSelector)).toBe(false);
    expect(document.querySelector('#feed_sanity_clutter_x_hide_premium')?.textContent).toContain(
      'display: none !important',
    );
    expect(document.querySelector('#feed_sanity_clutter_x_hide_sidebar')?.textContent).toContain(
      'display: none !important',
    );
    expect(document.querySelector('#feed_sanity_clutter_x_hide_explore')).toBeNull();

    // Shared video scrubber mounts inside `[data-testid="videoPlayer"]`.
    const player = document.querySelector('#player') as HTMLElement;
    await vi.waitFor(() => expect(player.querySelector('[data-feed-sanity]')).not.toBeNull());

    // X natively supports click-to-pause, so `x_video_click_pauses` is not registered and
    // clicks inside `[data-testid="videoPlayer"]` (including X's volume slider track) pass through untouched.
    expect(
      xSite.features.some(
        (feature) => feature.options && 'x_video_click_pauses' in feature.options,
      ),
    ).toBe(false);
    const xVideo = player.querySelector('video') as HTMLVideoElement;
    const volumeTrack = document.createElement('div');
    player.append(volumeTrack);
    Object.defineProperty(xVideo, 'paused', { value: false, configurable: true });
    vi.spyOn(xVideo, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 200));
    const pauseSpy = vi.spyOn(xVideo, 'pause').mockImplementation(() => undefined);
    const seenEvents: string[] = [];
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'] as const) {
      volumeTrack.addEventListener(type, () => seenEvents.push(type));
    }
    const origElementsFromPoint = document.elementsFromPoint;
    document.elementsFromPoint = () => [volumeTrack, xVideo];
    try {
      volumeTrack.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          composed: true,
          isPrimary: true,
          pointerId: 1,
          clientX: 280,
          clientY: 140,
        }),
      );
      volumeTrack.dispatchEvent(
        new MouseEvent('mousedown', {
          bubbles: true,
          composed: true,
          button: 0,
          clientX: 280,
          clientY: 140,
        }),
      );
      volumeTrack.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          composed: true,
          isPrimary: true,
          pointerId: 1,
          clientX: 280,
          clientY: 140,
        }),
      );
      volumeTrack.dispatchEvent(
        new MouseEvent('mouseup', {
          bubbles: true,
          composed: true,
          button: 0,
          clientX: 280,
          clientY: 140,
        }),
      );
      volumeTrack.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          composed: true,
          detail: 1,
          clientX: 280,
          clientY: 140,
        }),
      );
      expect(seenEvents).toEqual(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
      expect(pauseSpy).not.toHaveBeenCalled();
    } finally {
      document.elementsFromPoint = origElementsFromPoint;
    }

    // Cross-site `custom_stylesheet` runs identically on X.
    const cssLink = document.querySelector(
      '#feed_sanity_custom_stylesheet',
    ) as HTMLLinkElement | null;
    expect(cssLink?.href).toBe('https://example.com/x.css');

    // Disabling `x_hide_sponsored` restores `netHost.fetch` cleanly without reload.
    await store.set('v2/x/424242/options', {
      x_default_following: false,
      x_hide_sponsored: false,
      x_hide_suggested: false,
      x_keywords: '',
      x_hide_grok: false,
      x_hide_premium: false,
      x_hide_sidebar: false,
      x_video_scrubber: false,
      custom_stylesheet_url: '',
    });
    await vi.waitFor(() => expect(netHost.fetch).toBe(baseFetch));
    await vi.waitFor(() => expect(player.querySelector('[data-feed-sanity]')).toBeNull());
    expect(document.querySelector('#t-ad')?.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(document.querySelector('#feed_sanity_clutter_x_hide_sidebar')).toBeNull();
  });

  it('hides media and link-card posts from page data before X draws them, spares ordinary videos, and shows the dock at zero', async () => {
    const makeTweet = (id: string, tweet: Record<string, unknown>): HTMLElement => {
      const article = document.createElement('article');
      article.dataset.testid = 'tweet';
      const link = document.createElement('a');
      link.href = `/alice/status/${id}`;
      const body = document.createElement('div');
      body.dataset.testid = 'tweetText';
      body.textContent = 'A few written words';
      article.append(link, body);
      Object.defineProperty(article, '__reactFiber$xtest', {
        value: { memoizedProps: { tweet: { id_str: id, ...tweet } }, return: null },
        enumerable: true,
      });
      return article;
    };
    const text = makeTweet('1', {});
    const photo = makeTweet('2', { entities: { media: [{ type: 'photo' }] } });
    const card = makeTweet('3', { card: { name: 'summary', url: 'https://t.co/abc' } });
    const video = makeTweet('4', { entities: { media: [{ type: 'video' }] } });
    const tracking = document.createElement('div');
    tracking.dataset.testid = 'placementTracking';
    const player = document.createElement('div');
    player.dataset.testid = 'videoPlayer';
    tracking.append(player);
    video.append(tracking);
    document.body.append(text, video);

    const { platform, store } = fakePlatform({}, async () => {
      const handle = startXPageWorld({});
      cleanups.push(handle.dispose);
    });
    expect(await startSite(xSite, platform)).toEqual([]);

    // Nothing is hidden by default: X wraps ordinary players in the element it wraps ads in.
    await vi.waitFor(() =>
      expect(document.querySelector('[data-feed-sanity="x-feed-dock"]')).not.toBeNull(),
    );
    expect(video.hasAttribute(HIDDEN_ATTR)).toBe(false);

    await store.set('v2/x/424242/options', {
      [X_POST_SHIELD_KEYS.mediaMode]: 'all',
      [X_POST_SHIELD_KEYS.linkMode]: 'external',
    });
    document.body.append(photo, card);
    await vi.waitFor(() => expect(photo.getAttribute(HIDDEN_ATTR)).toBe('none'));
    expect(card.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(video.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(text.hasAttribute(HIDDEN_ATTR)).toBe(false);
  });

  it('splits X status routes into focal post protection + reply scope with Content Shields, promoted reply hiding, bar-and-dock, and clean SPA handoff', async () => {
    history.replaceState({}, '', '/alice/status/999');

    const primaryCol = document.createElement('div');
    primaryCol.dataset.testid = 'primaryColumn';
    const section = document.createElement('section');
    section.setAttribute('role', 'region');

    const makeTweet = (
      id: string,
      href: string,
      opts: { text?: string; photo?: boolean; ad?: boolean; author?: string } = {},
    ) => {
      const article = document.createElement('article');
      article.id = id;
      article.dataset.testid = 'tweet';
      const link = document.createElement('a');
      link.href = href;
      article.append(link);
      if (opts.author) {
        const user = document.createElement('div');
        user.dataset.testid = 'User-Name';
        user.textContent = opts.author;
        article.append(user);
      }
      if (opts.ad) {
        const ad = document.createElement('div');
        ad.dataset.testid = 'placementTracking';
        ad.textContent = 'Ad';
        article.append(ad);
      }
      if (opts.text !== undefined) {
        const body = document.createElement('div');
        body.dataset.testid = 'tweetText';
        body.textContent = opts.text;
        article.append(body);
      }
      if (opts.photo) {
        const photo = document.createElement('div');
        photo.dataset.testid = 'tweetPhoto';
        article.append(photo);
      }
      return article;
    };

    const focal = makeTweet('t-focal', '/alice/status/999', {
      text: 'Main thread post with replyspam',
      photo: true,
      author: 'Alice @alice',
    });
    const mediaReply = makeTweet('t-media-reply', '/bob/status/1001', {
      photo: true,
      author: 'Bob @bob',
    });
    const adReply = makeTweet('t-ad-reply', '/promo/status/1002', {
      text: 'Promoted reply offer',
      ad: true,
    });
    const kwReply = makeTweet('t-kw-reply', '/troll/status/1005', {
      text: 'replyspam from a random account',
      author: 'Troll @troll',
    });
    const keptReply = makeTweet('t-kept-reply', '/vip/status/1003', {
      text: 'replyspam from allowlisted author',
      author: 'VIP @vip',
    });
    const cleanReply = makeTweet('t-clean-reply', '/carol/status/1004', {
      text: 'Thoughtful technical reply with real substance.',
      author: 'Carol @carol',
    });

    section.append(focal, mediaReply, adReply, kwReply, keptReply, cleanReply);
    primaryCol.append(section);
    document.body.append(primaryCol);

    const optionsKey = 'v2/x/424242/options';
    const filtersKey = `v2/x/424242/${CUSTOM_FILTERS_KEY}`;
    const { platform, store } = fakePlatform({
      [optionsKey]: {
        x_hide_sponsored: true,
        x_hide_suggested: false,
        x_keywords: 'feedspam',
        [X_REPLY_SHIELD_KEYS.keywords!]: 'replyspam',
        [X_POST_SHIELD_KEYS.mediaMode]: 'media-only',
        [X_REPLIES_MATCH_POSTS_KEY]: true,
      },
      [filtersKey]: [
        newFilter({
          name: 'Keep VIP',
          conditions: [{ ...newCondition(), part: 'author', values: ['@vip'] }],
          actions: [{ kind: 'keep' }],
        }),
      ],
    });

    const failed = await startSite(xSite, platform);
    cleanups.push(() => globalThis.dispatchEvent(new Event('pagehide')));
    expect(failed).toEqual([]);

    // Feed scope yields on `/status/` (no conceal attr, no feed dock).
    expect(document.documentElement.hasAttribute('data-feed-sanity-x-filtering')).toBe(false);
    expect(document.querySelector(`[${OWN_ATTR}="x-feed-dock"]`)).toBeNull();

    // Reply inline bar mounts safely before the virtualized `section`.
    const bar = document.querySelector<HTMLElement>(`[${OWN_ATTR}="x-reply-bar"]`)!;
    expect(bar).not.toBeNull();
    expect(bar.nextElementSibling).toBe(section);

    // Focal tweet & clean/kept replies stay visible; media-only, keyword, & promoted replies are hidden.
    expect(focal.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(cleanReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(keptReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(kwReply.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(mediaReply.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(adReply.getAttribute(HIDDEN_ATTR)).toBe('none');

    // "Show all" pauses reply filtering and "Resume" restores it.
    const revealBtn = bar.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="x-reply-reveal"]`)!;
    revealBtn.click();
    expect(mediaReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(adReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(kwReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(revealBtn.textContent).toBe('Resume');

    revealBtn.click();
    expect(mediaReply.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(adReply.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(kwReply.getAttribute(HIDDEN_ATTR)).toBe('none');

    // Editing a shield preset in the reply popover detaches from Feed Posts (`x_replies_match_posts -> false`).
    const modeBtn = bar.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="x-reply-bar-trigger"]`)!;
    modeBtn.click();
    const popover = document.querySelector<HTMLElement>('#fs-x-reply-popover')!;
    const textFirstRadio = [...popover.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent === 'Text-First',
    )!;
    textFirstRadio.click();
    await vi.waitFor(async () => {
      const saved = ((await store.get(optionsKey)) as Record<string, unknown> | undefined) ?? {};
      expect(saved[X_REPLIES_MATCH_POSTS_KEY]).toBe(false);
      expect(saved[X_REPLY_SHIELD_KEYS.mediaMode]).toBe('all');
    });

    // Toggling "Hide Promoted replies" in the reply popover while paused writes `x_hide_sponsored: false` and auto-resumes.
    revealBtn.click();
    expect(mediaReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    const sponsoredToggle = popover.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="x-reply-extra-sponsored"]`,
    )!;
    expect(sponsoredToggle.getAttribute('aria-checked')).toBe('true');
    sponsoredToggle.click();
    await vi.waitFor(async () => {
      const saved = ((await store.get(optionsKey)) as Record<string, unknown> | undefined) ?? {};
      expect(saved.x_hide_sponsored).toBe(false);
      expect(adReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(mediaReply.getAttribute(HIDDEN_ATTR)).toBe('none');
    });

    // Same-thread photo lightbox route `/alice/status/999/photo/1` keeps the reply bar mounted.
    history.pushState({}, '', '/alice/status/999/photo/1');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await Promise.resolve();
    expect(document.querySelector(`[${OWN_ATTR}="x-reply-bar"]`)).not.toBeNull();

    // Navigating back to `/home` tears down the reply bar and reactivates feed filtering without hiding clean tweets.
    history.pushState({}, '', '/home');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(() => {
      expect(document.querySelector(`[${OWN_ATTR}="x-reply-bar"]`)).toBeNull();
      expect(document.documentElement.hasAttribute('data-feed-sanity-x-filtering')).toBe(true);
    });

    // Navigating `/home` -> `/alice/status/999` tears down feed conceal/dock and re-activates reply filtering cleanly.
    history.pushState({}, '', '/alice/status/999');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(() => {
      expect(document.documentElement.hasAttribute('data-feed-sanity-x-filtering')).toBe(false);
      expect(document.querySelector(`[${OWN_ATTR}="x-reply-bar"]`)).not.toBeNull();
      expect(focal.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(mediaReply.getAttribute(HIDDEN_ATTR)).toBe('none');
      expect(kwReply.getAttribute(HIDDEN_ATTR)).toBe('none');
    });
  });
});
