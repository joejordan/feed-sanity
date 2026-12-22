import { cleanup, fireEvent, render, screen, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompiledGlslError, ThemeController, ThemeDocumentV1 } from '../../core/theming';
import { createDomEnvironment } from '../../core/dom-env';
import { Options } from '../../core/options';
import { SavedData } from '../../core/saved';
import { inMemoryStore } from '../../core/testing';
import { CLICK_FX_OWN_VALUE, LIVE_THEMES } from '../../core/theme-effects';
import { WORKBENCH_TEMPLATES } from '../../core/theme-engine/workbench-templates';
import {
  applyLiveTheme,
  applyThemePreset,
  createThemeLibrary,
  DEFAULT_THEME_DOCUMENT,
  flipThemeColorScheme,
  isCustomImportedDocument,
  MAX_THEME_FILE_BYTES,
  readEarlyThemeCss,
  resolveTheme,
  serializeThemeSpec,
  THEME_FILE_FORMAT,
  THEME_FONT_STACKS,
  updateThemePalette,
  updateThemeTypography,
  writeEarlyThemeCss,
} from '../../core/theming';
import { facebookThemeMapping } from '../../sites/facebook/theme-mapping';
import { setUserThemeCss } from '../mount';
import { OptionsDialog } from '../options-dialog/options-dialog';
import { appearancePanel, readThemeDocument, THEME_DATA_KEY } from './appearance-panel';
import { initSiteTheme } from './index';

afterEach(() => {
  cleanup();
  setUserThemeCss('');
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

function makeController(): ThemeController & {
  readonly applyMock: ReturnType<typeof vi.fn>;
  readonly previewMock: ReturnType<typeof vi.fn>;
  readonly clearPreviewMock: ReturnType<typeof vi.fn>;
  readonly setEffectsModeMock: ReturnType<typeof vi.fn>;
  readonly emitGlslError: (err: CompiledGlslError) => void;
} {
  const applyMock = vi.fn();
  const previewMock = vi.fn();
  const clearPreviewMock = vi.fn();
  const setEffectsModeMock = vi.fn();
  const glslListeners = new Set<(err: CompiledGlslError) => void>();
  return {
    apply: applyMock,
    preview: previewMock,
    clearPreview: clearPreviewMock,
    setEffectsMode: setEffectsModeMock,
    onGlslError: (listener) => {
      glslListeners.add(listener);
      return () => glslListeners.delete(listener);
    },
    current: () => null,
    dispose: vi.fn(),
    applyMock,
    previewMock,
    clearPreviewMock,
    setEffectsModeMock,
    emitGlslError: (err) => {
      for (const listener of glslListeners) {
        listener(err);
      }
    },
  };
}

describe('appearancePanel & initSiteTheme', () => {
  it('reads corrupt or non-v1 saved theme values safely', () => {
    expect(readThemeDocument(null)).toEqual(DEFAULT_THEME_DOCUMENT);
    expect(readThemeDocument('invalid')).toEqual(DEFAULT_THEME_DOCUMENT);
    expect(readThemeDocument({ preset: 42, accent: '#123456', font: null })).toEqual(
      DEFAULT_THEME_DOCUMENT,
    );
  });

  it('applies presets instantly with live preview, clears preview on close, validates hex inline, and saves', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    options.register({
      sample_opt: {
        section: 'Filtering',
        title: 'Sample option',
        description: 'Sample',
        default: false,
      },
    });
    await options.load();

    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);
    const onClose = vi.fn();

    const { unmount } = render(
      <OptionsDialog options={options} panels={[panel]} onClose={onClose} />,
    );

    // Switching to Appearance without editing must NOT trigger preview (so cross-tab sync stays live).
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    expect(controller.previewMock).not.toHaveBeenCalled();

    // Selecting a preset previews and saves it immediately.
    await userEvent.click(screen.getByRole('button', { name: /Catppuccin Mocha/i }));
    expect(controller.previewMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        palette: expect.objectContaining({ background: '#1e1e2e', accent: '#cba6f7' }),
      }),
    );
    await vi.waitFor(() => expect(saved.get().id).toBe('catppuccin-mocha'));

    // Inline hex validation catches malformed hex strings without writing corrupt colors to storage.
    await userEvent.click(screen.getByRole('button', { name: /Customize colors/i }));
    const accentInput = screen.getByRole<HTMLInputElement>('textbox', { name: 'Accent' });
    await userEvent.clear(accentInput);
    await userEvent.type(accentInput, 'purple');
    expect(screen.getByRole('alert').textContent).toMatch(/hex color/i);
    expect(saved.get().palette?.accent).toBe('#cba6f7');

    // Entering a valid hex clears the alert and saves immediately.
    await userEvent.clear(accentInput);
    await userEvent.type(accentInput, '#38bdf8');
    expect(screen.queryByRole('alert')).toBeNull();
    await vi.waitFor(() => expect(saved.get().palette?.accent).toBe('#38bdf8'));

    // Switching to another tab inside the open dialog keeps the saved theme intact.
    await userEvent.click(screen.getByRole('button', { name: 'Filtering' }));
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    await userEvent.click(screen.getByRole('button', { name: /^Site Default/i }));
    expect(controller.previewMock).toHaveBeenLastCalledWith(null);
    await vi.waitFor(() => expect(saved.get().id).toBe('default'));

    // Closing the dialog invokes `panel.onClose` to clear preview cleanly.
    controller.clearPreviewMock.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(controller.clearPreviewMock).toHaveBeenCalledTimes(1);
    unmount();
    expect(controller.clearPreviewMock).toHaveBeenCalledTimes(1);

    // Save persists ThemeDocumentV1, applies the resolved theme + font, and clears preview state.
    controller.clearPreviewMock.mockClear();
    const nextDoc: ThemeDocumentV1 = updateThemeTypography(
      applyThemePreset(DEFAULT_THEME_DOCUMENT, 'nord-frost'),
      'serif',
    );
    await panel.save(nextDoc);
    expect(saved.get()).toEqual(nextDoc);
    expect(controller.applyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        palette: expect.objectContaining({ background: '#2e3440' }),
        fontFamily: THEME_FONT_STACKS.serif,
      }),
    );
    expect(controller.clearPreviewMock).toHaveBeenCalledTimes(1);
  });

  it('hydrates stored theme in initSiteTheme, reacts to cross-tab storage updates, and unsubscribes on dispose', async () => {
    const store = inMemoryStore({
      'acct/theme': applyThemePreset(DEFAULT_THEME_DOCUMENT, 'midnight-slate'),
    });
    const data = new SavedData(store, 'acct');
    const env = createDomEnvironment();
    const runtime = initSiteTheme(env, data, facebookThemeMapping);

    try {
      await vi.waitFor(() =>
        expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#0b0f17'),
      );

      // External storage update (e.g., QuickPopup toolbar toggle or another tab) clears any
      // lingering in-page preview and switches the theme live immediately.
      runtime.controller.preview(
        resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'nord-frost')),
      );
      expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#2e3440');
      await store.set('acct/theme', applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper'));
      await vi.waitFor(() =>
        expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#f4efe6'),
      );

      // Disposing clears injected styles and stops reacting to later storage updates.
      runtime.dispose();
      expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();

      await store.set('acct/theme', applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'));
      expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();
    } finally {
      runtime.dispose();
      env.dispose();
    }
  });

  it('respects active: false on load and save, and clears both applied and previewed styles on setActive(false)', async () => {
    const store = inMemoryStore({
      'acct/theme': applyThemePreset(DEFAULT_THEME_DOCUMENT, 'midnight-slate'),
    });
    const data = new SavedData(store, 'acct');
    const env = createDomEnvironment();
    const runtime = initSiteTheme(env, data, facebookThemeMapping, { active: false });

    try {
      await runtime.panel.ready;
      // Starting inactive injects no theme CSS.
      expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();

      // Saving a new theme while inactive persists it without injecting CSS onto the disabled site.
      await runtime.panel.save(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper'));
      expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();

      // Activating applies the saved theme immediately.
      runtime.setActive(true);
      expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#f4efe6');

      // Deactivating clears both live preview and applied theme without losing saved config.
      runtime.controller.preview(
        resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'nord-frost')),
      );
      expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#2e3440');
      runtime.setActive(false);
      expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();

      // Re-activating restores the saved Warm Paper theme cleanly (not the cleared Nord preview).
      runtime.setActive(true);
      expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#f4efe6');
    } finally {
      runtime.dispose();
      env.dispose();
    }
  });

  it('warns inline on low WCAG AA contrast and fixes text color in one click', async () => {
    const store = inMemoryStore({
      'test/theme': updateThemePalette(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper'), {
        background: '#ffffff',
        surface: '#f8fafc',
        text: '#dddddd',
      }),
    });
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    expect(screen.getByText(/Low text contrast/)).toBeTruthy();
    // Typing shorthand low-contrast hex `#ddd` keeps the draft editable, and clicking
    // "Fix contrast" clears the stale draft so both textbox and picker show `#111111`.
    const textInput = screen.getByRole<HTMLInputElement>('textbox', { name: 'Primary text' });
    await userEvent.clear(textInput);
    await userEvent.type(textInput, '#ddd');
    expect(textInput.value).toBe('#ddd');
    await userEvent.click(screen.getByRole('button', { name: 'Fix contrast' }));
    expect(screen.queryByText(/Low text contrast/)).toBeNull();
    expect(textInput.value).toBe('#111111');

    // On a custom theme (`!activePreset`, created by editing a color from Site Default),
    // clearing a hex input stays blank so the user can type a replacement color cleanly.
    await userEvent.click(screen.getByRole('button', { name: /^Site Default/i }));
    const accentInput = screen.getByRole<HTMLInputElement>('textbox', { name: 'Accent' });
    await userEvent.type(accentInput, '#22c55e');
    await vi.waitFor(() => expect(saved.get().id).toBe('custom'));
    await userEvent.clear(accentInput);
    expect(accentInput.value).toBe('');
    await userEvent.type(accentInput, '#f97316');
    await vi.waitFor(() => expect(saved.get().palette?.accent).toBe('#f97316'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('runs theme audit and auto-heal from the Appearance panel and clears stale results on edit', async () => {
    const store = inMemoryStore({
      'test/theme': applyThemePreset(DEFAULT_THEME_DOCUMENT, 'midnight-slate'),
    });
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;

    const auditMock = vi
      .fn()
      .mockReturnValueOnce({
        score: 80,
        totalChecked: 10,
        summary: { contrast: 1, polarityLeak: 1, layoutShift: 0, headerOcclusion: 0 },
        violations: [
          {
            kind: 'polarity-leak' as const,
            selector: 'div.popup',
            detail: 'Light background on dark theme',
          },
          {
            kind: 'contrast' as const,
            selector: 'div.popup',
            detail: 'Contrast 1.9:1 < 4.5:1',
          },
        ],
      })
      .mockReturnValueOnce({
        score: 100,
        totalChecked: 10,
        summary: { contrast: 0, polarityLeak: 0, layoutShift: 0, headerOcclusion: 0 },
        violations: [],
      });
    const healNowMock = vi.fn().mockReturnValue(2);
    const controller: ThemeController = {
      ...makeController(),
      audit: auditMock,
      healNow: healNowMock,
    };
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    await userEvent.click(screen.getByRole('button', { name: /Theme health & layout check/i }));

    await userEvent.click(screen.getByRole('button', { name: 'Audit page' }));
    expect(auditMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/80% coverage/)).toBeTruthy();
    expect(screen.getAllByText(/div\.popup/).length).toBeGreaterThan(0);
    const healButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Auto-heal now' });
    expect(healButton.disabled).toBe(false);

    await userEvent.click(healButton);
    expect(healNowMock).toHaveBeenCalledTimes(1);
    expect(auditMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/100% coverage/)).toBeTruthy();
    expect(screen.getByText(/Fixed 2 elements on this page \(80% → 100%\)/)).toBeTruthy();
    // Once 0 contrast/surface issues remain, Auto-heal now disables until another issue is found.
    expect(healButton.disabled).toBe(true);

    // Editing the theme clears stale audit output immediately and re-enables Auto-heal now.
    await userEvent.click(screen.getByRole('button', { name: /Nord/i }));
    expect(screen.queryByText(/100% coverage/)).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Auto-heal now' }).disabled).toBe(
      false,
    );
  });

  it('reports remaining issues accurately when Auto-heal now returns 0 with unresolved contrast violations', async () => {
    const store = inMemoryStore({
      'test/theme': applyThemePreset(DEFAULT_THEME_DOCUMENT, 'midnight-slate'),
    });
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;

    const controller: ThemeController = {
      ...makeController(),
      audit: vi.fn().mockReturnValue({
        score: 90,
        totalChecked: 10,
        summary: { contrast: 1, polarityLeak: 0, layoutShift: 0, headerOcclusion: 0 },
        violations: [
          { kind: 'contrast', selector: 'span.custom', detail: 'Contrast 2.1:1 < 4.5:1' },
        ],
      }),
      healNow: vi.fn().mockReturnValue(0),
    };
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    await userEvent.click(screen.getByRole('button', { name: /Theme health & layout check/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Auto-heal now' }));

    expect(screen.getByText(/1 remaining contrast\/surface issue needs/)).toBeTruthy();
    expect(screen.queryByText(/no unhealed contrast or surface issues found/)).toBeNull();
  });

  it('applies Studio Vibes (Phosphor Rain, Miami Coast), exposes Digital Rain tuners, and resets effects cleanly', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    // Live Themes card (formerly Studio Vibes) renders cleanly without redundant preview badges.
    expect(screen.getByRole('heading', { name: 'Live Themes' })).toBeTruthy();
    expect(screen.queryByText(/Studio Vibes/i)).toBeNull();
    expect(screen.queryByText(/Live preview/i)).toBeNull();

    // One-click Phosphor Rain live theme applies Hacker Terminal + Digital Rain + Glass + Glyphs.
    await userEvent.click(screen.getByRole('button', { name: /Phosphor Rain/i }));
    await vi.waitFor(() => {
      expect(screen.getByText('Phosphor Rain theme applied')).toBeTruthy();
      expect(saved.get().id).toBe('phosphor-rain');
      expect(saved.get().typography?.preset).toBe('mono');
      expect(saved.get().effects?.backdrop?.id).toBe('digital-rain');
      expect(saved.get().effects?.backdrop?.params?.intro).toBe('rain-in');
      expect(saved.get().effects?.surface?.finish).toBe('glass');
      expect(saved.get().effects?.click?.id).toBe('matrix-burst');
    });

    // Digital Rain tuner controls (including Rain intro & Custom glyphs) appear automatically and save live.
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Glyph charset' }), 'hex');
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.charset).toBe('hex'));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Rain intro' }), 'filled');
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.intro).toBe('filled'));
    const glyphsInput = screen.getByRole<HTMLInputElement>('textbox', {
      name: 'Custom rain glyphs',
    });
    await userEvent.type(glyphsInput, '❄ ❅');
    expect(glyphsInput.value).toBe('❄ ❅');
    await userEvent.tab();
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.customGlyphs).toBe('❄ ❅'));

    // Switching to a static Color Theme clears active Studio effects AND resets vibe-owned mono font.
    await userEvent.click(screen.getByRole('button', { name: /Warm Paper/i }));
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('warm-paper');
      expect(saved.get().effects).toBeUndefined();
      expect(saved.get().typography).toBeUndefined();
    });

    // Switching to Miami Coast vibe activates Sunset Horizon + Gradient + Sparks.
    await userEvent.click(screen.getByRole('button', { name: /Miami Coast/i }));
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('miami-coast');
      expect(saved.get().effects?.backdrop?.id).toBe('sunset-horizon');
      expect(saved.get().effects?.surface?.finish).toBe('gradient');
      expect(saved.get().effects?.click?.id).toBe('spark');
    });

    // Reset effects clears all studio effects while keeping the color palette intact.
    await userEvent.click(screen.getByRole('button', { name: 'Reset effects' }));
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('miami-sunset');
      expect(saved.get().effects).toBeUndefined();
    });
  });

  it('applies the Velvet Silk vibe and lets the Silk backdrop be picked on its own', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    const velvet = screen.getByRole('button', { name: /Velvet Silk/i });
    await userEvent.click(velvet);
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('velvet-silk');
      expect(saved.get().effects?.backdrop?.id).toBe('silk');
      expect(saved.get().effects?.surface?.finish).toBe('glass');
      expect(saved.get().effects?.click?.id).toBe('ripple');
    });
    expect(velvet.getAttribute('aria-pressed')).toBe('true');

    // Silk is also a standalone background chip: switch away, then back.
    await userEvent.click(screen.getByRole('button', { name: /^Aurora/ }));
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.id).toBe('aurora'));
    const silkChip = screen.getByRole('button', { name: /^Silk/ });
    await userEvent.click(silkChip);
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.id).toBe('silk'));
    expect(silkChip.getAttribute('aria-pressed')).toBe('true');

    // The click-effects copy promises calm, interactive-only feedback.
    expect(screen.getByText(/Selecting text stays quiet/)).toBeTruthy();

    // Dragging a Studio slider live-previews immediately without writing mid-drag (even if paused >250ms),
    // commits once when released anywhere on the window (even outside the slider hitbox), and ignores trailing blur.
    const setSpy = vi.spyOn(saved, 'set');
    controller.previewMock.mockClear();
    const speedSlider = screen.getByRole<HTMLInputElement>('slider', { name: 'Motion speed' });
    fireEvent.pointerDown(speedSlider);
    fireEvent.input(speedSlider, { target: { value: '1.4' } });
    fireEvent.input(speedSlider, { target: { value: '1.65' } });
    expect(controller.previewMock).toHaveBeenCalledTimes(2);
    await new Promise((resolve) => setTimeout(resolve, 290));
    expect(setSpy).not.toHaveBeenCalled();

    globalThis.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    fireEvent.blur(speedSlider);
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.speed).toBe(1.65));
    expect(setSpy).toHaveBeenCalledTimes(1);

    // Non-pointer (keyboard) input commits automatically after the 250ms fallback debounce.
    fireEvent.input(speedSlider, { target: { value: '1.25' } });
    expect(setSpy).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.speed).toBe(1.25));
    expect(setSpy).toHaveBeenCalledTimes(2);
    setSpy.mockRestore();
  });

  it('embeds the custom stylesheet field inside the Custom CSS disclosure at the bottom of Appearance instead of a top-level card', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    options.register({
      custom_stylesheet_url: {
        section: 'Appearance',
        group: 'External Stylesheet',
        title: 'Custom stylesheet URL',
        description: 'Loads a stylesheet from a web address.',
        default: '',
        hiddenInList: true,
      },
    });
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller: ThemeController = {
      ...makeController(),
      audit: vi.fn().mockReturnValue(null),
    };
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);

    // Not rendered as a standalone top-level card above the Appearance panel.
    expect(screen.queryByText('External Stylesheet')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Custom stylesheet URL' })).toBeNull();

    // Custom CSS disclosure is the final disclosure at the bottom of Appearance.
    const disclosures = screen.getAllByRole('button', { name: /Customize colors|Custom CSS/i });
    expect(disclosures.at(-1)?.textContent).toContain('Custom CSS');

    // Expand Custom CSS and save a custom stylesheet URL.
    await userEvent.click(screen.getByRole('button', { name: /Custom CSS/i }));
    const urlInput = screen.getByRole<HTMLInputElement>('textbox', {
      name: 'Custom stylesheet URL',
    });
    await userEvent.type(urlInput, 'https://example.com/theme.css');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await vi.waitFor(() =>
      expect(options.get('custom_stylesheet_url')).toBe('https://example.com/theme.css'),
    );
    expect(screen.getByRole('button', { name: /Custom CSS/i }).textContent).toContain('Active');

    // Clearing resets the saved URL cleanly.
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await vi.waitFor(() => expect(options.get('custom_stylesheet_url')).toBe(''));
  });

  it('syncs earlyCacheSiteId with the saved theme without leaking an active preview into sessionStorage', async () => {
    const siteId = 'test-early-cache-preview';
    writeEarlyThemeCss(siteId, '');
    const env = createDomEnvironment({ doc: document });
    const store = inMemoryStore();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;

    const runtime = initSiteTheme(env, data, facebookThemeMapping, { earlyCacheKey: siteId });
    try {
      // Save Catppuccin Mocha while previewing Site Default (`null`): sessionStorage must
      // cache Catppuccin Mocha (`#1e1e2e`), NOT the null preview (`""`).
      runtime.controller.preview(null);
      await saved.set(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'));
      await vi.waitFor(() => expect(readEarlyThemeCss(siteId)).toContain('#1e1e2e'));

      // Save Midnight Slate while previewing Warm Paper: sessionStorage must cache Midnight (`#0b0f17`).
      const warmPaper = resolveTheme(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper'));
      runtime.controller.preview(warmPaper);
      await saved.set(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'midnight-slate'));
      await vi.waitFor(() => expect(readEarlyThemeCss(siteId)).toContain('#0b0f17'));
      expect(readEarlyThemeCss(siteId)).not.toContain('#f4efe6');
    } finally {
      runtime.dispose();
      env.dispose();
      writeEarlyThemeCss(siteId, '');
    }
  });

  it('previews, validates, fixes contrast, gates custom CSS opt-in, and applies imported .fstheme.json files', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    await userEvent.click(screen.getByRole('button', { name: /Import \/ Export theme/i }));

    const sampleTheme = JSON.stringify({
      format: THEME_FILE_FORMAT,
      schemaVersion: 1,
      id: 'ocean-pulse',
      meta: { name: 'Ocean Pulse', author: 'Joe', description: 'Deep sea palette with glass' },
      palette: {
        colorScheme: 'light',
        background: '#ffffff',
        surface: '#f8fafc',
        text: '#d4d4d4',
        accent: '#0284c7',
      },
      effects: {
        backdrop: { id: 'aurora', intensity: 0.6 },
        surface: { finish: 'glass', glassStrength: 0.4 },
      },
      customCss: '.custom-rule { letter-spacing: 0.01em; }',
    });

    const pasteArea = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Paste theme JSON',
    });
    await userEvent.click(pasteArea);
    await userEvent.paste(sampleTheme);
    await userEvent.click(screen.getByRole('button', { name: 'Preview import' }));

    // Preview shows metadata, trust badge, low-contrast warning, and unchecked custom CSS opt-in.
    expect(screen.getByText('Ocean Pulse')).toBeTruthy();
    expect(screen.getByText('Includes custom CSS')).toBeTruthy();
    expect(screen.getByText(/by Joe/)).toBeTruthy();
    expect(screen.getByText(/Low text contrast/)).toBeTruthy();
    const cssCheckbox = screen.getByRole<HTMLInputElement>('checkbox', {
      name: /Include custom CSS/i,
    });
    expect(cssCheckbox.checked).toBe(false);

    // One-click Fix contrast repairs the preview document before applying.
    await userEvent.click(screen.getByRole('button', { name: 'Fix contrast' }));
    expect(screen.queryByText(/Low text contrast/)).toBeNull();

    // Apply without checking custom CSS: palette + effects apply, custom CSS stays excluded.
    await userEvent.click(screen.getByRole('button', { name: 'Apply imported theme' }));
    await vi.waitFor(() => {
      expect(saved.get().meta.name).toBe('Ocean Pulse');
      expect(saved.get().palette?.text).toBe('#111111');
      expect(saved.get().effects?.backdrop?.id).toBe('aurora');
      expect(saved.get().customCss).toBeUndefined();
    });

    // No redundant top-level "Imported" banner appears above Appearance; Reset to site default still clears cleanly.
    expect(screen.queryByRole('region', { name: 'Active imported theme' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Reset to site default' }));
    await vi.waitFor(() => {
      expect(isCustomImportedDocument(saved.get())).toBe(false);
      expect(saved.get().id).toBe('default');
    });
  });

  it('imports themes by HTTPS URL with strict validation, source host badge, and fetch error handling', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();

    const remoteThemeJson = JSON.stringify({
      format: THEME_FILE_FORMAT,
      schemaVersion: 1,
      id: 'moon-lagoon',
      meta: { name: 'Moon Lagoon', author: 'Marina' },
      palette: {
        colorScheme: 'dark',
        background: '#06101c',
        surface: '#0d1e30',
        text: '#e8f4fb',
        accent: '#45d8ff',
      },
      customCss: '.feed-card { border-radius: 12px; }',
    });

    const fetchThemeUrl = vi.fn(async (url: string) => {
      if (url.includes('fail.fstheme.json')) {
        return { ok: false as const, error: 'Server returned HTTP 404.' };
      }
      return { ok: true as const, text: remoteThemeJson, finalUrl: url };
    });

    const panel = appearancePanel(
      saved,
      controller,
      (next) => controller.apply(resolveTheme(next)),
      undefined,
      undefined,
      fetchThemeUrl,
    );

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    await userEvent.click(screen.getByRole('button', { name: /Import \/ Export theme/i }));

    const urlInput = screen.getByRole<HTMLInputElement>('textbox', { name: 'Theme URL' });
    const fetchBtn = screen.getByRole('button', { name: 'Fetch' });

    // Non-HTTPS URL is rejected locally without invoking the network fetcher.
    await userEvent.type(urlInput, 'http://example.com/theme.fstheme.json');
    await userEvent.click(fetchBtn);
    expect(screen.getByRole('alert').textContent).toContain('https://');
    expect(fetchThemeUrl).not.toHaveBeenCalled();

    // Private/loopback URL is rejected locally without invoking the network fetcher.
    await userEvent.clear(urlInput);
    await userEvent.type(urlInput, 'https://127.0.0.1/theme.fstheme.json');
    await userEvent.click(fetchBtn);
    expect(screen.getByRole('alert').textContent).toContain('not allowed');
    expect(fetchThemeUrl).not.toHaveBeenCalled();

    // Remote HTTP failure surfaces cleanly in the alert box.
    await userEvent.clear(urlInput);
    await userEvent.type(urlInput, 'https://themes.example.com/fail.fstheme.json');
    await userEvent.click(fetchBtn);
    await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toContain('HTTP 404'));

    // Valid public HTTPS URL fetches, previews with source host badge, keeps custom CSS opt-in unchecked, and applies.
    await userEvent.clear(urlInput);
    await userEvent.type(urlInput, 'https://themes.example.com/moon-lagoon.fstheme.json');
    await userEvent.click(fetchBtn);
    await vi.waitFor(() => expect(screen.getByText('Moon Lagoon')).toBeTruthy());
    expect(screen.getByText('From themes.example.com')).toBeTruthy();
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: /Include custom CSS/i }).checked,
    ).toBe(false);

    await userEvent.click(screen.getByRole('button', { name: 'Apply imported theme' }));
    await vi.waitFor(() => {
      expect(saved.get().meta.name).toBe('Moon Lagoon');
      expect(saved.get().customCss).toBeUndefined();
    });
    expect(screen.queryByRole('region', { name: 'Active imported theme' })).toBeNull();

    // Editing the URL mid-fetch cancels the in-flight state and ignores stale responses.
    let resolveStale!: (value: { ok: true; text: string; finalUrl: string }) => void;
    fetchThemeUrl.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    await userEvent.type(urlInput, 'https://themes.example.com/slow.fstheme.json');
    await userEvent.click(fetchBtn);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Fetching…' }).disabled).toBe(
      true,
    );
    await userEvent.type(urlInput, 'x');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Fetch' }).disabled).toBe(false);
    resolveStale({
      ok: true,
      text: remoteThemeJson,
      finalUrl: 'https://themes.example.com/slow.fstheme.json',
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('region', { name: 'Theme import preview' })).toBeNull();
  });

  it('supports custom CSS opt-in with preserved warnings, invalid/oversized file errors, Export, Copy JSON, and clearing imported font', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    await userEvent.click(screen.getByRole('button', { name: /Import \/ Export theme/i }));

    // Invalid JSON shows role="alert" and hides Apply button.
    const pasteArea = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Paste theme JSON',
    });
    await userEvent.click(pasteArea);
    await userEvent.paste('{broken');
    await userEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    expect(screen.getByRole('alert').textContent).toContain('Invalid JSON syntax');
    expect(screen.queryByRole('button', { name: 'Apply imported theme' })).toBeNull();

    // Oversized file is rejected before reading.
    const fileInput = screen.getByLabelText<HTMLInputElement>('Import theme file');
    const hugeFile = new File(['x'.repeat(MAX_THEME_FILE_BYTES + 1)], 'huge.fstheme.json', {
      type: 'application/json',
    });
    await userEvent.upload(fileInput, hugeFile);
    expect(screen.getByRole('alert').textContent).toContain('64 KB limit');

    // Valid file upload with BOTH low contrast + stripped @import + customStack.
    const fileJson = JSON.stringify({
      format: THEME_FILE_FORMAT,
      schemaVersion: 1,
      id: 'imported-studio',
      meta: { name: 'Imported Studio' },
      palette: {
        colorScheme: 'light',
        background: '#ffffff',
        surface: '#f8fafc',
        text: '#d4d4d4',
        accent: '#0284c7',
      },
      typography: { customStack: '"IBM Plex Sans", sans-serif' },
      customCss: '@import url("https://evil.example/x.css"); .keep { border-radius: 8px; }',
    });
    const validFile = new File([fileJson], 'imported-studio.fstheme.json', {
      type: 'application/json',
    });
    await userEvent.upload(fileInput, validFile);

    await vi.waitFor(() => expect(screen.getByText('Imported Studio')).toBeTruthy());
    expect(screen.getByText(/Stripped 1 external\/unsafe CSS/)).toBeTruthy();

    // Fix contrast removes the contrast warning while keeping the stripped-CSS warning visible.
    await userEvent.click(screen.getByRole('button', { name: 'Fix contrast' }));
    expect(screen.queryByText(/Low text contrast/)).toBeNull();
    expect(screen.getByText(/Stripped 1 external\/unsafe CSS/)).toBeTruthy();

    // Opt-in custom CSS and apply.
    await userEvent.click(screen.getByRole('checkbox', { name: /Include custom CSS/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Apply imported theme' }));
    await vi.waitFor(() => {
      expect(saved.get().meta.name).toBe('Imported Studio');
      expect(saved.get().customCss).toContain('.keep { border-radius: 8px; }');
      expect(saved.get().customCss).not.toContain('evil.example');
    });

    // Typography dropdown displays custom font stack mode and lets the user revert cleanly to Site default.
    const fontSelect = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Typography' });
    expect(fontSelect.value).toBe('__custom__');
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Custom font stack' }).value).toBe(
      '"IBM Plex Sans", sans-serif',
    );
    await userEvent.selectOptions(fontSelect, 'default');
    await vi.waitFor(() => {
      expect(saved.get().typography).toBeUndefined();
    });

    // Export triggers Blob download and Copy JSON writes canonical JSON to clipboard.
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    try {
      await userEvent.click(screen.getByRole('button', { name: /Export \.fstheme\.json/i }));
      expect(createUrlSpy).toHaveBeenCalledTimes(1);
      await userEvent.click(screen.getByRole('button', { name: 'Copy JSON' }));
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0]?.[0]).toContain('"format": "feed-sanity-theme"');
      expect(writeText.mock.calls[0]?.[0]).toContain('"schemaVersion": 2');
    } finally {
      createUrlSpy.mockRestore();
      revokeUrlSpy.mockRestore();
    }
  });

  it('saves, applies, renames, deletes with Undo, and imports directly into the My Themes library', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'v2/facebook/u1');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const library = createThemeLibrary(store);
    await library.ready;

    try {
      const onDialogClose = vi.fn();
      const controller = makeController();
      const panel = appearancePanel(saved, controller, () => undefined, library);

      render(<OptionsDialog options={options} panels={[panel]} onClose={onDialogClose} />);
      await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));

      // Apply Phosphor Rain vibe and save it to My Themes with a custom name.
      await userEvent.click(screen.getByRole('button', { name: /Phosphor Rain/i }));
      await vi.waitFor(() => expect(saved.get().id).toBe('phosphor-rain'));

      await userEvent.click(screen.getByRole('button', { name: 'Save current' }));
      const nameInput = screen.getByRole<HTMLInputElement>('textbox', { name: 'Saved theme name' });
      await userEvent.clear(nameInput);
      await userEvent.type(nameInput, 'Night Matrix');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));

      await vi.waitFor(() => expect(library.list()).toHaveLength(1));
      const matrixCardBtn = await screen.findByRole('button', { name: /^Night Matrix/i });
      expect(matrixCardBtn).toBeTruthy();
      // Redesigned card renders human-readable backdrop name (not raw slug) and palette stage vars.
      expect(within(matrixCardBtn).getByText('Digital Rain')).toBeTruthy();
      expect(within(matrixCardBtn).getByText('Dark · Glass · Glyphs')).toBeTruthy();
      const stageEl = matrixCardBtn.querySelector<HTMLElement>('.theme-library-stage');
      expect(stageEl?.style.getPropertyValue('--stage-bg')).toMatch(/^#[0-9a-f]{6}$/i);

      // Switch to Warm Paper, then click the saved theme card to re-apply it.
      await userEvent.click(screen.getByRole('button', { name: /Warm Paper/i }));
      await vi.waitFor(() => expect(saved.get().id).toBe('warm-paper'));

      await userEvent.click(screen.getByRole('button', { name: /^Night Matrix/i }));
      await vi.waitFor(() => {
        expect(saved.get().meta.name).toBe('Night Matrix');
        expect(saved.get().effects?.backdrop?.id).toBe('digital-rain');
      });

      // Rename the saved entry inline (Escape cancels, Enter/Save commits).
      await userEvent.click(screen.getByRole('button', { name: 'Rename Night Matrix' }));
      const cancelableInput = screen.getByRole<HTMLInputElement>('textbox', {
        name: 'Rename saved theme',
      });
      expect(document.activeElement).toBe(cancelableInput);
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('textbox', { name: 'Rename saved theme' })).toBeNull();

      await userEvent.click(screen.getByRole('button', { name: 'Rename Night Matrix' }));
      const renameInput = screen.getByRole<HTMLInputElement>('textbox', {
        name: 'Rename saved theme',
      });
      await userEvent.clear(renameInput);
      await userEvent.type(renameInput, 'Cyber Matrix');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      await vi.waitFor(() => expect(library.list()[0]?.document.meta.name).toBe('Cyber Matrix'));

      // Top-right view toggle switches between Card view and Compact list view and persists it.
      const cardViewBtn = screen.getByRole('button', { name: 'Card view' });
      const listViewBtn = screen.getByRole('button', { name: 'Compact list view' });
      expect(cardViewBtn.getAttribute('aria-pressed')).toBe('true');
      expect(listViewBtn.getAttribute('aria-pressed')).toBe('false');
      await userEvent.click(listViewBtn);
      await vi.waitFor(() => expect(library.getLibraryView()).toBe('list'));
      expect(listViewBtn.getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByRole('group', { name: 'Saved themes' }).getAttribute('data-view')).toBe(
        'list',
      );
      await userEvent.click(cardViewBtn);
      await vi.waitFor(() => expect(library.getLibraryView()).toBe('cards'));

      // Deleting a hovered saved theme opens a confirmation dialog first; cancelling keeps it,
      // confirming deletes it and clears live preview, and Undo restores it.
      await userEvent.click(screen.getByRole('checkbox', { name: 'Live hover preview' }));
      await vi.waitFor(() => expect(library.getHoverPreview()).toBe(true));
      vi.mocked(controller.clearPreview).mockClear();
      fireEvent.mouseEnter(screen.getByRole('button', { name: /^Cyber Matrix/i }));
      await userEvent.click(screen.getByRole('button', { name: 'Delete Cyber Matrix' }));
      const confirmDialog = screen.getByRole('alertdialog');
      expect(confirmDialog.textContent).toContain('Delete "Cyber Matrix"?');
      expect(library.list()).toHaveLength(1);
      // Pressing Escape cancels only the confirmation dialog, never the outer OptionsDialog.
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(onDialogClose).not.toHaveBeenCalled();
      expect(library.list()).toHaveLength(1);

      await userEvent.click(screen.getByRole('button', { name: 'Delete Cyber Matrix' }));
      const confirmDialogCancel = screen.getByRole('alertdialog');
      await userEvent.click(within(confirmDialogCancel).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(library.list()).toHaveLength(1);

      await userEvent.click(screen.getByRole('button', { name: 'Delete Cyber Matrix' }));
      const confirmDialog2 = screen.getByRole('alertdialog');
      await userEvent.click(within(confirmDialog2).getByRole('button', { name: 'Delete theme' }));
      await vi.waitFor(() => expect(library.list()).toHaveLength(0));
      expect(controller.clearPreview).toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await vi.waitFor(() => expect(library.list()).toHaveLength(1));

      // Save an imported .fstheme.json preview straight into My Themes (custom CSS unchecked).
      await userEvent.click(screen.getByRole('button', { name: /Import \/ Export theme/i }));
      const pasteArea = screen.getByRole<HTMLTextAreaElement>('textbox', {
        name: 'Paste theme JSON',
      });
      await userEvent.click(pasteArea);
      await userEvent.paste(
        JSON.stringify({
          format: THEME_FILE_FORMAT,
          schemaVersion: 1,
          meta: { name: 'Deep Ocean' },
          palette: {
            colorScheme: 'dark',
            background: '#08121e',
            surface: '#0f1f33',
            text: '#e8f1fa',
            accent: '#38bdf8',
          },
          customCss: '.ignored { opacity: 0.9; }',
        }),
      );
      await userEvent.click(screen.getByRole('button', { name: 'Preview import' }));
      await userEvent.click(screen.getByRole('button', { name: 'Save to My Themes' }));
      await vi.waitFor(() => expect(library.list()).toHaveLength(2));
      const ocean = library.list().find((entry) => entry.document.meta.name === 'Deep Ocean');
      expect(ocean).toBeDefined();
      expect(ocean?.document.customCss).toBeUndefined();
      await vi.waitFor(() =>
        expect(
          screen.getAllByText('Saved "Deep Ocean" to My Themes').length,
        ).toBeGreaterThanOrEqual(1),
      );

      // Failed library saves must NOT show the inline "Saved ... to My Themes" confirmation.
      const saveSpy = vi
        .spyOn(library, 'saveTheme')
        .mockRejectedValueOnce(new Error('Library full'));
      try {
        await userEvent.clear(pasteArea);
        await userEvent.paste(
          JSON.stringify({
            format: THEME_FILE_FORMAT,
            schemaVersion: 1,
            meta: { name: 'Overflow Theme' },
            palette: null,
          }),
        );
        await userEvent.click(screen.getByRole('button', { name: 'Preview import' }));
        await userEvent.click(screen.getByRole('button', { name: 'Save to My Themes' }));
        await vi.waitFor(() => expect(screen.getByText('Library full')).toBeTruthy());
        expect(screen.queryByText('Saved "Overflow Theme" to My Themes')).toBeNull();
      } finally {
        saveSpy.mockRestore();
      }
      // Delete the second of two saved themes and confirm focus hands off cleanly to the
      // remaining card's select button (and to Save current when deleting the last theme).
      await userEvent.click(screen.getByRole('button', { name: 'Delete Deep Ocean' }));
      const deleteOceanDialog = screen.getByRole('alertdialog');
      await userEvent.click(
        within(deleteOceanDialog).getByRole('button', { name: 'Delete theme' }),
      );
      await vi.waitFor(() => expect(library.list()).toHaveLength(1));
      await vi.waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Cyber Matrix/i })),
      );

      await userEvent.click(screen.getByRole('button', { name: 'Delete Cyber Matrix' }));
      const deleteLastDialog = screen.getByRole('alertdialog');
      await userEvent.click(within(deleteLastDialog).getByRole('button', { name: 'Delete theme' }));
      await vi.waitFor(() => expect(library.list()).toHaveLength(0));
      await vi.waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save current' })),
      );
    } finally {
      library.dispose();
    }
  }, 15_000);

  it('broadcasts Apply to all sites live to open tabs, adopts on unopened sites at boot, and preserves later per-site overrides', async () => {
    const store = inMemoryStore();
    const fbEnv = createDomEnvironment();
    const xEnv = createDomEnvironment();
    const redditEnv = createDomEnvironment();

    const fbData = new SavedData(store, 'v2/facebook/u1');
    const xData = new SavedData(store, 'v2/x/u2');
    const fbLibrary = createThemeLibrary(store);
    const xLibrary = createThemeLibrary(store);

    const fbRuntime = initSiteTheme(fbEnv, fbData, facebookThemeMapping, { library: fbLibrary });
    const xRuntime = initSiteTheme(xEnv, xData, facebookThemeMapping, { library: xLibrary });
    const fbSaved = fbData.value(THEME_DATA_KEY, readThemeDocument);
    const xSaved = xData.value(THEME_DATA_KEY, readThemeDocument);
    const fbOptions = new Options(store, 'v2/facebook/u1/options');
    await Promise.all([
      fbOptions.load(),
      fbSaved.ready,
      xSaved.ready,
      fbLibrary.ready,
      xLibrary.ready,
    ]);

    let redditRuntime: ReturnType<typeof initSiteTheme> | undefined;
    let redditLibrary: ReturnType<typeof createThemeLibrary> | undefined;
    try {
      // Mount Facebook's Appearance panel and verify separated cards + no "Apply to all sites" control.
      render(<OptionsDialog options={fbOptions} panels={[fbRuntime.panel]} onClose={vi.fn()} />);
      await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
      expect(screen.getByRole('heading', { name: 'Typography' })).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Theme Import & Export' })).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Advanced' })).toBeTruthy();
      const customizeColorsBtn = screen.getByRole('button', { name: /Customize colors/i });
      const customizeEffectsHeading = screen.getByRole('heading', { name: 'Customize Effects' });
      expect(
        Boolean(
          customizeColorsBtn.compareDocumentPosition(customizeEffectsHeading) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      ).toBe(true);
      expect(screen.queryByRole('button', { name: /Apply to all sites/i })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: /Nord/i }));
      await vi.waitFor(() => expect(fbSaved.get().id).toBe('nord-frost'));

      // Cross-site broadcast (triggered from the toolbar popup) adopts Nord across open & future tabs.
      await fbLibrary.applyToAllSites(fbSaved.get());

      // Open X tab adopts Nord live automatically.
      await vi.waitFor(() => expect(xSaved.get().id).toBe('nord-frost'));

      // Unopened Reddit tab booting later adopts Nord on startup.
      const redditData = new SavedData(store, 'v2/reddit/u3');
      redditLibrary = createThemeLibrary(store);
      redditRuntime = initSiteTheme(redditEnv, redditData, facebookThemeMapping, {
        library: redditLibrary,
      });
      const redditSaved = redditData.value(THEME_DATA_KEY, readThemeDocument);
      await vi.waitFor(() => expect(redditSaved.get().id).toBe('nord-frost'));

      // Subsequent per-site edit on X stays local to X and persists across a full reload without re-adopting older Nord.
      await xSaved.set(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper'));
      await vi.waitFor(() => expect(xSaved.get().id).toBe('warm-paper'));
      expect(fbSaved.get().id).toBe('nord-frost');

      const reloadedXEnv = createDomEnvironment();
      const reloadedXData = new SavedData(store, 'v2/x/u2');
      const reloadedXLibrary = createThemeLibrary(store);
      const reloadedXRuntime = initSiteTheme(reloadedXEnv, reloadedXData, facebookThemeMapping, {
        library: reloadedXLibrary,
      });
      try {
        await reloadedXRuntime.panel.ready;
        expect(reloadedXData.value(THEME_DATA_KEY, readThemeDocument).get().id).toBe('warm-paper');
      } finally {
        reloadedXRuntime.dispose();
        reloadedXLibrary.dispose();
        reloadedXEnv.dispose();
      }

      // A newer Apply to all sites broadcast overrides X again.
      await fbLibrary.applyToAllSites(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'));
      await vi.waitFor(() => {
        expect(fbSaved.get().id).toBe('catppuccin-mocha');
        expect(xSaved.get().id).toBe('catppuccin-mocha');
        expect(redditSaved.get().id).toBe('catppuccin-mocha');
      });
    } finally {
      redditRuntime?.dispose();
      redditLibrary?.dispose();
      fbRuntime.dispose();
      xRuntime.dispose();
      fbLibrary.dispose();
      xLibrary.dispose();
      fbEnv.dispose();
      xEnv.dispose();
      redditEnv.dispose();
    }
  });

  it('previews themes on hover without saving, generates WCAG-AA palettes with Dark/Light flip & chrome switches, and tunes non-Matrix backdrops', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    // Hover preview is off by default; hovering a Color Theme does nothing until opted in.
    const nordBtn = screen.getByRole('button', { name: /Nord/i });
    const presetsGroup = screen.getByRole('group', { name: 'Theme presets' });
    const hoverToggle = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Live hover preview',
    });
    expect(hoverToggle.checked).toBe(false);
    fireEvent.mouseEnter(nordBtn);
    expect(controller.preview).not.toHaveBeenCalled();

    // Enabling Live hover preview previews live without saving, and mouseleave clears preview.
    await userEvent.click(hoverToggle);
    expect(hoverToggle.checked).toBe(true);
    fireEvent.mouseEnter(nordBtn);
    expect(controller.preview).toHaveBeenCalledWith(
      expect.objectContaining({
        palette: expect.objectContaining({ colorScheme: 'dark' }),
      }),
    );
    expect(saved.get().id).toBe('default');
    fireEvent.mouseLeave(presetsGroup);
    expect(controller.clearPreview).toHaveBeenCalledTimes(1);

    // Hover -> click commits and resets hoverPreviewActiveRef so subsequent mouseLeave does not clear preview prematurely.
    vi.mocked(controller.clearPreview).mockClear();
    fireEvent.mouseEnter(nordBtn);
    await userEvent.click(nordBtn);
    await vi.waitFor(() => expect(saved.get().id).toBe('nord-frost'));
    vi.mocked(controller.clearPreview).mockClear();
    fireEvent.mouseLeave(presetsGroup);
    expect(controller.clearPreview).not.toHaveBeenCalled();

    // Open Customize colors, generate a Neon palette, flip it to light, and toggle Chrome accents.
    await userEvent.click(screen.getByRole('button', { name: /Customize colors/i }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Palette mood' }), 'neon');
    await userEvent.click(screen.getByRole('button', { name: 'Generate' }));
    await vi.waitFor(() => {
      expect(saved.get().palette?.colorScheme).toBe('dark');
      expect(saved.get().palette?.accentSecondary).toMatch(/^#[0-9a-f]{6}$/);
    });

    await userEvent.click(screen.getByRole('button', { name: 'Flip Light' }));
    await vi.waitFor(() => expect(saved.get().palette?.colorScheme).toBe('light'));

    await userEvent.click(screen.getByRole('checkbox', { name: 'Top accent ribbon' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Ambient corner glow' }));
    await vi.waitFor(() => {
      expect(saved.get().chrome?.ribbon?.enabled).toBe(true);
      expect(saved.get().chrome?.ambientGlow?.enabled).toBe(true);
    });

    // Selecting Miami Coast automatically renders Sunset Horizon's declarative plugin controls.
    await userEvent.click(screen.getByRole('button', { name: /Miami Coast/i }));
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.id).toBe('sunset-horizon'));
    const palmsSwitch = screen.getByRole('checkbox', { name: 'Palm silhouettes' });
    await userEvent.click(palmsSwitch);
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.palms).toBe(false));
  });

  it('imports Tier 2 Custom Scenes as Verified data and gates Tier 3 GLSL Shaders with opt-in + auto-generated param sliders', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    await userEvent.click(screen.getByRole('button', { name: /Import \/ Export theme/i }));

    const pasteArea = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Paste theme JSON',
    });

    // 1. Tier 2 Custom Scene imports directly with Verified data trust badge and zero opt-in gate.
    const sceneJson = JSON.stringify({
      format: THEME_FILE_FORMAT,
      schemaVersion: 1,
      meta: { name: 'Bamboo Mist' },
      palette: {
        colorScheme: 'dark',
        background: '#0a1412',
        surface: '#11211e',
        text: '#e8f5f1',
        accent: '#34d399',
      },
      effects: {
        backdrop: {
          id: 'custom-scene',
          scene: {
            layers: [
              { kind: 'gradient', style: 'linear', colors: ['background', 'accent'] },
              {
                kind: 'particles',
                shape: 'glow',
                count: 24,
                sizeMin: 3,
                sizeMax: 8,
                speed: 0.5,
                angle: 270,
                spread: 30,
                color: 'accent',
              },
            ],
          },
        },
      },
    });
    await userEvent.click(pasteArea);
    await userEvent.paste(sceneJson);
    await userEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    expect(screen.getByText('Verified data')).toBeTruthy();
    expect(screen.getByText('Scene (2 layers)')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /Include custom GPU shader/i })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Apply imported theme' }));
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.id).toBe('custom-scene'));
    expect(screen.getByText(/Custom Scene active \(2 layers\)/i)).toBeTruthy();

    // 2. Tier 3 GLSL Shader strips GPU code when unchecked, and activates + renders custom param controls when checked.
    const shaderJson = JSON.stringify({
      format: THEME_FILE_FORMAT,
      schemaVersion: 1,
      meta: { name: 'Aurora Shader' },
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
          shader: {
            fragment:
              'void mainImage(out vec4 fragColor, in vec2 fragCoord) { fragColor = vec4(u_accent * u_glow, 1.0); }',
            params: [
              {
                key: 'glow',
                kind: 'number',
                label: 'Shader glow',
                min: 0.2,
                max: 2,
                step: 0.1,
                defaultValue: 1,
              },
            ],
          },
        },
        surface: { finish: 'glass', glassStrength: 0.25 },
      },
    });

    await userEvent.click(pasteArea);
    await userEvent.paste(shaderJson);
    await userEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    expect(screen.getByText('Includes GPU shader')).toBeTruthy();
    const shaderOptIn = screen.getByRole<HTMLInputElement>('checkbox', {
      name: /Include custom GPU shader/i,
    });
    expect(shaderOptIn.checked).toBe(false);

    // Apply WITHOUT opting in -> strips shader, preserves palette & glass surface finish.
    await userEvent.click(screen.getByRole('button', { name: 'Apply imported theme' }));
    await vi.waitFor(() => {
      expect(saved.get().meta.name).toBe('Aurora Shader');
      expect(saved.get().effects?.backdrop).toBeUndefined();
      expect(saved.get().effects?.surface?.finish).toBe('glass');
    });

    // Now re-paste and opt IN -> keeps shader and renders custom Shader glow slider!
    await userEvent.click(pasteArea);
    await userEvent.paste(shaderJson);
    await userEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Include custom GPU shader/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Apply imported theme' }));
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.id).toBe('custom-shader'));
    expect(screen.getByText('Custom GPU Shader active')).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Shader glow' })).toBeTruthy();
  });

  it('strips un-opted Tier 3 GPU shaders when saving straight to My Themes and keeps them when opted in', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const library = createThemeLibrary(store);
    await library.ready;

    try {
      const onDialogClose = vi.fn();
      const controller = makeController();
      const panel = appearancePanel(saved, controller, () => undefined, library);

      render(<OptionsDialog options={options} panels={[panel]} onClose={onDialogClose} />);
      await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
      await userEvent.click(screen.getByRole('button', { name: /Import \/ Export theme/i }));

      const pasteArea = screen.getByRole<HTMLTextAreaElement>('textbox', {
        name: 'Paste theme JSON',
      });
      const shaderJson = JSON.stringify({
        format: THEME_FILE_FORMAT,
        schemaVersion: 1,
        meta: { name: 'Plasma Card' },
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
            shader: {
              fragment: 'void main() { gl_FragColor = vec4(u_accent, 1.0); }',
            },
          },
          surface: { finish: 'glass', glassStrength: 0.22 },
        },
      });

      // Save WITHOUT opting in -> saved library entry must NOT contain the shader.
      await userEvent.click(pasteArea);
      await userEvent.paste(shaderJson);
      await userEvent.click(screen.getByRole('button', { name: 'Preview import' }));
      await userEvent.click(screen.getByRole('button', { name: 'Save to My Themes' }));
      await vi.waitFor(() => expect(library.list()).toHaveLength(1));
      expect(library.list()[0]?.document.effects?.backdrop).toBeUndefined();
      expect(library.list()[0]?.document.effects?.surface?.finish).toBe('glass');

      // Opt IN and save -> saved library entry preserves the shader.
      await userEvent.click(screen.getByRole('checkbox', { name: /Include custom GPU shader/i }));
      await userEvent.click(screen.getByRole('button', { name: 'Save to My Themes' }));
      await vi.waitFor(() => expect(library.list()).toHaveLength(2));
      expect(library.list()[0]?.document.effects?.backdrop?.id).toBe('custom-shader');
    } finally {
      library.dispose();
    }
  }, 15_000);

  it('applies the built-in Event Horizon Tier 3 Live Theme with shader tuners and exposes extra palette color pickers', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    // One-click Event Horizon Live Theme applies the Tier 3 black-hole shader + Prism + Supernova.
    const liveThemesGroup = screen.getByRole('group', { name: 'Live themes' });
    await userEvent.click(within(liveThemesGroup).getByRole('button', { name: /Event Horizon/i }));
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('event-horizon');
      expect(saved.get().effects?.backdrop?.id).toBe('custom-shader');
      expect(saved.get().effects?.surface?.finish).toBe('prism');
      expect(saved.get().effects?.click?.id).toBe('supernova');
    });

    // Declarative Tier 3 shader params (including enum mode) + surface & click tuners render live controls.
    const cosmicMode = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Cosmic mode' });
    await userEvent.selectOptions(cosmicMode, 'quasar');
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.mode).toBe('quasar'));

    expect(screen.getByRole('slider', { name: 'Gravitational lensing' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Spacetime grid' })).toBeTruthy();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Spacetime grid' }));
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.showGrid).toBe(false));

    // Surface finish (Prism) and Click effect (Supernova) declarative tuners work live.
    expect(screen.getByRole('slider', { name: 'Prism sheen' })).toBeTruthy();
    const burstStyle = screen.getByRole<HTMLSelectElement>('combobox', {
      name: 'Burst style',
    });
    await userEvent.selectOptions(burstStyle, 'rings');
    await vi.waitFor(() => expect(saved.get().effects?.click?.params?.style).toBe('rings'));

    // Custom font stack editor in Typography sanitizes and commits directly, and resets cleanly when cleared.
    const fontSelect = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Typography' });
    await userEvent.selectOptions(fontSelect, '__custom__');
    const customFontInput = screen.getByRole<HTMLInputElement>('textbox', {
      name: 'Custom font stack',
    });
    await userEvent.type(customFontInput, '"Space Grotesk", sans-serif');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await vi.waitFor(() =>
      expect(saved.get().typography?.customStack).toBe('"Space Grotesk", sans-serif'),
    );
    await userEvent.clear(customFontInput);
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await vi.waitFor(() => {
      expect(saved.get().typography).toBeUndefined();
      expect(fontSelect.value).toBe('default');
    });

    // Extra palette color pickers (surfaceAlt, textMuted, border, danger) + ribbon position/height controls.
    await userEvent.click(screen.getByRole('button', { name: /Customize colors/i }));
    await userEvent.click(screen.getByRole('button', { name: /More colors/i }));
    const borderInput = screen.getByRole<HTMLInputElement>('textbox', {
      name: 'Borders & dividers',
    });
    await userEvent.clear(borderInput);
    await userEvent.type(borderInput, '#4c3a7a');
    await vi.waitFor(() => expect(saved.get().palette?.border).toBe('#4c3a7a'));

    const ribbonPos = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Ribbon position' });
    await userEvent.selectOptions(ribbonPos, 'bottom');
    const ribbonHeight = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Ribbon height' });
    await userEvent.selectOptions(ribbonHeight, '5');
    await vi.waitFor(() => {
      expect(saved.get().chrome?.ribbon?.position).toBe('bottom');
      expect(saved.get().chrome?.ribbon?.height).toBe(5);
    });
  });

  it('applies the Luminous Tide Live Theme and tunes its sky, moon, Moonlit surface, and Tide click effect', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    // Luminous Tide leads the Live Themes grid and applies palette, chrome, shader, finish, and click FX at once.
    const liveThemesGroup = screen.getByRole('group', { name: 'Live themes' });
    const tideCard = within(liveThemesGroup).getByRole('button', { name: /Luminous Tide/i });
    expect(within(liveThemesGroup).getAllByRole('button')[0]).toBe(tideCard);
    await userEvent.click(tideCard);
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('luminous-tide');
      expect(saved.get().palette?.accent).toBe('#45d8ff');
      expect(saved.get().palette?.accentSecondary).toBe('#5ef2c2');
      expect(saved.get().chrome?.ribbon?.position).toBe('bottom');
      expect(saved.get().effects?.backdrop?.id).toBe('custom-shader');
      expect(saved.get().effects?.surface?.finish).toBe('moonlit');
      expect(saved.get().effects?.click?.id).toBe('tide');
    });
    expect(tideCard.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Luminous Tide theme applied')).toBeTruthy();
    expect(controller.previewMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        palette: expect.objectContaining({ background: '#050d18' }),
        effects: expect.objectContaining({ surface: 'moonlit', click: 'tide' }),
      }),
    );

    // Both enum params start on their defaults and save live.
    const timeOfDay = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Time of day' });
    expect(timeOfDay.value).toBe('night');
    await userEvent.selectOptions(timeOfDay, 'clock');
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.sky).toBe('clock'));
    const moon = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Moon' });
    expect(moon.value).toBe('real');
    await userEvent.selectOptions(moon, 'crescent');
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.moon).toBe('crescent'));

    // Number, color, and boolean params each get their own control.
    for (const name of ['Tide swell', 'Bioluminescence', 'Starlight']) {
      expect(screen.getByRole('slider', { name })).toBeTruthy();
    }
    fireEvent.input(screen.getByLabelText('Plankton glow'), { target: { value: '#7cf5a0' } });
    await vi.waitFor(() =>
      expect(saved.get().effects?.backdrop?.params?.bloomColor).toBe('#7cf5a0'),
    );
    const shootingStars = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Shooting stars',
    });
    expect(shootingStars.checked).toBe(false);
    await userEvent.click(shootingStars);
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.meteors).toBe(true));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Aurora veil' }));
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.aurora).toBe(false));

    // The new Moonlit finish and Tide click effect are selected, with their tuners and tooltips.
    const moonlitBtn = screen.getByRole('button', { name: 'Moonlit' });
    expect(moonlitBtn.getAttribute('aria-pressed')).toBe('true');
    expect(moonlitBtn.getAttribute('title')).toBe('Moonlit');
    expect(screen.getByRole('slider', { name: 'Moonlight sheen' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Underglow' })).toBeTruthy();
    const tideBtn = screen.getByRole('button', { name: 'Tide' });
    expect(tideBtn.getAttribute('aria-pressed')).toBe('true');
    expect(tideBtn.getAttribute('title')).toBe('Tide');
    const splashStyle = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Splash style' });
    await userEvent.selectOptions(splashStyle, 'sparkle');
    await vi.waitFor(() => expect(saved.get().effects?.click?.params?.style).toBe('sparkle'));

    // Per-section Reset tuners button restores modified shader params back to defaults without disabling the Live Theme.
    const resetShaderTuners = screen.getByRole('button', { name: 'Reset GPU Shader tuners' });
    await userEvent.click(resetShaderTuners);
    await vi.waitFor(() => {
      expect(saved.get().effects?.backdrop?.id).toBe('custom-shader');
      expect(saved.get().effects?.backdrop?.params?.sky).toBe('night');
      expect(saved.get().effects?.backdrop?.params?.moon).toBe('real');
      expect(saved.get().effects?.backdrop?.params?.meteors).toBe(false);
    });
    expect(screen.queryByRole('button', { name: 'Reset GPU Shader tuners' })).toBeNull();

    // Both new primitives work on their own with any other theme.
    await userEvent.click(screen.getByRole('button', { name: 'Neon' }));
    await vi.waitFor(() => expect(saved.get().effects?.surface?.finish).toBe('neon'));
    await userEvent.click(screen.getByRole('button', { name: 'Moonlit' }));
    await vi.waitFor(() => expect(saved.get().effects?.surface?.finish).toBe('moonlit'));

    // Reset effects falls back to the static Luminous Tide color theme, palette and chrome intact.
    await userEvent.click(screen.getByRole('button', { name: 'Reset effects' }));
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('luminous-tide');
      expect(saved.get().effects).toBeUndefined();
      expect(saved.get().palette?.background).toBe('#050d18');
      expect(saved.get().chrome?.ambientGlow?.enabled).toBe(true);
    });
    const presetsGroup = screen.getByRole('group', { name: 'Theme presets' });
    expect(
      within(presetsGroup)
        .getByRole('button', { name: /Luminous Tide/i })
        .getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('applies the Rainforest Canopy Live Theme and tunes its time of day, Dappled surface, and Petals click effect', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    // One click applies the palette, vine ribbon, backdrop engine, finish, and click effect.
    const liveThemesGroup = screen.getByRole('group', { name: 'Live themes' });
    const canopyCard = within(liveThemesGroup).getByRole('button', { name: /Rainforest Canopy/i });
    await userEvent.click(canopyCard);
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('rainforest-canopy');
      expect(saved.get().palette?.accent).toBe('#4be38a');
      expect(saved.get().palette?.accentSecondary).toBe('#f4c95d');
      expect(saved.get().chrome?.ribbon?.enabled).toBe(true);
      expect(saved.get().effects?.backdrop?.id).toBe('jungle-canopy');
      expect(saved.get().effects?.surface?.finish).toBe('dappled');
      expect(saved.get().effects?.click?.id).toBe('petals');
    });
    expect(canopyCard.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Rainforest Canopy theme applied')).toBeTruthy();

    // Jungle Canopy is a built-in engine, so it sits in the Live background grid for any theme to use.
    const backdropGroup = screen.getByRole('group', { name: 'Live background effect' });
    expect(
      within(backdropGroup)
        .getByRole('button', { name: /Jungle Canopy/i })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    // Its tuners are generated from the parameter specs: one select and five sliders.
    const timeOfDay = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Time of day' });
    expect(timeOfDay.value).toBe('morning');
    expect([...timeOfDay.options].map((option) => option.textContent)).toEqual([
      'Misty dawn',
      'Sunlit morning',
      'Golden hour',
      'Firefly dusk',
      'Moonlit night',
      'Follow my clock',
    ]);
    await userEvent.selectOptions(timeOfDay, 'clock');
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.time).toBe('clock'));
    for (const name of ['Sunbeams', 'Foliage', 'Mist', 'Fireflies & pollen', 'Breeze']) {
      expect(screen.getByRole('slider', { name })).toBeTruthy();
    }

    // The Dappled finish and Petals click effect are selected, each with its own tuners.
    const dappledBtn = screen.getByRole('button', { name: 'Dappled' });
    expect(dappledBtn.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('slider', { name: 'Dappled light' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Canopy glow' })).toBeTruthy();
    const petalsBtn = screen.getByRole('button', { name: 'Petals' });
    expect(petalsBtn.getAttribute('aria-pressed')).toBe('true');
    const scatterStyle = screen.getByRole<HTMLSelectElement>('combobox', {
      name: 'Scatter style',
    });
    await userEvent.selectOptions(scatterStyle, 'dew');
    await vi.waitFor(() => expect(saved.get().effects?.click?.params?.style).toBe('dew'));

    // The click effects and the finishes are each too many for one row, so both use the responsive auto-fit grid.
    const clickGroup = screen.getByRole('group', { name: 'Click effects' });
    const surfaceGroup = screen.getByRole('group', { name: 'Surface finish' });
    expect(clickGroup.classList.contains('fs-segmented-auto')).toBe(true);
    expect(clickGroup.getAttribute('style')).toBeNull();
    expect(surfaceGroup.classList.contains('fs-segmented-auto')).toBe(true);
    expect(surfaceGroup.getAttribute('style')).toBeNull();

    // Resetting the engine's tuners keeps the Live Theme; resetting effects keeps the palette.
    await userEvent.click(screen.getByRole('button', { name: 'Reset Jungle Canopy tuners' }));
    await vi.waitFor(() => {
      expect(saved.get().effects?.backdrop?.id).toBe('jungle-canopy');
      expect(saved.get().effects?.backdrop?.params?.time).toBe('morning');
    });
    await userEvent.click(screen.getByRole('button', { name: 'Reset effects' }));
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('rainforest-canopy');
      expect(saved.get().effects).toBeUndefined();
      expect(saved.get().palette?.background).toBe('#06120c');
    });
    const presetsGroup = screen.getByRole('group', { name: 'Theme presets' });
    expect(
      within(presetsGroup)
        .getByRole('button', { name: /Rainforest Canopy/i })
        .getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('applies the Coral Lagoon Live Theme and tunes time of day, switches, Sea Glass surface, and Seafoam click FX', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);

    const liveThemesGroup = screen.getByRole('group', { name: 'Live themes' });
    const lagoonCard = within(liveThemesGroup).getByRole('button', { name: /Coral Lagoon/i });
    await userEvent.click(lagoonCard);
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('coral-lagoon');
      expect(saved.get().palette?.colorScheme).toBe('light');
      expect(saved.get().palette?.background).toBe('#eaf7f5');
      expect(saved.get().effects?.backdrop?.id).toBe('coral-shoreline');
      expect(saved.get().effects?.surface?.finish).toBe('caustic');
      expect(saved.get().effects?.click?.id).toBe('seafoam');
    });
    expect(lagoonCard.getAttribute('aria-pressed')).toBe('true');

    const backdropGroup = screen.getByRole('group', { name: 'Live background effect' });
    expect(
      within(backdropGroup)
        .getByRole('button', { name: /Coral Shoreline/i })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    const timeSelect = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Time of day' });
    expect(timeSelect.value).toBe('noon');
    await userEvent.selectOptions(timeSelect, 'sunset');
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.time).toBe('sunset'));

    for (const name of ['Water caustics', 'Tide level', 'Surf & foam', 'Trade wind']) {
      expect(screen.getByRole('slider', { name })).toBeTruthy();
    }
    const palmsSwitch = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Palm shadows' });
    const wildlifeSwitch = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Lagoon wildlife',
    });
    expect(palmsSwitch.checked).toBe(true);
    expect(wildlifeSwitch.checked).toBe(true);
    await userEvent.click(palmsSwitch);
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.palms).toBe(false));

    expect(screen.getByRole('button', { name: 'Sea Glass' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByRole('slider', { name: 'Caustic light' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Sea-glass rim' })).toBeTruthy();

    expect(screen.getByRole('button', { name: 'Seafoam' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    const splashStyle = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Splash style' });
    await userEvent.selectOptions(splashStyle, 'bubbles');
    await vi.waitFor(() => expect(saved.get().effects?.click?.params?.style).toBe('bubbles'));

    await userEvent.click(screen.getByRole('button', { name: 'Reset Coral Shoreline tuners' }));
    await vi.waitFor(() => {
      expect(saved.get().effects?.backdrop?.id).toBe('coral-shoreline');
      expect(saved.get().effects?.backdrop?.params?.time).toBe('noon');
      expect(saved.get().effects?.backdrop?.params?.palms).toBe(true);
    });
    await userEvent.click(screen.getByRole('button', { name: 'Reset effects' }));
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('coral-lagoon');
      expect(saved.get().effects).toBeUndefined();
      expect(saved.get().palette?.background).toBe('#eaf7f5');
    });
    const presetsGroup = screen.getByRole('group', { name: 'Theme presets' });
    expect(
      within(presetsGroup)
        .getByRole('button', { name: /Coral Lagoon/i })
        .getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('applies the Christmas Eve and Sweet Shop Live Themes and tunes their scenes, finishes, and click FX', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);

    const liveThemesGroup = screen.getByRole('group', { name: 'Live themes' });
    const eveCard = within(liveThemesGroup).getByRole('button', { name: /Christmas Eve/i });
    const shopCard = within(liveThemesGroup).getByRole('button', { name: /Sweet Shop/i });

    await userEvent.click(eveCard);
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('christmas-eve');
      expect(saved.get().palette?.colorScheme).toBe('dark');
      expect(saved.get().palette?.accent).toBe('#d92b3a');
      expect(saved.get().typography?.preset).toBe('serif');
      expect(saved.get().effects?.backdrop?.id).toBe('snowy-lane');
      expect(saved.get().effects?.surface?.finish).toBe('snowcap');
      expect(saved.get().effects?.click?.id).toBe('snowflakes');
    });
    expect(eveCard.getAttribute('aria-pressed')).toBe('true');
    const backdropGroup = screen.getByRole('group', { name: 'Live background effect' });
    expect(
      within(backdropGroup)
        .getByRole('button', { name: /Snowy Lane/i })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    // The blink pattern is a menu; street life and the foreground decorations are switches.
    const pattern = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Light pattern' });
    expect(pattern.value).toBe('twinkle');
    await userEvent.selectOptions(pattern, 'chase');
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.lights).toBe('chase'));
    for (const name of ['Snowfall', 'Wind']) {
      expect(screen.getByRole('slider', { name })).toBeTruthy();
    }
    for (const name of [
      'Life on the street',
      'Sleigh sightings',
      'Snow in front of the page',
      'Frost on the glass',
    ]) {
      expect(screen.getByRole<HTMLInputElement>('checkbox', { name }).checked).toBe(true);
    }
    await userEvent.click(screen.getByRole('checkbox', { name: 'Frost on the glass' }));
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.frost).toBe(false));

    expect(screen.getByRole('button', { name: 'Snowcap' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByRole('slider', { name: 'Snow cover' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Candle glow' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Snowflakes' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    await userEvent.selectOptions(
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Flurry style' }),
      'flakes',
    );
    await vi.waitFor(() => expect(saved.get().effects?.click?.params?.style).toBe('flakes'));

    // Sweet Shop replaces all of it: a daylight palette, a rounded face, and its own tuners.
    await userEvent.click(shopCard);
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('sweet-shop');
      expect(saved.get().palette?.colorScheme).toBe('light');
      expect(saved.get().palette?.background).toBe('#fff1f6');
      expect(saved.get().typography?.preset).toBe('rounded');
      expect(saved.get().effects?.backdrop?.id).toBe('penny-candy');
      expect(saved.get().effects?.backdrop?.params).toBeUndefined();
      expect(saved.get().effects?.surface?.finish).toBe('glaze');
      expect(saved.get().effects?.click?.id).toBe('sprinkles');
    });
    expect(shopCard.getAttribute('aria-pressed')).toBe('true');
    expect(eveCard.getAttribute('aria-pressed')).toBe('false');
    for (const name of ['Floating sweets', 'Sprinkle drizzle', 'Wallpaper stripes']) {
      expect(screen.getByRole('slider', { name })).toBeTruthy();
    }
    const pile = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Gumball pile' });
    expect(pile.checked).toBe(true);
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Spin sweets on scroll' }).checked,
    ).toBe(true);
    await userEvent.click(pile);
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.gumballs).toBe(false));

    expect(screen.getByRole('button', { name: 'Candy Glaze' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByRole('slider', { name: 'Icing drips' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Glaze shine' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sprinkles' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    await userEvent.selectOptions(
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Burst style' }),
      'swirl',
    );
    await vi.waitFor(() => expect(saved.get().effects?.click?.params?.style).toBe('swirl'));

    await userEvent.click(screen.getByRole('button', { name: 'Reset Penny Candy tuners' }));
    await vi.waitFor(() => expect(saved.get().effects?.backdrop?.params?.gumballs).toBe(true));
    await userEvent.click(screen.getByRole('button', { name: 'Reset effects' }));
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('sweet-shop');
      expect(saved.get().effects).toBeUndefined();
      expect(saved.get().palette?.accent).toBe('#d6246e');
    });
    expect(
      within(screen.getByRole('group', { name: 'Theme presets' }))
        .getByRole('button', { name: /Sweet Shop/i })
        .getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('syncs external light/dark flips from the popup immediately into an open Settings dialog without reverting on subsequent color edits', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    await saved.set(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'midnight-slate'));
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    await userEvent.click(screen.getByRole('button', { name: /Customize colors/i }));
    expect(screen.getByRole('button', { name: 'Flip Light' })).toBeTruthy();

    // Simulate the toolbar Quick Popup flipping Dark -> Light directly in extension storage.
    const flipped = flipThemeColorScheme(saved.get());
    expect(flipped.palette?.colorScheme).toBe('light');
    await store.set('test/theme', flipped);

    // The open Settings dialog reflects the external Light flip immediately.
    await vi.waitFor(() => {
      expect(screen.getByRole('button', { name: 'Flip Dark' })).toBeTruthy();
    });

    // Tweaking a color afterward preserves Light mode instead of reverting to Dark.
    fireEvent.input(screen.getByLabelText('Accent picker'), { target: { value: '#10b981' } });
    await vi.waitFor(() => {
      expect(saved.get().palette?.accent).toBe('#10b981');
      expect(saved.get().palette?.colorScheme).toBe('light');
    });
  });

  it('edits and resets cross-site Layout & Density tokens and authors/validates/applies ThemeSpec v2 in the Live Theme Workbench', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller);

    render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    // 1. Layout & Density disclosure edits & resets layout tokens.
    await userEvent.click(screen.getByRole('button', { name: /Layout & Density/i }));
    const densityGroup = screen.getByRole('group', { name: 'Layout density' });
    await userEvent.click(within(densityGroup).getByRole('button', { name: 'Compact' }));
    await vi.waitFor(() => expect(saved.get().layout?.density).toBe('compact'));

    const avatarGroup = screen.getByRole('group', { name: 'Avatar shape' });
    await userEvent.click(within(avatarGroup).getByRole('button', { name: 'Square' }));
    await vi.waitFor(() => expect(saved.get().layout?.avatarShape).toBe('square'));

    const radiusSlider = screen.getByRole<HTMLInputElement>('slider', {
      name: 'Card corner radius',
    });
    fireEvent.input(radiusSlider, { target: { value: '4' } });
    fireEvent.pointerUp(radiusSlider);
    await vi.waitFor(() => expect(saved.get().layout?.cardRadius).toBe(4));

    await userEvent.click(screen.getByRole('button', { name: 'Reset layout' }));
    await vi.waitFor(() => expect(saved.get().layout).toBeUndefined());

    // 2. Live Theme Workbench loads starter templates, validates live JSON, previews, and applies v2 ThemeSpec.
    await userEvent.click(screen.getByRole('button', { name: /Live Theme Workbench/i }));
    await userEvent.click(screen.getByRole('button', { name: /Plasma Vortex/i }));
    expect(screen.getByText('1 canvas · WebGL 2 (2 passes)')).toBeTruthy();
    expect(screen.getByText('Trust: gpu')).toBeTruthy();

    // Workbench snippet inserters & Format JSON produce valid formatted ThemeSpec v2 JSON.
    await userEvent.click(screen.getByRole('button', { name: /Classic Editorial Layout/i }));
    expect(screen.getByText('0 canvases · Static CSS')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: '+ Particles' }));
    expect(screen.getByText('1 canvas · 2D')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: '+ Signal' }));
    await userEvent.click(screen.getByRole('button', { name: '+ Ping-Pong FBO' }));
    expect(screen.getByText(/WebGL 2 \(2 passes\)/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Format JSON' }));
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Plasma Vortex/i }));

    // Live preview previews the compiled ThemeSpec v2 without mutating saved storage,
    // and surfaces runtime WebGL compile/link errors inline via controller.onGlslError.
    await userEvent.click(screen.getByRole('button', { name: 'Live preview' }));
    expect(controller.previewMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        engineTheme: expect.objectContaining({
          capabilities: expect.objectContaining({ usesMultiPass: true }),
        }),
      }),
    );
    controller.emitGlslError({
      stage: 'compile',
      passId: 'trail',
      line: 4,
      message: 'undeclared identifier u_missing',
    });
    await vi.waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('WebGL compile error (trail)');
      expect(screen.getByRole('alert').textContent).toContain('line 4');
      expect(screen.getByRole('alert').textContent).toContain('undeclared identifier u_missing');
    });
    await userEvent.click(screen.getByRole('button', { name: 'Stop preview' }));
    expect(screen.queryByRole('alert')).toBeNull();

    // Broken JSON surfaces inline validation error and disables Apply.
    const editor = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'ThemeSpec v2 JSON editor',
    });
    fireEvent.change(editor, { target: { value: '{ broken json' } });
    expect(screen.getByRole('alert').textContent).toMatch(/validation error/i);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Apply theme' }).disabled).toBe(
      true,
    );

    // Loading Starlight Rain restores valid v2 JSON, applies it, and renders its auto-generated v2 param slider.
    await userEvent.click(screen.getByRole('button', { name: /Starlight Rain/i }));
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Apply theme' }));
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('starlight-rain');
      expect(saved.get().engineSpec?.id).toBe('starlight-rain');
      expect(saved.get().engineSpec?.material).toBe('glass');
    });

    const densitySlider = screen.getByRole<HTMLInputElement>('slider', { name: 'Rain density' });
    fireEvent.input(densitySlider, { target: { value: '0.65' } });
    fireEvent.pointerUp(densitySlider);
    await vi.waitFor(() => {
      expect(saved.get().engineSpec?.paramValues?.density).toBe(0.65);
    });

    // Starting Live preview then collapsing the Workbench clears preview cleanly.
    controller.clearPreviewMock.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Live preview' }));
    await userEvent.click(screen.getByRole('button', { name: /Live Theme Workbench/i }));
    expect(controller.clearPreviewMock).toHaveBeenCalled();

    // 3. Importing a v2 ThemeSpec with WebGL 2 shader + per-site CSS gates BOTH behind opt-in checkboxes.
    const plasmaV2WithSiteCss = serializeThemeSpec({
      ...WORKBENCH_TEMPLATES.find((t) => t.id === 'plasma-vortex')!.spec,
      css: { sites: { facebook: '[role="banner"] { opacity: 0.95; }' } },
    });
    await userEvent.click(screen.getByRole('button', { name: /Import \/ Export theme/i }));
    const pasteBox = screen.getByRole('textbox', { name: 'Paste theme JSON' });
    fireEvent.change(pasteBox, { target: { value: plasmaV2WithSiteCss } });
    await userEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    const cssOptIn = screen.getByRole<HTMLInputElement>('checkbox', {
      name: /Include custom CSS/i,
    });
    const shaderOptIn = screen.getByRole<HTMLInputElement>('checkbox', {
      name: /Include custom WebGL 2 GPU shader pipeline/i,
    });
    expect(cssOptIn.checked).toBe(false);
    expect(shaderOptIn.checked).toBe(false);

    // Applying without opting in strips both v2 css.sites and WebGL shader layers.
    await userEvent.click(screen.getByRole('button', { name: 'Apply imported theme' }));
    await vi.waitFor(() => {
      expect(saved.get().id).toBe('plasma-vortex');
      expect(saved.get().engineSpec?.css).toBeUndefined();
      const bd = saved.get().engineSpec?.backdrop;
      if (bd && typeof bd !== 'string') {
        expect(bd.buffers).toBeUndefined();
        expect((bd.layers ?? []).some((l) => l.kind === 'shader')).toBe(false);
      }
    });
  });

  it('switches Live effects between Full and Calm in Appearance, updates Customize Effects hints, and syncs through initSiteTheme', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'test/options');
    await options.load();
    const data = new SavedData(store, 'test');
    const saved = data.value(THEME_DATA_KEY, readThemeDocument);
    await saved.ready;
    const library = createThemeLibrary(store);
    await library.ready;
    const controller = makeController();
    const panel = appearancePanel(saved, controller, undefined, library);

    try {
      render(<OptionsDialog options={options} panels={[panel]} onClose={vi.fn()} />);
      await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));

      await userEvent.click(screen.getByRole('button', { name: /Miami Coast/i }));
      await vi.waitFor(() => expect(saved.get().id).toBe('miami-coast'));

      const fxIntensityGroup = screen.getByRole('group', { name: 'Live effects intensity' });
      const fullBtn = within(fxIntensityGroup).getByRole('button', { name: 'Full' });
      const calmBtn = within(fxIntensityGroup).getByRole('button', { name: 'Calm' });
      expect(fullBtn.getAttribute('aria-pressed')).toBe('true');
      expect(calmBtn.getAttribute('aria-pressed')).toBe('false');

      await userEvent.click(calmBtn);
      await vi.waitFor(() => {
        expect(calmBtn.getAttribute('aria-pressed')).toBe('true');
        expect(library.getEffectsMode()).toBe('calm');
      });
      expect(controller.setEffectsModeMock).toHaveBeenCalledWith('calm');
      expect(screen.getByText(/Calm FX is on/)).toBeTruthy();
      expect(screen.getByText('Off in Calm FX')).toBeTruthy();
      expect(screen.getByText(/0\.41× calm/)).toBeTruthy();

      // Quick "Switch to Full" button in the Customize Effects banner restores Full FX.
      await userEvent.click(screen.getByRole('button', { name: 'Switch to Full' }));
      await vi.waitFor(() => {
        expect(fullBtn.getAttribute('aria-pressed')).toBe('true');
        expect(library.getEffectsMode()).toBe('full');
      });
      expect(controller.setEffectsModeMock).toHaveBeenCalledWith('full');
      expect(screen.queryByText(/Calm FX is on/)).toBeNull();

      // Live Themes header "FX off" clears effects while keeping the color palette.
      await userEvent.click(screen.getByRole('button', { name: 'FX off' }));
      await vi.waitFor(() => {
        expect(saved.get().id).toBe('miami-sunset');
        expect(saved.get().effects).toBeUndefined();
      });

      // Verify initSiteTheme boots cleanly into pre-persisted Calm mode on a fresh site prefix
      // and reacts live when another tab switches back to Full and Calm.
      await library.setEffectsMode('calm');
      const env = createDomEnvironment({ doc: document });
      const miamiDoc = applyLiveTheme(
        DEFAULT_THEME_DOCUMENT,
        LIVE_THEMES.find((v) => v.id === 'miami-coast')!,
      );
      await store.set(`site-calm/${THEME_DATA_KEY}`, miamiDoc);
      const siteData = new SavedData(store, 'site-calm');
      const siteLibrary = createThemeLibrary(store);
      const runtime = initSiteTheme(env, siteData, facebookThemeMapping, { library: siteLibrary });
      const button = document.createElement('button');
      document.body.append(button);
      try {
        await siteLibrary.ready;
        await vi.waitFor(() =>
          expect(document.querySelector('[data-fs-backdrop="sunset-horizon"]')).not.toBeNull(),
        );
        expect(siteLibrary.getEffectsMode()).toBe('calm');
        button.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 50, clientY: 50 }),
        );
        expect(document.querySelector(`[data-feed-sanity="${CLICK_FX_OWN_VALUE}"]`)).toBeNull();

        await library.setEffectsMode('full');
        await vi.waitFor(() => expect(siteLibrary.getEffectsMode()).toBe('full'));
        button.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 50, clientY: 50 }),
        );
        expect(document.querySelector(`[data-feed-sanity="${CLICK_FX_OWN_VALUE}"]`)).not.toBeNull();

        await library.setEffectsMode('calm');
        await vi.waitFor(() => expect(siteLibrary.getEffectsMode()).toBe('calm'));
        expect(document.querySelector(`[data-feed-sanity="${CLICK_FX_OWN_VALUE}"]`)).toBeNull();
      } finally {
        button.remove();
        runtime.dispose();
        siteLibrary.dispose();
        env.dispose();
      }
    } finally {
      library.dispose();
    }
  });
});
