// Per-site session telemetry recorder: deduplicates seen/hidden posts across
// re-evaluations (including DOM element -> async ID resolution), tracks passive
// scroll mileage & peak velocity with zero layout thrashing, and flushes cleanly
// on hide/pagehide.

import type { HiddenCategory, SiteNerdStatsDelta } from './model';
import type { NerdStatsClient } from './store';
import { resolveDataOwner } from '../saved';
import { isOwnUiElement, OWN_ATTR, OWN_UI_TAG } from '../surface';

const MAX_REMEMBERED_IDS = 2500;
const SCROLL_SAMPLE_MS = 150;
const MAX_SINGLE_SCROLL_DELTA_PX = 5000;
const INITIAL_TOP_FLICK_MAX_PX = 600;
const MIN_VELOCITY_DELTA_PX = 40;
const MIN_VELOCITY_DT_SEC = 0.08;
const MAX_SANE_VELOCITY_PX_PER_SEC = 25_000;
const ACTIVE_WINDOW_MS = 60_000;

const OWN_UI_SELECTOR = `${OWN_UI_TAG}, [${OWN_ATTR}]`;

const CATEGORY_DELTAS: Readonly<Record<HiddenCategory, SiteNerdStatsDelta>> = {
  ad: { adsBlocked: 1 },
  suggested: { suggestedHidden: 1 },
  custom: { customHidden: 1 },
  other: {},
};

export interface NerdStatsRecorder {
  /** Records one encountered item (deduplicated per session across element and optional ID). */
  readonly recordSeen: (itemKey: object | string, itemId?: string | null) => void;
  /** Records one hidden item and its category (deduplicated across element & ID; allows upgrading to `'ad'`). */
  readonly recordHidden: (
    itemKey: object | string,
    category: HiddenCategory,
    itemId?: string | null,
  ) => void;
  /** Records ads stripped before DOM render (e.g. X GraphQL Network Tap). */
  readonly recordPreRenderAds: (count: number) => void;
  /** Attaches passive scroll-mileage & active-time tracking to `doc` until the returned cleanup runs. */
  readonly attachScrollAndActivity: (
    doc: Document,
    onUrlChange?: (listener: () => void) => () => void,
  ) => () => void;
}

export const NOOP_NERD_STATS_RECORDER: NerdStatsRecorder = {
  recordSeen: () => undefined,
  recordHidden: () => undefined,
  recordPreRenderAds: () => undefined,
  attachScrollAndActivity: () => () => undefined,
};

function isNightOwlHour(timestamp: number): boolean {
  const hour = new Date(timestamp).getHours();
  return hour >= 0 && hour < 5;
}

function isOwnUiScrollTarget(target: EventTarget): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return isOwnUiElement(target) || Boolean(target.closest(OWN_UI_SELECTOR));
}

function readScrollOffset(target: EventTarget, doc: Document): number | null {
  if (target === doc || target === doc.documentElement || target === doc.body) {
    const win = doc.defaultView;
    if (win && typeof win.scrollY === 'number') {
      return win.scrollY;
    }
    return doc.scrollingElement?.scrollTop ?? doc.documentElement?.scrollTop ?? 0;
  }
  if (target instanceof Element) {
    return target.scrollTop;
  }
  return null;
}

function addBoundedId(set: Set<string>, id: string): void {
  if (set.size >= MAX_REMEMBERED_IDS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) {
      set.delete(oldest);
    }
  }
  set.add(id);
}

function setBoundedMap<V>(map: Map<string, V>, id: string, value: V): void {
  if (!map.has(id) && map.size >= MAX_REMEMBERED_IDS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    }
  }
  map.set(id, value);
}

/**
 * Creates a session-scoped `NerdStatsRecorder` for `siteId` feeding additive
 * deltas into `client`.
 */
export function createSiteNerdStatsRecorder(
  siteId: string,
  client: Pick<NerdStatsClient, 'record' | 'flush'>,
  nowFn: () => number = Date.now,
): NerdStatsRecorder {
  const seenObjects = new WeakSet<object>();
  const seenIds = new Set<string>();
  const hiddenObjects = new WeakMap<object, HiddenCategory>();
  const hiddenIds = new Map<string, HiddenCategory>();

  let sessionRecorded = false;
  let lastActivityAt: number | null = null;
  let pendingActiveMs = 0;

  const resetActivityClock = (): void => {
    lastActivityAt = null;
    pendingActiveMs = 0;
  };

  const emitDelta = (delta: SiteNerdStatsDelta, doc?: Document): void => {
    const now = delta.now ?? nowFn();
    let sessions: number | undefined;
    if (!sessionRecorded) {
      sessionRecorded = true;
      sessions = 1;
    }

    let activeSeconds = delta.activeSeconds ?? 0;
    const isVisible = !doc || doc.visibilityState !== 'hidden';
    if (isVisible) {
      if (lastActivityAt !== null) {
        const elapsedMs = now - lastActivityAt;
        if (elapsedMs > 0 && elapsedMs <= ACTIVE_WINDOW_MS) {
          pendingActiveMs += elapsedMs;
          if (pendingActiveMs >= 1000) {
            const wholeSeconds = Math.floor(pendingActiveMs / 1000);
            activeSeconds += wholeSeconds;
            pendingActiveMs -= wholeSeconds * 1000;
          }
        } else if (elapsedMs > ACTIVE_WINDOW_MS || elapsedMs < 0) {
          pendingActiveMs = 0;
        }
      }
      lastActivityAt = now;
    }

    client.record(siteId, {
      ...delta,
      ...(sessions ? { sessions } : {}),
      ...(activeSeconds > 0 ? { activeSeconds } : {}),
      now,
    });
  };

  const resolveKeys = (
    itemKey: object | string,
    itemId?: string | null,
  ): { readonly obj: object | null; readonly id: string | null } => {
    if (typeof itemKey === 'string') {
      return { obj: null, id: itemKey };
    }
    return { obj: itemKey, id: itemId && itemId.length > 0 ? itemId : null };
  };

  const markSeen = (itemKey: object | string, itemId?: string | null): boolean => {
    const { obj, id } = resolveKeys(itemKey, itemId);
    const alreadySeen = (obj !== null && seenObjects.has(obj)) || (id !== null && seenIds.has(id));
    if (obj !== null) {
      seenObjects.add(obj);
    }
    if (id !== null) {
      addBoundedId(seenIds, id);
    }
    return !alreadySeen;
  };

  const getHiddenCategory = (
    itemKey: object | string,
    itemId?: string | null,
  ): HiddenCategory | undefined => {
    const { obj, id } = resolveKeys(itemKey, itemId);
    const byObj = obj === null ? undefined : hiddenObjects.get(obj);
    const byId = id === null ? undefined : hiddenIds.get(id);
    if (byObj === 'ad' || byId === 'ad') {
      return 'ad';
    }
    return byObj ?? byId;
  };

  const setHiddenCategory = (
    itemKey: object | string,
    category: HiddenCategory,
    itemId?: string | null,
  ): void => {
    const { obj, id } = resolveKeys(itemKey, itemId);
    if (obj !== null) {
      hiddenObjects.set(obj, category);
    }
    if (id !== null) {
      setBoundedMap(hiddenIds, id, category);
    }
  };

  return {
    recordSeen(itemKey, itemId) {
      if (!markSeen(itemKey, itemId)) {
        return;
      }
      emitDelta({ itemsSeen: 1 });
    },

    recordHidden(itemKey, category, itemId) {
      const prev = getHiddenCategory(itemKey, itemId);
      if (prev === category) {
        // Ensure both element & newly resolved ID stay linked even on duplicate calls.
        setHiddenCategory(itemKey, category, itemId);
        markSeen(itemKey, itemId);
        return;
      }
      if (prev !== undefined) {
        // Allow upgrading an earlier non-ad classification to `'ad'` (e.g. async fiber check)
        // without double-counting total `itemsHidden`.
        if (category === 'ad') {
          setHiddenCategory(itemKey, 'ad', itemId);
          markSeen(itemKey, itemId);
          emitDelta({ adsBlocked: 1 });
        } else {
          setHiddenCategory(itemKey, prev, itemId);
          markSeen(itemKey, itemId);
        }
        return;
      }
      setHiddenCategory(itemKey, category, itemId);
      const now = nowFn();
      emitDelta({
        ...(markSeen(itemKey, itemId) ? { itemsSeen: 1 } : {}),
        itemsHidden: 1,
        ...CATEGORY_DELTAS[category],
        ...(isNightOwlHour(now) ? { nightOwlHidden: 1 } : {}),
        now,
      });
    },

    recordPreRenderAds(count) {
      const n = Math.floor(count);
      if (n <= 0) {
        return;
      }
      const now = nowFn();
      emitDelta({
        itemsSeen: n,
        itemsHidden: n,
        adsBlocked: n,
        ...(isNightOwlHour(now) ? { nightOwlHidden: n } : {}),
        now,
      });
    },

    attachScrollAndActivity(doc, onUrlChange) {
      let lastOffsets = new WeakMap<EventTarget, { offset: number; time: number }>();
      const ownUiCache = new WeakMap<EventTarget, boolean>();
      let pendingTargets = new Set<EventTarget>();
      let sampleTimer: ReturnType<typeof setTimeout> | undefined;

      const seedDocumentBaseline = (): void => {
        const initialDocOffset = readScrollOffset(doc, doc);
        if (initialDocOffset !== null && Number.isFinite(initialDocOffset)) {
          lastOffsets.set(doc, { offset: initialDocOffset, time: nowFn() });
        }
      };
      seedDocumentBaseline();

      const clearSampleTimer = (): void => {
        if (sampleTimer !== undefined) {
          clearTimeout(sampleTimer);
          sampleTimer = undefined;
        }
      };

      const samplePending = (): void => {
        sampleTimer = undefined;
        if (pendingTargets.size === 0) {
          return;
        }
        const targets = pendingTargets;
        pendingTargets = new Set<EventTarget>();
        const now = nowFn();
        let totalDelta = 0;
        let peakSpeed = 0;

        for (const target of targets) {
          const nextOffset = readScrollOffset(target, doc);
          if (nextOffset === null || !Number.isFinite(nextOffset)) {
            continue;
          }
          const prev = lastOffsets.get(target);
          lastOffsets.set(target, { offset: nextOffset, time: now });
          if (!prev) {
            continue;
          }
          const absDelta = Math.abs(nextOffset - prev.offset);
          if (absDelta < 2 || absDelta > MAX_SINGLE_SCROLL_DELTA_PX) {
            continue;
          }
          totalDelta += absDelta;
          const dtSec = (now - prev.time) / 1000;
          if (absDelta >= MIN_VELOCITY_DELTA_PX && dtSec >= MIN_VELOCITY_DT_SEC) {
            const speed = Math.round(absDelta / dtSec);
            if (speed <= MAX_SANE_VELOCITY_PX_PER_SEC && speed > peakSpeed) {
              peakSpeed = speed;
            }
          }
        }

        if (totalDelta > 0 || peakSpeed > 0) {
          emitDelta(
            {
              ...(totalDelta > 0 ? { scrollPixels: Math.round(totalDelta) } : {}),
              ...(peakSpeed > 0 ? { peakScrollSpeedPxPerSec: peakSpeed } : {}),
              now,
            },
            doc,
          );
        }
      };

      const flushPendingSample = (): void => {
        if (sampleTimer !== undefined) {
          clearSampleTimer();
          samplePending();
        }
      };

      const flushSession = (): void => {
        flushPendingSample();
        resetActivityClock();
        void client.flush(siteId);
      };

      const onScroll = (event: Event): void => {
        const target = event.target;
        if (!target || pendingTargets.has(target)) {
          return;
        }
        let ownUi = ownUiCache.get(target);
        if (ownUi === undefined) {
          ownUi = isOwnUiScrollTarget(target);
          ownUiCache.set(target, ownUi);
        }
        if (ownUi) {
          return;
        }
        if (!lastOffsets.has(target)) {
          const initial = readScrollOffset(target, doc);
          if (initial !== null && Number.isFinite(initial)) {
            // Count a small initial flick from top while avoiding fake mileage on mid-page attach.
            const seed = initial > 0 && initial <= INITIAL_TOP_FLICK_MAX_PX ? 0 : initial;
            lastOffsets.set(target, { offset: seed, time: nowFn() - SCROLL_SAMPLE_MS });
          }
        }
        pendingTargets.add(target);
        if (sampleTimer === undefined) {
          sampleTimer = setTimeout(samplePending, SCROLL_SAMPLE_MS);
        }
      };

      const onVisibilityChange = (): void => {
        if (doc.visibilityState === 'hidden') {
          flushSession();
        }
      };

      doc.addEventListener('scroll', onScroll, { passive: true, capture: true });
      doc.addEventListener('visibilitychange', onVisibilityChange);
      const win = doc.defaultView;
      win?.addEventListener('pagehide', flushSession);

      const stopUrl = onUrlChange?.(() => {
        clearSampleTimer();
        lastOffsets = new WeakMap<EventTarget, { offset: number; time: number }>();
        pendingTargets.clear();
        seedDocumentBaseline();
      });

      return () => {
        flushPendingSample();
        resetActivityClock();
        doc.removeEventListener('scroll', onScroll, { capture: true });
        doc.removeEventListener('visibilitychange', onVisibilityChange);
        win?.removeEventListener('pagehide', flushSession);
        stopUrl?.();
      };
    },
  };
}

const recordersByData = new WeakMap<object, NerdStatsRecorder>();

/** Associates a site's `SavedData` owner with its `NerdStatsRecorder`. */
export function registerNerdStatsRecorder(data: object, recorder: NerdStatsRecorder): void {
  recordersByData.set(resolveDataOwner(data), recorder);
}

/** Resolves the `NerdStatsRecorder` for `data` (or a zero-cost no-op in isolated tests). */
export function getNerdStatsRecorder(data: object): NerdStatsRecorder {
  return recordersByData.get(resolveDataOwner(data)) ?? NOOP_NERD_STATS_RECORDER;
}
