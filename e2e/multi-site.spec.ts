// End-to-end tests of the built multi-site userscript bundle on real Chromium
// against X.com and Instagram fixtures (testing transforming fetch/XHR Network
// Tap, React fiber enrichment, feed filters, zero-flash clutter hiding, shared
// VideoScrubber overlays, and first-class Appearance theming).

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import type { BrowserContext, Page, Route } from '@playwright/test';
import type { Filter } from '../src/core/filter-types';
import { OPTIONS_TITLE } from '../project';
import { CUSTOM_FILTERS_KEY } from '../src/core/filter-types';
import {
  applyThemePreset,
  DEFAULT_THEME_DOCUMENT,
  updateThemeEffects,
} from '../src/core/theming/config';

const ROOT = path.resolve(import.meta.dirname, '..');
const USERSCRIPT = path.join(ROOT, '.output', 'userscript', 'feed-sanity.user.js');
const PAGES = path.join(import.meta.dirname, 'pages');
const CLIP_WEBM = path.join(PAGES, 'videos', 'clip.webm');

const X_ORIGIN = 'https://x.com';
const YOUTUBE_ORIGIN = 'https://www.youtube.com';
const IG_ORIGIN = 'https://www.instagram.com';
const GMAIL_ORIGIN = 'https://mail.google.com';
const REDDIT_ORIGIN = 'https://www.reddit.com';
const HN_ORIGIN = 'https://news.ycombinator.com';
const TRUTHSOCIAL_ORIGIN = 'https://truthsocial.com';

async function installUserscriptHarness(
  page: Page,
  initialStore: Record<string, unknown>,
  cookies: string,
): Promise<void> {
  if (!existsSync(USERSCRIPT)) {
    throw new Error(`${USERSCRIPT} is missing. Run \`pnpm build:userscript\` first.`);
  }
  const bundle = readFileSync(USERSCRIPT, 'utf8');

  // Install GM.* storage + menu command shim backed by sessionStorage so saves survive page.reload().
  // Guard top-frame only so child iframes respect the userscript's `@noframes` directive.
  await page.addInitScript(
    ({ initial, cookieStr }) => {
      if (globalThis.self !== globalThis.top) {
        return;
      }
      const STORAGE_KEY = '__fs_e2e_gm_store__';
      if (!sessionStorage.getItem(STORAGE_KEY)) {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
      }
      const readAll = (): Record<string, unknown> =>
        JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>;
      const writeAll = (next: Record<string, unknown>): void =>
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));

      const listeners = new Map<
        string,
        Set<(name: string, oldVal: unknown, newVal: unknown, remote: boolean) => void>
      >();

      Object.defineProperty(document, 'cookie', {
        get: () => cookieStr,
        configurable: true,
      });

      const menuCommands = new Map<string, () => void>();
      (globalThis as unknown as Record<string, unknown>).__openFeedSanityOptions = () => {
        for (const [caption, fn] of menuCommands) {
          if (/options/i.test(caption)) {
            fn();
            return;
          }
        }
        menuCommands.values().next().value?.();
      };

      (globalThis as unknown as Record<string, unknown>).GM = {
        getValue: async (key: string) => readAll()[key],
        setValue: async (key: string, value: unknown) => {
          const all = readAll();
          const prev = all[key];
          all[key] = value;
          writeAll(all);
          for (const cb of listeners.get(key) ?? []) {
            cb(key, prev, value, false);
          }
        },
        registerMenuCommand: (caption: string, onClick: () => void) => {
          menuCommands.set(caption, onClick);
        },
      };
      (globalThis as unknown as Record<string, unknown>).GM_addValueChangeListener = (
        key: string,
        cb: (name: string, oldVal: unknown, newVal: unknown, remote: boolean) => void,
      ) => {
        let set = listeners.get(key);
        if (!set) {
          set = new Set();
          listeners.set(key, set);
        }
        set.add(cb);
      };
    },
    { initial: initialStore, cookieStr: cookies },
  );

  // Execute the built production userscript in the top frame at document_start (`@noframes`).
  await page.addInitScript({
    content: `if (globalThis.self === globalThis.top) {\n${bundle}\n}`,
  });
}

async function routeMultiSite(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  if (url.pathname === '/clip.webm') {
    await route.fulfill({ path: CLIP_WEBM, contentType: 'video/webm' });
    return;
  }
  if (url.origin === X_ORIGIN) {
    if (url.pathname === '/home') {
      await route.fulfill({
        path: path.join(PAGES, 'x', 'home.html'),
        contentType: 'text/html',
      });
      return;
    }
    if (url.pathname.startsWith('/i/api/graphql/')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            home: {
              home_timeline_urt: {
                instructions: [
                  {
                    type: 'TimelineAddEntries',
                    entries: [
                      { entryId: 'tweet-organic-1', content: { itemContent: {} } },
                      { entryId: 'promoted-tweet-ad-2', content: { itemContent: {} } },
                      {
                        entryId: 'tweet-ad-meta-3',
                        content: { itemContent: { promotedMetadata: { id: 'imp-1' } } },
                      },
                    ],
                  },
                  {
                    type: 'TimelineAddToModule',
                    moduleItems: [
                      { entryId: 'reply-ok', item: { itemContent: {} } },
                      {
                        entryId: 'reply-ad',
                        item: { itemContent: { promotedMetadata: { id: 'imp-2' } } },
                      },
                    ],
                  },
                ],
              },
            },
          },
        }),
      });
      return;
    }
  }
  if (url.origin === IG_ORIGIN) {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      await route.fulfill({
        path: path.join(PAGES, 'instagram', 'index.html'),
        contentType: 'text/html',
      });
      return;
    }
    if (url.pathname.startsWith('/api/v1/feed/timeline/')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          feed_items: [
            { media_or_ad: { code: 'NETAD888', product_type: 'ad' } },
            { media_or_ad: { code: 'ORG12345', product_type: 'feed' } },
          ],
        }),
      });
      return;
    }
  }
  if (url.origin === GMAIL_ORIGIN) {
    // Serve Gmail with REAL browser-enforced strict Trusted Types CSP!
    const headers = { 'content-security-policy': "require-trusted-types-for 'script'" };
    if (url.pathname.startsWith('/mail/u/')) {
      await route.fulfill({
        path: path.join(PAGES, 'gmail', 'index.html'),
        contentType: 'text/html',
        headers,
      });
      return;
    }
    if (url.pathname === '/compose-frame.html') {
      await route.fulfill({
        path: path.join(PAGES, 'gmail', 'compose-frame.html'),
        contentType: 'text/html',
        headers,
      });
      return;
    }
  }
  if (url.origin === YOUTUBE_ORIGIN) {
    // Serve YouTube with REAL browser-enforced strict Trusted Types CSP!
    const headers = { 'content-security-policy': "require-trusted-types-for 'script'" };
    if (url.pathname === '/' || url.pathname === '/index.html') {
      await route.fulfill({
        path: path.join(PAGES, 'youtube', 'index.html'),
        contentType: 'text/html',
        headers,
      });
      return;
    }
    if (url.pathname === '/live_chat.html') {
      await route.fulfill({
        path: path.join(PAGES, 'youtube', 'live_chat.html'),
        contentType: 'text/html',
        headers,
      });
      return;
    }
  }
  if (url.origin === REDDIT_ORIGIN && (url.pathname === '/' || url.pathname === '/index.html')) {
    await route.fulfill({
      path: path.join(PAGES, 'reddit', 'index.html'),
      contentType: 'text/html',
    });
    return;
  }
  if (url.origin === HN_ORIGIN) {
    // Serve Hacker News with its real strict CSP (`default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'`).
    const headers = {
      'content-security-policy':
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self'; frame-ancestors 'self'",
    };
    if (url.pathname === '/item') {
      await route.fulfill({
        path: path.join(PAGES, 'hackernews', 'item.html'),
        contentType: 'text/html',
        headers,
      });
      return;
    }
    if (url.pathname === '/' || url.pathname === '/news' || url.pathname === '/index.html') {
      await route.fulfill({
        path: path.join(PAGES, 'hackernews', 'index.html'),
        contentType: 'text/html',
        headers,
      });
      return;
    }
  }
  if (url.origin === TRUTHSOCIAL_ORIGIN) {
    // Serve Truth Social with its real strict script/font CSP (no unsafe-inline scripts, no blob: scripts).
    const headers = {
      'content-security-policy':
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' https: data: blob:; media-src 'self' https: data: blob:; connect-src 'self'",
    };
    if (/^\/@[^/]+\/posts\/\d+$/.test(url.pathname)) {
      await route.fulfill({
        path: path.join(PAGES, 'truthsocial', 'post.html'),
        contentType: 'text/html',
        headers,
      });
      return;
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      await route.fulfill({
        path: path.join(PAGES, 'truthsocial', 'index.html'),
        contentType: 'text/html',
        headers,
      });
      return;
    }
  }
  await route.abort('blockedbyclient');
}

test.describe('multi-site E2E (X.com and Instagram)', () => {
  let context: BrowserContext;

  test.beforeAll(async () => {
    context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    });
    await context.route('**/*', routeMultiSite);
  });

  test.afterAll(async () => {
    await context.close();
  });

  test('X.com: strips promoted fetch/XHR entries, filters tweets, hides clutter, defaults to Following, mounts video scrubber, and themes live', async () => {
    const page = await context.newPage();
    try {
      await installUserscriptHarness(
        page,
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
          },
        },
        'twid=u%3D424242',
      );

      await page.goto(`${X_ORIGIN}/home`);

      // Following tab is clicked once automatically.
      await expect
        .poll(() =>
          page.evaluate(
            () => (globalThis as unknown as { __followingClicked?: number }).__followingClicked,
          ),
        )
        .toBe(1);
      await expect(page.locator('#following-tab')).toHaveAttribute('aria-selected', 'true');

      // DOM ad, React-fiber suggested topic, and keyword tweets are hidden; organic stays visible.
      await expect(page.locator('#tweet-organic')).toBeVisible();
      await expect(page.locator('#tweet-dom-ad')).toBeHidden();
      await expect(page.locator('#tweet-fiber-suggested')).toBeHidden();
      await expect(page.locator('#tweet-keyword')).toBeHidden();

      // Zero-flash CSS clutter hiding conceals Grok, Premium, and Sidebar while leaving Explore visible.
      await expect(page.locator('a[href="/i/grok"]')).toBeHidden();
      await expect(page.locator('[data-testid="GrokDrawer"]')).toBeHidden();
      await expect(page.locator('[data-testid="premium-hub-tab"]')).toBeHidden();
      await expect(page.locator('[data-testid="sidebarColumn"]')).toBeHidden();
      await expect(page.locator('[data-testid="AppTabBar_Explore_Link"]')).toBeVisible();

      // Shared VideoScrubber mounts inside `[data-testid="videoPlayer"]`.
      await expect(page.locator('#x-player feed-sanity-ui')).toHaveCount(1);

      // Transforming Network Tap strips promoted entries across BOTH `fetch()` and `XMLHttpRequest`!
      const fetchResult = await page.evaluate(async () => {
        const res = await fetch('/i/api/graphql/e2e/HomeTimeline');
        return { url: res.url, json: await res.json() };
      });
      expect(fetchResult.url).toContain('/i/api/graphql/e2e/HomeTimeline');
      expect(
        fetchResult.json.data.home.home_timeline_urt.instructions[0].entries.map(
          (e: { entryId: string }) => e.entryId,
        ),
      ).toEqual(['tweet-organic-1']);
      expect(
        fetchResult.json.data.home.home_timeline_urt.instructions[1].moduleItems.map(
          (e: { entryId: string }) => e.entryId,
        ),
      ).toEqual(['reply-ok']);

      const xhrResult = await page.evaluate(
        () =>
          new Promise<{ entries: string[] }>((resolve) => {
            const xhr = new XMLHttpRequest();
            xhr.open('GET', '/i/api/graphql/e2e/HomeLatestTimeline');
            xhr.addEventListener('load', () => {
              const parsed = JSON.parse(xhr.responseText);
              resolve({
                entries: parsed.data.home.home_timeline_urt.instructions[0].entries.map(
                  (e: { entryId: string }) => e.entryId,
                ),
              });
            });
            xhr.send();
          }),
      );
      expect(xhrResult.entries).toEqual(['tweet-organic-1']);

      // First-class Appearance theming applies live on X.com, persists across reload, and themes
      // light-on-dark surfaces (Warm Paper on dark-mode X: sticky header, tabs, search pill,
      // sidebar cards, dialogs/menus, bio, ScrollSnap buttons, and async Chat Shadow DOM).
      await page.evaluate(() =>
        (
          globalThis as unknown as { __openFeedSanityOptions: () => void }
        ).__openFeedSanityOptions(),
      );
      const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Appearance' }).click();
      await dialog.getByRole('button', { name: /Warm Paper/i }).click();
      await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
        .toBe('rgb(244, 239, 230)');
      await expect
        .poll(() =>
          page.evaluate(() => {
            const css = (sel: string) => getComputedStyle(document.querySelector(sel)!);
            const chatRoot = document
              .querySelector('#xchat-host')
              ?.shadowRoot?.querySelector('.chat-root');
            return {
              stickyBg: css('#sticky-header-inner').backgroundColor,
              followingTabColor: css('#following-tab > div > div').color,
              scrollPrevBg: css('#scroll-prev').backgroundColor,
              bioColor: css('#profile-bio').color,
              sheetBg: css('#sheet-dialog').backgroundColor,
              sheetText: css('#sheet-dialog span').color,
              menuBg: css('#more-menu').backgroundColor,
              menuText: css('#more-menu span').color,
              searchPillBg: css('#search-pill').backgroundColor,
              searchPillRadius: css('#search-pill').borderRadius,
              searchInputBg: css('#search-input').backgroundColor,
              newsCardBg: css('#news-card').backgroundColor,
              postCtaBg: css('#post-cta').backgroundColor,
              postCtaText: css('#post-cta span').color,
              chatBg: chatRoot ? getComputedStyle(chatRoot).backgroundColor : null,
              chatColor: chatRoot ? getComputedStyle(chatRoot).color : null,
            };
          }),
        )
        .toEqual({
          stickyBg: 'rgba(244, 239, 230, 0.88)',
          followingTabColor: 'rgb(43, 36, 28)',
          scrollPrevBg: 'rgba(253, 250, 244, 0.92)',
          bioColor: 'rgb(43, 36, 28)',
          sheetBg: 'rgb(253, 250, 244)',
          sheetText: 'rgb(43, 36, 28)',
          menuBg: 'rgb(253, 250, 244)',
          menuText: 'rgb(43, 36, 28)',
          searchPillBg: 'rgb(235, 228, 214)',
          searchPillRadius: '9999px',
          searchInputBg: 'rgba(0, 0, 0, 0)',
          newsCardBg: 'rgb(253, 250, 244)',
          postCtaBg: 'rgb(180, 83, 9)',
          postCtaText: 'rgb(255, 255, 255)',
          chatBg: 'rgb(244, 239, 230)',
          chatColor: 'rgb(43, 36, 28)',
        });
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();

      // Open Filtering panel on X.com, create a custom rule from a starter recipe,
      // test it live, and verify the post hides with a revealable note and persists across reload!
      await page.evaluate(() =>
        (
          globalThis as unknown as { __openFeedSanityOptions: () => void }
        ).__openFeedSanityOptions(),
      );
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: /^Filtering/ }).click();
      await dialog.getByRole('button', { name: /Mute posts by keyword/i }).click();
      await dialog.getByRole('textbox', { name: 'Text to look for' }).fill('systems engineering');
      await dialog.getByRole('button', { name: 'Add filter', exact: true }).click();
      await expect(dialog.getByRole('button', { name: 'Mute keyword', exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();

      // `#tweet-organic` is now hidden by our custom Filter Rule with a click-to-reveal note!
      await expect(page.locator('#tweet-organic')).toBeHidden();
      const note = page.locator('button[data-feed-sanity="filter-note"]');
      await expect(note).toBeVisible();
      await note.click();
      await expect(page.locator('#tweet-organic')).toBeVisible();

      // Floating filter dock stays clear of bottom-right host chrome (late-mounted New Chat button
      // and expanded chat drawer) on real Chromium geometry with zero occlusion.
      const xDock = page.locator('[data-feed-sanity="x-feed-dock"]');
      await expect(xDock).toBeVisible();
      await page.evaluate(() => {
        const chatBtn = document.createElement('button');
        chatBtn.id = 'e2e-x-new-chat';
        chatBtn.dataset.testid = 'chat-drawer-main';
        chatBtn.textContent = 'New Chat';
        Object.assign(chatBtn.style, {
          position: 'fixed',
          right: '20px',
          bottom: '20px',
          width: '120px',
          height: '48px',
          zIndex: '1000',
        });
        document.body.append(chatBtn);
      });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const dock = document.querySelector('[data-feed-sanity="x-feed-dock"]')!;
            const btn = document.querySelector('#e2e-x-new-chat')!;
            const dr = dock.getBoundingClientRect();
            const br = btn.getBoundingClientRect();
            const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
            return {
              dockAboveButton: dr.bottom <= br.top - 8,
              buttonUnobstructed: hit === btn,
            };
          }),
        )
        .toEqual({ dockAboveButton: true, buttonUnobstructed: true });

      // Expanding the chat drawer shifts the dock cleanly to the left of the open drawer.
      await page.evaluate(() => {
        const btn = document.querySelector('#e2e-x-new-chat') as HTMLElement;
        btn.style.width = '360px';
        btn.style.height = '440px';
        btn.style.bottom = '0px';
      });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const dock = document.querySelector('[data-feed-sanity="x-feed-dock"]')!;
            const drawer = document.querySelector('#e2e-x-new-chat')!;
            const dr = dock.getBoundingClientRect();
            const wr = drawer.getBoundingClientRect();
            return {
              dockLeftOfDrawer: dr.right <= wr.left - 8,
              dockInsideViewport: dr.left >= 12 && dr.bottom <= globalThis.innerHeight - 12,
            };
          }),
        )
        .toEqual({ dockLeftOfDrawer: true, dockInsideViewport: true });

      // Even an unlabeled bottom-right fixed FAB (no matching obstacle selector) is cleared via `elementsFromPoint`.
      await page.evaluate(() => {
        document.querySelector('#e2e-x-new-chat')?.remove();
        const fab = document.createElement('button');
        fab.id = 'e2e-unlabeled-fab';
        fab.textContent = '+';
        Object.assign(fab.style, {
          position: 'fixed',
          right: '16px',
          bottom: '16px',
          width: '48px',
          height: '48px',
          zIndex: '1000',
        });
        document.body.append(fab);
        globalThis.dispatchEvent(new Event('resize'));
      });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const dock = document.querySelector('[data-feed-sanity="x-feed-dock"]')!;
            const fab = document.querySelector('#e2e-unlabeled-fab')!;
            const dr = dock.getBoundingClientRect();
            const fr = fab.getBoundingClientRect();
            const hit = document.elementFromPoint(fr.left + fr.width / 2, fr.top + fr.height / 2);
            return {
              dockAboveFab: dr.bottom <= fr.top - 8,
              fabUnobstructed: hit === fab,
            };
          }),
        )
        .toEqual({ dockAboveFab: true, fabUnobstructed: true });

      // Toggling a clutter setting (`x_hide_grok` OFF -> ON) automatically recalibrates the dock
      // when CSS hides/reveals a bottom-right host element (`[data-testid="GrokDrawer"]`) in place.
      await page.evaluate(() => {
        document.querySelector('#e2e-unlabeled-fab')?.remove();
        const grokDrawer = document.querySelector<HTMLElement>('[data-testid="GrokDrawer"]');
        if (grokDrawer) {
          Object.assign(grokDrawer.style, {
            position: 'fixed',
            right: '20px',
            bottom: '20px',
            width: '120px',
            height: '48px',
            zIndex: '1000',
          });
        }
        globalThis.dispatchEvent(new Event('resize'));
      });
      // While `x_hide_grok` is ON, GrokDrawer is hidden (`display: none !important`) so dock sits at `20px`.
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              document.querySelector<HTMLElement>('[data-feed-sanity="x-feed-dock"]')?.style.bottom,
          ),
        )
        .toBe('20px');

      // Toggle `Hide Grok` OFF in Settings -> GrokDrawer appears -> dock lifts above it automatically!
      await page.evaluate(() =>
        (
          globalThis as unknown as { __openFeedSanityOptions: () => void }
        ).__openFeedSanityOptions(),
      );
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: /^Timeline & Clutter/ }).click();
      const grokSwitch = dialog.getByRole('checkbox', { name: /Grok/i });
      await expect(grokSwitch).toBeChecked();
      await grokSwitch.uncheck();
      await expect(page.locator('[data-testid="GrokDrawer"]')).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const dock = document.querySelector('[data-feed-sanity="x-feed-dock"]')!;
            const grok = document.querySelector('[data-testid="GrokDrawer"]')!;
            const dr = dock.getBoundingClientRect();
            const gr = grok.getBoundingClientRect();
            return dr.bottom <= gr.top - 8;
          }),
        )
        .toBe(true);

      // Toggle `Hide Grok` back ON -> GrokDrawer hides -> dock glides back down to `20px`!
      await grokSwitch.check();
      await expect(page.locator('[data-testid="GrokDrawer"]')).toBeHidden();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              document.querySelector<HTMLElement>('[data-feed-sanity="x-feed-dock"]')?.style.bottom,
          ),
        )
        .toBe('20px');
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();

      await page.reload();
      await expect(page.locator('#tweet-organic')).toBeHidden();
      await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
        .toBe('rgb(244, 239, 230)');
      await expect
        .poll(() =>
          page.evaluate(() => {
            const chatRoot = document
              .querySelector('#xchat-host')
              ?.shadowRoot?.querySelector('.chat-root');
            return chatRoot ? getComputedStyle(chatRoot).backgroundColor : null;
          }),
        )
        .toBe('rgb(244, 239, 230)');
    } finally {
      await page.close();
    }
  });

  test('Instagram: filters DOM + Network Tap ads/suggested/keywords, hides nav clutter, mounts scrubber, and themes RGB triplets live', async () => {
    const page = await context.newPage();
    try {
      await installUserscriptHarness(
        page,
        {
          'v2/sites': { instagram: true },
          'v2/instagram/999000/options': {
            ig_hide_sponsored: true,
            ig_hide_suggested: true,
            ig_keywords: 'crypto\n',
            ig_hide_reels_nav: true,
            ig_hide_threads_nav: true,
            ig_video_scrubber: true,
          },
          'v2/instagram/999000/theme': applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'),
        },
        'ds_user_id=999000',
      );

      await page.goto(`${IG_ORIGIN}/`);

      // DOM sponsored, suggested, and keyword posts are hidden; organic post stays visible.
      await expect(page.locator('#ig-organic')).toBeVisible();
      await expect(page.locator('#ig-sponsored')).toBeHidden();
      await expect(page.locator('#ig-suggested')).toBeHidden();
      await expect(page.locator('#ig-keyword')).toBeHidden();

      // Reels and Threads nav items are hidden while Explore stays visible.
      await expect(page.locator('#nav-reels')).toBeHidden();
      await expect(page.locator('#nav-threads')).toBeHidden();
      await expect(page.locator('#nav-explore')).toBeVisible();

      // Shared VideoScrubber and DownloadButton mount directly inside `#ig-player` above the
      // z-index:0 inner wrapper and sibling `role="presentation"` click-capture layer, so clicking
      // the scrubber seeks!
      await expect(page.locator('#ig-player > feed-sanity-ui')).toHaveCount(2);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const v = document.querySelector('#ig-player video') as HTMLVideoElement | null;
            return Boolean(v && Number.isFinite(v.duration) && v.duration > 0);
          }),
        )
        .toBe(true);
      await expect(page.locator('#ig-player > feed-sanity-ui .zone')).toBeVisible();

      const scrubberBox = await page.locator('#ig-player > feed-sanity-ui .zone').boundingBox();
      expect(scrubberBox).not.toBeNull();
      if (scrubberBox) {
        const clickPoint = {
          x: scrubberBox.x + scrubberBox.width * 0.6,
          y: scrubberBox.y + scrubberBox.height / 2,
        };
        const hitTag = await page.evaluate(
          ({ x, y }) => document.elementsFromPoint(x, y)[0]?.tagName,
          clickPoint,
        );
        expect(hitTag).toBe('FEED-SANITY-UI');

        await page.mouse.click(clickPoint.x, clickPoint.y);
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                (document.querySelector('#ig-player video') as HTMLVideoElement | null)
                  ?.currentTime ?? 0,
            ),
          )
          .toBeGreaterThan(0.5);
      }

      // Instagram `--ig-primary-background` RGB triplet theme compiles onto `.__fb-dark-mode` and paints body background!
      await expect
        .poll(() =>
          page.evaluate(() => ({
            triplet: getComputedStyle(document.documentElement)
              .getPropertyValue('--ig-primary-background')
              .trim(),
            bg: getComputedStyle(document.body).backgroundColor,
          })),
        )
        .toEqual({
          triplet: '30, 30, 46',
          bg: 'rgb(30, 30, 46)',
        });

      // Ensure `#ig-net-ad` starts visible and MAIN-world NetworkTap has patched `fetch`
      // before triggering the timeline API call.
      await expect(page.locator('#ig-net-ad')).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () => !Function.prototype.toString.call(globalThis.fetch).includes('[native code]'),
          ),
        )
        .toBe(true);

      // Triggering an Instagram timeline API fetch lets passive Network Tap index `NETAD888` as an ad and hide `#ig-net-ad` live!
      await page.evaluate(async () => {
        const res = await fetch('/api/v1/feed/timeline/');
        await res.json();
      });
      await expect(page.locator('#ig-net-ad')).toBeHidden();
    } finally {
      await page.close();
    }
  });

  test('Gmail: runs under real Chromium Trusted Types CSP, filters inbox ads/keywords, hides workspace clutter, and propagates live themes into same-origin iframes', async () => {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await installUserscriptHarness(
        page,
        {
          'v2/sites': { gmail: true },
          'v2/gmail/u0/options': {
            gmail_hide_ads: true,
            gmail_keywords: 'crypto\n',
            gmail_hide_side_panel: true,
            gmail_hide_chat_meet: true,
            gmail_hide_gemini: true,
          },
        },
        '',
      );

      await page.goto(`${GMAIL_ORIGIN}/mail/u/0/#inbox`);

      // Organic email + email whose subject says "Ad" stay visible; promo ad + keyword rows are hidden.
      await expect(page.locator('#row-organic')).toBeVisible();
      await expect(page.locator('#row-subject-ad')).toBeVisible();
      await expect(page.locator('#row-promo-ad')).toBeHidden();
      await expect(page.locator('#row-newsletter')).toBeHidden();

      // Workspace clutter hidden while Category tabs stay visible when toggled off.
      await expect(page.locator('#side-panel')).toBeHidden();
      await expect(page.locator('#nav-chat')).toBeHidden();
      await expect(page.locator('#btn-gemini')).toBeHidden();
      await expect(page.locator('#category-tabs')).toBeVisible();

      // Open Shadow-DOM Options dialog under strict Trusted Types CSP and preview + save Catppuccin Mocha.
      await page.evaluate(() =>
        (
          globalThis as unknown as { __openFeedSanityOptions: () => void }
        ).__openFeedSanityOptions(),
      );
      const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Appearance' }).click();
      await dialog.getByRole('button', { name: /Catppuccin Mocha/i }).click();

      // Also verify the redesigned Inbox Filtering panel renders cleanly under strict Trusted Types CSP!
      await dialog.getByRole('button', { name: /^Inbox Filtering/ }).click();
      await expect(dialog.getByText('Start from a recipe')).toBeVisible();
      await dialog.getByRole('button', { name: 'Appearance' }).click();

      // Both Gmail's main document AND the same-origin `#compose-frame` iframe receive the live theme!
      await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
        .toBe('rgb(30, 30, 46)');
      const frame = page.frameLocator('#compose-frame');
      await expect
        .poll(() => frame.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe('rgb(30, 30, 46)');

      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();

      // Full reload under real Trusted Types CSP persists the theme across main doc + iframe with zero errors.
      await page.reload();
      await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
        .toBe('rgb(30, 30, 46)');
      await expect
        .poll(() => frame.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe('rgb(30, 30, 46)');
      expect(pageErrors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test('Reddit (Shreddit): filters nested & late-attached Shadow DOM posts, redacts Shadow DOM text with live hit counters, hides Shadow clutter, mounts 3-level Shadow video scrubber, and themes Shadow Roots live', async () => {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await installUserscriptHarness(
        page,
        {
          'v2/sites': { reddit: true },
          'v2/reddit/loid-e2ereddit123/options': {
            reddit_hide_sponsored: true,
            reddit_hide_suggested: true,
            reddit_keywords: 'airdrop\n',
            reddit_hide_sidebar: true,
            reddit_hide_promos: true,
            reddit_video_scrubber: true,
          },
          [`v2/reddit/loid-e2ereddit123/${CUSTOM_FILTERS_KEY}`]: [
            {
              id: 'f-e2e-redact',
              name: 'Redact secret phrase',
              enabled: true,
              join: 'all',
              stopAfter: false,
              conditions: [
                { kind: 'text', part: 'subreddit', test: 'contains', values: ['r/programming'] },
              ],
              actions: [{ kind: 'replace', find: 'secret-sauce', replaceWith: '[REDACTED]' }],
            } satisfies Filter,
          ],
        },
        'loid=e2ereddit123.1.1700000000',
      );

      await page.goto(`${REDDIT_ORIGIN}/`);

      // Nested Shadow DOM posts: organic stays visible; DOM ad, SSR hydration ad, recommended, and late-attached keyword post hide!
      const feed = page.locator('#shreddit-feed');
      await expect(feed.locator('#t3_org1')).toBeVisible();
      await expect(feed.locator('#t3_dom_ad')).toBeHidden();
      await expect(feed.locator('#t3_hydr_ad')).toBeHidden();
      await expect(feed.locator('#t3_rec1')).toBeHidden();
      await expect(feed.locator('#t3_late_kw')).toBeHidden();

      // Clutter hidden in BOTH light DOM (#right-sidebar-container) AND inside open Shadow Root (faceplate-banner[data-testid="promo"])!
      await expect(page.locator('#right-sidebar-container')).toBeHidden();
      await expect(feed.locator('faceplate-banner[data-testid="promo"]')).toBeHidden();

      // Reversible `replace` filter redacted text inside 2nd-level nested Shadow Root!
      await expect(feed.locator('#t3_org1 .post-body')).toHaveText(
        'Clean architecture with [REDACTED] zero polling.',
      );

      // VideoScrubber mounted inside 3rd-level `<shreddit-player>` open Shadow Root!
      await expect(feed.locator('#t3_org1 shreddit-player feed-sanity-ui')).toHaveCount(1);

      // Open Options: check Filters live hit counter pill ("1 matched"), Data tab, and live Shadow DOM Appearance theming!
      await page.evaluate(() =>
        (
          globalThis as unknown as { __openFeedSanityOptions: () => void }
        ).__openFeedSanityOptions(),
      );
      const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
      await expect(dialog).toBeVisible();

      await dialog.getByRole('button', { name: /^Filtering/ }).click();
      await expect(
        dialog.getByRole('button', { name: 'Redact secret phrase', exact: true }),
      ).toBeVisible();
      await expect(dialog.getByText('1 matched')).toBeVisible();

      await dialog.getByRole('button', { name: 'Backup & Reset' }).click();
      await expect(dialog.getByRole('button', { name: /Download JSON/i })).toBeVisible();

      await dialog.getByRole('button', { name: 'Appearance' }).click();
      await dialog.getByRole('button', { name: /Catppuccin Mocha/i }).click();

      // Both light DOM body AND 2nd-level nested `.post-card` inside `t3_org1`'s Shadow Root update live!
      await expect
        .poll(() =>
          page.evaluate(() => {
            const postCard = document
              .querySelector('#shreddit-feed')
              ?.shadowRoot?.querySelector('#t3_org1')
              ?.shadowRoot?.querySelector('.post-card');
            return {
              bodyBg: getComputedStyle(document.body).backgroundColor,
              cardBg: postCard ? getComputedStyle(postCard).backgroundColor : null,
            };
          }),
        )
        .toEqual({
          bodyBg: 'rgb(30, 30, 46)',
          cardBg: 'rgb(38, 38, 55)',
        });

      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();

      // Full reload persists live Shadow DOM theming, redaction, and late-shadow filtering cleanly.
      await page.reload();
      await expect(feed.locator('#t3_late_kw')).toBeHidden();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const postCard = document
              .querySelector('#shreddit-feed')
              ?.shadowRoot?.querySelector('#t3_org1')
              ?.shadowRoot?.querySelector('.post-card');
            return postCard ? getComputedStyle(postCard).backgroundColor : null;
          }),
        )
        .toBe('rgb(38, 38, 55)');
      expect(pageErrors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test('YouTube: filters ads/Mixes/watched cards, hides Shorts & AI Ask, auto-mutes ads, and themes & filters same-origin Live Chat under strict Trusted Types CSP', async () => {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await installUserscriptHarness(
        page,
        {
          'v2/youtube/anonymous/options': {
            yt_hide_sponsored: true,
            yt_hide_suggested: true,
            yt_hide_watched: true,
            yt_hide_shorts: true,
            yt_hide_ai_ask: true,
            yt_ad_auto_mute: true,
            yt_hide_chat_paid: true,
            yt_chat_emoji_mode: 'limit',
            yt_chat_emoji_spam_max: 3,
            yt_chat_min_words: 2,
            yt_chat_keywords: 'spam\n',
          },
          'v2/youtube/anonymous/theme': applyThemePreset(
            DEFAULT_THEME_DOCUMENT,
            'catppuccin-mocha',
          ),
        },
        '',
      );

      await page.goto(`${YOUTUBE_ORIGIN}/`);

      // Feed filtering: organic card stays visible; ad (inner lockup without componentProps!), Mix (RD*), and watched card hide.
      await expect(page.locator('#card-organic')).toBeVisible();
      await expect(page.locator('#card-ad')).toBeHidden();
      await expect(page.locator('#card-mix')).toBeHidden();
      await expect(page.locator('#card-watched')).toBeHidden();

      // Clutter removal: Shorts shelf + nav link hidden; AI Ask hidden while Save stays visible!
      // Watch recommendations and comments stay visible by default unless explicitly opted in.
      await expect(page.locator('#shorts-shelf-section')).toBeHidden();
      await expect(page.locator('#nav-shorts')).toBeHidden();
      await expect(page.locator('#guide-shorts')).toBeHidden();
      await expect(page.locator('#guide-channel')).toBeVisible();
      await expect(page.locator('#btn-ask')).toBeHidden();
      await expect(page.locator('#btn-search-ask')).toBeHidden();
      await expect(page.locator('#btn-search')).toBeVisible();
      await expect(page.locator('#btn-save')).toBeVisible();
      await expect(page.locator('#watch-related-organic')).toBeVisible();
      await expect(page.locator('ytd-comments#comments')).toBeVisible();

      // Watch player ad-break auto-mute & restore on `#movie_player.ad-showing`.
      await page.evaluate(() => {
        const player = document.querySelector('#movie_player');
        player?.classList.add('ad-showing', 'ad-interrupting');
      });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const v = document.querySelector('#movie_player video') as HTMLVideoElement | null;
            return Boolean(v?.muted);
          }),
        )
        .toBe(true);
      await page.evaluate(() => {
        const player = document.querySelector('#movie_player');
        player?.classList.remove('ad-showing', 'ad-interrupting');
      });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const v = document.querySelector('#movie_player video') as HTMLVideoElement | null;
            return Boolean(v?.muted);
          }),
        )
        .toBe(false);

      // Same-origin Live Chat iframe: spam, emoji-only (`<img>` & Unicode, 0 words), short (< 2 words),
      // emoji-spam (> 3), and paid rows hide; multi-word mixed text+emoji (<= 3), normal rows & pinned copy stay visible!
      const chatFrame = page.frameLocator('#chatframe');
      await expect(chatFrame.locator('#chat-spam')).toBeHidden();
      await expect(chatFrame.locator('#chat-emoji-unicode')).toBeHidden();
      await expect(chatFrame.locator('#chat-emoji-img')).toBeHidden();
      await expect(chatFrame.locator('#chat-emoji-spam')).toBeHidden();
      await expect(chatFrame.locator('#chat-short-word')).toBeHidden();
      await expect(chatFrame.locator('#chat-emoji-three')).toBeHidden();
      await expect(chatFrame.locator('#chat-numbers')).toBeHidden();
      await expect(chatFrame.locator('#chat-super')).toBeHidden();
      await expect(chatFrame.locator('#chat-super-sticker')).toBeHidden();
      await expect(chatFrame.locator('#chat-ticker')).toBeHidden();
      await expect(chatFrame.locator('#chat-emoji-mixed')).toBeVisible();
      await expect(chatFrame.locator('#chat-ok')).toBeVisible();
      await expect(chatFrame.locator('#pinned-copy')).toBeVisible();

      // Anti-jitter pre-hide stylesheet is active, `#item-offset` matches `#items`, and newly appended
      // rows start synchronously at 0px (`display: none`) before MutationObserver runs so spam never
      // bumps `#items` height while normal rows reveal cleanly and update `#item-offset`.
      await expect
        .poll(() =>
          page.evaluate(() => {
            const doc = (document.querySelector('#chatframe') as HTMLIFrameElement | null)
              ?.contentDocument;
            const items = doc?.querySelector('#items');
            const offset = doc?.querySelector('#item-offset') as HTMLElement | null;
            return {
              hasPrehideStyle: Boolean(doc?.querySelector('#feed_sanity_yt_chat_prehide')),
              synced: Boolean(items && offset && offset.style.height === `${items.clientHeight}px`),
            };
          }),
        )
        .toEqual({ hasPrehideStyle: true, synced: true });

      const syncPrehideCheck = await page.evaluate(() => {
        const frame = document.querySelector('#chatframe') as HTMLIFrameElement;
        const doc = frame.contentDocument!;
        const items = doc.querySelector('#items')!;
        const beforeItemsH = items.clientHeight;
        const spamRow = doc.createElement('yt-live-chat-text-message-renderer');
        spamRow.id = 'chat-dynamic-spam';
        const spamMsg = doc.createElement('span');
        spamMsg.id = 'message';
        spamMsg.textContent = 'Hype 🔥🔥🔥🔥';
        spamRow.append(spamMsg);
        items.append(spamRow);
        const spamSyncDisplay = doc.defaultView!.getComputedStyle(spamRow).display;
        const spamSyncHeight = spamRow.offsetHeight;
        const afterSpamItemsH = items.clientHeight;

        const okRow = doc.createElement('yt-live-chat-text-message-renderer');
        okRow.id = 'chat-dynamic-ok';
        const okMsg = doc.createElement('span');
        okMsg.id = 'message';
        okMsg.textContent = 'Dynamic normal message';
        okRow.append(okMsg);
        items.append(okRow);
        const okSyncDisplay = doc.defaultView!.getComputedStyle(okRow).display;
        const okSyncHeight = okRow.offsetHeight;
        return {
          beforeItemsH,
          afterSpamItemsH,
          spamSyncDisplay,
          spamSyncHeight,
          okSyncDisplay,
          okSyncHeight,
        };
      });
      expect(syncPrehideCheck).toEqual({
        beforeItemsH: syncPrehideCheck.beforeItemsH,
        afterSpamItemsH: syncPrehideCheck.beforeItemsH,
        spamSyncDisplay: 'none',
        spamSyncHeight: 0,
        okSyncDisplay: 'none',
        okSyncHeight: 0,
      });

      await expect(chatFrame.locator('#chat-dynamic-spam')).toBeHidden();
      await expect(chatFrame.locator('#chat-dynamic-ok')).toBeVisible();

      // Verify the unified floating Live Chat dock mounts inside the real Chromium same-origin
      // iframe, exposes emoji limit + min-words steppers, pauses via "Show all", and resumes cleanly.
      await page.locator('#chatframe').scrollIntoViewIfNeeded();
      const chatDock = chatFrame.locator('[data-feed-sanity="yt-chat-dock"]');
      await expect(chatDock).toBeVisible();
      await chatFrame.locator('[data-feed-sanity="yt-chat-dock-trigger"]').click();
      const chatPopover = chatFrame.locator('#fs-yt-chat-popover');
      await expect(chatPopover).toBeVisible();
      await expect(chatPopover).toContainText('Max emojis');
      await expect(chatPopover).toContainText('Min written words');
      await chatFrame.locator('[data-feed-sanity="yt-chat-pop-reveal"]').click();
      await expect(chatFrame.locator('#chat-spam')).toBeVisible();
      await expect(chatFrame.locator('#chat-emoji-unicode')).toBeVisible();
      await expect(chatFrame.locator('#chat-short-word')).toBeVisible();
      await chatFrame.locator('[data-feed-sanity="yt-chat-pop-reveal"]').click();
      await expect(chatFrame.locator('#chat-spam')).toBeHidden();
      await expect(chatFrame.locator('#chat-emoji-unicode')).toBeHidden();
      await expect(chatFrame.locator('#chat-short-word')).toBeHidden();
      // Stepping Min written words down from 2 -> 1 -> Off reveals 1-word rows while keeping emoji-spam (> 3) hidden!
      const decMinWords = chatPopover.getByRole('button', {
        name: 'Decrease minimum written words',
      });
      await decMinWords.click();
      await expect(chatFrame.locator('#chat-short-word')).toBeVisible();
      await expect(chatFrame.locator('#chat-emoji-three')).toBeVisible();
      await expect(chatFrame.locator('#chat-numbers')).toBeVisible();
      await expect(chatFrame.locator('#chat-emoji-img')).toBeHidden();
      await expect(chatFrame.locator('#chat-emoji-spam')).toBeHidden();
      // Restore min_words back to 2 so `#items` height matches the expected post-append growth.
      await chatPopover.getByRole('button', { name: 'Increase minimum written words' }).click();
      await expect(chatFrame.locator('#chat-short-word')).toBeHidden();
      await chatFrame.locator('[data-feed-sanity="yt-chat-dock-trigger"]').click();
      await expect(chatPopover).toBeHidden();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const doc = (document.querySelector('#chatframe') as HTMLIFrameElement)
              .contentDocument!;
            const items = doc.querySelector('#items')!;
            const offset = doc.querySelector('#item-offset') as HTMLElement;
            return {
              offsetMatchesItems: offset.style.height === `${items.clientHeight}px`,
              itemsGrewByOneRow: items.clientHeight,
            };
          }),
        )
        .toEqual({
          offsetMatchesItems: true,
          itemsGrewByOneRow: syncPrehideCheck.beforeItemsH + 40,
        });

      // `--yt-sys-color-baseline--base-background` theme applied live to both YouTube main page and Live Chat iframe!
      await expect
        .poll(() =>
          page.evaluate(() => ({
            mainBg: getComputedStyle(document.body).backgroundColor,
            chatHasTheme: Boolean(
              (
                document.querySelector('#chatframe') as HTMLIFrameElement | null
              )?.contentDocument?.querySelector('#feed_sanity_user_theme'),
            ),
          })),
        )
        .toEqual({
          mainBg: 'rgb(30, 30, 46)',
          chatHasTheme: true,
        });

      expect(pageErrors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test('YouTube: live theme hugs the rounded search pill, offsets masthead ribbon, avoids double card finishes, suppresses lockup hover halo, rounds Show more, and keeps hover active over #video-preview', async () => {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      const liveThemeDoc = updateThemeEffects(
        applyThemePreset(DEFAULT_THEME_DOCUMENT, 'event-horizon'),
        { surface: 'snowcap' },
      );
      await installUserscriptHarness(
        page,
        {
          'v2/youtube/anonymous/theme': liveThemeDoc,
        },
        '',
      );

      await page.goto(`${YOUTUBE_ORIGIN}/`);
      const textarea = page.locator('yt-searchbox textarea');
      await expect(textarea).toBeVisible();
      await textarea.click();

      await expect
        .poll(() =>
          page.evaluate(() => {
            const host = document.querySelector('yt-searchbox');
            const pill = document.querySelector('yt-searchbox .ytSearchboxComponentInputBox');
            const field = document.querySelector('yt-searchbox textarea');
            const masthead = document.querySelector('ytd-masthead');
            const mastheadBg = document.querySelector('#background.ytd-masthead');
            const pageManager = document.querySelector('ytd-page-manager');
            const richCard = document.querySelector('#card-organic');
            const nestedLockup = document.querySelector('#lockup-organic');
            const relatedLockup = document.querySelector('#watch-related-organic');
            const watchDescription = document.querySelector(
              'ytd-watch-metadata #description.ytd-watch-metadata',
            );
            if (
              !host ||
              !pill ||
              !field ||
              !masthead ||
              !mastheadBg ||
              !pageManager ||
              !richCard ||
              !nestedLockup ||
              !relatedLockup ||
              !watchDescription
            ) {
              return null;
            }
            const hostStyle = getComputedStyle(host);
            const pillStyle = getComputedStyle(pill);
            const fieldStyle = getComputedStyle(field);
            const richCardStyle = getComputedStyle(richCard);
            const richCardBeforeStyle = getComputedStyle(richCard, '::before');
            const nestedLockupStyle = getComputedStyle(nestedLockup);
            const descStyle = getComputedStyle(watchDescription);
            return {
              hostBg: hostStyle.backgroundColor,
              hostShadow: hostStyle.boxShadow,
              pillRadius: pillStyle.borderRadius,
              pillHasShadow: pillStyle.boxShadow !== 'none',
              fieldShadow: fieldStyle.boxShadow,
              fieldOutlineStyle: fieldStyle.outlineStyle,
              mastheadPaddingTop: getComputedStyle(masthead).paddingTop,
              mastheadBgHeight: getComputedStyle(mastheadBg).height,
              pageManagerMarginTop: getComputedStyle(pageManager).marginTop,
              richCardRadius: richCardStyle.borderRadius,
              richCardHasFinish: richCardStyle.boxShadow !== 'none',
              richCardBeforeHasIcicles:
                richCardBeforeStyle.backgroundImage.includes('conic-gradient'),
              richCardBeforeHeight: richCardBeforeStyle.height,
              richCardBeforeZIndex: richCardBeforeStyle.zIndex,
              richCardBeforePointerEvents: richCardBeforeStyle.pointerEvents,
              richCardBeforeRadius: richCardBeforeStyle.borderRadius,
              nestedLockupShadow: nestedLockupStyle.boxShadow,
              nestedLockupBg: nestedLockupStyle.backgroundColor,
              relatedLockupHasFinish: getComputedStyle(relatedLockup).boxShadow !== 'none',
              watchDescHasSnowcapShadow: descStyle.boxShadow !== 'none',
              watchDescHasSnowcapDrift: descStyle.backgroundImage.includes('radial-gradient'),
            };
          }),
        )
        .toEqual({
          hostBg: 'rgba(0, 0, 0, 0)',
          hostShadow: 'none',
          pillRadius: '40px',
          pillHasShadow: true,
          fieldShadow: 'none',
          fieldOutlineStyle: 'none',
          mastheadPaddingTop: '3px',
          mastheadBgHeight: '59px',
          pageManagerMarginTop: '59px',
          richCardRadius: '12px',
          richCardHasFinish: true,
          richCardBeforeHasIcicles: true,
          richCardBeforeHeight: '24px',
          richCardBeforeZIndex: '1',
          richCardBeforePointerEvents: 'none',
          richCardBeforeRadius: '12px 12px 0px 0px',
          nestedLockupShadow: 'none',
          nestedLockupBg: 'rgba(0, 0, 0, 0)',
          relatedLockupHasFinish: true,
          watchDescHasSnowcapShadow: true,
          watchDescHasSnowcapDrift: true,
        });

      // Hovering a Home card paints `feedHover` inset shadows on `ytd-rich-item-renderer::after`
      // (`z-index: 2`, `pointer-events: none`) above flush thumbnails and inline previews while
      // preserving the card's resting Snowcap `box-shadow` and never styling nested lockups.
      // YouTube's random-color `-12px` lockup hover halo is suppressed while the nested `⋮` menu
      // button halo stays intact, and rich-shelf "Show more" stays rounded to a pill.
      const readCardHoverState = () =>
        page.evaluate(() => {
          const card = document.querySelector('#card-organic');
          if (!card) {
            return null;
          }
          const cardStyle = getComputedStyle(card);
          const afterStyle = getComputedStyle(card, '::after');
          return {
            matchesNativeHover: card.matches(':hover'),
            cardShadow: cardStyle.boxShadow,
            afterContent: afterStyle.content,
            afterShadow: afterStyle.boxShadow,
            afterPointerEvents: afterStyle.pointerEvents,
            afterPosition: afterStyle.position,
            afterZIndex: afterStyle.zIndex,
          };
        });
      const restingState = await readCardHoverState();
      expect(restingState?.afterShadow).toBe('none');
      await page.locator('#lockup-organic').hover();
      let hoveredShadow = 'none';
      await expect
        .poll(async () => {
          const state = await readCardHoverState();
          hoveredShadow = state?.afterShadow ?? 'none';
          return state
            ? {
                cardShadowMatchesRest: state.cardShadow === restingState?.cardShadow,
                afterHasShadow: state.afterShadow !== 'none',
                afterOmitsTopBorder: !state.afterShadow.includes('0px 3px 0px 0px'),
                afterContent: state.afterContent,
                afterPointerEvents: state.afterPointerEvents,
                afterPosition: state.afterPosition,
                afterZIndex: state.afterZIndex,
              }
            : null;
        })
        .toEqual({
          cardShadowMatchesRest: true,
          afterHasShadow: true,
          afterOmitsTopBorder: true,
          afterContent: '""',
          afterPointerEvents: 'none',
          afterPosition: 'absolute',
          afterZIndex: '2',
        });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const nestedLockup = document.querySelector('#lockup-organic');
            const lockupHalo = document.querySelector('#lockup-hover-halo');
            const menuHalo = document.querySelector('#card-menu-halo');
            const showMore = document.querySelector('#shelf-show-more');
            if (!nestedLockup || !lockupHalo || !menuHalo || !showMore) {
              return null;
            }
            return {
              nestedLockupShadow: getComputedStyle(nestedLockup).boxShadow,
              nestedLockupAfterShadow: getComputedStyle(nestedLockup, '::after').boxShadow,
              lockupHaloDisplay: getComputedStyle(lockupHalo).display,
              menuHaloDisplay: getComputedStyle(menuHalo).display,
              showMoreRadius: getComputedStyle(showMore).borderRadius,
            };
          }),
        )
        .toEqual({
          nestedLockupShadow: 'none',
          nestedLockupAfterShadow: 'none',
          lockupHaloDisplay: 'none',
          menuHaloDisplay: 'block',
          showMoreRadius: '9999px',
        });

      // Move pointer away to simulate external `#video-preview` portal stealing `:hover`,
      // while the card's thumbnail carries YouTube's live `anchor-name: --ytd-video-preview-anchor`
      // and `#inline-preview` becomes `.ytdVideoPreviewActive`. The active preview portal mirrors
      // Snowcap's `::before` snow/icicle trim and `::after` vertical hover overlay (omitting both
      // the duplicate top border and bottom `-18px` glow).
      const readPreviewOverlayState = () =>
        page.evaluate(() => {
          const preview = document.querySelector('#inline-preview');
          if (!preview) {
            return null;
          }
          const before = getComputedStyle(preview, '::before');
          const after = getComputedStyle(preview, '::after');
          return {
            beforeBgImage: before.backgroundImage,
            beforeZIndex: before.zIndex,
            shadow: after.boxShadow,
            pointerEvents: after.pointerEvents,
            position: after.position,
            zIndex: after.zIndex,
            borderRadius: after.borderRadius,
          };
        });
      expect((await readPreviewOverlayState())?.shadow).toBe('none');
      await page.mouse.move(5, 5);
      await page.evaluate(() => {
        document
          .querySelector('#thumb-organic')
          ?.setAttribute('style', 'anchor-name: --ytd-video-preview-anchor;');
        document.querySelector('#inline-preview')?.classList.add('ytdVideoPreviewActive');
      });
      await expect
        .poll(async () => {
          const [cardState, previewState] = await Promise.all([
            readCardHoverState(),
            readPreviewOverlayState(),
          ]);
          return cardState && previewState
            ? {
                matchesNativeHover: cardState.matchesNativeHover,
                afterShadow: cardState.afterShadow,
                afterZIndex: cardState.afterZIndex,
                previewBeforeHasIcicles: previewState.beforeBgImage.includes('conic-gradient'),
                previewBeforeZIndex: previewState.beforeZIndex,
                previewHasShadow: previewState.shadow !== 'none',
                previewOmitsTopBorder: !previewState.shadow.includes('0px 3px 0px 0px'),
                previewOmitsBottomGlow: !previewState.shadow.includes('-18px'),
                previewPointerEvents: previewState.pointerEvents,
                previewPosition: previewState.position,
                previewZIndex: previewState.zIndex,
                previewRadius: previewState.borderRadius,
              }
            : null;
        })
        .toEqual({
          matchesNativeHover: false,
          afterShadow: hoveredShadow,
          afterZIndex: '2',
          previewBeforeHasIcicles: true,
          previewBeforeZIndex: '1',
          previewHasShadow: true,
          previewOmitsTopBorder: true,
          previewOmitsBottomGlow: true,
          previewPointerEvents: 'none',
          previewPosition: 'absolute',
          previewZIndex: '2',
          previewRadius: '12px 12px 0px 0px',
        });

      // Clearing the preview anchor and active class removes both `::after` overlays cleanly.
      await page.evaluate(() => {
        document.querySelector('#thumb-organic')?.removeAttribute('style');
        document.querySelector('#inline-preview')?.classList.remove('ytdVideoPreviewActive');
      });
      await expect
        .poll(async () => {
          const [cardState, previewState] = await Promise.all([
            readCardHoverState(),
            readPreviewOverlayState(),
          ]);
          return {
            cardAfterShadow: cardState?.afterShadow,
            previewAfterShadow: previewState?.shadow,
          };
        })
        .toEqual({
          cardAfterShadow: 'none',
          previewAfterShadow: 'none',
        });

      expect(pageErrors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test('YouTube: light theme on native dark host remaps hashed tokens, suppresses #cinematics, overrides --yt-saturated-*, remaps Lottie Like icon, and keeps Watch recommendations/comments visible by default', async () => {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await installUserscriptHarness(
        page,
        {
          'v2/youtube/anonymous/theme': applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper'),
        },
        '',
      );

      await page.goto(`${YOUTUBE_ORIGIN}/`);

      await expect(page.locator('ytd-watch-flexy #related')).toBeVisible();
      await expect(page.locator('#watch-related-organic')).toBeVisible();
      await expect(page.locator('ytd-watch-flexy ytd-comments#comments')).toBeVisible();

      await expect
        .poll(() =>
          page.evaluate(() => {
            const logo = document.querySelector('yt-icon.ytd-logo');
            const stickyBar = document.querySelector('tp-yt-app-toolbar.ytd-tabbed-page-header');
            const caption = document.querySelector('.ytLockupMetadataViewModelTitle');
            const createBtn = document.querySelector('#yt-create-btn');
            const cinematics = document.querySelector('#cinematics');
            const watchMeta = document.querySelector('ytd-watch-metadata');
            const lottiePath = document.querySelector('#yt-like-lottie-path');
            const adaptiveCss =
              document.querySelector('#feed_sanity_adaptive_theme')?.textContent ?? '';
            if (
              !logo ||
              !stickyBar ||
              !caption ||
              !createBtn ||
              !cinematics ||
              !watchMeta ||
              !lottiePath
            ) {
              return null;
            }
            const hasHealedAttr = [logo, stickyBar, caption, createBtn].some((el) =>
              Array.from(el.attributes).some((attr) => attr.name.startsWith('data-fs-heal-')),
            );
            const watchMetaStyle = getComputedStyle(watchMeta);
            return {
              logoColor: getComputedStyle(logo).color,
              stickyBarBg: getComputedStyle(stickyBar).backgroundColor,
              stickyBarBorderBottom: getComputedStyle(stickyBar).borderBottomColor,
              captionColor: getComputedStyle(caption).color,
              createBtnBg: getComputedStyle(createBtn).backgroundColor,
              createBtnBorder: getComputedStyle(createBtn).borderTopColor,
              cinematicsDisplay: getComputedStyle(cinematics).display,
              saturatedSurface: watchMetaStyle
                .getPropertyValue('--yt-saturated-raised-background')
                .trim(),
              saturatedText: watchMetaStyle.getPropertyValue('--yt-saturated-text-primary').trim(),
              lottieLikeStroke: getComputedStyle(lottiePath).stroke,
              layer1MappedHashedTokens:
                adaptiveCss.includes('--tffc2fd3a644f6275:') &&
                adaptiveCss.includes('--t7f9b7e1603e20b94:') &&
                adaptiveCss.includes('--t3e41d7b17b187f69:') &&
                adaptiveCss.includes('--t7f4f2c6d54836ce0:') &&
                adaptiveCss.includes('--tf3fc855af2285f5f:') &&
                adaptiveCss.includes('--t1122334455667788:'),
              hasHealedAttr,
            };
          }),
        )
        .toEqual({
          logoColor: 'rgb(43, 36, 28)',
          stickyBarBg: 'rgb(244, 239, 230)',
          stickyBarBorderBottom: 'rgba(43, 36, 28, 0.2)',
          captionColor: 'rgb(43, 36, 28)',
          createBtnBg: 'rgba(43, 36, 28, 0.1)',
          createBtnBorder: 'rgba(43, 36, 28, 0.2)',
          cinematicsDisplay: 'none',
          saturatedSurface: '#fdfaf4',
          saturatedText: '#2b241c',
          lottieLikeStroke: 'rgb(43, 36, 28)',
          layer1MappedHashedTokens: true,
          hasHealedAttr: false,
        });

      expect(pageErrors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test('Hacker News: runs in quirks mode under real HN CSP, filters 3-row stories (jobs, numeric points, keywords), collapses flat comment subtrees without .clicky, and applies dark themes live', async () => {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await installUserscriptHarness(
        page,
        {
          'v2/hackernews/anonymous/options': {
            hn_hide_jobs: true,
            hn_keywords: 'crypto\n',
            hn_hide_footer: true,
            hn_hide_karma: true,
            hn_hide_faded_comments: true,
            hn_max_comment_depth: '0',
            hn_highlight_op: true,
          },
          [`v2/hackernews/anonymous/${CUSTOM_FILTERS_KEY}`]: [
            {
              id: 'f-e2e-hn-min-points',
              name: 'Hide under 50 points',
              enabled: true,
              join: 'all',
              stopAfter: false,
              conditions: [{ kind: 'number', part: 'points', test: 'lt', value: 50 }],
              actions: [{ kind: 'hide', note: false }],
            } satisfies Filter,
          ],
        },
        '',
      );

      await page.goto(`${HN_ORIGIN}/news`);

      // Confirm real browser quirks mode (`BackCompat`) just like production HN.
      expect(await page.evaluate(() => document.compatMode)).toBe('BackCompat');

      // Organic story stays visible; job post, low-points (<50), and keyword stories hide ALL 3 sibling rows!
      await expect(page.locator('[id="40001"]')).toBeVisible();
      await expect(page.locator('#sub_40001')).toBeVisible();
      await expect(page.locator('[id="40002"]')).toBeHidden();
      await expect(page.locator('#sub_40002')).toBeHidden();
      await expect(page.locator('#spacer_40002')).toBeHidden();
      await expect(page.locator('[id="40003"]')).toBeHidden();
      await expect(page.locator('#sub_40003')).toBeHidden();
      await expect(page.locator('[id="40004"]')).toBeHidden();
      await expect(page.locator('#sub_40004')).toBeHidden();

      // Clutter hiding conceals footer and header karma.
      await expect(page.locator('#hn-footer-row')).toBeHidden();
      await expect(page.locator('#karma')).toBeHidden();

      // Open Shadow-DOM Options dialog under HN's strict CSP and apply Catppuccin Mocha dark theme.
      await page.evaluate(() =>
        (
          globalThis as unknown as { __openFeedSanityOptions: () => void }
        ).__openFeedSanityOptions(),
      );
      const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Appearance' }).click();
      await dialog.getByRole('button', { name: /Catppuccin Mocha/i }).click();

      await expect
        .poll(() =>
          page.evaluate(() => ({
            bodyBg: getComputedStyle(document.body).backgroundColor,
            mainBg: getComputedStyle(document.querySelector('#hnmain')!).backgroundColor,
            headerBg: getComputedStyle(document.querySelector('#hn-header')!).backgroundColor,
          })),
        )
        .toEqual({
          bodyBg: 'rgb(30, 30, 46)',
          mainBg: 'rgb(38, 38, 55)',
          headerBg: 'rgb(203, 166, 247)',
        });

      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();

      // Navigate to an item page: verify focal story stays visible, mixed-case `c5A` comment + subtree hide,
      // OP badge renders, and local depth-collapse toggle works without firing HN's `.clicky` handler!
      await page.goto(`${HN_ORIGIN}/item?id=40001`);
      expect(await page.evaluate(() => document.compatMode)).toBe('BackCompat');

      await expect(page.locator('[id="40001"]')).toBeVisible();
      await expect(page.locator('#c1')).toBeVisible();
      await expect(page.locator('#c1 [data-feed-sanity="hn-op-badge"]')).toHaveText('OP');
      await expect(page.locator('#c3')).toBeHidden();
      await expect(page.locator('#c4')).toBeHidden();
      await expect(page.locator('#c2')).toBeHidden();
      // Innocent next top-level comment after a hidden subtree must remain visible (never matched by 3-row story CSS).
      await expect(page.locator('#c5')).toBeVisible();

      // The filter bar stays clear of both sides of HN's unpadded page table.
      const barBox = await page.locator('[data-feed-sanity="hn-comments-bar"]').boundingBox();
      const cellBox = await page.locator('#bigbox > td').boundingBox();
      if (!barBox || !cellBox) {
        throw new Error('Expected the comment filter bar inside the page table');
      }
      expect(barBox.x - cellBox.x).toBeCloseTo(8, 0);
      expect(cellBox.x + cellBox.width - (barBox.x + barBox.width)).toBeCloseTo(8, 0);

      const expandBtn = page.locator('#c1 button[data-feed-sanity="hn-collapse-toggle"]');
      await expect(expandBtn).toHaveText('[+1 reply]');
      await expandBtn.click();
      await expect(page.locator('#c2')).toBeVisible();
      expect(
        await page.evaluate(
          () => (globalThis as unknown as { __hnClickyHandled?: number }).__hnClickyHandled,
        ),
      ).toBe(0);

      // Dark theme persisted across full page load to `/item`.
      await expect
        .poll(() =>
          page.evaluate(() => getComputedStyle(document.querySelector('#hnmain')!).backgroundColor),
        )
        .toBe('rgb(38, 38, 55)');

      // Live Themes underline only the hovered HN story link (`.titleline > a`) rather than
      // painting box-shadow lines or bars across the enclosing row/div.
      for (const [themeName, backdropId, expectedUnderlineColor] of [
        [/Sweet Shop/i, 'penny-candy', 'rgb(214, 36, 110)'],
        [/Christmas Eve/i, 'snowy-lane', 'rgb(217, 43, 58)'],
        [/Rainforest Canopy/i, 'jungle-canopy', 'rgba(244, 201, 93, 0.8)'],
      ] as const) {
        await page.evaluate(() =>
          (
            globalThis as unknown as { __openFeedSanityOptions: () => void }
          ).__openFeedSanityOptions(),
        );
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Appearance' }).click();
        await dialog
          .getByRole('group', { name: 'Live themes' })
          .getByRole('button', { name: themeName })
          .click();
        await dialog.getByRole('button', { name: 'Close' }).click();
        await expect(dialog).toBeHidden();
        await expect(page.locator(`[data-fs-backdrop="${backdropId}"]`)).toBeAttached();

        await page.locator('[id="40001"] .titleline > a').hover();
        await expect
          .poll(() =>
            page.evaluate(() => {
              const linkStyle = getComputedStyle(
                document.querySelector('[id="40001"] .titleline > a')!,
              );
              const rowStyle = getComputedStyle(document.querySelector('[id="40001"]')!);
              return {
                line: linkStyle.textDecorationLine,
                color: linkStyle.textDecorationColor,
                thickness: linkStyle.textDecorationThickness,
                offset: linkStyle.textUnderlineOffset,
                rowShadow: rowStyle.boxShadow,
              };
            }),
          )
          .toEqual({
            line: 'underline',
            color: expectedUnderlineColor,
            thickness: '2px',
            offset: '2px',
            rowShadow: 'none',
          });
      }

      expect(pageErrors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test('Truth Social: runs under strict script CSP, collapses Virtuoso ads & spam to 1px, blocks Truth+ promos, filters image/emoji replies with inline bar & OP badge, and applies themes live', async () => {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await installUserscriptHarness(
        page,
        {
          'v2/truthsocial/anonymous/options': {
            ts_hide_ads: true,
            ts_hide_truth_plus: true,
            ts_hide_ai_search: true,
            ts_hide_account_carousel: true,
            ts_hide_announcements: true,
            ts_hide_topics: true,
            ts_hide_suggested_groups: true,
            ts_hide_messages_dock: true,
            ts_posts_media_mode: 'media-only',
            ts_posts_emoji_mode: 'limit',
            ts_posts_emoji_spam_max: 3,
            ts_replies_media_mode: 'media-only',
            ts_replies_emoji_mode: 'limit',
            ts_replies_min_words: 3,
            ts_replies_highlight_op: true,
            ts_replies_show_filter_bar: true,
          },
        },
        '',
      );

      await page.goto(`${TRUTHSOCIAL_ORIGIN}/`);

      // Organic written post stays visible and full-height.
      await expect(page.locator('#item-organic')).toBeVisible();

      // GPT ad slot, boosted post, image-only post, and emoji-spam post collapse to exactly 1px
      // so react-virtuoso never measures a 0px item.
      await expect
        .poll(() =>
          page.evaluate(() => ({
            gptH: document.querySelector('#item-gpt-ad')?.getBoundingClientRect().height,
            boostH: document.querySelector('#item-boosted')?.getBoundingClientRect().height,
            imgH: document.querySelector('#item-image-only')?.getBoundingClientRect().height,
            emojiH: document.querySelector('#item-emoji-spam')?.getBoundingClientRect().height,
          })),
        )
        .toEqual({
          gptH: 1,
          boostH: 1,
          imgH: 1,
          emojiH: 1,
        });

      // Truth+ promos (card, carousel, AND left-nav button), AI search, carousels, right-rail modules, and Messages dock are hidden.
      await expect(page.locator('#truth-plus-card')).toBeHidden();
      await expect(page.locator('#live-tv-carousel')).toBeHidden();
      await expect(page.locator('#ts-nav-truth-plus')).toBeHidden();
      await expect(page.locator('a[href="/ai-search"]')).toBeHidden();
      await expect(page.locator('#avatar-carousel')).toBeHidden();
      await expect(page.locator('#site-announcement')).toBeHidden();
      await expect(page.locator('#topics-card')).toBeHidden();
      await expect(page.locator('#groups-card')).toBeHidden();
      await expect(page.locator('#messages-dock')).toBeHidden();

      // Open Shadow-DOM Options dialog under Truth Social's strict CSP: verify Content Shields UI
      // renders live in Filtering, then apply Catppuccin Mocha live in Appearance.
      await page.evaluate(() =>
        (
          globalThis as unknown as { __openFeedSanityOptions: () => void }
        ).__openFeedSanityOptions(),
      );
      const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('heading', { name: 'Content shields' })).toBeVisible();
      await expect(dialog.getByRole('button', { name: /Anti-Spam/i })).toBeVisible();
      await dialog.getByRole('button', { name: 'Appearance' }).click();
      await dialog.getByRole('button', { name: /Catppuccin Mocha/i }).click();

      await expect
        .poll(() =>
          page.evaluate(() => ({
            bodyBg: getComputedStyle(document.body).backgroundColor,
            mainBg: getComputedStyle(document.querySelector('main')!).backgroundColor,
          })),
        )
        .toEqual({
          bodyBg: 'rgb(30, 30, 46)',
          mainBg: 'rgb(30, 30, 46)',
        });

      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();

      // Navigate to a post page: verify focal post stays visible, image-only/emoji-spam/short replies
      // collapse to 1px, OP reply stays visible with [OP] badge, and inline thread bar reveals all on click.
      await page.goto(`${TRUTHSOCIAL_ORIGIN}/@op_author/posts/9001`);

      await expect(page.locator('#focal-post')).toBeVisible();
      await expect(page.locator('#reply-op-written')).toBeVisible();
      await expect(page.locator('#reply-op-written [data-feed-sanity="ts-op-badge"]')).toHaveText(
        'OP',
      );

      await expect
        .poll(() =>
          page.evaluate(() => ({
            imgOnlyH: document.querySelector('#reply-image-only')?.getBoundingClientRect().height,
            emojiH: document.querySelector('#reply-emoji-spam')?.getBoundingClientRect().height,
            shortH: document.querySelector('#reply-short')?.getBoundingClientRect().height,
          })),
        )
        .toEqual({
          imgOnlyH: 1,
          emojiH: 1,
          shortH: 1,
        });

      const replyBar = page.locator('[data-feed-sanity="ts-reply-bar"]');
      await expect(replyBar).toBeVisible();
      await expect(replyBar.locator('[data-feed-sanity="ts-reply-bar-badge"]')).toHaveText('3');
      await expect(replyBar).toContainText('short');
      await expect(replyBar).not.toContainText('other');

      // Scrolling down past the permanent top bar morphs it into the lower-right floating
      // filter dock with the accurate count and shared settings popover; scrolling back
      // up hides the dock cleanly.
      const replyDock = page.locator('[data-feed-sanity="ts-reply-dock"]');
      await expect(replyDock).toBeHidden();
      await page.evaluate(() => window.scrollTo(0, 600));
      await expect(replyDock).toBeVisible();
      await expect(replyDock).toContainText('3');

      await page.locator('[data-feed-sanity="ts-reply-dock-trigger"]').click();
      const replyPopover = page.locator('[data-feed-sanity="ts-reply-popover"]');
      await expect(replyPopover).toBeVisible();
      await expect(replyPopover).toContainText('Filtered 3 replies');
      await expect(replyPopover).toContainText('Anti-Spam');

      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(replyDock).toBeHidden();

      // Show all restores hidden replies cleanly.
      await replyBar.getByRole('button', { name: 'Show all' }).click();
      await expect
        .poll(() =>
          page.evaluate(
            () => document.querySelector('#reply-image-only')?.getBoundingClientRect().height ?? 0,
          ),
        )
        .toBeGreaterThan(20);

      expect(pageErrors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test('Thread scopes E2E: Reddit Shadow DOM comments, X status replies + scroll-morph dock, and YouTube Watch comments render and toggle cleanly on real Chromium', async () => {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      // 1. Reddit post thread: real open Shadow DOM comment host + nested `<shreddit-comment>`
      // isolation + light-DOM inline bar anchoring (`lightDomAnchor`) + focal post protection.
      await page.route(`${REDDIT_ORIGIN}/r/programming/comments/e2epost/test/`, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html><head><title>Reddit Post</title></head><body>
            <main>
              <shreddit-post id="t3_e2epost" post-title="Blockedword focal post" permalink="/r/programming/comments/e2epost/test/">Focal post content</shreddit-post>
              <div id="shadow-thread-host">
                <template shadowrootmode="open">
                  <shreddit-comment-tree id="comment-tree">
                    <shreddit-comment id="c-parent" thingid="t1_parent" author="alice">
                      <div slot="comment">Substantive parent discussion comment.</div>
                      <div slot="children">
                        <shreddit-comment id="c-child-media" thingid="t1_child" author="memer">
                          <div slot="comment"><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" width="40" height="40" /></div>
                        </shreddit-comment>
                      </div>
                    </shreddit-comment>
                    <shreddit-comment id="c-emoji" thingid="t1_emoji" author="reactbot">
                      <div slot="comment"><img src="https://emoji.redditmedia.com/snoo" alt=":snoo_smile:" width="20" height="20" /></div>
                    </shreddit-comment>
                  </shreddit-comment-tree>
                </template>
              </div>
            </main>
          </body></html>`,
        });
      });

      await installUserscriptHarness(
        page,
        {
          'v2/sites': { reddit: true, x: true, youtube: true },
          'v2/reddit/anonymous/options': {
            reddit_keywords: 'blockedword',
            reddit_comments_media_mode: 'media-only',
            reddit_comments_emoji_mode: 'emoji-only',
          },
          'v2/x/42/options': {
            x_hide_sponsored: true,
            x_replies_media_mode: 'media-only',
            x_reply_keywords: 'replyspam',
          },
          'v2/youtube/anonymous/options': {
            yt_comments_link_mode: 'external',
            yt_comments_emoji_mode: 'emoji-only',
          },
        },
        'twid=u%3D42',
      );

      await page.goto(`${REDDIT_ORIGIN}/r/programming/comments/e2epost/test/`);
      // Focal permalink post stays visible despite matching `reddit_keywords`.
      await expect(page.locator('#t3_e2epost')).toBeVisible();
      // Shadow-hosted comments are discovered & filtered across the open Shadow Root.
      await expect(page.locator('#c-parent')).toBeVisible();
      await expect(page.locator('#c-child-media')).toBeHidden();
      await expect(page.locator('#c-emoji')).toBeHidden();
      // Inline comment bar escapes the Shadow Root into light DOM right before `#shadow-thread-host`.
      const redditBar = page.locator('[data-feed-sanity="reddit-comment-bar"]');
      await expect(redditBar).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const bar = document.querySelector('[data-feed-sanity="reddit-comment-bar"]');
            return (
              bar?.getRootNode() === document && bar.nextElementSibling?.id === 'shadow-thread-host'
            );
          }),
        )
        .toBe(true);
      await expect(redditBar.locator('[data-feed-sanity="reddit-comment-bar-badge"]')).toHaveText(
        '2',
      );
      await redditBar.getByRole('button', { name: 'Show all' }).click();
      await expect(page.locator('#c-child-media')).toBeVisible();
      await expect(page.locator('#c-emoji')).toBeVisible();
      await redditBar.getByRole('button', { name: 'Resume' }).click();
      await expect(page.locator('#c-child-media')).toBeHidden();

      // 2. X `/status/` thread: focal tweet protected, replies filtered, bar morphs to dock on scroll.
      await page.route(`${X_ORIGIN}/alice/status/999`, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html><head><title>X Status</title><style>body{min-height:2000px;margin:0}article{padding:24px}</style></head><body>
            <div data-testid="primaryColumn">
              <section role="region">
                <article id="x-focal" data-testid="tweet"><a href="/alice/status/999">1m</a><div data-testid="tweetText">Focal tweet mentioning replyspam</div><div data-testid="tweetPhoto"></div></article>
                <article id="x-clean" data-testid="tweet"><a href="/carol/status/1001">1m</a><div data-testid="tweetText">Thoughtful technical reply.</div></article>
                <article id="x-media" data-testid="tweet"><a href="/bob/status/1002">1m</a><div data-testid="tweetPhoto"></div></article>
                <article id="x-kw" data-testid="tweet"><a href="/troll/status/1003">1m</a><div data-testid="tweetText">Buying replyspam now</div></article>
              </section>
            </div>
          </body></html>`,
        });
      });

      await page.goto(`${X_ORIGIN}/alice/status/999`);
      await expect(page.locator('#x-focal')).toBeVisible();
      await expect(page.locator('#x-clean')).toBeVisible();
      await expect(page.locator('#x-media')).toBeHidden();
      await expect(page.locator('#x-kw')).toBeHidden();
      const xBar = page.locator('[data-feed-sanity="x-reply-bar"]');
      await expect(xBar).toBeVisible();
      await expect(xBar.locator('[data-feed-sanity="x-reply-bar-badge"]')).toHaveText('2');

      const xDock = page.locator('[data-feed-sanity="x-reply-dock"]');
      await expect(xDock).toBeHidden();
      await page.evaluate(() => window.scrollTo(0, 700));
      await expect(xDock).toBeVisible();
      await xDock.locator('[data-feed-sanity="x-reply-dock-trigger"]').click();
      await expect(page.locator('#fs-x-reply-popover')).toBeVisible();
      await page.locator('[data-feed-sanity="x-reply-pop-reveal"]').click();
      await expect(page.locator('#x-media')).toBeVisible();
      await expect(page.locator('#x-kw')).toBeVisible();

      // 3. YouTube Watch comments: top-level isolation, redirect link & emoji shields, inline bar.
      await page.route(`${YOUTUBE_ORIGIN}/watch?v=e2ewatch1`, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html><head><title>YouTube Watch</title></head><body>
            <ytd-watch-flexy>
              <ytd-comments id="comments">
                <div id="contents">
                  <ytd-comment-thread-renderer id="yt-c-clean">
                    <ytd-comment-view-model id="comment">
                      <a id="author-text" href="/@dev">@dev</a>
                      <span id="content-text">Great systems breakdown!</span>
                    </ytd-comment-view-model>
                  </ytd-comment-thread-renderer>
                  <ytd-comment-thread-renderer id="yt-c-ext">
                    <ytd-comment-view-model id="comment">
                      <a id="author-text" href="/@spammer">@spammer</a>
                      <span id="content-text">Visit <a href="https://www.youtube.com/redirect?q=https%3A%2F%2Fexample.com%2Fscam">link</a></span>
                    </ytd-comment-view-model>
                  </ytd-comment-thread-renderer>
                  <ytd-comment-thread-renderer id="yt-c-emoji">
                    <ytd-comment-view-model id="comment">
                      <a id="author-text" href="/@react">@react</a>
                      <span id="content-text">🔥🔥🔥</span>
                    </ytd-comment-view-model>
                  </ytd-comment-thread-renderer>
                </div>
              </ytd-comments>
            </ytd-watch-flexy>
          </body></html>`,
        });
      });

      await page.goto(`${YOUTUBE_ORIGIN}/watch?v=e2ewatch1`);
      await expect(page.locator('#yt-c-clean')).toBeVisible();
      await expect(page.locator('#yt-c-ext')).toBeHidden();
      await expect(page.locator('#yt-c-emoji')).toBeHidden();
      const ytBar = page.locator('[data-feed-sanity="yt-comment-bar"]');
      await expect(ytBar).toBeVisible();
      await expect(ytBar.locator('[data-feed-sanity="yt-comment-bar-badge"]')).toHaveText('2');
      await ytBar.getByRole('button', { name: 'Show all' }).click();
      await expect(page.locator('#yt-c-ext')).toBeVisible();
      await expect(page.locator('#yt-c-emoji')).toBeVisible();

      expect(pageErrors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
