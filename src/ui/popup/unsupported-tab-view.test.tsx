import { cleanup, render, screen } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SiteAccessClient } from '../../core/site-access';
import type { SiteStatus } from '../../core/site-settings';
import type { UnattachedSupportedTab } from './unsupported-tab-view';
import { PopupFooter, UnsupportedTabView } from './unsupported-tab-view';

// Stable snapshots: `useSyncExternalStore` re-renders only when the set itself changes.
const NONE: ReadonlySet<string> = new Set();
const GMAIL: ReadonlySet<string> = new Set(['gmail']);

const FACEBOOK: SiteStatus = {
  id: 'facebook',
  displayName: 'Facebook',
  description: 'Facebook.',
  enabled: true,
};
const gmail = (enabled: boolean): SiteStatus => ({
  id: 'gmail',
  displayName: 'Gmail',
  description: 'Gmail.',
  enabled,
  experimental: true,
});

/** A Gmail runtime-grant client whose prompt answers `answer`. */
function gmailAccess(granted: boolean, answer: boolean) {
  let hasGrant = granted;
  const listeners = new Set<() => void>();
  const request = vi.fn(() =>
    Promise.resolve().then(() => {
      hasGrant ||= answer;
      for (const listener of listeners) {
        listener();
      }
      return answer;
    }),
  );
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

function renderView(
  sites: SiteStatus[],
  siteAccess: SiteAccessClient | null,
  extra?: { readonly unattachedTab?: UnattachedSupportedTab | null },
) {
  const onSetSiteEnabled = vi.fn();
  const onOpenSettings = vi.fn();
  const view = render(
    <UnsupportedTabView
      sites={sites}
      experimentalUnlocked
      {...(extra?.unattachedTab === undefined ? {} : { unattachedTab: extra.unattachedTab })}
      savedThemes={[]}
      globalTheme={undefined}
      headerActions={null}
      toastEl={null}
      onSetSiteEnabled={onSetSiteEnabled}
      onApplyAllSites={() => undefined}
      onOpenSettings={onOpenSettings}
      onOpenSiteUrl={() => undefined}
      siteAccess={siteAccess}
    />,
  );
  return { ...view, onSetSiteEnabled, onOpenSettings };
}

describe('UnsupportedTabView site access', () => {
  afterEach(cleanup);

  it('asks for the hosts when an optional site is switched on and enables it once granted', async () => {
    const { access, request } = gmailAccess(false, true);
    const { onSetSiteEnabled } = renderView([FACEBOOK, gmail(false)], access);
    await userEvent.click(screen.getByRole('button', { name: 'Show beta' }));

    screen.getByRole('checkbox', { name: 'Enable Feed Sanity on Gmail' }).click();
    // Asked during the click, and turned on at once: the browser's prompt can close
    // the popup, and the choice must not be lost with it.
    expect(request).toHaveBeenCalledWith('gmail');
    expect(onSetSiteEnabled).toHaveBeenCalledWith('gmail', true);

    await vi.waitFor(() => expect(request.mock.results[0]?.value).resolves.toBe(true));
    expect(onSetSiteEnabled).toHaveBeenCalledTimes(1);
  });

  it('keeps the site off and says so when the prompt is declined', async () => {
    const { access } = gmailAccess(false, false);
    const { onSetSiteEnabled } = renderView([FACEBOOK, gmail(false)], access);
    await userEvent.click(screen.getByRole('button', { name: 'Show beta' }));

    await userEvent.click(screen.getByRole('checkbox', { name: 'Enable Feed Sanity on Gmail' }));

    expect(
      await screen.findByText(/Access to Gmail was not granted, so it stays off/),
    ).toBeTruthy();
    // Turned on during the click, then back off once the prompt is declined.
    expect(onSetSiteEnabled.mock.calls).toEqual([
      ['gmail', true],
      ['gmail', false],
    ]);
  });

  it('offers Grant access for a site that is on without its hosts', async () => {
    const { access, request } = gmailAccess(false, true);
    renderView([FACEBOOK, gmail(true)], access);

    expect(screen.getByText(/Feed Sanity needs access to Gmail to run there/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Grant access to Gmail' }));

    expect(request).toHaveBeenCalledWith('gmail');
    await vi.waitFor(() => expect(screen.queryByText(/needs access to Gmail/)).toBeNull());
  });

  it('toggles sites directly without a client, as in the userscript', async () => {
    const { onSetSiteEnabled } = renderView([FACEBOOK, gmail(false)], null);
    await userEvent.click(screen.getByRole('button', { name: 'Show beta' }));

    await userEvent.click(screen.getByRole('checkbox', { name: 'Enable Feed Sanity on Gmail' }));

    expect(onSetSiteEnabled).toHaveBeenCalledWith('gmail', true);
  });

  it('offers a Diagnostics shortcut inside the unattached-tab Connect card', async () => {
    const { onOpenSettings } = renderView([FACEBOOK], null, {
      unattachedTab: { siteId: 'facebook', displayName: 'Facebook', origins: [] },
    });

    await userEvent.click(screen.getByRole('button', { name: 'Diagnostics' }));
    expect(onOpenSettings).toHaveBeenCalledWith('Diagnostics');
  });
});

describe('PopupFooter font-resilient layout structure', () => {
  afterEach(cleanup);

  it('keeps the settings arrow pinned outside the truncatable label and preserves accessible names', async () => {
    const onOpenSettings = vi.fn();
    render(
      <PopupFooter
        settingsLabel="All Truth Social settings"
        settingsSection="Filtering"
        onOpenSettings={onOpenSettings}
      />,
    );

    const studioBtn = screen.getByRole('button', { name: 'Theme Studio' });
    expect(studioBtn.querySelector('.qp-btn-label')?.textContent).toBe('Studio');
    expect(studioBtn.getAttribute('title')).toBe('Theme Studio');

    const settingsBtn = screen.getByRole('button', { name: /All Truth Social settings/i });
    expect(settingsBtn.getAttribute('title')).toBe('All Truth Social settings');
    expect(settingsBtn.querySelector('.qp-btn-label')?.textContent).toBe(
      'All Truth Social settings',
    );
    expect(settingsBtn.querySelector('.qp-btn-arrow')?.textContent).toBe('→');
    expect(settingsBtn.querySelector('.qp-btn-arrow')?.getAttribute('aria-hidden')).toBe('true');

    await userEvent.click(studioBtn);
    await userEvent.click(settingsBtn);
    expect(onOpenSettings).toHaveBeenNthCalledWith(1, 'Appearance');
    expect(onOpenSettings).toHaveBeenNthCalledWith(2, 'Filtering');
  });
});
