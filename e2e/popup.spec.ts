import { OPTIONS_TITLE } from '../project';
import { LIVE_THEMES } from '../src/core/theme-effects/live-themes';
import { applyLiveTheme, DEFAULT_THEME_DOCUMENT } from '../src/core/theming/config';
import { THEME_LIBRARY_KEY } from '../src/core/theming/library';
import { THEME_FONT_STACKS } from '../src/core/theming/types';
import { FILTERED_ATTR, FILTERED_HIDDEN } from '../src/features/post-filters/markers';
import { expect, ORIGIN, test } from './extension';

const FEED = `${ORIGIN}/`;

test('extension toolbar popup controls live Facebook tab (Starter Mode, Quick Theme, Quick Mute, and deep-link to Options)', async ({
  page,
  openPopup,
}) => {
  await page.goto(FEED);
  // Wait for content script to mount and be ready.
  await expect(page.locator('[aria-posinset]').first()).toBeVisible();

  const popup = await openPopup();

  await expect(popup.getByRole('heading', { name: 'Facebook' })).toBeVisible();
  await expect(popup.getByText(/Active/)).toBeVisible();

  // Popup must fit cleanly inside Chrome's 600px cap with no unnecessary vertical scrollbar.
  const popupMetrics = await popup.evaluate(() => {
    const body = document.querySelector('.qp-body') as HTMLElement | null;
    const root = document.querySelector('.qp-root') as HTMLElement | null;
    return {
      rootHeight: root?.getBoundingClientRect().height ?? 0,
      bodyScrollHeight: body?.scrollHeight ?? 0,
      bodyClientHeight: body?.clientHeight ?? 0,
    };
  });
  expect(popupMetrics.rootHeight).toBeLessThanOrEqual(600);
  expect(popupMetrics.bodyScrollHeight).toBeLessThanOrEqual(popupMetrics.bodyClientHeight + 1);

  // Starter Modes: Clean · Calm · Focus with live hover preview & coupled Quick Control deltas.
  await popup.getByRole('button', { name: 'Calm', exact: true }).hover();
  await expect(popup.getByText(/Clean \+ opens to Friends feed/i)).toBeVisible();
  await expect(popup.getByText('→ Friends')).toBeVisible();

  // Clicking Focus enables Hide ads (hiding Sourdough School live) and switches mode cleanly!
  await popup.getByRole('button', { name: 'Focus', exact: true }).click();
  await expect(popup.getByRole('button', { name: 'Focus', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const adPost = page
    .locator('[aria-posinset]')
    .filter({ has: page.locator('h4', { hasText: 'Sourdough School' }) });
  await expect(adPost).toHaveAttribute(FILTERED_ATTR, FILTERED_HIDDEN);

  // Switching Focus -> Calm -> Clean stays responsive and updates active mode.
  await popup.getByRole('button', { name: 'Calm', exact: true }).click();
  await expect(popup.getByRole('button', { name: 'Calm', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await popup.getByRole('button', { name: 'Clean', exact: true }).click();
  await expect(popup.getByRole('button', { name: 'Clean', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Quick Theme dot applies Catppuccin Mocha live onto the open Facebook tab!
  await popup.getByRole('button', { name: 'Catppuccin Mocha theme' }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--web-wash').trim(),
      ),
    )
    .toBe('#1e1e2e');

  // Quick Mute hides matching post live on the Facebook tab!
  await popup.getByRole('textbox', { name: 'Quick mute keyword' }).fill('typewriter');
  await popup.getByRole('button', { name: 'Hide', exact: true }).click();
  const bram = page
    .locator('[aria-posinset]')
    .filter({ has: page.locator('h4', { hasText: 'Bram Okafor' }) });
  await expect(bram).toHaveAttribute(FILTERED_ATTR, FILTERED_HIDDEN);

  // Clicking "Theme Studio" opens the full Options dialog directly to Appearance on the Facebook tab!
  await popup.getByRole('button', { name: /Theme Studio/i }).click();
  const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Appearance' })).toBeVisible();
});

test('toolbar popup pops out into its own window that keeps controlling the same tab', async ({
  page,
  context,
  openPopup,
}) => {
  await page.goto(FEED);
  await expect(page.locator('[aria-posinset]').first()).toBeVisible();

  const popup = await openPopup();
  await expect(popup.getByRole('heading', { name: 'Facebook' })).toBeVisible();

  const [poppedOut] = await Promise.all([
    context.waitForEvent('page'),
    popup.getByRole('button', { name: 'Pop out' }).click(),
  ]);
  await expect(poppedOut).toHaveURL(/\/popup\.html\?tab=\d+$/);
  await expect(poppedOut.getByRole('heading', { name: 'Facebook' })).toBeVisible();
  // Already popped out, so it offers no second pop-out.
  await expect(poppedOut.getByRole('button', { name: 'Pop out' })).toHaveCount(0);

  // It drives the original tab even though it is not that window's active tab.
  await poppedOut.getByRole('button', { name: 'Focus', exact: true }).click();
  const adPost = page
    .locator('[aria-posinset]')
    .filter({ has: page.locator('h4', { hasText: 'Sourdough School' }) });
  await expect(adPost).toHaveAttribute(FILTERED_ATTR, FILTERED_HIDDEN);

  // Opening Settings from the popped-out window leaves the window open.
  await poppedOut.getByRole('button', { name: /Theme Studio/i }).click();
  await expect(page.getByRole('dialog', { name: OPTIONS_TITLE })).toBeVisible();
  expect(poppedOut.isClosed()).toBe(false);
  await poppedOut.close();
});

test('toolbar popup applies a Live Theme from the rail and scrolls the rail with its arrow', async ({
  page,
  openPopup,
}) => {
  await page.goto(FEED);
  await expect(page.locator('[aria-posinset]').first()).toBeVisible();

  const popup = await openPopup();
  await popup.setViewportSize({ width: 360, height: 600 });
  const rail = popup.getByRole('group', { name: 'Live Themes' });
  await expect(rail.getByRole('button')).toHaveCount(7);

  // On first run the whole menu fits Chrome's 600px popup without scrolling, even when a
  // wide system font or another mode's text wraps the mode hint onto its second line.
  const hint = popup.locator('.qp-mode-hint');
  await hint.evaluate((el) => {
    el.style.letterSpacing = '1.5px';
  });
  expect((await hint.boundingBox())?.height).toBeGreaterThan(25);
  const body = popup.locator('.qp-body');
  expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);

  // The far end is cut off, and the arrow over it pages the rail along.
  const strip = popup.locator('.qp-strip', { has: rail });
  await expect(strip.locator('.qp-strip-arrow[data-side="start"]')).toBeHidden();
  await rail.hover();
  await strip.locator('.qp-strip-arrow[data-side="end"]').click();
  await expect.poll(() => rail.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);
  await expect(strip.locator('.qp-strip-arrow[data-side="start"]')).toBeVisible();

  // Clicking a tile starts the whole scene on the page, and it becomes the tile in use.
  const coralLagoon = rail.getByRole('button', { name: 'Coral Lagoon, Live Theme' });
  await coralLagoon.click();
  await expect(page.locator('[data-fs-backdrop="coral-shoreline"]')).toBeAttached();
  await expect(coralLagoon).toHaveAttribute('aria-pressed', 'true');
  const fxGroup = popup.getByRole('group', { name: 'Live effects' });
  await expect(fxGroup).toBeVisible();
  await expect(fxGroup.getByRole('button', { name: 'Full' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Hovering a differently named theme updates the left-side badge without shifting the right-pinned controls.
  const fxBoxBefore = await fxGroup.boundingBox();
  const stopBoxBefore = await popup.getByRole('button', { name: 'Stop' }).boundingBox();
  await popup.getByRole('button', { name: 'Warm Paper theme' }).hover();
  await expect(popup.locator('.qp-theme-badge')).toContainText('Warm Paper');
  expect((await fxGroup.boundingBox())?.x).toBe(fxBoxBefore?.x);
  expect((await popup.getByRole('button', { name: 'Stop' }).boundingBox())?.x).toBe(
    stopBoxBefore?.x,
  );
  await popup.locator('.qp-header').hover();

  const clickFxSelector = '[data-feed-sanity="theme-click-fx"]';
  const triggerClickFx = (): Promise<number> =>
    page.evaluate((sel) => {
      const target = document.querySelector('a, button, [role="button"]');
      target?.dispatchEvent(
        new PointerEvent('pointerdown', {
          button: 0,
          clientX: 60,
          clientY: 60,
          bubbles: true,
          composed: true,
        }),
      );
      return document.querySelector(sel)?.shadowRoot?.childElementCount ?? 0;
    }, clickFxSelector);

  // Full mode spawns click FX particles on interactive targets.
  await expect.poll(triggerClickFx).toBeGreaterThan(0);

  // Calm mode tears down click FX live while keeping the animated backdrop running.
  await fxGroup.getByRole('button', { name: 'Calm' }).click();
  await expect(fxGroup.getByRole('button', { name: 'Calm' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator(clickFxSelector)).toHaveCount(0);
  await expect(page.locator('[data-fs-backdrop="coral-shoreline"]')).toBeAttached();
  expect(await triggerClickFx()).toBe(0);
  await expect(page.locator(clickFxSelector)).toHaveCount(0);

  // Switching to Christmas Eve while Calm is active keeps Calm pressed, keeps click FX off,
  // and suppresses foreground close-snow flakes (while keeping static corner frost).
  const christmasEve = rail.getByRole('button', { name: /Christmas Eve, Live Theme/ });
  await christmasEve.click();
  await expect(page.locator('[data-fs-backdrop="snowy-lane"]')).toBeAttached();
  await expect(fxGroup.getByRole('button', { name: 'Calm' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(await triggerClickFx()).toBe(0);
  const foregroundDecorations = (): Promise<{
    readonly canvases: number;
    readonly flakes: number;
  }> =>
    page.evaluate(() => {
      const fg = document.querySelector('[data-feed-sanity="theme-foreground"]');
      const root = fg?.shadowRoot ?? fg;
      return {
        canvases: root ? root.querySelectorAll('canvas').length : 0,
        flakes: root ? root.querySelectorAll('span').length : 0,
      };
    });
  await expect.poll(foregroundDecorations).toEqual({ canvases: 2, flakes: 0 });

  // Back to Full restores both click FX and Christmas Eve's foreground close-snow flakes live.
  await fxGroup.getByRole('button', { name: 'Full' }).click();
  await expect(fxGroup.getByRole('button', { name: 'Full' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect.poll(triggerClickFx).toBeGreaterThan(0);
  await expect.poll(() => foregroundDecorations().then((d) => d.flakes)).toBeGreaterThan(0);

  // Stop button clears live effects while keeping the color palette, and hides the FX controls.
  const stopBtn = popup.getByRole('button', { name: 'Stop' });
  await expect(stopBtn).toBeVisible();
  await stopBtn.click();
  await expect(page.locator('[data-fs-backdrop="snowy-lane"]')).toHaveCount(0);
  await expect(fxGroup).toHaveCount(0);
  await expect(stopBtn).toHaveCount(0);

  // Re-applying Coral Lagoon and picking a plain color from the strip replaces the scene too.
  await coralLagoon.click();
  await expect(page.locator('[data-fs-backdrop="coral-shoreline"]')).toBeAttached();
  await expect(fxGroup).toBeVisible();
  await popup.getByRole('button', { name: 'Warm Paper theme' }).click();
  await expect(page.locator('[data-fs-backdrop="coral-shoreline"]')).toHaveCount(0);
  await expect(fxGroup).toHaveCount(0);
});

test('a popped-out unsupported-site menu opens Settings in its own window', async ({
  page,
  context,
  openPopup,
}) => {
  await page.goto('about:blank');

  const popup = await openPopup();
  const [poppedOut] = await Promise.all([
    context.waitForEvent('page'),
    popup.getByRole('button', { name: 'Pop out' }).click(),
  ]);
  await expect(poppedOut.getByText('Not active on this page')).toBeVisible();

  const pageCountBefore = context.pages().length;
  await poppedOut.getByRole('button', { name: /All settings/i }).click();
  await expect(poppedOut).toHaveURL(/\/options\.html/);
  await expect(poppedOut.getByRole('main', { name: OPTIONS_TITLE })).toBeVisible();
  expect(context.pages()).toHaveLength(pageCountBefore);
  await poppedOut.close();
});

test('extension toolbar popup gates Show beta behind Sites tab and opens standalone Settings window with site switcher', async ({
  page,
  context,
  store,
  openPopup,
}) => {
  await page.goto('about:blank');

  const popup = await openPopup();
  await expect(popup.getByText('Not active on this page')).toBeVisible();
  // The unsupported-site menu pops out like the site menu does.
  await expect(popup.getByRole('button', { name: 'Pop out' })).toBeVisible();
  await expect(popup.getByText('Facebook')).toBeVisible();
  await expect(popup.getByText('X (Twitter)')).toBeVisible();
  await expect(popup.getByText('YouTube')).toBeVisible();
  await expect(popup.getByText('Hacker News')).toBeVisible();
  await expect(popup.getByText('Truth Social')).toBeVisible();
  // Neither experimental sites nor "Show beta" appear on the main plugin menu until opted in via Sites tab.
  await expect(popup.getByRole('button', { name: 'Show beta' })).toHaveCount(0);
  await expect(popup.getByText('Instagram')).toHaveCount(0);
  await expect(popup.getByText('Reddit')).toHaveCount(0);
  await expect(popup.getByText('Gmail')).toHaveCount(0);

  // Clicking "All settings" from an unsupported tab opens the standalone Settings window.
  const settingsPagePromise = context.waitForEvent('page');
  await popup.getByRole('button', { name: /All settings/i }).click();
  const settingsPage = await settingsPagePromise;
  await settingsPage.waitForLoadState();

  await expect(settingsPage.getByRole('main', { name: OPTIONS_TITLE })).toBeVisible();
  await expect(
    settingsPage.getByRole('button', { name: /Switch site \(Facebook\)/ }),
  ).toBeVisible();

  // Switching sites via the top-left rich dropdown loads X (Twitter)'s settings.
  await settingsPage.getByRole('button', { name: /Switch site \(Facebook\)/ }).click();
  await expect(settingsPage.getByRole('listbox')).toBeVisible();
  await settingsPage.getByRole('option', { name: /X \(Twitter\)/ }).click();
  await expect(
    settingsPage.getByRole('button', { name: /Switch site \(X \(Twitter\)\)/ }),
  ).toBeVisible();
  await expect(settingsPage.getByRole('button', { name: 'Timeline & Clutter' })).toBeVisible();

  // The setup guide opens in its own window, and Settings stays where it was.
  const [setupGuide] = await Promise.all([
    context.waitForEvent('page'),
    settingsPage.getByRole('button', { name: 'Setup guide' }).click(),
  ]);
  await expect(setupGuide).toHaveURL(/\/onboarding\.html/);
  await setupGuide.close();
  await expect(settingsPage.getByRole('button', { name: 'Timeline & Clutter' })).toBeVisible();

  // Visiting the Sites tab and enabling "Show experimental sites" unlocks experimental sites everywhere.
  await settingsPage
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('button', { name: /^Sites\b/ })
    .click();
  await settingsPage.getByRole('checkbox', { name: 'Show experimental sites' }).click();
  await expect(settingsPage.getByRole('button', { name: 'Enable Reddit' })).toBeVisible();

  // Top-left site switcher now lists beta sites too.
  await settingsPage.getByRole('button', { name: /Switch site \(X \(Twitter\)\)/ }).click();
  await expect(settingsPage.getByRole('option', { name: /Reddit/ })).toBeVisible();
  await settingsPage.keyboard.press('Escape');

  // Re-opening the toolbar popup on an unsupported tab now displays "Show beta" (and toggles beta rows).
  const popupAfter = await openPopup();
  const showBeta = popupAfter.getByRole('button', { name: 'Show beta' });
  await expect(showBeta).toBeVisible();
  await showBeta.click();
  await expect(popupAfter.getByText('Instagram')).toBeVisible();
  await expect(popupAfter.getByText('Reddit')).toBeVisible();
  await expect(popupAfter.getByText('Gmail')).toBeVisible();

  // Enabling Reddit via storage keeps it visible even when collapsing beta. Its hosts
  // are optional and were never granted, so the row also says it needs access.
  await store({ 'v2/sites': { reddit: true } });
  await popupAfter.getByRole('button', { name: 'Hide beta' }).click();
  await expect(popupAfter.getByText('Reddit', { exact: true })).toBeVisible();
  await expect(popupAfter.getByText(/needs access to Reddit/)).toBeVisible();
  await expect(popupAfter.getByText('Instagram')).toHaveCount(0);
  await expect(popupAfter.getByText('Gmail')).toHaveCount(0);

  // Clicking "Theme Studio" while the standalone Settings window is already open reuses and navigates it.
  const pageCountBefore = context.pages().length;
  await popupAfter.getByRole('button', { name: /Theme Studio/i }).click();
  await expect(settingsPage.getByRole('heading', { name: 'Appearance' })).toBeVisible();
  expect(context.pages().length).toBeLessThanOrEqual(pageCountBefore);
  await settingsPage.close();
});

test('extension toolbar popup previews & switches My Themes, pauses live backdrop motion, and omits Apply to all sites', async ({
  page,
  store,
  openPopup,
}) => {
  const phosphorTheme = LIVE_THEMES.find((v) => v.id === 'phosphor-rain')!;
  const savedDoc = {
    ...applyLiveTheme(DEFAULT_THEME_DOCUMENT, phosphorTheme),
    id: 'midnight-rain',
    meta: {
      name: 'Midnight Rain',
      swatches: ['#040c06', '#0e2514', '#22c55e', '#b6f7c8'],
    },
  };
  await store({
    [THEME_LIBRARY_KEY]: {
      schemaVersion: 1,
      hoverPreview: true,
      themes: [{ id: 'midnight-rain', document: savedDoc, savedAt: 1000, updatedAt: 1000 }],
    },
  });

  await page.goto(FEED);
  await expect(page.locator('[aria-posinset]').first()).toBeVisible();

  const popup = await openPopup();
  const savedChip = popup.getByRole('button', { name: 'Midnight Rain' });
  await expect(savedChip).toBeVisible();

  // Hovering the saved theme live-previews on the open Facebook tab, and leaving restores Site Default.
  await savedChip.hover();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        backdrop: document.querySelector('[data-fs-backdrop="digital-rain"]') !== null,
        accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      })),
    )
    .toEqual({ backdrop: true, accent: '#22c55e' });

  await popup.getByRole('heading', { name: 'Facebook' }).hover();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        backdrop: document.querySelector('[data-fs-backdrop="digital-rain"]') !== null,
        userStyle: document.querySelector('#feed_sanity_user_theme') !== null,
      })),
    )
    .toEqual({ backdrop: false, userStyle: false });

  // Clicking applies the saved theme + live Digital Rain backdrop onto Facebook.
  await savedChip.click();
  await expect(savedChip).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(() =>
      page.evaluate(() => document.querySelector('[data-fs-backdrop="digital-rain"]') !== null),
    )
    .toBe(true);

  // Pausing backdrop motion updates the popup label and persists paused state.
  await popup.getByRole('button', { name: 'Pause' }).click();
  await expect(popup.getByText('Midnight Rain · Digital Rain · Paused')).toBeVisible();

  // Even with effects running and the My Themes strip visible, the popup stays inside Chrome's 600px cap.
  const fullHeightMetrics = await popup.evaluate(() => {
    const root = document.querySelector('.qp-root') as HTMLElement | null;
    const footer = document.querySelector('.qp-footer') as HTMLElement | null;
    return {
      rootHeight: root?.getBoundingClientRect().height ?? 0,
      footerBottom: footer?.getBoundingClientRect().bottom ?? 0,
    };
  });
  expect(fullHeightMetrics.rootHeight).toBeLessThanOrEqual(600);
  expect(fullHeightMetrics.footerBottom).toBeLessThanOrEqual(600);

  // The plugin menu does not render an "Apply theme to all sites" button.
  await expect(popup.getByRole('button', { name: /Apply theme to all sites/i })).toHaveCount(0);

  // Closing the popup abruptly mid-hover restores the saved theme via port.onDisconnect.
  await popup.getByRole('button', { name: 'Warm Paper theme' }).hover();
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--web-wash').trim(),
      ),
    )
    .toBe('#f4efe6');

  await popup.close();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        backdrop: document.querySelector('[data-fs-backdrop="digital-rain"]') !== null,
        accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      })),
    )
    .toEqual({ backdrop: true, accent: '#22c55e' });
});

test('Stats for Nerds tracks blocked ads and scroll mileage live and opens from the toolbar popup', async ({
  page,
  openPopup,
}) => {
  await page.goto(FEED);
  await expect(page.locator('[aria-posinset]').first()).toBeVisible();

  const popup = await openPopup();
  await popup.getByRole('button', { name: 'Focus', exact: true }).click();
  const adPost = page
    .locator('[aria-posinset]')
    .filter({ has: page.locator('h4', { hasText: 'Sourdough School' }) });
  await expect(adPost).toHaveAttribute(FILTERED_ATTR, FILTERED_HIDDEN);

  // Scroll the feed to register real scroll mileage on the odometer.
  const scrolledPx = await page.evaluate(() => {
    window.scrollTo(0, 480);
    document.dispatchEvent(new Event('scroll'));
    return Math.round(window.scrollY);
  });
  expect(scrolledPx).toBeGreaterThan(0);
  await page.waitForTimeout(250);

  // Clicking the Stats for Nerds button in the popup footer deep-links directly to Stats for Nerds.
  await popup.getByRole('button', { name: 'Stats for Nerds' }).click();
  const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Stats for Nerds' })).toBeVisible();
  await expect(dialog.locator('.ns-trophy', { hasText: 'First Blood' })).toHaveAttribute(
    'data-unlocked',
    'true',
  );
  await expect(dialog.getByText(/Noisiest: Facebook/)).toBeVisible();
  await expect(dialog.getByText(`${scrolledPx.toLocaleString()} px`)).toBeVisible();

  // Absurd unit converter (Titanics & Raccoons) and Metric toggle respond live.
  await dialog.getByRole('button', { name: /Titanics/ }).click();
  await expect(dialog.locator('.ns-odometer-absurd')).toContainText(/Titanic/);
  await dialog.getByRole('button', { name: /Raccoons/ }).click();
  await expect(dialog.locator('.ns-odometer-absurd')).toContainText(/raccoons/);
  await dialog.getByRole('button', { name: 'km / m' }).click();
  await expect(dialog.locator('.ns-odometer-digits')).toHaveText(/\b(cm|m|km)$/);
});

test('toolbar popup keeps all buttons inside 360px without clipping when wide theme fonts are active', async ({
  page,
  openPopup,
}) => {
  await page.goto(FEED);
  await expect(page.locator('[aria-posinset]').first()).toBeVisible();

  const popup = await openPopup();
  await popup.setViewportSize({ width: 360, height: 600 });

  // Apply Christmas Eve (switches --fs-font to Georgia serif and shows live FX controls).
  const rail = popup.getByRole('group', { name: 'Live Themes' });
  await rail.getByRole('button', { name: /Christmas Eve, Live Theme/ }).click();
  await expect(popup.locator('.qp-theme-badge')).toContainText('Christmas Eve');

  const fontStacks = [
    { name: 'christmas-eve-serif', stack: THEME_FONT_STACKS.serif },
    { name: 'digital-rain-mono', stack: THEME_FONT_STACKS.mono },
    { name: 'hackernews-verdana', stack: 'Verdana, Geneva, sans-serif' },
  ];
  const siteLabels = [
    'All Truth Social settings',
    'All Hacker News settings',
    'All X (Twitter) settings',
  ];

  const violations = await popup.evaluate(
    ({ fontStacks: stacks, siteLabels: labels }) => {
      const problems: string[] = [];
      const root = document.querySelector<HTMLElement>('.qp-root');
      const growLabel = document.querySelector<HTMLElement>(
        '.qp-footer .qp-btn-grow .qp-btn-label',
      );
      const liveMore = document.querySelector<HTMLElement>('.qp-live-more');
      const liveMoreLabel = liveMore?.querySelector<HTMLElement>('.qp-live-more-label');
      if (!root || !growLabel || !liveMore || !liveMoreLabel) {
        return ['missing expected popup layout elements'];
      }
      const staticButtons = [...root.querySelectorAll<HTMLElement>('button')]
        .filter((btn) => !btn.closest('.qp-strip-track') && !btn.closest('.qp-footer'))
        .map((btn) => ({ btn, inner: btn.querySelector<HTMLElement>('.qp-btn-label') }));
      const footerButtons = [...root.querySelectorAll<HTMLElement>('.qp-footer button')].map(
        (btn) => ({ btn, inner: btn.querySelector<HTMLElement>('.qp-btn-label') }),
      );
      const checkButtons = (
        items: ReadonlyArray<{ readonly btn: HTMLElement; readonly inner: HTMLElement | null }>,
        rootRight: number,
        context: string,
      ): void => {
        for (const { btn, inner } of items) {
          const rect = btn.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) {
            continue;
          }
          if (rect.right > rootRight + 0.5) {
            problems.push(
              `${context}: ${btn.className} overflows root (${Math.round(rect.right)} > ${Math.round(rootRight)})`,
            );
          }
          if (inner && inner.scrollWidth > inner.clientWidth + 1) {
            problems.push(
              `${context}: ${btn.className} label clipped (${inner.scrollWidth} > ${inner.clientWidth})`,
            );
          }
        }
      };

      for (const { name, stack } of stacks) {
        document.documentElement.style.setProperty('--fs-font', stack);
        const rootRight = root.getBoundingClientRect().right;
        checkButtons(staticButtons, rootRight, name);
        // Single-line 10.5px label renders at ~13px; wrapped 2-line text is >= 25px.
        if (liveMoreLabel.getBoundingClientRect().height > 18) {
          problems.push(`${name}: .qp-live-more-label wrapped onto multiple lines`);
        }
        if (liveMore.scrollWidth > liveMore.clientWidth + 1) {
          problems.push(
            `${name}: .qp-live-more clipped (${liveMore.scrollWidth} > ${liveMore.clientWidth})`,
          );
        }
        for (const label of labels) {
          growLabel.textContent = label;
          checkButtons(footerButtons, rootRight, `${name}/${label}`);
        }
      }
      return problems;
    },
    { fontStacks, siteLabels },
  );

  expect(violations).toEqual([]);
});
