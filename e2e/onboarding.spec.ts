import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import type { BrowserContext, Page, Route, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import { ONBOARDING_STATE_KEY } from '../src/core/onboarding';
import { THEME_LIBRARY_KEY } from '../src/core/theming/library';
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
        onboarding.getByRole('heading', { name: /Welcome to Feed Sanity/i }),
      ).toBeVisible();

      // Walk through the wizard: Welcome -> Sites -> Mode & Theme -> Ready.
      await onboarding.getByRole('button', { name: 'Continue' }).click();
      await expect(onboarding.getByRole('heading', { name: 'Choose your sites' })).toBeVisible();

      await onboarding.getByRole('button', { name: 'Continue' }).click();
      await onboarding.getByRole('button', { name: /Calm/i }).click();
      await onboarding.getByRole('button', { name: /Midnight Slate/i }).click();
      await onboarding.getByRole('button', { name: 'Apply & continue' }).click();

      await expect(
        onboarding.getByRole('heading', { name: /You're ready for calmer feeds/i }),
      ).toBeVisible();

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

      // Close onboarding via Done button.
      await onboarding.getByRole('button', { name: 'Done' }).click();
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
        reopenedOnboarding.getByRole('heading', { name: /Welcome to Feed Sanity/i }),
      ).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
