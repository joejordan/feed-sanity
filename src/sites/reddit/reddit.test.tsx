import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Badge, Platform } from '../../core/platform';
import { CUSTOM_FILTERS_KEY, newCondition, newFilter } from '../../core/filter-types';
import { startSite } from '../../core/site';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import { inMemoryStore } from '../../core/testing';
import { applyThemePreset, DEFAULT_THEME_DOCUMENT } from '../../core/theming';
import { THEME_DATA_KEY } from '../../ui/appearance';
import {
  REDDIT_COMMENT_SHIELD_KEYS,
  REDDIT_COMMENTS_MATCH_POSTS_KEY,
  REDDIT_POST_SHIELD_KEYS,
} from './content-shields';
import { redditSite } from './index';
import { startRedditPageWorld } from './page-world';

function fakePlatform(
  initial: Record<string, unknown>,
  installPageWorld: () => Promise<void>,
): {
  platform: Platform;
  store: ReturnType<typeof inMemoryStore>;
  badges: Badge[];
} {
  const store = inMemoryStore({ 'v2/sites': { reddit: true }, ...initial });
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

function makeShadowPost(
  id: string,
  attrs: Record<string, string>,
  shadowHtml: { title: string; body: string; credit?: string; hasVideo?: boolean },
): HTMLElement {
  const post = document.createElement('shreddit-post');
  post.setAttribute('id', id);
  for (const [k, v] of Object.entries(attrs)) {
    post.setAttribute(k, v);
  }
  const shadow = post.attachShadow({ mode: 'open' });
  const card = document.createElement('div');
  card.className = 'post-card';
  if (shadowHtml.credit) {
    const credit = document.createElement('div');
    credit.className = 'credit-bar';
    credit.textContent = shadowHtml.credit;
    card.append(credit);
  }
  const heading = document.createElement('h2');
  heading.dataset.testid = 'post-title';
  heading.textContent = shadowHtml.title;
  const body = document.createElement('p');
  body.className = 'post-body';
  body.textContent = shadowHtml.body;
  card.append(heading, body);

  if (shadowHtml.hasVideo) {
    const player = document.createElement('shreddit-player');
    const playerShadow = player.attachShadow({ mode: 'open' });
    const shell = document.createElement('div');
    shell.className = 'media-container';
    const video = document.createElement('video');
    shell.append(video);
    playerShadow.append(shell);
    card.append(player);
  }

  shadow.append(card);
  return post;
}

describe('Reddit Shreddit Shadow DOM stress test', () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    document.body.replaceChildren();
    document.head.replaceChildren();
    history.replaceState({}, '', '/');
  });

  afterEach(() => {
    for (const stop of cleanups.splice(0)) {
      stop();
    }
    document.body.replaceChildren();
    document.head.replaceChildren();
    document.documentElement.removeAttribute('data-feed-sanity-reddit-filtering');
    vi.restoreAllMocks();
  });

  it('discovers nested & late-attached open Shadow Roots, filters SSR/DOM/keyword posts, redacts Shadow DOM text, hides Shadow clutter, themes Shadow Roots, and mounts 3-level Shadow video scrubber', async () => {
    // 1. Seed SSR hydration JSON flagging `t3_ssr_ad` as promoted before boot.
    const hydrationScript = document.createElement('script');
    hydrationScript.id = 'data';
    hydrationScript.type = 'application/json';
    hydrationScript.textContent = JSON.stringify({
      feed: [{ id: 't3_ssr_ad', promoted: true }],
    });
    document.head.append(hydrationScript);

    // 2. Build a realistic 3-level nested open Shadow DOM Shreddit page.
    const app = document.createElement('shreddit-app');
    app.setAttribute('user-id', 't2_reddit123');
    const feedHost = document.createElement('shreddit-feed');
    const feedShadow = feedHost.attachShadow({ mode: 'open' });

    const organic = makeShadowPost(
      't3_org1',
      { 'subreddit-prefixed-name': 'r/programming', author: 'devbuilder', domain: 'github.com' },
      {
        title: 'TypeScript shadow engine deep dive',
        body: 'Benchmarks show spoiler-free zero-polling performance.',
        hasVideo: true,
      },
    );
    const domAd = document.createElement('shreddit-ad-post');
    domAd.setAttribute('id', 't3_dom_ad');
    domAd.textContent = 'Buy Cloud Widgets';

    const ssrAd = makeShadowPost(
      't3_ssr_ad',
      { 'subreddit-prefixed-name': 'r/announcements', author: 'brandcorp' },
      { title: 'Subtle native campaign', body: 'No DOM ad badge at all.' },
    );
    const recommended = makeShadowPost(
      't3_rec1',
      { 'subreddit-prefixed-name': 'r/funny', author: 'someone', 'is-recommended': '' },
      { title: 'Popular meme', body: 'Suggested for you', credit: 'Because you visited r/memes' },
    );

    // Clutter banner placed INSIDE feedShadow (impossible for light-DOM-only CSS to reach!).
    const shadowPromo = document.createElement('faceplate-banner');
    shadowPromo.dataset.testid = 'promo';
    shadowPromo.textContent = 'Get the Reddit app!';

    // Late host that will attach its Shadow Root asynchronously AFTER boot.
    const lateHost = document.createElement('div');
    lateHost.id = 'late-shadow-host';

    feedShadow.append(organic, domAd, ssrAd, recommended, shadowPromo, lateHost);
    app.append(feedHost);
    document.body.append(app);

    // Match the exact phrase being replaced to verify re-evaluation stays idempotent,
    // AND verify element conditions pierce open Shadow Roots to match `<shreddit-player>`.
    const redactFilter = newFilter({
      name: 'Redact spoiler word',
      join: 'any',
      conditions: [
        { ...newCondition('text'), values: ['spoiler-free'] },
        { kind: 'element', selector: 'shreddit-player' },
      ],
      actions: [{ kind: 'replace', find: 'spoiler-free', replaceWith: '[REDACTED]' }],
    });
    const filtersKey = `v2/reddit/anonymous/${CUSTOM_FILTERS_KEY}`;

    let pageWorldHandle: ReturnType<typeof startRedditPageWorld> | undefined;
    const { platform, store } = fakePlatform(
      {
        'v2/reddit/anonymous/options': {
          reddit_hide_sponsored: true,
          reddit_hide_suggested: true,
          reddit_keywords: 'airdrop\n',
          reddit_hide_promos: true,
          reddit_video_scrubber: true,
          reddit_video_click_pauses: false,
        },
        [filtersKey]: [redactFilter],
        [`v2/reddit/anonymous/${THEME_DATA_KEY}`]: applyThemePreset(
          DEFAULT_THEME_DOCUMENT,
          'catppuccin-mocha',
        ),
      },
      async () => {
        if (!pageWorldHandle) {
          pageWorldHandle = startRedditPageWorld(globalThis, document);
          cleanups.push(() => pageWorldHandle?.dispose());
        }
      },
    );
    cleanups.push(() => {
      void store.set('v2/reddit/anonymous/options', {
        reddit_hide_sponsored: false,
        reddit_hide_suggested: false,
        reddit_keywords: '',
        reddit_hide_promos: false,
        reddit_video_scrubber: false,
        reddit_video_click_pauses: false,
      });
      void store.set(filtersKey, []);
    });

    await startSite(redditSite, platform);

    // 3. Verify DOM ad, SSR hydration ad, and recommended post are hidden while organic stays visible.
    await vi.waitFor(() => {
      expect(domAd.getAttribute(HIDDEN_ATTR)).toBe('none');
      expect(ssrAd.getAttribute(HIDDEN_ATTR)).toBe('none');
      expect(recommended.getAttribute(HIDDEN_ATTR)).toBe('none');
    });
    expect(organic.getAttribute(HIDDEN_ATTR)).toBeNull();

    // 4. Verify Shadow DOM `concealPending` style was injected into feedShadow!
    expect(feedShadow.querySelector('#feed_sanity_reddit_conceal')).not.toBeNull();

    // 5. Verify Shadow DOM `replace` text redaction redacted text inside `organic`'s Shadow Root!
    const bodyEl = organic.shadowRoot?.querySelector('.post-body');
    expect(bodyEl?.textContent).toBe('Benchmarks show [REDACTED] zero-polling performance.');

    // 6. Verify zero-flash clutter CSS was mirrored into `feedShadow`!
    expect(feedShadow.querySelector('#feed_sanity_clutter_reddit_hide_promos')).not.toBeNull();

    // 7. Verify live theme (`shadowExtraCss`) was injected into BOTH feedShadow and organic's nested Shadow Root!
    await vi.waitFor(() => {
      expect(feedShadow.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#262637');
      expect(organic.shadowRoot?.querySelector('#feed_sanity_user_theme')?.textContent).toContain(
        '#262637',
      );
    });

    // 8. Verify VideoScrubber mounted inside the 3rd-level `<shreddit-player>` Shadow Root!
    const player = organic.shadowRoot?.querySelector('shreddit-player');
    const mediaContainer = player?.shadowRoot?.querySelector('.media-container');
    await vi.waitFor(() => expect(mediaContainer?.querySelector('feed-sanity-ui')).not.toBeNull());

    // 9. Stress-test late async `attachShadow({ mode: 'open' })` caught via `reddit:shadow-attached`!
    const lateShadow = lateHost.attachShadow({ mode: 'open' });
    const lateKeywordPost = makeShadowPost(
      't3_late_kw',
      { 'subreddit-prefixed-name': 'r/webdev', author: 'spammer' },
      { title: 'Free token airdrop!', body: 'Claim now.' },
    );
    lateShadow.append(lateKeywordPost);

    await vi.waitFor(() => {
      expect(lateKeywordPost.getAttribute(HIDDEN_ATTR)).toBe('none');
      expect(lateShadow.querySelector('#feed_sanity_user_theme')).not.toBeNull();
    });

    // 10. Verify removing the redact filter cleanly restores the original Shadow DOM text!
    await store.set(filtersKey, []);
    await vi.waitFor(() => {
      expect(bodyEl?.textContent).toBe('Benchmarks show spoiler-free zero-polling performance.');
    });
  });

  it('filters Reddit post comments with Content Shields, isolates nested child comments, mirrors Feed Posts shields, mounts bar-and-dock, and yields feed dock on post routes', async () => {
    history.replaceState({}, '', '/r/programming/comments/abc123/shadow_dom_post/');

    const main = document.createElement('main');
    const focalPost = makeShadowPost(
      't3_abc123',
      {
        'subreddit-prefixed-name': 'r/programming',
        author: 'opauthor',
        permalink: '/r/programming/comments/abc123/shadow_dom_post/',
      },
      { title: 'Blockedword focal post', body: 'This focal post must stay visible.' },
    );

    const tree = document.createElement('shreddit-comment-tree');

    const makeComment = (id: string, author: string, bodyBuilder: (slot: HTMLElement) => void) => {
      const el = document.createElement('shreddit-comment');
      el.setAttribute('thingid', id);
      el.setAttribute('author', author);
      const slot = document.createElement('div');
      slot.setAttribute('slot', 'comment');
      bodyBuilder(slot);
      el.append(slot);
      return el;
    };

    // Parent comment has clean prose, while its nested child is media-only.
    // Parent MUST stay visible (nested child media must not leak into parent signals).
    const parentClean = makeComment('t1_parent', 'alice', (slot) => {
      slot.textContent = 'Detailed architectural commentary about shadow boundaries.';
    });
    const childMediaOnly = makeComment('t1_child_media', 'memer', (slot) => {
      const img = document.createElement('img');
      img.src = 'https://i.redd.it/reaction.gif';
      slot.append(img);
    });
    const childrenSlot = document.createElement('div');
    childrenSlot.setAttribute('slot', 'children');
    childrenSlot.append(childMediaOnly);
    parentClean.append(childrenSlot);

    // Comment with external link & muted author keep-rule test.
    const externalComment = makeComment('t1_ext', 'spambot', (slot) => {
      const link = document.createElement('a');
      link.href = 'https://example.com/promo';
      link.textContent = 'Buy this';
      slot.append('Check out ', link);
    });

    // Non-allowlisted comment matching `reddit_comment_keywords` MUST be hidden.
    const keywordComment = makeComment('t1_kw', 'trolluser', (slot) => {
      slot.textContent = 'Pushing threadspam in the comments.';
    });

    // Keyword-matched comment kept by a custom Keep rule (same `threadspam` keyword!).
    const keptComment = makeComment('t1_kept', 'devbuilder', (slot) => {
      slot.textContent = 'Discussing threadspam from an allowlisted author.';
    });

    // Emoji-only comment rendered with Reddit's custom ASCII `:snoo_smile:` Snoomoji image.
    const emojiComment = makeComment('t1_emoji', 'reactbot', (slot) => {
      const snoo = document.createElement('img');
      snoo.src = 'https://emoji.redditmedia.com/abc123';
      snoo.alt = ':snoo_smile:';
      slot.append(snoo);
    });

    tree.append(parentClean, externalComment, keywordComment, keptComment, emojiComment);
    main.append(focalPost, tree);
    document.body.append(main);

    const optionsKey = 'v2/reddit/anonymous/options';
    const filtersKey = `v2/reddit/anonymous/${CUSTOM_FILTERS_KEY}`;
    const { platform, store } = fakePlatform(
      {
        [optionsKey]: {
          reddit_keywords: 'blockedword',
          [REDDIT_COMMENT_SHIELD_KEYS.keywords!]: 'threadspam',
          reddit_hide_sponsored: true,
          reddit_hide_suggested: true,
          [REDDIT_POST_SHIELD_KEYS.mediaMode]: 'media-only',
          [REDDIT_POST_SHIELD_KEYS.linkMode]: 'external',
          [REDDIT_COMMENTS_MATCH_POSTS_KEY]: true,
        },
        [filtersKey]: [
          newFilter({
            name: 'Keep devbuilder',
            conditions: [{ ...newCondition(), part: 'author', values: ['u/devbuilder'] }],
            actions: [{ kind: 'keep' }],
          }),
        ],
      },
      () => Promise.reject(new Error('no page world')),
    );

    const failed = await startSite(redditSite, platform);
    cleanups.push(() => globalThis.dispatchEvent(new Event('pagehide')));
    expect(failed).toEqual([]);

    // Focal post is protected on its own permalink route despite matching `reddit_keywords`.
    expect(focalPost.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Feed dock yields on `'post'` routes while comment inline bar mounts in light DOM before `shreddit-comment-tree`.
    expect(document.querySelector(`[${OWN_ATTR}="reddit-feed-dock"]`)).toBeNull();
    const bar = document.querySelector<HTMLElement>(`[${OWN_ATTR}="reddit-comment-bar"]`)!;
    expect(bar).not.toBeNull();
    expect(bar.nextElementSibling).toBe(tree);

    // Mirroring Feed Posts shields hides child media-only & external-link comments; thread keyword hides `keywordComment`;
    // clean parent (nested child does NOT leak!), custom-kept comment, and Snoomoji comment (before emoji shield) stay visible.
    expect(parentClean.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(childMediaOnly.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(externalComment.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(keywordComment.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(keptComment.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(emojiComment.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Clicking "Show all" pauses comment filtering synchronously and "Resume" re-hides them.
    const revealBtn = bar.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="reddit-comment-reveal"]`,
    )!;
    expect(revealBtn.textContent).toBe('Show all');
    revealBtn.click();
    expect(childMediaOnly.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(externalComment.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(keywordComment.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(revealBtn.textContent).toBe('Resume');

    revealBtn.click();
    expect(childMediaOnly.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(externalComment.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(keywordComment.getAttribute(HIDDEN_ATTR)).toBe('none');

    // Editing a shield in the comment popover auto-detaches from Feed Posts (`matchPrimary -> false`)
    // and classifies ASCII `:snoo_smile:` Snoomoji image as emoji-only (not a written word).
    const modeBtn = bar.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="reddit-comment-bar-trigger"]`,
    )!;
    modeBtn.click();
    const popover = document.querySelector<HTMLElement>('#fs-reddit-comment-popover')!;
    expect(popover.hidden).toBe(false);
    const antiSpamRadio = [...popover.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent === 'Anti-Spam',
    )!;
    antiSpamRadio.click();
    await vi.waitFor(async () => {
      const saved = ((await store.get(optionsKey)) as Record<string, unknown> | undefined) ?? {};
      expect(saved[REDDIT_COMMENTS_MATCH_POSTS_KEY]).toBe(false);
      expect(saved[REDDIT_COMMENT_SHIELD_KEYS.emojiMode]).toBe('emoji-only');
      expect(emojiComment.getAttribute(HIDDEN_ATTR)).toBe('none');
    });

    // Same-thread `?sort=new` URL tweak keeps the comment bar mounted.
    history.pushState({}, '', '/r/programming/comments/abc123/shadow_dom_post/?sort=new');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await Promise.resolve();
    expect(document.querySelector(`[${OWN_ATTR}="reddit-comment-bar"]`)).not.toBeNull();

    // Navigating away from the post to `/` tears down comment filtering & bar and restores feed dock.
    const feedAd = document.createElement('shreddit-ad-post');
    feedAd.setAttribute('id', 't3_home_ad');
    feedAd.textContent = 'Sponsored Home Ad';
    main.append(feedAd);
    history.pushState({}, '', '/');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(() => {
      expect(document.querySelector(`[${OWN_ATTR}="reddit-comment-bar"]`)).toBeNull();
      expect(childMediaOnly.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(feedAd.getAttribute(HIDDEN_ATTR)).toBe('none');
      expect(document.querySelector(`[${OWN_ATTR}="reddit-feed-dock"]`)).not.toBeNull();
    });
  });
});
