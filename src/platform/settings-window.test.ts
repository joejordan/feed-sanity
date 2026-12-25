import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { Browser } from 'wxt/browser';
import {
  computeExtendedPopupBounds,
  ensureExtendedOnboardingWindow,
  ONBOARDING_EXTENDED_MIN_WIDTH,
  ONBOARDING_WINDOW_HEIGHT,
  ONBOARDING_WINDOW_WIDTH,
  openOnboardingWindow,
  openWindowOrTab,
} from './settings-window';

const TARGET = {
  width: ONBOARDING_WINDOW_WIDTH,
  height: ONBOARDING_WINDOW_HEIGHT,
  minInnerWidth: ONBOARDING_EXTENDED_MIN_WIDTH,
} as const;

describe('computeExtendedPopupBounds', () => {
  it('returns null when popup already opened at full extended size', () => {
    expect(
      computeExtendedPopupBounds(
        { type: 'popup', state: 'normal', width: 980, height: 720, left: 200, top: 100 },
        { innerWidth: 964, innerHeight: 680, outerWidth: 980, outerHeight: 720 },
        { availWidth: 1920, availHeight: 1040, availLeft: 0, availTop: 0 },
        TARGET,
      ),
    ).toBeNull();
  });

  it('ignores non-popup, maximized, and fullscreen windows', () => {
    const viewport = { innerWidth: 640, innerHeight: 500, outerWidth: 656, outerHeight: 540 };
    const screen = { availWidth: 1920, availHeight: 1040 };
    expect(
      computeExtendedPopupBounds(
        { type: 'normal', state: 'normal', width: 656, height: 540 },
        viewport,
        screen,
        TARGET,
      ),
    ).toBeNull();
    expect(
      computeExtendedPopupBounds(
        { type: 'popup', state: 'maximized', width: 656, height: 540 },
        viewport,
        screen,
        TARGET,
      ),
    ).toBeNull();
    expect(
      computeExtendedPopupBounds(
        { type: 'popup', state: 'fullscreen', width: 656, height: 540 },
        viewport,
        screen,
        TARGET,
      ),
    ).toBeNull();
  });

  it('expands a popup clamped into stacked mode and shifts it back onto the monitor', () => {
    expect(
      computeExtendedPopupBounds(
        { type: 'popup', state: 'normal', width: 680, height: 560, left: 1240, top: 480 },
        { innerWidth: 664, innerHeight: 520, outerWidth: 680, outerHeight: 560 },
        { availWidth: 1920, availHeight: 1040, availLeft: 0, availTop: 0 },
        TARGET,
      ),
    ).toEqual({
      width: 980,
      height: 720,
      left: 470,
      top: 160,
    });
  });

  it('expands beyond base width when browser zoom forces the viewport into stacked mode', () => {
    // 150% browser zoom: 980 DIPs outer yields ~642px CSS innerWidth (<= 760px stacked).
    const update = computeExtendedPopupBounds(
      { type: 'popup', state: 'normal', width: 980, height: 720, left: 100, top: 100 },
      { innerWidth: 642, innerHeight: 450, outerWidth: 980, outerHeight: 720 },
      { availWidth: 1920, availHeight: 1040, availLeft: 0, availTop: 0 },
      TARGET,
    );
    expect(update).not.toBeNull();
    expect(update?.width).toBeGreaterThan(980);
    expect(update?.width).toBeLessThanOrEqual(1920);
    // Resulting CSS width at 150% zoom clears the 760px stacked breakpoint.
    expect(((update?.width ?? 0) - 16) / 1.5).toBeGreaterThan(760);
  });

  it('respects secondary monitor negative availLeft when pulling an overflowing popup inward', () => {
    expect(
      computeExtendedPopupBounds(
        { type: 'popup', state: 'normal', width: 640, height: 720, left: -640, top: 100 },
        { innerWidth: 624, innerHeight: 680, outerWidth: 640, outerHeight: 720 },
        { availWidth: 1920, availHeight: 1040, availLeft: -1920, availTop: 0 },
        TARGET,
      ),
    ).toEqual({
      width: 980,
      left: -1450,
    });
  });

  it('does not resize when the screen has no room to grow', () => {
    expect(
      computeExtendedPopupBounds(
        { type: 'popup', state: 'normal', width: 700, height: 600, left: 0, top: 0 },
        { innerWidth: 684, innerHeight: 560, outerWidth: 700, outerHeight: 600 },
        { availWidth: 700, availHeight: 600, availLeft: 0, availTop: 0 },
        TARGET,
      ),
    ).toBeNull();
  });
});

const fakeWindow = (overrides: Partial<Browser.windows.Window> = {}): Browser.windows.Window => ({
  id: 1,
  type: 'popup',
  state: 'normal',
  focused: true,
  incognito: false,
  alwaysOnTop: false,
  ...overrides,
});

const fakeTab = (overrides: Partial<Browser.tabs.Tab> = {}): Partial<Browser.tabs.Tab> => ({
  id: 7,
  windowId: 99,
  index: 0,
  highlighted: true,
  active: true,
  pinned: false,
  incognito: false,
  ...overrides,
});

describe('openWindowOrTab & openOnboardingWindow', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('centers the popup over the last-focused window and enforces size if create shrinks it', async () => {
    vi.spyOn(browser.windows, 'getLastFocused').mockResolvedValue(
      fakeWindow({ id: 1, type: 'normal', left: 100, top: 50, width: 1400, height: 900 }) as never,
    );
    const createSpy = vi
      .spyOn(browser.windows, 'create')
      .mockResolvedValue(fakeWindow({ id: 42, width: 680, height: 560 }) as never);
    const updateSpy = vi
      .spyOn(browser.windows, 'update')
      .mockResolvedValue(fakeWindow({ id: 42, width: 980, height: 720 }) as never);

    await openWindowOrTab('chrome-extension://id/onboarding.html', 980, 720);

    expect(createSpy).toHaveBeenCalledWith({
      url: 'chrome-extension://id/onboarding.html',
      type: 'popup',
      width: 980,
      height: 720,
      left: 310,
      top: 140,
      focused: true,
    });
    expect(updateSpy).toHaveBeenCalledWith(42, {
      width: 980,
      height: 720,
      left: 310,
      top: 140,
      state: 'normal',
      focused: true,
    });
  });

  it('expands a narrowed existing onboarding popup in one update when refocused', async () => {
    const tab = fakeTab({ id: 7, windowId: 99 });
    vi.spyOn(browser.tabs, 'query').mockResolvedValue([tab] as never);
    vi.spyOn(browser.tabs, 'update').mockResolvedValue(tab as never);
    vi.spyOn(browser.windows, 'get').mockResolvedValue(
      fakeWindow({ id: 99, width: 640, height: 520 }) as never,
    );
    const updateSpy = vi.spyOn(browser.windows, 'update').mockResolvedValue(
      fakeWindow({
        id: 99,
        width: ONBOARDING_WINDOW_WIDTH,
        height: ONBOARDING_WINDOW_HEIGHT,
      }) as never,
    );

    await openOnboardingWindow();

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith(99, {
      width: ONBOARDING_WINDOW_WIDTH,
      height: ONBOARDING_WINDOW_HEIGHT,
      state: 'normal',
      focused: true,
    });
  });

  it('focuses an onboarding tab in a normal browser window without resizing it', async () => {
    const tab = fakeTab({ id: 8, windowId: 50 });
    vi.spyOn(browser.tabs, 'query').mockResolvedValue([tab] as never);
    vi.spyOn(browser.tabs, 'update').mockResolvedValue(tab as never);
    vi.spyOn(browser.windows, 'get').mockResolvedValue(
      fakeWindow({ id: 50, type: 'normal', width: 640, height: 520 }) as never,
    );
    const updateSpy = vi
      .spyOn(browser.windows, 'update')
      .mockResolvedValue(fakeWindow({ id: 50, type: 'normal', width: 640, height: 520 }) as never);

    await openOnboardingWindow();

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith(50, { focused: true });
  });

  it('falls back to opening a tab when browser.windows.create fails', async () => {
    vi.spyOn(browser.windows, 'create').mockRejectedValue(new Error('popups unsupported'));
    const tabCreateSpy = vi
      .spyOn(browser.tabs, 'create')
      .mockResolvedValue(fakeTab({ id: 12 }) as never);

    await openWindowOrTab('chrome-extension://id/onboarding.html', 980, 720);

    expect(tabCreateSpy).toHaveBeenCalledWith({
      url: 'chrome-extension://id/onboarding.html',
    });
  });
});

describe('ensureExtendedOnboardingWindow', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('updates a clamped onboarding popup to extended bounds', async () => {
    vi.stubGlobal('innerWidth', 640);
    vi.stubGlobal('innerHeight', 500);
    vi.stubGlobal('outerWidth', 656);
    vi.stubGlobal('outerHeight', 540);
    vi.stubGlobal('screen', { availWidth: 1920, availHeight: 1040, availLeft: 0, availTop: 0 });
    vi.spyOn(browser.windows, 'getCurrent').mockResolvedValue(
      fakeWindow({ id: 15, width: 656, height: 540, left: 1264, top: 500 }) as never,
    );
    const updateSpy = vi
      .spyOn(browser.windows, 'update')
      .mockResolvedValue(fakeWindow({ id: 15, width: 980, height: 720 }) as never);

    await ensureExtendedOnboardingWindow();

    expect(updateSpy).toHaveBeenCalledWith(15, {
      width: ONBOARDING_WINDOW_WIDTH,
      height: ONBOARDING_WINDOW_HEIGHT,
      left: 470,
      top: 160,
    });
  });

  it('skips updating when already in extended view and ignores API rejections', async () => {
    vi.stubGlobal('innerWidth', 964);
    vi.stubGlobal('innerHeight', 680);
    vi.stubGlobal('outerWidth', 980);
    vi.stubGlobal('outerHeight', 720);
    vi.stubGlobal('screen', { availWidth: 1920, availHeight: 1040, availLeft: 0, availTop: 0 });
    vi.spyOn(browser.windows, 'getCurrent').mockResolvedValue(
      fakeWindow({ id: 16, width: 980, height: 720, left: 200, top: 100 }) as never,
    );
    const updateSpy = vi.spyOn(browser.windows, 'update');

    await ensureExtendedOnboardingWindow();
    expect(updateSpy).not.toHaveBeenCalled();

    vi.spyOn(browser.windows, 'getCurrent').mockRejectedValue(new Error('unsupported'));
    await expect(ensureExtendedOnboardingWindow()).resolves.toBeUndefined();
  });
});
