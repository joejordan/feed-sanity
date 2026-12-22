import { describe, expect, it, vi } from 'vitest';
import type { CapablePage } from '../capabilities';
import type { DomEnvironment } from './dom-env';
import type { Badge, PopupTabState, QuickPopupRequest } from './platform';
import type { SiteAdapter } from './site';
import type { Store } from './storage';
import { defineCapabilityFeature } from '../capabilities';
import { createBridgeActiveToggle } from './bind';
import { PageBridge } from './bridge';
import { defineFeature } from './feature';
import { CUSTOM_FILTERS_KEY } from './filter-types';
import { ONBOARDING_STATE_KEY } from './onboarding';
import { servePageWorld } from './page-world';
import { SITE_INSTANCE_REPLACE_EVENT, SiteRegistry, scrubCommonPii, startSite } from './site';
import { readSiteEnabledHint, writeSiteEnabledHint } from './site-hint';
import { SITES_STORAGE_KEY } from './site-settings';
import { siteAccountStorageKey } from './site-storage';
import { inMemoryStore } from './testing';
import {
  applyThemePreset,
  DEFAULT_THEME_DOCUMENT,
  readEarlyThemeCss,
  THEME_DATA_KEY,
  writeEarlyThemeCss,
} from './theming';

describe('SiteRegistry, capabilities, and startSite', () => {
  it('scrubs URLs, emails, and long numbers generically', () => {
    expect(
      scrubCommonPii(
        'Failed for user@example.com at https://mail.google.com/mail/u/0/#inbox/12345678',
      ),
    ).toBe('Failed for <email> at <address>');
    expect(scrubCommonPii('id 987654321 failed')).toBe('id <number> failed');
  });

  it('activates capability features only on sites that provide all required capabilities', async () => {
    const ran: string[] = [];
    const mediaFeature = defineCapabilityFeature({
      id: 'cap_media',
      requires: ['media'] as const,
      options: {},
      setup({ caps }) {
        ran.push(typeof caps.media.onAdd);
      },
    });
    const threadFeature = defineCapabilityFeature({
      id: 'cap_threads',
      requires: ['threads'] as const,
      options: {},
      setup() {
        ran.push('threads');
      },
    });

    const site: SiteAdapter<CapablePage> = {
      id: 'demo',
      displayName: 'Demo',
      matchesHost: (host) => host === 'demo.example',
      themeCss: '',
      accountId: () => 'u1',
      scrubPii: scrubCommonPii,
      createPage: () => () => ({
        capabilities: {
          media: {
            onAdd: () => () => undefined,
            onRemove: () => () => undefined,
            around: () => undefined,
          },
        },
      }),
      features: [mediaFeature, threadFeature],
      createPanels: () => [],
    };

    const registry = new SiteRegistry().register(site);
    expect(registry.matchHost('demo.example')?.id).toBe('demo');
    expect(registry.matchHost('other.example')).toBeUndefined();

    const setBadge = vi.fn();
    const failed = await startSite(site, {
      build: 'test',
      store: inMemoryStore(),
      setBadge,
      onOpenOptions: () => () => undefined,
      installPageWorld: () => Promise.resolve(),
    });
    expect(failed).toEqual([]);
    expect(ran).toEqual(['function']);
    expect(setBadge).toHaveBeenCalled();
  });

  it('toggles any site off and back on live via v2/sites without losing Options access', async () => {
    const events: string[] = [];
    const trackedFeature = defineFeature({
      id: 'demo_feature',
      options: {
        demo_on: { section: 'General', title: 'Demo', description: 'Demo.', default: true },
      },
      enabledBy: 'demo_on',
      setup({ scope, badge }) {
        events.push('start');
        badge(2);
        scope.add(() => events.push('stop'));
      },
    });
    const site: SiteAdapter<Record<string, never>> = {
      id: 'facebook',
      displayName: 'Facebook',
      matchesHost: () => true,
      themeCss: '',
      accountId: () => 'u1',
      scrubPii: scrubCommonPii,
      createPage: () => () => ({}),
      features: [trackedFeature],
      createPanels: () => [],
    };

    const store = inMemoryStore({ [SITES_STORAGE_KEY]: { facebook: false } });
    const badges: Badge[] = [];
    const openHandlers: Array<() => void> = [];

    // Starting while disabled runs zero features yet still registers the Options handler
    // and marks the toolbar icon paused.
    await startSite(site, {
      build: 'test',
      store,
      setBadge: (badge) => badges.push(badge),
      onOpenOptions: (listener) => {
        openHandlers.push(listener);
      },
      installPageWorld: () => Promise.resolve(),
    });
    expect(events).toEqual([]);
    expect(openHandlers).toHaveLength(1);
    expect(badges.at(-1)).toEqual({ count: 0, failed: false, paused: true });

    // Opening Options while disabled prepares options lazily without starting features.
    openHandlers[0]?.();
    await vi.waitFor(() => expect(document.querySelector('#feed_sanity_options')).not.toBeNull());
    expect(events).toEqual([]);
    document.querySelector('#feed_sanity_options')?.remove();

    // Enabling the site live starts its feature and updates the badge.
    await store.set(SITES_STORAGE_KEY, { facebook: true });
    await vi.waitFor(() => expect(events).toEqual(['start']));
    expect(badges.at(-1)).toEqual({ count: 2, failed: false });

    // Disabling the site live disposes its feature scope and marks the toolbar icon paused.
    await store.set(SITES_STORAGE_KEY, { facebook: false });
    await vi.waitFor(() => expect(events).toEqual(['start', 'stop']));
    expect(badges.at(-1)).toEqual({ count: 0, failed: false, paused: true });

    // Re-enabling the site live restarts features cleanly on the same runtime.
    await store.set(SITES_STORAGE_KEY, { facebook: true });
    await vi.waitFor(() => expect(events).toEqual(['start', 'stop', 'start']));
    expect(badges.at(-1)).toEqual({ count: 2, failed: false });
  });

  it('clears the paused toolbar state on enable/re-enable even when features report zero hidden items', async () => {
    const quietFeature = defineFeature({
      id: 'quiet_feature',
      options: {},
      setup() {
        // Intentionally reports no badge count changes (count remains 0, failed remains false).
      },
    });
    const site: SiteAdapter<Record<string, never>> = {
      id: 'facebook',
      displayName: 'Facebook',
      matchesHost: () => true,
      themeCss: '',
      accountId: () => 'u1',
      scrubPii: scrubCommonPii,
      createPage: () => () => ({}),
      features: [quietFeature],
      createPanels: () => [],
    };

    const store = inMemoryStore({ [SITES_STORAGE_KEY]: { facebook: false } });
    const badges: Badge[] = [];

    await startSite(site, {
      build: 'test',
      store,
      setBadge: (badge) => badges.push(badge),
      onOpenOptions: () => () => undefined,
      installPageWorld: () => Promise.resolve(),
    });
    expect(badges.at(-1)).toEqual({ count: 0, failed: false, paused: true });

    await store.set(SITES_STORAGE_KEY, { facebook: true });
    await vi.waitFor(() => expect(badges.at(-1)).toEqual({ count: 0, failed: false }));

    await store.set(SITES_STORAGE_KEY, { facebook: false });
    await vi.waitFor(() =>
      expect(badges.at(-1)).toEqual({ count: 0, failed: false, paused: true }),
    );

    await store.set(SITES_STORAGE_KEY, { facebook: true });
    await vi.waitFor(() => expect(badges.at(-1)).toEqual({ count: 0, failed: false }));
  });

  it('batches startup reads via getMany, shares one DomEnvironment, and clears stale account-scoped early-theme cache when disabled', async () => {
    writeEarlyThemeCss('v2/facebook/u1', 'body { background: #111; }');
    writeEarlyThemeCss('v2/facebook/u2', 'body { background: #222; }');
    const backing = inMemoryStore({ [SITES_STORAGE_KEY]: { facebook: false } });
    const getSpy = vi.spyOn(backing, 'get');
    const getManySpy = vi.fn(async (keys: readonly string[]) =>
      Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await backing.get(k)]))),
    );
    const batchedStore: Store = {
      get: (key) => backing.get(key),
      getMany: getManySpy,
      set: (key, value) => backing.set(key, value),
      onChange: (key, listener) => backing.onChange(key, listener),
    };

    const receivedEnvs: Array<DomEnvironment | undefined> = [];
    const site: SiteAdapter<Record<string, never>> = {
      id: 'facebook',
      displayName: 'Facebook',
      matchesHost: () => true,
      themeCss: '',
      themeMapping: { rootSelectors: [':root'], colorVars: { '--bg': (p) => p.background } },
      accountId: () => 'u1',
      scrubPii: scrubCommonPii,
      createPage: (_data, _install, env) => {
        receivedEnvs.push(env);
        return () => ({});
      },
      features: [],
      createPanels: () => [],
    };

    await startSite(site, {
      build: 'test',
      store: batchedStore,
      setBadge: () => undefined,
      onOpenOptions: () => () => undefined,
      installPageWorld: () => Promise.resolve(),
    });

    // Batched preload ran once; disabled site cleared only this account's early-theme cache and style.
    expect(getManySpy).toHaveBeenCalledTimes(1);
    expect(getManySpy.mock.calls[0]?.[0]).toContain(`v2/facebook/u1/${CUSTOM_FILTERS_KEY}`);
    expect(readEarlyThemeCss('v2/facebook/u1')).toBe('');
    expect(readEarlyThemeCss('v2/facebook/u2')).toBe('body { background: #222; }');
    expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();

    // Updating options while disabled and then enabling reads live storage (not stale T=0 preload)
    // and receives a single shared DomEnvironment.
    getSpy.mockClear();
    await backing.set('v2/facebook/u1/options', { demo: true });
    await backing.set(SITES_STORAGE_KEY, { facebook: true });
    await vi.waitFor(() => expect(receivedEnvs).toHaveLength(1));
    expect(receivedEnvs[0]).toBeDefined();
    expect(getSpy).toHaveBeenCalledWith('v2/facebook/u1/options');
  });

  it('defers createPanels until the user opens the Options dialog and caches them across reopens', async () => {
    const createPanels = vi.fn(() => []);
    const openHandlers: Array<() => void> = [];
    const site: SiteAdapter<Record<string, never>> = {
      id: 'facebook',
      displayName: 'Facebook',
      matchesHost: () => true,
      themeCss: '',
      themeMapping: { rootSelectors: [':root'], colorVars: { '--bg': (p) => p.background } },
      accountId: () => 'u1',
      scrubPii: scrubCommonPii,
      createPage: () => () => ({}),
      features: [],
      createPanels,
    };

    await startSite(site, {
      build: 'test',
      store: inMemoryStore(),
      setBadge: () => undefined,
      onOpenOptions: (listener) => {
        openHandlers.push(listener);
      },
      installPageWorld: () => Promise.resolve(),
    });

    // Startup runs cleanly without constructing any Settings panel UI or subscriptions.
    expect(createPanels).not.toHaveBeenCalled();

    // First Options open constructs panels once; reopening reuses them.
    openHandlers[0]?.();
    await vi.waitFor(() => expect(createPanels).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(document.querySelector('#feed_sanity_options')).not.toBeNull());
    openHandlers[0]?.();
    expect(createPanels).toHaveBeenCalledTimes(1);
    document
      .querySelector('#feed_sanity_options')
      ?.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')
      ?.click();
  });

  it('wires popup state, live theme previews (gated by site enablement), and Userscript quick popup library', async () => {
    const mochaDoc = applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha');
    const warmDoc = applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper');
    const store = inMemoryStore({
      [`v2/facebook/u1/${THEME_DATA_KEY}`]: mochaDoc,
    });

    let getPopupState: (() => Promise<PopupTabState>) | undefined;
    let sendThemePreview: ((doc: typeof DEFAULT_THEME_DOCUMENT | null) => void) | undefined;
    let getQuickPopupReq: (() => Promise<QuickPopupRequest>) | undefined;
    const hostModes: Array<string | null> = [];

    const site: SiteAdapter<Record<string, never>> = {
      id: 'facebook',
      displayName: 'Facebook',
      matchesHost: () => true,
      themeCss: '',
      themeMapping: { rootSelectors: [':root'], colorVars: { '--bg': (p) => p.background } },
      accountId: () => 'u1',
      scrubPii: scrubCommonPii,
      createPage: () => () => ({}),
      features: [],
      createPanels: () => [],
      createHostModeSync: () => ({ set: (scheme) => hostModes.push(scheme), dispose: vi.fn() }),
    };

    await startSite(site, {
      build: 'test',
      store,
      setBadge: () => undefined,
      onOpenOptions: () => () => undefined,
      onPopupStateRequest: (handler) => {
        getPopupState = handler;
      },
      onThemePreview: (listener) => {
        sendThemePreview = listener;
      },
      registerQuickPopup: (getReq) => {
        getQuickPopupReq = getReq;
      },
      installPageWorld: () => Promise.resolve(),
    });

    await vi.waitFor(() =>
      expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#1e1e2e'),
    );

    const popupState = await getPopupState?.();
    expect(popupState).toEqual({
      siteId: 'facebook',
      displayName: 'Facebook',
      storagePrefix: 'v2/facebook/u1',
      enabled: true,
      hiddenCount: 0,
    });

    // Live theme preview applies Warm Paper, previews Site Default cleanly, and restores Mocha on null.
    sendThemePreview?.(warmDoc);
    expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#f4efe6');

    sendThemePreview?.(DEFAULT_THEME_DOCUMENT);
    expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();

    sendThemePreview?.(null);
    expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#1e1e2e');

    // Userscript quick popup receives the shared themeLibrary and working onPreviewTheme callback.
    const req = await getQuickPopupReq?.();
    expect(req?.themeLibrary).toBeDefined();
    expect(req?.onPreviewTheme).toBeTypeOf('function');
    req?.onPreviewTheme?.(warmDoc);
    expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#f4efe6');
    req?.onPreviewTheme?.(null);
    expect(document.querySelector('#feed_sanity_user_theme')?.textContent).toContain('#1e1e2e');

    // Disabling the site clears theming and ignores subsequent preview requests.
    await store.set(SITES_STORAGE_KEY, { facebook: false });
    await vi.waitFor(() => expect(document.querySelector('#feed_sanity_user_theme')).toBeNull());
    sendThemePreview?.(warmDoc);
    expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();

    // The host's own mode followed every polarity change, including previews and the pause.
    expect(hostModes).toEqual(['dark', 'light', null, 'dark', 'light', 'dark', null]);
  });

  it('cleanly tears down a prior instance and orphaned legacy DOM artifacts on live upgrade', async () => {
    const events: string[] = [];
    const trackedFeature = defineFeature({
      id: 'upgrade_feature',
      options: {},
      setup({ scope }) {
        const marker = document.createElement('span');
        marker.setAttribute('data-feed-sanity', '');
        marker.className = 'upgrade-marker';
        document.body.append(marker);
        events.push('start');
        scope.add(() => {
          marker.remove();
          events.push('stop');
        });
      },
    });
    const site: SiteAdapter<Record<string, never>> = {
      id: 'facebook',
      displayName: 'Facebook',
      matchesHost: () => true,
      themeCss: '',
      accountId: () => 'u1',
      scrubPii: scrubCommonPii,
      createPage: () => () => ({}),
      features: [trackedFeature],
      createPanels: () => [],
    };

    // Simulate legacy pre-teardown artifacts sitting in the DOM before the first boot.
    const legacyUi = document.createElement('div');
    legacyUi.setAttribute('data-feed-sanity', '');
    legacyUi.id = 'legacy_ui';
    const post = document.createElement('article');
    post.setAttribute('data-feed-sanity-post', '1');
    post.setAttribute('data-feed-sanity-post-id', '1000000999');
    post.setAttribute('data-feed-sanity-popup-post', '');
    document.body.append(legacyUi, post);

    const store = inMemoryStore();
    const unsubOptions = vi.fn();
    const unsubPopup = vi.fn();
    const unsubPreview = vi.fn();
    const stopBadge = vi.fn();

    await startSite(site, {
      build: 'test',
      store,
      setBadge: () => undefined,
      stopBadge,
      onOpenOptions: () => unsubOptions,
      onPopupStateRequest: () => unsubPopup,
      onThemePreview: () => unsubPreview,
      installPageWorld: () => Promise.resolve(),
    });

    expect(document.querySelector('#legacy_ui')).toBeNull();
    expect(post.hasAttribute('data-feed-sanity-post')).toBe(false);
    expect(post.hasAttribute('data-feed-sanity-post-id')).toBe(false);
    expect(post.hasAttribute('data-feed-sanity-popup-post')).toBe(false);
    expect(document.querySelectorAll('.upgrade-marker')).toHaveLength(1);
    expect(events).toEqual(['start']);

    // Starting a second instance (simulating extension reload/upgrade in the same tab)
    // disposes the first instance cleanly so zero duplicate UI or platform listeners remain.
    await startSite(site, {
      build: 'test',
      store,
      setBadge: () => undefined,
      onOpenOptions: () => () => undefined,
      installPageWorld: () => Promise.resolve(),
    });

    expect(events).toEqual(['start', 'stop', 'start']);
    expect(unsubOptions).toHaveBeenCalledTimes(1);
    expect(unsubPopup).toHaveBeenCalledTimes(1);
    expect(unsubPreview).toHaveBeenCalledTimes(1);
    expect(stopBadge).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('.upgrade-marker')).toHaveLength(1);
    post.remove();
  });

  it('ignores spoofed replace events from host page JS while runtime is alive, and disposes once invalidated', async () => {
    const events: string[] = [];
    const trackedFeature = defineFeature({
      id: 'spoof_guard_feature',
      options: {},
      setup({ scope }) {
        events.push('start');
        scope.add(() => events.push('stop'));
      },
    });
    const site: SiteAdapter<Record<string, never>> = {
      id: 'facebook',
      displayName: 'Facebook',
      matchesHost: () => true,
      themeCss: '',
      accountId: () => 'u1',
      scrubPii: scrubCommonPii,
      createPage: () => () => ({}),
      features: [trackedFeature],
      createPanels: () => [],
    };

    let invalidated = false;
    await startSite(site, {
      build: 'test',
      store: inMemoryStore(),
      setBadge: () => undefined,
      onOpenOptions: () => () => undefined,
      isContextInvalidated: () => Promise.resolve(invalidated),
      installPageWorld: () => Promise.resolve(),
    });
    expect(events).toEqual(['start']);

    // Host page JS spoofing SITE_INSTANCE_REPLACE_EVENT while runtime is alive is ignored.
    document.dispatchEvent(new CustomEvent(SITE_INSTANCE_REPLACE_EVENT, { detail: 'spoofed' }));
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(['start']);

    // Once the extension runtime is invalidated (reloaded/unloaded), replacement disposes cleanly.
    invalidated = true;
    document.dispatchEvent(new CustomEvent(SITE_INSTANCE_REPLACE_EVENT, { detail: 'new-ext' }));
    await vi.waitFor(() => expect(events).toEqual(['start', 'stop']));
  });

  it('completes every teardown step on replacement even if a store unsubscribe throws', async () => {
    const tornDown: string[] = [];
    const backing = inMemoryStore();
    const throwingStore: Store = {
      get: (key) => backing.get(key),
      set: (key, value) => backing.set(key, value),
      onChange(key, listener) {
        const stop = backing.onChange(key, listener);
        return () => {
          tornDown.push(`unsubscribe:${key}`);
          stop?.();
          throw new TypeError("Cannot read properties of undefined (reading 'onChanged')");
        };
      },
    };
    const site: SiteAdapter<Record<string, never>> = {
      id: 'facebook',
      displayName: 'Facebook',
      matchesHost: () => true,
      themeCss: '',
      accountId: () => 'u1',
      scrubPii: scrubCommonPii,
      createPage: () => () => ({}),
      features: [
        defineFeature({
          id: 'resilient_dispose_feature',
          options: {},
          setup({ data, scope }) {
            void data.value('items', () => []);
            scope.add(() => tornDown.push('feature:stop'));
          },
        }),
      ],
      createPanels: () => [],
    };

    await startSite(site, {
      build: 'test',
      store: throwingStore,
      setBadge: () => undefined,
      stopBadge: () => tornDown.push('badge:stop'),
      onOpenOptions: () => () => tornDown.push('options-listener:stop'),
      isContextInvalidated: () => true,
      installPageWorld: () => Promise.resolve(),
    });

    // Replacement must not throw and must still dispose options, saved data, and site settings.
    expect(() =>
      document.dispatchEvent(new CustomEvent(SITE_INSTANCE_REPLACE_EVENT, { detail: 'next-ext' })),
    ).not.toThrow();
    expect(tornDown).toContain('options-listener:stop');
    expect(tornDown).toContain('badge:stop');
    expect(tornDown).toContain('feature:stop');
    expect(tornDown).toContain('unsubscribe:v2/facebook/u1/options');
    expect(tornDown).toContain('unsubscribe:v2/facebook/u1/items');
    expect(tornDown).toContain(`unsubscribe:${SITES_STORAGE_KEY}`);
  });

  it('disarms a stale MAIN-world hint with keepRemoteAlive and still activates live when re-enabled without reload', async () => {
    const toggleCalls: boolean[] = [];
    const server = servePageWorld({}, { 'reddit-active': (enabled) => toggleCalls.push(enabled) });
    writeSiteEnabledHint('reddit', true);

    try {
      const store = inMemoryStore({ [SITES_STORAGE_KEY]: { reddit: false } });
      const site: SiteAdapter<Record<string, never>> = {
        id: 'reddit',
        displayName: 'Reddit',
        pageWorldActiveToggle: 'reddit-active',
        matchesHost: () => true,
        themeCss: '',
        accountId: () => 'u1',
        scrubPii: scrubCommonPii,
        createPage: (_data, installPageWorld, env) => {
          const bridge = new PageBridge(installPageWorld, { reconnectOnReady: true });
          env?.scope.add(() => bridge.dispose());
          const activeToggle = createBridgeActiveToggle(
            bridge,
            'reddit-active',
            readSiteEnabledHint('reddit', false),
          );
          const factory = () => ({});
          return Object.assign(factory, {
            setActive(active: boolean) {
              activeToggle.setPinned(active);
              if (active) {
                void activeToggle.activate();
              } else {
                void activeToggle.deactivate();
              }
            },
          });
        },
        features: [],
        createPanels: () => [],
      };

      await startSite(site, {
        build: 'test',
        store,
        setBadge: () => undefined,
        onOpenOptions: () => () => undefined,
        installPageWorld: () => Promise.resolve(),
      });

      // Stale hint was disarmed without killing servePageWorld.
      await vi.waitFor(() => expect(toggleCalls).toEqual([false]));

      // Re-enabling live connects to the still-alive MAIN-world server and activates the toggle.
      await store.set(SITES_STORAGE_KEY, { reddit: true });
      await vi.waitFor(() => expect(toggleCalls).toEqual([false, true]));

      // Pausing live deactivates again; re-enabling activates once more.
      await store.set(SITES_STORAGE_KEY, { reddit: false });
      await vi.waitFor(() => expect(toggleCalls).toEqual([false, true, false]));
      await store.set(SITES_STORAGE_KEY, { reddit: true });
      await vi.waitFor(() => expect(toggleCalls).toEqual([false, true, false, true]));
    } finally {
      server.dispose();
    }
  });

  it('records active non-anonymous account ID atomically per site for extension platforms, skipping anonymous, disabled, and userscript boots', async () => {
    const makeAdapter = (id: string, accountId: string): SiteAdapter => ({
      id,
      displayName: id,
      matchesHost: () => true,
      themeCss: '',
      accountId: () => accountId,
      scrubPii: scrubCommonPii,
      createPage: () => () => ({}),
      features: [],
      createPanels: () => [],
    });

    const store = inMemoryStore();
    const setSpy = vi.spyOn(store, 'set');
    const extPlatform = {
      build: 'test',
      store,
      setBadge: () => undefined,
      onOpenOptions: () => () => undefined,
      onPopupStateRequest: () => () => undefined,
      installPageWorld: () => Promise.resolve(),
    };

    // Enabled extension site with valid account ID records `v2/site-account/facebook` exactly once.
    await startSite(makeAdapter('facebook', '1000123'), extPlatform);
    await vi.waitFor(async () =>
      expect(await store.get(siteAccountStorageKey('facebook'))).toBe('1000123'),
    );
    expect(
      setSpy.mock.calls.filter(([key]) => key === siteAccountStorageKey('facebook')),
    ).toHaveLength(1);

    // Repeat boot with identical account ID skips redundant write.
    setSpy.mockClear();
    await startSite(makeAdapter('facebook', '1000123'), extPlatform);
    await Promise.resolve();
    expect(setSpy).not.toHaveBeenCalledWith(siteAccountStorageKey('facebook'), expect.anything());

    // Anonymous account, slash-containing ID, userscript (no onPopupStateRequest), and disabled site do not write.
    await startSite(makeAdapter('x', 'anonymous'), extPlatform);
    await startSite(makeAdapter('x', 'bad/id'), extPlatform);
    const { onPopupStateRequest: _, ...userscriptStub } = extPlatform;
    await startSite(makeAdapter('gmail', 'u0'), userscriptStub);
    await store.set(SITES_STORAGE_KEY, { reddit: false });
    await startSite(makeAdapter('reddit', 'u42'), extPlatform);
    await Promise.resolve();
    expect(await store.get(siteAccountStorageKey('x'))).toBeUndefined();
    expect(await store.get(siteAccountStorageKey('reddit'))).toBeUndefined();
    expect(await store.get(siteAccountStorageKey('gmail'))).toBeUndefined();

    // Enabling an initially-disabled site live records its active account slot immediately.
    await store.set(SITES_STORAGE_KEY, { reddit: true });
    await vi.waitFor(async () =>
      expect(await store.get(siteAccountStorageKey('reddit'))).toBe('u42'),
    );
  });

  it('seeds onboarding starter-mode defaults on first visit without overwriting pre-existing saved options', async () => {
    const store = inMemoryStore({
      [ONBOARDING_STATE_KEY]: {
        starterMode: 'focus',
        siteDefaults: {
          facebook: { hide_reels: true, hide_stories: true },
        },
      },
    });
    const observed: Array<boolean> = [];
    const feature = defineFeature({
      id: 'reels_test',
      options: {
        hide_reels: {
          section: 'Feed',
          title: 'Hide reels',
          description: 'Test option',
          default: false,
        },
      },
      setup({ options }) {
        observed.push(options.get('hide_reels'));
      },
    });
    const makeSite = (accountId: string): SiteAdapter => ({
      id: 'facebook',
      displayName: 'Facebook',
      matchesHost: () => true,
      themeCss: '',
      accountId: () => accountId,
      scrubPii: scrubCommonPii,
      createPage: () => () => ({}),
      features: [feature],
      createPanels: () => [],
    });
    const platform = {
      build: 'test',
      store,
      setBadge: () => undefined,
      onOpenOptions: () => () => undefined,
      installPageWorld: () => Promise.resolve(),
    };

    // First visit for a fresh account seeds options from `v2/onboarding.siteDefaults`.
    await startSite(makeSite('user-new'), platform);
    expect(observed).toEqual([true]);
    expect(await store.get('v2/facebook/user-new/options')).toEqual({
      hide_reels: true,
      hide_stories: true,
    });

    // An account with pre-existing saved options is never overwritten by onboarding seeds.
    await store.set('v2/facebook/user-existing/options', { hide_reels: false });
    await startSite(makeSite('user-existing'), platform);
    expect(observed).toEqual([true, false]);
    expect(await store.get('v2/facebook/user-existing/options')).toEqual({
      hide_reels: false,
    });
  });
});
