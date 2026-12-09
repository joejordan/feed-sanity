import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContentShieldState } from '../../core/content-signals';
import type { Platform } from '../../core/platform';
import type { ScopeHideReason } from './scope-filter-bar';
import { DEFAULT_CONTENT_SHIELD_STATE } from '../../core/content-signals';
import { createDomEnvironment } from '../../core/dom-env';
import { FilterHitTracker } from '../../core/filter-hits';
import { Options } from '../../core/options';
import { Scope } from '../../core/scope';
import { startSite } from '../../core/site';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import { inMemoryStore } from '../../core/testing';
import { truthSocialSite } from '../../sites/truthsocial';
import { xSite } from '../../sites/x';
import { youtubeSite } from '../../sites/youtube';
import {
  bindContentShieldScope,
  buildThreadShieldOptionSpecs,
  contentShieldKeys,
  createShieldPatchHandler,
} from './content-shields';
import { ScopeLedger } from './page-tally';
import {
  createRouteThreadBarHost,
  createScopeFilterHost,
  mountScopeFilterInstrument,
  SCOPE_FILTER_BAR_STYLE_ID,
} from './scope-filter-bar';

function makeTestPlatform(initial: Record<string, unknown>): {
  readonly store: ReturnType<typeof inMemoryStore>;
  readonly platform: Platform;
} {
  const store = inMemoryStore(initial);
  const platform: Platform = {
    store,
    build: 'test',
    onOpenOptions: () => undefined,
    setBadge: () => undefined,
    installPageWorld: () => Promise.reject(new Error('no page world')),
  };
  return { store, platform };
}

describe('ScopeFilterInstrument (shared bar-and-dock & floating modes)', () => {
  afterEach(() => {
    globalThis.dispatchEvent(new Event('pagehide'));
    document.body.replaceChildren();
    document.body.style.backgroundColor = '';
    document.head.replaceChildren();
    history.replaceState({}, '', '/');
    vi.restoreAllMocks();
  });

  it('mounts floating-only mode without an inline bar, renders platform & shield chips, extraToggles, ref-counts styles, and respects fullscreen', () => {
    const reasons = new Map<string | HTMLElement, ScopeHideReason>([
      ['1', 'ad'],
      ['2', 'ad'],
      ['3', 'suggested'],
      ['4', 'watched'],
      ['5', 'media-only'],
    ]);
    let paused = false;
    let sponsoredOn = true;
    let shields: ContentShieldState = { ...DEFAULT_CONTENT_SHIELD_STATE };

    const instrument = mountScopeFilterInstrument(
      document,
      {
        mode: 'floating',
        tagPrefix: 'demo-feed',
        popoverId: 'fs-demo-feed-popover',
        nounSingular: 'post',
        nounPlural: 'posts',
        scopeTitle: 'Feed',
      },
      {
        toggleReveal: () => {
          paused = !paused;
        },
        patchShields: (patch) => {
          shields = patch(shields);
        },
      },
    );
    expect(instrument).not.toBeNull();
    expect(document.querySelector('.fs-rf-bar')).toBeNull();
    expect(instrument!.dock.hidden).toBe(false);
    expect(document.querySelector(`#${SCOPE_FILTER_BAR_STYLE_ID}`)).not.toBeNull();

    // Mounting a second sibling instrument shares the ref-counted stylesheet without unstyling the first on dispose.
    const sibling = mountScopeFilterInstrument(
      document,
      {
        mode: 'floating',
        tagPrefix: 'demo-sibling',
        popoverId: 'fs-demo-sibling-popover',
        nounSingular: 'reply',
        nounPlural: 'replies',
        scopeTitle: 'Reply',
      },
      {},
    );
    sibling?.dispose();
    expect(document.querySelector(`#${SCOPE_FILTER_BAR_STYLE_ID}`)).not.toBeNull();

    instrument!.update({
      hiddenReasons: reasons,
      extraAdCount: 1,
      hasHideRule: true,
      revealAllActive: paused,
      shields,
      extraToggles: [
        {
          id: 'sponsored',
          label: 'Hide Sponsored posts',
          checked: sponsoredOn,
          onToggle: () => {
            sponsoredOn = !sponsoredOn;
          },
        },
      ],
    });

    // Total includes 5 map items + 1 extraAdCount = 6, with 3 ads.
    expect(
      instrument!.dock.querySelector(`[${OWN_ATTR}="demo-feed-dock-badge"]`)?.textContent,
    ).toBe('6');

    const trigger = instrument!.dock.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="demo-feed-dock-trigger"]`,
    )!;
    trigger.click();

    const popover = document.querySelector<HTMLDivElement>('#fs-demo-feed-popover')!;
    expect(popover.hidden).toBe(false);
    expect(popover.getAttribute('data-placement')).toBe('up');
    expect(popover.textContent).toContain('Filtered 6 posts');
    expect(popover.textContent).toContain('3 ads');
    expect(popover.textContent).toContain('1 suggested');
    expect(popover.textContent).toContain('1 watched');
    expect(popover.textContent).toContain('1 media');

    const adSwitch = popover.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="demo-feed-extra-sponsored"]`,
    )!;
    expect(adSwitch.getAttribute('aria-checked')).toBe('true');
    adSwitch.click();
    expect(sponsoredOn).toBe(false);

    const antiSpamRadio = [...popover.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent === 'Anti-Spam',
    )!;
    antiSpamRadio.click();
    expect(shields.hideTagOnly).toBe(true);

    // Fullscreen hides the floating dock and closes the popover, then restores when exiting fullscreen.
    try {
      Object.defineProperty(document, 'fullscreenElement', {
        value: document.body,
        configurable: true,
      });
      document.dispatchEvent(new Event('fullscreenchange'));
      expect(instrument!.dock.hidden).toBe(true);
      expect(popover.hidden).toBe(true);

      Object.defineProperty(document, 'fullscreenElement', {
        value: null,
        configurable: true,
      });
      document.dispatchEvent(new Event('fullscreenchange'));
      expect(instrument!.dock.hidden).toBe(false);
    } finally {
      Reflect.deleteProperty(document, 'fullscreenElement');
    }

    instrument!.dispose();
    expect(document.querySelector('#fs-demo-feed-popover')).toBeNull();
    expect(document.querySelector(`[${OWN_ATTR}="demo-feed-dock"]`)).toBeNull();
    expect(document.querySelector(`#${SCOPE_FILTER_BAR_STYLE_ID}`)).toBeNull();
  });

  it('mounts the floating feed dock on X with presets and Show all pause', async () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('twid=u%3D88');
    history.replaceState({}, '', '/home');

    const adTweet = document.createElement('article');
    adTweet.dataset.testid = 'tweet';
    const adLink = document.createElement('a');
    adLink.href = '/promo/status/501';
    const tracking = document.createElement('div');
    tracking.dataset.testid = 'placementTracking';
    adTweet.append(adLink, tracking);
    document.body.append(adTweet);

    const { platform } = makeTestPlatform({
      'v2/x/88/options': { x_hide_sponsored: true, x_hide_suggested: false },
    });
    const failed = await startSite(xSite, platform);
    expect(failed).toEqual([]);
    expect(adTweet.getAttribute(HIDDEN_ATTR)).toBe('none');

    await vi.waitFor(() =>
      expect(document.querySelector(`[${OWN_ATTR}="x-feed-dock"]`)).not.toBeNull(),
    );
    const xDockTrigger = document.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="x-feed-dock-trigger"]`,
    )!;
    expect(xDockTrigger.textContent).toContain('1');
    xDockTrigger.click();

    const xPopover = document.querySelector<HTMLDivElement>('#fs-x-feed-popover')!;
    expect(xPopover.hidden).toBe(false);
    expect(xPopover.textContent).toContain('1 ads');
    expect(xPopover.querySelectorAll('[role="radio"]').length).toBe(3);

    const revealBtn = xPopover.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="x-feed-pop-reveal"]`,
    )!;
    revealBtn.click();
    expect(adTweet.hasAttribute(HIDDEN_ATTR)).toBe(false);
  });

  it('omits Content Shield rows on YouTube while showing Quick Toggles (including watched)', async () => {
    history.replaceState({}, '', '/');
    const browse = document.createElement('ytd-browse');
    const card = document.createElement('ytd-rich-item-renderer');
    const adBadge = document.createElement('ytd-ad-slot-renderer');
    card.append(adBadge);
    browse.append(card);
    document.body.append(browse);

    const { platform } = makeTestPlatform({
      'v2/sites': { youtube: true },
      'v2/youtube/anonymous/options': { yt_hide_sponsored: true },
    });
    const failed = await startSite(youtubeSite, platform);
    expect(failed).toEqual([]);
    await vi.waitFor(() =>
      expect(document.querySelector(`[${OWN_ATTR}="yt-feed-dock"]`)).not.toBeNull(),
    );
    const ytTrigger = document.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="yt-feed-dock-trigger"]`,
    )!;
    ytTrigger.click();
    const ytPopover = document.querySelector<HTMLDivElement>('#fs-yt-feed-popover')!;
    expect(ytPopover.hidden).toBe(false);
    expect(ytPopover.querySelectorAll('[role="radio"]').length).toBe(0);
    expect(ytPopover.textContent).toContain('Hide watched videos');
    expect(ytPopover.textContent).toContain('1 ads');
  });

  it('renders unified ScopeLedger totals, aux channels, and dark host scheme isolation directly', () => {
    document.body.style.backgroundColor = 'rgb(0, 0, 0)';
    const ledger = new ScopeLedger(new FilterHitTracker(), { maxIds: 2 });
    const el1 = document.createElement('div');
    const el2 = document.createElement('div');
    const el3 = document.createElement('div');

    ledger.setItem(el1, 'p-1', 'external-link');
    ledger.setItem(el2, 'p-2', 'custom');
    ledger.setItem(el3, 'p-3', 'ad');
    ledger.setAuxCount('ad-slots', 2, 'ad');

    const inst = mountScopeFilterInstrument(
      document,
      {
        mode: 'floating',
        tagPrefix: 'ledger',
        popoverId: 'fs-ledger-popover',
        nounSingular: 'post',
        nounPlural: 'posts',
        scopeTitle: 'Feed',
      },
      {},
    )!;
    expect(inst.dock.getAttribute('data-fs-scheme')).toBe('dark');
    inst.update({
      ledger,
      hasHideRule: true,
      revealAllActive: false,
    });
    inst.dock.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="ledger-dock-trigger"]`)!.click();
    const pop = document.querySelector<HTMLDivElement>('#fs-ledger-popover')!;
    expect(pop.getAttribute('data-fs-scheme')).toBe('dark');
    expect(pop.textContent).toContain('Filtered 4 posts');
    expect(pop.textContent).toContain('3 ads');
    expect(pop.textContent).toContain('1 rules');
    inst.dispose();
    document.body.style.backgroundColor = '';
  });

  it('createShieldPatchHandler skips no-ops when active, resumes without redundant write when paused on same state, and writes before resuming on changed state', () => {
    let paused = false;
    const callOrder: string[] = [];
    const writeOwnState = vi.fn(() => {
      callOrder.push('write');
      return Promise.resolve();
    });
    const binding = {
      getState: () => DEFAULT_CONTENT_SHIELD_STATE,
      getKeywords: () => [],
      isMatchingPrimary: () => false,
      writeOwnState,
    };
    const patch = createShieldPatchHandler(
      binding,
      () => paused,
      () => {
        callOrder.push('clearPaused');
        paused = false;
      },
    );

    patch((cur) => ({ ...cur }));
    expect(writeOwnState).not.toHaveBeenCalled();

    paused = true;
    patch((cur) => ({ ...cur }));
    expect(paused).toBe(false);
    expect(writeOwnState).not.toHaveBeenCalled();

    callOrder.length = 0;
    paused = true;
    patch((cur) => ({ ...cur, hideTagOnly: true }));
    expect(paused).toBe(false);
    expect(callOrder).toEqual(['write', 'clearPaused']);
  });

  it('Truth Social feed dock hides GPT ads, resumes ad-slot CSS on preset from pause, yields on post routes, and resumes when disabled', async () => {
    history.replaceState({}, '', '/');
    const main = document.createElement('main');
    const list = document.createElement('div');
    list.dataset.testid = 'virtuoso-item-list';
    const adItem = document.createElement('div');
    adItem.dataset.index = '0';
    const gpt = document.createElement('div');
    gpt.dataset.testid = 'gpt-slot';
    adItem.append(gpt);
    list.append(adItem);
    main.append(list);
    document.body.append(main);

    const store = inMemoryStore({
      'v2/sites': { truthsocial: true },
      'v2/truthsocial/anonymous/options': { ts_hide_ads: true, ts_posts_show_filter_dock: true },
    });
    const failed = await startSite(truthSocialSite, {
      store,
      build: 'test',
      onOpenOptions: () => undefined,
      setBadge: () => undefined,
      installPageWorld: () => Promise.reject(new Error('no page world')),
    });
    expect(failed).toEqual([]);
    await vi.waitFor(() =>
      expect(document.querySelector(`[${OWN_ATTR}="ts-feed-dock"]`)).not.toBeNull(),
    );
    expect(document.querySelector('#feed_sanity_ts_hide_ads')).not.toBeNull();

    document.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="ts-feed-dock-trigger"]`)!.click();
    const pop = document.querySelector<HTMLDivElement>('#fs-ts-feed-popover')!;
    pop.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="ts-feed-pop-reveal"]`)!.click();
    expect(document.querySelector('#feed_sanity_ts_hide_ads')).toBeNull();

    const antiSpam = [...pop.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (b) => b.textContent === 'Anti-Spam',
    )!;
    antiSpam.click();
    expect(document.querySelector('#feed_sanity_ts_hide_ads')).not.toBeNull();
    // Flush async storage writes from clicking the preset before simulating an external Settings edit.
    await Promise.resolve();
    await Promise.resolve();

    pop.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="ts-feed-pop-reveal"]`)!.click();
    expect(document.querySelector('#feed_sanity_ts_hide_ads')).toBeNull();
    await store.set('v2/truthsocial/anonymous/options', {
      ts_hide_ads: true,
      ts_posts_show_filter_dock: false,
    });
    await vi.waitFor(() =>
      expect(document.querySelector(`[${OWN_ATTR}="ts-feed-dock"]`)).toBeNull(),
    );
    expect(document.querySelector('#feed_sanity_ts_hide_ads')).not.toBeNull();

    await store.set('v2/truthsocial/anonymous/options', {
      ts_hide_ads: true,
      ts_posts_show_filter_dock: true,
    });
    await vi.waitFor(() =>
      expect(document.querySelector(`[${OWN_ATTR}="ts-feed-dock"]`)).not.toBeNull(),
    );
    history.pushState({}, '', '/@alice/posts/123456789');
    main.append(document.createElement('div'));
    await vi.waitFor(() =>
      expect(document.querySelector(`[${OWN_ATTR}="ts-feed-dock"]`)).toBeNull(),
    );

    history.pushState({}, '', '/');
    const secondAd = document.createElement('div');
    secondAd.dataset.index = '1';
    const gpt2 = document.createElement('div');
    gpt2.dataset.testid = 'gpt-slot';
    secondAd.append(gpt2);
    list.append(secondAd);
    await vi.waitFor(() =>
      expect(document.querySelector(`[${OWN_ATTR}="ts-feed-dock"]`)).not.toBeNull(),
    );
  });

  it('resumes filtering when X dock option is turned off while paused and gates dock off on /messages', async () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('twid=u%3D89');
    history.replaceState({}, '', '/home');

    const adTweet = document.createElement('article');
    adTweet.dataset.testid = 'tweet';
    const adLink = document.createElement('a');
    adLink.href = '/promo/status/601';
    const tracking = document.createElement('div');
    tracking.dataset.testid = 'placementTracking';
    adTweet.append(adLink, tracking);
    document.body.append(adTweet);

    const store = inMemoryStore({
      'v2/x/89/options': {
        x_hide_sponsored: true,
        x_hide_suggested: false,
        x_show_filter_dock: true,
      },
    });
    const failed = await startSite(xSite, {
      store,
      build: 'test',
      onOpenOptions: () => undefined,
      setBadge: () => undefined,
      installPageWorld: () => Promise.reject(new Error('no page world')),
    });
    expect(failed).toEqual([]);
    await vi.waitFor(() =>
      expect(document.querySelector(`[${OWN_ATTR}="x-feed-dock"]`)).not.toBeNull(),
    );

    document.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="x-feed-dock-trigger"]`)!.click();
    document.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="x-feed-pop-reveal"]`)!.click();
    expect(adTweet.hasAttribute(HIDDEN_ATTR)).toBe(false);

    await store.set('v2/x/89/options', {
      x_hide_sponsored: true,
      x_hide_suggested: false,
      x_show_filter_dock: false,
    });
    await vi.waitFor(() =>
      expect(document.querySelector(`[${OWN_ATTR}="x-feed-dock"]`)).toBeNull(),
    );
    expect(adTweet.getAttribute(HIDDEN_ATTR)).toBe('none');

    await store.set('v2/x/89/options', {
      x_hide_sponsored: true,
      x_hide_suggested: false,
      x_show_filter_dock: true,
    });
    await vi.waitFor(() =>
      expect(document.querySelector(`[${OWN_ATTR}="x-feed-dock"]`)).not.toBeNull(),
    );
    history.pushState({}, '', '/messages');
    document.body.append(document.createElement('div'));
    await vi.waitFor(() =>
      expect(document.querySelector(`[${OWN_ATTR}="x-feed-dock"]`)).toBeNull(),
    );
  });

  it('createScopeFilterHost retries failed mounts, self-heals host DOM detaches, version-gates flushes, and auto-resumes when hidden while paused', async () => {
    const scope = new Scope();
    const ledger = new ScopeLedger(new FilterHitTracker());
    const flushListeners = new Set<() => void>();
    const emitFlush = () => {
      for (const listener of flushListeners) {
        listener();
      }
    };
    let paused = false;
    let show = true;
    let canMountInline = false;
    const setPaused = vi.fn((next: boolean) => {
      paused = next;
    });
    const getExtraState = vi.fn(() => ({}));

    const fakeController = {
      sync: () => undefined,
      ledger,
      onFlush: (listener: () => void) => {
        flushListeners.add(listener);
        return () => flushListeners.delete(listener);
      },
      hasActiveRules: () => true,
      isPaused: () => paused,
      setPaused,
      togglePaused: () => setPaused(!paused),
      setAuxCount: () => undefined,
    };

    const host = createScopeFilterHost({
      doc: document,
      scope,
      controller: fakeController,
      config: {
        mode: 'bar-and-dock',
        tagPrefix: 'host-test',
        popoverId: 'fs-host-test-popover',
        nounSingular: 'item',
        nounPlural: 'items',
        scopeTitle: 'Test',
        mountInline: (bar) => {
          if (!canMountInline) {
            return false;
          }
          document.body.prepend(bar);
          return true;
        },
      },
      shouldMount: () => show,
      getExtraState,
    });

    // Initial mount fails (`canMountInline === false`): must not cache version so a later flush retries.
    host.flush();
    expect(host.isConnected()).toBe(false);
    expect(getExtraState).not.toHaveBeenCalled();

    canMountInline = true;
    emitFlush();
    await Promise.resolve();
    expect(host.isConnected()).toBe(true);
    expect(getExtraState).toHaveBeenCalledTimes(1);

    // Unchanged flush skips redundant DOM update via version-gating.
    emitFlush();
    await Promise.resolve();
    expect(getExtraState).toHaveBeenCalledTimes(1);

    // Host SPA detaching the bar self-heals on the next flush when totalCount > 0.
    ledger.setItem(document.createElement('div'), 'i-1', 'ad');
    emitFlush();
    await Promise.resolve();
    expect(getExtraState).toHaveBeenCalledTimes(2);
    document.querySelector(`[${OWN_ATTR}="host-test-bar"]`)!.remove();
    expect(host.isConnected()).toBe(false);
    emitFlush();
    await Promise.resolve();
    expect(host.isConnected()).toBe(true);

    // Hiding the host while paused auto-resumes the controller.
    paused = true;
    show = false;
    host.flush();
    expect(host.isConnected()).toBe(false);
    expect(setPaused).toHaveBeenCalledWith(false);

    // Disposing the scope cancels queued microtask flushes cleanly.
    show = true;
    host.scheduleFlush();
    scope.dispose();
    await Promise.resolve();
    expect(host.isConnected()).toBe(false);
  });

  it('createRouteThreadBarHost mounts on non-thread -> thread replay with no active rules, preserves bar on same-thread URL tweaks, and resets cleanly across threads', async () => {
    const env = createDomEnvironment({ pierceShadow: false });
    const scope = new Scope();
    const store = inMemoryStore();
    const options = new Options(store, 'test/thread-host');
    const keys = contentShieldKeys('demo_replies', 'demo_reply_keywords');
    options.register(
      buildThreadShieldOptionSpecs({
        keys,
        matchPrimaryKey: 'demo_replies_match_posts',
        showFilterBarKey: 'demo_show_bar',
        nounSingular: 'reply',
        nounPlural: 'replies',
        matchDescription: 'Mirror feed shields',
        barTitle: 'Show reply bar',
        barDescription: 'Inline bar',
      }),
    );
    await options.load();

    history.replaceState({}, '', '/home');
    const itemEl = document.createElement('div');
    document.body.append(itemEl);

    const ledger = new ScopeLedger(new FilterHitTracker());
    let paused = false;
    const syncSpy = vi.fn();
    const setPaused = vi.fn((next: boolean) => {
      paused = next;
    });
    const controller = {
      sync: syncSpy,
      ledger,
      onFlush: () => () => undefined,
      hasActiveRules: () => false,
      isPaused: () => paused,
      setPaused,
      togglePaused: () => setPaused(!paused),
      setAuxCount: () => undefined,
    };
    const shieldBinding = bindContentShieldScope(options, scope, {
      keys,
      onChange: () => undefined,
    });

    const addListeners = new Set<(item: { element: HTMLElement }) => void>();
    const source = {
      onAdd(fn: (item: { element: HTMLElement }) => void) {
        addListeners.add(fn);
        // Synchronous initial replay (just like SiteFeed / createDomItemStream)
        fn({ element: itemEl });
        return () => addListeners.delete(fn);
      },
    };

    const routeKey = (): string => /\/thread\/([^/?#]+)/.exec(location.pathname)?.[1] ?? '';

    const host = createRouteThreadBarHost({
      doc: document,
      env,
      options,
      scope,
      controller,
      source,
      shieldBinding,
      showBarKey: 'demo_show_bar',
      isOnRoute: () => location.pathname.startsWith('/thread/'),
      routeKey,
      onRouteChange: env.onUrlChange,
      syncRouteActive: true,
      config: {
        mode: 'bar-and-dock',
        tagPrefix: 'route-test',
        popoverId: 'fs-route-test-popover',
        nounSingular: 'reply',
        nounPlural: 'replies',
        scopeTitle: 'Reply',
        mountInline: (bar) => {
          document.body.prepend(bar);
          return true;
        },
      },
    });

    expect(host.isConnected()).toBe(false);

    // 1. Non-thread -> thread SPA transition: `onRouteChange` runs BEFORE `whileOnRoute`, so synchronous
    // `source.onAdd` replay is NOT clobbered and mounts the inline bar even when `hasActiveRules()` is false.
    history.pushState({}, '', '/thread/abc');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(() => expect(host.isConnected()).toBe(true));
    expect(syncSpy).toHaveBeenCalledWith(false);

    // 2. Same-thread hash/query/subpath URL change (`/thread/abc?sort=new#c1`) keeps the bar mounted.
    const barBefore = document.querySelector(`[${OWN_ATTR}="route-test-bar"]`);
    history.pushState({}, '', '/thread/abc/photo/1?sort=new#c1');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await Promise.resolve();
    expect(host.isConnected()).toBe(true);
    expect(document.querySelector(`[${OWN_ATTR}="route-test-bar"]`)).toBe(barBefore);

    // 3. Thread A -> Thread B resets the old bar, and mounts fresh once Thread B emits an item.
    history.pushState({}, '', '/thread/def');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    expect(host.isConnected()).toBe(false);
    for (const fn of addListeners) {
      fn({ element: itemEl });
    }
    await vi.waitFor(() => expect(host.isConnected()).toBe(true));

    // 4. Toggling `demo_show_bar` off while paused auto-resumes and unmounts cleanly.
    paused = true;
    await options.set('demo_show_bar', false);
    expect(host.isConnected()).toBe(false);
    expect(setPaused).toHaveBeenCalledWith(false);

    scope.dispose();
    options.dispose();
    env.dispose();
  });
});
