import { browser } from 'wxt/browser';

/** The standalone Settings page, shared by the toolbar popup and the dialog's pop-out. */
export const SETTINGS_PAGE_PATH = '/options.html';
export const SETTINGS_WINDOW_WIDTH = 980;
export const SETTINGS_WINDOW_HEIGHT = 720;

/** The first-install Onboarding window. */
export const ONBOARDING_PAGE_PATH = '/onboarding.html';
export const ONBOARDING_WINDOW_WIDTH = 940;
export const ONBOARDING_WINDOW_HEIGHT = 720;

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

export function onboardingPageUrl(): string {
  return browser.runtime.getURL(ONBOARDING_PAGE_PATH);
}

/** A tab, with the window to bring forward along with it. */
export interface WindowedTab {
  readonly id: number;
  readonly windowId?: number | undefined;
}

async function findExtensionTab(
  path: typeof SETTINGS_PAGE_PATH | typeof ONBOARDING_PAGE_PATH,
): Promise<WindowedTab | undefined> {
  try {
    const tabs = await browser.tabs.query({
      url: `${browser.runtime.getURL(path)}*`,
    });
    const tab = tabs.find((candidate) => candidate.id !== undefined);
    return tab?.id === undefined ? undefined : { id: tab.id, windowId: tab.windowId };
  } catch {
    return undefined;
  }
}

/** The open Settings page tab, if there is one. */
export function findSettingsTab(): Promise<WindowedTab | undefined> {
  return findExtensionTab(SETTINGS_PAGE_PATH);
}

/** The open Onboarding window/tab, if there is one. */
export function findOnboardingTab(): Promise<WindowedTab | undefined> {
  return findExtensionTab(ONBOARDING_PAGE_PATH);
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

async function openOrFocusExtensionWindow(options: {
  readonly path: typeof SETTINGS_PAGE_PATH | typeof ONBOARDING_PAGE_PATH;
  readonly url: string;
  readonly reloadExisting: boolean;
  readonly width: number;
  readonly height: number;
}): Promise<void> {
  const existing = await findExtensionTab(options.path);
  if (existing) {
    try {
      await showTab(existing, options.reloadExisting ? options.url : undefined);
      return;
    } catch {
      // The window closed after it was found: open a fresh one instead.
    }
  }
  await openWindowOrTab(options.url, options.width, options.height);
}

/**
 * Shows the Settings page on `target`: reloads an already-open Settings window onto
 * it, so only one is ever open, or opens a new window.
 */
export function openSettingsWindow(target: SettingsPageTarget): Promise<void> {
  return openOrFocusExtensionWindow({
    path: SETTINGS_PAGE_PATH,
    url: settingsPageUrl(target),
    reloadExisting: true,
    width: SETTINGS_WINDOW_WIDTH,
    height: SETTINGS_WINDOW_HEIGHT,
  });
}

/**
 * Focuses an already-open Onboarding window, or opens a fresh focused popup window
 * (falling back to a tab on mobile or restricted browser environments).
 */
export function openOnboardingWindow(): Promise<void> {
  return openOrFocusExtensionWindow({
    path: ONBOARDING_PAGE_PATH,
    url: onboardingPageUrl(),
    reloadExisting: false,
    width: ONBOARDING_WINDOW_WIDTH,
    height: ONBOARDING_WINDOW_HEIGHT,
  });
}
