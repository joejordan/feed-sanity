import { cleanup, render, screen } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SiteAccessClient } from '../core/site-access';
import type { SiteSettingsClient, SiteStatus } from '../core/site-settings';
import { sitesPanel } from './sites-panel';

// Stable snapshots: `useSyncExternalStore` re-renders only when the set itself changes.
const NONE: ReadonlySet<string> = new Set();
const GMAIL: ReadonlySet<string> = new Set(['gmail']);

/** A settings client with Facebook and one experimental runtime-grant site, Gmail. */
function gmailClient(enabled: boolean) {
  let statuses: SiteStatus[] = [
    { id: 'facebook', displayName: 'Facebook', description: 'Facebook.', enabled: true },
    { id: 'gmail', displayName: 'Gmail', description: 'Gmail.', enabled, experimental: true },
  ];
  const listeners = new Set<() => void>();
  const setEnabled = vi.fn(async (siteId: string, next: boolean) => {
    statuses = statuses.map((s) => (s.id === siteId ? { ...s, enabled: next } : s));
    for (const listener of listeners) {
      listener();
    }
  });
  const client: SiteSettingsClient = {
    ready: Promise.resolve(),
    list: () => statuses,
    isEnabled: (id) => statuses.find((s) => s.id === id)?.enabled ?? true,
    setEnabled,
    isExperimentalUnlocked: () => true,
    setExperimentalUnlocked: () => Promise.resolve(),
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { client, setEnabled };
}

/** An extension-page access client for Gmail; `answer` is what the browser prompt returns. */
function pageAccess(granted: boolean, answer: boolean) {
  let hasGrant = granted;
  const listeners = new Set<() => void>();
  const request = vi.fn((siteId: string) => {
    if (siteId !== 'gmail') {
      return Promise.resolve(true);
    }
    return Promise.resolve().then(() => {
      hasGrant ||= answer;
      for (const listener of listeners) {
        listener();
      }
      return answer;
    });
  });
  const access: SiteAccessClient = {
    missing: () => (hasGrant ? NONE : GMAIL),
    request,
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { access, request };
}

function renderPanel(client: SiteSettingsClient, access: SiteAccessClient, currentSiteId?: string) {
  const panel = sitesPanel(client, currentSiteId, undefined, access);
  render(<panel.Panel value={null} onChange={() => undefined} />);
}

describe('sitesPanel host access', () => {
  afterEach(cleanup);

  it('asks for the hosts in the click and turns the site on once granted', async () => {
    const { client, setEnabled } = gmailClient(false);
    const { access, request } = pageAccess(false, true);
    renderPanel(client, access);

    // A plain DOM click, so the prompt can be checked before anything awaits.
    screen.getByRole('button', { name: 'Enable Gmail' }).click();
    expect(request).toHaveBeenCalledWith('gmail');
    expect(setEnabled).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(setEnabled).toHaveBeenCalledWith('gmail', true));
    expect(await screen.findByRole('button', { name: 'Disable Gmail' })).toBeTruthy();
    expect(screen.queryByText('Needs access')).toBeNull();
  });

  it('leaves the site off with a note when the prompt is declined', async () => {
    const { client, setEnabled } = gmailClient(false);
    const { access } = pageAccess(false, false);
    renderPanel(client, access);

    await userEvent.click(screen.getByRole('button', { name: 'Enable Gmail' }));

    expect(
      await screen.findByText('Access to Gmail was not granted, so it stays off.'),
    ).toBeTruthy();
    expect(setEnabled).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Enable Gmail' })).toBeTruthy();
  });

  it('does not prompt for a site with install-time hosts', async () => {
    const { client, setEnabled } = gmailClient(false);
    const { access, request } = pageAccess(false, true);
    renderPanel(client, access);

    await userEvent.click(screen.getByRole('button', { name: 'Disable Facebook' }));

    expect(setEnabled).toHaveBeenCalledWith('facebook', false);
    expect(request).not.toHaveBeenCalled();
  });

  it('shows a site that is on without its hosts as needing access, with a Grant access button', async () => {
    const { client } = gmailClient(true);
    const { access, request } = pageAccess(false, true);
    renderPanel(client, access);

    expect(screen.getByText('Needs access')).toBeTruthy();
    expect(screen.getByText(/has not given Feed Sanity access to Gmail/)).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Grant access to Gmail' }));

    expect(request).toHaveBeenCalledWith('gmail');
    await vi.waitFor(() => expect(screen.queryByText('Needs access')).toBeNull());
    expect(screen.getAllByText('Enabled')).toHaveLength(2);
  });

  it('keeps the grant button after a declined grant', async () => {
    const { client } = gmailClient(true);
    const { access } = pageAccess(false, false);
    renderPanel(client, access);

    await userEvent.click(screen.getByRole('button', { name: 'Grant access to Gmail' }));

    expect(await screen.findByText('Access to Gmail was not granted.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Grant access to Gmail' })).toBeTruthy();
  });

  it('in the in-page dialog, turns the site on and points to the settings page', async () => {
    const { client, setEnabled } = gmailClient(false);
    let missing = false;
    const listeners = new Set<() => void>();
    const refresh = vi.fn(() => {
      missing = true;
      for (const listener of listeners) {
        listener();
      }
    });
    const openSettings = vi.fn();
    const access: SiteAccessClient = {
      missing: () => (missing ? GMAIL : NONE),
      openSettings,
      refresh,
      onChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    renderPanel(client, access, 'facebook');
    expect(refresh).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Enable Gmail' }));
    expect(setEnabled).toHaveBeenCalledWith('gmail', true);
    expect(await screen.findByText('Needs access')).toBeTruthy();
    expect(screen.getByText(/You can grant it on the Feed Sanity settings page/)).toBeTruthy();

    await userEvent.click(
      screen.getByRole('button', { name: 'Open Feed Sanity settings to grant access to Gmail' }),
    );
    expect(openSettings).toHaveBeenCalledTimes(1);

    // Coming back to the tab reads the grants again.
    globalThis.dispatchEvent(new Event('focus'));
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
