import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import type { BrowserContext, Page, Route, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import { SUPPORT_URL } from '../project';
import { ONBOARDING_STATE_KEY } from '../src/core/onboarding';
import { siteStoragePrefix } from '../src/core/site-storage';
import { THEME_GLOBAL_REV_KEY, THEME_LIBRARY_KEY } from '../src/core/theming/library';
import {
  PRESENCE_ACTIONS_ATTR,
  PRESENCE_BROWSER_ATTR,
  PRESENCE_INSTALLED_ATTR,
  PRESENCE_RUNTIME_ATTR,
  WEBSITE_OPEN_ONBOARDING_EVENT,
  WEBSITE_OPEN_SETTINGS_EVENT,
} from '../src/platform/website-presence';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXTENSION = path.join(ROOT, '.output', 'chrome-mv3');
const WEBSITE_ORIGIN = 'https://feed-sanity.com';

declare const chrome: typeof browser;

async function serveWebsite(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  if (url.protocol === 'chrome-extension:') {
    await route.continue();
    return;
  }
  if (url.origin === WEBSITE_ORIGIN) {
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Feed Sanity</title></head><body><h1>Feed Sanity</h1></body></html>',
    });
    return;
  }
  await route.abort('blockedbyclient');
}

async function waitForPageMatching(
  context: BrowserContext,
  predicate: (page: Page) => boolean,
  timeoutMs = 8000,
): Promise<Page> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const existing = context.pages().find(predicate);
    if (existing) {
      return existing;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for matching extension page');
}

test.describe('onboarding & website detector', () => {
  test.describe.configure({ timeout: 90_000 });

  test('opens onboarding automatically on fresh install, saves choices, and announces presence on feed-sanity.com', async () => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      // Scroll bars that take up room, as on Windows, to check that they move nothing.
      ignoreDefaultArgs: ['--hide-scrollbars'],
      args: [
        `--disable-extensions-except=${EXTENSION}`,
        `--load-extension=${EXTENSION}`,
        '--host-resolver-rules=MAP * ~NOTFOUND',
      ],
    });
    try {
      await context.route('**/*', serveWebsite);
      const worker: Worker =
        context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      const extId = new URL(worker.url()).host;

      // 1. Fresh install automatically opens `/onboarding.html`.
      const onboarding = await waitForPageMatching(context, (page) =>
        page.url().startsWith(`chrome-extension://${extId}/onboarding.html`),
      );
      await expect(
        onboarding.getByRole('heading', { name: /Your feed, minus the noise/i }),
      ).toBeVisible();
      // The window opens wide enough to name the steps when the screen has the space.
      const availWidth = await onboarding.evaluate(() => window.screen.availWidth);
      if (availWidth >= 800) {
        await expect(onboarding.locator('.ob-step-btn > span').first()).toBeVisible();
      }

      // Walk through the wizard: Welcome -> Sites -> Mode -> Theme -> Done.
      await onboarding.getByRole('button', { name: 'Start setup' }).click();
      await expect(
        onboarding.getByRole('heading', { name: 'Where do you want some quiet?' }),
      ).toBeVisible();

      await onboarding.getByRole('button', { name: 'Continue' }).click();
      await onboarding.getByRole('button', { name: 'Calm' }).click();
      await onboarding.getByRole('button', { name: 'Continue' }).click();
      await onboarding.getByRole('button', { name: /Midnight Slate/i }).click();
      await onboarding.getByRole('button', { name: 'Save and finish' }).click();

      await expect(onboarding.getByRole('heading', { name: /Enjoy the quiet/i })).toBeVisible();

      // Verify saved onboarding state and global theme in extension storage.
      const stored = await worker.evaluate(
        ([obKey, libKey]) => chrome.storage.local.get([obKey, libKey]),
        [ONBOARDING_STATE_KEY, THEME_LIBRARY_KEY] as const,
      );
      expect(stored[ONBOARDING_STATE_KEY]).toMatchObject({
        starterMode: 'calm',
      });
      expect(
        (stored[THEME_LIBRARY_KEY] as { globalTheme?: { document?: { id?: string } } })?.globalTheme
          ?.document?.id,
      ).toBe('midnight-slate');

      // A donation amount opens the support page on that amount and leaves the guide open.
      await onboarding.getByRole('button', { name: 'Donate $10' }).click();
      const supportPage = await waitForPageMatching(
        context,
        (page) => page.url() === `${SUPPORT_URL}?amount=10`,
        // A new tab can take over 8 seconds to load on a busy computer.
        20_000,
      );
      await supportPage.close();
      expect(onboarding.isClosed()).toBe(false);

      // Close onboarding via Done button.
      await onboarding.getByRole('button', { name: 'Done', exact: true }).click();
      await expect.poll(() => onboarding.isClosed()).toBe(true);

      // 2. Visiting feed-sanity.com announces installed attributes & supports website action events.
      const sitePage = context.pages()[0] ?? (await context.newPage());
      await sitePage.goto(`${WEBSITE_ORIGIN}/`);

      const attrs = await sitePage.evaluate(
        ([installedAttr, runtimeAttr, browserAttr, actionsAttr]) => ({
          installed: document.documentElement.getAttribute(installedAttr),
          runtime: document.documentElement.getAttribute(runtimeAttr),
          browser: document.documentElement.getAttribute(browserAttr),
          actions: document.documentElement.getAttribute(actionsAttr),
        }),
        [
          PRESENCE_INSTALLED_ATTR,
          PRESENCE_RUNTIME_ATTR,
          PRESENCE_BROWSER_ATTR,
          PRESENCE_ACTIONS_ATTR,
        ] as const,
      );
      expect(attrs.installed).toMatch(/^\d+\.\d+\.\d+/);
      expect(attrs.runtime).toBe('extension');
      expect(attrs.browser).toBe('chrome');
      expect(attrs.actions).toBe('true');

      // 3. Website can trigger Settings and Onboarding windows cleanly.
      const settingsPromise = waitForPageMatching(context, (page) =>
        page.url().startsWith(`chrome-extension://${extId}/options.html`),
      );
      await sitePage.evaluate((eventName) => {
        document.dispatchEvent(new CustomEvent(eventName));
      }, WEBSITE_OPEN_SETTINGS_EVENT);
      const settingsPage = await settingsPromise;
      await expect(settingsPage).toHaveURL(
        new RegExp(`^chrome-extension://${extId}/options\\.html`),
      );
      await settingsPage.close();

      const reopenOnboardingPromise = waitForPageMatching(
        context,
        (page) =>
          !page.isClosed() && page.url().startsWith(`chrome-extension://${extId}/onboarding.html`),
      );
      await sitePage.evaluate((eventName) => {
        document.dispatchEvent(new CustomEvent(eventName));
      }, WEBSITE_OPEN_ONBOARDING_EVENT);
      const reopenedOnboarding = await reopenOnboardingPromise;
      await expect(
        reopenedOnboarding.getByRole('heading', { name: /Your feed, minus the noise/i }),
      ).toBeVisible();

      // 4. The theme step starts on what the enabled sites wear, even as sites are switched off.
      await worker.evaluate(
        async (key) => chrome.storage.local.set({ [key]: Number.MAX_SAFE_INTEGER }),
        `${siteStoragePrefix('youtube', 'anonymous')}/${THEME_GLOBAL_REV_KEY}`,
      );
      await reopenedOnboarding.reload();
      const selectedTheme = reopenedOnboarding
        .getByRole('group', { name: 'Theme' })
        .getByRole('button', { pressed: true });
      await reopenedOnboarding.getByRole('button', { name: 'Start setup' }).click();
      await reopenedOnboarding.getByRole('button', { name: 'Continue' }).click();
      await reopenedOnboarding.getByRole('button', { name: 'Continue' }).click();
      await expect(selectedTheme).toContainText('Keep as is');
      await reopenedOnboarding.getByRole('button', { name: 'Step 2 of 5: Sites' }).click();
      await reopenedOnboarding
        .getByRole('checkbox', { name: 'Enable Feed Sanity on YouTube' })
        .click();
      await reopenedOnboarding.getByRole('button', { name: 'Continue' }).click();
      await reopenedOnboarding.getByRole('button', { name: 'Continue' }).click();
      await expect(selectedTheme).toContainText('Midnight Slate');

      // 5. Passing through setup again leaves settings changed since then alone.
      const facebookOptions = `${siteStoragePrefix('facebook', 'anonymous')}/options`;
      const readFacebookOptions = (): Promise<unknown> =>
        worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key], facebookOptions);
      expect(await readFacebookOptions()).toMatchObject({ home_feed: 'friends' });
      const ownSettings = { hide_sponsored_posts: false, home_feed: 'groups' };
      await reopenedOnboarding.reload();
      await reopenedOnboarding.getByRole('button', { name: 'Start setup' }).click();
      await reopenedOnboarding.getByRole('button', { name: 'Continue' }).click();
      await expect(
        reopenedOnboarding.getByRole('button', { name: 'Calm', pressed: true }),
      ).toBeVisible();
      // The guide notices settings saved elsewhere while it is open.
      await worker.evaluate(async ([key, value]) => chrome.storage.local.set({ [key]: value }), [
        facebookOptions,
        ownSettings,
      ] as const);
      await expect(
        reopenedOnboarding.getByRole('button', { name: 'Keep my settings', pressed: true }),
      ).toBeVisible();
      await reopenedOnboarding.getByRole('button', { name: 'Continue' }).click();
      await reopenedOnboarding.getByRole('button', { name: 'Save and finish' }).click();
      await expect(
        reopenedOnboarding.getByText('Your own settings stay on for 4 sites'),
      ).toBeVisible();
      expect(await readFacebookOptions()).toEqual(ownSettings);

      // A save the browser refuses says so instead of finishing.
      await reopenedOnboarding.getByRole('button', { name: 'Step 3 of 5: Mode' }).click();
      await reopenedOnboarding.getByRole('button', { name: 'Focus' }).click();
      await reopenedOnboarding.getByRole('button', { name: 'Continue' }).click();
      await reopenedOnboarding.evaluate(() => {
        chrome.storage.local.set = () => Promise.reject(new Error('QUOTA_BYTES'));
      });
      await reopenedOnboarding.getByRole('button', { name: 'Save and finish' }).click();
      await expect(reopenedOnboarding.getByRole('alert')).toContainText("didn't save");
      expect(await readFacebookOptions()).toEqual(ownSettings);

      // 6. Picking a Live Theme plays its scene behind the guide, snowflakes included.
      await reopenedOnboarding.getByRole('button', { name: 'Christmas Eve' }).click();
      await expect(reopenedOnboarding.locator('.ob-scene > canvas')).toHaveCount(1);
      await expect(
        reopenedOnboarding.locator('.ob-scene > [data-feed-sanity="theme-foreground"]'),
      ).toHaveCount(1);
      await reopenedOnboarding.getByRole('button', { name: 'Midnight Slate' }).click();
      await expect(reopenedOnboarding.locator('.ob-scene')).toHaveCount(0);
      await expect(reopenedOnboarding.locator('[data-feed-sanity="theme-foreground"]')).toHaveCount(
        0,
      );

      // 7. At any window size, every step keeps its main button in view, fits sideways and stays
      // centered, scroll bar or not. Without the slide between steps, which moves things.
      await reopenedOnboarding.emulateMedia({ reducedMotion: 'reduce' });
      let scrollBars = 0;
      for (const [width, height] of [
        [340, 520],
        [844, 390],
        [1920, 1080],
      ] as const) {
        await reopenedOnboarding.setViewportSize({ width, height });
        await reopenedOnboarding.getByRole('button', { name: 'Step 1 of 5: Welcome' }).click();
        const primary = reopenedOnboarding.locator('.ob-btn-primary');
        for (const step of ['welcome', 'sites', 'mode', 'theme']) {
          const at = `${step} at ${width}x${height}`;
          await expect(reopenedOnboarding.locator('.ob-shell')).toHaveAttribute('data-step', step);
          await expect(primary, at).toBeInViewport({ ratio: 1 });
          const layout = await reopenedOnboarding.locator('.ob-page').evaluate((page) => {
            const body = page.parentElement as HTMLElement;
            const title = (page.querySelector('.ob-title') as HTMLElement).getBoundingClientRect();
            return {
              overflow: page.scrollWidth - page.clientWidth,
              titleCenter: (title.left + title.right) / 2,
              scrollBar: body.offsetWidth - body.clientWidth,
            };
          });
          expect(layout.overflow, at).toBe(0);
          expect(layout.titleCenter, at).toBeCloseTo(width / 2, 0);
          scrollBars += layout.scrollBar > 0 ? 1 : 0;
          if (step !== 'theme') {
            await primary.click();
          }
        }
      }
      expect(scrollBars, 'steps with a scroll bar').toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  });
});
