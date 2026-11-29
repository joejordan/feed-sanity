import { afterEach, describe, expect, it, vi } from 'vitest';
import { SavedData } from '../saved';
import { readStoreMany } from '../storage';
import { OWN_ATTR } from '../surface';
import { inMemoryStore } from '../testing';
import {
  ABSURD_UNITS,
  aggregateNerdStats,
  applySiteNerdStatsDelta,
  computeAdSpacing,
  computeFeedPurity,
  computeLast14Days,
  computeNerdRank,
  computeSanityStreak,
  computeScrollVelocity,
  computeWheelSpins,
  createNerdStatsClient,
  createSiteNerdStatsRecorder,
  EMPTY_SITE_NERD_STATS,
  evaluateAchievements,
  findClosestMilestone,
  findTopOffender,
  formatAbsurdLength,
  formatCompactCount,
  formatNerdReceipt,
  formatScrollDistance,
  getNerdStatsRecorder,
  levelFromXp,
  localDateKey,
  METERS_PER_MILE,
  METERS_PER_PIXEL,
  NERD_STATS_PREFS_KEY,
  nerdStatsStorageKey,
  pixelsToMeters,
  readNerdStatsPrefs,
  readSiteNerdStats,
  registerNerdStatsRecorder,
  xpForLevel,
} from './index';

afterEach(() => {
  vi.useRealTimers();
});

describe('nerd-stats model', () => {
  it('sanitizes malformed stored stats and prunes daily buckets to 14 days', () => {
    const rawDaily: Record<string, unknown> = {
      'bad-date': { hidden: 99, ads: 99, seen: 99 },
      '2026-01-01': 'corrupt',
    };
    for (let day = 1; day <= 20; day++) {
      const dd = String(day).padStart(2, '0');
      rawDaily[`2026-10-${dd}`] = { hidden: day, ads: 1, seen: day * 2 };
    }
    const parsed = readSiteNerdStats({
      itemsSeen: -5,
      itemsHidden: 42.6,
      adsBlocked: Number.POSITIVE_INFINITY,
      suggestedHidden: 'nope',
      customHidden: 7,
      scrollPixels: 12_345,
      peakScrollSpeedPxPerSec: 3200,
      nightOwlHidden: 3,
      activeSeconds: 90,
      sessions: 4,
      firstSeenAt: 1_700_000_000_000,
      lastActiveAt: 1_700_000_050_000,
      daily: rawDaily,
    });

    expect(parsed.itemsSeen).toBe(0);
    expect(parsed.itemsHidden).toBe(43);
    expect(parsed.adsBlocked).toBe(0);
    expect(parsed.suggestedHidden).toBe(0);
    expect(parsed.customHidden).toBe(7);
    expect(parsed.scrollPixels).toBe(12_345);
    expect(Object.keys(parsed.daily)).toHaveLength(14);
    expect(parsed.daily['2026-10-06']).toBeUndefined();
    expect(parsed.daily['2026-10-07']).toEqual({ hidden: 7, ads: 1, seen: 14 });
    expect(parsed.daily['2026-10-20']).toEqual({ hidden: 20, ads: 1, seen: 40 });

    expect(readSiteNerdStats(null)).toEqual(EMPTY_SITE_NERD_STATS);
    expect(readNerdStatsPrefs({ unitSystem: 'metric' })).toEqual({ unitSystem: 'metric' });
    expect(readNerdStatsPrefs({ unitSystem: 'lightyears' })).toEqual({ unitSystem: 'imperial' });
  });

  it('merges additive deltas, aggregates across sites, and computes kitschy readings', () => {
    const day1 = new Date(2026, 10, 27, 14, 0, 0).getTime();
    const day2 = new Date(2026, 10, 28, 14, 0, 0).getTime();
    const day3 = new Date(2026, 10, 29, 2, 30, 0).getTime();

    let fb = applySiteNerdStatsDelta(EMPTY_SITE_NERD_STATS, {
      itemsSeen: 120,
      itemsHidden: 45,
      adsBlocked: 30,
      suggestedHidden: 10,
      customHidden: 5,
      scrollPixels: 180_000,
      peakScrollSpeedPxPerSec: 4500,
      activeSeconds: 300,
      sessions: 1,
      now: day1,
    });
    fb = applySiteNerdStatsDelta(fb, {
      itemsSeen: 80,
      itemsHidden: 20,
      adsBlocked: 15,
      nightOwlHidden: 12,
      scrollPixels: 100_000,
      now: day2,
    });
    const x = applySiteNerdStatsDelta(EMPTY_SITE_NERD_STATS, {
      itemsSeen: 90,
      itemsHidden: 40,
      adsBlocked: 35,
      suggestedHidden: 5,
      scrollPixels: 500_000,
      peakScrollSpeedPxPerSec: 6000,
      sessions: 2,
      now: day3,
    });

    const total = aggregateNerdStats({ facebook: fb, x });
    expect(total.itemsSeen).toBe(290);
    expect(total.itemsHidden).toBe(105);
    expect(total.adsBlocked).toBe(80);
    expect(total.peakScrollSpeedPxPerSec).toBe(6000);
    expect(total.firstSeenAt).toBe(day1);
    expect(total.lastActiveAt).toBe(day3);

    expect(formatCompactCount(42)).toBe('42');
    expect(formatCompactCount(1460)).toBe('1.5k');
    expect(formatCompactCount(25_000)).toBe('25k');
    expect(formatCompactCount(1_200_000)).toBe('1.2M');

    expect(formatScrollDistance(96 * 6, 'imperial')).toBe('6 in');
    expect(formatScrollDistance(96 * 24, 'imperial')).toBe('2.0 ft');
    expect(formatScrollDistance(6_200_000, 'imperial')).toMatch(/mi$/);
    expect(formatScrollDistance(2000, 'metric')).toBe('53 cm');
    expect(formatScrollDistance(50_000, 'metric')).toMatch(/m$/);
    expect(formatScrollDistance(5_000_000, 'metric')).toMatch(/km$/);

    const bananas = formatAbsurdLength(100_000, 'bananas');
    expect(bananas.count).toBeCloseTo(pixelsToMeters(100_000) / 0.1778, 3);
    expect(bananas.formatted).toContain('bananas');

    const titanics = formatAbsurdLength(1_500_000, 'titanics');
    expect(titanics.count).toBeCloseTo(pixelsToMeters(1_500_000) / 269.1, 3);
    expect(titanics.formatted).toContain('Titanic');

    const raccoons = formatAbsurdLength(100_000, 'raccoons');
    expect(raccoons.formatted).toContain('raccoons');
    expect(ABSURD_UNITS.some((u) => u.id === 'titanics')).toBe(true);
    expect(ABSURD_UNITS.some((u) => u.id === 'raccoons')).toBe(true);

    const moon = formatAbsurdLength(1_000_000, 'moon_trips');
    expect(moon.formatted).toContain('trip to the Moon');

    // Distance rollover past 100,000 m (100 km), 1,000,000 m (1,000 km), and 100+ miles stays crisp.
    expect(formatScrollDistance(Math.round(100_000 / METERS_PER_PIXEL), 'metric')).toBe('100 km');
    expect(formatScrollDistance(Math.round(1_250_000 / METERS_PER_PIXEL), 'metric')).toBe(
      '1,250 km',
    );
    expect(
      formatScrollDistance(Math.round((100 * METERS_PER_MILE) / METERS_PER_PIXEL), 'imperial'),
    ).toBe('100 mi');
    expect(
      formatScrollDistance(Math.round((1250 * METERS_PER_MILE) / METERS_PER_PIXEL), 'imperial'),
    ).toBe('1,250 mi');

    // RPG Level & XP curve stays strictly monotonic, invertible, and paced across weeks/months.
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(2)).toBe(250);
    expect(levelFromXp(0)).toBe(1);
    expect(levelFromXp(10_000)).toBeLessThan(8);
    expect(levelFromXp(xpForLevel(25))).toBe(25);
    expect(levelFromXp(xpForLevel(25) - 1)).toBe(24);

    const rank = computeNerdRank(total);
    expect(rank.xp).toBeGreaterThan(1800);
    expect(rank.level).toBe(levelFromXp(rank.xp));
    expect(rank.level).toBe(3);
    expect(rank.current.title).toBe('Field Technician');
    expect(rank.nextRank?.title).toBe('Filter Engineer');
    expect(rank.xpIntoLevel + rank.xpToNextLevel).toBe(rank.levelXpSpan);

    const purity = computeFeedPurity(total);
    expect(purity.junkPercent).toBeCloseTo((105 / 290) * 100, 1);
    expect(purity.signalPercent).toBeCloseTo(100 - (105 / 290) * 100, 1);
    expect(purity.rating).toBe('Heavy Ad Smog');
    expect(purity.ratioNote).toContain('1 in 3 posts was junk');
    expect(purity.adDensityNote).toContain('1 in 4 posts was an ad');

    const vel = computeScrollVelocity(6000, 'imperial');
    expect(vel.formatted).toMatch(/mph$/);
    expect(vel.tier).toBe('Caffeine Flick');
    expect(vel.tierLevel).toBe(3);

    const wheel = computeWheelSpins(total.scrollPixels);
    expect(wheel.notches).toBeGreaterThan(0);
    expect(wheel.revolutions).toBeGreaterThan(0);
    expect(wheel.formatted).toMatch(/revs$/);

    const spacing = computeAdSpacing(total.scrollPixels, total.adsBlocked, 'imperial');
    expect(spacing.formatted).toMatch(/\/ ad$/);
    expect(spacing.fill).toBeGreaterThan(0);

    expect(computeSanityStreak(total.daily, day3)).toBe(3);
    const series = computeLast14Days(total.daily, day3);
    expect(series).toHaveLength(14);
    expect(series.at(-1)?.dateKey).toBe(localDateKey(day3));

    const achievements = evaluateAchievements(total, { facebook: fb, x });
    expect(achievements).toHaveLength(12);
    const byId = new Map(achievements.map((a) => [a.id, a]));
    // Ad Annihilator: 80 ads unlocks Tier I Bronze ('First Blood') and tracks toward Silver ('Ad Swatter' @ 250).
    expect(byId.get('ad-annihilator')?.unlocked).toBe(true);
    expect(byId.get('ad-annihilator')?.tier).toBe('bronze');
    expect(byId.get('ad-annihilator')?.title).toBe('First Blood');
    expect(byId.get('ad-annihilator')?.nextTitle).toBe('Ad Swatter (Silver)');
    // Scroll Expedition: 1,000,000 px (~264.6 m) unlocks Bronze ('Banana Republic') and aims at 5 Titanics.
    expect(byId.get('scroll-expedition')?.unlocked).toBe(true);
    expect(byId.get('scroll-expedition')?.title).toBe('Banana Republic');
    // Speed Demon: 8,000 px/s reaches Silver ('Supersonic Scroll').
    expect(byId.get('speed-demon')?.tier).toBe('silver');
    expect(byId.get('speed-demon')?.title).toBe('Supersonic Scroll');
    // Multiverse Shield: 2 active sites reaches Bronze ('Dual-Wielder').
    expect(byId.get('multiverse-shield')?.tier).toBe('bronze');
    // Unstarted tracks stay locked until Bronze.
    expect(byId.get('algorithm-dodger')?.unlocked).toBe(false);
    expect(byId.get('algorithm-dodger')?.tier).toBe('locked');
    expect(findClosestMilestone(achievements)).not.toBeNull();

    // Endless prestige laps (×2, ×3, …) keep Mythic feats playing forever over years of use.
    const veteran = applySiteNerdStatsDelta(EMPTY_SITE_NERD_STATS, {
      adsBlocked: 50_000,
      itemsHidden: 180_000,
      itemsSeen: 600_000,
      scrollPixels: Math.round((3.5 * 42_195) / METERS_PER_PIXEL),
      peakScrollSpeedPxPerSec: 30_000,
    });
    const vetAchievements = evaluateAchievements(veteran, {
      facebook: veteran,
      x: veteran,
      reddit: veteran,
      instagram: veteran,
      gmail: veteran,
    });
    const vetById = new Map(vetAchievements.map((a) => [a.id, a]));
    expect(vetById.get('ad-annihilator')?.tier).toBe('mythic');
    expect(vetById.get('ad-annihilator')?.prestige).toBe(3);
    expect(vetById.get('ad-annihilator')?.badgeLabel).toBe('Mythic ×3');
    expect(vetById.get('ad-annihilator')?.stars).toBe(6);
    expect(vetById.get('ad-annihilator')?.progressLabel).toContain('→ ×4');
    expect(vetById.get('scroll-expedition')?.prestige).toBe(3);
    expect(vetById.get('scroll-expedition')?.badgeLabel).toBe('Mythic ×3');
    // Capped feats max out cleanly at Mythic instead of faking impossible multipliers.
    expect(vetById.get('multiverse-shield')?.maxed).toBe(true);
    expect(vetById.get('multiverse-shield')?.badgeLabel).toBe('Mythic');
    expect(vetById.get('speed-demon')?.maxed).toBe(true);

    const offender = findTopOffender({ facebook: fb, x });
    expect(offender?.siteId).toBe('facebook');

    const receipt = formatNerdReceipt(total, { facebook: fb, x }, 'imperial', day3);
    expect(receipt).toContain('FEED SANITY · NERD RECEIPT');
    expect(receipt).toContain(`LVL ${rank.level}`);
    expect(receipt).toContain('SIGNAL PURITY');
    expect(receipt).toContain('IN TITANICS');
    expect(receipt).toContain('Facebook');
    expect(receipt).toContain('THANK YOU FOR TOUCHING GRASS.');
  });
});

describe('createNerdStatsClient', () => {
  it('stays lazy until load(), merges multi-tab flushes additively, and supports site/all resets', async () => {
    const backing = inMemoryStore({
      [nerdStatsStorageKey('facebook')]: {
        itemsSeen: 10,
        itemsHidden: 4,
        adsBlocked: 3,
      },
    });
    const getManySpy = vi.fn((keys: readonly string[]) => readStoreMany(backing, keys));
    const trackedStore = { ...backing, getMany: getManySpy };

    const tabA = createNerdStatsClient(trackedStore, { flushDelayMs: 50 });
    const tabB = createNerdStatsClient(trackedStore, { flushDelayMs: 50 });

    // Zero startup IPC until load() is explicitly called.
    expect(getManySpy).not.toHaveBeenCalled();

    tabA.record('facebook', { itemsSeen: 5, itemsHidden: 2, adsBlocked: 2 });
    tabB.record('facebook', { itemsSeen: 3, itemsHidden: 1, suggestedHidden: 1 });

    // Optimistic local read reflects unflushed delta immediately.
    expect(tabA.getSite('facebook').adsBlocked).toBe(2);

    await tabA.flush();
    await tabB.flush();

    // Both tabs merged additively on top of initial stored 10/4/3 -> 18/7/5!
    const persisted = readSiteNerdStats(await backing.get(nerdStatsStorageKey('facebook')));
    expect(persisted.itemsSeen).toBe(18);
    expect(persisted.itemsHidden).toBe(7);
    expect(persisted.adsBlocked).toBe(5);
    expect(persisted.suggestedHidden).toBe(1);

    await tabA.load();
    expect(getManySpy).toHaveBeenCalledTimes(1);
    expect(tabA.getSite('facebook').itemsSeen).toBe(18);

    await tabA.setUnitSystem('metric');
    expect(tabA.getPrefs().unitSystem).toBe('metric');
    expect(await backing.get(NERD_STATS_PREFS_KEY)).toEqual({ unitSystem: 'metric' });

    await tabA.resetSite('facebook');
    expect(tabA.getSite('facebook')).toEqual(EMPTY_SITE_NERD_STATS);

    tabA.record('x', { itemsSeen: 4, itemsHidden: 2, adsBlocked: 2 });
    await tabA.flush();
    expect(tabA.getSite('x').adsBlocked).toBe(2);

    await tabA.resetAll();
    expect(tabA.getSite('x')).toEqual(EMPTY_SITE_NERD_STATS);

    tabA.dispose();
    tabB.dispose();
  });

  it('batches onChange via microtask, rolls back failed flushes, preserves other sites on per-site flush, and syncs cross-tab updates', async () => {
    const backing = inMemoryStore({
      [nerdStatsStorageKey('facebook')]: { itemsSeen: 5, itemsHidden: 1, adsBlocked: 1 },
    });
    let failNextSet = true;
    const flakyStore = {
      ...backing,
      set: async (key: string, value: unknown) => {
        if (failNextSet) {
          failNextSet = false;
          throw new Error('transient storage failure');
        }
        return backing.set(key, value);
      },
    };

    const client = createNerdStatsClient(flakyStore, { flushDelayMs: 5000 });
    const onChange = vi.fn();
    client.onChange(onChange);

    // Rapid burst coalesces into a single microtask notification.
    client.record('facebook', { itemsSeen: 1 });
    client.record('facebook', { itemsSeen: 1 });
    client.record('facebook', { itemsSeen: 1 });
    expect(onChange).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(1);

    // Failed flush re-queues delta without losing it, then succeeds on retry.
    await client.flush('facebook');
    expect(client.getSite('facebook').itemsSeen).toBe(3);
    client.record('facebook', { itemsSeen: 2 });
    await client.flush('facebook');
    expect(readSiteNerdStats(await backing.get(nerdStatsStorageKey('facebook'))).itemsSeen).toBe(
      10,
    );

    // Load + live cross-tab sync reflects external writes.
    await client.load();
    await backing.set(nerdStatsStorageKey('x'), { itemsSeen: 42, itemsHidden: 9, adsBlocked: 7 });
    expect(client.getSite('x').adsBlocked).toBe(7);

    // Per-site flush does not strand another site's buffered delta; dispose() flushes remaining deltas.
    client.record('x', { itemsSeen: 3 });
    client.record('reddit', { itemsSeen: 4 });
    await client.flush('x');
    client.dispose();
    await vi.waitFor(async () => {
      expect(readSiteNerdStats(await backing.get(nerdStatsStorageKey('reddit'))).itemsSeen).toBe(4);
    });
  });
});

describe('createSiteNerdStatsRecorder', () => {
  it('deduplicates across element -> async ID resolution, accumulates sub-second activeSeconds, rejects scroll spikes, and flushes on hide', async () => {
    vi.useFakeTimers();
    let fakeNow = new Date(2026, 10, 29, 2, 15, 0).getTime(); // 2:15 AM local
    const store = inMemoryStore();
    const client = createNerdStatsClient(store, { flushDelayMs: 5000 });
    const data = new SavedData(store, 'v2/facebook/u1');
    const recorder = createSiteNerdStatsRecorder('facebook', client, () => fakeNow);
    registerNerdStatsRecorder(data, recorder);
    expect(getNerdStatsRecorder(data)).toBe(recorder);

    // Element recorded before ID resolves (onTrack) must NOT double-count once ID resolves (onAdd)
    // or when remounted on a fresh DOM element with the same ID.
    const postEl = document.createElement('article');
    recorder.recordSeen(postEl, null);
    recorder.recordSeen(postEl, 'fb-post-1');
    recorder.recordSeen(document.createElement('article'), 'fb-post-1');

    const adEl = document.createElement('article');
    recorder.recordHidden(adEl, 'custom', null);
    recorder.recordHidden(adEl, 'ad', 'fb-ad-1'); // upgrades to ad without double-counting itemsHidden
    recorder.recordHidden(document.createElement('article'), 'ad', 'fb-ad-1');

    recorder.recordHidden('post-123', 'suggested');
    recorder.recordHidden('post-123', 'suggested'); // duplicate ignored
    recorder.recordPreRenderAds(3);

    const stats = client.getSite('facebook');
    expect(stats.sessions).toBe(1);
    expect(stats.itemsSeen).toBe(6); // postEl + adEl + post-123 + 3 pre-render
    expect(stats.itemsHidden).toBe(5); // adEl + post-123 + 3 pre-render
    expect(stats.adsBlocked).toBe(4); // adEl upgrade + 3 pre-render
    expect(stats.suggestedHidden).toBe(1);
    expect(stats.customHidden).toBe(1);
    expect(stats.nightOwlHidden).toBe(5);

    // Passive scroll tracking ignores Feed Sanity's own UI, accumulates sub-second activeSeconds,
    // ignores mid-page attach / huge jumps, and resets cleanly on URL change.
    let urlCb: (() => void) | undefined;
    const stopScroll = recorder.attachScrollAndActivity(document, (listener) => {
      urlCb = listener;
      return () => {
        urlCb = undefined;
      };
    });

    const scroller = document.createElement('div');
    const midPageScroller = document.createElement('div');
    const ownUi = document.createElement('div');
    ownUi.setAttribute(OWN_ATTR, '');
    document.body.append(scroller, midPageScroller, ownUi);

    // Continuous 200ms scroll ticks over 1.2s must accumulate activeSeconds (>= 1s).
    for (let step = 1; step <= 6; step++) {
      scroller.scrollTop = step * 100;
      scroller.dispatchEvent(new Event('scroll'));
      fakeNow += 200;
      vi.advanceTimersByTime(200);
    }
    expect(client.getSite('facebook').scrollPixels).toBe(600);
    expect(client.getSite('facebook').activeSeconds).toBeGreaterThanOrEqual(1);
    expect(client.getSite('facebook').peakScrollSpeedPxPerSec).toBeGreaterThan(0);

    // Mid-page container already scrolled to 2000px must NOT fabricate 2000px on first scroll.
    midPageScroller.scrollTop = 2000;
    midPageScroller.dispatchEvent(new Event('scroll'));
    fakeNow += 200;
    vi.advanceTimersByTime(200);
    expect(client.getSite('facebook').scrollPixels).toBe(600);

    // Huge programmatic layout jump (> 5000px in one tick) is ignored.
    scroller.scrollTop = 9000;
    scroller.dispatchEvent(new Event('scroll'));
    fakeNow += 200;
    vi.advanceTimersByTime(200);
    expect(client.getSite('facebook').scrollPixels).toBe(600);

    // Own UI scroll must be ignored completely.
    ownUi.scrollTop = 500;
    ownUi.dispatchEvent(new Event('scroll'));
    fakeNow += 200;
    vi.advanceTimersByTime(200);
    expect(client.getSite('facebook').scrollPixels).toBe(600);

    // SPA route reset zeroes baseline without adding a huge backwards jump.
    urlCb?.();
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event('scroll'));
    fakeNow += 200;
    vi.advanceTimersByTime(200);
    expect(client.getSite('facebook').scrollPixels).toBe(600);

    // Hiding the document flushes buffered deltas to storage immediately.
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    await Promise.resolve();
    expect(readSiteNerdStats(await store.get(nerdStatsStorageKey('facebook'))).scrollPixels).toBe(
      600,
    );
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });

    stopScroll();
    scroller.remove();
    midPageScroller.remove();
    ownUi.remove();
    client.dispose();
    data.dispose();
  });
});
