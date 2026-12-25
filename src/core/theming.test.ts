import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FB_MODE_SYNC_ATTR } from '../facebook/display-mode-page';
import {
  createPage,
  FB_STORIES_ATTR,
  FB_STORIES_STAGE_ATTR,
  FB_THEATER_ATTR,
} from '../facebook/feature';
import { installReaders } from '../facebook/testing';
import { extensionStore } from '../platform/extension-store';
import { facebookThemeMapping } from '../sites/facebook/theme-mapping';
import { gmailThemeMapping } from '../sites/gmail/theme-mapping';
import { hackernewsThemeMapping } from '../sites/hackernews/theme-mapping';
import { instagramThemeMapping } from '../sites/instagram/theme-mapping';
import { xThemeMapping } from '../sites/x/theme-mapping';
import { youtubeThemeMapping } from '../sites/youtube/theme-mapping';
import { HOST_TAG, renderInShadow, setUserThemeCss } from '../ui/mount';
import { createDomEnvironment } from './dom-env';
import { SavedData } from './saved';
import { Scope } from './scope';
import { SHELL_ATTR } from './surface';
import {
  BACKDROP_SELECTOR,
  compileBackdropRevealCss,
  DEFAULT_THEME_EFFECTS,
  LIVE_THEMES,
} from './theme-effects';
import { compileMaterialCss, resolvePopups } from './theme-engine/materials';
import {
  applyEarlyThemeCss,
  applyLiveTheme,
  applyThemePreset,
  auditThemeCoverage,
  BUILTIN_THEMES,
  clearEarlyThemeStyle,
  compileHostThemeCss,
  compileShadowThemeCss,
  compileUiThemeCss,
  contrastingText,
  contrastRatio,
  createThemeController,
  createThemeHealer,
  DARKREADER_LOCK_META_ID,
  DEFAULT_THEME_DOCUMENT,
  findThemePreset,
  HEAL_BG_ATTR,
  HEAL_FG_ATTR,
  hexToHslTriplet,
  hexToRgbTriplet,
  hexWithAlpha,
  LAYER_ORDER_STYLE_ID,
  mixHex,
  normalizeHex,
  readEarlyThemeCss,
  readThemeDocument,
  resolveTheme,
  THEME_FONT_STACKS,
  THEME_LAYER_ORDER,
  THEME_STYLE_ID,
  THEME_TRANSITION_MS,
  THEME_TRANSITION_STYLE_ID,
  updateThemeCustomCss,
  updateThemePalette,
  updateThemeTypography,
  VIEW_TRANSITION_CSS,
  writeEarlyThemeCss,
} from './theming';
import { compileAdaptiveRootCss } from './theming/adaptive-compiler';
import {
  compositeOver,
  MIN_INSET_SURFACE_DELTA_L,
  parseCssColor,
  rgbaContrastRatio,
  rgbToOklch,
  samePalette,
} from './theming/color';

describe('first-class multi-site theming engine', () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    document.body.removeAttribute('style');
    document.documentElement.removeAttribute('style');
    setUserThemeCss('');
  });

  afterEach(() => {
    for (const stop of cleanups.splice(0).reverse()) {
      stop();
    }
    document.body.removeAttribute('style');
    document.documentElement.removeAttribute('style');
    setUserThemeCss('');
  });

  it('normalizes hex colors, converts RGB triplets / alpha, and computes contrasting text', () => {
    expect(normalizeHex('#AbC')).toBe('#aabbcc');
    expect(normalizeHex('  #1E1E2E  ')).toBe('#1e1e2e');
    expect(normalizeHex('rgb(1,2,3)')).toBeNull();
    expect(normalizeHex('#12345')).toBeNull();

    expect(hexToRgbTriplet('#1e1e2e')).toBe('30, 30, 46');
    expect(hexToHslTriplet('#1e1e2e')).toBe('240 21% 15%');
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrastRatio('#1e1e2e', '#cdd6f4')).toBeGreaterThan(10);
    expect(hexWithAlpha('#3b82f6', 0.16)).toBe('rgb(59 130 246 / 16%)');
    expect(contrastingText('#0b0f17')).toBe('#ffffff');
    expect(contrastingText('#f4efe6')).toBe('#111111');
  });

  it('compiles shadowExtraCss and manages the synchronous zero-FOUC early theme cache', () => {
    const resolved = resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'midnight-slate'))!;
    const shadowCss = compileShadowThemeCss(resolved, {
      rootSelectors: [':root'],
      shadowExtraCss: (p) => `.card { background: ${p.surface}; }`,
    });
    expect(shadowCss).toContain('.card { background: #131926; }');

    writeEarlyThemeCss('test-site', 'body { background: #0b0f17; }');
    expect(readEarlyThemeCss('test-site')).toBe('body { background: #0b0f17; }');
    const style = applyEarlyThemeCss('test-site', document);
    expect(style?.id).toBe('feed_sanity_user_theme');
    expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toBe(
      'body { background: #0b0f17; }',
    );

    writeEarlyThemeCss('test-site', '');
    expect(readEarlyThemeCss('test-site')).toBe('');
    clearEarlyThemeStyle(document);
    expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();
  });

  it('resolves presets, keeps font/customCss orthogonal from Site Default colors, and blocks prototype keys', () => {
    expect(resolveTheme(DEFAULT_THEME_DOCUMENT)).toBeNull();

    const catppuccin = resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'));
    expect(catppuccin?.palette?.background).toBe('#1e1e2e');
    expect(catppuccin?.palette?.colorScheme).toBe('dark');

    // Font or custom CSS alone on Site Default must NOT force Midnight Slate colors!
    const fontOnly = resolveTheme(
      updateThemeCustomCss(
        updateThemeTypography(DEFAULT_THEME_DOCUMENT, 'serif'),
        'article { border-radius: 12px; }',
      ),
    );
    expect(fontOnly?.palette).toBeNull();
    expect(fontOnly?.fontFamily).toBe(THEME_FONT_STACKS.serif);
    expect(fontOnly?.customCss).toBe('article { border-radius: 12px; }');
    const fontOnlyCss = compileHostThemeCss(fontOnly!, facebookThemeMapping);
    expect(fontOnlyCss).toContain('font-family: Georgia');
    expect(fontOnlyCss).toContain('article { border-radius: 12px; }');
    expect(fontOnlyCss).not.toContain('--web-wash');
    expect(fontOnlyCss).not.toContain('color-scheme');
    expect(compileUiThemeCss(fontOnly!)).toBe(
      `:host {\n  --fs-font: ${THEME_FONT_STACKS.serif};\n}`,
    );

    // Prototype-chain keys like `toString` or `constructor` in typography presets must be ignored cleanly.
    for (const preset of ['toString', 'constructor']) {
      expect(
        resolveTheme(readThemeDocument({ ...DEFAULT_THEME_DOCUMENT, typography: { preset } })),
      ).toBeNull();
    }

    // Custom light canvas on top of 'default' infers light colorScheme and contrasting accentText.
    const customLight = resolveTheme(
      updateThemeTypography(
        updateThemePalette(DEFAULT_THEME_DOCUMENT, { background: '#faf6ef', accent: '#fde047' }),
        'serif',
      ),
    );
    expect(customLight?.palette?.colorScheme).toBe('light');
    expect(customLight?.palette?.background).toBe('#faf6ef');
    expect(customLight?.palette?.accentText).toBe('#111111');

    // Invalid hex values are ignored cleanly without producing broken CSS.
    expect(
      resolveTheme(updateThemePalette(DEFAULT_THEME_DOCUMENT, { accent: 'not-a-color' })),
    ).toBeNull();
  });

  it('compiles host, shadow (:host), and Feed Sanity UI CSS accurately across Facebook, Instagram, and X', () => {
    const resolved = resolveTheme(
      updateThemeTypography(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'), 'mono'),
    )!;

    const fbCss = compileHostThemeCss(resolved, facebookThemeMapping);
    expect(fbCss).toContain(':root, :root.__fb-dark-mode, :root.__fb-light-mode');
    expect(fbCss).toContain('color-scheme: dark !important;');
    expect(fbCss).toContain('--web-wash: #1e1e2e !important;');
    expect(fbCss).toContain('--accent: #cba6f7 !important;');

    const igCss = compileHostThemeCss(resolved, instagramThemeMapping);
    expect(igCss).toContain(':root, .__fb-dark-mode, .__fb-light-mode');
    expect(igCss).toContain('--ig-primary-background: 30, 30, 46 !important;');
    expect(igCss).toContain('--ig-primary-button: 203, 166, 247 !important;');

    const xCss = compileHostThemeCss(resolved, xThemeMapping);
    expect(xCss).toContain('[data-testid="primaryColumn"]');
    expect(xCss).toContain('background-color: #1e1e2e !important;');
    expect(xCss).toContain('--x-bg-primary: #1e1e2e !important;');
    expect(xCss).toContain('--x-fg-primary: #cdd6f4 !important;');
    expect(xCss).toContain('[data-testid="SearchBox_Search_Input"]');
    expect(xCss).toContain('background-color: transparent !important;');
    expect(xCss).toContain('[data-testid="gifSearchSearchInput"]');
    expect(xCss).toContain('[data-testid="sheetDialog"]');
    expect(xCss).toContain('[data-testid="confirmationSheetDialog"]');
    expect(xCss).toContain('[data-testid="UserDescription"]');
    expect(xCss).toContain('[data-testid="ScrollSnap-prevButtonWrapper"] button');
    expect(xCss).toContain(
      '[data-testid="primaryColumn"] [data-testid="toolBar"] [role="tablist"] {\n  background-color: transparent !important;\n  border-bottom-color: transparent !important;\n}',
    );

    const xShadowCss = compileShadowThemeCss(resolved, xThemeMapping);
    expect(xShadowCss).toContain(
      ':host, [data-theme="dark"], [data-theme="light"], [data-theme="dim"]',
    );
    expect(xShadowCss).toContain('--x-bg-primary: #1e1e2e !important;');
    expect(xShadowCss).toContain('--x-fg-primary: #cdd6f4 !important;');
    expect(xShadowCss).toContain('--x-fg-alpha-10: rgb(205 214 244 / 10%) !important;');
    expect(xShadowCss).toContain('--x-neutral-1000: #29293a !important;');
    expect(xShadowCss).toContain('--x-btn-secondary-hover: #3d3f52 !important;');
    expect(xShadowCss).toContain('--color-background: 240 21% 15% !important;');
    expect(xShadowCss).not.toContain(':root');

    const warmPaperResolved = resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper'))!;
    const xLightCss = compileHostThemeCss(warmPaperResolved, xThemeMapping);
    expect(xLightCss).toContain('color-scheme: light !important;');
    expect(xLightCss).toContain('--x-bg-primary: #f4efe6 !important;');
    expect(xLightCss).toContain('--x-fg-primary: #2b241c !important;');
    expect(xLightCss).toContain('0 4px 18px rgb(0 0 0 / 14%), 0 0 1px rgb(0 0 0 / 12%)');

    const shadowCss = compileShadowThemeCss(resolved, facebookThemeMapping);
    expect(shadowCss).toContain(':host, :host(.__fb-dark-mode), :host(.__fb-light-mode)');
    expect(shadowCss).toContain(':host {\n  font-family:');
    expect(shadowCss).not.toContain(':root');
    // A `:root.<cls>` entry with a pseudo-class or descendant tail would rewrite to an invalid
    // `:host(...)` and drop the whole selector list.
    expect(shadowCss).not.toMatch(/:host\(\.[\w-]+(?::not\(|\s)/);

    const uiCss = compileUiThemeCss(resolved);
    expect(uiCss).toContain(':host {');
    expect(uiCss).toContain('--fs-accent: #cba6f7;');
    expect(uiCss).toContain('--fs-surface: #1e1e2e;');
    expect(uiCss).toContain('--fs-brand-tittle: #ffdc98;');
    expect(uiCss).toContain('--fs-brand-moon-start: #fffcee;');
    expect(uiCss).toContain('--fs-brand-wake-start: #b9fff1;');
    expect(uiCss).toContain('--fs-brand-wake-mid: #5be9e0;');
    expect(uiCss).toContain('--fs-brand-wake-end: #22aeea;');
    expect(uiCss).toContain(`--fs-font: ${THEME_FONT_STACKS.mono};`);

    const lightUiCss = compileUiThemeCss(warmPaperResolved);
    expect(lightUiCss).toContain('--fs-brand-tittle: #b7791f;');
    expect(lightUiCss).toContain('--fs-brand-moon-start: #f2c15a;');
    expect(lightUiCss).toContain('--fs-brand-wake-start: #1ea6d6;');
    expect(lightUiCss).toContain('--fs-brand-wake-mid: #1488b2;');
    expect(lightUiCss).toContain('--fs-brand-wake-end: #0b6b8f;');
  });

  it('propagates live themes into light DOM, host Shadow DOM (:host), same-origin iframes, and Feed Sanity UI while skipping own shadow roots', async () => {
    const env = createDomEnvironment({ pierceShadow: true, includeIframes: true });
    cleanups.push(() => env.dispose());

    // Mount a Feed Sanity `<feed-sanity-ui>` shadow widget before applying theme to verify reactive UI updates
    // AND verify host CSS is NOT injected into Feed Sanity's own shadow root.
    const uiHost = document.createElement(HOST_TAG);
    document.body.append(uiHost);
    const unmountUi = renderInShadow(uiHost, 'Themed UI');
    cleanups.push(unmountUi);

    const controller = createThemeController(env, facebookThemeMapping, setUserThemeCss);
    cleanups.push(() => controller.dispose());

    const midnight = { palette: BUILTIN_THEMES[0]!.palette };
    const warmPaper = { palette: BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette };

    controller.apply(midnight);
    expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#0b0f17');

    // Feed Sanity's own shadow root gets `--fs-*` UI tokens via `setUserThemeCss`, NOT `#feed_sanity_user_theme`.
    expect(uiHost.shadowRoot?.querySelector('#feed_sanity_user_theme')).toBeNull();
    const readUiStyles = (): string =>
      [...(uiHost.shadowRoot?.querySelectorAll('style') ?? [])]
        .map((s) => s.textContent ?? '')
        .join('\n');
    expect(readUiStyles()).toContain('--fs-accent: #3b82f6;');

    // Dynamically added host ShadowRoot gets `:host` themed automatically.
    const hostShadowEl = document.createElement('div');
    const hostShadow = hostShadowEl.attachShadow({ mode: 'open' });
    document.body.append(hostShadowEl);
    await vi.waitFor(() =>
      expect(hostShadow.querySelector('#feed_sanity_user_theme')?.textContent).toContain(':host'),
    );
    expect(hostShadow.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#0b0f17');

    // Dynamically added same-origin iframe gets themed across apply/preview/clearPreview/dispose.
    const iframe = document.createElement('iframe');
    const childDoc = document.implementation.createHTMLDocument('child');
    Object.defineProperty(iframe, 'contentDocument', { value: childDoc, configurable: true });
    document.body.append(iframe);
    await vi.waitFor(() =>
      expect(childDoc.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#0b0f17'),
    );

    // Previewing a different preset (and previewing Site Default `null`) overrides saved theme live,
    // and `clearPreview()` restores the saved theme across document, shadow root, and iframe.
    controller.preview(warmPaper);
    expect(controller.current()).toBe(warmPaper);
    expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#f4efe6');
    expect(hostShadow.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#f4efe6');
    expect(childDoc.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#f4efe6');

    controller.preview(null);
    expect(controller.current()).toBeNull();
    expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();
    expect(hostShadow.querySelector('#feed_sanity_user_theme')).toBeNull();
    expect(childDoc.querySelector('#feed_sanity_user_theme')).toBeNull();

    controller.clearPreview();
    expect(controller.current()).toBe(midnight);
    expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#0b0f17');
    expect(hostShadow.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#0b0f17');
    expect(childDoc.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#0b0f17');

    // Removing the iframe cleans up its injected style; disposing cleans up everything including UI theme CSS.
    iframe.remove();
    await vi.waitFor(() => expect(childDoc.querySelector('#feed_sanity_user_theme')).toBeNull());

    controller.dispose();
    expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();
    expect(hostShadow.querySelector('#feed_sanity_user_theme')).toBeNull();
    expect(readUiStyles()).not.toContain('--fs-accent: #3b82f6;');
  });

  it('attaches theme into <head> when apply() runs at document_start before <html>/<head> exist', async () => {
    const emptyDoc = document.implementation.createHTMLDocument('empty');
    emptyDoc.documentElement.remove();
    const env = createDomEnvironment({ doc: emptyDoc });
    cleanups.push(() => env.dispose());

    const controller = createThemeController(env, instagramThemeMapping, setUserThemeCss);
    cleanups.push(() => controller.dispose());

    // Apply while documentElement and head are both null.
    const mocha = BUILTIN_THEMES.find((t) => t.id === 'catppuccin-mocha')!.palette;
    controller.apply({ palette: mocha });
    expect(emptyDoc.querySelector('#feed_sanity_user_theme')).toBeNull();

    // Once parser creates <html><head>, theme attaches automatically into <head>.
    const html = emptyDoc.createElement('html');
    const head = emptyDoc.createElement('head');
    html.append(head);
    emptyDoc.append(html);
    await vi.waitFor(() =>
      expect(head.querySelector('#feed_sanity_user_theme')?.textContent).toContain(
        '--ig-primary-background: 30, 30, 46 !important;',
      ),
    );
  });

  it('orders adaptive CSS before curated CSS, recompiles lazy styles in light & Shadow DOM, and supports audit()/healNow()/dispose()', async () => {
    const env = createDomEnvironment({ pierceShadow: true });
    cleanups.push(() => env.dispose());

    const initialStyle = document.createElement('style');
    initialStyle.textContent = '.initial-card { background-color: #ffffff; color: #111111; }';
    document.head.append(initialStyle);

    const controller = createThemeController(
      env,
      {
        rootSelectors: [':root'],
        colorVars: { '--curated-bg': (p) => p.background },
        adaptive: { enabled: true },
      },
      setUserThemeCss,
    );
    cleanups.push(() => controller.dispose());

    const midnight = { palette: BUILTIN_THEMES[0]!.palette };
    controller.apply(midnight);

    const adaptiveStyle = document.querySelector('#feed_sanity_adaptive_theme');
    const userStyle = document.querySelector('#feed_sanity_user_theme');
    expect(adaptiveStyle?.textContent).toContain('.initial-card');
    expect(userStyle?.textContent).toContain('--curated-bg');
    // Layer 1 adaptive stylesheet must precede curated user stylesheet in DOM cascade order.
    expect(
      Boolean(
        adaptiveStyle &&
          userStyle &&
          adaptiveStyle.compareDocumentPosition(userStyle) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    // Lazy-loaded light-DOM <style> triggers debounced Layer 1 recompile automatically.
    const lazyStyle = document.createElement('style');
    lazyStyle.textContent = '.lazy-banner { background-color: #f8f9fa; color: #050505; }';
    document.head.append(lazyStyle);
    await vi.waitFor(() =>
      expect(document.querySelector('#feed_sanity_adaptive_theme')?.textContent).toContain(
        '.lazy-banner',
      ),
    );

    // Lazy-loaded Shadow DOM <style> also triggers Layer 1 recompile for that ShadowRoot.
    const shadowHost = document.createElement('div');
    const shadow = shadowHost.attachShadow({ mode: 'open' });
    document.body.append(shadowHost);
    await vi.waitFor(() => expect(shadow.querySelector('#feed_sanity_user_theme')).not.toBeNull());
    const lazyShadowStyle = document.createElement('style');
    lazyShadowStyle.textContent = '.shadow-card { background-color: #ffffff; color: #101010; }';
    shadow.append(lazyShadowStyle);
    await vi.waitFor(() =>
      expect(shadow.querySelector('#feed_sanity_adaptive_theme')?.textContent).toContain(
        '.shadow-card',
      ),
    );

    // `audit()` runs synchronously without leaving theme stylesheets disabled.
    const report = controller.audit?.();
    expect(report).toBeDefined();
    expect(report?.score).toBeGreaterThanOrEqual(0);
    expect((userStyle as HTMLStyleElement).sheet?.disabled ?? false).toBe(false);
    expect((adaptiveStyle as HTMLStyleElement).sheet?.disabled ?? false).toBe(false);

    // `healNow()` returns a finite non-negative count.
    expect(controller.healNow?.()).toBeGreaterThanOrEqual(0);

    // After `dispose()`, both `audit()` and `healNow()` become safe no-ops and styles are removed.
    controller.dispose();
    expect(document.querySelector('#feed_sanity_adaptive_theme')).toBeNull();
    expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();
    expect(controller.audit?.()).toBeNull();
    expect(controller.healNow?.()).toBe(0);
  });

  it('ensures every built-in preset passes WCAG AA contrast and compiles site-wide typography overrides', () => {
    expect(BUILTIN_THEMES.length).toBeGreaterThanOrEqual(11);
    const ids = new Set(BUILTIN_THEMES.map((t) => t.id));
    expect(ids.size).toBe(BUILTIN_THEMES.length);
    for (const preset of BUILTIN_THEMES) {
      const p = preset.palette;
      expect(contrastRatio(p.text, p.background), `${preset.id} text/bg`).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(p.text, p.surface), `${preset.id} text/surface`).toBeGreaterThanOrEqual(
        7,
      );
      expect(
        contrastRatio(p.textMuted, p.surface),
        `${preset.id} muted/surface`,
      ).toBeGreaterThanOrEqual(4.5);
      // Midnight Slate uses a bright blue CTA button (#3b82f6, 3.68:1 — passes WCAG AA large/UI
      // component contrast >= 3:1); every other preset meets >= 4.5:1 on accent CTAs as well.
      expect(
        contrastRatio(p.accentText, p.accent),
        `${preset.id} accentText/accent`,
      ).toBeGreaterThanOrEqual(preset.id === 'midnight-slate' ? 3.5 : 4.5);
    }

    const serifOnly = resolveTheme(updateThemeTypography(DEFAULT_THEME_DOCUMENT, 'serif'))!;
    const hostCss = compileHostThemeCss(serifOnly, xThemeMapping);
    expect(hostCss).toContain(
      '@layer fs-user, fs-reveal-shell, fs-healer, fs-finish, fs-reveal, fs-brand, fs-mapping, fs-adaptive;',
    );
    expect(hostCss).toContain('@layer fs-mapping');
    expect(hostCss).toContain('--x-font-sans: Georgia');
    expect(hostCss).toContain('html, body {\n  font-family: Georgia');
    expect(hostCss).toContain('font-family: inherit;');
    expect(hostCss).not.toContain('body :where(p, span, div');
    expect(hostCss).not.toContain('[class*="icon" i]');

    const shadowCss = compileShadowThemeCss(serifOnly, xThemeMapping);
    expect(shadowCss).toContain(':host {\n  font-family: Georgia');
    expect(shadowCss).toContain('--x-font-sans: Georgia');

    const prism = resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'prism-aurora'))!;
    expect(compileHostThemeCss(prism, xThemeMapping)).toContain('linear-gradient(90deg, #ff3b8d');
    expect(compileHostThemeCss(prism, xThemeMapping)).not.toContain('background-attachment: fixed');
    expect(compileUiThemeCss(prism)).toContain('linear-gradient(90deg, #ff3b8d');

    // Normal custom CSS stays unlayered so non-!important user rules beat layered rules;
    // !important custom CSS enters @layer fs-user (highest !important priority).
    const normalCustom = resolveTheme(
      updateThemeCustomCss(
        applyThemePreset(DEFAULT_THEME_DOCUMENT, 'midnight-slate'),
        'article { border-radius: 12px; }',
      ),
    )!;
    const normalCustomCss = compileHostThemeCss(normalCustom, xThemeMapping);
    expect(normalCustomCss).not.toContain('@layer fs-user {');
    expect(normalCustomCss.trim().endsWith('article { border-radius: 12px; }')).toBe(true);

    const importantCustom = resolveTheme(
      updateThemeCustomCss(
        applyThemePreset(DEFAULT_THEME_DOCUMENT, 'midnight-slate'),
        'a { color: #ff0000 !important; }',
      ),
    )!;
    expect(compileHostThemeCss(importantCustom, xThemeMapping)).toContain('@layer fs-user {');
  });

  it('compares accentSecondary in samePalette, skips CSS recompiles on canvas-only updates, self-heals detached backdrops, and tracks native scheme flips', async () => {
    const base = BUILTIN_THEMES[0]!.palette;
    expect(samePalette(base, { ...base })).toBe(true);
    expect(samePalette(base, { ...base, accentSecondary: '#ec4899' })).toBe(false);

    const env = createDomEnvironment({ pierceShadow: true });
    cleanups.push(() => env.dispose());

    const hostStyle = document.createElement('style');
    hostStyle.textContent = '.surface-card { background-color: #ffffff; color: #111111; }';
    document.head.append(hostStyle);
    document.body.style.backgroundColor = 'rgb(255, 255, 255)';

    const extraCss = vi.fn(() => '.curated { opacity: 1; }');
    const setUiCss = vi.fn();
    const controller = createThemeController(
      env,
      {
        rootSelectors: [':root'],
        extraCss,
        adaptive: { enabled: true },
      },
      setUiCss,
    );
    cleanups.push(() => controller.dispose());

    const initial = {
      palette: base,
      effects: {
        ...DEFAULT_THEME_EFFECTS,
        backdrop: 'aurora' as const,
        surface: 'glass' as const,
        glassStrength: 0.25,
        intensity: 0.8,
        speed: 1,
      },
    };
    controller.apply(initial);
    expect(extraCss).toHaveBeenCalledTimes(1);
    expect(setUiCss).toHaveBeenCalledTimes(1);
    const firstBackdrop = document.querySelector(BACKDROP_SELECTOR);
    expect(firstBackdrop).not.toBeNull();

    // Canvas-only updates (`speed`, `intensity`, `paused`, `click`, live-to-live backdrop switch)
    // must NOT recompile host/UI CSS.
    controller.preview({
      ...initial,
      effects: {
        ...initial.effects,
        backdrop: 'silk',
        speed: 1.75,
        intensity: 0.45,
        paused: true,
        click: 'spark',
      },
    });
    expect(extraCss).toHaveBeenCalledTimes(1);
    expect(setUiCss).toHaveBeenCalledTimes(1);
    const activeBackdrop = document.querySelector<HTMLElement>(BACKDROP_SELECTOR);
    expect(activeBackdrop?.getAttribute('data-fs-backdrop')).toBe('silk');
    await vi.waitFor(() => {
      expect(activeBackdrop?.style.opacity).toBe('0.45');
    });

    // Turning backdrop off (`silk` -> `none`) DOES recompile CSS.
    controller.preview({
      ...initial,
      effects: { ...initial.effects, backdrop: 'none' },
    });
    expect(extraCss).toHaveBeenCalledTimes(2);

    // CSS-affecting `glassStrength` update DOES recompile CSS.
    controller.preview({
      ...initial,
      effects: { ...initial.effects, glassStrength: 0.5 },
    });
    expect(extraCss).toHaveBeenCalledTimes(3);
    expect(setUiCss).toHaveBeenCalledTimes(3);

    // Switching to Prism + tuning `surfaceParams` MUST recompile host CSS AND update live Prism driver.
    controller.preview({
      ...initial,
      effects: {
        ...initial.effects,
        surface: 'prism',
        surfaceParams: { baseAngle: 140, sweep: 60 },
        click: 'supernova',
      },
    });
    expect(extraCss).toHaveBeenCalledTimes(4);
    expect(document.querySelector(`#${THEME_STYLE_ID}`)?.textContent).toContain(
      'var(--fs-ptr-angle, 140deg)',
    );
    document.dispatchEvent(new PointerEvent('pointermove', { clientX: 600, clientY: 180 }));
    await vi.waitFor(() => {
      expect(document.documentElement.style.getPropertyValue('--fs-ptr-angle')).toMatch(/^\d+deg$/);
    });

    // Updating only `surfaceParams.baseAngle` recompiles CSS and clears stale inline `--fs-ptr-angle`.
    controller.preview({
      ...initial,
      effects: {
        ...initial.effects,
        surface: 'prism',
        surfaceParams: { baseAngle: 220, sweep: 60 },
        click: 'supernova',
      },
    });
    expect(extraCss).toHaveBeenCalledTimes(5);
    expect(document.querySelector(`#${THEME_STYLE_ID}`)?.textContent).toContain(
      'var(--fs-ptr-angle, 220deg)',
    );
    expect(document.documentElement.style.getPropertyValue('--fs-ptr-angle')).toBe('');

    // Updating only `clickParams` skips host CSS recompile while syncing live `clickFx`.
    const clickTarget = document.createElement('button');
    document.body.append(clickTarget);
    controller.preview({
      ...initial,
      effects: {
        ...initial.effects,
        surface: 'prism',
        surfaceParams: { baseAngle: 220, sweep: 60 },
        click: 'supernova',
        clickParams: { style: 'rings', scale: 1.3 },
      },
    });
    expect(extraCss).toHaveBeenCalledTimes(5);
    clickTarget.dispatchEvent(
      new PointerEvent('pointerdown', { button: 0, clientX: 90, clientY: 90, bubbles: true }),
    );
    const clickFxHost = document.querySelector('[data-feed-sanity="theme-click-fx"]');
    expect(clickFxHost?.shadowRoot?.childElementCount).toBe(2);
    clickTarget.remove();

    controller.clearPreview();
    expect(extraCss).toHaveBeenCalledTimes(6);

    // Self-healing backdrop: if the host SPA removes our backdrop div, controller remounts it automatically.
    const currentBackdrop = document.querySelector(BACKDROP_SELECTOR)!;
    currentBackdrop.remove();
    await vi.waitFor(() => {
      const healed = document.querySelector(BACKDROP_SELECTOR);
      expect(healed).not.toBeNull();
      expect(healed).not.toBe(currentBackdrop);
    });

    // Noisy non-color `body.style.overflow = 'hidden'` modal writes must NOT even invoke
    // `detectNativeHostScheme` / `getComputedStyle` on root elements.
    const computedSpy = vi.spyOn(globalThis, 'getComputedStyle');
    const compilesBeforeModal = extraCss.mock.calls.length;
    document.body.style.overflow = 'hidden';
    await new Promise((resolve) => setTimeout(resolve, 120));
    const rootStyleReads = computedSpy.mock.calls.filter(
      ([el]) => el === document.body || el === document.documentElement,
    );
    expect(rootStyleReads).toHaveLength(0);
    expect(extraCss.mock.calls.length).toBe(compilesBeforeModal);

    // Flipping native host polarity (light -> dark) invalidates cached hostScheme and recompiles cleanly.
    document.body.style.backgroundColor = 'rgb(0, 0, 0)';
    await vi.waitFor(() => {
      expect(extraCss.mock.calls.length).toBeGreaterThan(compilesBeforeModal);
    });
    computedSpy.mockRestore();

    // Intentional teardown (`apply(null)`) removes the backdrop and does NOT self-heal it back.
    controller.apply(null);
    expect(document.querySelector(BACKDROP_SELECTOR)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.querySelector(BACKDROP_SELECTOR)).toBeNull();
  });

  it('reconciles document_start dark body arrival, reacts to matchMedia prefers-color-scheme changes, and cleans up headless iframe watchers', async () => {
    // 1. document_start pre-<body> apply reconciles hostScheme once dark <body> arrives.
    const earlyDoc = document.implementation.createHTMLDocument('early');
    earlyDoc.body.remove();
    const earlyEnv = createDomEnvironment({ doc: earlyDoc });
    cleanups.push(() => earlyEnv.dispose());
    const earlyStyle = earlyDoc.createElement('style');
    earlyStyle.textContent = '.card { background-color: #121212; color: #f0f0f0; }';
    earlyDoc.head.append(earlyStyle);
    const earlyController = createThemeController(
      earlyEnv,
      { rootSelectors: [':root'], adaptive: { enabled: true } },
      vi.fn(),
    );
    cleanups.push(() => earlyController.dispose());

    const warmPaper = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette;
    earlyController.apply({ palette: warmPaper });
    // Before <body> exists, fallback scheme is 'light', so dark `.card` is treated as opposite-polarity and skipped.
    expect(earlyDoc.querySelector('#feed_sanity_adaptive_theme')?.textContent ?? '').not.toContain(
      '.card',
    );

    const darkBody = earlyDoc.createElement('body');
    darkBody.style.backgroundColor = 'rgb(0, 0, 0)';
    earlyDoc.documentElement.append(darkBody);
    await vi.waitFor(() =>
      expect(earlyDoc.querySelector('#feed_sanity_adaptive_theme')?.textContent).toContain('.card'),
    );

    // 2. matchMedia('(prefers-color-scheme: dark)') change listener triggers recompile & aborts on dispose.
    let changeHandler: (() => void) | undefined;
    let changeSignal: AbortSignal | undefined;
    const matchMediaSpy = vi.spyOn(globalThis, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: false,
          media: query,
          addEventListener: (
            event: string,
            cb: () => void,
            opts?: { readonly signal?: AbortSignal },
          ) => {
            if (event === 'change') {
              changeHandler = cb;
              changeSignal = opts?.signal;
            }
          },
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    const mediaEnv = createDomEnvironment();
    cleanups.push(() => mediaEnv.dispose());
    const mediaExtraCss = vi.fn(() => '.media-test { opacity: 1; }');
    const mediaController = createThemeController(
      mediaEnv,
      { rootSelectors: [':root'], extraCss: mediaExtraCss, adaptive: { enabled: true } },
      vi.fn(),
    );
    cleanups.push(() => {
      mediaController.dispose();
      matchMediaSpy.mockRestore();
    });

    let mockedBg = 'rgb(255, 255, 255)';
    const styleSpy = vi
      .spyOn(globalThis, 'getComputedStyle')
      .mockImplementation(
        () => ({ backgroundColor: mockedBg, colorScheme: '' }) as unknown as CSSStyleDeclaration,
      );
    try {
      mediaController.apply({ palette: warmPaper });
      expect(mediaExtraCss).toHaveBeenCalledTimes(1);
      expect(changeHandler).toBeDefined();

      mockedBg = 'rgb(0, 0, 0)';
      changeHandler?.();
      await vi.waitFor(() => expect(mediaExtraCss).toHaveBeenCalledTimes(2));

      mediaController.dispose();
      expect(changeSignal?.aborted).toBe(true);
    } finally {
      styleSpy.mockRestore();
    }

    // 3. Headless iframe watchHead cleanup prevents leaks on early iframe removal & controller dispose.
    const iframeEnv = createDomEnvironment({ includeIframes: true });
    cleanups.push(() => iframeEnv.dispose());
    const iframeController = createThemeController(iframeEnv, facebookThemeMapping, vi.fn());
    cleanups.push(() => iframeController.dispose());
    iframeController.apply({ palette: BUILTIN_THEMES[0]!.palette });

    const headlessFrame = document.createElement('iframe');
    const headlessDoc = document.implementation.createHTMLDocument('headless');
    headlessDoc.documentElement.remove();
    Object.defineProperty(headlessFrame, 'contentDocument', {
      value: headlessDoc,
      configurable: true,
    });
    document.body.append(headlessFrame);
    await new Promise((resolve) => setTimeout(resolve, 10));
    headlessFrame.remove();
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Appending <head> after the iframe was removed must NOT inject theme CSS into the detached document.
    const lateHtml = headlessDoc.createElement('html');
    lateHtml.append(headlessDoc.createElement('head'));
    headlessDoc.append(lateHtml);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(headlessDoc.querySelector('#feed_sanity_user_theme')).toBeNull();
  });

  it('never locks an unconfirmed light fallback on unstyled boot, picks up CSSOM insertRule() RNW classes, and re-verifies polarity on Studio -> Light toggle', async () => {
    const env = createDomEnvironment();
    cleanups.push(() => env.dispose());

    const controller = createThemeController(
      env,
      { rootSelectors: [':root'], adaptive: { enabled: true } },
      vi.fn(),
    );
    cleanups.push(() => controller.dispose());

    // 1. Apply a dark Studio theme while <body> is still unstyled/transparent (no confirmed polarity yet).
    const darkStudio = {
      palette: BUILTIN_THEMES.find((t) => t.id === 'crimson-velvet')!.palette,
      effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'silk' as const, surface: 'glass' as const },
    };
    controller.apply(darkStudio);

    // 2. Host dark stylesheet arrives AFTER boot, painting body dark and defining an RNW-style dark card + light text class.
    const rnwStyle = document.createElement('style');
    rnwStyle.textContent =
      'body { background-color: rgb(0, 0, 0); } .r-dark-card { background-color: rgb(22, 24, 28); } .r-light-ink { color: rgb(231, 233, 234); }';
    document.head.append(rnwStyle);

    // Wait for debounced adaptive recompile to confirm hostScheme === 'dark'.
    await vi.waitFor(() => {
      const adaptive = document.querySelector('#feed_sanity_adaptive_theme')?.textContent ?? '';
      expect(adaptive).toContain('.r-dark-card');
      expect(adaptive).toContain('.r-light-ink');
    });

    // 3. Simulate React Native Web dynamically appending a new dark class via CSSOM `sheet.insertRule()`
    //    when a new tweet renders (no new <style> element added to DOM).
    rnwStyle.sheet?.insertRule(
      '.r-late-dark-pill { background-color: rgb(32, 35, 39); color: rgb(239, 243, 244); }',
      rnwStyle.sheet.cssRules.length,
    );
    const lateTweet = document.createElement('div');
    lateTweet.className = 'r-late-dark-pill';
    document.body.append(lateTweet);

    await vi.waitFor(
      () => {
        const adaptive = document.querySelector('#feed_sanity_adaptive_theme')?.textContent ?? '';
        expect(adaptive).toContain('.r-late-dark-pill');
      },
      { timeout: 1500 },
    );

    // 4. Toggle from dark Studio theme to Warm Paper (light): Layer 1 must remap BOTH dark surfaces
    //    AND light text classes to Warm Paper's light surface & dark text (never light-on-light!).
    const warmPaper = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette;
    controller.apply({ palette: warmPaper });

    const adaptiveAfterToggle =
      document.querySelector('#feed_sanity_adaptive_theme')?.textContent ?? '';
    expect(adaptiveAfterToggle).toContain('.r-dark-card');
    expect(adaptiveAfterToggle).toContain(warmPaper.surface);
    expect(adaptiveAfterToggle).toContain('.r-light-ink');
    expect(adaptiveAfterToggle).toContain(warmPaper.text);
    expect(adaptiveAfterToggle).toContain('.r-late-dark-pill');
  });

  it('re-verifies stale cached host polarity on Appearance Panel preview() -> apply() -> clearPreview() transitions', () => {
    const env = createDomEnvironment();
    cleanups.push(() => env.dispose());

    // Start with a confirmed native light canvas so `detectedHostScheme` caches `'light'`.
    const style = document.createElement('style');
    style.textContent =
      'body { background-color: rgb(255, 255, 255); } .r-dark-card { background-color: rgb(22, 24, 28); } .r-light-ink { color: rgb(231, 233, 234); }';
    document.head.append(style);

    const controller = createThemeController(
      env,
      { rootSelectors: [':root'], adaptive: { enabled: true } },
      vi.fn(),
    );
    cleanups.push(() => controller.dispose());

    const darkStudio = {
      palette: BUILTIN_THEMES.find((t) => t.id === 'crimson-velvet')!.palette,
      effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'silk' as const, surface: 'glass' as const },
    };
    controller.apply(darkStudio);

    // Host flips dark purely via CSSOM rule insertion (no html/body attribute mutation, so the
    // attribute observer does not fire and the cached scheme remains stale `'light'`).
    style.sheet?.insertRule(
      'body { background-color: rgb(0, 0, 0); }',
      style.sheet.cssRules.length,
    );

    // Simulate an Appearance Panel click on Warm Paper (`preview()` -> `apply()` -> `clearPreview()`).
    const warmPaper = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette;
    controller.preview({ palette: warmPaper });
    controller.apply({ palette: warmPaper });
    controller.clearPreview();

    const adaptive = document.querySelector('#feed_sanity_adaptive_theme')?.textContent ?? '';
    expect(adaptive).toContain('.r-dark-card');
    expect(adaptive).toContain(warmPaper.surface);
    expect(adaptive).toContain('.r-light-ink');
    expect(adaptive).toContain(warmPaper.text);
  });

  it('tracks YouTube-style <html dark> flips and Shadow DOM CSSOM insertRule() / replaceSync() mutations', async () => {
    const env = createDomEnvironment({ pierceShadow: true });
    cleanups.push(() => env.dispose());

    const docStyle = document.createElement('style');
    docStyle.textContent =
      '.yt-card { background-color: rgb(15, 15, 15); color: rgb(241, 241, 241); }';
    document.head.append(docStyle);

    // Mount an open ShadowRoot with both a `<style>` sheet and a constructable adoptedStyleSheet.
    const host = document.createElement('ytd-test-widget');
    const shadow = host.attachShadow({ mode: 'open' });
    const shadowStyle = document.createElement('style');
    shadowStyle.textContent = '.wc-panel { background-color: rgb(24, 24, 24); }';
    shadow.append(shadowStyle);
    const adopted = new CSSStyleSheet();
    adopted.replaceSync('.wc-chip-v1 { background-color: rgb(32, 32, 32); }');
    shadow.adoptedStyleSheets = [adopted];
    document.body.append(host);

    const controller = createThemeController(
      env,
      { rootSelectors: [':root'], adaptive: { enabled: true } },
      vi.fn(),
    );
    cleanups.push(() => {
      controller.dispose();
      document.documentElement.removeAttribute('dark');
    });

    const warmPaper = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette;
    controller.apply({ palette: warmPaper });

    // 1. Flipping bare `<html dark>` (YouTube dark mode) triggers `schemeObserver` and remaps `.yt-card`.
    document.documentElement.setAttribute('dark', '');
    await vi.waitFor(() => {
      const adaptive = document.querySelector('#feed_sanity_adaptive_theme')?.textContent ?? '';
      expect(adaptive).toContain('.yt-card');
      expect(adaptive).toContain(warmPaper.background);
      expect(adaptive).toContain(warmPaper.text);
    });

    // 2. Shadow DOM `<style>` `insertRule()` auto-recompiles on child DOM addition.
    shadowStyle.sheet?.insertRule(
      '.wc-late-card { background-color: rgb(28, 28, 28); }',
      shadowStyle.sheet.cssRules.length,
    );
    const child1 = document.createElement('div');
    child1.className = 'wc-late-card';
    shadow.append(child1);

    await vi.waitFor(
      () => {
        const shadowAdaptive =
          shadow.querySelector('#feed_sanity_adaptive_theme')?.textContent ?? '';
        expect(shadowAdaptive).toContain('.wc-late-card');
        expect(shadowAdaptive).toContain('.wc-chip-v1');
      },
      { timeout: 1500 },
    );

    // 3. Isolated `adoptedStyleSheets` `replaceSync()` with identical rule count (`1 -> 1`)
    //    must still invalidate `RootCssomSnapshot` and recompile `.wc-chip-v2` cleanly.
    adopted.replaceSync('.wc-chip-v2 { background-color: rgb(36, 36, 36); }');
    const child2 = document.createElement('div');
    child2.className = 'wc-chip-v2';
    shadow.append(child2);

    await vi.waitFor(
      () => {
        const shadowAdaptive =
          shadow.querySelector('#feed_sanity_adaptive_theme')?.textContent ?? '';
        expect(shadowAdaptive).toContain('.wc-chip-v2');
        expect(shadowAdaptive).not.toContain('.wc-chip-v1');
      },
      { timeout: 1500 },
    );
  });

  it('automatically marks ancestor shell wrappers with data-fs-shell during Studio backdrops, skips popups/own UI, tracks SPA additions, and cleans up on exit', async () => {
    document.body.innerHTML = `
      <div id="app-root">
        <div id="deep-wrapper-1">
          <div id="deep-wrapper-2">
            <main role="main" id="main-landmark">
              <div id="col-wrapper">
                <div data-testid="primaryColumn" id="primary-col">
                  <article id="feed-post">Post</article>
                </div>
              </div>
              <div data-testid="sidebarColumn" id="sidebar-col">
                <div id="sidebar-inner">
                  <aside id="leaf-card" role="complementary" aria-label="Who to follow">Card</aside>
                </div>
              </div>
            </main>
          </div>
        </div>
        <div role="dialog" id="modal-dialog">
          <div id="modal-inner">
            <article data-testid="tweet" id="modal-article">Dialog tweet</article>
          </div>
        </div>
        <feed-sanity-ui data-feed-sanity="" id="own-ui-host">
          <div id="own-ui-inner">
            <main id="own-ui-main">Own UI main</main>
          </div>
        </feed-sanity-ui>
      </div>
    `;

    const env = createDomEnvironment();
    cleanups.push(() => env.dispose());
    const controller = createThemeController(env, xThemeMapping, vi.fn());
    cleanups.push(() => controller.dispose());

    const midnight = BUILTIN_THEMES[0]!.palette;

    // Static theme (no Studio backdrop) stamps zero SHELL_ATTR attributes.
    controller.apply({ palette: midnight });
    expect(document.querySelectorAll(`[${SHELL_ATTR}]`).length).toBe(0);

    // Enabling a Studio backdrop automatically marks every arbitrary wrapper ancestor between
    // semantic landmarks/cards and <body> without hardcoded `div > div` ladders.
    controller.apply({
      palette: midnight,
      effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora', surface: 'glass' },
    });

    expect(document.querySelector('#app-root')?.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(document.querySelector('#deep-wrapper-1')?.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(document.querySelector('#deep-wrapper-2')?.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(document.querySelector('#main-landmark')?.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(document.querySelector('#col-wrapper')?.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(document.querySelector('#sidebar-col')?.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(document.querySelector('#sidebar-inner')?.hasAttribute(SHELL_ATTR)).toBe(true);
    // Semantic content surfaces themselves, dialogs, and Feed Sanity's own UI interior wrappers
    // must NEVER be marked transparent shell.
    expect(document.querySelector('#primary-col')?.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(document.querySelector('#leaf-card')?.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(document.querySelector('#modal-dialog')?.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(document.querySelector('#modal-inner')?.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(document.querySelector('#own-ui-host')?.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(document.querySelector('#own-ui-inner')?.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(document.querySelector('#own-ui-main')?.hasAttribute(SHELL_ATTR)).toBe(false);

    // Dynamically inserted SPA subtrees inside columns & outside popups get their wrapper ancestors marked.
    const lateShell = document.createElement('div');
    lateShell.id = 'late-spa-shell';
    const lateCard = document.createElement('section');
    lateCard.id = 'late-card';
    lateCard.setAttribute('aria-label', 'Trending');
    lateShell.append(lateCard);
    document.querySelector('#sidebar-col')?.append(lateShell);

    const colPostWrapper = document.createElement('div');
    colPostWrapper.id = 'late-col-post-wrapper';
    const colPost = document.createElement('article');
    colPost.dataset.testid = 'tweet';
    colPostWrapper.append(colPost);
    document.querySelector('#primary-col')?.append(colPostWrapper);

    await vi.waitFor(() => {
      expect(lateShell.hasAttribute(SHELL_ATTR)).toBe(true);
      expect(colPostWrapper.hasAttribute(SHELL_ATTR)).toBe(true);
    });
    expect(lateCard.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(colPost.hasAttribute(SHELL_ATTR)).toBe(false);

    // Mutations strictly inside a popup dialog never receive SHELL_ATTR or disturb marked shells.
    const modalChild = document.createElement('div');
    modalChild.append(document.createElement('span'));
    document.querySelector('#modal-inner')?.append(modalChild);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(modalChild.hasAttribute(SHELL_ATTR)).toBe(false);

    // Turning the backdrop off removes every SHELL_ATTR cleanly.
    controller.apply({ palette: midnight });
    expect(document.querySelectorAll(`[${SHELL_ATTR}]`).length).toBe(0);

    // Fallback site mapping (no declarative `surfaces`): only wrappers ABOVE `<main>` get SHELL_ATTR
    // so `<main>` keeps its fallback `cardAlpha` background in `@layer fs-reveal`.
    const fallbackController = createThemeController(env, { rootSelectors: [':root'] }, vi.fn());
    cleanups.push(() => fallbackController.dispose());
    fallbackController.apply({
      palette: midnight,
      effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
    });
    expect(document.querySelector('#app-root')?.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(document.querySelector('#deep-wrapper-2')?.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(document.querySelector('#main-landmark')?.hasAttribute(SHELL_ATTR)).toBe(false);
    fallbackController.apply(null);
    expect(document.querySelectorAll(`[${SHELL_ATTR}]`).length).toBe(0);
  });

  it('anchors transparentShell landmarks in backdrop-shells so group/page wrappers inside [role="main"] reveal Studio backdrops and strip stale background heals', async () => {
    const main = document.createElement('div');
    main.setAttribute('role', 'main');
    const groupHeader = document.createElement('div');
    groupHeader.id = 'group-header';
    const discussionRoot = document.createElement('div');
    discussionRoot.dataset.pagelet = 'DiscussionRootSuccess';
    const washWrapper = document.createElement('div');
    washWrapper.id = 'group-wash-wrapper';
    washWrapper.setAttribute('style', 'background-color: rgb(238, 233, 242);');
    const layoutRow = document.createElement('div');
    const feed = document.createElement('div');
    feed.id = 'group-feed';
    feed.setAttribute('role', 'feed');
    const postCard = document.createElement('div');
    postCard.id = 'group-post-card';
    postCard.setAttribute('role', 'article');
    const sidebarCard = document.createElement('div');
    sidebarCard.id = 'group-about-card';

    feed.append(postCard);
    layoutRow.append(feed, sidebarCard);
    washWrapper.append(layoutRow);
    discussionRoot.append(washWrapper);
    main.append(groupHeader, discussionRoot);
    document.body.append(main);

    const env = createDomEnvironment();
    cleanups.push(() => env.dispose());
    const controller = createThemeController(env, facebookThemeMapping, vi.fn());
    cleanups.push(() => controller.dispose());

    const royalCobalt = BUILTIN_THEMES.find((t) => t.id === 'royal-cobalt')!.palette;
    controller.apply({
      palette: royalCobalt,
      effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
    });

    // Wrappers between `[role="main"]` and `[role="feed"]` (declared in `surfaces.transparentShell`)
    // get `data-fs-shell` even when no `[data-pagelet^="FeedUnit_"]` cards exist.
    expect(main.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(discussionRoot.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(washWrapper.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(layoutRow.hasAttribute(SHELL_ATTR)).toBe(true);
    // Sibling header, feed cards, and sidebar cards are NOT marked as shells.
    expect(groupHeader.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(postCard.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(sidebarCard.hasAttribute(SHELL_ATTR)).toBe(false);

    // Deferred SPA mount of a new `[role="feed"]` wrapper marks its ancestors and clears any
    // stale `HEAL_BG_ATTR` that may have been stamped before shell sync ran.
    const lateWash = document.createElement('div');
    lateWash.id = 'late-group-wash';
    lateWash.setAttribute(HEAL_BG_ATTR, 'surface');
    const lateFeed = document.createElement('div');
    lateFeed.setAttribute('role', 'feed');
    lateWash.append(lateFeed);
    main.append(lateWash);

    await vi.waitFor(() => {
      expect(lateWash.hasAttribute(SHELL_ATTR)).toBe(true);
      expect(lateWash.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    });
  });

  it('morphs host and shadow colors smoothly on theme switches, skips initial boot & reduced motion, and cleans up after completion', () => {
    vi.useFakeTimers();
    try {
      const env = createDomEnvironment({ pierceShadow: true });
      cleanups.push(() => env.dispose());

      const shadowHost = document.createElement('div');
      const shadow = shadowHost.attachShadow({ mode: 'open' });
      document.body.append(shadowHost);

      const controller = createThemeController(env, xThemeMapping, vi.fn());
      cleanups.push(() => controller.dispose());

      const midnight = BUILTIN_THEMES[0]!.palette;
      const nord = BUILTIN_THEMES.find((t) => t.id === 'nord-frost')!.palette;

      // Initial boot apply must NOT inject a transition sheet (zero first-paint lag).
      const transitionSelector = `#${THEME_TRANSITION_STYLE_ID}`;
      controller.apply({ palette: midnight });
      expect(document.querySelector(transitionSelector)).toBeNull();
      expect(shadow.querySelector(transitionSelector)).toBeNull();

      // Switching palettes injects temporary landmark-only fallback transition sheets (never `div`/`span`).
      controller.apply({ palette: nord });
      const hostTransition = document.querySelector(transitionSelector);
      expect(hostTransition).not.toBeNull();
      expect(hostTransition?.textContent).toContain('@layer fs-user,');
      expect(hostTransition?.textContent).toContain(`${THEME_TRANSITION_MS}ms`);
      expect(hostTransition?.textContent).not.toContain('div');
      expect(hostTransition?.textContent).not.toContain('span');
      expect(shadow.querySelector(transitionSelector)).not.toBeNull();

      // Transition sheets remove themselves cleanly once the morph settles.
      vi.advanceTimersByTime(THEME_TRANSITION_MS + 100);
      expect(document.querySelector(transitionSelector)).toBeNull();
      expect(shadow.querySelector(transitionSelector)).toBeNull();

      // Reduced motion skips the transition sheet completely.
      const originalMatchMedia = globalThis.matchMedia;
      globalThis.matchMedia = vi.fn(
        (query: string) =>
          ({
            matches: query.includes('prefers-reduced-motion'),
            media: query,
            onchange: null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
          }) as unknown as MediaQueryList,
      );
      try {
        controller.apply({ palette: midnight });
        expect(document.querySelector(transitionSelector)).toBeNull();
      } finally {
        globalThis.matchMedia = originalMatchMedia;
      }

      // Calling dispose() mid-transition removes any active transition sheet immediately.
      controller.apply({ palette: nord });
      expect(document.querySelector(transitionSelector)).not.toBeNull();
      controller.dispose();
      expect(document.querySelector(transitionSelector)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses GPU-composited document.startViewTransition when available without main-thread element transitions', async () => {
    const env = createDomEnvironment();
    cleanups.push(() => env.dispose());

    const pendingCallbacks: Array<() => void> = [];
    const skipFns: Array<ReturnType<typeof vi.fn>> = [];
    const finishedResolvers: Array<() => void> = [];
    const startViewTransition = vi.fn((cb: () => void) => {
      pendingCallbacks.push(cb);
      const skipTransition = vi.fn();
      skipFns.push(skipTransition);
      const finished = new Promise<void>((resolve) => {
        finishedResolvers.push(resolve);
      });
      return {
        ready: Promise.resolve(),
        finished,
        skipTransition,
      };
    });
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      writable: true,
      value: startViewTransition,
    });
    cleanups.push(() => {
      (document as { startViewTransition?: unknown }).startViewTransition = undefined;
    });

    const setUiCss = vi.fn();
    const controller = createThemeController(env, xThemeMapping, setUiCss);
    cleanups.push(() => controller.dispose());

    const midnight = BUILTIN_THEMES[0]!.palette;
    const nord = BUILTIN_THEMES.find((t) => t.id === 'nord-frost')!.palette;
    const warm = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette;

    // Initial boot runs synchronously without View Transition.
    controller.apply({ palette: midnight });
    expect(startViewTransition).not.toHaveBeenCalled();

    // Switching palette invokes `document.startViewTransition` with zero-selector View Transition CSS.
    controller.apply({ palette: nord });
    expect(startViewTransition).toHaveBeenCalledTimes(1);
    const vtStyle = document.querySelector(`#${THEME_TRANSITION_STYLE_ID}`);
    expect(vtStyle?.textContent).toBe(VIEW_TRANSITION_CSS);
    expect(vtStyle?.textContent).toContain('pointer-events: none !important;');
    // `compiledHostCss()` is synchronously up to date even before the next-frame callback fires.
    expect(controller.compiledHostCss?.()).toContain(nord.background);

    // Clicking another theme before the first finishes skips the previous transition cleanly.
    controller.apply({ palette: warm });
    expect(skipFns[0]).toHaveBeenCalledTimes(1);
    expect(startViewTransition).toHaveBeenCalledTimes(2);
    // Running the stale first callback is a no-op; running the latest applies Warm Paper.
    pendingCallbacks[0]?.();
    pendingCallbacks[1]?.();
    expect(document.querySelector(`#${THEME_STYLE_ID}`)?.textContent).toContain(warm.background);
    expect(setUiCss).toHaveBeenLastCalledWith(expect.any(String), { animate: false });

    // Resolving `vt.finished` removes `#feed_sanity_theme_transition` cleanly.
    finishedResolvers[1]?.();
    await vi.waitFor(() => {
      expect(document.querySelector(`#${THEME_TRANSITION_STYLE_ID}`)).toBeNull();
    });

    // Live-theme Appearance flow (`preview(live)` -> `apply(live)` -> `clearPreview()`) before the
    // VT callback runs must NOT abort its own View Transition via `skipTransition`.
    const liveTheme = {
      palette: nord,
      effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' as const, surface: 'glass' as const },
    };
    controller.preview(liveTheme);
    controller.apply(liveTheme);
    controller.clearPreview();
    expect(startViewTransition).toHaveBeenCalledTimes(3);
    expect(skipFns[2]).not.toHaveBeenCalled();
    pendingCallbacks[2]?.();
    finishedResolvers[2]?.();
    await vi.waitFor(() => {
      expect(document.querySelector(BACKDROP_SELECTOR)?.getAttribute('data-fs-backdrop')).toBe(
        'aurora',
      );
      expect(document.querySelector(`#${THEME_TRANSITION_STYLE_ID}`)).toBeNull();
    });
  });

  it('styles X GIF and Emoji picker search pills with rounded clipping, transparent inner inputs, accent focus borders, and surface-matched HoverCard carets', () => {
    const palette = BUILTIN_THEMES[0]!.palette;
    const css = compileHostThemeCss({ palette }, xThemeMapping);

    expect(css).toContain('border-radius: 9999px !important;');
    expect(css).toContain('overflow: hidden !important;');
    expect(css).toContain('[data-testid="gifSearchSearchInput"]');
    expect(css).toContain('[aria-label*="Search" i]');
    expect(css).toContain('[placeholder*="Search" i]');
    expect(css).toContain('[style*="border-color: rgb(29, 155, 240)" i]');
    expect(css).toContain(`border-color: ${palette.accent} !important;`);
    expect(css).toContain('[data-testid="HoverCard"] svg[viewBox="0 0 24 12"]');
    expect(css).toContain(`fill: ${palette.surface} !important;`);
    expect(xThemeMapping.surfaces?.searchContainers?.length).toBeGreaterThan(1);
  });

  it('keeps Facebook full-viewport [role="dialog"] overlays transparent while keeping dialog card tokens opaque under live backdrops', () => {
    const lightPalette = BUILTIN_THEMES.find((t) => t.palette.colorScheme === 'light')!.palette;
    const css = compileHostThemeCss(
      {
        palette: lightPalette,
        effects: {
          ...DEFAULT_THEME_EFFECTS,
          backdrop: 'jungle-canopy',
          surface: 'dappled',
        },
      },
      facebookThemeMapping,
    );

    expect(resolvePopups(facebookThemeMapping.surfaces)).not.toContain('[role="dialog"]');
    expect(resolvePopups(instagramThemeMapping.surfaces)).not.toContain('[role="dialog"]');
    expect(css).toContain('--overlay-alpha-80:');
    expect(css).toContain(
      `html:not([data-fs-fb-theater="1"]) [role="dialog"]:not(.__fb-dark-mode, .__fb-dark-mode *, [${FB_STORIES_STAGE_ATTR}="1"], [${FB_STORIES_STAGE_ATTR}="1"] *),\nhtml.__fb-dark-mode[data-fs-fb-mode-sync="dark"]:not([data-fs-fb-stories="1"]):not([data-fs-fb-theater="1"]) [role="dialog"],\nhtml[data-fs-fb-stories="1"] [role="dialog"]:not([role="main"], [role="main"] *, [${FB_STORIES_STAGE_ATTR}="1"], [${FB_STORIES_STAGE_ATTR}="1"] *) {\n  --card-background:`,
    );
    expect(css).toContain(
      '[role="dialog"],\n[role="alertdialog"],\n[role="tooltip"],\n[aria-modal="true"],\ndialog,',
    );
    expect(css).toContain('[data-radix-popper-content-wrapper]');
    expect(css).toContain('reach-portal');
    expect(css).toContain('[data-fs-overlay]');
    expect(css).toContain('--fs-reveal-canvas: rgb(253 250 244 / 100%);');
    expect(css).not.toMatch(/\[role="dialog"\]\s*\{[^}]*background-color:/);
    // Light themes keep Facebook Reels/lightbox/Stories-stage dark theaters and on-video
    // controls crisp while allowing `/stories/` chrome & sidebar to theme freely.
    expect(css).toContain('html[data-fs-fb-theater="1"] [role="main"]');
    expect(css).toContain('html[data-fs-fb-stories="1"] [role="main"]');
    expect(css).toContain(`html[data-fs-fb-stories="1"] [${FB_STORIES_STAGE_ATTR}="1"]`);
    expect(css).toContain('html.__fb-light-mode body .__fb-dark-mode');
    expect(css).toContain(
      'html:not(.__fb-light-mode, [data-fs-fb-stories="1"], [data-fs-fb-mode-sync="dark"]) body .__fb-dark-mode',
    );
    expect(css).toContain(
      `html:not(.__fb-light-mode)[data-fs-fb-stories="1"] .__fb-dark-mode:not([role="main"], [role="main"] *, [${FB_STORIES_STAGE_ATTR}="1"], [${FB_STORIES_STAGE_ATTR}="1"] *)`,
    );
    expect(css).toContain(
      `[data-video-id],\nhtml[data-fs-fb-stories="1"] [role="main"] [data-id],\nhtml[data-fs-fb-stories="1"] [${FB_STORIES_STAGE_ATTR}="1"] [data-id] {`,
    );
    expect(css).toContain('--filter-primary-icon: invert(100%) !important;');

    // Shadow DOM theme CSS also re-binds `--fs-reveal-canvas` for overlay scopes & `[data-fs-overlay]`
    // when a live backdrop is active, and omits `@layer fs-reveal` when backdrop is off.
    const shadowLiveCss = compileShadowThemeCss(
      {
        palette: lightPalette,
        effects: {
          ...DEFAULT_THEME_EFFECTS,
          backdrop: 'jungle-canopy',
          surface: 'dappled',
        },
      },
      facebookThemeMapping,
    );
    expect(shadowLiveCss).toContain('@layer fs-reveal');
    expect(shadowLiveCss).toContain('[data-fs-overlay]');
    expect(shadowLiveCss).toContain('--fs-reveal-canvas: rgb(253 250 244 / 100%);');
    expect(shadowLiveCss).not.toContain('--fs-reveal-canvas: transparent');

    const shadowStaticCss = compileShadowThemeCss(
      { palette: lightPalette, effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'none' } },
      facebookThemeMapping,
    );
    expect(shadowStaticCss).not.toContain('@layer fs-reveal');
  });

  it('themes Facebook same-mode layer wrappers (popups, comments) on light pages, and on dark pages once aligned to a dark theme', () => {
    const mocha = resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'))!;
    const fbCss = compileHostThemeCss(mocha, facebookThemeMapping);
    const lightMirror = `html.__fb-light-mode:not([${FB_STORIES_ATTR}="1"]) body .__fb-light-mode`;
    const syncedDarkPage = `html.__fb-dark-mode[${FB_MODE_SYNC_ATTR}="dark"]:not([${FB_STORIES_ATTR}="1"])`;
    const darkMirror = `${syncedDarkPage} body .__fb-dark-mode`;
    const darkTheater = `html.__fb-light-mode body .__fb-dark-mode, html:not(.__fb-light-mode, [${FB_STORIES_ATTR}="1"], [${FB_MODE_SYNC_ATTR}="dark"]) body .__fb-dark-mode`;
    expect(fbCss).toContain(`:root.__fb-light-mode, ${lightMirror}, ${darkMirror}, `);
    // Under a Studio Backdrop the root reveal vars also hit mirrored wrappers, so ones nested
    // in a dialog re-bind the dialog's opaque surface instead of turning see-through.
    const lightDialogMirror = `html.__fb-light-mode:not([${FB_STORIES_ATTR}="1"]) [role="dialog"]:not(.__fb-dark-mode, .__fb-dark-mode *) .__fb-light-mode`;
    const darkDialogMirror = `${syncedDarkPage} [role="dialog"] .__fb-dark-mode`;
    const backdropCss = compileHostThemeCss(
      { ...mocha, effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' } },
      facebookThemeMapping,
    );
    expect(backdropCss).toContain(
      `${lightDialogMirror},\n${darkDialogMirror} {\n  --card-background: rgb(38 38 55 / 100%) !important;\n  --card-background-flat: rgb(38 38 55 / 100%) !important;\n  --surface-background: rgb(38 38 55 / 100%) !important;\n  --popover-background: rgb(38 38 55 / 100%) !important;\n  --fs-reveal-canvas: rgb(38 38 55 / 100%) !important;\n}`,
    );
    expect(backdropCss).toContain(
      `${syncedDarkPage}:not([${FB_THEATER_ATTR}="1"]) [role="dialog"],`,
    );

    const root = document.documentElement;
    document.body.innerHTML = `
      <div id="layer">
        <div role="dialog">
          <div id="comment-box"><div role="textbox"></div></div>
          <div id="theater" class="__fb-dark-mode"></div>
        </div>
      </div>
    `;
    cleanups.push(() => {
      root.classList.remove('__fb-light-mode', '__fb-dark-mode');
      root.removeAttribute(FB_STORIES_ATTR);
      root.removeAttribute(FB_MODE_SYNC_ATTR);
    });
    const byId = (id: string): Element => document.querySelector(`#${id}`)!;
    // Comet repeats the page's mode class on layer roots and comment boxes.
    const setPageMode = (mode: 'light' | 'dark'): void => {
      for (const el of [root, byId('layer'), byId('comment-box')]) {
        el.classList.remove('__fb-light-mode', '__fb-dark-mode');
        el.classList.add(`__fb-${mode}-mode`);
      }
    };

    // Light page: same-mode wrappers are themed; the forced-dark wrapper keeps the theater rules.
    setPageMode('light');
    expect(byId('layer').matches(lightMirror)).toBe(true);
    expect(byId('comment-box').matches(lightMirror)).toBe(true);
    expect(byId('comment-box').matches(lightDialogMirror)).toBe(true);
    expect(byId('layer').matches(lightDialogMirror)).toBe(false);
    expect(byId('theater').matches(lightMirror)).toBe(false);
    expect(byId('theater').matches(darkTheater)).toBe(true);
    // `/stories/` keeps its own chrome/stage split.
    root.setAttribute(FB_STORIES_ATTR, '1');
    expect(byId('layer').matches(lightMirror)).toBe(false);
    root.removeAttribute(FB_STORIES_ATTR);

    // Dark page in the account's own mode: following and forced wrappers share the class,
    // so nothing is mirrored and nested dark wrappers keep the theater rules.
    setPageMode('dark');
    expect(byId('layer').matches(darkMirror)).toBe(false);
    expect(byId('layer').matches(darkTheater)).toBe(true);

    // Dark page aligned to a dark theme: nested dark wrappers follow the page.
    root.setAttribute(FB_MODE_SYNC_ATTR, 'dark');
    expect(byId('layer').matches(darkMirror)).toBe(true);
    expect(byId('comment-box').matches(darkDialogMirror)).toBe(true);
    expect(byId('layer').matches(darkDialogMirror)).toBe(false);
    expect(byId('theater').matches(darkTheater)).toBe(false);
  });

  it('reports the effective theme polarity to subscribers, including previews', () => {
    const env = createDomEnvironment();
    const controller = createThemeController(env, facebookThemeMapping, vi.fn());
    cleanups.push(() => {
      controller.dispose();
      env.dispose();
    });
    const seen: Array<string | null> = [];
    controller.onPaletteSchemeChange?.((scheme) => seen.push(scheme));
    const mocha = resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'));
    const paper = resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper'));

    controller.apply(mocha);
    controller.apply(mocha);
    controller.preview(paper);
    controller.clearPreview();
    controller.apply(null);

    expect(seen).toEqual(['dark', 'light', 'dark', null]);
  });

  it('themes Facebook /stories/ sidebar across dark and light toggles while keeping the Stories stage, poster name, and video buttons dark-stage / light-ink', async () => {
    const origHref = globalThis.location.href;
    document.documentElement.classList.add('__fb-dark-mode');
    const hostStyle = document.createElement('style');
    hostStyle.textContent = `
      .__fb-dark-mode {
        --web-wash: #18191a;
        --surface-background: #242526;
        --primary-text: #e4e6eb;
      }
      .story-sidebar { background-color: rgb(36, 37, 38); color: rgb(228, 230, 235); }
      .story-poster-name { color: rgb(255, 255, 255); }
    `;
    document.head.append(hostStyle);
    document.body.innerHTML = `
      <div id="push-view" class="__fb-dark-mode" style="background-color: rgb(24, 25, 26);">
        <div role="navigation" id="stories-nav" class="story-sidebar" style="background-color: rgb(36, 37, 38); color: rgb(228, 230, 235);">
          <span>All stories</span>
        </div>
        <div role="main" id="stories-stage" style="background-color: rgb(24, 25, 26);">
          <div id="stage-inner" class="__fb-dark-mode">
            <div data-id="story-1" id="story-card">
              <a id="poster-name" class="story-poster-name" href="#poster" style="color: rgb(255, 255, 255);">Poster Name</a>
            </div>
            <button type="button" id="story-pause-btn" style="color: rgb(255, 255, 255);">Pause</button>
          </div>
        </div>
      </div>
    `;
    const bigRect = {
      width: 1280,
      height: 800,
      top: 0,
      left: 0,
      right: 1280,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
    vi.spyOn(document.querySelector('#push-view')!, 'getBoundingClientRect').mockReturnValue(
      bigRect,
    );
    vi.spyOn(document.querySelector('#stories-stage')!, 'getBoundingClientRect').mockReturnValue(
      bigRect,
    );

    const env = createDomEnvironment();
    const controller = createThemeController(env, facebookThemeMapping, vi.fn());
    cleanups.push(() => {
      controller.dispose();
      env.dispose();
      history.replaceState(null, '', origHref);
      document.documentElement.classList.remove('__fb-dark-mode');
      document.documentElement.removeAttribute(FB_STORIES_ATTR);
      document.documentElement.removeAttribute(FB_THEATER_ATTR);
    });

    const mocha = BUILTIN_THEMES.find((t) => t.id === 'catppuccin-mocha')!.palette;
    const warmPaper = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette;
    const outsideStage = `:not([role="main"], [role="main"] *, [${FB_STORIES_STAGE_ATTR}="1"], [${FB_STORIES_STAGE_ATTR}="1"] *)`;
    const storiesDarkChromeSel = `html:not(.__fb-light-mode)[${FB_STORIES_ATTR}="1"] .__fb-dark-mode${outsideStage}`;
    const storiesLightChromeSel = `html[${FB_STORIES_ATTR}="1"] .__fb-light-mode${outsideStage}`;

    // 1. Navigate to `/stories/` via SPA push-view (`FB_STORIES_ATTR="1"`, no theater attr).
    document.documentElement.setAttribute(FB_STORIES_ATTR, '1');
    controller.apply({ palette: mocha });

    const darkHostCss = document.querySelector(`#${THEME_STYLE_ID}`)?.textContent ?? '';
    const darkAdaptiveCss =
      document.querySelector('#feed_sanity_adaptive_theme')?.textContent ?? '';
    expect(darkHostCss).toContain(storiesDarkChromeSel);
    expect(darkHostCss).toContain(`--surface-background: ${mocha.surface} !important;`);
    expect(darkAdaptiveCss).toContain('.story-sidebar');
    expect(darkAdaptiveCss).toContain(`html[${FB_STORIES_ATTR}="1"] [role="main"]`);
    // The Stories push-view sidebar matches the adaptive rule (NOT excluded by nested theater guard).
    const storiesNav = document.querySelector('#stories-nav') as HTMLElement;
    const storiesStage = document.querySelector('#stories-stage') as HTMLElement;
    const stageInner = document.querySelector('#stage-inner') as HTMLElement;
    const posterName = document.querySelector('#poster-name') as HTMLElement;
    const pauseBtn = document.querySelector('#story-pause-btn') as HTMLElement;
    expect(storiesNav.matches(`html:not([${FB_STORIES_ATTR}="1"]) body .__fb-dark-mode *`)).toBe(
      false,
    );

    // 2. Toggle to Light/Bright theme: sidebar heals to light surfaces while the Stories stage
    //    background, poster name, and on-video buttons stay dark-stage / light-ink (never healed).
    controller.apply({ palette: warmPaper });
    controller.healNow?.();
    const lightHostCss = document.querySelector(`#${THEME_STYLE_ID}`)?.textContent ?? '';
    expect(lightHostCss).toContain(`--surface-background: ${warmPaper.surface} !important;`);
    expect(lightHostCss).toContain(`html[${FB_STORIES_ATTR}="1"] [role="main"] .__fb-dark-mode`);
    expect(storiesNav.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(storiesStage.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(posterName.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(pauseBtn.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    // Nested mode wrappers inside `[role="main"]` match the higher-specificity dark theater rule.
    const pushView = document.querySelector('#push-view') as HTMLElement;
    expect(stageInner.matches(`html[${FB_STORIES_ATTR}="1"] [role="main"] .__fb-dark-mode`)).toBe(
      true,
    );
    expect(pushView.matches(`html:not([${FB_STORIES_ATTR}="1"]) body .__fb-dark-mode`)).toBe(false);

    // 3. Under a Studio Backdrop, `/stories/` outer `#push-view` becomes transparent while
    //    `[role="main"]` stays opaque; and SPA navigation `/` -> `/stories/` re-syncs shells
    //    on an existing non-theater `[role="main"]` without remounting the backdrop.
    const homeMain = document.createElement('div');
    homeMain.setAttribute('role', 'main');
    homeMain.style.backgroundColor = 'rgb(24, 25, 26)';
    vi.spyOn(homeMain, 'getBoundingClientRect').mockReturnValue(bigRect);
    document.body.append(homeMain);

    document.documentElement.removeAttribute(FB_STORIES_ATTR);
    controller.apply({
      palette: warmPaper,
      effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
    });
    expect(homeMain.hasAttribute(SHELL_ATTR)).toBe(true);

    document.documentElement.setAttribute(FB_STORIES_ATTR, '1');
    history.pushState(null, '', '/stories/123');
    globalThis.dispatchEvent(new Event('popstate'));
    await new Promise((resolve) => setTimeout(resolve, 240));
    expect(pushView.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(storiesStage.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(homeMain.hasAttribute(SHELL_ATTR)).toBe(false);
    homeMain.remove();

    // 4. On `/reel/` (`FB_THEATER_ATTR="1"`, no stories attr), Reels stays preserved as dark theater.
    document.documentElement.removeAttribute(FB_STORIES_ATTR);
    document.documentElement.setAttribute(FB_THEATER_ATTR, '1');
    expect(pushView.matches(`html:not([${FB_STORIES_ATTR}="1"]) body .__fb-dark-mode`)).toBe(true);
    expect(storiesStage.matches(`html[${FB_THEATER_ATTR}="1"] [role="main"]`)).toBe(true);

    // 5. Site Default (`palette: null`) + Studio Backdrop on Light-mode Facebook preserves matching
    //    surface polarity for nested `/stories/` `.__fb-dark-mode` / `.__fb-light-mode` wrappers
    //    outside `[role="main"]` while keeping the stage dark.
    const siteDefaultBackdropCss = compileHostThemeCss(
      {
        palette: null,
        effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
      },
      facebookThemeMapping,
      'light',
    );
    expect(siteDefaultBackdropCss).toContain(
      `${storiesDarkChromeSel} {\n  --card-background: rgb(36 37 38 /`,
    );
    expect(siteDefaultBackdropCss).toContain(
      `${storiesLightChromeSel} {\n  --card-background: rgb(255 255 255 /`,
    );
    expect(siteDefaultBackdropCss).not.toContain(
      `html[${FB_STORIES_ATTR}="1"] [role="dialog"] {\n  --card-background: rgb(255 255 255`,
    );
  });

  it('keeps Facebook push-view Stories video background black under themed light mode in both native light mode and native dark mode without turning white after healer deferral', async () => {
    const origHref = globalThis.location.href;
    document.documentElement.classList.add('__fb-light-mode');
    document.body.style.backgroundColor = 'rgb(255, 255, 255)';
    const hostStyle = document.createElement('style');
    hostStyle.textContent = `
      .__fb-light-mode {
        --web-wash: #f2f4f7;
        --surface-background: #ffffff;
        --primary-text: #080809;
      }
      .__fb-dark-mode {
        --web-wash: #000000;
        --surface-background: #242526;
        --primary-text: #e4e6eb;
      }
      .story-stage-black { background-color: rgb(0, 0, 0); }
    `;
    document.head.append(hostStyle);
    document.body.innerHTML = `
      <div id="home-shell">
        <div role="banner">Top bar</div>
        <div role="main" id="home-main"><div role="feed">Home feed</div></div>
      </div>
    `;

    const env = createDomEnvironment();
    const controller = createThemeController(env, facebookThemeMapping, vi.fn());
    const data = new SavedData(extensionStore, 'u');
    createPage(data, installReaders(), env);

    cleanups.push(() => {
      controller.dispose();
      env.dispose();
      data.dispose();
      history.replaceState(null, '', origHref);
      document.body.style.backgroundColor = '';
      document.documentElement.classList.remove('__fb-light-mode', '__fb-dark-mode');
      document.documentElement.removeAttribute(FB_STORIES_ATTR);
      document.documentElement.removeAttribute(FB_THEATER_ATTR);
    });

    const warmPaper = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette;
    controller.apply({ palette: warmPaper });

    // Open a Stories push-view from Home: mounts inside `div[role="dialog"]` with NO `[role="main"]`.
    history.pushState(null, '', '/stories/12345/token/');
    const pushDialog = document.createElement('div');
    pushDialog.setAttribute('role', 'dialog');
    pushDialog.innerHTML = `
      <div id="push-flex" style="background-color: rgb(0, 0, 0);">
        <div id="sidebar-wrap" class="__fb-light-mode" style="background-color: rgb(255, 255, 255);">
          <div role="navigation" aria-label="Stories" id="stories-nav"><span>All stories</span></div>
        </div>
        <div id="push-stage" class="story-stage-black" style="background-color: rgb(0, 0, 0);">
          <div id="stage-dark-layer" class="__fb-dark-mode" style="background-color: rgb(24, 25, 26);">
            <div data-id="story-1" id="story-card">
              <div data-pagelet="StoryLayer"><video></video></div>
              <a id="poster-name" href="#poster" style="color: rgb(255, 255, 255);">Poster Name</a>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.append(pushDialog);

    // Wait past MUTATION_HEAL_DELAY_MS (120ms) + idle slice so any delayed healer bug would trigger.
    await new Promise((resolve) => setTimeout(resolve, 260));
    controller.healNow?.();

    const pushFlex = document.querySelector('#push-flex') as HTMLElement;
    const pushStage = document.querySelector('#push-stage') as HTMLElement;
    const stageDarkLayer = document.querySelector('#stage-dark-layer') as HTMLElement;
    const posterName = document.querySelector('#poster-name') as HTMLElement;
    const sidebarWrap = document.querySelector('#sidebar-wrap') as HTMLElement;
    const storiesNav = document.querySelector('#stories-nav') as HTMLElement;

    expect(document.documentElement.getAttribute(FB_STORIES_ATTR)).toBe('1');
    expect(pushStage.getAttribute(FB_STORIES_STAGE_ATTR)).toBe('1');
    expect(storiesNav.hasAttribute(FB_STORIES_STAGE_ATTR)).toBe(false);

    // Neither the outer black flex backdrop, the push-view stage, nor the nested dark layer is washed white!
    expect(pushFlex.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(pushStage.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(stageDarkLayer.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(posterName.hasAttribute(HEAL_FG_ATTR)).toBe(false);

    // On light Facebook (`html.__fb-light-mode`), forced-dark `.__fb-dark-mode` inside Stories is
    // NEVER overridden by `FB_STORIES_DARK_CHROME`, while the light sidebar IS themed.
    const outsideStage = `:not([role="main"], [role="main"] *, [${FB_STORIES_STAGE_ATTR}="1"], [${FB_STORIES_STAGE_ATTR}="1"] *)`;
    expect(
      stageDarkLayer.matches(
        `html:not(.__fb-light-mode)[${FB_STORIES_ATTR}="1"] .__fb-dark-mode${outsideStage}`,
      ),
    ).toBe(false);
    expect(stageDarkLayer.matches('html.__fb-light-mode body .__fb-dark-mode')).toBe(true);
    expect(
      sidebarWrap.matches(`html[${FB_STORIES_ATTR}="1"] .__fb-light-mode${outsideStage}`),
    ).toBe(true);

    // Even when Facebook starts in native dark mode (`html.__fb-dark-mode`) under a light theme
    // with a Studio Backdrop, the push-view stage inside `div[role="dialog"]` stays unhealed and dark
    // while the dark sidebar heals to light.
    document.documentElement.classList.remove('__fb-light-mode');
    document.documentElement.classList.add('__fb-dark-mode');
    document.body.style.backgroundColor = 'rgb(24, 25, 26)';
    sidebarWrap.classList.remove('__fb-light-mode');
    sidebarWrap.classList.add('__fb-dark-mode');
    sidebarWrap.style.backgroundColor = 'rgb(36, 37, 38)';
    controller.apply({
      palette: warmPaper,
      effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
    });

    await vi.waitFor(() => {
      expect(sidebarWrap.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    });
    controller.healNow?.();
    expect(sidebarWrap.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(pushStage.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(pushStage.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(stageDarkLayer.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(posterName.hasAttribute(HEAL_FG_ATTR)).toBe(false);
  });

  it('re-syncs ThemeHealer when host light polarity confirms after an unconfirmed initial render', async () => {
    // Boot on an unstyled document (unconfirmed host scheme -> `undefined`).
    document.body.innerHTML =
      '<div id="black-stage" style="background-color: rgb(0, 0, 0); color: rgb(255, 255, 255);">Video</div>';
    const blackStage = document.querySelector('#black-stage') as HTMLElement;
    const env = createDomEnvironment();
    const controller = createThemeController(env, instagramThemeMapping, vi.fn());
    cleanups.push(() => {
      controller.dispose();
      env.dispose();
      document.documentElement.classList.remove('__fb-light-mode');
      document.body.style.backgroundColor = '';
    });

    const warmPaper = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette;
    controller.apply({ palette: warmPaper });
    controller.healNow?.();
    // Before host polarity is confirmed, dark surfaces still heal conservatively.
    expect(blackStage.getAttribute(HEAL_BG_ATTR)).toBe('surface');

    // Once the host confirms light mode (e.g. `.__fb-light-mode` + white body), controller
    // updates healer with confirmed `'light'`, clearing the premature heal on the black stage.
    document.documentElement.classList.add('__fb-light-mode');
    document.body.style.backgroundColor = 'rgb(255, 255, 255)';
    await vi.waitFor(() => {
      expect(blackStage.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    });
    controller.healNow?.();
    expect(blackStage.hasAttribute(HEAL_BG_ATTR)).toBe(false);

    // Calling `healNow()` right after a stylesheet confirms light polarity (before debounced timers)
    // must sync healer's `activeHostScheme` rather than stranding it at `undefined`.
    controller.dispose();
    document.documentElement.classList.remove('__fb-light-mode');
    document.body.style.backgroundColor = '';
    const freshController = createThemeController(env, instagramThemeMapping, vi.fn());
    cleanups.push(() => freshController.dispose());
    freshController.apply({ palette: warmPaper });
    freshController.healNow?.();
    expect(blackStage.getAttribute(HEAL_BG_ATTR)).toBe('surface');

    const hostStyle = document.createElement('style');
    hostStyle.textContent = 'body { background-color: rgb(255, 255, 255); }';
    document.head.append(hostStyle);
    freshController.healNow?.();
    expect(blackStage.hasAttribute(HEAL_BG_ATTR)).toBe(false);
  });

  it('re-syncs backdrop shells when a dynamic data-fs-* mediaPreserve marker lands on or leaves a non-dialog Stories stage container', async () => {
    document.documentElement.setAttribute(FB_STORIES_ATTR, '1');
    document.documentElement.classList.add('__fb-dark-mode');
    document.body.innerHTML = `
      <div id="stories-layout">
        <div role="navigation" aria-label="Stories">All stories</div>
        <div id="black-backdrop" style="background-color: rgb(0, 0, 0);">
          <div role="main" id="inner-main">Story</div>
        </div>
      </div>
    `;
    const env = createDomEnvironment();
    const controller = createThemeController(env, facebookThemeMapping, vi.fn());
    cleanups.push(() => {
      controller.dispose();
      env.dispose();
      document.documentElement.classList.remove('__fb-dark-mode');
      document.documentElement.removeAttribute(FB_STORIES_ATTR);
    });

    const warmPaper = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette;
    controller.apply({
      palette: warmPaper,
      effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
    });

    const blackBackdrop = document.querySelector('#black-backdrop') as HTMLElement;
    // Before the dynamic stage marker lands, `#black-backdrop` (wrapping `[role="main"]`) is a shell.
    expect(blackBackdrop.hasAttribute(SHELL_ATTR)).toBe(true);

    // Stamping `FB_STORIES_STAGE_ATTR="1"` dynamically triggers `watchDynamicPreserveAttrs` and strips `SHELL_ATTR`.
    blackBackdrop.setAttribute(FB_STORIES_STAGE_ATTR, '1');
    await vi.waitFor(() => {
      expect(blackBackdrop.hasAttribute(SHELL_ATTR)).toBe(false);
    });

    // Removing the marker re-syncs backdrop shells cleanly.
    blackBackdrop.removeAttribute(FB_STORIES_STAGE_ATTR);
    await vi.waitFor(() => {
      expect(blackBackdrop.hasAttribute(SHELL_ATTR)).toBe(true);
    });
  });

  it('compiles zero-flash site-agnostic brand attribute rules, deduplicates X dialog search pills, and routes Facebook modal search pill focus rings onto <label>', () => {
    const palette = BUILTIN_THEMES.find((t) => t.id === 'catppuccin-mocha')!.palette;
    const xCss = compileHostThemeCss({ palette }, xThemeMapping);

    // Declarative inline brand rules cover SVG strokes/fills, inline colors, tab bars, borders, and outlines.
    expect(xCss).toContain('[stroke="#1d9bf0" i]');
    expect(xCss).toContain('[style*="stroke: rgb(29, 155, 240)" i]');
    expect(xCss).toContain('[fill="#1d9bf0" i]');
    expect(xCss).toContain('[style*="background-color: rgb(29, 155, 240)" i]');
    expect(xCss).toContain('[style^="color: rgb(29, 155, 240)" i]');
    expect(xCss).toContain('[style*="; color: rgb(29, 155, 240)" i]');
    expect(xCss).toContain('[style*="outline-color: rgb(29, 155, 240)" i]');
    // X dialog search pill selectors split direct-icon & sibling-div-icon layouts without invalid nested `:has()`.
    expect(xCss).toContain(':is(div, label):has(> svg):has(');
    expect(xCss).toContain(':is(div, label):has(> div > svg):has(> div:nth-child(n+2) >');
    expect(xCss).not.toContain(':not(:has(');
    expect(xCss).toContain('outline: none !important;');

    // Facebook search containers route focus rings onto dialog/modal <label> search pills (not just [role="banner"]).
    const fbFocusCss = compileHostThemeCss(
      {
        palette,
        effects: { ...DEFAULT_THEME_EFFECTS, surface: 'dappled' },
      },
      facebookThemeMapping,
    );
    expect(fbFocusCss).toContain(
      'label:not(form[role="search"] label):has(> input:is([type="search"], [role="searchbox"], [aria-label*="Search" i], [placeholder*="Search" i])',
    );
    expect(fbFocusCss).toContain(':focus-within');
    expect(fbFocusCss).toContain('outline: none !important;');

    // Shadow DOM also compiles declarative brand attribute CSS, and skips redundant brand rules
    // when palette.accent already matches the declared site brand color.
    const xShadowCss = compileShadowThemeCss({ palette }, xThemeMapping);
    expect(xShadowCss).toContain('[stroke="#1d9bf0" i]');
    const sameBrandCss = compileHostThemeCss(
      { palette: { ...palette, accent: '#1d9bf0' } },
      xThemeMapping,
    );
    expect(sameBrandCss).not.toContain('[stroke="#1d9bf0" i]');

    // Verify anchored inline `color:` selectors match `color:` without false-matching `background-color:`.
    document.body.innerHTML = `
      <span id="c1" style="color: rgb(29, 155, 240);">Notice</span>
      <span id="c2" style="font-size: 15px; color: rgb(29, 155, 240);">Drafts</span>
      <div id="bg1" style="background-color: rgb(29, 155, 240);">Tab bar</div>
      <div role="dialog" id="x-modal">
        <div id="x-outer">
          <div id="x-pill">
            <div id="x-icon"><svg></svg></div>
            <div id="x-field"><input placeholder="Search emojis" /></div>
          </div>
        </div>
      </div>
      <div role="dialog" id="fb-modal">
        <label id="fb-modal-pill"><span></span><input placeholder="Search" /></label>
        <form role="search"><label id="fb-form-label"><input type="search" /></label></form>
      </div>
    `;
    const colorSel =
      '[style^="color: rgb(29, 155, 240)" i], [style*="; color: rgb(29, 155, 240)" i], [style*=";color: rgb(29, 155, 240)" i]';
    expect(document.querySelector('#c1')?.matches(colorSel)).toBe(true);
    expect(document.querySelector('#c2')?.matches(colorSel)).toBe(true);
    expect(document.querySelector('#bg1')?.matches(colorSel)).toBe(false);

    // Verify single-branch `:has()` matching (Happy-DOM does not parse multi-branch `, > ` relative
    // selector lists inside `:has()`, which are verified natively in Playwright Chromium).
    expect(
      document
        .querySelector('#x-pill')
        ?.matches(
          '[role="dialog"] :is(div, label):has(> div > svg):has(> div:nth-child(n+2) > input[placeholder*="Search" i])',
        ),
    ).toBe(true);
    expect(
      document
        .querySelector('#x-outer')
        ?.matches(
          '[role="dialog"] :is(div, label):has(> div > svg):has(> div:nth-child(n+2) > input[placeholder*="Search" i])',
        ),
    ).toBe(false);
    expect(
      document
        .querySelector('#fb-modal-pill')
        ?.matches('label:has(> input[placeholder*="Search" i])'),
    ).toBe(true);
    expect(facebookThemeMapping.surfaces?.searchContainers?.[0]).toContain(
      'label:not(form[role="search"] label):has(',
    );
  });

  it('routes YouTube search styling and Live Theme focus rings onto the rounded pill container and strips inner input/textarea borders', () => {
    const eventHorizon = BUILTIN_THEMES.find((t) => t.id === 'event-horizon')!;
    const css = compileHostThemeCss(
      {
        palette: eventHorizon.palette,
        effects: { ...DEFAULT_THEME_EFFECTS, surface: 'snowcap' },
      },
      youtubeThemeMapping,
    );

    const searchContainers = youtubeThemeMapping.surfaces?.searchContainers ?? [];
    expect(searchContainers).not.toContain('yt-searchbox');
    expect(searchContainers.length).toBe(3);

    // Outer `<yt-searchbox>` host is never painted directly as a rectangular search container.
    expect(css).not.toMatch(/(?:^|\n)yt-searchbox(?::focus-within)?\s*\{/);
    // Rounded pill and expanded focused container both receive `:focus-within` rings, while both
    // inner `<input>` and `<textarea>` fields have focus rings and borders stripped.
    for (const sel of searchContainers) {
      expect(css).toContain(`${sel}:focus-within`);
      expect(css).toContain(`${sel} textarea:focus-visible`);
      expect(css).toContain(`${sel} textarea::placeholder`);
    }

    // Verify mutual exclusion & full coverage across direct-child Classic, single-line Unified, and expanded Unified DOM.
    document.body.innerHTML = `
      <yt-searchbox id="yt-host-classic" class="ytSearchboxComponentHost ytSearchboxComponentDesktop">
        <div id="yt-pill-classic" class="ytSearchboxComponentInputBox ytSearchboxComponentInputBoxDark">
          <form class="ytSearchboxComponentSearchForm"><input class="ytSearchboxComponentInput" type="text" /></form>
        </div>
      </yt-searchbox>
      <yt-searchbox id="yt-host-single" class="ytSearchboxComponentHost ytSearchboxComponentHostUnified">
        <div class="ytSearchboxComponentInputWrapper">
          <div id="yt-container-single" class="ytSearchboxComponentInputContainer ytSearchboxComponentInputContainerUnified">
            <div id="yt-pill-single" class="ytSearchboxComponentInputBox ytSearchboxComponentInputBoxUnified">
              <form class="ytSearchboxComponentSearchForm"><textarea class="ytSearchboxComponentInput ytSearchboxComponentInputTextArea"></textarea></form>
            </div>
          </div>
        </div>
      </yt-searchbox>
      <yt-searchbox id="yt-host-expanded" class="ytSearchboxComponentHost ytSearchboxComponentHostUnified ytSearchboxComponentHostIsFocused">
        <div class="ytSearchboxComponentInputWrapper ytSearchboxComponentInputWrapperIsFocused">
          <div id="yt-container-expanded" class="ytSearchboxComponentInputContainer ytSearchboxComponentInputContainerUnified ytSearchboxComponentInputContainerIsFocused">
            <div id="yt-pill-expanded" class="ytSearchboxComponentInputBox ytSearchboxComponentInputBoxUnified ytSearchboxComponentInputBoxHasFocus">
              <form class="ytSearchboxComponentSearchForm"><textarea class="ytSearchboxComponentInput ytSearchboxComponentInputTextArea"></textarea></form>
            </div>
          </div>
        </div>
      </yt-searchbox>
    `;
    const combined = searchContainers.join(', ');
    expect(document.querySelector('#yt-host-classic')?.matches(combined)).toBe(false);
    expect(document.querySelector('#yt-pill-classic')?.matches(combined)).toBe(true);
    expect(document.querySelector('#yt-host-single')?.matches(combined)).toBe(false);
    expect(document.querySelector('#yt-container-single')?.matches(combined)).toBe(false);
    expect(document.querySelector('#yt-pill-single')?.matches(combined)).toBe(true);
    expect(document.querySelector('#yt-host-expanded')?.matches(combined)).toBe(false);
    expect(document.querySelector('#yt-container-expanded')?.matches(combined)).toBe(true);
    expect(document.querySelector('#yt-pill-expanded')?.matches(combined)).toBe(false);

    // Top chrome ribbons expose `--fs-ribbon-top` and shift YouTube's masthead & toolbar height down cleanly.
    const ribbonCss = compileHostThemeCss(
      { palette: eventHorizon.palette, chrome: eventHorizon.chrome! },
      youtubeThemeMapping,
    );
    expect(ribbonCss).toContain(':root { --fs-ribbon-top: 3px; }');
    expect(ribbonCss).toContain(
      '--ytd-toolbar-height: calc(56px + var(--fs-ribbon-top, 0px)) !important;',
    );
    expect(ribbonCss).toContain('padding-top: var(--fs-ribbon-top, 0px) !important;');
  });

  it('handles YouTube Watch theming, non-overlapping feed cards, lockup hover halo suppression, shelf Show more rounding, and portal feedHoverStates', () => {
    const warmPaper = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!;
    const eventHorizon = BUILTIN_THEMES.find((t) => t.id === 'event-horizon')!;

    const watchLightCss = compileHostThemeCss({ palette: warmPaper.palette }, youtubeThemeMapping);
    expect(watchLightCss).toContain(
      '#cinematics, #cinematics-container, #cinematics-full-bleed-container {\n  display: none !important;\n}',
    );
    expect(watchLightCss).toContain(
      `--yt-saturated-raised-background: ${warmPaper.palette.surface} !important;`,
    );
    expect(watchLightCss).toContain(
      `--yt-saturated-text-primary: ${warmPaper.palette.text} !important;`,
    );
    expect(watchLightCss).toContain(
      'html[dark] like-button-view-model lottie-component svg [stroke]:is(',
    );
    expect(watchLightCss).toContain('stroke: currentColor !important;');

    const watchDarkCss = compileHostThemeCss(
      { palette: eventHorizon.palette },
      youtubeThemeMapping,
    );
    expect(watchDarkCss).toContain(
      'html:not([dark]) like-button-view-model lottie-component svg [stroke]:is(',
    );

    // Backdrop-only reveal suppresses `#cinematics` without duplicating the rule when a palette is active.
    const backdropOnlyReveal = compileBackdropRevealCss(
      null,
      'dark',
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
      youtubeThemeMapping,
    );
    expect(backdropOnlyReveal).toContain('#cinematics, #cinematics-container');
    const paletteReveal = compileBackdropRevealCss(
      eventHorizon.palette,
      'dark',
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
      youtubeThemeMapping,
    );
    expect(paletteReveal).not.toContain('#cinematics');
    expect(youtubeThemeMapping.surfaces?.primaryCtas).toContain(
      'ytd-subscribe-button-renderer button.ytSpecButtonShapeNextFilled',
    );

    // Nested `yt-lockup-view-model` or `ytd-backstage-post-renderer` inside
    // `ytd-rich-item-renderer` must never double-match `leafCards`/`feedCards`, while
    // standalone Watch `#related` lockups and unobtrusive Watch/Community leaf cards
    // (description and standalone Community posts) match `leafCards`.
    const leafSelector = (youtubeThemeMapping.surfaces?.leafCards ?? []).join(', ');
    const feedSelector = (youtubeThemeMapping.surfaces?.feedCards ?? []).join(', ');
    for (const feedSel of youtubeThemeMapping.surfaces?.feedCards ?? []) {
      expect(youtubeThemeMapping.surfaces?.leafCards).toContain(feedSel);
    }
    expect(youtubeThemeMapping.surfaces?.softSurfaces).not.toContain(
      'ytd-watch-metadata #description.ytd-watch-metadata',
    );
    expect(youtubeThemeMapping.surfaces?.softSurfaces).toContain('ytd-playlist-panel-renderer');
    document.body.innerHTML = `
      <ytd-rich-item-renderer id="rich-card">
        <div id="content">
          <yt-lockup-view-model id="nested-lockup"></yt-lockup-view-model>
          <ytd-backstage-post-thread-renderer>
            <ytd-backstage-post-renderer id="nested-post"></ytd-backstage-post-renderer>
          </ytd-backstage-post-thread-renderer>
        </div>
      </ytd-rich-item-renderer>
      <div id="related">
        <yt-lockup-view-model id="standalone-lockup"></yt-lockup-view-model>
      </div>
      <ytd-watch-metadata>
        <div id="description" class="ytd-watch-metadata"></div>
      </ytd-watch-metadata>
      <ytd-item-section-renderer>
        <ytd-backstage-post-thread-renderer>
          <ytd-backstage-post-renderer id="standalone-post"></ytd-backstage-post-renderer>
        </ytd-backstage-post-thread-renderer>
      </ytd-item-section-renderer>
    `;
    expect(document.querySelector('#rich-card')?.matches(leafSelector)).toBe(true);
    expect(document.querySelector('#nested-lockup')?.matches(leafSelector)).toBe(false);
    expect(document.querySelector('#nested-lockup')?.matches(feedSelector)).toBe(false);
    expect(document.querySelector('#nested-post')?.matches(leafSelector)).toBe(false);
    expect(document.querySelector('#standalone-lockup')?.matches(leafSelector)).toBe(true);
    expect(document.querySelector('#standalone-lockup')?.matches(feedSelector)).toBe(true);
    expect(document.querySelector('#description')?.matches(leafSelector)).toBe(true);
    expect(document.querySelector('#description')?.matches(feedSelector)).toBe(false);
    expect(document.querySelector('#standalone-post')?.matches(leafSelector)).toBe(true);

    // YouTube suppresses per-video random-color `-12px` lockup touch-feedback hover halos
    // (leaving nested menu button ripples intact), rounds feed cards via `surfaces.feedCardRadius`
    // to match 12px thumbnails, and paints `feedHover` inset bars on a `::after` overlay
    // (`feedHoverOverlay: true`) above flush video thumbnails and inline `#video-preview` portals.
    expect(watchLightCss).toContain(
      '.ytLockupViewModelHost > yt-touch-feedback-shape > .ytSpecTouchFeedbackShapeHoverEffect',
    );
    expect(watchLightCss).toContain(
      '.button-container.ytd-rich-shelf-renderer {\n  border-radius: 9999px !important;\n}',
    );
    expect(backdropOnlyReveal).toContain(
      '.ytLockupViewModelHost > yt-touch-feedback-shape > .ytSpecTouchFeedbackShapeHoverEffect',
    );
    expect(backdropOnlyReveal).toContain('.button-container.ytd-rich-shelf-renderer');
    expect(backdropOnlyReveal).toContain('border-radius: 12px;');
    expect(paletteReveal).not.toContain('ytSpecTouchFeedbackShapeHoverEffect');
    expect(paletteReveal).not.toContain('.button-container.ytd-rich-shelf-renderer');

    const finishCss = compileHostThemeCss(
      {
        palette: eventHorizon.palette,
        effects: { ...DEFAULT_THEME_EFFECTS, surface: 'dappled' },
      },
      youtubeThemeMapping,
    );
    expect(finishCss).toContain('ytd-rich-item-renderer:hover::after,');
    expect(finishCss).toContain(
      'ytd-rich-item-renderer:has(.ytLockupViewModelHost > .ytSpecTouchFeedbackShapeHovered, [style*="--ytd-video-preview-anchor"])::after',
    );
    expect(finishCss).toContain(
      'ytd-video-renderer:has([style*="--ytd-video-preview-anchor"])::after',
    );
    // `position: relative;` anchors statically on `feedCards` without duplicating `:has(...)` rules.
    expect(finishCss).toMatch(/ytd-rich-item-renderer,[\s\S]*\{\n {2}position: relative;\n\}/);
    expect(finishCss.match(/--ytd-video-preview-anchor/g)).toHaveLength(
      youtubeThemeMapping.surfaces!.feedHoverStates!.length,
    );
    expect(finishCss).toContain('pointer-events: none !important;');
    expect(finishCss).toContain('z-index: 2 !important;');
    expect(finishCss).toContain('border-radius: 12px;');
    expect(finishCss).toContain(
      'ytd-video-preview.ytdVideoPreviewActive::after,\nytd-video-preview[active]::after',
    );
    expect(finishCss).toContain(
      'border-radius: var(--fs-layout-card-radius, 12px) var(--fs-layout-card-radius, 12px) 0 0 !important;',
    );
    const sharpRadiusCss = compileHostThemeCss(
      {
        palette: eventHorizon.palette,
        layout: { cardRadius: 0 },
        effects: { ...DEFAULT_THEME_EFFECTS, surface: 'dappled' },
      },
      youtubeThemeMapping,
    );
    expect(sharpRadiusCss).toContain('--fs-layout-card-radius: 0px;');

    // Snowcap targets unobtrusive Watch description and standalone Community post cards.
    // Because YouTube feed cards already wear Snowcap's outer top snow mound (`leafCards`),
    // both the card hover `::after` and active preview portal `::after` omit the duplicate
    // inner `0 3px` top snow bar (preventing a double white top border on hover), while the
    // preview portal also omits the bottom `-18px` candlelight glow.
    const snowcapCss = compileHostThemeCss(
      {
        palette: eventHorizon.palette,
        effects: { ...DEFAULT_THEME_EFFECTS, surface: 'snowcap' },
      },
      youtubeThemeMapping,
    );
    expect(snowcapCss).toContain('ytd-watch-metadata #description.ytd-watch-metadata');
    expect(snowcapCss).toContain(
      'ytd-item-section-renderer ytd-backstage-post-thread-renderer > ytd-backstage-post-renderer',
    );
    const findRuleBlock = (css: string, needle: string): string | undefined =>
      css.split('\n\n').find((block) => block.includes(needle));

    const cardHoverBlock = findRuleBlock(snowcapCss, 'ytd-rich-item-renderer:hover::after');
    expect(cardHoverBlock).toBeDefined();
    expect(cardHoverBlock).toContain('inset 3px 0 0 0');
    expect(cardHoverBlock).toContain('-18px');
    expect(cardHoverBlock).not.toContain('inset 0 3px 0 0');
    const portalBlock = findRuleBlock(snowcapCss, 'ytd-video-preview.ytdVideoPreviewActive::after');
    expect(portalBlock).toBeDefined();
    expect(portalBlock).toContain('inset 3px 0 0 0');
    expect(portalBlock).not.toContain('inset 0 3px 0 0');
    expect(portalBlock).not.toContain('-18px');

    // Snowcap drapes its snow lumps and icicles onto a slim `::before` strip (`z-index: 1`)
    // above YouTube vertical top-thumbnail feed cards and active video preview portals (excluding
    // the bottom candlelight radial wash), while horizontal Watch `#related` / Search cards keep
    // trims in their host `background-image` behind titles at `y = 0`, and vertical host cards
    // keep only the thin top-border seal + bottom wash + outer snow cap (no host icicles/stagger).
    const snowTrimBlock = findRuleBlock(snowcapCss, 'ytd-rich-item-renderer::before');
    expect(snowTrimBlock).toBeDefined();
    expect(snowTrimBlock).toContain('ytd-grid-renderer yt-lockup-view-model::before');
    expect(snowTrimBlock).toContain('yt-horizontal-list-renderer yt-lockup-view-model::before');
    expect(snowTrimBlock).toContain('ytd-video-preview.ytdVideoPreviewActive::before');
    expect(snowTrimBlock).not.toContain('#related yt-lockup-view-model::before');
    expect(snowTrimBlock).not.toContain('ytd-search yt-lockup-view-model::before');
    expect(snowTrimBlock).not.toContain('ytd-video-renderer::before');
    expect(snowTrimBlock).toContain('height: 24px !important;');
    expect(snowTrimBlock).toContain('z-index: 1 !important;');
    expect(snowTrimBlock).toContain('pointer-events: none !important;');
    expect(snowTrimBlock).toContain('conic-gradient(');
    expect(snowTrimBlock).not.toContain('ellipse 70% 62%');
    const feedHostBlock = findRuleBlock(
      snowcapCss,
      'ytd-rich-item-renderer,\nytd-grid-renderer yt-lockup-view-model',
    );
    expect(feedHostBlock).toBeDefined();
    expect(feedHostBlock).toContain('ellipse 70% 62%');
    expect(feedHostBlock).toContain('background-origin: border-box !important;');
    expect(feedHostBlock).toContain('linear-gradient(180deg,');
    expect(feedHostBlock).not.toContain('conic-gradient(');
    const horizontalAndContentHostBlock = findRuleBlock(
      snowcapCss,
      '#related yt-lockup-view-model,\nytd-search yt-lockup-view-model',
    );
    expect(horizontalAndContentHostBlock).toBeDefined();
    expect(horizontalAndContentHostBlock).toContain(
      'ytd-watch-metadata #description.ytd-watch-metadata',
    );
    expect(horizontalAndContentHostBlock).toContain('conic-gradient(');
    expect(snowcapCss).toContain('ytd-rich-item-renderer:nth-child(even)::before');
    expect(snowcapCss).not.toContain('ytd-rich-item-renderer:nth-child(even),');
    expect(finishCss).not.toContain('ytd-rich-item-renderer::before');

    // Candy Glaze drapes only its icing scallops/drips (not the full-card sugar sheen or bottom glow).
    const glazeCss = compileHostThemeCss(
      {
        palette: eventHorizon.palette,
        effects: { ...DEFAULT_THEME_EFFECTS, surface: 'glaze' },
      },
      youtubeThemeMapping,
    );
    const glazeTrimBlock = findRuleBlock(glazeCss, 'ytd-rich-item-renderer::before');
    expect(glazeTrimBlock).toBeDefined();
    expect(glazeTrimBlock).toContain('radial-gradient(circle at 50% 0%');
    expect(glazeTrimBlock).not.toContain('at 100% 100%');
    expect(glazeTrimBlock).not.toContain('transparent 36%');

    // Site Default (`palette: null`) + Surface Finish with `backdrop: 'none'` also suppresses
    // YouTube's conflicting lockup hover halo and applies `surfaces.feedCardRadius`.
    const surfaceOnlyCss = compileHostThemeCss(
      {
        palette: null,
        effects: { ...DEFAULT_THEME_EFFECTS, surface: 'moonlit' },
      },
      youtubeThemeMapping,
    );
    expect(surfaceOnlyCss).toContain(
      '.ytLockupViewModelHost > yt-touch-feedback-shape > .ytSpecTouchFeedbackShapeHoverEffect',
    );
    expect(surfaceOnlyCss).toContain('border-radius: 12px;');
  });

  it('keeps feedHover border on the card while moving inset shadows to ::after only when feedHoverOverlay is enabled', () => {
    const palette = BUILTIN_THEMES.find((t) => t.id === 'event-horizon')!.palette;
    const hoverMaterial = {
      feedHover: {
        border: 'accent',
        shadows: [{ x: 3, y: 0, blur: 0, spread: 0, color: 'accent' }],
      },
    };
    const withoutOverlay = compileMaterialCss(hoverMaterial, palette, 'dark', {
      feedCards: ['.video-card'],
    });
    expect(withoutOverlay).toContain('.video-card:hover {\n  border-color:');
    expect(withoutOverlay).toContain('box-shadow: inset 3px 0 0 0 ');
    expect(withoutOverlay).not.toContain('::after');
    expect(withoutOverlay).not.toContain('position: relative;');

    const overlaySurfaces = {
      feedCards: ['.video-card'],
      feedHoverOverlay: true,
    };
    const withShadowAndBorder = compileMaterialCss(hoverMaterial, palette, 'dark', overlaySurfaces);
    expect(withShadowAndBorder).toContain('.video-card {\n  position: relative;\n}');
    expect(withShadowAndBorder).toContain('.video-card:hover {\n  border-color:');
    expect(withShadowAndBorder).toContain('.video-card:hover::after {\n  content: "" !important;');
    expect(withShadowAndBorder).toContain('box-shadow: inset 3px 0 0 0 ');

    const borderOnly = compileMaterialCss(
      {
        feedHover: {
          border: 'accent',
        },
      },
      palette,
      'dark',
      overlaySurfaces,
    );
    expect(borderOnly).toContain('.video-card:hover {\n  border-color:');
    expect(borderOnly).not.toContain('::after');
    expect(borderOnly).not.toContain('position: relative;');

    // Bottom-only (`y < 0`) feedHover shadows never emit onto upper-media preview portals.
    const bottomOnlyPortal = compileMaterialCss(
      {
        feedHover: {
          shadows: [{ x: 0, y: -2, blur: 0, spread: 0, color: 'accent' }],
        },
      },
      palette,
      'dark',
      {
        feedCards: ['.video-card'],
        feedHoverOverlay: true,
        feedHoverPortalSelectors: ['.preview-portal'],
        feedCardRadius: 12,
      },
    );
    expect(bottomOnlyPortal).toContain('.video-card:hover::after');
    expect(bottomOnlyPortal).not.toContain('.preview-portal');

    // When feedCards are NOT in leafCards, top-edge hover shadows (e.g. Snowcap's `0 3px`)
    // stay intact even when `feedHoverOverlay: true` and `cards` has an outer top cap.
    const disjointSnowcap = compileMaterialCss('snowcap', palette, 'dark', {
      leafCards: ['.sidebar-card'],
      feedCards: ['.video-card'],
      feedHoverOverlay: true,
    });
    expect(disjointSnowcap).toContain('.video-card:hover::after');
    expect(disjointSnowcap).toContain('inset 0 3px 0 0');

    // Inset `y < 0` card shadows (e.g. Moonlit's bottom rim) are NOT outer top caps, so
    // top-edge hover highlights stay intact on both card and preview portal overlays;
    // expanding 4-sided inset frames (`spread > 0`) are never dropped as top-edge-only either.
    const moonlitOverlay = compileMaterialCss(
      'moonlit',
      palette,
      'dark',
      youtubeThemeMapping.surfaces,
    );
    const moonlitCardAfter = moonlitOverlay
      .split('\n\n')
      .find((b) => b.includes('ytd-rich-item-renderer:hover::after'));
    const moonlitPortalAfter = moonlitOverlay
      .split('\n\n')
      .find((b) => b.includes('ytd-video-preview.ytdVideoPreviewActive::after'));
    expect(moonlitCardAfter).toContain('inset 0 1px 0 0');
    expect(moonlitPortalAfter).toContain('inset 0 1px 0 0');

    const fullFrameUnderCap = compileMaterialCss(
      {
        cards: { shadows: [{ x: 0, y: -3, blur: 0, spread: 0, color: 'white' }] },
        feedHover: { shadows: [{ x: 0, y: 1, blur: 0, spread: 2, color: 'accent' }] },
      },
      palette,
      'dark',
      {
        leafCards: ['.video-card'],
        feedCards: ['.video-card'],
        feedHoverOverlay: true,
      },
    );
    expect(fullFrameUnderCap).toContain('inset 0 1px 0 2px');
  });

  it('partitions top-edge trims onto ::before only for opted-in leaf cards and handles radius, glass, and custom gradients', () => {
    const palette = BUILTIN_THEMES.find((t) => t.id === 'event-horizon')!.palette;
    const findBlock = (css: string, needle: string): string | undefined =>
      css.split('\n\n').find((b) => b.includes(needle));

    // (a) Unset `feedCardTopTrimOverlay` emits zero `::before` and keeps trims + host stagger on cards.
    const optOut = compileMaterialCss('snowcap', palette, 'dark', {
      leafCards: ['.video-card'],
      feedCards: ['.video-card'],
    });
    expect(optOut).not.toContain('::before');
    expect(optOut).toContain('conic-gradient(');
    expect(optOut).toContain('.video-card:nth-child(even),');

    // (b) Disjoint `feedCards` outside `leafCards` receive zero orphaned `::before` trims (including portals).
    const disjointTrim = compileMaterialCss('snowcap', palette, 'dark', {
      leafCards: ['.sidebar-card'],
      feedCards: ['.non-leaf-row'],
      feedHoverPortalSelectors: ['.preview-portal'],
      feedCardTopTrimOverlay: true,
    });
    expect(disjointTrim).not.toContain('.non-leaf-row::before');
    expect(disjointTrim).not.toContain('.preview-portal::before');
    expect(disjointTrim).toContain('.sidebar-card');

    // (c) `material.glass` + top-trim `cards` partitions `hostTrimLeafCards` vs `overlayTrimLeafCards`.
    const glassSnow = compileMaterialCss(
      {
        extends: 'snowcap',
        glass: { strength: 0.3, blur: 8 },
      },
      palette,
      'dark',
      {
        leafCards: ['.video-card', '.desc-card'],
        feedCards: ['.video-card'],
        feedCardTopTrimOverlay: true,
        feedCardRadius: 12,
      },
    );
    const glassDesc = findBlock(glassSnow, '.desc-card {');
    const glassVideo = findBlock(glassSnow, '.video-card {');
    expect(glassDesc).toContain('backdrop-filter: blur(8px)');
    expect(glassDesc).toContain('conic-gradient(');
    expect(glassVideo).toContain('backdrop-filter: blur(8px)');
    expect(glassVideo).not.toContain('conic-gradient(');
    expect(findBlock(glassSnow, '.video-card::before')).toContain('conic-gradient(');

    // (d) Omitting `feedCardRadius` uses top-only inherited corners (bottom corners `0`) so
    // radii > 12px never proportionally shrink on the 24px `::before` strip, and `position: relative;`
    // is emitted once per selector even when both `feedCardTopTrimOverlay` and `feedHoverOverlay` run.
    const noRadius = compileMaterialCss('snowcap', palette, 'dark', {
      leafCards: ['.video-card'],
      feedCards: ['.video-card'],
      feedCardTopTrimOverlay: true,
      feedHoverOverlay: true,
    });
    const noRadiusBefore = findBlock(noRadius, '.video-card::before');
    expect(noRadiusBefore).toContain('border-radius: 0 !important;');
    expect(noRadiusBefore).toContain('border-top-left-radius: inherit !important;');
    expect(noRadiusBefore).toContain('border-top-right-radius: inherit !important;');
    expect(noRadiusBefore).not.toContain('border-radius: inherit !important;');
    const relativeMatches =
      noRadius.match(/^\.video-card \{\n {2}position: relative;\n\}$/gm) ?? [];
    expect(relativeMatches).toHaveLength(1);

    // (e) `extractTopTrim` keeps bottom-anchored (`0 100%`) and tall (`> 28px`) 180deg pixel linear
    // gradients in host `baseGradients` rather than moving or clipping them on the top `::before` strip.
    const customTrim = compileMaterialCss(
      {
        cards: {
          gradients: [
            {
              kind: 'radial',
              shape: 'circle',
              at: '50% 0%',
              stops: [
                { color: 'white', at: '0px' },
                { color: 'transparent', at: '8px' },
              ],
              tile: { size: '18px 9px' },
            },
            {
              kind: 'linear',
              angle: 180,
              stops: [
                { color: 'accent', at: '0px' },
                { color: 'transparent', at: '6px' },
              ],
              tile: { size: '100% 6px', repeat: 'no-repeat', position: '0 100%' },
            },
            {
              kind: 'linear',
              angle: 180,
              stops: [
                { color: 'sun', at: '0px' },
                { color: 'transparent', at: '120px' },
              ],
            },
          ],
        },
      },
      palette,
      'dark',
      {
        leafCards: ['.video-card'],
        feedCards: ['.video-card'],
        feedCardTopTrimOverlay: true,
      },
    );
    const customBefore = findBlock(customTrim, '.video-card::before');
    const customHost = findBlock(customTrim, '.video-card {\n  background-image:');
    expect(customBefore).toContain('radial-gradient(circle at 50% 0%');
    expect(customBefore).not.toContain('120px');
    expect(customBefore).not.toContain('0 100%');
    expect(customHost).toContain('120px');
    expect(customHost).toContain('0 100%');
  });

  it('adapts feedHover inset shadows into clean bottom underlines for compact row layouts (feedHoverStyle: "row")', () => {
    const palette = resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'))!
      .palette!;
    const findBlock = (css: string, header: string) => {
      const start = css.indexOf(header);
      if (start === -1) return '';
      const end = css.indexOf('}', start);
      return css.slice(start, end + 1);
    };
    const rowSurfaces = {
      feedCards: ['tr.row'],
      feedHoverStyle: 'row' as const,
    };

    // Candy (`glaze`): single 2px accent underline instead of 3 stacked left stripes (3/6/9px).
    const glazeRow = findBlock(
      compileMaterialCss('glaze', palette, 'light', rowSurfaces),
      'tr.row:hover {',
    );
    expect(glazeRow).toContain(`inset 0 -2px 0 0 ${palette.accent}`);
    expect(glazeRow).not.toContain('inset 3px 0');
    expect(glazeRow).not.toContain('inset 6px 0');
    expect(glazeRow).not.toContain('inset 9px 0');
    expect(glazeRow).not.toContain('#ffffff');

    // Christmas (`snowcap`): 2px holly-red underline + warm bottom glow, zero 3px white overline.
    const snowcapRow = findBlock(
      compileMaterialCss('snowcap', palette, 'dark', rowSurfaces),
      'tr.row:hover {',
    );
    expect(snowcapRow).toContain(`inset 0 -2px 0 0 ${palette.accent}`);
    expect(snowcapRow).toContain('inset 0 -18px 20px -16px');
    expect(snowcapRow).not.toContain('inset 0 3px');
    expect(snowcapRow).not.toContain('inset 3px 0');

    // Forest (`dappled`): 2px sunlit yellow underline + bottom-oriented glow, zero yellow overline.
    const dappledRow = findBlock(
      compileMaterialCss('dappled', palette, 'dark', rowSurfaces),
      'tr.row:hover {',
    );
    expect(dappledRow).toContain('inset 0 -2px 0 0 ');
    expect(dappledRow).toContain('inset 0 -14px 18px -16px ');
    expect(dappledRow).not.toContain('inset 0 1px');
    expect(dappledRow).not.toContain('inset 3px 0');
    expect(dappledRow).not.toContain('inset 28px 0');

    // Remaining built-in hover materials also emit bottom underlines with zero top/left hard bars.
    for (const preset of ['caustic', 'moonlit', 'neon', 'prism'] as const) {
      const hoverBlock = findBlock(
        compileMaterialCss(preset, palette, 'dark', rowSurfaces),
        'tr.row:hover {',
      );
      expect(hoverBlock, preset).toContain('inset 0 -2px 0 0 ');
      expect(hoverBlock, preset).not.toMatch(/inset 0 [1-9]\d*px 0 0/);
      expect(hoverBlock, preset).not.toMatch(/inset [1-9]\d*px 0 0 0/);
    }

    // Default (`card`) mode preserves original card hover geometry untouched.
    const glazeCard = findBlock(
      compileMaterialCss('glaze', palette, 'light', { feedCards: ['article.card'] }),
      'article.card:hover {',
    );
    expect(glazeCard).toContain('inset 3px 0 0 0');
    expect(glazeCard).toContain('inset 6px 0 0 0');
    expect(glazeCard).toContain('inset 9px 0 0 0');

    // Custom material edge cases:
    // - right-edge-only bar converts to a bottom underline;
    // - non-blurred positive-spread shifted shadow is not mutated into a solid 14px bottom fill;
    // - top-edge soft glow (`y > 0, blur > 0`) with explicit `spread: 0` re-orients to a subtle
    //   bottom glow clamped to `spread <= -10` instead of a 14px slab.
    const customRow = findBlock(
      compileMaterialCss(
        {
          feedHover: {
            shadows: [
              { x: -3, y: 0, blur: 0, spread: 0, color: 'accent' },
              { x: 2, y: 0, blur: 0, spread: 1, color: 'alpha(accent, 0.2)' },
              { x: 0, y: 12, blur: 16, spread: 0, color: 'alpha(sun, 0.3)' },
            ],
          },
        },
        palette,
        'dark',
        rowSurfaces,
      ),
      'tr.row:hover {',
    );
    expect(customRow).toContain(`inset 0 -2px 0 0 ${palette.accent}`);
    expect(customRow).not.toContain('inset 0 -14px 0 0');
    expect(customRow).toContain('inset 2px 0 0 1px');
    expect(customRow).toContain('inset 0 -14px 16px -10px');
    expect(customRow).not.toContain('inset 0 12px 16px');

    // Link-list mode (`feedHoverStyle: 'link'`) underlines only hovered link targets without
    // painting inset box shadows across the enclosing row/div.
    const linkSurfaces = {
      feedCards: ['tr.row'],
      feedHoverStyle: 'link' as const,
      feedHoverLinks: ['.titleline > a'],
    };
    const glazeLinkCss = compileMaterialCss('glaze', palette, 'light', linkSurfaces);
    const glazeLinkBlock = findBlock(glazeLinkCss, '.titleline > a:hover {');
    expect(glazeLinkBlock).toContain('text-decoration-line: underline !important;');
    expect(glazeLinkBlock).toContain('text-decoration-style: solid !important;');
    expect(glazeLinkBlock).toContain(`text-decoration-color: ${palette.accent} !important;`);
    expect(glazeLinkBlock).toContain('text-decoration-thickness: 2px !important;');
    expect(glazeLinkBlock).toContain('text-underline-offset: 2px !important;');
    expect(glazeLinkCss).not.toContain('tr.row:hover');

    // Omitting `feedHoverLinks` falls back to `${feedCard} a:hover`, and materials with only a
    // glow shadow or border still resolve a themed underline color.
    const borderFallbackCss = compileMaterialCss(
      { feedHover: { border: 'accent' } },
      palette,
      'dark',
      { feedCards: ['tr.row'], feedHoverStyle: 'link' },
    );
    expect(findBlock(borderFallbackCss, 'tr.row a:hover {')).toContain(
      `text-decoration-color: ${palette.accent} !important;`,
    );
    const glowFallbackCss = compileMaterialCss(
      { feedHover: { shadows: [{ x: 0, y: 0, blur: 12, color: 'accent' }] } },
      palette,
      'dark',
      linkSurfaces,
    );
    expect(findBlock(glowFallbackCss, '.titleline > a:hover {')).toContain(
      `text-decoration-color: ${palette.accent} !important;`,
    );

    // Site contracts: HN uses link-level hover underlines; Gmail uses full-row bottom underlines.
    expect(hackernewsThemeMapping.surfaces?.feedHoverStyle).toBe('link');
    expect(hackernewsThemeMapping.surfaces?.feedHoverLinks).toEqual(['.titleline > a']);
    expect(gmailThemeMapping.surfaces?.feedHoverStyle).toBe('row');

    for (const [themeId, forbiddenRowShadow, expectedLinkColor] of [
      ['sweet-shop', 'inset 6px 0', '#d6246e'],
      ['christmas-eve', 'inset 0 3px', '#d92b3a'],
      ['rainforest-canopy', 'inset 0 1px', 'rgb(244 201 93 / 80%)'],
    ] as const) {
      const resolved = resolveTheme(
        applyLiveTheme(DEFAULT_THEME_DOCUMENT, LIVE_THEMES.find((v) => v.id === themeId)!),
      )!;
      const hnCss = compileHostThemeCss(resolved, hackernewsThemeMapping);
      const hnLinkHover = findBlock(hnCss, '.titleline > a:hover {');
      expect(hnLinkHover, `hn:${themeId}`).toContain('text-decoration-line: underline !important;');
      expect(hnLinkHover, `hn:${themeId}`).toContain(
        `text-decoration-color: ${expectedLinkColor} !important;`,
      );
      expect(hnCss, `hn:${themeId}`).not.toContain('tr.athing.submission:hover');

      const gmailHover = findBlock(
        compileHostThemeCss(resolved, gmailThemeMapping),
        'div[role="main"] tr[role="row"]:hover {',
      );
      expect(gmailHover, `gmail:${themeId}`).toContain('inset 0 -2px 0 0');
      expect(gmailHover, `gmail:${themeId}`).not.toContain(forbiddenRowShadow);
    }
  });

  it('prepends the @layer order anchor before host stylesheets and cleans it up on reset and dispose', () => {
    const env = createDomEnvironment();
    cleanups.push(() => env.dispose());

    const hostSheet = document.createElement('style');
    hostSheet.textContent = '@layer utilities { .x { color: #ffffff !important; } }';
    document.head.append(hostSheet);

    const controller = createThemeController(env, facebookThemeMapping, setUserThemeCss);
    cleanups.push(() => controller.dispose());

    const warmPaper = { palette: BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette };
    controller.apply(warmPaper);

    const layerAnchor = document.head.querySelector(`#${LAYER_ORDER_STYLE_ID}`);
    const userStyle = document.head.querySelector(`#${THEME_STYLE_ID}`);
    expect(layerAnchor).not.toBeNull();
    expect(document.head.firstElementChild).toBe(layerAnchor);
    expect(layerAnchor?.textContent).toBe(THEME_LAYER_ORDER);
    // Normal unlayered user CSS stays appended after host stylesheets.
    expect(
      hostSheet.compareDocumentPosition(userStyle!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    controller.apply(null);
    expect(document.head.querySelector(`#${LAYER_ORDER_STYLE_ID}`)).toBeNull();
    expect(document.head.querySelector(`#${THEME_STYLE_ID}`)).toBeNull();

    controller.apply(warmPaper);
    expect(document.head.querySelector(`#${LAYER_ORDER_STYLE_ID}`)).not.toBeNull();
    controller.dispose();
    expect(document.head.querySelector(`#${LAYER_ORDER_STYLE_ID}`)).toBeNull();
    expect(document.head.querySelector(`#${THEME_STYLE_ID}`)).toBeNull();
  });

  it('handles early-cache boot handoff and preserves ShadowRoot firstElementChild when no host style exists', async () => {
    writeEarlyThemeCss(
      'v2/test/handoff',
      `${THEME_LAYER_ORDER}\n@layer fs-mapping { html { color: #111 !important; } }`,
    );
    const hostSheet = document.createElement('style');
    hostSheet.textContent = '@layer utilities { .x { color: #fff !important; } }';
    document.head.append(hostSheet);

    applyEarlyThemeCss('v2/test/handoff', document);
    expect(document.head.firstElementChild?.id).toBe(LAYER_ORDER_STYLE_ID);
    clearEarlyThemeStyle(document);
    expect(document.head.querySelector(`#${LAYER_ORDER_STYLE_ID}`)).toBeNull();

    // Handoff: early cache injects before controller mounts; controller.apply(null) removes both.
    applyEarlyThemeCss('v2/test/handoff', document);
    const env = createDomEnvironment({ pierceShadow: true });
    cleanups.push(() => env.dispose());
    const controller = createThemeController(env, facebookThemeMapping, setUserThemeCss);
    cleanups.push(() => controller.dispose());
    controller.apply(null);
    expect(document.head.querySelector(`#${LAYER_ORDER_STYLE_ID}`)).toBeNull();
    expect(document.head.querySelector(`#${THEME_STYLE_ID}`)).toBeNull();

    // ShadowRoot without host <style> keeps its markup as firstElementChild; one with a host
    // <style> gets #feed_sanity_layer_order placed immediately before that host <style>.
    const warmPaper = { palette: BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette };
    controller.apply(warmPaper);
    const plainHost = document.createElement('div');
    const plainShadow = plainHost.attachShadow({ mode: 'open' });
    const contentDiv = document.createElement('div');
    plainShadow.append(contentDiv);
    document.body.append(plainHost);
    await vi.waitFor(() => expect(plainShadow.querySelector(`#${THEME_STYLE_ID}`)).not.toBeNull());
    expect(plainShadow.firstElementChild).toBe(contentDiv);
    expect(plainShadow.querySelector(`#${LAYER_ORDER_STYLE_ID}`)).toBeNull();

    const styledHost = document.createElement('div');
    const styledShadow = styledHost.attachShadow({ mode: 'open' });
    const shadowMarkup = document.createElement('div');
    const shadowHostStyle = document.createElement('style');
    shadowHostStyle.textContent = '@layer utilities { .y { color: #fff !important; } }';
    styledShadow.append(shadowMarkup, shadowHostStyle);
    document.body.append(styledHost);
    await vi.waitFor(() =>
      expect(styledShadow.querySelector(`#${LAYER_ORDER_STYLE_ID}`)).not.toBeNull(),
    );
    expect(styledShadow.firstElementChild).toBe(shadowMarkup);
    expect(styledShadow.querySelector(`#${LAYER_ORDER_STYLE_ID}`)?.nextElementSibling).toBe(
      shadowHostStyle,
    );
  });

  it('manages <meta name="darkreader-lock"> for palette themes across early cache, controller lifecycle, and teardown without touching host meta tags', async () => {
    const hostMeta = document.createElement('meta');
    hostMeta.name = 'darkreader-lock';
    document.head.append(hostMeta);

    // Font-only early cache CSS does NOT emit a darkreader-lock meta.
    writeEarlyThemeCss(
      'v2/test/font-only',
      `${THEME_LAYER_ORDER}\n@layer fs-mapping { html, body { font-family: Georgia, serif !important; } }`,
    );
    applyEarlyThemeCss('v2/test/font-only', document);
    expect(document.head.querySelector(`#${DARKREADER_LOCK_META_ID}`)).toBeNull();
    clearEarlyThemeStyle(document);
    expect(hostMeta.isConnected).toBe(true);

    // Palette early cache CSS injects #feed_sanity_darkreader_lock; clearEarlyThemeStyle removes only ours.
    writeEarlyThemeCss(
      'v2/test/palette-lock',
      `${THEME_LAYER_ORDER}\n@layer fs-mapping { :root { color-scheme: light !important; } }`,
    );
    applyEarlyThemeCss('v2/test/palette-lock', document);
    const earlyMeta = document.head.querySelector(`#${DARKREADER_LOCK_META_ID}`);
    expect(earlyMeta?.getAttribute('name')).toBe('darkreader-lock');
    expect(document.head.firstElementChild?.id).toBe(LAYER_ORDER_STYLE_ID);
    clearEarlyThemeStyle(document);
    expect(document.head.querySelector(`#${DARKREADER_LOCK_META_ID}`)).toBeNull();
    expect(hostMeta.isConnected).toBe(true);

    // Controller manages the lock meta on palette apply -> font-only -> palette -> Site Default -> dispose.
    const env = createDomEnvironment();
    cleanups.push(() => env.dispose());
    const controller = createThemeController(env, facebookThemeMapping, setUserThemeCss);
    cleanups.push(() => controller.dispose());
    const warmPaper = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette;

    controller.apply({ palette: warmPaper });
    expect(document.head.querySelector(`#${DARKREADER_LOCK_META_ID}`)).not.toBeNull();
    expect(document.head.firstElementChild?.id).toBe(LAYER_ORDER_STYLE_ID);

    controller.apply({ palette: null, fontFamily: 'Georgia, serif' });
    expect(document.head.querySelector(`#${DARKREADER_LOCK_META_ID}`)).toBeNull();
    expect(hostMeta.isConnected).toBe(true);

    controller.apply({ palette: warmPaper });
    expect(document.head.querySelector(`#${DARKREADER_LOCK_META_ID}`)).not.toBeNull();
    controller.apply(null);
    expect(document.head.querySelector(`#${DARKREADER_LOCK_META_ID}`)).toBeNull();

    controller.apply({ palette: warmPaper });
    expect(document.head.querySelector(`#${DARKREADER_LOCK_META_ID}`)).not.toBeNull();
    controller.dispose();
    expect(document.head.querySelector(`#${DARKREADER_LOCK_META_ID}`)).toBeNull();
    expect(hostMeta.isConnected).toBe(true);

    // Early-cache handoff: controller.apply(null) clears an early-injected lock meta,
    // while an old instance's dispose() after DOM replacement never deletes a newer instance's lock.
    applyEarlyThemeCss('v2/test/palette-lock', document);
    expect(document.head.querySelector(`#${DARKREADER_LOCK_META_ID}`)).not.toBeNull();
    const env2 = createDomEnvironment();
    cleanups.push(() => env2.dispose());
    const controller2 = createThemeController(env2, facebookThemeMapping, setUserThemeCss);
    cleanups.push(() => controller2.dispose());
    controller2.apply(null);
    expect(document.head.querySelector(`#${DARKREADER_LOCK_META_ID}`)).toBeNull();

    controller2.apply({ palette: warmPaper });
    const oldMeta = document.head.querySelector(`#${DARKREADER_LOCK_META_ID}`)!;
    oldMeta.remove();
    const replacementMeta = document.createElement('meta');
    replacementMeta.id = DARKREADER_LOCK_META_ID;
    replacementMeta.name = 'darkreader-lock';
    document.head.append(replacementMeta);
    controller2.dispose();
    expect(replacementMeta.isConnected).toBe(true);
    replacementMeta.remove();

    // Late host <style> added into a previously style-free ShadowRoot gets #feed_sanity_layer_order placed before it.
    const shadowEnv = createDomEnvironment({ pierceShadow: true });
    cleanups.push(() => shadowEnv.dispose());
    const shadowController = createThemeController(
      shadowEnv,
      facebookThemeMapping,
      setUserThemeCss,
    );
    cleanups.push(() => shadowController.dispose());
    shadowController.apply({ palette: warmPaper });
    const dynamicHost = document.createElement('div');
    const dynamicShadow = dynamicHost.attachShadow({ mode: 'open' });
    const dynamicBody = document.createElement('div');
    dynamicShadow.append(dynamicBody);
    document.body.append(dynamicHost);
    await vi.waitFor(() =>
      expect(dynamicShadow.querySelector(`#${THEME_STYLE_ID}`)).not.toBeNull(),
    );
    expect(dynamicShadow.querySelector(`#${LAYER_ORDER_STYLE_ID}`)).toBeNull();
    const lateStyle = document.createElement('style');
    lateStyle.textContent = '@layer utilities { .z { color: var(--x) !important; } }';
    dynamicShadow.append(lateStyle);
    await vi.waitFor(() =>
      expect(dynamicShadow.querySelector(`#${LAYER_ORDER_STYLE_ID}`)?.nextElementSibling).toBe(
        lateStyle,
      ),
    );
    expect(dynamicShadow.firstElementChild).toBe(dynamicBody);

    // document_start: <head> arriving before controller.apply() promotes early #feed_sanity_darkreader_lock
    // instead of removing it while early-cached palette CSS is still active.
    const docStartDoc = document.implementation.createHTMLDocument('');
    docStartDoc.head.remove();
    applyEarlyThemeCss('v2/test/palette-lock', docStartDoc);
    expect(docStartDoc.documentElement.querySelector(`#${DARKREADER_LOCK_META_ID}`)).not.toBeNull();
    const docStartEnv = createDomEnvironment({ doc: docStartDoc });
    cleanups.push(() => docStartEnv.dispose());
    const docStartController = createThemeController(
      docStartEnv,
      facebookThemeMapping,
      setUserThemeCss,
    );
    cleanups.push(() => docStartController.dispose());
    const lateHead = docStartDoc.createElement('head');
    docStartDoc.documentElement.prepend(lateHead);
    await vi.waitFor(() => expect(lateHead.querySelector(`#${THEME_STYLE_ID}`)).not.toBeNull());
    expect(lateHead.querySelector(`#${DARKREADER_LOCK_META_ID}`)).not.toBeNull();
    expect(lateHead.firstElementChild?.id).toBe(LAYER_ORDER_STYLE_ID);

    hostMeta.remove();
  });

  it('elevates nested popup surfaces via --fs-surface-bg and keeps active ARIA listbox options high-contrast across all presets', () => {
    const canopy = BUILTIN_THEMES.find((t) => t.id === 'rainforest-canopy')!.palette;
    const warmPaper = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette;

    const darkHostCss = compileHostThemeCss({ palette: canopy }, xThemeMapping);
    expect(darkHostCss).toContain(`--fs-surface-bg: ${canopy.surface};`);
    expect(darkHostCss).toContain(
      '[role="listbox"] > :not([role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"])',
    );
    expect(darkHostCss).toContain(`--fs-surface-bg: ${canopy.surfaceAlt};`);
    expect(darkHostCss).toContain(`--fs-surface-bg: ${hexWithAlpha(canopy.text, 0.13)};`);
    expect(darkHostCss).toContain(
      '[role="listbox"]:not([data-feed-sanity], [data-feed-sanity] *) [role="option"][aria-selected="true"]',
    );
    expect(darkHostCss).toContain('--fs-surface-bg: transparent;');
    expect(darkHostCss).toContain(
      `background-color: ${hexWithAlpha(mixHex(canopy.accent, canopy.text, 0.3), 0.2)} !important;`,
    );
    expect(darkHostCss).toContain(`box-shadow: inset 3px 0 0 ${canopy.accent} !important;`);

    const lightHostCss = compileHostThemeCss({ palette: warmPaper }, xThemeMapping);
    expect(lightHostCss).toContain(`--fs-surface-bg: ${hexWithAlpha(warmPaper.text, 0.08)};`);
    expect(lightHostCss).toContain(
      `background-color: ${hexWithAlpha(mixHex(warmPaper.accent, warmPaper.text, 0.3), 0.15)} !important;`,
    );

    // Shadow DOM must inherit `--fs-surface-bg` / `--fs-cutout-bg` from `:root` / ancestor
    // light-DOM popups rather than resetting them on `:host`.
    const shadowCss = compileShadowThemeCss({ palette: canopy }, xThemeMapping);
    expect(shadowCss).not.toContain(`--fs-surface-bg: ${canopy.surface};`);
    expect(shadowCss).not.toContain(`--fs-cutout-bg: ${canopy.background};`);
    expect(shadowCss).toContain(`--fs-surface-bg: ${canopy.surfaceAlt};`);
    expect(shadowCss).toContain(
      '[role="listbox"]:not([data-feed-sanity], [data-feed-sanity] *) [role="option"][aria-selected="true"]',
    );

    // Every built-in preset must maintain distinct selection contrast against its popup surface
    // while keeping primary text well above WCAG AA (>= 4.5:1) over the active option fill.
    for (const preset of BUILTIN_THEMES) {
      const p = preset.palette;
      const surf = parseCssColor(p.surface)!;
      const text = parseCssColor(p.text)!;
      const alpha = p.colorScheme === 'dark' ? 0.2 : 0.15;
      const tint = parseCssColor(hexWithAlpha(mixHex(p.accent, p.text, 0.3), alpha))!;
      const activeFill = compositeOver(tint, surf);
      expect(
        rgbaContrastRatio(activeFill, surf),
        `${preset.id} active option vs surface`,
      ).toBeGreaterThanOrEqual(1.25);
      expect(
        rgbaContrastRatio(text, activeFill),
        `${preset.id} text on active option`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps Facebook Messenger incoming message bubbles distinct from the chat card background on light and dark themes', () => {
    const midnight = BUILTIN_THEMES.find((t) => t.id === 'midnight-slate')!.palette;
    const warmPaper = BUILTIN_THEMES.find((t) => t.id === 'warm-paper')!.palette;
    const crispLight = {
      ...warmPaper,
      background: '#eff5f6',
      surface: '#ffffff',
      surfaceAlt: '#f6fafa',
      text: '#192829',
    };

    for (const palette of [midnight, warmPaper, crispLight]) {
      const css = compileHostThemeCss({ palette }, facebookThemeMapping);
      expect(css).toContain(`--messenger-card-background: ${palette.surface} !important;`);
      const bubbleHex =
        /--chat-incoming-message-bubble-background-color:\s*(#[0-9a-f]{6})\s*!important;/i.exec(
          css,
        )?.[1];
      const replyHex = /--messenger-reply-background:\s*(#[0-9a-f]{6})\s*!important;/i.exec(
        css,
      )?.[1];
      expect(bubbleHex).toBeDefined();
      expect(replyHex).toBe(bubbleHex);
      expect(bubbleHex).not.toBe(palette.surface);

      const surfRgba = parseCssColor(palette.surface)!;
      const bubbleRgba = parseCssColor(bubbleHex!)!;
      expect(Math.abs(rgbToOklch(surfRgba).L - rgbToOklch(bubbleRgba).L)).toBeGreaterThanOrEqual(
        MIN_INSET_SURFACE_DELTA_L,
      );
      expect(contrastRatio(palette.text, bubbleHex!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('maintains cross-layer polarity parity across Layer 1, Layer 2, and Layer 3 for all 4 (hostScheme × themeScheme) quadrants and late light-host confirmation', async () => {
    const warmPaper = findThemePreset('warm-paper')!.palette;
    const mocha = findThemePreset('catppuccin-mocha')!.palette;

    const createBox = (
      id: string,
      bg: string,
      fg: string,
      text: string,
      rect?: DOMRect,
    ): HTMLDivElement => {
      const el = document.createElement('div');
      el.id = id;
      el.style.backgroundColor = bg;
      el.style.color = fg;
      el.textContent = text;
      if (rect) {
        el.getBoundingClientRect = () => rect;
      }
      return el;
    };

    const withHealer = async (
      fn: (healer: ReturnType<typeof createThemeHealer>) => void | Promise<void>,
    ): Promise<void> => {
      const env = createDomEnvironment();
      const scope = new Scope();
      const healer = createThemeHealer(env, scope);
      try {
        await fn(healer);
      } finally {
        scope.dispose();
        env.dispose();
      }
    };

    const quadrants = [
      {
        hostScheme: 'light' as const,
        palette: warmPaper,
        l1RemapsDarkStage: false,
        l1RemapsLightCard: true,
        // Dark island stays untouched across Layers 1–3; inline `#fff` tints to Warm Paper canvas.
        l2DarkStageRole: null,
        l2LightCardRole: 'canvas',
        l3DarkStageLeaks: 0,
        l3LightCardLeaks: 0,
      },
      {
        hostScheme: 'dark' as const,
        palette: warmPaper,
        l1RemapsDarkStage: true,
        l1RemapsLightCard: false,
        l2DarkStageRole: 'surface',
        l2LightCardRole: null,
        l3DarkStageLeaks: 1,
        l3LightCardLeaks: 0,
      },
      {
        hostScheme: 'light' as const,
        palette: mocha,
        l1RemapsDarkStage: false,
        l1RemapsLightCard: true,
        l2DarkStageRole: null,
        l2LightCardRole: 'surface',
        l3DarkStageLeaks: 0,
        l3LightCardLeaks: 1,
      },
      {
        hostScheme: 'dark' as const,
        palette: mocha,
        l1RemapsDarkStage: true,
        l1RemapsLightCard: false,
        // Same-polarity inline `#000` canvas tinting matches Layer 1 (`palette.background`),
        // while stray non-CTA white cards are healed as opposite-polarity surface leaks.
        l2DarkStageRole: 'canvas',
        l2LightCardRole: 'surface',
        l3DarkStageLeaks: 0,
        l3LightCardLeaks: 1,
      },
    ] as const;

    for (const q of quadrants) {
      document.head.innerHTML = '';
      document.body.innerHTML = '';

      const hostStyle = document.createElement('style');
      hostStyle.textContent = `
        .dark-stage { background-color: rgb(0, 0, 0); color: rgb(255, 255, 255); }
        .light-card { background-color: rgb(255, 255, 255); color: rgb(15, 20, 25); }
      `;
      document.head.append(hostStyle);

      // Layer 1 (Adaptive CSSOM compiler)
      const l1Css = compileAdaptiveRootCss(document, q.palette, { hostScheme: q.hostScheme });
      expect(
        l1Css.includes('.dark-stage'),
        `L1 dark-stage (${q.hostScheme} host × ${q.palette.colorScheme} theme)`,
      ).toBe(q.l1RemapsDarkStage);
      expect(
        l1Css.includes('.light-card'),
        `L1 light-card (${q.hostScheme} host × ${q.palette.colorScheme} theme)`,
      ).toBe(q.l1RemapsLightCard);

      // Layer 3 (Appearance Audit on raw inline dark stage vs light card)
      const stage = createBox(
        'parity-dark-stage',
        'rgb(0, 0, 0)',
        'rgb(255, 255, 255)',
        'Video stage',
        new DOMRect(0, 0, 480, 640),
      );
      const card = createBox(
        'parity-light-card',
        'rgb(255, 255, 255)',
        'rgb(15, 20, 25)',
        'Feed card',
        new DOMRect(0, 660, 480, 120),
      );
      document.body.append(stage, card);

      const audit = auditThemeCoverage(document, q.palette, { hostScheme: q.hostScheme });
      const stageLeaks = audit.violations.filter(
        (v) => v.kind === 'polarity-leak' && v.selector.includes('parity-dark-stage'),
      ).length;
      const cardLeaks = audit.violations.filter(
        (v) => v.kind === 'polarity-leak' && v.selector.includes('parity-light-card'),
      ).length;
      expect(stageLeaks, `L3 dark-stage (${q.hostScheme} × ${q.palette.colorScheme})`).toBe(
        q.l3DarkStageLeaks,
      );
      expect(cardLeaks, `L3 light-card (${q.hostScheme} × ${q.palette.colorScheme})`).toBe(
        q.l3LightCardLeaks,
      );

      // Layer 2 (Real-time ThemeHealer — including delayed mutation heal pass)
      await withHealer(async (healer) => {
        healer.setPalette(q.palette, q.hostScheme);
        healer.healNow();
        expect(
          stage.getAttribute(HEAL_BG_ATTR),
          `L2 dark-stage (${q.hostScheme} × ${q.palette.colorScheme})`,
        ).toBe(q.l2DarkStageRole);
        expect(
          card.getAttribute(HEAL_BG_ATTR),
          `L2 light-card (${q.hostScheme} × ${q.palette.colorScheme})`,
        ).toBe(q.l2LightCardRole);

        // Specifically exercise the delayed mutation pass in light×light (the 120 ms flash bug).
        if (q.hostScheme === 'light' && q.palette.colorScheme === 'light') {
          const lateStage = createBox(
            'parity-late-dark-stage',
            'rgb(0, 0, 0)',
            'rgb(255, 255, 255)',
            'Late video',
          );
          const sentinel = createBox(
            'parity-late-sentinel',
            'rgb(255, 255, 255)',
            'rgb(250, 250, 250)',
            'Low contrast',
          );
          document.body.append(lateStage, sentinel);
          await vi.waitFor(() => {
            expect(sentinel.getAttribute(HEAL_FG_ATTR)).toBe('text');
          });
          expect(lateStage.hasAttribute(HEAL_BG_ATTR)).toBe(false);
        }
      });
    }

    // Late async host polarity confirmation (`undefined` -> `'light'`): Layer 3 flags raw
    // unconfirmed dark stages and drops leaks to zero once light host polarity confirms,
    // matching Layer 2 clearing its premature heal.
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    const asyncStage = createBox(
      'parity-async-dark-stage',
      'rgb(0, 0, 0)',
      'rgb(255, 255, 255)',
      'Stage',
      new DOMRect(0, 0, 480, 640),
    );
    document.body.append(asyncStage);

    expect(auditThemeCoverage(document, warmPaper).summary.polarityLeak).toBe(1);
    expect(
      auditThemeCoverage(document, warmPaper, { hostScheme: 'light' }).summary.polarityLeak,
    ).toBe(0);

    await withHealer((healer) => {
      healer.setPalette(warmPaper, undefined);
      healer.healNow();
      expect(asyncStage.getAttribute(HEAL_BG_ATTR)).toBe('surface');

      healer.setPalette(warmPaper, 'light');
      healer.healNow();
      expect(asyncStage.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    });
  });
});
