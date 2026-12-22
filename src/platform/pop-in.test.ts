import { describe, expect, it, vi } from 'vitest';
import type { PopupTabState } from '../core/platform';
import type { PopInTabsApi } from './pop-in';
import {
  GET_POPUP_STATE,
  OPEN_OPTIONS,
  parsePopOutOptionsMessage,
  popOutOptionsMessage,
} from './messages';
import { findLiveSiteStoragePrefix, findPopInTab, openDialogInTab } from './pop-in';

const TARGET = { siteId: 'facebook', storagePrefix: 'v2/facebook/100' };

interface FakeTab {
  readonly id: number;
  readonly url: string;
  readonly windowId?: number;
  readonly lastAccessed?: number;
  readonly discarded?: boolean;
  /** What the tab's content script answers, or undefined when none is running. */
  readonly state?: Partial<PopupTabState>;
}

function tabsApi(tabs: readonly FakeTab[]): PopInTabsApi {
  return {
    query: vi.fn(async () => tabs.map(({ state: _state, ...tab }) => tab)),
    sendMessage: vi.fn(async (tabId: number, message: unknown) => {
      const state = tabs.find((tab) => tab.id === tabId)?.state;
      if (!state) {
        throw new Error('Could not establish connection. Receiving end does not exist.');
      }
      if (message !== GET_POPUP_STATE) {
        return;
      }
      return {
        siteId: 'facebook',
        displayName: 'Facebook',
        storagePrefix: TARGET.storagePrefix,
        enabled: true,
        hiddenCount: 0,
        ...state,
      };
    }),
  };
}

describe('findPopInTab', () => {
  it('picks the most recently used tab on the same site and account with Feed Sanity running', async () => {
    const api = tabsApi([
      { id: 1, url: 'https://www.facebook.com/', lastAccessed: 10, state: {} },
      { id: 2, url: 'https://www.facebook.com/groups', lastAccessed: 30, windowId: 7, state: {} },
      { id: 3, url: 'https://www.facebook.com/', lastAccessed: 50 },
      {
        id: 4,
        url: 'https://www.facebook.com/',
        lastAccessed: 60,
        state: { storagePrefix: 'v2/facebook/200' },
      },
      { id: 5, url: 'https://www.facebook.com/', lastAccessed: 70, discarded: true, state: {} },
    ]);

    expect(await findPopInTab(api, TARGET)).toEqual({ id: 2, windowId: 7 });
  });

  it('prefers the tab the settings were popped out of', async () => {
    const api = tabsApi([
      { id: 1, url: 'https://www.facebook.com/', lastAccessed: 10, state: {} },
      { id: 2, url: 'https://www.facebook.com/', lastAccessed: 30, state: {} },
    ]);

    expect(await findPopInTab(api, TARGET, 1)).toEqual({ id: 1, windowId: undefined });
  });

  it('lists every tab where the browser rejects a URL filter', async () => {
    const api = tabsApi([
      { id: 1, url: 'https://example.com/', state: {} },
      { id: 2, url: 'https://www.facebook.com/', state: {} },
    ]);
    vi.mocked(api.query).mockRejectedValueOnce(new Error('url filters unsupported'));

    expect(await findPopInTab(api, TARGET)).toEqual({ id: 2, windowId: undefined });
    expect(api.query).toHaveBeenLastCalledWith({});
  });

  it('finds nothing when no tab of the site is open or reachable', async () => {
    expect(await findPopInTab(tabsApi([]), TARGET)).toBeUndefined();
    expect(
      await findPopInTab(tabsApi([{ id: 1, url: 'https://example.com/', state: {} }]), TARGET),
    ).toBeUndefined();
    expect(await findPopInTab(tabsApi([]), { ...TARGET, siteId: 'not-a-site' })).toBeUndefined();
  });
});

describe('findLiveSiteStoragePrefix', () => {
  it('returns the most recently used live tab storagePrefix for a site (preferring preferredTabId)', async () => {
    const api = tabsApi([
      {
        id: 1,
        url: 'https://www.facebook.com/',
        lastAccessed: 10,
        state: { storagePrefix: 'v2/facebook/100' },
      },
      {
        id: 2,
        url: 'https://www.facebook.com/',
        lastAccessed: 40,
        state: { storagePrefix: 'v2/facebook/200' },
      },
      { id: 3, url: 'https://www.facebook.com/', lastAccessed: 90 },
    ]);

    expect(await findLiveSiteStoragePrefix(api, 'facebook')).toBe('v2/facebook/200');
    expect(await findLiveSiteStoragePrefix(api, 'facebook', 1)).toBe('v2/facebook/100');
    expect(await findLiveSiteStoragePrefix(tabsApi([]), 'facebook')).toBeUndefined();
  });
});

describe('openDialogInTab', () => {
  it('opens the dialog on the section only in a tab still on the same site and account', async () => {
    const api = tabsApi([
      { id: 1, url: 'https://www.facebook.com/', state: {} },
      { id: 2, url: 'https://www.facebook.com/', state: { storagePrefix: 'v2/facebook/200' } },
    ]);

    expect(await openDialogInTab(api, { id: 1 }, TARGET, 'Media')).toBe(true);
    expect(api.sendMessage).toHaveBeenLastCalledWith(1, { type: OPEN_OPTIONS, section: 'Media' });

    vi.mocked(api.sendMessage).mockClear();
    expect(await openDialogInTab(api, { id: 2 }, TARGET)).toBe(false);
    expect(await openDialogInTab(api, { id: 3 }, TARGET)).toBe(false);
    expect(api.sendMessage).not.toHaveBeenCalledWith(expect.anything(), { type: OPEN_OPTIONS });
  });
});

describe('popOutOptionsMessage', () => {
  it('round-trips and rejects malformed messages', () => {
    const message = popOutOptionsMessage({ siteId: 'x', accountId: '1', section: 'Media' });

    expect(parsePopOutOptionsMessage(message)).toEqual(message);
    expect(parsePopOutOptionsMessage({ ...message, section: '' })).toEqual({
      type: message.type,
      siteId: 'x',
      accountId: '1',
    });
    expect(parsePopOutOptionsMessage({ ...message, siteId: '' })).toBeNull();
    expect(parsePopOutOptionsMessage({ type: message.type, siteId: 'x' })).toBeNull();
    expect(parsePopOutOptionsMessage('feed-sanity/pop-out-options')).toBeNull();
  });
});
