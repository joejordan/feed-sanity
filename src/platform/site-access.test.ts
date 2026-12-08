import { describe, expect, it, vi } from 'vitest';
import type { GrantSite, SitePermissionsApi } from './site-access';
import {
  createMessagedSiteAccess,
  createPermissionsSiteAccess,
  extensionPageSiteAccess,
  OPEN_SITE_SETTINGS,
  RUNTIME_GRANT_SITES,
  SITE_ACCESS_STATE,
  siteAccessListener,
  sitesMissingAccess,
} from './site-access';

// Not real sites: only `id` and `matches` are read.
const MAIL = { id: 'mail', matches: ['https://mail.test/*'] } as unknown as GrantSite;
const PICS = {
  id: 'pics',
  matches: ['https://pics.test/*', 'https://www.pics.test/*'],
} as unknown as GrantSite;
const SITES = [MAIL, PICS];

/** A `browser.permissions` stand-in whose prompt answers `answer`. */
function fakePermissions(initialGrants: readonly string[] = [], answer = true) {
  const granted = new Set(initialGrants);
  const added = new Set<() => void>();
  const removed = new Set<() => void>();
  const permissions = {
    contains: vi.fn(async ({ origins }: { origins: string[] }) =>
      origins.every((origin) => granted.has(origin)),
    ),
    request: vi.fn(async ({ origins }: { origins: string[] }) => {
      if (answer) {
        for (const origin of origins) {
          granted.add(origin);
        }
      }
      return answer;
    }),
    onAdded: { addListener: (listener: () => void) => added.add(listener) },
    onRemoved: { addListener: (listener: () => void) => removed.add(listener) },
  } satisfies SitePermissionsApi;
  const revoke = (origin: string): void => {
    granted.delete(origin);
    for (const listener of removed) {
      listener();
    }
  };
  const grantFromBrowserUi = (origin: string): void => {
    granted.add(origin);
    for (const listener of added) {
      listener();
    }
  };
  return { permissions, revoke, grantFromBrowserUi };
}

describe('RUNTIME_GRANT_SITES', () => {
  it('lists the experimental sites in this (Chrome) test build', () => {
    expect(RUNTIME_GRANT_SITES.map((site) => site.id)).toEqual([
      'instagram',
      'reddit',
      'gmail',
      'hackernews',
      'truthsocial',
    ]);
  });
});

describe('sitesMissingAccess', () => {
  it('lists sites missing any of their hosts and counts a failed check as granted', async () => {
    const { permissions } = fakePermissions(['https://pics.test/*']);
    expect(await sitesMissingAccess(permissions, SITES)).toEqual(['mail', 'pics']);

    permissions.contains.mockRejectedValueOnce(new Error('boom'));
    expect(await sitesMissingAccess(permissions, [MAIL])).toEqual([]);
  });
});

/** The ids `access` reports as missing, sorted. */
const missingIds = (access: { missing: () => ReadonlySet<string> }): string[] =>
  [...access.missing()].sort();

describe('createPermissionsSiteAccess', () => {
  it('lists only runtime-grant sites without their hosts, and nothing before the first read', async () => {
    const { permissions } = fakePermissions(['https://mail.test/*']);
    const access = createPermissionsSiteAccess(permissions, SITES);
    expect(missingIds(access)).toEqual([]);

    await vi.waitFor(() => expect(missingIds(access)).toEqual(['pics']));
    expect(access.missing().has('facebook')).toBe(false);
  });

  it('asks for every host of the site at once, during the call, and updates on a grant', async () => {
    const { permissions } = fakePermissions();
    const access = createPermissionsSiteAccess(permissions, SITES);
    await vi.waitFor(() => expect(missingIds(access)).toEqual(['mail', 'pics']));
    const changed = vi.fn();
    access.onChange(changed);

    const pending = access.request?.('pics');
    // Synchronous: no `await` between the click and the prompt.
    expect(permissions.request).toHaveBeenCalledWith({
      origins: ['https://pics.test/*', 'https://www.pics.test/*'],
    });

    expect(await pending).toBe(true);
    expect(missingIds(access)).toEqual(['mail']);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('resolves false when the prompt is declined or fails', async () => {
    const { permissions } = fakePermissions([], false);
    const access = createPermissionsSiteAccess(permissions, SITES);
    await vi.waitFor(() => expect(missingIds(access)).toEqual(['mail', 'pics']));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await access.request?.('mail')).toBe(false);
    expect(access.missing().has('mail')).toBe(true);

    permissions.request.mockRejectedValueOnce(new Error('needs a user gesture'));
    expect(await access.request?.('mail')).toBe(false);
  });

  it('does not prompt for a site that needs no grant', async () => {
    const { permissions } = fakePermissions();
    const access = createPermissionsSiteAccess(permissions, SITES);

    expect(await access.request?.('facebook')).toBe(true);
    expect(permissions.request).not.toHaveBeenCalled();
  });

  it('follows grants and revokes made in the browser UI', async () => {
    const { permissions, revoke, grantFromBrowserUi } = fakePermissions(['https://mail.test/*']);
    const access = createPermissionsSiteAccess(permissions, SITES);
    await vi.waitFor(() => expect(missingIds(access)).toEqual(['pics']));
    const changed = vi.fn();
    access.onChange(changed);

    revoke('https://mail.test/*');
    await vi.waitFor(() => expect(missingIds(access)).toEqual(['mail', 'pics']));
    grantFromBrowserUi('https://mail.test/*');
    await vi.waitFor(() => expect(missingIds(access)).toEqual(['pics']));
    expect(changed).toHaveBeenCalledTimes(2);
  });
});

describe('content-script site access', () => {
  it('reads grants from the background and opens the settings page through it', async () => {
    const { permissions } = fakePermissions(['https://mail.test/*']);
    const openSettings = vi.fn(async () => undefined);
    const listener = siteAccessListener({ permissions, openSettings, sites: SITES });
    const sendMessage = vi.fn(
      (message: unknown) =>
        new Promise<unknown>((resolve) => {
          const answered = listener(message, {}, resolve);
          if (!answered) {
            resolve(undefined);
          }
        }),
    );

    const access = createMessagedSiteAccess(sendMessage, SITES);
    // Content scripts cannot watch permission changes: nothing is read until asked.
    expect(sendMessage).not.toHaveBeenCalled();
    access.refresh?.();

    expect(sendMessage).toHaveBeenCalledWith(SITE_ACCESS_STATE);
    expect(access.request).toBeUndefined();
    await vi.waitFor(() => expect(missingIds(access)).toEqual(['pics']));

    access.openSettings?.();
    await vi.waitFor(() => expect(openSettings).toHaveBeenCalledTimes(1));
    expect(sendMessage).toHaveBeenCalledWith(OPEN_SITE_SETTINGS);
  });

  it('treats an unreadable reply as granted', async () => {
    const sendMessage = vi.fn(async () => undefined);
    const access = createMessagedSiteAccess(sendMessage, SITES);
    access.refresh?.();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalled());
    await Promise.resolve();
    expect(missingIds(access)).toEqual([]);
  });

  it('ignores other messages in the background listener', () => {
    const { permissions } = fakePermissions();
    const listener = siteAccessListener({ permissions, openSettings: async () => undefined });
    const sendResponse = vi.fn();
    expect(listener('feed-sanity/ping', {}, sendResponse)).toBeUndefined();
    expect(sendResponse).not.toHaveBeenCalled();
  });
});

describe('extensionPageSiteAccess', () => {
  it('is undefined outside an extension page (tests run on https://www.facebook.com/)', () => {
    expect(extensionPageSiteAccess()).toBeUndefined();
  });
});
