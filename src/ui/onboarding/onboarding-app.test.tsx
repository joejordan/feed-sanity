import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SiteAccessClient } from '../../core/site-access';
import { createSiteSettings } from '../../core/site-settings';
import { inMemoryStore } from '../../core/testing';
import { createThemeLibrary } from '../../core/theming/library';
import { OnboardingApp } from './onboarding-app';

const memoryStore = inMemoryStore;

afterEach(cleanup);

describe('OnboardingApp', () => {
  it('walks through Welcome, Sites, Mode & Theme, and Ready steps and commits choices', async () => {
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
    expect(screen.getByRole('heading', { name: /Welcome to Feed Sanity/i })).toBeTruthy();
    expect(screen.getByText(/puzzle-piece Extensions icon/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    // Step 2: Sites
    expect(screen.getByRole('heading', { name: 'Choose your sites' })).toBeTruthy();
    const ytToggle = screen.getByRole('checkbox', { name: 'Enable Feed Sanity on YouTube' });
    expect((ytToggle as HTMLInputElement).checked).toBe(true);
    fireEvent.click(ytToggle);
    await waitFor(() => expect(siteSettings.isEnabled('youtube')).toBe(false));

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    // Step 3: Mode & Theme
    expect(screen.getByRole('heading', { name: /Pick your starting mode/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Focus/i }));
    fireEvent.click(screen.getByRole('button', { name: /Midnight Slate/i }));
    expect(onPreviewTheme).toHaveBeenCalledWith(expect.objectContaining({ id: 'midnight-slate' }));

    fireEvent.click(screen.getByRole('button', { name: 'Apply & continue' }));

    // Step 4: Ready
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /You're ready for calmer feeds/i })).toBeTruthy(),
    );
    expect(onCommitSetup).toHaveBeenCalledWith(
      expect.objectContaining({
        starterMode: 'focus',
        themePresetId: 'midnight-slate',
      }),
    );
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

    expect(screen.getByText(/Pin to Toolbar/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show experimental sites' }));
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

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show experimental sites' }));
    const redditSwitch = screen.getByRole('checkbox', { name: 'Enable Feed Sanity on Reddit' });
    fireEvent.click(redditSwitch);

    await waitFor(() => {
      expect(siteAccess.request).toHaveBeenCalledWith('reddit');
      expect(screen.getByRole('status').textContent).toContain(
        'Access to Reddit was not granted, so it stays off.',
      );
    });
    expect(siteSettings.isEnabled('reddit')).toBe(false);
    expect((redditSwitch as HTMLInputElement).checked).toBe(false);

    siteSettings.dispose?.();
    themeLibrary.dispose();
  });

  it('reverts a session-applied theme when going back and choosing Site native', async () => {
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

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: /Midnight Slate/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply & continue' }));

    await waitFor(() => expect(themeLibrary.getGlobalTheme()?.document.id).toBe('midnight-slate'));

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: /Site native/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply & continue' }));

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

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply & continue' }));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(/Could not save your setup choices/i),
    );
    expect(screen.getByRole('heading', { name: /Pick your starting mode/i })).toBeTruthy();

    siteSettings.dispose?.();
    themeLibrary.dispose();
  });
});
