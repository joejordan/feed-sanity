// Reactive, multi-tab-safe storage client for Stats for Nerds.
//
// Each platform writes to its own atomic key (`v2/nerd-stats/<siteId>`) using
// additive read-merge-write flushes so concurrent tabs across Facebook, X,
// Instagram, Reddit, and Gmail never overwrite each other's counters.
// Cross-site reads stay completely lazy (`load()`) so normal page startup pays
// zero extra storage IPC until the user actually opens Stats for Nerds.

import type { Store } from '../storage';
import type { NerdStatsPrefs, SiteNerdStats, SiteNerdStatsDelta, UnitSystem } from './model';
import { Listeners } from '../listeners';
import { createLogger } from '../log';
import { readStoreMany, watchStoreKey } from '../storage';
import {
  ALL_NERD_STATS_SITE_IDS,
  applySiteNerdStatsDelta,
  DEFAULT_NERD_STATS_PREFS,
  EMPTY_SITE_NERD_STATS,
  hasNerdStatsDelta,
  mergeNerdStatsDeltas,
  NERD_STATS_PREFS_KEY,
  nerdStatsStorageKey,
  readNerdStatsPrefs,
  readSiteNerdStats,
} from './model';

const log = createLogger('nerd-stats');
const DEFAULT_FLUSH_DELAY_MS = 2500;

export interface NerdStatsClient {
  /** Hydrates all platform stats and preferences once (idempotent) and subscribes to live cross-tab updates. */
  readonly load: () => Promise<void>;
  /** Returns live stats for `siteId` (stored + any unflushed in-memory delta). */
  readonly getSite: (siteId: string) => SiteNerdStats;
  /** Returns live stats for every supported platform. */
  readonly getAll: () => Readonly<Record<string, SiteNerdStats>>;
  /** Returns current display preferences (e.g. Imperial vs. Metric). */
  readonly getPrefs: () => NerdStatsPrefs;
  /** Persists the user's preferred distance/speed unit system. */
  readonly setUnitSystem: (unitSystem: UnitSystem) => Promise<void>;
  /** Buffers an additive telemetry delta for `siteId` and schedules a debounced flush. */
  readonly record: (siteId: string, delta: SiteNerdStatsDelta) => void;
  /** Flushes all buffered deltas (or only `siteId` when supplied) to storage. */
  readonly flush: (siteId?: string) => Promise<void>;
  /** Resets stored and buffered telemetry for one platform. */
  readonly resetSite: (siteId: string) => Promise<void>;
  /** Resets stored and buffered telemetry across all platforms. */
  readonly resetAll: () => Promise<void>;
  /** Subscribes to any stats or preference change. */
  readonly onChange: (listener: () => void) => () => void;
  /** Best-effort flushes pending deltas, clears timers, and releases store listeners. */
  readonly dispose: () => void;
}

export interface NerdStatsClientOptions {
  /** Debounce window before flushing buffered deltas to storage (default 2500 ms). */
  readonly flushDelayMs?: number;
}

export function createNerdStatsClient(
  store: Store,
  options: NerdStatsClientOptions = {},
): NerdStatsClient {
  const flushDelayMs = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
  const listeners = new Listeners<[]>(log);

  const storedBySite = new Map<string, SiteNerdStats>();
  const resolvedBySite = new Map<string, SiteNerdStats>();
  const pendingBySite = new Map<string, SiteNerdStatsDelta>();
  const inFlightBySite = new Map<string, SiteNerdStatsDelta>();
  const siteQueue = new Map<string, Promise<void>>();
  const writingSites = new Set<string>();
  const siteRevisions = new Map<string, number>();

  for (const siteId of ALL_NERD_STATS_SITE_IDS) {
    storedBySite.set(siteId, EMPTY_SITE_NERD_STATS);
  }

  let prefs: NerdStatsPrefs = DEFAULT_NERD_STATS_PREFS;
  let writingPrefs = false;
  let prefsRevision = 0;
  let prefsQueue: Promise<void> = Promise.resolve();
  let loadPromise: Promise<void> | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let notifyQueued = false;
  let disposed = false;
  const unsubs: Array<() => void> = [];

  const bumpSiteRev = (siteId: string): void => {
    siteRevisions.set(siteId, (siteRevisions.get(siteId) ?? 0) + 1);
  };

  const emitNow = (): void => {
    notifyQueued = false;
    if (!disposed) {
      listeners.emit();
    }
  };

  const scheduleEmit = (): void => {
    if (disposed || notifyQueued) {
      return;
    }
    notifyQueued = true;
    queueMicrotask(emitNow);
  };

  const knownSiteIds = (): string[] => [
    ...new Set([
      ...ALL_NERD_STATS_SITE_IDS,
      ...storedBySite.keys(),
      ...inFlightBySite.keys(),
      ...pendingBySite.keys(),
    ]),
  ];

  const getSite = (siteId: string): SiteNerdStats => {
    const cached = resolvedBySite.get(siteId);
    if (cached) {
      return cached;
    }
    let base = storedBySite.get(siteId) ?? EMPTY_SITE_NERD_STATS;
    const inFlight = inFlightBySite.get(siteId);
    if (inFlight) {
      base = applySiteNerdStatsDelta(base, inFlight);
    }
    const pending = pendingBySite.get(siteId);
    if (pending) {
      base = applySiteNerdStatsDelta(base, pending);
    }
    resolvedBySite.set(siteId, base);
    return base;
  };

  const getAll = (): Readonly<Record<string, SiteNerdStats>> => {
    const out: Record<string, SiteNerdStats> = {};
    for (const siteId of knownSiteIds()) {
      out[siteId] = getSite(siteId);
    }
    return out;
  };

  const clearFlushTimer = (): void => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
  };

  const enqueueSiteTask = (siteId: string, task: () => Promise<void>): Promise<void> => {
    const prev = siteQueue.get(siteId) ?? Promise.resolve();
    const run = prev.then(task);
    const tail = run
      .catch(() => undefined)
      .finally(() => {
        if (siteQueue.get(siteId) === tail) {
          siteQueue.delete(siteId);
        }
      });
    siteQueue.set(siteId, tail);
    return run;
  };

  const withSiteWrite = async (siteId: string, task: () => Promise<boolean>): Promise<void> => {
    writingSites.add(siteId);
    let shouldEmit = false;
    try {
      shouldEmit = await task();
    } finally {
      writingSites.delete(siteId);
    }
    if (shouldEmit) {
      emitNow();
    }
  };

  const flushSite = (siteId: string): Promise<void> =>
    enqueueSiteTask(siteId, async () => {
      const delta = pendingBySite.get(siteId);
      if (!delta || !hasNerdStatsDelta(delta)) {
        pendingBySite.delete(siteId);
        return;
      }
      pendingBySite.delete(siteId);
      inFlightBySite.set(siteId, delta);
      resolvedBySite.delete(siteId);
      const key = nerdStatsStorageKey(siteId);
      await withSiteWrite(siteId, async () => {
        try {
          const prevStored = storedBySite.get(siteId) ?? EMPTY_SITE_NERD_STATS;
          const latest = readSiteNerdStats(await store.get(key));
          const merged = applySiteNerdStatsDelta(latest, delta);
          await store.set(key, merged);
          inFlightBySite.delete(siteId);
          storedBySite.set(siteId, merged);
          bumpSiteRev(siteId);
          resolvedBySite.delete(siteId);
          // Skip notifying when storage matched our pre-flush baseline (resolved live view unchanged).
          return JSON.stringify(latest) !== JSON.stringify(prevStored);
        } catch (error: unknown) {
          inFlightBySite.delete(siteId);
          const currentPending = pendingBySite.get(siteId);
          pendingBySite.set(
            siteId,
            currentPending ? mergeNerdStatsDeltas(delta, currentPending) : delta,
          );
          resolvedBySite.delete(siteId);
          log.error(`could not flush stats for '${siteId}'`, error);
          return false;
        }
      });
    });

  const flush = (siteId?: string): Promise<void> => {
    if (siteId !== undefined) {
      // Only cancel the shared debounce timer if no other site still has buffered deltas.
      if (pendingBySite.size === 0 || (pendingBySite.size === 1 && pendingBySite.has(siteId))) {
        clearFlushTimer();
      }
      return flushSite(siteId);
    }
    clearFlushTimer();
    const siteIds = [...new Set([...pendingBySite.keys(), ...siteQueue.keys()])];
    if (siteIds.length === 0) {
      return Promise.resolve();
    }
    return Promise.all(siteIds.map((id) => flushSite(id))).then(() => undefined);
  };

  const scheduleFlush = (): void => {
    if (disposed || flushTimer !== undefined) {
      return;
    }
    flushTimer = setTimeout(() => {
      flushTimer = undefined;
      void flush();
    }, flushDelayMs);
  };

  const record = (siteId: string, delta: SiteNerdStatsDelta): void => {
    if (disposed || !siteId || !hasNerdStatsDelta(delta)) {
      return;
    }
    const stamped: SiteNerdStatsDelta =
      delta.now === undefined ? { ...delta, now: Date.now() } : delta;
    const existing = pendingBySite.get(siteId);
    pendingBySite.set(siteId, existing ? mergeNerdStatsDeltas(existing, stamped) : stamped);
    resolvedBySite.delete(siteId);
    scheduleEmit();
    scheduleFlush();
  };

  const clearStoreWatches = (): void => {
    for (const stop of unsubs.splice(0)) {
      stop();
    }
  };

  const load = (): Promise<void> => {
    if (disposed) {
      return Promise.resolve();
    }
    if (loadPromise) {
      return loadPromise;
    }
    const siteKeys = ALL_NERD_STATS_SITE_IDS.map((id) => nerdStatsStorageKey(id));
    const allKeys = [...siteKeys, NERD_STATS_PREFS_KEY];

    // Snapshot per-site & prefs revisions before starting the async read so any
    // flush, reset, preference write, or cross-tab event that lands while
    // `readStoreMany` is in flight is never overwritten by the older snapshot.
    const revSnapshot = new Map<string, number>();
    for (const siteId of ALL_NERD_STATS_SITE_IDS) {
      revSnapshot.set(siteId, siteRevisions.get(siteId) ?? 0);
    }
    const prefsRevSnapshot = prefsRevision;

    for (const siteId of ALL_NERD_STATS_SITE_IDS) {
      const key = nerdStatsStorageKey(siteId);
      unsubs.push(
        watchStoreKey(store, key, (nextRaw) => {
          if (disposed || writingSites.has(siteId)) {
            return;
          }
          storedBySite.set(siteId, readSiteNerdStats(nextRaw));
          bumpSiteRev(siteId);
          resolvedBySite.delete(siteId);
          emitNow();
        }),
      );
    }
    unsubs.push(
      watchStoreKey(store, NERD_STATS_PREFS_KEY, (nextRaw) => {
        if (disposed || writingPrefs) {
          return;
        }
        const nextPrefs = readNerdStatsPrefs(nextRaw);
        prefsRevision++;
        if (nextPrefs.unitSystem !== prefs.unitSystem) {
          prefs = nextPrefs;
          emitNow();
        }
      }),
    );

    const pendingLoad = readStoreMany(store, allKeys)
      .then((loaded) => {
        if (disposed) {
          return;
        }
        for (const siteId of ALL_NERD_STATS_SITE_IDS) {
          const unchangedSinceStart =
            !writingSites.has(siteId) &&
            (siteRevisions.get(siteId) ?? 0) === (revSnapshot.get(siteId) ?? 0);
          if (unchangedSinceStart) {
            storedBySite.set(siteId, readSiteNerdStats(loaded[nerdStatsStorageKey(siteId)]));
            resolvedBySite.delete(siteId);
          }
        }
        if (!writingPrefs && prefsRevision === prefsRevSnapshot) {
          prefs = readNerdStatsPrefs(loaded[NERD_STATS_PREFS_KEY]);
        }
        emitNow();
      })
      .catch((error: unknown) => {
        if (loadPromise === pendingLoad) {
          loadPromise = undefined;
          clearStoreWatches();
        }
        log.error('could not load stats for nerds', error);
      });
    loadPromise = pendingLoad;
    return pendingLoad;
  };

  const setUnitSystem = (unitSystem: UnitSystem): Promise<void> => {
    const next: NerdStatsPrefs = { unitSystem };
    if (prefs.unitSystem === unitSystem) {
      return Promise.resolve();
    }
    const prevPrefs = prefs;
    prefs = next;
    prefsRevision++;
    emitNow();
    const run = prefsQueue.then(async () => {
      writingPrefs = true;
      try {
        await store.set(NERD_STATS_PREFS_KEY, next);
      } catch (error: unknown) {
        if (prefs.unitSystem === unitSystem) {
          prefs = prevPrefs;
          prefsRevision++;
          emitNow();
        }
        log.error('could not save stats preferences', error);
        throw error;
      } finally {
        writingPrefs = false;
      }
    });
    prefsQueue = run.catch(() => undefined);
    return run;
  };

  const resetSite = (siteId: string): Promise<void> => {
    pendingBySite.delete(siteId);
    resolvedBySite.delete(siteId);
    return enqueueSiteTask(siteId, async () => {
      pendingBySite.delete(siteId);
      const key = nerdStatsStorageKey(siteId);
      await withSiteWrite(siteId, async () => {
        await store.set(key, EMPTY_SITE_NERD_STATS);
        storedBySite.set(siteId, EMPTY_SITE_NERD_STATS);
        bumpSiteRev(siteId);
        resolvedBySite.delete(siteId);
        return true;
      });
    });
  };

  const resetAll = (): Promise<void> => {
    clearFlushTimer();
    return Promise.all(knownSiteIds().map((id) => resetSite(id))).then(() => undefined);
  };

  return {
    load,
    getSite,
    getAll,
    getPrefs: () => prefs,
    setUnitSystem,
    record,
    flush,
    resetSite,
    resetAll,
    onChange: (listener) => listeners.add(listener),
    dispose() {
      if (disposed) {
        return;
      }
      clearFlushTimer();
      const pendingIds = [...pendingBySite.keys()];
      for (const id of pendingIds) {
        void flushSite(id);
      }
      disposed = true;
      clearStoreWatches();
      listeners.clear();
    },
  };
}
