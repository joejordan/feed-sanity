import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContentShieldState } from '../../core/content-signals';
import type { Platform } from '../../core/platform';
import type { ScopeHideReason } from './scope-filter-bar';
import { DEFAULT_CONTENT_SHIELD_STATE } from '../../core/content-signals';
import { startSite } from '../../core/site';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import { inMemoryStore } from '../../core/testing';
import { truthSocialSite } from '../../sites/truthsocial';
import { xSite } from '../../sites/x';
import { youtubeSite } from '../../sites/youtube';
import { createShieldPatchHandler } from './content-shields';
import {
  createHiddenReasonLedger,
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

  it('tracks O(1) bucketCounts, el->id migration, pending preservation, and FIFO eviction in createHiddenReasonLedger', () => {
    const ledger = createHiddenReasonLedger({ maxIds: 2 });
    const el1 = document.createElement('div');
    const el2 = document.createElement('div');
    const el3 = document.createElement('div');

    expect(ledger.isDirty()).toBe(false);
    ledger.onEvaluated(
      { element: el1, id: null, pending: true },
      {
        hidden: true,
        customHidden: false,
        builtInHidden: true,
        builtInReason: 'media-only',
        ephemeral: false,
      },
    );
    expect(ledger.isDirty()).toBe(true);
    expect(ledger.bucketCounts.get('media')).toBe(1);
    ledger.markClean();

    ledger.onEvaluated(
      { element: el1, id: 'p-1', pending: false },
      {
        hidden: true,
        customHidden: false,
        builtInHidden: true,
        builtInReason: 'external-link',
        ephemeral: false,
      },
    );
    expect(ledger.reasons.has(el1)).toBe(false);
    expect(ledger.bucketCounts.get('media')).toBeUndefined();
    expect(ledger.bucketCounts.get('links')).toBe(1);

    ledger.onForgotten({ element: el1, id: 'p-1' });
    expect(ledger.reasons.size).toBe(1);
    expect(ledger.bucketCounts.get('links')).toBe(1);

    ledger.onEvaluated(
      { element: el1, id: 'p-1', pending: true },
      {
        hidden: false,
        customHidden: false,
        builtInHidden: false,
        builtInReason: null,
        ephemeral: false,
      },
    );
    expect(ledger.reasons.get('p-1')).toBe('external-link');

    ledger.onEvaluated(
      { element: el2, id: 'p-2' },
      {
        hidden: true,
        customHidden: true,
        builtInHidden: false,
        builtInReason: null,
        ephemeral: false,
      },
    );
    ledger.onEvaluated(
      { element: el3, id: 'p-3' },
      {
        hidden: true,
        customHidden: false,
        builtInHidden: true,
        builtInReason: 'ad',
        ephemeral: false,
      },
    );
    expect(ledger.reasons.size).toBe(2);
    expect(ledger.reasons.has('p-1')).toBe(false);
    expect(ledger.bucketCounts.get('links')).toBeUndefined();
    expect(ledger.bucketCounts.get('rules')).toBe(1);
    expect(ledger.bucketCounts.get('ads')).toBe(1);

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
    inst.update({
      hiddenReasons: ledger.reasons,
      bucketCounts: ledger.bucketCounts,
      extraAdCount: 2,
      hasHideRule: true,
      revealAllActive: false,
    });
    inst.dock.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="ledger-dock-trigger"]`)!.click();
    const pop = document.querySelector<HTMLDivElement>('#fs-ledger-popover')!;
    expect(pop.textContent).toContain('Filtered 4 posts');
    expect(pop.textContent).toContain('3 ads');
    expect(pop.textContent).toContain('1 rules');
    inst.dispose();

    ledger.onClearTally();
    expect(ledger.reasons.size).toBe(0);
    expect(ledger.bucketCounts.size).toBe(0);
  });

  it('createShieldPatchHandler skips no-ops when active but writes and resumes when paused', () => {
    let paused = false;
    const writeOwnState = vi.fn(() => Promise.resolve());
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
        paused = false;
      },
    );

    patch((cur) => ({ ...cur }));
    expect(writeOwnState).not.toHaveBeenCalled();

    paused = true;
    patch((cur) => ({ ...cur }));
    expect(paused).toBe(false);
    expect(writeOwnState).toHaveBeenCalledTimes(1);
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
});
