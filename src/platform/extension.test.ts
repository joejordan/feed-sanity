import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { isContextInvalidatedError } from '../core/log';
import { DEFAULT_THEME_DOCUMENT, findThemePreset, presetToThemeDocument } from '../core/theming';
import { BADGE_DELAY_MS, buildName, extensionPlatform } from './extension';
import { extensionStore } from './extension-store';
import {
  badgeMessage,
  fetchThemeUrlMessage,
  GET_POPUP_STATE,
  isThemeUrlFetchResult,
  NAVIGATE_OPTIONS,
  navigateOptionsMessage,
  OPEN_ONBOARDING,
  OPEN_OPTIONS,
  openOptionsMessage,
  parseFetchThemeUrlMessage,
  parseNavigateOptionsMessage,
  THEME_PREVIEW_PORT,
  themePreviewMessage,
} from './messages';

describe('extensionPlatform', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  afterEach(() => {
    extensionPlatform.stopBadge?.();
    vi.useRealTimers();
  });

  it('opens the options when the background script or popup says so, and ignores other messages', async () => {
    const listener = vi.fn();
    extensionPlatform.onOpenOptions(listener);

    await browser.runtime.sendMessage('something else');
    expect(listener).not.toHaveBeenCalled();

    await browser.runtime.sendMessage(OPEN_OPTIONS);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith(undefined);

    await browser.runtime.sendMessage(openOptionsMessage('Appearance'));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith('Appearance');
  });

  it('says whether the background opened the setup guide', async () => {
    // Nothing is listening yet, so the message can't be delivered.
    await expect(extensionPlatform.openSetupGuide?.()).resolves.toBe(false);

    let ok = true;
    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message === OPEN_ONBOARDING) {
        sendResponse({ ok });
      }
      return true;
    });
    await expect(extensionPlatform.openSetupGuide?.()).resolves.toBe(true);
    ok = false;
    await expect(extensionPlatform.openSetupGuide?.()).resolves.toBe(false);
  });

  it('answers popup state requests with the active tab metadata', async () => {
    extensionPlatform.onPopupStateRequest?.(async () => ({
      siteId: 'x',
      displayName: 'X (Twitter)',
      storagePrefix: 'x/42',
      enabled: true,
      hiddenCount: 5,
    }));

    const reply = await browser.runtime.sendMessage(GET_POPUP_STATE);
    expect(reply).toEqual({
      siteId: 'x',
      displayName: 'X (Twitter)',
      storagePrefix: 'x/42',
      enabled: true,
      hiddenCount: 5,
    });
  });

  it('streams validated theme previews over the preview port and clears on disconnect', () => {
    type ConnectHandler = Parameters<typeof browser.runtime.onConnect.addListener>[0];
    let onConnect: ConnectHandler | undefined;
    vi.spyOn(browser.runtime.onConnect, 'addListener').mockImplementation((handler) => {
      onConnect = handler;
    });

    const createFakePort = (name: string) => {
      const messageListeners: Array<(msg: unknown) => void> = [];
      const disconnectListeners: Array<() => void> = [];
      const port = {
        name,
        onMessage: { addListener: (fn: (msg: unknown) => void) => messageListeners.push(fn) },
        onDisconnect: { addListener: (fn: () => void) => disconnectListeners.push(fn) },
      };
      onConnect?.(port as unknown as Parameters<ConnectHandler>[0]);
      return {
        send: (msg: unknown) => {
          for (const fn of messageListeners) {
            fn(msg);
          }
        },
        disconnect: () => {
          for (const fn of disconnectListeners) {
            fn();
          }
        },
      };
    };

    const listener = vi.fn();
    extensionPlatform.onThemePreview?.(listener);

    const mochaDoc = presetToThemeDocument(findThemePreset('catppuccin-mocha')!);
    const ignoredPort = createFakePort('other-port');
    ignoredPort.send(themePreviewMessage(mochaDoc));
    expect(listener).not.toHaveBeenCalled();

    const port = createFakePort(THEME_PREVIEW_PORT);
    port.send({ type: 'preview', document: { bogus: true } });
    expect(listener).not.toHaveBeenCalled();

    port.send(themePreviewMessage(mochaDoc));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith(mochaDoc);

    port.send(themePreviewMessage(null));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith(null);

    // Disconnecting while not previewing does not emit a redundant clear.
    port.disconnect();
    expect(listener).toHaveBeenCalledTimes(2);

    // Disconnecting mid-preview (e.g. abrupt popup close) always emits a null clear.
    const secondPort = createFakePort(THEME_PREVIEW_PORT);
    secondPort.send(themePreviewMessage(DEFAULT_THEME_DOCUMENT));
    expect(listener).toHaveBeenCalledTimes(3);
    secondPort.disconnect();
    expect(listener).toHaveBeenCalledTimes(4);
    expect(listener).toHaveBeenLastCalledWith(null);
  });

  it('names the browser it was built for', () => {
    // The unit tests run as the Chrome build.
    expect(extensionPlatform.build).toBe('Chrome extension');
    expect(buildName('firefox')).toBe('Firefox extension');
    expect(buildName('safari')).toBe('Safari extension');
  });

  it('sends the last of the badges set close together to the background script', async () => {
    vi.useFakeTimers();
    const send = vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue(undefined);

    extensionPlatform.setBadge({ count: 1, failed: false });
    extensionPlatform.setBadge({ count: 2, failed: false });
    extensionPlatform.setBadge({ count: 3, failed: false });
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(BADGE_DELAY_MS);

    expect(send).toHaveBeenCalledExactlyOnceWith(badgeMessage({ count: 3, failed: false }));

    extensionPlatform.setBadge({ count: 0, failed: true });
    await vi.advanceTimersByTimeAsync(BADGE_DELAY_MS);
    expect(send).toHaveBeenLastCalledWith(badgeMessage({ count: 0, failed: true }));

    // Count-only updates with identical `failed` and `paused` skip redundant IPC wakeups.
    extensionPlatform.setBadge({ count: 9, failed: true });
    await vi.advanceTimersByTimeAsync(BADGE_DELAY_MS);
    expect(send).toHaveBeenCalledTimes(2);

    // Toggling `paused` sends a fresh update.
    extensionPlatform.setBadge({ count: 9, failed: true, paused: true });
    await vi.advanceTimersByTimeAsync(BADGE_DELAY_MS);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenLastCalledWith(badgeMessage({ count: 9, failed: true, paused: true }));
  });

  it('sends the badge again when the page comes back from the back and forward cache', async () => {
    vi.useFakeTimers();
    const send = vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue(undefined);
    extensionPlatform.setBadge({ count: 4, failed: false });
    await vi.advanceTimersByTimeAsync(BADGE_DELAY_MS);
    expect(send).toHaveBeenCalledTimes(1);

    dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    expect(send).toHaveBeenCalledTimes(1);
    dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));

    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(badgeMessage({ count: 4, failed: false }));
  });

  it('says nothing when the background script cannot be reached', async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(browser.runtime, 'sendMessage').mockRejectedValue(new Error('no receiver'));

    extensionPlatform.setBadge({ count: 1, failed: false });
    await vi.advanceTimersByTimeAsync(BADGE_DELAY_MS);

    expect(error).not.toHaveBeenCalled();
  });

  it('says nothing when the extension was reloaded under the page', async () => {
    vi.useFakeTimers();
    const send = vi.spyOn(browser.runtime, 'sendMessage').mockImplementation(() => {
      throw new Error('Extension context invalidated.');
    });

    extensionPlatform.setBadge({ count: 1, failed: false });
    await vi.advanceTimersByTimeAsync(BADGE_DELAY_MS);

    expect(send).toHaveBeenCalled();
  });

  it('serializes overlapping sends, drains reverts, ignores stale pre-stop completions, and retries after failure', async () => {
    vi.useFakeTimers();
    const pending: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
    const send = vi.spyOn(browser.runtime, 'sendMessage').mockImplementation(
      () =>
        new Promise<void>((resolve, reject) => {
          pending.push({ resolve, reject });
        }),
    );

    // Initial active badge (`0:0`) succeeds.
    extensionPlatform.setBadge({ count: 0, failed: false });
    await vi.advanceTimersByTimeAsync(BADGE_DELAY_MS);
    expect(send).toHaveBeenCalledTimes(1);
    pending.shift()!.resolve();
    await Promise.resolve();

    // Pause (`0:1`) starts sending, then user unpauses back to `0:0` before the first send resolves.
    extensionPlatform.setBadge({ count: 0, failed: false, paused: true });
    await vi.advanceTimersByTimeAsync(BADGE_DELAY_MS);
    expect(send).toHaveBeenCalledTimes(2);

    extensionPlatform.setBadge({ count: 0, failed: false, paused: false });
    await vi.advanceTimersByTimeAsync(BADGE_DELAY_MS);
    // Must not overlap while #2 is still in flight.
    expect(send).toHaveBeenCalledTimes(2);

    // Resolving #2 immediately drains the reverted `0:0` state.
    pending.shift()!.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenLastCalledWith(badgeMessage({ count: 0, failed: false, paused: false }));

    // Calling stopBadge() while #3 is in flight invalidates #3 so its later resolution cannot
    // clobber a fresh post-stop send.
    extensionPlatform.stopBadge?.();
    extensionPlatform.setBadge({ count: 1, failed: true });
    await vi.advanceTimersByTimeAsync(BADGE_DELAY_MS);
    expect(send).toHaveBeenCalledTimes(4);

    pending.shift()!.resolve(); // Stale #3 settles — ignored.
    await Promise.resolve();
    pending.shift()!.reject(new Error('transient worker wake error')); // #4 fails.
    await Promise.resolve();
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(4);

    // Next update with the same failed state retries because #4 never succeeded.
    extensionPlatform.setBadge({ count: 2, failed: true });
    await vi.advanceTimersByTimeAsync(BADGE_DELAY_MS);
    expect(send).toHaveBeenCalledTimes(5);
    expect(send).toHaveBeenLastCalledWith(badgeMessage({ count: 2, failed: true }));
    pending.shift()!.resolve();
  });

  it('parses FETCH_THEME_URL messages, validates replies, and handles background fetch errors', async () => {
    const sampleUrl = 'https://themes.example.com/tide.fstheme.json';
    expect(parseFetchThemeUrlMessage(fetchThemeUrlMessage(sampleUrl))).toBe(sampleUrl);
    expect(parseFetchThemeUrlMessage({ type: 'feed-sanity/fetch-theme-url', url: '' })).toBeNull();
    expect(parseFetchThemeUrlMessage({ type: 'feed-sanity/fetch-theme-url', url: 42 })).toBeNull();
    expect(parseFetchThemeUrlMessage({ type: 'other', url: sampleUrl })).toBeNull();
    expect(parseFetchThemeUrlMessage('not-an-object')).toBeNull();

    expect(isThemeUrlFetchResult({ ok: true, text: '{}', finalUrl: sampleUrl })).toBe(true);
    expect(isThemeUrlFetchResult({ ok: false, error: 'HTTP 404' })).toBe(true);
    expect(isThemeUrlFetchResult({ ok: true, text: '{}' })).toBe(false);
    expect(isThemeUrlFetchResult({ ok: false })).toBe(false);
    expect(isThemeUrlFetchResult(null)).toBe(false);

    const send = vi.spyOn(browser.runtime, 'sendMessage') as unknown as ReturnType<typeof vi.fn>;
    send.mockResolvedValueOnce({
      ok: true,
      text: '{"format":"feed-sanity-theme"}',
      finalUrl: sampleUrl,
    });
    await expect(extensionPlatform.fetchThemeUrl?.(sampleUrl)).resolves.toEqual({
      ok: true,
      text: '{"format":"feed-sanity-theme"}',
      finalUrl: sampleUrl,
    });
    expect(send).toHaveBeenLastCalledWith(fetchThemeUrlMessage(sampleUrl));

    send.mockResolvedValueOnce({ ok: false, error: 'Server returned HTTP 404.' });
    await expect(extensionPlatform.fetchThemeUrl?.(sampleUrl)).resolves.toEqual({
      ok: false,
      error: 'Server returned HTTP 404.',
    });

    send.mockResolvedValueOnce({ unexpected: true });
    await expect(extensionPlatform.fetchThemeUrl?.(sampleUrl)).resolves.toEqual({
      ok: false,
      error: 'Unexpected response while fetching theme URL.',
    });

    send.mockRejectedValueOnce(new Error('Extension context invalidated.'));
    await expect(extensionPlatform.fetchThemeUrl?.(sampleUrl)).resolves.toEqual({
      ok: false,
      error: 'Extension background is unavailable — reload the tab and retry.',
    });
  });

  it('builds and parses NAVIGATE_OPTIONS messages cleanly', () => {
    expect(navigateOptionsMessage({ siteId: 'x', section: 'Appearance' })).toEqual({
      type: NAVIGATE_OPTIONS,
      siteId: 'x',
      section: 'Appearance',
    });
    expect(navigateOptionsMessage({})).toEqual({ type: NAVIGATE_OPTIONS });
    expect(
      parseNavigateOptionsMessage(navigateOptionsMessage({ siteId: 'x', section: 'Sites' })),
    ).toEqual({
      siteId: 'x',
      section: 'Sites',
    });
    expect(
      parseNavigateOptionsMessage({ type: NAVIGATE_OPTIONS, siteId: '', section: 42 }),
    ).toEqual({});
    expect(parseNavigateOptionsMessage({ type: 'other', siteId: 'x' })).toBeNull();
    expect(parseNavigateOptionsMessage(null)).toBeNull();
  });

  it('tolerates missing or invalidated browser.storage and browser.runtime namespaces during subscribe and teardown', async () => {
    vi.spyOn(browser.runtime.onConnect, 'addListener').mockImplementation(() => undefined);
    const originalStorage = Object.getOwnPropertyDescriptor(browser, 'storage');
    const originalRuntime = Object.getOwnPropertyDescriptor(browser, 'runtime');
    try {
      const stopStorage = extensionStore.onChange('k', vi.fn());
      const stopOptions = extensionPlatform.onOpenOptions(vi.fn());
      const stopPopup = extensionPlatform.onPopupStateRequest?.(async () => ({
        siteId: 'facebook',
        displayName: 'Facebook',
        storagePrefix: 'facebook/u1',
        enabled: true,
        hiddenCount: 0,
      }));
      const stopPreview = extensionPlatform.onThemePreview?.(vi.fn());

      // Simulate Chrome invalidating the content script context on extension reload.
      Object.defineProperty(browser, 'storage', {
        configurable: true,
        value: undefined,
      });
      Object.defineProperty(browser, 'runtime', {
        configurable: true,
        value: undefined,
      });

      // Teardown and fresh subscriptions must not throw `Cannot read properties of undefined`.
      expect(() => stopStorage?.()).not.toThrow();
      expect(() => stopOptions?.()).not.toThrow();
      expect(() => stopPopup?.()).not.toThrow();
      expect(() => stopPreview?.()).not.toThrow();
      expect(() => extensionStore.onChange('k', vi.fn())?.()).not.toThrow();
      expect(() => extensionPlatform.onOpenOptions(vi.fn())?.()).not.toThrow();
      expect(extensionPlatform.isContextInvalidated?.()).toBe(true);

      // Storage reads/writes reject with a recognized context-invalidation error.
      const getErr = await extensionStore.get('k').catch((err: unknown) => err);
      const getManyErr = await extensionStore.getMany?.(['k']).catch((err: unknown) => err);
      const setErr = await extensionStore.set('k', 1).catch((err: unknown) => err);
      expect(isContextInvalidatedError(getErr)).toBe(true);
      expect(isContextInvalidatedError(getManyErr)).toBe(true);
      expect(isContextInvalidatedError(setErr)).toBe(true);
    } finally {
      if (originalStorage) {
        Object.defineProperty(browser, 'storage', originalStorage);
      }
      if (originalRuntime) {
        Object.defineProperty(browser, 'runtime', originalRuntime);
      }
    }
  });

  it('swallows Extension context invalidated errors on listener teardown but rethrows unexpected live errors', () => {
    const addSpy = vi.spyOn(browser.storage.onChanged, 'addListener');
    const removeSpy = vi.spyOn(browser.storage.onChanged, 'removeListener');

    removeSpy.mockImplementationOnce(() => {
      throw new Error('Extension context invalidated.');
    });
    const stopInvalidated = extensionStore.onChange('k', vi.fn());
    expect(() => stopInvalidated?.()).not.toThrow();

    addSpy.mockImplementationOnce(() => {
      throw new Error('Extension context invalidated.');
    });
    expect(() => extensionStore.onChange('k', vi.fn())).not.toThrow();

    // While the extension runtime is alive, unrelated errors must still surface.
    const liveError = new Error('Unexpected listener failure');
    addSpy.mockImplementationOnce(() => {
      throw liveError;
    });
    expect(() => extensionStore.onChange('k', vi.fn())).toThrow(liveError);

    removeSpy.mockImplementationOnce(() => {
      throw liveError;
    });
    const stopLive = extensionStore.onChange('k', vi.fn());
    expect(() => stopLive?.()).toThrow(liveError);
  });

  it('normalizes throwing browser.storage and browser.runtime getters on invalidation and rethrows unrelated live getter errors', async () => {
    const originalStorage = Object.getOwnPropertyDescriptor(browser, 'storage');
    const originalRuntime = Object.getOwnPropertyDescriptor(browser, 'runtime');
    try {
      // Throwing runtime + storage getters when the extension context is invalidated.
      const getterCause = new Error('Storage getter unavailable');
      Object.defineProperty(browser, 'runtime', {
        configurable: true,
        get() {
          throw new Error('Runtime getter unavailable');
        },
      });
      Object.defineProperty(browser, 'storage', {
        configurable: true,
        get() {
          throw getterCause;
        },
      });

      expect(extensionPlatform.isContextInvalidated?.()).toBe(true);
      expect(() => extensionStore.onChange('k', vi.fn())?.()).not.toThrow();
      expect(() => extensionPlatform.onOpenOptions(vi.fn())?.()).not.toThrow();

      for (const promise of [
        extensionStore.get('k'),
        extensionStore.getMany?.(['k']) ?? Promise.resolve(),
        extensionStore.set('k', 1),
      ]) {
        const err = await promise.catch((caught: unknown) => caught);
        expect(isContextInvalidatedError(err)).toBe(true);
        expect((err as Error).cause).toBe(getterCause);
      }

      // Restore live runtime: an unrelated throwing browser.storage getter must surface as-is.
      if (originalRuntime) {
        Object.defineProperty(browser, 'runtime', originalRuntime);
      }
      const unexpectedGetterError = new Error('Unexpected storage getter failure');
      Object.defineProperty(browser, 'storage', {
        configurable: true,
        get() {
          throw unexpectedGetterError;
        },
      });

      await expect(extensionStore.get('k')).rejects.toBe(unexpectedGetterError);
      await expect(extensionStore.getMany?.(['k'])).rejects.toBe(unexpectedGetterError);
      await expect(extensionStore.set('k', 1)).rejects.toBe(unexpectedGetterError);
    } finally {
      if (originalStorage) {
        Object.defineProperty(browser, 'storage', originalStorage);
      }
      if (originalRuntime) {
        Object.defineProperty(browser, 'runtime', originalRuntime);
      }
    }
  });
});
