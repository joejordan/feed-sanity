import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CurrentMode } from '../../core/onboarding';
import type { SiteAccessClient } from '../../core/site-access';
import type { CurrentTheme } from '../../core/theming/current-theme';
import type { OnboardingAppProps } from './onboarding-app';
import { createSiteSettings } from '../../core/site-settings';
import { inMemoryStore } from '../../core/testing';
import { LIVE_THEMES } from '../../core/theme-effects/live-themes';
import {
  applyThemePreset,
  DEFAULT_THEME_DOCUMENT,
  liveThemeToDocument,
  readThemeDocument,
} from '../../core/theming/config';
import { createThemeLibrary } from '../../core/theming/library';
import { OnboardingApp } from './onboarding-app';

const memoryStore = inMemoryStore;

afterEach(cleanup);

describe('OnboardingApp', () => {
  it('walks through every step and commits choices', async () => {
    const store = memoryStore();
    const siteSettings = createSiteSettings(store);
    const themeLibrary = createThemeLibrary(store);
    await Promise.all([siteSettings.ready, themeLibrary.ready]);

    const onPreviewTheme = vi.fn();
    const onCommitSetup = vi.fn().mockResolvedValue(undefined);
    const onOpenUrl = vi.fn();
    const onOpenSettings = vi.fn();
    const onFinish = vi.fn();

    render(
      <OnboardingApp
        siteSettings={siteSettings}
        themeLibrary={themeLibrary}
        browserTarget="chrome"
        onPreviewTheme={onPreviewTheme}
        onCommitSetup={onCommitSetup}
        onOpenUrl={onOpenUrl}
        onOpenSettings={onOpenSettings}
        onFinish={onFinish}
      />,
    );

    // Step 1: Welcome
    expect(screen.getByRole('heading', { name: /Your feed, minus the noise/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start setup' }));

    // Step 2: Sites
    expect(screen.getByRole('heading', { name: 'Where do you want some quiet?' })).toBeTruthy();
    const ytToggle = screen.getByRole('checkbox', { name: 'Enable Feed Sanity on YouTube' });
    expect((ytToggle as HTMLInputElement).checked).toBe(true);
    fireEvent.click(ytToggle);
    await waitFor(() => expect(siteSettings.isEnabled('youtube')).toBe(false));

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    // Step 3: Mode, with the sample feed following the choice
    expect(screen.getByRole('heading', { name: 'How quiet should it get?' })).toBeTruthy();
    expect(screen.getByText('The same feed on Clean, with 3 things hidden')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Focus' }));
    expect(screen.getByText('The same feed on Focus, with 5 things hidden')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    // Step 4: Theme
    expect(screen.getByRole('heading', { name: 'Want a change of scenery?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Midnight Slate/i }));
    expect(onPreviewTheme).toHaveBeenCalledWith(expect.objectContaining({ id: 'midnight-slate' }));

    fireEvent.click(screen.getByRole('button', { name: 'Save and finish' }));

    // Step 5: Done
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /Enjoy the quiet/i })).toBeTruthy(),
    );
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H1'));
    expect(screen.getByText(/puzzle piece in your toolbar/i)).toBeTruthy();
    expect(
      screen.getByText('Focus mode is on for 4 sites, with the Midnight Slate theme.'),
    ).toBeTruthy();
    expect(onCommitSetup).toHaveBeenCalledWith('focus');
    expect(themeLibrary.getGlobalTheme()?.document.id).toBe('midnight-slate');

    // Launch an enabled site and click Open Settings / Done
    fireEvent.click(screen.getByRole('button', { name: 'Facebook' }));
    expect(onOpenUrl).toHaveBeenCalledWith('https://www.facebook.com/');

    fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onFinish).toHaveBeenCalledTimes(1);

    siteSettings.dispose?.();
    themeLibrary.dispose();
  });

  it('requests runtime host access when enabling an experimental site', async () => {
    const store = memoryStore();
    const siteSettings = createSiteSettings(store);
    const themeLibrary = createThemeLibrary(store);
    await Promise.all([siteSettings.ready, themeLibrary.ready]);

    const missing = new Set<string>(['reddit']);
    const accessListeners = new Set<() => void>();
    const siteAccess: SiteAccessClient = {
      missing: () => missing,
      request: vi.fn(async (siteId: string) => {
        missing.delete(siteId);
        for (const listener of accessListeners) {
          listener();
        }
        return true;
      }),
      onChange: (listener) => {
        accessListeners.add(listener);
        return () => accessListeners.delete(listener);
      },
    };

    render(
      <OnboardingApp
        siteSettings={siteSettings}
        themeLibrary={themeLibrary}
        siteAccess={siteAccess}
        browserTarget="firefox"
        onCommitSetup={vi.fn().mockResolvedValue(undefined)}
        onOpenUrl={vi.fn()}
        onOpenSettings={vi.fn()}
        onFinish={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start setup' }));
    fireEvent.click(screen.getByRole('checkbox', { name: "Show sites we're still testing" }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable Feed Sanity on Reddit' }));

    await waitFor(() => {
      expect(siteAccess.request).toHaveBeenCalledWith('reddit');
      expect(siteSettings.isEnabled('reddit')).toBe(true);
    });

    siteSettings.dispose?.();
    themeLibrary.dispose();
  });

  it('calls onFinish immediately when Skip setup is clicked without committing mode overrides', async () => {
    const store = memoryStore();
    const siteSettings = createSiteSettings(store);
    const themeLibrary = createThemeLibrary(store);
    await Promise.all([siteSettings.ready, themeLibrary.ready]);

    const onCommitSetup = vi.fn().mockResolvedValue(undefined);
    const onFinish = vi.fn();

    render(
      <OnboardingApp
        siteSettings={siteSettings}
        themeLibrary={themeLibrary}
        onCommitSetup={onCommitSetup}
        onOpenUrl={vi.fn()}
        onOpenSettings={vi.fn()}
        onFinish={onFinish}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Skip setup' }));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onCommitSetup).not.toHaveBeenCalled();

    siteSettings.dispose?.();
    themeLibrary.dispose();
  });

  it('keeps an experimental site off and shows declined status when host permission is denied', async () => {
    const store = memoryStore();
    const siteSettings = createSiteSettings(store);
    const themeLibrary = createThemeLibrary(store);
    await Promise.all([siteSettings.ready, themeLibrary.ready]);

    const missing = new Set<string>(['reddit']);
    const siteAccess: SiteAccessClient = {
      missing: () => missing,
      request: vi.fn().mockResolvedValue(false),
      onChange: () => () => undefined,
    };

    render(
      <OnboardingApp
        siteSettings={siteSettings}
        themeLibrary={themeLibrary}
        siteAccess={siteAccess}
        onCommitSetup={vi.fn().mockResolvedValue(undefined)}
        onOpenUrl={vi.fn()}
        onOpenSettings={vi.fn()}
        onFinish={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start setup' }));
    fireEvent.click(screen.getByRole('checkbox', { name: "Show sites we're still testing" }));
    const redditSwitch = screen.getByRole('checkbox', { name: 'Enable Feed Sanity on Reddit' });
    fireEvent.click(redditSwitch);

    await waitFor(() => {
      expect(siteAccess.request).toHaveBeenCalledWith('reddit');
      expect(screen.getByRole('status').textContent).toContain(
        "Your browser didn't allow access to Reddit, so it stays off.",
      );
    });
    expect(siteSettings.isEnabled('reddit')).toBe(false);
    expect((redditSwitch as HTMLInputElement).checked).toBe(false);

    siteSettings.dispose?.();
    themeLibrary.dispose();
  });

  it('reverts a session-applied theme when going back and choosing No theme', async () => {
    const store = memoryStore();
    const siteSettings = createSiteSettings(store);
    const themeLibrary = createThemeLibrary(store);
    await Promise.all([siteSettings.ready, themeLibrary.ready]);

    render(
      <OnboardingApp
        siteSettings={siteSettings}
        themeLibrary={themeLibrary}
        onCommitSetup={vi.fn().mockResolvedValue(undefined)}
        onOpenUrl={vi.fn()}
        onOpenSettings={vi.fn()}
        onFinish={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: /Midnight Slate/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Save and finish' }));

    await waitFor(() => expect(themeLibrary.getGlobalTheme()?.document.id).toBe('midnight-slate'));
    await screen.findByRole('heading', { name: /Enjoy the quiet/i });

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: /No theme/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Save and finish' }));

    await waitFor(() => expect(themeLibrary.getGlobalTheme()?.document.id).toBe('default'));

    siteSettings.dispose?.();
    themeLibrary.dispose();
  });

  it('surfaces an inline alert without advancing if saving setup choices fails', async () => {
    const store = memoryStore();
    const siteSettings = createSiteSettings(store);
    const themeLibrary = createThemeLibrary(store);
    await Promise.all([siteSettings.ready, themeLibrary.ready]);

    render(
      <OnboardingApp
        siteSettings={siteSettings}
        themeLibrary={themeLibrary}
        onCommitSetup={vi.fn().mockRejectedValue(new Error('quota'))}
        onOpenUrl={vi.fn()}
        onOpenSettings={vi.fn()}
        onFinish={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save and finish' }));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(/Your choices didn't save/i),
    );
    expect(screen.getByRole('heading', { name: 'Want a change of scenery?' })).toBeTruthy();

    siteSettings.dispose?.();
    themeLibrary.dispose();
  });

  it('shows the sample feed at its noisiest, then settles it, on the welcome step', async () => {
    vi.useFakeTimers();
    try {
      const store = memoryStore();
      const siteSettings = createSiteSettings(store);
      const themeLibrary = createThemeLibrary(store);
      render(
        <OnboardingApp
          siteSettings={siteSettings}
          themeLibrary={themeLibrary}
          onCommitSetup={vi.fn().mockResolvedValue(undefined)}
          onOpenUrl={vi.fn()}
          onOpenSettings={vi.fn()}
          onFinish={vi.fn()}
        />,
      );
      expect(screen.getByText('A sample feed, before')).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(screen.getByText('The same feed on Clean, with 3 things hidden')).toBeTruthy();
      siteSettings.dispose?.();
      themeLibrary.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells Safari users to allow the extension before anything else', async () => {
    const store = memoryStore();
    const siteSettings = createSiteSettings(store);
    const themeLibrary = createThemeLibrary(store);
    await Promise.all([siteSettings.ready, themeLibrary.ready]);

    render(
      <OnboardingApp
        siteSettings={siteSettings}
        themeLibrary={themeLibrary}
        browserTarget="safari"
        onCommitSetup={vi.fn().mockResolvedValue(undefined)}
        onOpenUrl={vi.fn()}
        onOpenSettings={vi.fn()}
        onFinish={vi.fn()}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Let Feed Sanity run in Safari' })).toBeTruthy();

    siteSettings.dispose?.();
    themeLibrary.dispose();
  });

  /** Renders the guide on fresh stores. `rerender` takes the props that change. */
  async function renderGuide(initial: Partial<OnboardingAppProps>) {
    const store = memoryStore();
    const siteSettings = createSiteSettings(store);
    const themeLibrary = createThemeLibrary(store);
    await Promise.all([siteSettings.ready, themeLibrary.ready]);
    const onPreviewTheme = vi.fn();
    const onCommitSetup = vi.fn().mockResolvedValue(undefined);
    const guide = (props: Partial<OnboardingAppProps>) => (
      <OnboardingApp
        siteSettings={siteSettings}
        themeLibrary={themeLibrary}
        onPreviewTheme={onPreviewTheme}
        onCommitSetup={onCommitSetup}
        onOpenUrl={vi.fn()}
        onOpenSettings={vi.fn()}
        onFinish={vi.fn()}
        {...props}
      />
    );
    const view = render(guide(initial));
    return {
      themeLibrary,
      onPreviewTheme,
      onCommitSetup,
      rerender: (props: Partial<OnboardingAppProps>) => view.rerender(guide(props)),
    };
  }

  describe('when the sites already have settings', () => {
    async function openModeStep(currentMode: CurrentMode) {
      const { onCommitSetup } = await renderGuide({ currentMode });
      fireEvent.click(screen.getByRole('button', { name: 'Start setup' }));
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      return onCommitSetup;
    }
    const pressedMode = () => screen.getByRole('button', { pressed: true });
    const saveFromModeStep = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save and finish' }));
    };

    it('saves the suggested mode on a new install, where the defaults hide less', async () => {
      const onCommitSetup = await openModeStep('none');
      expect(pressedMode()).toBe(screen.getByRole('button', { name: 'Clean' }));
      expect(screen.queryByRole('button', { name: 'Keep my settings' })).toBeNull();
      saveFromModeStep();
      await waitFor(() => expect(screen.getByText('Clean mode is on for 5 sites.')).toBeTruthy());
      expect(onCommitSetup).toHaveBeenCalledExactlyOnceWith('clean');
    });

    it('starts on their mode and changes nothing when none is picked', async () => {
      const onCommitSetup = await openModeStep('focus');
      expect(pressedMode()).toBe(screen.getByRole('button', { name: 'Focus' }));
      expect(screen.queryByRole('button', { name: 'Keep my settings' })).toBeNull();
      saveFromModeStep();
      await waitFor(() => expect(screen.getByText('Focus mode is on for 5 sites.')).toBeTruthy());
      expect(onCommitSetup).toHaveBeenCalledExactlyOnceWith(null);
    });

    it('keeps settings no mode matches until a mode is saved over them', async () => {
      const onCommitSetup = await openModeStep('custom');
      expect(pressedMode()).toBe(screen.getByRole('button', { name: 'Keep my settings' }));
      expect(screen.getByText('A sample feed with 3 things hidden')).toBeTruthy();

      // Trying a mode and going back to the settings picks nothing.
      fireEvent.click(screen.getByRole('button', { name: 'Calm' }));
      fireEvent.click(screen.getByRole('button', { name: 'Keep my settings' }));
      saveFromModeStep();
      await waitFor(() =>
        expect(screen.getByText('Your own settings stay on for 5 sites.')).toBeTruthy(),
      );
      expect(onCommitSetup).toHaveBeenLastCalledWith(null);

      fireEvent.click(screen.getByRole('button', { name: 'Step 3 of 5: Mode' }));
      fireEvent.click(screen.getByRole('button', { name: 'Calm' }));
      saveFromModeStep();
      await waitFor(() => expect(screen.getByText('Calm mode is on for 5 sites.')).toBeTruthy());
      expect(onCommitSetup).toHaveBeenLastCalledWith('calm');

      fireEvent.click(screen.getByRole('button', { name: 'Step 3 of 5: Mode' }));
      expect(pressedMode()).toBe(screen.getByRole('button', { name: 'Calm' }));
      expect(screen.queryByRole('button', { name: 'Keep my settings' })).toBeNull();
      // Saved already, so passing through again writes nothing.
      saveFromModeStep();
      await waitFor(() => expect(onCommitSetup).toHaveBeenLastCalledWith(null));
    });
  });

  describe('when the sites already wear a theme', () => {
    async function openThemeStep(currentTheme: CurrentTheme) {
      const { themeLibrary, rerender, ...mocks } = await renderGuide({ currentTheme });
      fireEvent.click(screen.getByRole('button', { name: 'Start setup' }));
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      return {
        ...mocks,
        applyToAllSites: vi.spyOn(themeLibrary, 'applyToAllSites'),
        /** What switching a site on or off does to the theme the enabled sites wear. */
        changeCurrentTheme: (theme: CurrentTheme) => rerender({ currentTheme: theme }),
      };
    }

    const pressed = () =>
      screen
        .getAllByRole('button', { pressed: true })
        .map((button) => button.querySelector('.ob-theme-name')?.textContent);
    const liveNames = () =>
      within(screen.getByRole('region', { name: 'Live Themes' }))
        .getAllByRole('button')
        .flatMap((button) => button.querySelector('.ob-theme-name')?.textContent ?? []);
    const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save and finish' }));
    const slate = readThemeDocument(applyThemePreset(DEFAULT_THEME_DOCUMENT, 'midnight-slate'));

    it('preselects it and leaves it alone when nothing is picked', async () => {
      const { applyToAllSites } = await openThemeStep({ kind: 'shared', document: slate });
      expect(pressed()).toEqual(['Midnight Slate']);
      expect(screen.getAllByRole('button', { name: /Midnight Slate/ })).toHaveLength(1);
      save();
      await waitFor(() => expect(screen.getByText(/with the Midnight Slate theme/)).toBeTruthy());
      expect(applyToAllSites).not.toHaveBeenCalled();
    });

    it('removes it when No theme is picked', async () => {
      const { applyToAllSites } = await openThemeStep({ kind: 'shared', document: slate });
      fireEvent.click(screen.getByRole('button', { name: /No theme/ }));
      save();
      await waitFor(() => expect(screen.getByText('Clean mode is on for 5 sites.')).toBeTruthy());
      expect(applyToAllSites).toHaveBeenCalledExactlyOnceWith(DEFAULT_THEME_DOCUMENT);
    });

    it('writes No theme when picked, even if no enabled site has a theme', async () => {
      const { applyToAllSites } = await openThemeStep({ kind: 'none' });
      expect(pressed()).toEqual(['No theme']);
      fireEvent.click(screen.getByRole('button', { name: /No theme/ }));
      save();
      await waitFor(() => expect(screen.getByText('Clean mode is on for 5 sites.')).toBeTruthy());
      expect(applyToAllSites).toHaveBeenCalledExactlyOnceWith(DEFAULT_THEME_DOCUMENT);
    });

    it('follows the enabled sites until a tile is picked, then keeps the pick', async () => {
      const { applyToAllSites, onPreviewTheme, changeCurrentTheme } = await openThemeStep({
        kind: 'none',
      });
      changeCurrentTheme({ kind: 'shared', document: slate });
      expect(pressed()).toEqual(['Midnight Slate']);
      await waitFor(() =>
        expect(onPreviewTheme).toHaveBeenLastCalledWith(
          expect.objectContaining({ id: 'midnight-slate' }),
        ),
      );

      // Picked while every site wore it, so it has to be written once one doesn't.
      fireEvent.click(screen.getByRole('button', { name: /Midnight Slate/ }));
      changeCurrentTheme({ kind: 'mixed' });
      expect(pressed()).toEqual(['Midnight Slate']);
      save();
      await waitFor(() => expect(screen.getByText(/with the Midnight Slate theme/)).toBeTruthy());
      expect(applyToAllSites).toHaveBeenCalledTimes(1);
    });

    it('keeps a picked tile listed when the list changes around it', async () => {
      const { changeCurrentTheme } = await openThemeStep({ kind: 'none' });
      fireEvent.click(screen.getByRole('button', { name: /Botanical Matcha/ }));
      changeCurrentTheme({ kind: 'mixed' });
      expect(pressed()).toEqual(['Botanical Matcha']);
      expect(screen.getByRole('button', { name: /Keep as is/ })).toBeTruthy();
    });

    it('locks the tiles while saving, so the summary matches what was saved', async () => {
      const { onCommitSetup } = await openThemeStep({ kind: 'none' });
      let finishSaving = (): void => undefined;
      onCommitSetup.mockReturnValue(
        new Promise<void>((resolve) => {
          finishSaving = resolve;
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: /Midnight Slate/ }));
      save();
      const nord = screen.getByRole('button', { name: /Nord Frost/ }) as HTMLButtonElement;
      await waitFor(() => expect(nord.disabled).toBe(true));
      finishSaving();
      await waitFor(() => expect(screen.getByText(/with the Midnight Slate theme/)).toBeTruthy());
    });

    it('gives a theme outside the short list its own tile', async () => {
      const readMyTheme = () =>
        readThemeDocument({
          ...slate,
          id: 'my-theme',
          meta: { ...slate.meta, name: 'My Theme' },
          palette: { ...slate.palette, accent: '#c2185b' },
        });
      const { applyToAllSites, changeCurrentTheme } = await openThemeStep({
        kind: 'shared',
        document: readMyTheme(),
      });
      expect(pressed()).toEqual(['My Theme']);

      // Picked, then read from storage again: still one tile, and nothing to write.
      fireEvent.click(screen.getByRole('button', { name: /My Theme/ }));
      changeCurrentTheme({ kind: 'mixed' });
      changeCurrentTheme({ kind: 'shared', document: readMyTheme() });
      expect(screen.getAllByRole('button', { name: /My Theme/ })).toHaveLength(1);
      expect(pressed()).toEqual(['My Theme']);
      save();
      await waitFor(() => expect(screen.getByText(/with the My Theme theme/)).toBeTruthy());
      expect(applyToAllSites).not.toHaveBeenCalled();
    });

    it('recognizes a Live Theme and leads its row with it', async () => {
      const deepSpace = LIVE_THEMES.find((liveTheme) => liveTheme.id === 'deep-space');
      const document = readThemeDocument(liveThemeToDocument(deepSpace!));
      const { applyToAllSites } = await openThemeStep({ kind: 'shared', document });
      expect(pressed()).toEqual(['Deep Space']);
      expect(liveNames()[0]).toBe('Deep Space');
      save();
      await waitFor(() => expect(screen.getByText(/with the Deep Space theme/)).toBeTruthy());
      expect(applyToAllSites).not.toHaveBeenCalled();
    });

    it('lists every Live Theme on request and applies the picked one with its scene', async () => {
      const { applyToAllSites } = await openThemeStep({ kind: 'none' });
      expect(liveNames()).toHaveLength(4);
      fireEvent.click(screen.getByRole('button', { name: `Show all ${LIVE_THEMES.length}` }));
      expect(liveNames()).toHaveLength(LIVE_THEMES.length);
      fireEvent.click(screen.getByRole('button', { name: /Event Horizon/ }));

      // Showing fewer keeps the picked one in view.
      fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
      expect(liveNames()).toHaveLength(4);
      expect(pressed()).toEqual(['Event Horizon']);
      save();
      await waitFor(() => expect(screen.getByText(/with the Event Horizon theme/)).toBeTruthy());
      expect(applyToAllSites).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          id: 'event-horizon',
          effects: expect.objectContaining({
            backdrop: expect.objectContaining({ id: 'custom-shader', shader: expect.anything() }),
          }),
        }),
      );
    });

    it('offers to keep differing themes until one is saved over them', async () => {
      const { applyToAllSites } = await openThemeStep({ kind: 'mixed' });
      expect(pressed()).toEqual(['Keep as is']);
      save();
      await waitFor(() => expect(screen.getByText(/keep the themes they have now/)).toBeTruthy());
      expect(applyToAllSites).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      fireEvent.click(screen.getByRole('button', { name: /Nord Frost/ }));
      save();
      await waitFor(() => expect(screen.getByText(/with the Nord Frost theme/)).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      expect(screen.queryByRole('button', { name: /Keep as is/ })).toBeNull();
    });
  });
});
