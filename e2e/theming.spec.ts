import { OPTIONS_TITLE } from '../project';
import { parseCssColor } from '../src/core/theming/color';
import {
  applyThemePreset,
  DEFAULT_THEME_DOCUMENT,
  updateThemeEffects,
  updateThemeTypography,
} from '../src/core/theming/config';
import { THEME_FILE_FORMAT } from '../src/core/theming/document';
import { expect, ORIGIN, THEME_KEY, test } from './extension';

const FEED = `${ORIGIN}/`;
const STORIES = `${ORIGIN}/stories/`;

test('applies Appearance themes live immediately with Undo, supports disclosures, and persists after reload', async ({
  page,
  pressToolbarButton,
}) => {
  await page.goto(FEED);
  await pressToolbarButton();

  const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
  await expect(dialog).toBeVisible();

  // Appearance panel is automatically attached and shows presets.
  await dialog.getByRole('button', { name: 'Appearance' }).click();
  await expect(dialog.getByRole('button', { name: /^Site Default/i })).toBeVisible();

  // Selecting Catppuccin Mocha applies live on BOTH Facebook (`--web-wash`) and Feed Sanity's own Shadow UI (`--fs-accent`).
  await dialog.getByRole('button', { name: /Catppuccin Mocha/i }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--web-wash').trim(),
      ),
    )
    .toBe('#1e1e2e');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const host = document.querySelector('#feed_sanity_options');
        return host ? getComputedStyle(host).getPropertyValue('--fs-accent').trim() : '';
      }),
    )
    .toBe('#cba6f7');

  // Undo toast reverts immediately to Site Default cleanly.
  await dialog.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('#feed_sanity_user_theme')).toHaveCount(0);

  // Switching to Sites shows production sites and reveals experimental sites on toggle.
  await dialog.getByRole('button', { name: /^Sites/ }).click();
  await expect(dialog.getByText('X (Twitter)', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Instagram', { exact: true })).toHaveCount(0);
  await dialog.getByRole('checkbox', { name: 'Show experimental sites' }).click();
  await expect(dialog.getByText('Instagram', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Reddit', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Gmail', { exact: true })).toBeVisible();

  // Configure Warm Paper + custom accent + Editorial Serif + custom CSS via disclosures (instant apply!).
  await dialog.getByRole('button', { name: 'Appearance' }).click();
  await dialog.getByRole('button', { name: /Warm Paper/i }).click();
  await dialog.getByRole('button', { name: /Customize colors/i }).click();
  await dialog.getByRole('textbox', { name: 'Accent', exact: true }).fill('#ff5500');
  await dialog.getByRole('combobox', { name: 'Typography' }).selectOption('serif');
  await dialog.getByRole('button', { name: /Custom CSS/i }).click();
  await dialog.getByRole('textbox', { name: 'Custom CSS' }).fill('body { outline-offset: 7px; }');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();

  // Reloading the page persists the theme and applies it automatically.
  await page.reload();
  await expect(page.locator('#feed_sanity_user_theme')).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate(() => ({
        wash: getComputedStyle(document.documentElement).getPropertyValue('--web-wash').trim(),
        accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
        font: getComputedStyle(document.body).fontFamily,
        outlineOffset: getComputedStyle(document.body).outlineOffset,
      })),
    )
    .toEqual({
      wash: '#f4efe6',
      accent: '#ff5500',
      font: expect.stringMatching(/Georgia/i),
      outlineOffset: '7px',
    });
});

test('keeps Site Default colors untouched when only Typography is customized', async ({
  page,
  store,
}) => {
  await store({
    [THEME_KEY]: updateThemeTypography(DEFAULT_THEME_DOCUMENT, 'mono'),
  });

  await page.goto(FEED);
  await expect(page.locator('#feed_sanity_user_theme')).toHaveCount(1);

  const styleText = await page.locator('#feed_sanity_user_theme').textContent();
  expect(styleText).toContain('font-family:');
  expect(styleText).not.toContain('--web-wash');
  expect(styleText).not.toContain('color-scheme');
});

test('imports Tier 2 Custom Scene (verified data) and Tier 3 Opt-In GLSL Shader with live custom tuners', async ({
  page,
  pressToolbarButton,
}) => {
  await page.goto(FEED);
  await pressToolbarButton();

  const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Appearance' }).click();
  await dialog.getByRole('button', { name: /Import \/ Export theme/i }).click();

  // 1. Tier 2 Custom Scene imports safely as Verified data and mounts a live Canvas 2D backdrop.
  const customSceneTheme = JSON.stringify({
    format: THEME_FILE_FORMAT,
    schemaVersion: 1,
    meta: { name: 'Sakura Drift' },
    palette: {
      colorScheme: 'dark',
      background: '#130d1e',
      surface: '#1d1530',
      text: '#f5ecff',
      accent: '#f472b6',
    },
    effects: {
      backdrop: {
        id: 'custom-scene',
        intensity: 0.85,
        scene: {
          fps: 24,
          layers: [
            { kind: 'gradient', style: 'linear', colors: ['background', '#2a1640', 'accent'] },
            {
              kind: 'particles',
              shape: 'petal',
              count: 36,
              sizeMin: 4,
              sizeMax: 10,
              speed: 0.7,
              angle: 110,
              spread: 25,
              color: '#fbcfe8',
            },
          ],
        },
      },
      surface: { finish: 'glass', glassStrength: 0.25 },
    },
  });

  await dialog.getByRole('textbox', { name: 'Paste theme JSON' }).fill(customSceneTheme);
  await dialog.getByRole('button', { name: 'Preview import' }).click();
  await expect(dialog.getByText('Verified data')).toBeVisible();
  await expect(dialog.getByText('Scene (2 layers)')).toBeVisible();
  await dialog.getByRole('button', { name: 'Apply imported theme' }).click();

  await expect(dialog.getByText(/Custom Scene active \(2 layers\)/i)).toBeVisible();
  await expect(page.locator('[data-fs-backdrop="custom-scene"]')).toHaveCount(1);
  await expect(
    page.locator('[data-fs-backdrop="custom-scene"] canvas[data-fs-renderer="canvas2d"]'),
  ).toHaveCount(1);

  // 2. Tier 3 Custom GLSL Shader requires explicit opt-in and renders its custom uniform slider.
  const customShaderTheme = JSON.stringify({
    format: THEME_FILE_FORMAT,
    schemaVersion: 1,
    meta: { name: 'Neon Plasma' },
    palette: {
      colorScheme: 'dark',
      background: '#080c16',
      surface: '#111829',
      text: '#e6edf7',
      accent: '#38bdf8',
    },
    effects: {
      backdrop: {
        id: 'custom-shader',
        intensity: 0.85,
        shader: {
          fragment:
            'void mainImage(out vec4 fragColor, in vec2 fragCoord) { vec2 uv = fragCoord / u_resolution; fragColor = premultiply(mix(u_bg, u_accent, 0.5 + 0.5 * sin(uv.x * u_density + u_time)), 0.85); }',
          fallbackColors: ['#080c16', '#38bdf8'],
          params: [
            {
              key: 'density',
              kind: 'number',
              label: 'Wave density',
              min: 1,
              max: 12,
              step: 1,
              defaultValue: 6,
            },
          ],
        },
      },
    },
  });

  await dialog.getByRole('textbox', { name: 'Paste theme JSON' }).fill(customShaderTheme);
  await dialog.getByRole('button', { name: 'Preview import' }).click();
  await expect(dialog.getByText('Includes GPU shader')).toBeVisible();

  const shaderCheckbox = dialog.getByRole('checkbox', { name: /Include custom GPU shader/i });
  await expect(shaderCheckbox).not.toBeChecked();
  await shaderCheckbox.check();
  await dialog.getByRole('button', { name: 'Apply imported theme' }).click();

  await expect(dialog.getByText('Custom GPU Shader active')).toBeVisible();
  await expect(dialog.getByRole('slider', { name: 'Wave density' })).toBeVisible();
  await expect(page.locator('[data-fs-backdrop="custom-shader"]')).toHaveCount(1);
});

test('keeps Facebook Stories video stage black under light themes on both direct loads and Home push-view dialogs after healer settle', async ({
  page,
  store,
}) => {
  const warmPaperDoc = applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper');
  const warmWash = warmPaperDoc.palette!.background;
  const warmText = warmPaperDoc.palette!.text;
  await store({ [THEME_KEY]: warmPaperDoc });

  const parseColor = (css: string) => {
    const parsed = parseCssColor(css);
    expect(parsed, `Unexpected computed color: ${css}`).not.toBeNull();
    return parsed!;
  };
  const expectWebWash = (expected: string) =>
    expect
      .poll(() =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue('--web-wash').trim(),
        ),
      )
      .toBe(expected);

  // 1. Direct `/stories/` navigation in native light mode: the `[role="main"]` stage must stay
  //    pitch black past the 120 ms healer debounce while the light theme applies to chrome.
  await page.goto(STORIES);
  await page.evaluate(() => {
    document.documentElement.classList.add('__fb-light-mode');
    document.body.style.backgroundColor = 'rgb(255, 255, 255)';
  });
  await expect(page.locator('html')).toHaveAttribute('data-fs-fb-stories', '1');
  await expectWebWash(warmWash);

  // Wait past MUTATION_HEAL_DELAY_MS (120 ms) + display-mode-sync debounce (150 ms) to catch
  // any delayed Layer 2 white-flash regression.
  await page.waitForTimeout(450);

  const directState = await page.evaluate(() => {
    const main = document.querySelector('[role="main"]')!;
    const banner = document.querySelector('[role="banner"]')!;
    return {
      stageBg: getComputedStyle(main).backgroundColor,
      stageHealBg: main.getAttribute('data-fs-heal-bg'),
      bannerBg: getComputedStyle(banner).backgroundColor,
    };
  });
  expect(directState.stageBg).toBe('rgb(0, 0, 0)');
  expect(directState.stageHealBg).toBeNull();
  const bannerRgb = parseColor(directState.bannerBg);
  expect(Math.min(bannerRgb.r, bannerRgb.g, bannerRgb.b)).toBeGreaterThanOrEqual(210);

  // 2. SPA push-view Stories opened from Home: first establish native light-mode Facebook on Home
  //    (matching real Facebook where `html.__fb-light-mode` is already present before clicking a
  //    story, and waiting past `SCHEME_RECHECK_DEBOUNCE_MS = 80 ms` so `hostScheme === 'light'`
  //    is confirmed before mounting the push-view dialog).
  await page.goto(FEED);
  await expectWebWash(warmWash);

  await page.evaluate(() => {
    const fbTokens = document.createElement('style');
    fbTokens.id = 'e2e-fb-mode-tokens';
    fbTokens.textContent = `
      html.__fb-light-mode, .__fb-light-mode {
        --web-wash: #f0f2f5;
        --surface-background: #ffffff;
        --primary-text: #050505;
      }
      html.__fb-dark-mode, .__fb-dark-mode {
        --web-wash: #18191a;
        --surface-background: #242526;
        --primary-text: #e4e6eb;
      }
      #e2e-stories-dialog {
        position: fixed;
        inset: 0;
        display: flex;
        z-index: 20;
      }
      #e2e-stories-sidebar {
        width: 360px;
        background-color: var(--surface-background);
        color: var(--primary-text);
      }
      #e2e-stories-push-stage {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      #e2e-stories-dark-layer {
        width: 360px;
        height: 620px;
        background-color: var(--web-wash);
        color: var(--primary-text);
      }
      #e2e-stories-dark-control {
        position: fixed;
        right: 24px;
        bottom: 24px;
        padding: 8px 12px;
        background-color: var(--web-wash);
        color: var(--primary-text);
        z-index: 25;
      }
    `;
    document.head.append(fbTokens);
    document.documentElement.classList.add('__fb-light-mode');
    document.body.style.backgroundColor = 'rgb(255, 255, 255)';
  });
  // Allow Home's `schemeObserver` (80 ms debounce) to confirm `hostScheme === 'light'` before
  // opening the push-view dialog, preventing any pre-confirmation idle slice from racing.
  await page.waitForTimeout(200);

  await page.evaluate(() => {
    history.pushState({}, '', '/stories/100000000000077/UzpfSVNDOjE=/');

    const dialog = document.createElement('div');
    dialog.id = 'e2e-stories-dialog';
    dialog.setAttribute('role', 'dialog');

    const sidebar = document.createElement('div');
    sidebar.id = 'e2e-stories-sidebar';
    sidebar.className = '__fb-light-mode';
    const nav = document.createElement('div');
    nav.setAttribute('role', 'navigation');
    nav.setAttribute('aria-label', 'Stories');
    const heading = document.createElement('h2');
    heading.textContent = 'All stories';
    // Deterministic healer probes outside the stage: low-contrast text proves Layer 2 ran;
    // dark probe stays unhealed under `hostScheme === 'light'` and heals once root flips dark.
    const contrastProbe = document.createElement('div');
    contrastProbe.id = 'e2e-contrast-probe';
    contrastProbe.style.color = 'rgb(250, 250, 250)';
    contrastProbe.textContent = 'Probe';
    const darkProbe = document.createElement('div');
    darkProbe.id = 'e2e-dark-probe';
    darkProbe.style.backgroundColor = 'rgb(36, 37, 38)';
    darkProbe.style.color = 'rgb(228, 230, 235)';
    darkProbe.textContent = 'Dark tile';
    nav.append(heading, contrastProbe, darkProbe);
    sidebar.append(nav);

    const stage = document.createElement('div');
    stage.id = 'e2e-stories-push-stage';
    stage.style.backgroundColor = 'rgb(0, 0, 0)';
    const darkLayer = document.createElement('div');
    darkLayer.id = 'e2e-stories-dark-layer';
    darkLayer.className = '__fb-dark-mode';
    const card = document.createElement('div');
    card.setAttribute('data-id', 'story-e2e-1');
    const pagelet = document.createElement('div');
    pagelet.setAttribute('data-pagelet', 'StoriesCard');
    const poster = document.createElement('span');
    poster.id = 'e2e-story-poster';
    poster.textContent = 'Juniper Hale';
    const video = document.createElement('video');
    pagelet.append(poster, video);
    card.append(pagelet);
    darkLayer.append(card);
    stage.append(darkLayer);

    // Forced-dark `.__fb-dark-mode` control wrapper OUTSIDE `[data-fs-fb-stories-stage="1"]`
    // (exercises `FB_STORIES_DARK_CHROME` root-polarity gating and `html.__fb-light-mode body .__fb-dark-mode`).
    const darkControl = document.createElement('div');
    darkControl.id = 'e2e-stories-dark-control';
    darkControl.className = '__fb-dark-mode';
    darkControl.textContent = 'Mute';

    dialog.append(sidebar, stage, darkControl);
    document.body.append(dialog);
  });

  await expect(page.locator('html')).toHaveAttribute('data-fs-fb-stories', '1');
  await expect(page.locator('#e2e-stories-push-stage')).toHaveAttribute(
    'data-fs-fb-stories-stage',
    '1',
  );
  // Wait for Layer 2's debounced pass to complete on the mounted push-view dialog.
  await expect(page.locator('#e2e-contrast-probe')).toHaveAttribute('data-fs-heal-fg', 'text');

  const readPushViewColors = () =>
    page.evaluate(() => {
      const stage = document.querySelector('#e2e-stories-push-stage')!;
      const darkLayer = document.querySelector('#e2e-stories-dark-layer')!;
      const darkControl = document.querySelector('#e2e-stories-dark-control')!;
      const poster = document.querySelector('#e2e-story-poster')!;
      const sidebar = document.querySelector('#e2e-stories-sidebar')!;
      const darkProbe = document.querySelector('#e2e-dark-probe')!;
      return {
        stageBg: getComputedStyle(stage).backgroundColor,
        stageHealBg: stage.getAttribute('data-fs-heal-bg'),
        stageShell: stage.getAttribute('data-fs-shell'),
        darkLayerBg: getComputedStyle(darkLayer).backgroundColor,
        darkLayerHealBg: darkLayer.getAttribute('data-fs-heal-bg'),
        darkControlBg: getComputedStyle(darkControl).backgroundColor,
        darkControlColor: getComputedStyle(darkControl).color,
        darkControlHealBg: darkControl.getAttribute('data-fs-heal-bg'),
        posterColor: getComputedStyle(poster).color,
        sidebarWash: getComputedStyle(sidebar).getPropertyValue('--web-wash').trim(),
        sidebarTextVar: getComputedStyle(sidebar).getPropertyValue('--primary-text').trim(),
        sidebarBg: getComputedStyle(sidebar).backgroundColor,
        darkProbeHealBg: darkProbe.getAttribute('data-fs-heal-bg'),
      };
    });

  const assertDarkStage = (snap: Awaited<ReturnType<typeof readPushViewColors>>) => {
    expect(snap.stageBg).toBe('rgb(0, 0, 0)');
    expect(snap.stageHealBg).toBeNull();
    expect(snap.stageShell).toBeNull();
    const darkRgb = parseColor(snap.darkLayerBg);
    expect(darkRgb.a).toBe(1);
    expect(Math.max(darkRgb.r, darkRgb.g, darkRgb.b)).toBeLessThanOrEqual(45);
    expect(snap.darkLayerHealBg).toBeNull();
  };

  const assertLightHostPushView = (
    snap: Awaited<ReturnType<typeof readPushViewColors>>,
    expectedSidebarWash: string,
  ) => {
    assertDarkStage(snap);
    const posterRgb = parseColor(snap.posterColor);
    expect(Math.min(posterRgb.r, posterRgb.g, posterRgb.b)).toBeGreaterThanOrEqual(200);
    // Forced-dark wrapper outside `[data-fs-fb-stories-stage="1"]` stays dark on `html.__fb-light-mode`.
    const controlBg = parseColor(snap.darkControlBg);
    expect(controlBg.a).toBe(1);
    expect(Math.max(controlBg.r, controlBg.g, controlBg.b)).toBeLessThanOrEqual(45);
    expect(snap.darkControlHealBg).toBeNull();
    const controlFg = parseColor(snap.darkControlColor);
    expect(Math.min(controlFg.r, controlFg.g, controlFg.b)).toBeGreaterThanOrEqual(200);
    // Light sidebar chrome receives the light theme (`--web-wash` becomes `transparent` under Studio backdrops).
    expect(snap.sidebarWash).toBe(expectedSidebarWash);
    expect(snap.sidebarTextVar).toBe(warmText);
    const sidebarRgb = parseColor(snap.sidebarBg);
    expect(Math.min(sidebarRgb.r, sidebarRgb.g, sidebarRgb.b)).toBeGreaterThanOrEqual(210);
    expect(snap.darkProbeHealBg).toBeNull();
  };

  assertLightHostPushView(await readPushViewColors(), warmWash);

  // 3. Activate a Studio Backdrop on top of the light theme: wait for both the backdrop and the
  //    post-transition healer pass (`#feed_sanity_healer_theme` + `#e2e-contrast-probe`) to settle,
  //    then confirm the push-view stage and forced-dark controls stayed opaque dark while the
  //    sidebar's `--web-wash` revealed (`transparent`) and kept its light theme tokens.
  await store({
    [THEME_KEY]: updateThemeEffects(warmPaperDoc, { backdrop: 'aurora' }),
  });
  await expect(page.locator('[data-feed-sanity="theme-backdrop"]')).toBeVisible();
  await expect(page.locator('#feed_sanity_healer_theme')).toHaveCount(1);
  await expect(page.locator('#e2e-contrast-probe')).toHaveAttribute('data-fs-heal-fg', 'text');
  assertLightHostPushView(await readPushViewColors(), 'transparent');

  // 4. Native dark Facebook root (`html.__fb-dark-mode`) with a dark sidebar (`__fb-dark-mode`)
  //    under the same light theme + Studio Backdrop: wait deterministically for `schemeObserver` +
  //    dark-host Layer 2 healing on `#e2e-dark-probe`, then confirm the dark-root sidebar IS themed
  //    light by `FB_STORIES_DARK_CHROME` while the push-view stage stays opaque black.
  await page.evaluate(() => {
    document.documentElement.classList.remove('__fb-light-mode');
    document.documentElement.classList.add('__fb-dark-mode');
    document.body.style.backgroundColor = 'rgb(24, 25, 26)';
    const sidebar = document.querySelector('#e2e-stories-sidebar')!;
    sidebar.classList.remove('__fb-light-mode');
    sidebar.classList.add('__fb-dark-mode');
  });
  await expect(page.locator('#e2e-dark-probe')).toHaveAttribute('data-fs-heal-bg', 'surface');
  const darkRootSnap = await readPushViewColors();
  assertDarkStage(darkRootSnap);
  expect(darkRootSnap.sidebarTextVar).toBe(warmText);
  const darkRootSidebarBg = parseColor(darkRootSnap.sidebarBg);
  expect(
    Math.min(darkRootSidebarBg.r, darkRootSidebarBg.g, darkRootSidebarBg.b),
  ).toBeGreaterThanOrEqual(210);

  // 5. Exiting the push-view back to Home removes the Stories route marker cleanly.
  await page.evaluate(() => {
    document.querySelector('#e2e-stories-dialog')?.remove();
    history.pushState({}, '', '/');
  });
  await expect(page.locator('html')).not.toHaveAttribute('data-fs-fb-stories');
});
