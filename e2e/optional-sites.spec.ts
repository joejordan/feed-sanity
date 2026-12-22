// Optional sites (`access: 'optional'` in src/sites/manifest.ts: Instagram, Reddit
// and Gmail on Chrome) ask for their hosts at runtime, and the background registers
// their content scripts once the hosts are granted (src/platform/optional-sites.ts).
//
// Playwright cannot answer Chrome's permission prompt, and Chromium has no switch
// that grants optional host permissions to an unpacked extension. So these tests
// cover the two states on either side of the prompt:
//
// - The shipped build, with nothing granted: Reddit stays out of the page even
//   when it is turned on in settings, and Settings says it needs access.
// - A copy of the shipped build whose manifest moves the optional hosts into
//   `host_permissions`. Chromium grants those at install, which is the state after
//   the user accepts the prompt: the background sees the grant, registers Reddit's
//   scripts with `scripting.registerContentScripts`, and they run on the page. The
//   copy changes nothing else, so the code under test is the shipped code.
//
// The copy lives in a temporary folder for the run. `pnpm zip` and the release
// packages never see it. The prompt itself is covered by the unit tests
// (src/ui/sites-panel-access.test.tsx) and by the Firefox smoke test, which turns
// Firefox's prompt off and grants through the real settings page.

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import type { BrowserContext, Page, Route, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import { EXPERIMENTAL_SITES_KEY, SITES_STORAGE_KEY } from '../src/core/site-settings';
import { GET_POPUP_STATE } from '../src/platform/messages';
import { closeInitialOnboardingTabs } from './extension';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXTENSION = path.join(ROOT, '.output', 'chrome-mv3');
const REDDIT_PAGE = path.join(import.meta.dirname, 'pages', 'reddit', 'index.html');
const REDDIT = 'https://www.reddit.com';
const REDDIT_SCRIPT_IDS = ['feed-sanity-optional-reddit', 'feed-sanity-optional-reddit-page-world'];

// The extension API in the service worker, for `evaluate`.
declare const chrome: typeof browser;

interface Manifest {
  host_permissions?: string[];
  optional_host_permissions?: string[];
  content_scripts?: Array<{ js: string[] }>;
}

const readManifest = (dir: string): Manifest =>
  JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Manifest;

/** Serves the Reddit fixture and refuses every other request. */
async function serve(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  if (url.protocol === 'chrome-extension:') {
    await route.continue();
    return;
  }
  if (url.origin === REDDIT && url.pathname === '/') {
    await route.fulfill({ path: REDDIT_PAGE, contentType: 'text/html' });
    return;
  }
  await route.abort('blockedbyclient');
}

async function launch(
  extensionDir: string,
): Promise<{ context: BrowserContext; worker: Worker; extensionId: string }> {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });
  await context.route('**/*', serve);
  await context.addCookies([
    { name: 'loid', value: 'e2eoptional1234.1.1700000000', domain: '.reddit.com', path: '/' },
  ]);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  await closeInitialOnboardingTabs(worker);
  return { context, worker, extensionId: new URL(worker.url()).host };
}

/** Turns Reddit on in settings, as a synced or restored backup would. */
const enableReddit = (worker: Worker): Promise<void> =>
  worker.evaluate(
    ([sitesKey, experimentalKey]) =>
      chrome.storage.local.set({ [sitesKey]: { reddit: true }, [experimentalKey]: true }),
    [SITES_STORAGE_KEY, EXPERIMENTAL_SITES_KEY] as const,
  );

/** True when a Feed Sanity content script answers in the active tab. */
const contentScriptAnswers = (worker: Worker): Promise<boolean> =>
  worker.evaluate(async (message) => {
    const [tab] = await chrome.tabs.query({ active: true });
    if (tab?.id === undefined) {
      throw new Error('No active tab');
    }
    return chrome.tabs.sendMessage(tab.id, message).then(
      (reply) => reply !== undefined,
      () => false,
    );
  }, GET_POPUP_STATE);

const registeredScriptIds = (worker: Worker): Promise<string[]> =>
  worker.evaluate(async () =>
    (await chrome.scripting.getRegisteredContentScripts()).map((script) => script.id).sort(),
  );

async function openReddit(context: BrowserContext): Promise<Page> {
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(`${REDDIT}/`);
  return page;
}

test.describe('optional sites', () => {
  // Each test starts its own Chromium with the extension, which takes several seconds.
  test.describe.configure({ timeout: 90_000 });
  test('the shipped build keeps Reddit out until its hosts are granted', async () => {
    const manifest = readManifest(EXTENSION);
    expect(manifest.host_permissions).toEqual([
      'https://*.facebook.com/*',
      'https://x.com/*',
      'https://twitter.com/*',
      'https://www.youtube.com/*',
      'https://youtube.com/*',
      'https://news.ycombinator.com/*',
      'https://truthsocial.com/*',
      'https://www.truthsocial.com/*',
      'https://feed-sanity.com/*',
      'https://www.feed-sanity.com/*',
    ]);
    expect(manifest.optional_host_permissions).toEqual([
      'https://www.instagram.com/*',
      'https://www.reddit.com/*',
      'https://reddit.com/*',
      'https://sh.reddit.com/*',
      'https://mail.google.com/*',
    ]);
    const scripts = manifest.content_scripts?.flatMap((script) => script.js) ?? [];
    expect(scripts.filter((file) => /instagram|reddit|gmail/.test(file))).toEqual([]);
    expect(scripts).toEqual(
      expect.arrayContaining(['content-scripts/hackernews.js', 'content-scripts/truthsocial.js']),
    );

    const { context, worker, extensionId } = await launch(EXTENSION);
    try {
      expect(
        await worker.evaluate(() =>
          chrome.permissions.contains({ origins: ['https://www.reddit.com/*'] }),
        ),
      ).toBe(false);
      await enableReddit(worker);

      const page = await openReddit(context);
      // Give a manifest or registered script ample time to start, then check none did.
      await page.waitForTimeout(1500);
      expect(await contentScriptAnswers(worker)).toBe(false);
      expect(await page.locator('feed-sanity-ui').count()).toBe(0);
      expect(await registeredScriptIds(worker)).toEqual([]);

      // Settings shows the site as on but blocked, with a way to grant it.
      const settings = await context.newPage();
      await settings.goto(`chrome-extension://${extensionId}/options.html?section=Sites`);
      await expect(settings.getByText('Needs access')).toBeVisible();
      await expect(settings.getByRole('button', { name: 'Grant access to Reddit' })).toBeVisible();
      await expect(settings.getByText(/has not given Feed Sanity access to Reddit/)).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('once granted, the background registers Reddit and it runs on the page', async () => {
    // The shipped build with the optional hosts granted at install instead of at runtime.
    const granted = mkdtempSync(path.join(os.tmpdir(), 'fs-e2e-granted-'));
    try {
      cpSync(EXTENSION, granted, { recursive: true });
      const { optional_host_permissions: optional = [], ...rest } = readManifest(EXTENSION);
      expect(optional.length).toBeGreaterThan(0);
      writeFileSync(
        path.join(granted, 'manifest.json'),
        JSON.stringify({
          ...rest,
          host_permissions: [...(rest.host_permissions ?? []), ...optional],
        }),
      );

      const { context, worker, extensionId } = await launch(granted);
      try {
        // `runtime.onInstalled` syncs the registrations from the granted hosts.
        await expect
          .poll(() => registeredScriptIds(worker))
          .toEqual(expect.arrayContaining(REDDIT_SCRIPT_IDS));
        await enableReddit(worker);

        await openReddit(context);
        await expect.poll(() => contentScriptAnswers(worker)).toBe(true);

        const settings = await context.newPage();
        await settings.goto(`chrome-extension://${extensionId}/options.html?section=Sites`);
        await expect(settings.getByRole('button', { name: 'Disable Reddit' })).toBeVisible();
        await expect(settings.getByText('Needs access')).toHaveCount(0);
      } finally {
        await context.close();
      }
    } finally {
      rmSync(granted, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
