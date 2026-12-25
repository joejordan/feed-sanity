import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContentShieldState } from '../../core/content-signals';
import type { Platform } from '../../core/platform';
import type { ScopeHideReason } from './scope-filter-bar';
import {
  DEFAULT_CONTENT_SHIELD_STATE,
  LIVE_CHAT_SHIELD_CAPABILITIES,
} from '../../core/content-signals';
import { addStyle } from '../../core/dom';
import { createDomEnvironment } from '../../core/dom-env';
import { FilterHitTracker } from '../../core/filter-hits';
import { Options } from '../../core/options';
import { Scope } from '../../core/scope';
import { startSite } from '../../core/site';
import { createHiddenTargetTracker, HIDDEN_ATTR, hideElement, OWN_ATTR } from '../../core/surface';
import { inMemoryStore } from '../../core/testing';
import { createDiagnosticsHub, registerDiagnosticsHub } from '../../diagnostics/hub';
import { MESSENGER_DOCK_OBSTACLE_SELECTOR } from '../../facebook/selectors';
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
  computeDockPlacement,
  createRouteThreadBarHost,
  createScopeFilterHost,
  mountScopeFilterInstrument,
  SCOPE_FILTER_BAR_STYLE_ID,
} from './scope-filter-bar';
import { createFakeItemSource } from './testing';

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

function makeTestRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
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
    const adLabel = document.createElement('span');
    adLabel.textContent = 'Ad';
    tracking.append(adLabel);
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
    const adLabel = document.createElement('span');
    adLabel.textContent = 'Ad';
    tracking.append(adLabel);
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
      hasItems: () => true,
      isGuardTripped: () => false,
      setPaused,
      togglePaused: () => setPaused(!paused),
      setAuxCount: () => undefined,
    };
    const shieldBinding = bindContentShieldScope(options, scope, {
      keys,
      onChange: () => undefined,
    });

    const fake = createFakeItemSource([{ element: itemEl }]);

    const routeKey = (): string => /\/thread\/([^/?#]+)/.exec(location.pathname)?.[1] ?? '';

    const host = createRouteThreadBarHost({
      doc: document,
      env,
      options,
      scope,
      controller,
      source: fake.source,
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
    fake.emitAdd({ element: itemEl });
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

  it('computeDockPlacement lifts above compact FABs/stacks, shifts left of tall drawers, pierces fixed portals/ShadowRoots, and ignores scrollable sidebars', () => {
    const origW = globalThis.innerWidth;
    const origH = globalThis.innerHeight;
    const origEfp = document.elementsFromPoint;

    Object.defineProperty(globalThis, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(globalThis, 'innerHeight', { value: 900, configurable: true });

    try {
      // 1. Compact Facebook-style New Message FAB (`48x48` at `bottom: 16, right: 16`, so `top: 836`).
      const fab = document.createElement('div');
      fab.setAttribute('aria-label', 'New message');
      fab.getBoundingClientRect = () => makeTestRect(1376, 836, 48, 48);
      document.body.append(fab);

      const aboveFab = computeDockPlacement(document, null, {
        obstacleSelector: '[aria-label="New message"]',
      });
      // `vh (900) - top (836) + gap (12) = 76` (not `height + 16 = 64` which would touch the FAB!).
      expect(aboveFab.right).toBe(20);
      expect(aboveFab.bottom).toBe(76);
      expect(aboveFab.obstacles).toContain(fab);

      // 2. Stacked chat head bubble directly above the FAB (`top: 776, bottom: 824`).
      const chatHead = document.createElement('div');
      chatHead.setAttribute('data-pagelet', 'ChatTab');
      chatHead.getBoundingClientRect = () => makeTestRect(1376, 776, 48, 48);
      document.body.append(chatHead);

      const aboveStack = computeDockPlacement(document, null, {
        obstacleSelector: '[aria-label="New message"], [data-pagelet="ChatTab"]',
      });
      expect(aboveStack.right).toBe(20);
      expect(aboveStack.bottom).toBe(136);

      // 3. Tall expanded chat drawer (`400x530` at `bottom: 0, right: 20`): shifts left instead of mid-screen.
      chatHead.remove();
      fab.remove();
      const drawer = document.createElement('div');
      drawer.dataset.testid = 'chat-drawer-main';
      drawer.getBoundingClientRect = () => makeTestRect(1020, 370, 400, 530);
      document.body.append(drawer);

      const leftOfDrawer = computeDockPlacement(document, null, {
        obstacleSelector: '[data-testid="chat-drawer-main"]',
      });
      // `vw (1440) - left (1020) + gap (12) = 432`.
      expect(leftOfDrawer.right).toBe(432);
      expect(leftOfDrawer.bottom).toBe(20);
      drawer.remove();

      // 4. Zero-selector `elementsFromPoint` detection inside a full-screen `pointer-events: none`
      // fixed portal AND through an open ShadowRoot (e.g. X Chat / localized Facebook New Message).
      const portal = document.createElement('div');
      portal.style.position = 'fixed';
      portal.style.pointerEvents = 'none';
      portal.getBoundingClientRect = () => makeTestRect(0, 0, 1440, 900);
      const shadowHost = document.createElement('div');
      shadowHost.getBoundingClientRect = () => makeTestRect(0, 0, 0, 0);
      const sr = shadowHost.attachShadow({ mode: 'open' });
      const innerBtn = document.createElement('button');
      innerBtn.style.pointerEvents = 'auto';
      innerBtn.getBoundingClientRect = () => makeTestRect(1368, 824, 56, 56);
      sr.append(innerBtn);
      portal.append(shadowHost);
      document.body.append(portal);

      (
        sr as unknown as { elementsFromPoint: (x: number, y: number) => Element[] }
      ).elementsFromPoint = (x, y) =>
        x >= 1368 && x <= 1424 && y >= 824 && y <= 880 ? [innerBtn] : [];
      document.elementsFromPoint = (x, y) =>
        x >= 1368 && x <= 1424 && y >= 824 && y <= 880 ? [shadowHost, portal] : [];

      const zeroSelector = computeDockPlacement(document);
      expect(zeroSelector.right).toBe(20);
      expect(zeroSelector.bottom).toBe(88);
      portal.remove();

      // 5. Full-height scrollable right sidebar (`position: fixed`, `top: 56`, `height: 844`) must NOT be dodged.
      const sidebar = document.createElement('aside');
      sidebar.style.position = 'fixed';
      sidebar.style.overflowY = 'auto';
      sidebar.getBoundingClientRect = () => makeTestRect(1140, 56, 300, 844);
      const friendLink = document.createElement('a');
      friendLink.href = '/friend';
      friendLink.getBoundingClientRect = () => makeTestRect(1160, 840, 260, 40);
      sidebar.append(friendLink);
      document.body.append(sidebar);

      document.elementsFromPoint = () => [friendLink, sidebar];
      const overSidebar = computeDockPlacement(document);
      expect(overSidebar.right).toBe(20);
      expect(overSidebar.bottom).toBe(20);
      sidebar.remove();

      // 6. Unshiftable wide tall dialog (`width > 55% vw`) must NOT shadow a compact bottom-right FAB.
      const wideDialog = document.createElement('div');
      wideDialog.setAttribute('role', 'dialog');
      wideDialog.setAttribute('aria-label', 'Wide compose');
      wideDialog.getBoundingClientRect = () => makeTestRect(400, 120, 1000, 780);
      const compactToggle = document.createElement('button');
      compactToggle.setAttribute('aria-label', 'Side panel');
      compactToggle.getBoundingClientRect = () => makeTestRect(1380, 840, 44, 44);
      document.body.append(wideDialog, compactToggle);
      document.elementsFromPoint = () => [];

      const widePlusCompact = computeDockPlacement(document, null, {
        obstacleSelector: 'div[role="dialog"][aria-label], [aria-label="Side panel"]',
      });
      expect(widePlusCompact.right).toBe(20);
      expect(widePlusCompact.bottom).toBe(72);
      wideDialog.remove();
      compactToggle.remove();

      // 7. Stacked bottom-right Messenger bubbles + open chat window (`[style*="--chat-composer-"]`)
      // must shift left past BOTH the bubble stack AND the open chat window (even when >4 steps).
      Object.defineProperty(globalThis, 'innerWidth', { value: 1920, configurable: true });
      Object.defineProperty(globalThis, 'innerHeight', { value: 889, configurable: true });
      const nmFab = document.createElement('div');
      nmFab.setAttribute('aria-label', 'New message');
      nmFab.getBoundingClientRect = () => makeTestRect(1841, 825, 48, 48);
      const bubbles: HTMLDivElement[] = [];
      for (let i = 0; i < 4; i++) {
        const b = document.createElement('div');
        b.setAttribute('aria-label', `Open chat with Friend ${i}`);
        const top = 767 - i * 58;
        b.getBoundingClientRect = () => makeTestRect(1841, top, 48, 48);
        bubbles.push(b);
      }
      const chatTab = document.createElement('div');
      chatTab.setAttribute('style', '--chat-composer-button-color: #0070f6;');
      chatTab.getBoundingClientRect = () => makeTestRect(1400, 434, 338, 455);
      document.body.append(nmFab, ...bubbles, chatTab);

      const narrowDock = document.createElement('div');
      narrowDock.getBoundingClientRect = () => makeTestRect(1800, 835, 100, 34);
      const pastStackAndChat = computeDockPlacement(document, narrowDock, {
        obstacleSelector: MESSENGER_DOCK_OBSTACLE_SELECTOR,
      });
      // Shifts cleanly left of the open chat window (`1920 - 1400 + 12 = 532`).
      expect(pastStackAndChat.right).toBe(532);
      expect(pastStackAndChat.bottom).toBe(20);

      // 8. On a compact 600px viewport, a 455px Messenger chat tab (`top: 145`) is NOT a full-height sidebar.
      Object.defineProperty(globalThis, 'innerWidth', { value: 1280, configurable: true });
      Object.defineProperty(globalThis, 'innerHeight', { value: 600, configurable: true });
      chatTab.style.position = 'fixed';
      chatTab.getBoundingClientRect = () => makeTestRect(840, 145, 338, 455);
      document.elementsFromPoint = (x, y) => (x >= 840 && x <= 1178 && y >= 145 ? [chatTab] : []);
      nmFab.remove();
      for (const b of bubbles) {
        b.remove();
      }
      const compactViewportChat = computeDockPlacement(document, null);
      expect(compactViewportChat.right).toBe(452);
      expect(compactViewportChat.bottom).toBe(20);
      chatTab.remove();
    } finally {
      Object.defineProperty(globalThis, 'innerWidth', { value: origW, configurable: true });
      Object.defineProperty(globalThis, 'innerHeight', { value: origH, configurable: true });
      document.elementsFromPoint = origEfp;
    }
  });

  it('mountScopeFilterInstrument reacts to watchObstacles changes and clamps dock popover inside viewport', () => {
    const origW = globalThis.innerWidth;
    const origH = globalThis.innerHeight;
    const origRaf = globalThis.requestAnimationFrame;
    Object.defineProperty(globalThis, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(globalThis, 'innerHeight', { value: 720, configurable: true });
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    }) as typeof globalThis.requestAnimationFrame;

    let triggerWatch: (() => void) | undefined;
    const inst = mountScopeFilterInstrument(
      document,
      {
        mode: 'floating',
        tagPrefix: 'obs-test',
        popoverId: 'fs-obs-test-popover',
        nounSingular: 'post',
        nounPlural: 'posts',
        scopeTitle: 'Feed',
        dockObstacleSelector: '[data-testid="chat-drawer-main"]',
        watchObstacles: (_sel, onChange) => {
          triggerWatch = onChange;
          return () => {
            triggerWatch = undefined;
          };
        },
      },
      {},
    );
    expect(inst).not.toBeNull();
    expect(inst!.dock.style.bottom).toBe('20px');
    expect(inst!.dock.style.right).toBe('20px');

    try {
      // Late-mounted compact New Chat button lifts the dock above it.
      const chatBtn = document.createElement('div');
      chatBtn.dataset.testid = 'chat-drawer-main';
      chatBtn.getBoundingClientRect = () => makeTestRect(1204, 644, 56, 56);
      document.body.append(chatBtn);

      triggerWatch?.();
      expect(inst!.dock.style.bottom).toBe('88px');
      expect(inst!.dock.style.right).toBe('20px');

      // Opening the popover places it cleanly above the lifted dock (`88 + 36 + 10 = 134`)
      // and clamps `maxHeight` to the remaining viewport height (`720 - 134 - 16 = 570`).
      const trigger = inst!.dock.querySelector<HTMLButtonElement>(
        `[${OWN_ATTR}="obs-test-dock-trigger"]`,
      )!;
      trigger.click();
      const popover = document.querySelector<HTMLDivElement>('#fs-obs-test-popover')!;
      expect(popover.hidden).toBe(false);
      expect(popover.style.bottom).toBe('134px');
      expect(popover.style.maxHeight).toBe('570px');

      // On a narrow viewport (`600x480`) with a drawer shifting the dock to `right: 320px`,
      // popover `right` clamps inside `vw - popWidth - 16` (`600 - 304 - 16 = 280px`) so it never clips left!
      Object.defineProperty(globalThis, 'innerWidth', { value: 600, configurable: true });
      Object.defineProperty(globalThis, 'innerHeight', { value: 480, configurable: true });
      chatBtn.getBoundingClientRect = () => makeTestRect(292, 100, 300, 380);
      triggerWatch?.();
      expect(inst!.dock.style.right).toBe('320px');
      expect(popover.style.right).toBe('280px');
      expect(popover.style.maxHeight).toBe('398px');

      // Removing the obstacle while the popover is open settles BOTH dock and open popover live.
      Object.defineProperty(globalThis, 'innerWidth', { value: 1280, configurable: true });
      Object.defineProperty(globalThis, 'innerHeight', { value: 720, configurable: true });
      chatBtn.remove();
      triggerWatch?.();
      expect(inst!.dock.style.bottom).toBe('20px');
      expect(inst!.dock.style.right).toBe('20px');
      expect(popover.style.bottom).toBe('66px');
      expect(popover.style.right).toBe('20px');
    } finally {
      inst!.dispose();
      Object.defineProperty(globalThis, 'innerWidth', { value: origW, configurable: true });
      Object.defineProperty(globalThis, 'innerHeight', { value: origH, configurable: true });
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  it('createScopeFilterHost wires real DomEnvironment watch (including dockObstacleAttributes) and Shadow-DOM queryAll', async () => {
    const origW = globalThis.innerWidth;
    const origH = globalThis.innerHeight;
    const origRaf = globalThis.requestAnimationFrame;
    Object.defineProperty(globalThis, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(globalThis, 'innerHeight', { value: 900, configurable: true });
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    }) as typeof globalThis.requestAnimationFrame;

    const env = createDomEnvironment({ doc: document, pierceShadow: true });
    const scope = new Scope();
    const ledger = new ScopeLedger(new FilterHitTracker());
    ledger.setAuxCount('ads', 2, 'ad');

    // Persistent host element whose `[active]` attribute toggles in place (like YouTube's `<ytd-miniplayer>`).
    const miniplayer = document.createElement('ytd-miniplayer');
    let miniActive = false;
    miniplayer.getBoundingClientRect = () =>
      miniActive ? makeTestRect(1020, 640, 400, 240) : makeTestRect(0, 0, 0, 0);
    document.body.append(miniplayer);

    // Shadow-DOM chat launcher discovered via `env.queryAll`.
    const chatHost = document.createElement('div');
    const chatShadow = chatHost.attachShadow({ mode: 'open' });
    const chatDrawer = document.createElement('div');
    chatDrawer.dataset.testid = 'chat-drawer-main';
    chatDrawer.getBoundingClientRect = () => makeTestRect(1364, 824, 56, 56);
    chatShadow.append(chatDrawer);
    document.body.append(chatHost);
    env.scanShadowRoots();

    try {
      const host = createScopeFilterHost({
        doc: document,
        scope,
        env,
        controller: {
          ledger,
          hasActiveRules: () => true,
          isPaused: () => false,
          setPaused: () => undefined,
          togglePaused: () => undefined,
        },
        config: {
          mode: 'floating',
          tagPrefix: 'env-obs',
          popoverId: 'fs-env-obs-popover',
          nounSingular: 'video',
          nounPlural: 'videos',
          scopeTitle: 'Feed',
          dockObstacleSelector: 'ytd-miniplayer[active], [data-testid="chat-drawer-main"]',
          dockObstacleAttributes: ['active'],
        },
        shouldMount: () => true,
      });

      host.flush();
      const dock = document.querySelector<HTMLDivElement>(`[${OWN_ATTR}="env-obs-dock"]`)!;
      expect(dock).not.toBeNull();
      // Initially clears the Shadow-DOM `[data-testid="chat-drawer-main"]` via `env.queryAll`.
      expect(dock.style.bottom).toBe('88px');
      expect(dock.style.right).toBe('20px');

      // Toggling `[active]` in place on `<ytd-miniplayer>` fires `env.watch` via `dockObstacleAttributes`.
      miniActive = true;
      miniplayer.setAttribute('active', '');
      await vi.waitFor(() => {
        expect(dock.style.right).toBe('432px');
        expect(dock.style.bottom).toBe('20px');
      });

      // Removing `[active]` glides the dock back above the Shadow-DOM chat button.
      miniActive = false;
      miniplayer.removeAttribute('active');
      await vi.waitFor(() => {
        expect(dock.style.right).toBe('20px');
        expect(dock.style.bottom).toBe('88px');
      });

      scope.dispose();
      expect(document.querySelector(`[${OWN_ATTR}="env-obs-dock"]`)).toBeNull();
    } finally {
      scope.dispose();
      env.dispose();
      miniplayer.remove();
      chatHost.remove();
      Object.defineProperty(globalThis, 'innerWidth', { value: origW, configurable: true });
      Object.defineProperty(globalThis, 'innerHeight', { value: origH, configurable: true });
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  it('recalibrates dock placement automatically when CSS clutter styles or HiddenTargetTracker hide/reveal obstacles', () => {
    const origW = globalThis.innerWidth;
    const origH = globalThis.innerHeight;
    const origRaf = globalThis.requestAnimationFrame;
    const grokDrawer = document.createElement('div');
    const unrelatedHidden = document.createElement('div');
    let removeClutterStyle: (() => void) | undefined;
    let inst: ReturnType<typeof mountScopeFilterInstrument> = null;
    const keepSurfaceMountedScope = new Scope();
    const trackerScope = new Scope();

    try {
      Object.defineProperty(globalThis, 'innerWidth', { value: 1280, configurable: true });
      Object.defineProperty(globalThis, 'innerHeight', { value: 720, configurable: true });
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      }) as typeof globalThis.requestAnimationFrame;

      // Obstacle stays connected in the DOM the entire time; visibility changes via CSS `<style>` or `HIDDEN_ATTR`.
      grokDrawer.dataset.testid = 'GrokDrawer';
      grokDrawer.getBoundingClientRect = () => {
        const hiddenByStyle = Boolean(document.querySelector('#feed_sanity_clutter_x_hide_grok'));
        const hiddenByAttr = grokDrawer.hasAttribute(HIDDEN_ATTR);
        return hiddenByStyle || hiddenByAttr
          ? makeTestRect(0, 0, 0, 0)
          : makeTestRect(1204, 644, 56, 56);
      };
      document.body.append(grokDrawer, unrelatedHidden);

      // Start with the clutter rule already hiding Grok so the dock mounts at `bottom: 20px`.
      removeClutterStyle = addStyle(
        'feed_sanity_clutter_x_hide_grok',
        '[data-testid="GrokDrawer"] { display: none !important; }',
        document,
      );

      inst = mountScopeFilterInstrument(
        document,
        {
          mode: 'floating',
          tagPrefix: 'style-recal',
          popoverId: 'fs-style-recal-popover',
          nounSingular: 'post',
          nounPlural: 'posts',
          scopeTitle: 'Feed',
          dockObstacleSelector: '[data-testid="GrokDrawer"]',
        },
        {},
      );
      expect(inst).not.toBeNull();
      expect(inst!.dock.style.bottom).toBe('20px');

      // 1. Disabling the CSS clutter rule reveals `GrokDrawer` -> dock automatically lifts above it!
      removeClutterStyle();
      removeClutterStyle = undefined;
      expect(inst!.dock.style.bottom).toBe('88px');

      // 2. Re-enabling the CSS clutter rule hides `GrokDrawer` -> dock automatically settles back to `20px`!
      removeClutterStyle = addStyle(
        'feed_sanity_clutter_x_hide_grok',
        '[data-testid="GrokDrawer"] { display: none !important; }',
        document,
      );
      expect(inst!.dock.style.bottom).toBe('20px');

      // 3. Keep `#feed_sanity_surface` mounted via an unrelated hidden element so `createHiddenTargetTracker`'s
      // own hide / `releaseFor` / `scope.dispose` notifications are genuinely exercised.
      removeClutterStyle();
      removeClutterStyle = undefined;
      expect(inst!.dock.style.bottom).toBe('88px');
      hideElement(keepSurfaceMountedScope, unrelatedHidden);

      const tracker = createHiddenTargetTracker(trackerScope);
      tracker.hide(grokDrawer, grokDrawer);
      expect(inst!.dock.style.bottom).toBe('20px');

      tracker.releaseFor(grokDrawer);
      expect(inst!.dock.style.bottom).toBe('88px');

      tracker.hide(grokDrawer, grokDrawer);
      expect(inst!.dock.style.bottom).toBe('20px');

      trackerScope.dispose();
      expect(inst!.dock.style.bottom).toBe('88px');
    } finally {
      trackerScope.dispose();
      keepSurfaceMountedScope.dispose();
      removeClutterStyle?.();
      inst?.dispose();
      grokDrawer.remove();
      unrelatedHidden.remove();
      Object.defineProperty(globalThis, 'innerWidth', { value: origW, configurable: true });
      Object.defineProperty(globalThis, 'innerHeight', { value: origH, configurable: true });
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  it('renders the auto-paused Guard badge and rate-limit notice when guardTripped is active', () => {
    const inst = mountScopeFilterInstrument(
      document,
      {
        mode: 'floating',
        tagPrefix: 'guard-ui',
        popoverId: 'fs-guard-ui-popover',
        nounSingular: 'post',
        nounPlural: 'posts',
        scopeTitle: 'Feed',
      },
      { toggleReveal: () => undefined },
    );
    expect(inst).not.toBeNull();
    try {
      inst!.update({
        hasHideRule: true,
        revealAllActive: true,
        guardTripped: true,
      });
      const trigger = inst!.dock.querySelector<HTMLButtonElement>(
        `[${OWN_ATTR}="guard-ui-dock-trigger"]`,
      )!;
      expect(trigger.textContent).toContain('Paused');
      expect(trigger.textContent).toContain('Guard');
      expect(trigger.title).toContain('rate-limiting');

      trigger.click();
      const popover = document.querySelector<HTMLDivElement>('#fs-guard-ui-popover')!;
      const note = popover.querySelector<HTMLParagraphElement>('.fs-rf-popover-note--paused')!;
      expect(note.hidden).toBe(false);
      expect(note.getAttribute('data-guard')).toBe('true');
      expect(note.textContent).toContain('Auto-paused to prevent rate-limiting');

      // Manual pause switches back to regular paused copy without `data-guard`.
      inst!.update({
        hasHideRule: true,
        revealAllActive: true,
        guardTripped: false,
      });
      expect(trigger.textContent).toContain('All');
      expect(note.hasAttribute('data-guard')).toBe(false);
      expect(note.textContent).toContain('Paused — showing all posts');
    } finally {
      inst!.dispose();
    }
  });

  it('createScopeFilterHost preserves runawayGuard auto-pause when the dock is suppressed on a route', () => {
    const scope = new Scope();
    const ledger = new ScopeLedger(new FilterHitTracker());
    let paused = true;
    let guardTripped = true;
    const setPaused = vi.fn((next: boolean) => {
      paused = next;
      if (!next) {
        guardTripped = false;
      }
    });
    const host = createScopeFilterHost({
      doc: document,
      scope,
      controller: {
        ledger,
        hasActiveRules: () => true,
        isPaused: () => paused,
        isGuardTripped: () => paused && guardTripped,
        setPaused,
        togglePaused: () => setPaused(!paused),
      },
      config: {
        mode: 'floating',
        tagPrefix: 'guard-suppressed',
        popoverId: 'fs-guard-suppressed-popover',
        nounSingular: 'post',
        nounPlural: 'posts',
        scopeTitle: 'Feed',
      },
      shouldMount: () => false,
    });

    // Guard-tripped pause must NOT be cancelled when `shouldMount()` is false (e.g. Watch sidebar or dock disabled).
    host.flush();
    expect(setPaused).not.toHaveBeenCalled();
    expect(paused).toBe(true);

    // Manual pause (`guardTripped = false`) still auto-resumes when the dock unmounts.
    guardTripped = false;
    host.flush();
    expect(setPaused).toHaveBeenCalledWith(false);
    expect(paused).toBe(false);
    scope.dispose();
  });

  it('recalibrates dock automatically when Facebook Messenger chat tabs open and close dynamically', async () => {
    const origW = globalThis.innerWidth;
    const origH = globalThis.innerHeight;
    const origRaf = globalThis.requestAnimationFrame;
    Object.defineProperty(globalThis, 'innerWidth', { value: 1920, configurable: true });
    Object.defineProperty(globalThis, 'innerHeight', { value: 889, configurable: true });
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    }) as typeof globalThis.requestAnimationFrame;

    const env = createDomEnvironment({ doc: document });
    const scope = new Scope();
    const diagHub = createDiagnosticsHub();
    scope.add(registerDiagnosticsHub({} as never, diagHub, document));
    const ledger = new ScopeLedger(new FilterHitTracker());
    ledger.setAuxCount('ads', 1, 'ad');

    const newMsg = document.createElement('div');
    newMsg.setAttribute('aria-label', 'New message');
    newMsg.getBoundingClientRect = () => makeTestRect(1841, 825, 48, 48);
    document.body.append(newMsg);

    const chatTab = document.createElement('div');
    chatTab.setAttribute('style', '--chat-composer-button-color: #0070f6;');
    chatTab.getBoundingClientRect = () => makeTestRect(1487, 434, 338, 455);

    try {
      const host = createScopeFilterHost({
        doc: document,
        scope,
        env,
        controller: {
          ledger,
          hasActiveRules: () => true,
          isPaused: () => false,
          setPaused: () => undefined,
          togglePaused: () => undefined,
        },
        config: {
          mode: 'floating',
          tagPrefix: 'fb-chat-live',
          popoverId: 'fs-fb-chat-live-popover',
          nounSingular: 'post',
          nounPlural: 'posts',
          scopeTitle: 'Feed',
          dockObstacleSelector: MESSENGER_DOCK_OBSTACLE_SELECTOR,
        },
        shouldMount: () => true,
      });

      host.flush();
      const dock = document.querySelector<HTMLDivElement>(`[${OWN_ATTR}="fb-chat-live-dock"]`)!;
      expect(dock.style.right).toBe('20px');
      expect(dock.style.bottom).toBe('76px');

      // Opening a Messenger chat tab dynamically shifts the dock left of the chat window without clicking.
      document.body.append(chatTab);
      await vi.waitFor(() => {
        expect(dock.style.right).toBe('445px');
        expect(dock.style.bottom).toBe('20px');
      });

      const dockDiag = diagHub.collectDocks(true).find((d) => d.tagPrefix === 'fb-chat-live');
      expect(dockDiag).toMatchObject({
        tagPrefix: 'fb-chat-live',
        visible: true,
        placement: { right: 445, bottom: 20 },
        hitMaxSteps: false,
      });
      expect(dockDiag?.resolveSteps).toBeGreaterThanOrEqual(1);
      expect(dockDiag?.matchedObstacles.length).toBeGreaterThanOrEqual(1);

      // Closing the Messenger chat tab glides the dock back above the New message FAB.
      chatTab.remove();
      await vi.waitFor(() => {
        expect(dock.style.right).toBe('20px');
        expect(dock.style.bottom).toBe('76px');
      });
    } finally {
      scope.dispose();
      env.dispose();
      newMsg.remove();
      chatTab.remove();
      Object.defineProperty(globalThis, 'innerWidth', { value: origW, configurable: true });
      Object.defineProperty(globalThis, 'innerHeight', { value: origH, configurable: true });
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  it('reveals the Max emojis stepper on Limit mode and restricts popover rows to shieldCapabilities', () => {
    let shields: ContentShieldState = { ...DEFAULT_CONTENT_SHIELD_STATE };
    const instrument = mountScopeFilterInstrument(
      document,
      {
        mode: 'floating',
        tagPrefix: 'chat-cap',
        popoverId: 'fs-chat-cap-popover',
        nounSingular: 'message',
        nounPlural: 'messages',
        scopeTitle: 'Live Chat',
        shieldCapabilities: LIVE_CHAT_SHIELD_CAPABILITIES,
      },
      {
        patchShields: (patch) => {
          shields = patch(shields);
          instrument!.update({
            hasHideRule: shields.emojiMode !== 'allow' || shields.minWords > 0,
            revealAllActive: false,
            shields,
          });
        },
      },
    )!;

    instrument.update({
      hasHideRule: false,
      revealAllActive: false,
      shields,
    });
    instrument.dock
      .querySelector<HTMLButtonElement>(`[${OWN_ATTR}="chat-cap-dock-trigger"]`)!
      .click();

    const pop = document.querySelector<HTMLDivElement>('#fs-chat-cap-popover')!;
    expect(pop.textContent).not.toContain('Photos & videos');
    expect(pop.textContent).not.toContain('Links');
    expect(pop.textContent).not.toContain('Limit @mention spam');

    const maxEmojiVal = pop.querySelector<HTMLElement>(`[${OWN_ATTR}="chat-cap-emoji-step-val"]`)!;
    const maxEmojiRow = maxEmojiVal.closest<HTMLElement>('.fs-rf-row')!;
    expect(maxEmojiRow.hidden).toBe(true);

    // Switching Emojis to Limit reveals Max emojis stepper and updates maxEmojis cleanly.
    const limitBtn = [
      ...pop.querySelectorAll<HTMLButtonElement>(`[${OWN_ATTR}="chat-cap-seg"]`),
    ].find((btn) => btn.textContent === 'Limit')!;
    limitBtn.click();
    expect(shields.emojiMode).toBe('limit');
    expect(maxEmojiRow.hidden).toBe(false);
    expect(maxEmojiVal.textContent).toBe('3');

    pop.querySelector<HTMLButtonElement>('button[aria-label="Decrease maximum emojis"]')!.click();
    expect(shields.maxEmojis).toBe(2);
    expect(maxEmojiVal.textContent).toBe('2');

    // Switching back to Allow hides the Max emojis stepper again.
    const allowBtn = [
      ...pop.querySelectorAll<HTMLButtonElement>(`[${OWN_ATTR}="chat-cap-seg"]`),
    ].find((btn) => btn.textContent === 'Allow')!;
    allowBtn.click();
    expect(maxEmojiRow.hidden).toBe(true);

    instrument.dispose();
  });

  it('createScopeFilterHost keeps an open popover mounted when the last rule turns off and unmounts cleanly once closed', async () => {
    const scope = new Scope();
    const ledger = new ScopeLedger(new FilterHitTracker());
    let hasRule = true;
    const host = createScopeFilterHost({
      doc: document,
      scope,
      controller: {
        ledger,
        hasActiveRules: () => hasRule,
        hasItems: () => hasRule,
        isPaused: () => false,
        setPaused: () => undefined,
        togglePaused: () => undefined,
      },
      config: {
        mode: 'floating',
        tagPrefix: 'keep-open',
        popoverId: 'fs-keep-open-popover',
        nounSingular: 'item',
        nounPlural: 'items',
        scopeTitle: 'Feed',
      },
    });

    host.flush();
    expect(host.isConnected()).toBe(true);
    const trigger = document.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="keep-open-dock-trigger"]`,
    )!;
    trigger.click();
    const pop = document.querySelector<HTMLDivElement>('#fs-keep-open-popover')!;
    expect(pop.hidden).toBe(false);

    // Turning off the last rule while the popover is open keeps it mounted (`Filters · Off`).
    hasRule = false;
    host.flush();
    expect(host.isConnected()).toBe(true);
    expect(pop.hidden).toBe(false);
    expect(pop.textContent).toContain('Feed filters');

    // Closing the popover allows the host to unmount cleanly on the next microtask.
    trigger.click();
    expect(pop.hidden).toBe(true);
    await vi.waitFor(() => {
      expect(host.isConnected()).toBe(false);
    });

    // If the host SPA detaches the dock while its popover is open and no rules remain,
    // flushing must NOT remount a zombie closed dock.
    hasRule = true;
    host.flush();
    document.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="keep-open-dock-trigger"]`)!.click();
    hasRule = false;
    host.flush();
    expect(host.isConnected()).toBe(true);
    document.querySelector(`[${OWN_ATTR}="keep-open-dock"]`)!.remove();
    expect(host.isConnected()).toBe(false);
    host.flush();
    expect(host.isConnected()).toBe(false);
    expect(document.querySelector(`[${OWN_ATTR}="keep-open-dock"]`)).toBeNull();
    scope.dispose();
  });
});
