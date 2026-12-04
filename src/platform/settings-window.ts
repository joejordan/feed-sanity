import { browser } from 'wxt/browser';

/** The standalone Settings page, shared by the toolbar popup and the dialog's pop-out. */
export const SETTINGS_PAGE_PATH = '/options.html';
export const SETTINGS_WINDOW_WIDTH = 980;
export const SETTINGS_WINDOW_HEIGHT = 720;

/** What the Settings page opens on. Every field is read back by `options/main.tsx`. */
export interface SettingsPageTarget {
  readonly siteId?: string;
  readonly section?: string;
  /** The account to show for `siteId`. */
  readonly accountId?: string;
  /** The tab the settings were popped out of, which "Pop in" returns to first. */
  readonly tabId?: number | undefined;
}

/** Reads the `tab` id that `settingsPageUrl` and the popped-out menu put in their URLs. */
export function readTabParam(search: string): number | undefined {
  const raw = new URLSearchParams(search).get('tab');
  return raw !== null && /^\d+$/.test(raw) ? Number(raw) : undefined;
}

export function settingsPageUrl(target: SettingsPageTarget = {}): string {
  const url = new URL(browser.runtime.getURL(SETTINGS_PAGE_PATH));
  const params: Record<string, string | undefined> = {
    site: target.siteId,
    section: target.section,
    account: target.accountId,
    tab: target.tabId === undefined ? undefined : String(target.tabId),
  };
  for (const [key, value] of Object.entries(params)) {
    if (value) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

/** A tab, with the window to bring forward along with it. */
export interface WindowedTab {
  readonly id: number;
  readonly windowId?: number | undefined;
}

/** The open Settings page tab, if there is one. */
export async function findSettingsTab(): Promise<WindowedTab | undefined> {
  try {
    const tabs = await browser.tabs.query({
      url: `${browser.runtime.getURL(SETTINGS_PAGE_PATH)}*`,
    });
    const tab = tabs.find((candidate) => candidate.id !== undefined);
    return tab?.id === undefined ? undefined : { id: tab.id, windowId: tab.windowId };
  } catch {
    return undefined;
  }
}

/** Brings `tab` and its window to the front, loading `url` in it first when given. */
export async function showTab(tab: WindowedTab, url?: string): Promise<void> {
  await Promise.all([
    browser.tabs.update(tab.id, url ? { url, active: true } : { active: true }),
    tab.windowId !== undefined && typeof browser.windows?.update === 'function'
      ? browser.windows.update(tab.windowId, { focused: true }).catch(() => undefined)
      : undefined,
  ]);
}

export const canOpenWindows = (): boolean => typeof browser.windows?.create === 'function';

/** Opens `url` in a focused popup window, or in a tab where windows aren't available. */
export async function openWindowOrTab(url: string, width: number, height: number): Promise<void> {
  if (canOpenWindows()) {
    try {
      await browser.windows.create({ url, type: 'popup', width, height, focused: true });
      return;
    } catch {
      // Mobile or restricted browser environments fall back to opening a tab.
    }
  }
  await browser.tabs.create({ url });
}

/**
 * Shows the Settings page on `target`: reloads an already-open Settings window onto
 * it, so only one is ever open, or opens a new window.
 */
export async function openSettingsWindow(target: SettingsPageTarget): Promise<void> {
  const url = settingsPageUrl(target);
  const existing = await findSettingsTab();
  if (existing) {
    try {
      await showTab(existing, url);
      return;
    } catch {
      // The window closed after it was found: open a fresh one instead.
    }
  }
  await openWindowOrTab(url, SETTINGS_WINDOW_WIDTH, SETTINGS_WINDOW_HEIGHT);
}
