import { browser } from 'wxt/browser';

/** The standalone Settings page, shared by the toolbar popup and the dialog's pop-out. */
export const SETTINGS_PAGE_PATH = '/options.html';
export const SETTINGS_WINDOW_WIDTH = 980;
export const SETTINGS_WINDOW_HEIGHT = 720;

/** The first-install Onboarding window. */
export const ONBOARDING_PAGE_PATH = '/onboarding.html';
export const ONBOARDING_WINDOW_WIDTH = 980;
export const ONBOARDING_WINDOW_HEIGHT = 720;
/** CSS width from which Onboarding names its steps and has room to breathe (`@media (max-width: 760px)`). */
export const ONBOARDING_EXTENDED_MIN_WIDTH = 761;
/** Extra CSS width buffer above `minInnerWidth` when expanding for zoomed viewports. */
const EXTENDED_ZOOM_BUFFER = 40;
/** Ignore sub-10px deltas from OS frame rounding so already-sized windows don't jump. */
const RESIZE_TOLERANCE = 8;

export interface PopupWindowBounds {
  readonly type?: string | undefined;
  readonly state?: string | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly left?: number | undefined;
  readonly top?: number | undefined;
}

export interface ViewportMetrics {
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly outerWidth: number;
  readonly outerHeight: number;
}

export interface ScreenWorkArea {
  readonly availWidth: number;
  readonly availHeight: number;
  readonly availLeft?: number | undefined;
  readonly availTop?: number | undefined;
}

export interface ExtendedPopupTarget {
  readonly width: number;
  readonly height: number;
  readonly minInnerWidth: number;
}

export interface PopupWindowUpdate {
  readonly width?: number;
  readonly height?: number;
  readonly left?: number;
  readonly top?: number;
  readonly state?: 'normal';
}

const canUpdateWindows = (): boolean => typeof browser.windows?.update === 'function';

const isResizablePopup = (win: PopupWindowBounds | undefined): win is PopupWindowBounds =>
  win?.type === 'popup' && win.state !== 'maximized' && win.state !== 'fullscreen';

const isSmallerThan = (win: PopupWindowBounds, minWidth: number, minHeight: number): boolean =>
  (win.width !== undefined && win.width < minWidth) ||
  (win.height !== undefined && win.height < minHeight);

const roundFiniteOrZero = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0;

const centerAxis = (origin: number, span: number, size: number): number =>
  Math.round(origin + (span - size) / 2);

const recenterIfOverflowing = (
  origin: number | undefined,
  size: number,
  availOrigin: number,
  availSpan: number,
): number | undefined => {
  if (origin === undefined) {
    return undefined;
  }
  if (origin < availOrigin || origin + size > availOrigin + availSpan) {
    return Math.max(availOrigin, centerAxis(availOrigin, availSpan, size));
  }
  return undefined;
};

/**
 * Computes a window resize/reposition update when a popup window opened narrower
 * or shorter than `target` (or fell below `minInnerWidth` due to OS edge clamping
 * or browser zoom) and the monitor work area has room to expand it.
 *
 * Returns `null` for non-popup windows, already-maximized/fullscreen windows,
 * windows already at full extended size, or screens too small to grow further.
 */
export function computeExtendedPopupBounds(
  win: PopupWindowBounds,
  viewport: ViewportMetrics,
  screen: ScreenWorkArea,
  target: ExtendedPopupTarget,
): PopupWindowUpdate | null {
  if (!isResizablePopup(win)) {
    return null;
  }
  if (
    viewport.innerWidth <= 0 ||
    viewport.innerHeight <= 0 ||
    screen.availWidth <= 0 ||
    screen.availHeight <= 0
  ) {
    return null;
  }
  const availLeft = roundFiniteOrZero(screen.availLeft);
  const availTop = roundFiniteOrZero(screen.availTop);
  const availWidth = Math.floor(screen.availWidth);
  const availHeight = Math.floor(screen.availHeight);
  const currentWidth = Math.round(win.width ?? viewport.outerWidth);
  const currentHeight = Math.round(win.height ?? viewport.outerHeight);
  if (currentWidth <= 0 || currentHeight <= 0) {
    return null;
  }

  const isStacked = viewport.innerWidth < target.minInnerWidth;
  const zoomAdjustedWidth = isStacked
    ? Math.ceil(
        (target.minInnerWidth + EXTENDED_ZOOM_BUFFER) * (currentWidth / viewport.innerWidth),
      )
    : 0;
  const desiredWidth = Math.min(availWidth, Math.max(target.width, zoomAdjustedWidth));
  const desiredHeight = Math.min(availHeight, target.height);

  const growWidth = isStacked
    ? desiredWidth > currentWidth
    : desiredWidth - currentWidth > RESIZE_TOLERANCE;
  const growHeight = desiredHeight - currentHeight > RESIZE_TOLERANCE;
  if (!growWidth && !growHeight) {
    return null;
  }

  const left = growWidth
    ? recenterIfOverflowing(win.left, desiredWidth, availLeft, availWidth)
    : undefined;
  const top = growHeight
    ? recenterIfOverflowing(win.top, desiredHeight, availTop, availHeight)
    : undefined;

  return {
    ...(win.state === 'minimized' ? { state: 'normal' } : {}),
    ...(growWidth ? { width: desiredWidth } : {}),
    ...(growHeight ? { height: desiredHeight } : {}),
    ...(left === undefined ? {} : { left }),
    ...(top === undefined ? {} : { top }),
  };
}

/**
 * Ensures the current onboarding popup window opens at its full, roomy size
 * whenever the monitor has room, compensating for browser zoom and OS edge clamping.
 */
export async function ensureExtendedOnboardingWindow(): Promise<void> {
  if (typeof browser.windows?.getCurrent !== 'function' || !canUpdateWindows()) {
    return;
  }
  try {
    const win = await browser.windows.getCurrent();
    if (win.id === undefined) {
      return;
    }
    const scr = globalThis.screen as Screen & {
      readonly availLeft?: number;
      readonly availTop?: number;
    };
    const update = computeExtendedPopupBounds(
      win,
      {
        innerWidth: globalThis.innerWidth,
        innerHeight: globalThis.innerHeight,
        outerWidth: globalThis.outerWidth,
        outerHeight: globalThis.outerHeight,
      },
      {
        availWidth: scr.availWidth,
        availHeight: scr.availHeight,
        availLeft: scr.availLeft,
        availTop: scr.availTop,
      },
      {
        width: ONBOARDING_WINDOW_WIDTH,
        height: ONBOARDING_WINDOW_HEIGHT,
        minInnerWidth: ONBOARDING_EXTENDED_MIN_WIDTH,
      },
    );
    if (update) {
      await browser.windows.update(win.id, update);
    }
  } catch {
    // Ignore restricted/mobile environments that cannot resize windows.
  }
}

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
    tab.windowId !== undefined && canUpdateWindows()
      ? browser.windows.update(tab.windowId, { focused: true }).catch(() => undefined)
      : undefined,
  ]);
}

export const canOpenWindows = (): boolean => typeof browser.windows?.create === 'function';

async function centeredWindowPosition(
  width: number,
  height: number,
): Promise<{ readonly left?: number; readonly top?: number }> {
  if (typeof browser.windows?.getLastFocused !== 'function') {
    return {};
  }
  try {
    const anchor = await browser.windows.getLastFocused();
    if (anchor.state === 'minimized') {
      return {};
    }
    const left =
      anchor.left !== undefined && anchor.width !== undefined && anchor.width >= width
        ? centerAxis(anchor.left, anchor.width, width)
        : undefined;
    const top =
      anchor.top !== undefined && anchor.height !== undefined && anchor.height >= height
        ? centerAxis(anchor.top, anchor.height, height)
        : undefined;
    return {
      ...(left === undefined ? {} : { left }),
      ...(top === undefined ? {} : { top }),
    };
  } catch {
    return {};
  }
}

/** Opens `url` in a focused popup window, or in a tab where windows aren't available. */
export async function openWindowOrTab(url: string, width: number, height: number): Promise<void> {
  if (canOpenWindows()) {
    try {
      const targetWidth = Math.round(width);
      const targetHeight = Math.round(height);
      const position = await centeredWindowPosition(targetWidth, targetHeight);
      const created = await browser.windows.create({
        url,
        type: 'popup',
        width: targetWidth,
        height: targetHeight,
        ...position,
        focused: true,
      });
      if (
        created?.id !== undefined &&
        canUpdateWindows() &&
        isSmallerThan(created, targetWidth, targetHeight)
      ) {
        await browser.windows
          .update(created.id, {
            width: targetWidth,
            height: targetHeight,
            ...position,
            state: 'normal',
            focused: true,
          })
          .catch(() => undefined);
      }
      return;
    } catch {
      // Mobile or restricted browser environments fall back to opening a tab.
    }
  }
  await browser.tabs.create({ url });
}

async function focusTabWithMinimumSize(
  tab: WindowedTab,
  url: string | undefined,
  minWidth: number,
  minHeight: number,
): Promise<void> {
  if (
    tab.windowId === undefined ||
    typeof browser.windows?.get !== 'function' ||
    !canUpdateWindows()
  ) {
    await showTab(tab, url);
    return;
  }
  const [, win] = await Promise.all([
    browser.tabs.update(tab.id, url ? { url, active: true } : { active: true }),
    browser.windows.get(tab.windowId).catch(() => undefined),
  ]);
  const needsResize =
    isResizablePopup(win) && (isSmallerThan(win, minWidth, minHeight) || win.state === 'minimized');
  const windowUpdate = needsResize
    ? {
        width: Math.max(win.width ?? 0, minWidth),
        height: Math.max(win.height ?? 0, minHeight),
        state: 'normal' as const,
        focused: true,
      }
    : { focused: true };
  await browser.windows.update(tab.windowId, windowUpdate).catch(() => undefined);
}

async function openOrFocusExtensionWindow(options: {
  readonly path: typeof SETTINGS_PAGE_PATH | typeof ONBOARDING_PAGE_PATH;
  readonly url: string;
  readonly reloadExisting: boolean;
  readonly ensureMinimumSize?: boolean;
  readonly width: number;
  readonly height: number;
}): Promise<void> {
  const existing = await findExtensionTab(options.path);
  if (existing) {
    try {
      const nextUrl = options.reloadExisting ? options.url : undefined;
      if (options.ensureMinimumSize) {
        await focusTabWithMinimumSize(existing, nextUrl, options.width, options.height);
      } else {
        await showTab(existing, nextUrl);
      }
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
    ensureMinimumSize: true,
    width: ONBOARDING_WINDOW_WIDTH,
    height: ONBOARDING_WINDOW_HEIGHT,
  });
}
