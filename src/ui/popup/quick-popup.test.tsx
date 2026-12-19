import { act, cleanup, render, screen, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUPPORT_URL, WEBSITE_URL } from '../../../project';
import { CUSTOM_FILTERS_KEY, newCondition, newFilter, readFilters } from '../../core/filter-types';
import { Options } from '../../core/options';
import { EXPERIMENTAL_SITES_KEY, SITES_STORAGE_KEY } from '../../core/site-settings';
import { inMemoryStore } from '../../core/testing';
import { LIVE_THEMES } from '../../core/theme-effects';
import { WORKBENCH_TEMPLATES } from '../../core/theme-engine/workbench-templates';
import {
  applyLiveTheme,
  applyThemeDocument,
  applyThemePreset,
  createThemeLibrary,
  DEFAULT_THEME_DOCUMENT,
  isCustomImportedDocument,
  parseThemeDocument,
  readThemeDocument,
  readThemeLibraryState,
  serializeThemeSpec,
  THEME_DATA_KEY,
  THEME_FILE_FORMAT,
  THEME_LIBRARY_KEY,
} from '../../core/theming';
import { RECENT_THEMES_KEY } from '../../core/theming/recent-themes';
import { facebookSite } from '../../sites/facebook';
import { gmailSite } from '../../sites/gmail';
import { hackernewsSite } from '../../sites/hackernews';
import { instagramSite } from '../../sites/instagram';
import { redditSite } from '../../sites/reddit';
import { truthSocialSite } from '../../sites/truthsocial';
import { xSite } from '../../sites/x';
import { X_VIDEO_SPEED_KEY } from '../../sites/x/features/video-speed-model';
import { youtubeSite } from '../../sites/youtube';
import { QuickPopup } from './quick-popup';
import { detectActiveMode, SITE_QUICK_CONFIGS } from './starter-modes';

afterEach(cleanup);

function renderXPopup(
  store: ReturnType<typeof inMemoryStore>,
  {
    hiddenCount = 0,
    onPreviewTheme,
    onOpenSettings = vi.fn(),
    onOpenSiteUrl = vi.fn(),
  }: {
    readonly hiddenCount?: number;
    readonly onPreviewTheme?: (doc: ReturnType<typeof readThemeDocument> | null) => void;
    readonly onOpenSettings?: (section?: string) => void;
    readonly onOpenSiteUrl?: (url: string) => void;
  } = {},
) {
  return render(
    <QuickPopup
      store={store}
      activeTab={{
        siteId: 'x',
        displayName: 'X (Twitter)',
        storagePrefix: 'x/123',
        enabled: true,
        hiddenCount,
      }}
      {...(onPreviewTheme ? { onPreviewTheme } : {})}
      onOpenSettings={onOpenSettings}
      onOpenSiteUrl={onOpenSiteUrl}
    />,
  );
}

async function readSavedXTheme(store: ReturnType<typeof inMemoryStore>) {
  return readThemeDocument(await store.get(`x/123/${THEME_DATA_KEY}`));
}

describe('QuickPopup', () => {
  it('applies Starter Modes with Undo, site toggles, X video speed stepper, Quick Theme, Quick Mute, and deep-links', async () => {
    const store = inMemoryStore({
      'x/123/options': { x_hide_sponsored: true, x_hide_suggested: true },
    });
    const onOpenSettings = vi.fn();
    const onOpenSiteUrl = vi.fn();
    const { container } = renderXPopup(store, { hiddenCount: 7, onOpenSettings, onOpenSiteUrl });

    expect(screen.getByText('X (Twitter)')).toBeTruthy();
    expect(screen.getByText(/7 hidden here/)).toBeTruthy();
    const activeWordmark = container.querySelector('svg.fs-brand-wordmark');
    expect(activeWordmark?.getAttribute('aria-hidden')).toBe('true');

    await userEvent.click(screen.getByRole('button', { name: 'Visit Feed Sanity website' }));
    expect(onOpenSiteUrl).toHaveBeenCalledWith(WEBSITE_URL);

    await userEvent.click(screen.getByRole('button', { name: 'Keep Feed Sanity Alive' }));
    expect(onOpenSiteUrl).toHaveBeenCalledWith(SUPPORT_URL);

    // Starter Mode: Focus applies preset patch immediately and supports Undo.
    await userEvent.click(screen.getByRole('button', { name: 'Focus' }));
    await vi.waitFor(async () => {
      const saved = (await store.get('x/123/options')) as Record<string, unknown>;
      expect(saved.x_default_following).toBe(true);
      expect(saved.x_hide_grok).toBe(true);
    });
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await vi.waitFor(async () => {
      const saved = (await store.get('x/123/options')) as Record<string, unknown>;
      expect(saved.x_hide_grok).toBeUndefined();
    });

    // Inline X video speed stepper updates saved video speed.
    await userEvent.click(screen.getByRole('button', { name: 'Increase video speed' }));
    await vi.waitFor(async () => {
      expect(await store.get(`x/123/${X_VIDEO_SPEED_KEY}`)).toEqual({ rate: 1.05, custom: true });
    });

    // Quick Theme swatch updates site theme immediately.
    await userEvent.click(screen.getByRole('button', { name: 'Crimson Velvet theme' }));
    await vi.waitFor(async () => {
      expect((await readSavedXTheme(store)).id).toBe('crimson-velvet');
    });

    // Quick Mute creates a runnable Simple filter rule.
    await userEvent.type(screen.getByRole('textbox', { name: 'Quick mute keyword' }), 'spoilers');
    await userEvent.click(screen.getByRole('button', { name: 'Hide' }));
    await vi.waitFor(async () => {
      const filters = readFilters(await store.get(`x/123/${CUSTOM_FILTERS_KEY}`));
      expect(filters).toHaveLength(1);
      expect(filters[0]?.name).toBe('Mute “spoilers”');
      expect(filters[0]?.conditions[0]).toMatchObject({
        kind: 'text',
        part: 'text',
        test: 'contains',
        values: ['spoilers'],
      });
      expect(filters[0]?.actions).toEqual([
        { kind: 'hide', note: true, noteText: 'Muted “{match}”' },
      ]);
    });

    // Footer buttons deep-link to Appearance (Theme Studio), Stats for Nerds, and Filtering.
    await userEvent.click(screen.getByRole('button', { name: /Theme Studio/i }));
    expect(onOpenSettings).toHaveBeenCalledWith('Appearance');
    await userEvent.click(screen.getByRole('button', { name: 'Stats for Nerds' }));
    expect(onOpenSettings).toHaveBeenCalledWith('Stats for Nerds');
    await userEvent.click(screen.getByRole('button', { name: /All X \(Twitter\) settings/i }));
    expect(onOpenSettings).toHaveBeenCalledWith('Filtering');
  });

  it('shows active Studio Vibe strip with Full/Calm and Pause/Stop controls, clears Studio FX + vibe font on Quick Theme pick with full Undo', async () => {
    const phosphorTheme = LIVE_THEMES.find((v) => v.id === 'phosphor-rain')!;
    const phosphorDoc = applyLiveTheme(DEFAULT_THEME_DOCUMENT, phosphorTheme);
    const store = inMemoryStore({
      'x/123/options': { x_hide_sponsored: true, x_hide_suggested: true },
      [`x/123/${THEME_DATA_KEY}`]: phosphorDoc,
    });

    renderXPopup(store);

    // The running Live Theme leads the rail, marked as the one in use.
    const phosphorTile = await screen.findByRole('button', { name: 'Phosphor Rain, Live Theme' });
    await vi.waitFor(() => expect(phosphorTile.getAttribute('aria-pressed')).toBe('true'));
    const liveTiles = within(screen.getByRole('group', { name: 'Live Themes' })).getAllByRole(
      'button',
    );
    expect(liveTiles[0]).toBe(phosphorTile);

    // Theme badge sits to the left of the fixed effect controls so hover labels never shift them.
    const themeBadge = screen.getByText('Phosphor Rain', {
      selector: '.qp-theme-badge .fs-badge',
    });
    const fxGroup = screen.getByRole('group', { name: 'Live effects' });
    expect(within(fxGroup).queryByText('FX')).toBeNull();
    expect(
      within(fxGroup)
        .getAllByRole('button')
        .map((btn) => btn.textContent),
    ).toEqual(['Full', 'Calm']);
    const fullBtn = within(fxGroup).getByRole('button', { name: 'Full' });
    const calmBtn = within(fxGroup).getByRole('button', { name: 'Calm' });
    const pauseBtn = screen.getByRole('button', { name: 'Pause' });
    const stopBtn = screen.getByRole('button', { name: 'Stop' });
    expect(
      Boolean(themeBadge.compareDocumentPosition(fxGroup) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(
      Boolean(fxGroup.compareDocumentPosition(pauseBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(
      Boolean(pauseBtn.compareDocumentPosition(stopBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(fullBtn.getAttribute('aria-pressed')).toBe('true');
    expect(calmBtn.getAttribute('aria-pressed')).toBe('false');

    await userEvent.click(calmBtn);
    await vi.waitFor(async () => {
      expect(calmBtn.getAttribute('aria-pressed')).toBe('true');
      expect(readThemeLibraryState(await store.get(THEME_LIBRARY_KEY)).effectsMode).toBe('calm');
    });
    // Live Theme stays active while Calm FX is selected.
    expect(phosphorTile.getAttribute('aria-pressed')).toBe('true');

    // Undo restores Full FX cleanly.
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await vi.waitFor(async () => {
      expect(fullBtn.getAttribute('aria-pressed')).toBe('true');
      expect(readThemeLibraryState(await store.get(THEME_LIBRARY_KEY)).effectsMode).toBeUndefined();
    });

    // Pausing background motion flips effects.backdrop.paused without losing the vibe.
    await userEvent.click(pauseBtn);
    await vi.waitFor(async () => {
      expect((await readSavedXTheme(store)).effects?.backdrop?.paused).toBe(true);
    });

    // Picking a light Quick Theme clears Studio effects AND resets Phosphor Rain's mono font.
    await userEvent.click(screen.getByRole('button', { name: 'Warm Paper theme' }));
    await vi.waitFor(async () => {
      const saved = await readSavedXTheme(store);
      expect(saved.id).toBe('warm-paper');
      expect(saved.effects).toBeUndefined();
      expect(saved.typography).toBeUndefined();
    });

    // Clicking Undo restores the full previous Studio Vibe (including effects and font).
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await vi.waitFor(async () => {
      const saved = await readSavedXTheme(store);
      expect(saved.id).toBe('phosphor-rain');
      expect(saved.effects?.backdrop?.id).toBe('digital-rain');
      expect(saved.typography?.preset).toBe('mono');
    });

    // Clicking the Stop button keeps the color palette while clearing effects and vibe-owned font.
    const activeStopBtn = screen.getByRole('button', { name: 'Stop' });
    await userEvent.click(activeStopBtn);
    await vi.waitFor(async () => {
      const saved = await readSavedXTheme(store);
      expect(saved.id).toBe('hacker-terminal');
      expect(saved.effects).toBeUndefined();
      expect(saved.typography).toBeUndefined();
    });
    expect(activeStopBtn.isConnected).toBe(false);
    expect(screen.queryByRole('group', { name: 'Live effects' })).toBeNull();
  });

  it('collapses Starter Modes for customized setups and requires inline confirmation before overwriting custom settings', async () => {
    const store = inMemoryStore({
      // Customized X setup: hides Grok & sidebar, does not match Clean/Focus/Minimal.
      'x/123/options': {
        x_hide_sponsored: true,
        x_hide_suggested: false,
        x_hide_grok: true,
        x_hide_sidebar: true,
      },
    });

    renderXPopup(store);

    // Starter Modes start collapsed behind "Custom · Presets ▾" so custom users aren't exposed to accidental clobbering.
    const presetsToggle = await screen.findByRole('button', { name: /Custom · Presets/i });
    expect(screen.queryByRole('button', { name: 'Focus' })).toBeNull();

    // Expanding Presets reveals modes without modifying anything.
    await userEvent.click(presetsToggle);
    await userEvent.click(screen.getByRole('button', { name: 'Focus' }));

    // First click only arms confirmation (zero writes yet) and reports changed + hidden setting counts.
    expect(screen.getByText(/Focus: changes \d+ settings/i)).toBeTruthy();
    const stillCustom = (await store.get('x/123/options')) as Record<string, unknown>;
    expect(stillCustom.x_hide_sidebar).toBe(true);

    // Confirming via Apply writes Focus and supports Undo back to custom settings.
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await vi.waitFor(async () => {
      const saved = (await store.get('x/123/options')) as Record<string, unknown>;
      expect(saved.x_default_following).toBe(true);
      expect(saved.x_hide_sidebar).toBe(false);
    });
  });

  it('offers Pop out next to Keep Alive only when the host can pop the menu out', async () => {
    const onPopOut = vi.fn();
    const props = {
      store: inMemoryStore(),
      activeTab: null,
      onOpenSettings: vi.fn(),
      onOpenSiteUrl: vi.fn(),
    };
    const { rerender } = render(<QuickPopup {...props} onPopOut={onPopOut} />);
    const popOut = screen.getByRole('button', { name: 'Pop out' });
    const support = screen.getByRole('button', { name: 'Keep Feed Sanity Alive' });
    expect(popOut.parentElement).toBe(support.parentElement);
    await userEvent.click(popOut);
    expect(onPopOut).toHaveBeenCalledOnce();

    rerender(<QuickPopup {...props} />);
    expect(screen.queryByRole('button', { name: 'Pop out' })).toBeNull();
  });

  it('renders Supported Sites on unsupported tabs, hides disabled experimental sites, shows enabled ones, and persists toggles', async () => {
    const store = inMemoryStore();
    const onOpenSiteUrl = vi.fn();

    const { container } = render(
      <QuickPopup
        store={store}
        activeTab={null}
        onOpenSettings={vi.fn()}
        onOpenSiteUrl={onOpenSiteUrl}
      />,
    );

    const unsupportedWordmark = container.querySelector('h1 svg.fs-brand-wordmark');
    expect(unsupportedWordmark?.getAttribute('role')).toBe('img');
    expect(unsupportedWordmark?.getAttribute('aria-label')).toBe('Feed Sanity');
    await userEvent.click(screen.getByRole('button', { name: 'Visit Feed Sanity website' }));
    expect(onOpenSiteUrl).toHaveBeenCalledWith(WEBSITE_URL);

    await userEvent.click(screen.getByRole('button', { name: 'Keep Feed Sanity Alive' }));
    expect(onOpenSiteUrl).toHaveBeenCalledWith(SUPPORT_URL);
    expect(screen.getByText('Not active on this page')).toBeTruthy();
    // Production sites (Facebook, X, YouTube) appear by default; disabled experimental sites stay hidden.
    expect(screen.getByText('Facebook')).toBeTruthy();
    expect(screen.getByText('X (Twitter)')).toBeTruthy();
    expect(screen.getByText('YouTube')).toBeTruthy();
    expect(screen.queryByText('Instagram')).toBeNull();
    expect(screen.queryByText('Reddit')).toBeNull();
    expect(screen.queryByText('Gmail')).toBeNull();
    expect(screen.queryByText('Hacker News')).toBeNull();

    // Enabling an experimental site via storage makes it appear live in the unsupported tab view,
    // and toggling it off keeps the row mounted in-session (preserving focus / 1-click undo) until reopen.
    await act(() => store.set(SITES_STORAGE_KEY, { reddit: true }));
    await vi.waitFor(() => expect(screen.getByText('Reddit')).toBeTruthy());
    expect(screen.queryByText('Instagram')).toBeNull();
    const redditSwitch = screen.getByRole<HTMLInputElement>('checkbox', {
      name: /Enable Feed Sanity on Reddit/i,
    });
    expect(redditSwitch.checked).toBe(true);
    await userEvent.click(redditSwitch);
    await vi.waitFor(() => expect(redditSwitch.checked).toBe(false));
    expect(screen.getByText('Reddit')).toBeTruthy();

    const fbSwitch = screen.getByRole<HTMLInputElement>('checkbox', {
      name: /Enable Feed Sanity on Facebook/i,
    });
    expect(fbSwitch.checked).toBe(true);
    await userEvent.click(fbSwitch);

    await vi.waitFor(async () => {
      const savedSites = (await store.get(SITES_STORAGE_KEY)) as Record<string, boolean>;
      expect(savedSites.facebook).toBe(false);
    });

    const openButtons = screen.getAllByRole('button', { name: /Open/i });
    await userEvent.click(openButtons[0] as HTMLElement);
    expect(onOpenSiteUrl).toHaveBeenCalledWith('https://www.facebook.com/');
  });

  it('matches every site adapter OptionSpec contract and round-trips Clean -> Focus -> Minimal -> Focus -> Clean', () => {
    const adapters = [
      facebookSite,
      xSite,
      youtubeSite,
      instagramSite,
      redditSite,
      gmailSite,
      hackernewsSite,
      truthSocialSite,
    ];
    for (const adapter of adapters) {
      const cfg = SITE_QUICK_CONFIGS[adapter.id];
      expect(cfg, `Missing quick config for ${adapter.id}`).toBeDefined();
      if (!cfg) {
        continue;
      }

      const options = new Options(inMemoryStore(), `${adapter.id}/options`);
      for (const feature of adapter.features) {
        if (feature.options) {
          options.register(feature.options);
        }
      }
      const specs = new Map(options.list());

      for (const toggle of cfg.toggles) {
        const spec = specs.get(toggle.key);
        expect(spec, `${adapter.id} toggle ${toggle.key}`).toBeDefined();
        expect(toggle.defaultValue).toBe(spec?.default);
      }

      for (const [key, def] of Object.entries(cfg.modeDefaults)) {
        const spec = specs.get(key);
        expect(spec, `${adapter.id} modeDefault ${key}`).toBeDefined();
        expect(def).toBe(spec?.default);
      }

      // Every mode patch key must be registered and valid (including `choices`),
      // and applying `{ ...modeDefaults, ...mode.patch }` must round-trip cleanly!
      let state: Record<string, boolean | string | number> = {};
      const sequence = ['clean', 'focus', 'minimal', 'focus', 'clean'] as const;
      for (const modeId of sequence) {
        const mode = cfg.modes.find((m) => m.id === modeId);
        expect(mode).toBeDefined();
        if (!mode) {
          continue;
        }
        for (const [key, val] of Object.entries(mode.patch)) {
          const spec = specs.get(key);
          expect(spec, `${adapter.id} ${modeId} patch key ${key}`).toBeDefined();
          if (spec?.choices) {
            expect(
              spec.choices.some((choice) => choice.value === val),
              `${adapter.id} ${modeId} choice ${key}=${String(val)}`,
            ).toBe(true);
          }
        }
        state = { ...state, ...cfg.modeDefaults, ...mode.patch };
        expect(detectActiveMode(cfg.modes, state, cfg.modeDefaults)).toBe(modeId);
      }
    }
  });

  it('shows imported .fstheme.json name in the Theme badge, unpresses built-in swatches, and supports Undo', async () => {
    const parsed = parseThemeDocument({
      format: THEME_FILE_FORMAT,
      schemaVersion: 1,
      id: 'aurora-mist',
      meta: { name: 'Aurora Mist' },
      palette: {
        colorScheme: 'dark',
        background: '#09101d',
        surface: '#111c30',
        text: '#e2e8f0',
        accent: '#38bdf8',
      },
    });
    expect(parsed.ok).toBe(true);
    const importedDoc = applyThemeDocument(parsed.document!);

    const store = inMemoryStore({
      [`x/123/${THEME_DATA_KEY}`]: importedDoc,
    });
    renderXPopup(store);

    await vi.waitFor(() => expect(screen.getByText('Aurora Mist')).toBeTruthy());
    expect(
      screen.getByRole('button', { name: 'Site Default theme' }).getAttribute('aria-pressed'),
    ).toBe('false');
    expect(
      screen.getByRole('button', { name: 'Warm Paper theme' }).getAttribute('aria-pressed'),
    ).toBe('false');

    // Picking a Quick Theme replaces the imported document, and Undo restores it cleanly.
    await userEvent.click(screen.getByRole('button', { name: 'Warm Paper theme' }));
    await vi.waitFor(async () => {
      const saved = readThemeDocument(await store.get(`x/123/${THEME_DATA_KEY}`));
      expect(saved.id).toBe('warm-paper');
      expect(isCustomImportedDocument(saved)).toBe(false);
    });

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await vi.waitFor(async () => {
      const saved = readThemeDocument(await store.get(`x/123/${THEME_DATA_KEY}`));
      expect(saved.meta.name).toBe('Aurora Mist');
      expect(isCustomImportedDocument(saved)).toBe(true);
    });
  });

  it('switches saved My Themes with hover preview, toggles polarity, pauses motion, and omits Apply to all sites', async () => {
    const store = inMemoryStore();
    const lib = createThemeLibrary(store);
    const phosphorTheme = LIVE_THEMES.find((v) => v.id === 'phosphor-rain')!;
    const phosphorDoc = applyLiveTheme(DEFAULT_THEME_DOCUMENT, phosphorTheme);
    await lib.saveTheme(phosphorDoc, { name: 'Midnight Rain' });
    lib.dispose();

    const onPreviewTheme = vi.fn();
    const { unmount } = renderXPopup(store, { onPreviewTheme });

    const savedChip = await screen.findByRole('button', { name: 'Midnight Rain' });
    expect(savedChip.getAttribute('aria-pressed')).toBe('false');

    // Hover preview is off by default in Quick Popup until enabled in Appearance.
    await userEvent.hover(savedChip);
    expect(onPreviewTheme).not.toHaveBeenCalled();
    await userEvent.unhover(savedChip);

    // Enabling Live hover preview in the shared library activates live preview immediately.
    const toggleLib = createThemeLibrary(store);
    await toggleLib.setHoverPreview(true);
    toggleLib.dispose();

    // Resting on a My Themes chip previews it and names it; leaving clears the preview.
    await userEvent.hover(savedChip);
    expect(screen.getByText('Previewing · Midnight Rain')).toBeTruthy();
    await vi.waitFor(() => expect(onPreviewTheme).toHaveBeenCalledTimes(1));
    expect(onPreviewTheme.mock.calls[0]?.[0]?.meta.name).toBe('Midnight Rain');

    await userEvent.unhover(savedChip);
    expect(onPreviewTheme).toHaveBeenLastCalledWith(null);

    // Clicking applies the saved theme without sending a trailing clear on mouseleave.
    onPreviewTheme.mockClear();
    await userEvent.hover(savedChip);
    await vi.waitFor(() => expect(onPreviewTheme).toHaveBeenCalledTimes(1));
    await userEvent.click(savedChip);
    await userEvent.unhover(savedChip);
    expect(onPreviewTheme).toHaveBeenCalledTimes(1);

    await vi.waitFor(async () => {
      const saved = await readSavedXTheme(store);
      expect(saved.meta.name).toBe('Midnight Rain');
      expect(saved.effects?.backdrop?.id).toBe('digital-rain');
    });
    expect(savedChip.getAttribute('aria-pressed')).toBe('true');

    // Pausing motion keeps the backdrop name visible alongside Paused status.
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await vi.waitFor(() =>
      expect(screen.getByText('Midnight Rain · Digital Rain · Paused')).toBeTruthy(),
    );

    // Polarity flip toggles dark -> light with full Undo support.
    await userEvent.click(screen.getByRole('button', { name: 'Switch to light palette' }));
    await vi.waitFor(async () => {
      expect((await readSavedXTheme(store)).palette?.colorScheme).toBe('light');
    });
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await vi.waitFor(async () => {
      expect((await readSavedXTheme(store)).palette?.colorScheme).toBe('dark');
    });

    // The plugin menu does not render an "Apply theme to all sites" button.
    expect(screen.queryByRole('button', { name: /Apply theme to all sites/i })).toBeNull();

    // Unmounting while hovering a quick swatch clears the live preview cleanly.
    onPreviewTheme.mockClear();
    await userEvent.hover(screen.getByRole('button', { name: 'Warm Paper theme' }));
    await vi.waitFor(() => expect(onPreviewTheme).toHaveBeenCalledTimes(1));
    act(() => unmount());
    expect(onPreviewTheme).toHaveBeenLastCalledWith(null);
  });

  it('shows My Themes on unsupported tabs and broadcasts global theme on click', async () => {
    const store = inMemoryStore();
    const lib = createThemeLibrary(store);
    const phosphorTheme = LIVE_THEMES.find((v) => v.id === 'phosphor-rain')!;
    await lib.saveTheme(applyLiveTheme(DEFAULT_THEME_DOCUMENT, phosphorTheme), {
      name: 'Matrix Everywhere',
    });
    lib.dispose();

    render(
      <QuickPopup
        store={store}
        activeTab={null}
        onOpenSettings={vi.fn()}
        onOpenSiteUrl={vi.fn()}
      />,
    );

    const chip = await screen.findByRole('button', { name: 'Matrix Everywhere' });
    await userEvent.click(chip);

    await vi.waitFor(async () => {
      const libraryState = readThemeLibraryState(await store.get(THEME_LIBRARY_KEY));
      expect(libraryState.globalTheme?.document.meta.name).toBe('Matrix Everywhere');
    });
    expect(chip.getAttribute('aria-pressed')).toBe('true');
  });

  it('isolates per-key hydration so mutating a hydrated key before load resolves keeps the local choice while sibling keys still hydrate', async () => {
    const backing = inMemoryStore({
      'x/123/options': { x_hide_sponsored: true, x_hide_suggested: true, x_hide_grok: true },
      [`x/123/${THEME_DATA_KEY}`]: applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper'),
    });
    let releaseLoad!: () => void;
    const delayedStore: typeof backing = {
      get: (key) => backing.get(key),
      getMany: async (keys) => {
        if (keys.includes('x/123/options')) {
          await new Promise<void>((resolve) => {
            releaseLoad = resolve;
          });
        }
        return Object.fromEntries(
          await Promise.all(keys.map(async (k) => [k, await backing.get(k)])),
        );
      },
      set: (key, value) => backing.set(key, value),
      onChange: (key, listener) => backing.onChange(key, listener),
    };

    const onThemeChange = vi.fn();
    render(
      <QuickPopup
        store={delayedStore}
        activeTab={{
          siteId: 'x',
          displayName: 'X (Twitter)',
          storagePrefix: 'x/123',
          enabled: true,
          hiddenCount: 0,
        }}
        onThemeChange={onThemeChange}
        onOpenSettings={vi.fn()}
        onOpenSiteUrl={vi.fn()}
      />,
    );

    // Mutate themeKey (a hydrated key) while initial readStoreMany is still pending.
    await userEvent.click(screen.getByRole('button', { name: 'Catppuccin Mocha theme' }));
    expect(onThemeChange).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'catppuccin-mocha' }),
      { committed: true },
    );

    // Releasing stale initial hydration must preserve Catppuccin Mocha while still hydrating optionsKey!
    releaseLoad();
    await vi.waitFor(() => {
      expect(
        screen.getByRole<HTMLInputElement>('checkbox', { name: 'Hide Grok & drawer' }).checked,
      ).toBe(true);
    });
    expect(screen.getByText('Catppuccin Mocha')).toBeTruthy();
  });

  it('suppresses self-echoes per key while applying external updates to sibling keys immediately', async () => {
    const backing = inMemoryStore({
      'x/123/options': { x_hide_sponsored: true, x_hide_suggested: true, x_hide_grok: false },
      [`x/123/${THEME_DATA_KEY}`]: DEFAULT_THEME_DOCUMENT,
    });
    const listeners = new Map<string, Set<(oldValue: unknown, newValue: unknown) => void>>();
    const releaseRef: { current: (() => void) | null } = { current: null };
    const controlledStore: typeof backing = {
      get: (key) => backing.get(key),
      getMany: async (keys) =>
        Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await backing.get(k)]))),
      set: async (key, value) => {
        if (key === 'x/123/options') {
          await new Promise<void>((resolve) => {
            releaseRef.current = resolve;
          });
        }
        await backing.set(key, value);
      },
      onChange: (key, listener) => {
        let set = listeners.get(key);
        if (!set) {
          set = new Set();
          listeners.set(key, set);
        }
        set.add(listener);
        const unsubBacking = backing.onChange(key, listener);
        return () => {
          set.delete(listener);
          unsubBacking?.();
        };
      },
    };
    const emitExternal = (key: string, value: unknown): void => {
      for (const listener of listeners.get(key) ?? []) {
        listener(undefined, value);
      }
    };

    render(
      <QuickPopup
        store={controlledStore}
        activeTab={{
          siteId: 'x',
          displayName: 'X (Twitter)',
          storagePrefix: 'x/123',
          enabled: true,
          hiddenCount: 0,
        }}
        onOpenSettings={vi.fn()}
        onOpenSiteUrl={vi.fn()}
      />,
    );

    const grokToggle = await screen.findByRole<HTMLInputElement>('checkbox', {
      name: 'Hide Grok & drawer',
    });
    expect(grokToggle.checked).toBe(false);

    // Start an optionsKey write that stays in-flight.
    await userEvent.click(grokToggle);
    expect(grokToggle.checked).toBe(true);
    await vi.waitFor(() => expect(releaseRef.current).not.toBeNull());

    // While optionsKey is saving:
    // 1. A stale echo on optionsKey must be suppressed (toggle stays checked).
    emitExternal('x/123/options', {
      x_hide_sponsored: true,
      x_hide_suggested: true,
      x_hide_grok: false,
    });
    expect(grokToggle.checked).toBe(true);

    // 2. An external update on sibling themeKey must apply immediately.
    emitExternal(`x/123/${THEME_DATA_KEY}`, applyThemePreset(DEFAULT_THEME_DOCUMENT, 'nord-frost'));
    await vi.waitFor(() => expect(screen.getByText('Nord Frost')).toBeTruthy());

    // 3. Once the optionsKey save completes, subsequent external optionsKey updates apply again.
    releaseRef.current?.();
    await vi.waitFor(async () => {
      const saved = (await backing.get('x/123/options')) as Record<string, unknown>;
      expect(saved.x_hide_grok).toBe(true);
    });
    emitExternal('x/123/options', {
      x_hide_sponsored: true,
      x_hide_suggested: true,
      x_hide_grok: false,
    });
    await vi.waitFor(() => expect(grokToggle.checked).toBe(false));
  });

  it('appends Quick Mute filters after allowlists, normalizes Instagram @account, and hides X Video Speed when disabled', async () => {
    const allowlist = newFilter({
      name: 'Keep friend',
      stopAfter: true,
      conditions: [{ ...newCondition('author'), values: ['alice'] }],
      actions: [{ kind: 'keep' }],
    });
    const igKey = `instagram/1/${CUSTOM_FILTERS_KEY}`;
    const igStore = inMemoryStore({ [igKey]: [allowlist] });
    render(
      <QuickPopup
        store={igStore}
        activeTab={{
          siteId: 'instagram',
          displayName: 'Instagram',
          storagePrefix: 'instagram/1',
          enabled: true,
          hiddenCount: 0,
        }}
        onOpenSettings={vi.fn()}
        onOpenSiteUrl={vi.fn()}
      />,
    );

    await userEvent.type(screen.getByRole('textbox', { name: 'Quick mute keyword' }), '@spammer');
    await userEvent.click(screen.getByRole('button', { name: 'Hide' }));
    await vi.waitFor(async () => {
      const filters = readFilters(await igStore.get(igKey));
      expect(filters).toHaveLength(2);
      expect(filters[0]?.name).toBe('Keep friend');
      expect(filters[1]?.conditions[0]).toMatchObject({ part: 'author', values: ['spammer'] });
    });

    // Undo removes exactly the muted filter (matched by id) and keeps the allowlist.
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await vi.waitFor(async () => {
      expect(readFilters(await igStore.get(igKey))).toEqual([allowlist]);
    });

    cleanup();

    // X Video Speed stepper stays hidden when `x_video_speed` is disabled.
    const xStore = inMemoryStore({
      'x/123/options': { x_video_speed: false },
    });
    renderXPopup(xStore);
    await vi.waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Video playback speed' })).toBeNull(),
    );

    cleanup();

    // Reddit Quick Mute extracts bare hostname for full URLs routed to `domain`.
    const redditStore = inMemoryStore();
    render(
      <QuickPopup
        store={redditStore}
        activeTab={{
          siteId: 'reddit',
          displayName: 'Reddit',
          storagePrefix: 'reddit/1',
          enabled: true,
          hiddenCount: 0,
        }}
        onOpenSettings={vi.fn()}
        onOpenSiteUrl={vi.fn()}
      />,
    );
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Quick mute keyword' }),
      'https://www.youtube.com/watch?v=123',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Hide' }));
    await vi.waitFor(async () => {
      const filters = readFilters(await redditStore.get(`reddit/1/${CUSTOM_FILTERS_KEY}`));
      expect(filters[0]?.conditions[0]).toMatchObject({ part: 'domain', values: ['youtube.com'] });
    });
  });

  it('shows permission recovery card, hides Show beta until enabled in Sites, and opens full settings from unsupported tabs', async () => {
    const store = inMemoryStore();
    const onRequestAccess = vi.fn(() => Promise.resolve(true));
    const onRetryConnect = vi.fn();
    const onReloadTab = vi.fn();
    const onOpenSettings = vi.fn();

    render(
      <QuickPopup
        store={store}
        activeTab={null}
        unattachedTab={{
          siteId: 'facebook',
          displayName: 'Facebook',
          origins: ['*://*.facebook.com/*'],
        }}
        onRequestAccess={onRequestAccess}
        onRetryConnect={onRetryConnect}
        onReloadTab={onReloadTab}
        onOpenSettings={onOpenSettings}
        onOpenSiteUrl={vi.fn()}
      />,
    );

    expect(screen.getByText('Permission needed on Facebook')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    expect(onRequestAccess).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetryConnect).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Reload tab' }));
    expect(onReloadTab).toHaveBeenCalledTimes(1);

    // Unsupported-tab footer opens standalone full settings and Theme Studio.
    await userEvent.click(screen.getByRole('button', { name: /All settings/i }));
    expect(onOpenSettings).toHaveBeenCalledWith();
    await userEvent.click(screen.getByRole('button', { name: /Theme Studio/i }));
    expect(onOpenSettings).toHaveBeenCalledWith('Appearance');

    // "Show beta" stays completely hidden until experimental sites are opted into from the Sites tab.
    expect(screen.queryByRole('button', { name: 'Show beta' })).toBeNull();
    expect(screen.queryByText('Instagram')).toBeNull();

    // Once experimental sites are unlocked via the Sites tab, "Show beta" appears and toggles beta rows.
    await act(() => store.set(EXPERIMENTAL_SITES_KEY, true));
    const showBeta = await screen.findByRole('button', { name: 'Show beta' });
    await userEvent.click(showBeta);
    expect(screen.getByText('Instagram')).toBeTruthy();
    expect(screen.getByText('Reddit')).toBeTruthy();
    expect(screen.getByText('Gmail')).toBeTruthy();

    // Disabling experimental sites opt-in removes "Show beta" and hides disabled beta rows again.
    await act(() => store.set(EXPERIMENTAL_SITES_KEY, false));
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Show beta' })).toBeNull());
    expect(screen.queryByText('Instagram')).toBeNull();
  });

  it('shows Studio bar and clears v2 engineSpec effects cleanly when clicking Stop', async () => {
    const starlightSpec = WORKBENCH_TEMPLATES.find((t) => t.id === 'starlight-rain')!.spec;
    const starlightDoc = parseThemeDocument(serializeThemeSpec(starlightSpec)).document!;
    const store = inMemoryStore({
      'x/123/options': { x_hide_sponsored: true },
      [`x/123/${THEME_DATA_KEY}`]: starlightDoc,
    });

    renderXPopup(store);

    await vi.waitFor(() => expect(screen.getByText('Starlight Rain · Live')).toBeTruthy());
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));

    await vi.waitFor(async () => {
      const updated = await readSavedXTheme(store);
      expect(updated.effects).toBeUndefined();
      expect(updated.engineSpec).toBeUndefined();
      expect(updated.palette).toEqual(starlightDoc.palette);
    });
  });

  it('applies a Live Theme from the rail with its shader, remembers it, and leads with it next time', async () => {
    // Pin an off-season date so seasonal promotion (Dec 1-25) does not reorder the rail.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15));
    try {
      const store = inMemoryStore({ 'x/123/options': { x_hide_sponsored: true } });
      const onOpenSettings = vi.fn();
      const { unmount } = renderXPopup(store, { onOpenSettings });

      const rail = await screen.findByRole('group', { name: 'Live Themes' });
      const tileNames = (): (string | null)[] =>
        within(rail)
          .getAllByRole('button')
          .map((button) => button.getAttribute('aria-label') ?? button.textContent);
      expect(tileNames()).toEqual([
        ...LIVE_THEMES.slice(0, 6).map((liveTheme) => `${liveTheme.name}, Live Theme`),
        `All ${LIVE_THEMES.length}Live Themes`,
      ]);

      // Event Horizon is a shader scene: the menu loads the shader source before applying.
      const eventHorizon = within(rail).getByRole('button', { name: 'Event Horizon, Live Theme' });
      expect(eventHorizon.getAttribute('aria-pressed')).toBe('false');
      await userEvent.click(eventHorizon);
      await vi.waitFor(async () => {
        const saved = await readSavedXTheme(store);
        expect(saved.id).toBe('event-horizon');
        expect(saved.effects?.backdrop?.id).toBe('custom-shader');
        expect(saved.effects?.backdrop?.shader).toBeTruthy();
      });
      expect(eventHorizon.getAttribute('aria-pressed')).toBe('true');
      // The order holds still while the menu is in use, and catches up once it loses focus.
      expect(tileNames()[0]).toBe('Luminous Tide, Live Theme');
      act(() => {
        globalThis.dispatchEvent(new Event('blur'));
      });
      expect(tileNames()[0]).toBe('Event Horizon, Live Theme');
      await vi.waitFor(async () => {
        expect(await store.get(RECENT_THEMES_KEY)).toEqual(['live:event-horizon']);
      });

      // A plain color clears the scene; Undo brings the whole Live Theme back.
      await userEvent.click(screen.getByRole('button', { name: 'Warm Paper theme' }));
      await vi.waitFor(async () => expect((await readSavedXTheme(store)).id).toBe('warm-paper'));
      expect(screen.queryByRole('group', { name: 'Live effects' })).toBeNull();

      // The end caps of both rows lead to Theme Studio.
      await userEvent.click(within(rail).getByRole('button', { name: /All \d+\s*Live Themes/ }));
      await userEvent.click(screen.getByRole('button', { name: 'All color themes' }));
      expect(onOpenSettings.mock.calls).toEqual([['Appearance'], ['Appearance']]);

      // Next time the menu opens, what was applied last leads each row.
      await vi.waitFor(async () => {
        expect(await store.get(RECENT_THEMES_KEY)).toEqual([
          'preset:warm-paper',
          'live:event-horizon',
        ]);
      });
      act(() => unmount());
      renderXPopup(store);
      const reopenedRail = await screen.findByRole('group', { name: 'Live Themes' });
      await vi.waitFor(() =>
        expect(within(reopenedRail).getAllByRole('button')[0]?.getAttribute('aria-label')).toBe(
          'Event Horizon, Live Theme',
        ),
      );
      const colors = within(screen.getByRole('group', { name: 'Color themes' })).getAllByRole(
        'button',
      );
      expect(colors.slice(0, 2).map((button) => button.getAttribute('aria-label'))).toEqual([
        'Site Default theme',
        'Warm Paper theme',
      ]);
      expect(colors[1]?.getAttribute('aria-pressed')).toBe('true');
    } finally {
      vi.useRealTimers();
    }
  });

  it('previews a Live Theme by its colors first and starts the scene only when the pointer rests', async () => {
    const store = inMemoryStore({ 'x/123/options': { x_hide_sponsored: true } });
    const lib = createThemeLibrary(store);
    await lib.setHoverPreview(true);
    lib.dispose();
    const onPreviewTheme = vi.fn();
    renderXPopup(store, { onPreviewTheme });

    const sweetShop = await screen.findByRole('button', { name: 'Sweet Shop, Live Theme' });
    const coralLagoon = screen.getByRole('button', { name: 'Coral Lagoon, Live Theme' });
    await vi.waitFor(() => expect(screen.getByText('Site Default')).toBeTruthy());

    // Crossing a tile on the way elsewhere previews nothing.
    await userEvent.hover(coralLagoon);
    await userEvent.hover(sweetShop);
    expect(screen.getByText('Previewing · Sweet Shop')).toBeTruthy();
    expect(onPreviewTheme).not.toHaveBeenCalled();

    // Resting shows the colors, then the animated scene.
    await vi.waitFor(() => expect(onPreviewTheme).toHaveBeenCalledTimes(1));
    expect(onPreviewTheme.mock.calls[0]?.[0]?.id).toBe('sweet-shop');
    expect(onPreviewTheme.mock.calls[0]?.[0]?.effects).toBeUndefined();
    await vi.waitFor(() => expect(onPreviewTheme).toHaveBeenCalledTimes(2));
    expect(onPreviewTheme.mock.calls[1]?.[0]?.effects?.backdrop?.id).toBe('penny-candy');

    await userEvent.unhover(sweetShop);
    expect(onPreviewTheme).toHaveBeenLastCalledWith(null);
    expect(screen.queryByText('Previewing · Sweet Shop')).toBeNull();

    // Keyboard focus shows the colors and never starts the scene.
    onPreviewTheme.mockClear();
    act(() => coralLagoon.focus());
    await vi.waitFor(() => expect(onPreviewTheme).toHaveBeenCalledTimes(1));
    expect(onPreviewTheme.mock.calls[0]?.[0]?.effects).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(onPreviewTheme).toHaveBeenCalledTimes(1);
  });

  it('guards optimistic Live effects mode against stale in-flight echoes and rolls back on write failure', async () => {
    const luminous = LIVE_THEMES.find((vibe) => vibe.id === 'luminous-tide')!;
    const backing = inMemoryStore({
      'x/123/options': { x_hide_sponsored: true },
      [`x/123/${THEME_DATA_KEY}`]: applyLiveTheme(DEFAULT_THEME_DOCUMENT, luminous),
    });
    const listeners = new Map<string, Set<(oldValue: unknown, newValue: unknown) => void>>();
    let pendingWrite: { resolve: () => void; reject: (err: Error) => void } | null = null;
    let shouldDefer = false;
    const controlledStore: typeof backing = {
      get: (key) => backing.get(key),
      getMany: async (keys) =>
        Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await backing.get(k)]))),
      set: async (key, value) => {
        if (key === THEME_LIBRARY_KEY && shouldDefer) {
          await new Promise<void>((resolve, reject) => {
            pendingWrite = { resolve, reject };
          });
        }
        await backing.set(key, value);
      },
      onChange: (key, listener) => {
        let set = listeners.get(key);
        if (!set) {
          set = new Set();
          listeners.set(key, set);
        }
        set.add(listener);
        const unsubBacking = backing.onChange(key, listener);
        return () => {
          set.delete(listener);
          unsubBacking?.();
        };
      },
    };
    const emitExternal = (key: string, value: unknown): void => {
      for (const listener of listeners.get(key) ?? []) {
        listener(undefined, value);
      }
    };

    renderXPopup(controlledStore);
    const effectsGroup = await screen.findByRole('group', { name: 'Live effects' });
    const fullBtn = within(effectsGroup).getByRole('button', { name: 'Full' });
    const calmBtn = within(effectsGroup).getByRole('button', { name: 'Calm' });
    expect(fullBtn.getAttribute('aria-pressed')).toBe('true');

    // Start a deferred Calm write and emit a stale 'full' change before it resolves.
    shouldDefer = true;
    await userEvent.click(calmBtn);
    expect(calmBtn.getAttribute('aria-pressed')).toBe('true');
    await vi.waitFor(() => expect(pendingWrite).not.toBeNull());

    act(() => {
      emitExternal(THEME_LIBRARY_KEY, { version: 1, themes: [], effectsMode: 'full' });
    });
    expect(calmBtn.getAttribute('aria-pressed')).toBe('true');

    // Finish the Calm write and confirm it settles cleanly in Calm.
    act(() => {
      pendingWrite?.resolve();
      pendingWrite = null;
    });
    await vi.waitFor(async () => {
      expect(readThemeLibraryState(await backing.get(THEME_LIBRARY_KEY)).effectsMode).toBe('calm');
    });
    expect(calmBtn.getAttribute('aria-pressed')).toBe('true');

    // A rejected Full write rolls aria-pressed back to the persisted Calm state.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await userEvent.click(fullBtn);
      expect(fullBtn.getAttribute('aria-pressed')).toBe('true');
      await vi.waitFor(() => expect(pendingWrite).not.toBeNull());
      act(() => {
        pendingWrite?.reject(new Error('quota exceeded'));
        pendingWrite = null;
      });
      await vi.waitFor(() => expect(calmBtn.getAttribute('aria-pressed')).toBe('true'));
      expect(fullBtn.getAttribute('aria-pressed')).toBe('false');
    } finally {
      consoleError.mockRestore();
    }
  });

  it('shows a diagnostics alert banner when activeTab reports a failure or tripped runaway guard', async () => {
    const store = inMemoryStore({ 'x/123/options': { x_hide_sponsored: true } });
    const onOpenSettings = vi.fn();

    const { rerender } = render(
      <QuickPopup
        store={store}
        activeTab={{
          siteId: 'x',
          displayName: 'X (Twitter)',
          storagePrefix: 'x/123',
          enabled: true,
          hiddenCount: 2,
          failed: true,
        }}
        onOpenSettings={onOpenSettings}
        onOpenSiteUrl={vi.fn()}
      />,
    );

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('stopped with errors');
    await userEvent.click(within(alert).getByRole('button', { name: 'Diagnostics' }));
    expect(onOpenSettings).toHaveBeenCalledWith('Diagnostics');

    rerender(
      <QuickPopup
        store={store}
        activeTab={{
          siteId: 'x',
          displayName: 'X (Twitter)',
          storagePrefix: 'x/123',
          enabled: true,
          hiddenCount: 2,
          guardTripped: true,
        }}
        onOpenSettings={onOpenSettings}
        onOpenSiteUrl={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('auto-paused');

    await act(() => store.set(SITES_STORAGE_KEY, { x: false }));
    await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
