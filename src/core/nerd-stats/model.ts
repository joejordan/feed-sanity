// Pure data model, validation, aggregation, and kitschy telemetry calculators
// for Feed Sanity's "Stats for Nerds" dashboard. Keep DOM-free so unit tests
// and Node build tooling can import this directly.

import { SITE_DISPLAY_NAME_BY_ID, SITE_MANIFEST } from '../../sites/manifest';
import { isRecord } from '../storage';

export type UnitSystem = 'imperial' | 'metric';
export type HiddenCategory = 'ad' | 'suggested' | 'custom' | 'other';
export type AchievementTier = 'bronze' | 'silver' | 'gold' | 'mythic';

export interface DailyBucket {
  readonly hidden: number;
  readonly ads: number;
  readonly seen: number;
}

export interface SiteNerdStats {
  readonly itemsSeen: number;
  readonly itemsHidden: number;
  readonly adsBlocked: number;
  readonly suggestedHidden: number;
  readonly customHidden: number;
  readonly scrollPixels: number;
  readonly peakScrollSpeedPxPerSec: number;
  readonly nightOwlHidden: number;
  readonly activeSeconds: number;
  readonly sessions: number;
  readonly firstSeenAt: number | null;
  readonly lastActiveAt: number | null;
  readonly daily: Readonly<Record<string, DailyBucket>>;
}

export interface SiteNerdStatsDelta {
  readonly itemsSeen?: number;
  readonly itemsHidden?: number;
  readonly adsBlocked?: number;
  readonly suggestedHidden?: number;
  readonly customHidden?: number;
  readonly scrollPixels?: number;
  readonly peakScrollSpeedPxPerSec?: number;
  readonly nightOwlHidden?: number;
  readonly activeSeconds?: number;
  readonly sessions?: number;
  readonly now?: number;
}

export interface NerdStatsPrefs {
  readonly unitSystem: UnitSystem;
}

export const NERD_STATS_PREFS_KEY = 'v2/nerd-stats/prefs';
export const MAX_DAILY_BUCKETS = 14;

/** Atomic per-site storage key (`v2/nerd-stats/<siteId>`) avoiding cross-site write contention. */
export function nerdStatsStorageKey(siteId: string): string {
  return `v2/nerd-stats/${siteId}`;
}

export const ALL_NERD_STATS_SITE_IDS: readonly string[] = SITE_MANIFEST.map((site) => site.id);

export const EMPTY_SITE_NERD_STATS: SiteNerdStats = {
  itemsSeen: 0,
  itemsHidden: 0,
  adsBlocked: 0,
  suggestedHidden: 0,
  customHidden: 0,
  scrollPixels: 0,
  peakScrollSpeedPxPerSec: 0,
  nightOwlHidden: 0,
  activeSeconds: 0,
  sessions: 0,
  firstSeenAt: null,
  lastActiveAt: null,
  daily: {},
};

export const DEFAULT_NERD_STATS_PREFS: NerdStatsPrefs = {
  unitSystem: 'imperial',
};

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SAFE_COUNT = 1_000_000_000_000;
const MS_PER_DAY = 86_400_000;

function readNonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(Math.round(value), MAX_SAFE_COUNT);
}

function readTimestamp(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.round(value);
}

function hasBucketActivity(bucket: DailyBucket | undefined): boolean {
  return Boolean(bucket && (bucket.hidden > 0 || bucket.ads > 0 || bucket.seen > 0));
}

function addDailyBucket(
  target: Record<string, DailyBucket>,
  dayKey: string,
  add: DailyBucket,
): void {
  const prev = target[dayKey];
  target[dayKey] = prev
    ? {
        hidden: prev.hidden + add.hidden,
        ads: prev.ads + add.ads,
        seen: prev.seen + add.seen,
      }
    : add;
}

function pruneDailyBuckets(
  daily: Readonly<Record<string, DailyBucket>>,
): Record<string, DailyBucket> {
  const validKeys = Object.keys(daily)
    .filter((key) => DATE_KEY_RE.test(key) && hasBucketActivity(daily[key]))
    .sort();
  const keptKeys =
    validKeys.length > MAX_DAILY_BUCKETS
      ? validKeys.slice(validKeys.length - MAX_DAILY_BUCKETS)
      : validKeys;
  const out: Record<string, DailyBucket> = {};
  for (const key of keptKeys) {
    const bucket = daily[key];
    if (bucket) {
      out[key] = bucket;
    }
  }
  return out;
}

/** True when `stats` contains any recorded browsing or filtering activity. */
export function hasSiteNerdStats(stats: SiteNerdStats): boolean {
  return (
    stats.itemsSeen > 0 || stats.itemsHidden > 0 || stats.scrollPixels > 0 || stats.sessions > 0
  );
}

/** Count of hidden items not attributed to ads, suggested posts, or custom rules. */
export function countOtherHidden(stats: SiteNerdStats): number {
  return Math.max(
    0,
    stats.itemsHidden - (stats.adsBlocked + stats.suggestedHidden + stats.customHidden),
  );
}

/** Validates raw stored data for one site into a clean `SiteNerdStats`. */
export function readSiteNerdStats(raw: unknown): SiteNerdStats {
  if (!isRecord(raw)) {
    return EMPTY_SITE_NERD_STATS;
  }
  const rawDaily = isRecord(raw.daily) ? raw.daily : {};
  const daily: Record<string, DailyBucket> = {};
  for (const [key, entry] of Object.entries(rawDaily)) {
    if (!isRecord(entry)) {
      continue;
    }
    daily[key] = {
      hidden: readNonNegativeInt(entry.hidden),
      ads: readNonNegativeInt(entry.ads),
      seen: readNonNegativeInt(entry.seen),
    };
  }

  return {
    itemsSeen: readNonNegativeInt(raw.itemsSeen),
    itemsHidden: readNonNegativeInt(raw.itemsHidden),
    adsBlocked: readNonNegativeInt(raw.adsBlocked),
    suggestedHidden: readNonNegativeInt(raw.suggestedHidden),
    customHidden: readNonNegativeInt(raw.customHidden),
    scrollPixels: readNonNegativeInt(raw.scrollPixels),
    peakScrollSpeedPxPerSec: readNonNegativeInt(raw.peakScrollSpeedPxPerSec),
    nightOwlHidden: readNonNegativeInt(raw.nightOwlHidden),
    activeSeconds: readNonNegativeInt(raw.activeSeconds),
    sessions: readNonNegativeInt(raw.sessions),
    firstSeenAt: readTimestamp(raw.firstSeenAt),
    lastActiveAt: readTimestamp(raw.lastActiveAt),
    daily: pruneDailyBuckets(daily),
  };
}

/** Validates stored `NerdStatsPrefs`. */
export function readNerdStatsPrefs(raw: unknown): NerdStatsPrefs {
  if (!isRecord(raw)) {
    return DEFAULT_NERD_STATS_PREFS;
  }
  return {
    unitSystem: raw.unitSystem === 'metric' ? 'metric' : 'imperial',
  };
}

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function dateAtDayOffset(anchorNoonMs: number, offsetDays: number): Date {
  return new Date(anchorNoonMs - offsetDays * MS_PER_DAY);
}

function noonAnchorMs(timestamp: number): number {
  const base = new Date(timestamp);
  base.setHours(12, 0, 0, 0);
  return base.getTime();
}

/** Formats a local calendar date (`YYYY-MM-DD`) for daily telemetry buckets. */
export function localDateKey(timestamp: number = Date.now()): string {
  return formatLocalDate(new Date(timestamp));
}

/** True when `delta` carries at least one non-zero counter change. */
export function hasNerdStatsDelta(delta: SiteNerdStatsDelta): boolean {
  return (
    (delta.itemsSeen ?? 0) > 0 ||
    (delta.itemsHidden ?? 0) > 0 ||
    (delta.adsBlocked ?? 0) > 0 ||
    (delta.suggestedHidden ?? 0) > 0 ||
    (delta.customHidden ?? 0) > 0 ||
    (delta.scrollPixels ?? 0) > 0 ||
    (delta.peakScrollSpeedPxPerSec ?? 0) > 0 ||
    (delta.nightOwlHidden ?? 0) > 0 ||
    (delta.activeSeconds ?? 0) > 0 ||
    (delta.sessions ?? 0) > 0
  );
}

/** Combines two pending deltas additively before flushing to storage. */
export function mergeNerdStatsDeltas(
  a: SiteNerdStatsDelta,
  b: SiteNerdStatsDelta,
): SiteNerdStatsDelta {
  const peak = Math.max(a.peakScrollSpeedPxPerSec ?? 0, b.peakScrollSpeedPxPerSec ?? 0);
  const now = b.now ?? a.now;
  return {
    itemsSeen: (a.itemsSeen ?? 0) + (b.itemsSeen ?? 0),
    itemsHidden: (a.itemsHidden ?? 0) + (b.itemsHidden ?? 0),
    adsBlocked: (a.adsBlocked ?? 0) + (b.adsBlocked ?? 0),
    suggestedHidden: (a.suggestedHidden ?? 0) + (b.suggestedHidden ?? 0),
    customHidden: (a.customHidden ?? 0) + (b.customHidden ?? 0),
    scrollPixels: (a.scrollPixels ?? 0) + (b.scrollPixels ?? 0),
    peakScrollSpeedPxPerSec: peak,
    nightOwlHidden: (a.nightOwlHidden ?? 0) + (b.nightOwlHidden ?? 0),
    activeSeconds: (a.activeSeconds ?? 0) + (b.activeSeconds ?? 0),
    sessions: (a.sessions ?? 0) + (b.sessions ?? 0),
    ...(now === undefined ? {} : { now }),
  };
}

/** Applies an additive `delta` onto `current`, preserving multi-tab concurrency safety. */
export function applySiteNerdStatsDelta(
  current: SiteNerdStats,
  delta: SiteNerdStatsDelta,
): SiteNerdStats {
  if (!hasNerdStatsDelta(delta)) {
    return current;
  }
  const now = delta.now ?? Date.now();
  const seenAdd = readNonNegativeInt(delta.itemsSeen);
  const hiddenAdd = readNonNegativeInt(delta.itemsHidden);
  const adsAdd = readNonNegativeInt(delta.adsBlocked);
  const suggestedAdd = readNonNegativeInt(delta.suggestedHidden);
  const customAdd = readNonNegativeInt(delta.customHidden);
  const scrollAdd = readNonNegativeInt(delta.scrollPixels);
  const peakCandidate = readNonNegativeInt(delta.peakScrollSpeedPxPerSec);
  const nightOwlAdd = readNonNegativeInt(delta.nightOwlHidden);
  const activeAdd = readNonNegativeInt(delta.activeSeconds);
  const sessionsAdd = readNonNegativeInt(delta.sessions);

  let nextDaily = current.daily;
  if (hiddenAdd > 0 || adsAdd > 0 || seenAdd > 0) {
    const dayKey = localDateKey(now);
    const updated: Record<string, DailyBucket> = { ...current.daily };
    addDailyBucket(updated, dayKey, { hidden: hiddenAdd, ads: adsAdd, seen: seenAdd });
    // Avoid sorting/pruning when updating a day bucket that is already present.
    nextDaily = Object.hasOwn(current.daily, dayKey) ? updated : pruneDailyBuckets(updated);
  }

  return {
    itemsSeen: current.itemsSeen + seenAdd,
    itemsHidden: current.itemsHidden + hiddenAdd,
    adsBlocked: current.adsBlocked + adsAdd,
    suggestedHidden: current.suggestedHidden + suggestedAdd,
    customHidden: current.customHidden + customAdd,
    scrollPixels: current.scrollPixels + scrollAdd,
    peakScrollSpeedPxPerSec: Math.max(current.peakScrollSpeedPxPerSec, peakCandidate),
    nightOwlHidden: current.nightOwlHidden + nightOwlAdd,
    activeSeconds: current.activeSeconds + activeAdd,
    sessions: current.sessions + sessionsAdd,
    firstSeenAt: current.firstSeenAt === null ? now : Math.min(current.firstSeenAt, now),
    lastActiveAt: current.lastActiveAt === null ? now : Math.max(current.lastActiveAt, now),
    daily: nextDaily,
  };
}

/** Sums per-site telemetry across all platforms into one unified rollup. */
export function aggregateNerdStats(bySite: Readonly<Record<string, SiteNerdStats>>): SiteNerdStats {
  let itemsSeen = 0;
  let itemsHidden = 0;
  let adsBlocked = 0;
  let suggestedHidden = 0;
  let customHidden = 0;
  let scrollPixels = 0;
  let peakScrollSpeedPxPerSec = 0;
  let nightOwlHidden = 0;
  let activeSeconds = 0;
  let sessions = 0;
  let firstSeenAt: number | null = null;
  let lastActiveAt: number | null = null;
  const mergedDaily: Record<string, DailyBucket> = {};

  for (const stats of Object.values(bySite)) {
    itemsSeen += stats.itemsSeen;
    itemsHidden += stats.itemsHidden;
    adsBlocked += stats.adsBlocked;
    suggestedHidden += stats.suggestedHidden;
    customHidden += stats.customHidden;
    scrollPixels += stats.scrollPixels;
    peakScrollSpeedPxPerSec = Math.max(peakScrollSpeedPxPerSec, stats.peakScrollSpeedPxPerSec);
    nightOwlHidden += stats.nightOwlHidden;
    activeSeconds += stats.activeSeconds;
    sessions += stats.sessions;
    if (stats.firstSeenAt !== null) {
      firstSeenAt =
        firstSeenAt === null ? stats.firstSeenAt : Math.min(firstSeenAt, stats.firstSeenAt);
    }
    if (stats.lastActiveAt !== null) {
      lastActiveAt =
        lastActiveAt === null ? stats.lastActiveAt : Math.max(lastActiveAt, stats.lastActiveAt);
    }
    for (const [dayKey, bucket] of Object.entries(stats.daily)) {
      addDailyBucket(mergedDaily, dayKey, bucket);
    }
  }

  return {
    itemsSeen,
    itemsHidden,
    adsBlocked,
    suggestedHidden,
    customHidden,
    scrollPixels,
    peakScrollSpeedPxPerSec,
    nightOwlHidden,
    activeSeconds,
    sessions,
    firstSeenAt,
    lastActiveAt,
    daily: pruneDailyBuckets(mergedDaily),
  };
}

// ---------------------------------------------------------------------------
// Distance, Speed, Purity & Absurd Unit Math
// ---------------------------------------------------------------------------

/** CSS reference pixel density (96 CSS px = 1 inch = 0.0254 m). */
export const CSS_PX_PER_INCH = 96;
export const METERS_PER_PIXEL = 0.0254 / CSS_PX_PER_INCH;
export const METERS_PER_FOOT = 0.3048;
export const METERS_PER_MILE = 1609.344;
export const METERS_PER_MARATHON = 42_195;

export function pixelsToMeters(pixels: number): number {
  return Math.max(0, pixels) * METERS_PER_PIXEL;
}

export function pixelsToMiles(pixels: number): number {
  return pixelsToMeters(pixels) / METERS_PER_MILE;
}

/** Formats a duration in seconds into `s`, `m s`, `min`, or `h m` without rounding to `60m`. */
export function formatDuration(
  seconds: number,
  options: { readonly showSecondsUnderMinutes?: number } = {},
): string {
  const totalSec = Math.max(0, Math.round(seconds));
  if (totalSec < 60) {
    return `${totalSec}s`;
  }
  const totalMins = Math.floor(totalSec / 60);
  if (totalMins < 60) {
    const remSec = totalSec % 60;
    if (
      options.showSecondsUnderMinutes !== undefined &&
      totalMins < options.showSecondsUnderMinutes &&
      remSec > 0
    ) {
      return `${totalMins}m ${remSec}s`;
    }
    return `${totalMins} min`;
  }
  const hours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

/** Compact counter for sidebar pills (e.g. `42`, `1.4k`, `2.1M`). */
export function formatCompactCount(count: number): string {
  const n = Math.max(0, Math.round(count));
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (n >= 10_000) {
    return `${Math.round(n / 1000)}k`;
  }
  if (n >= 1000) {
    return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(n);
}

/** Formats a scroll distance in CSS pixels into human-friendly Imperial or Metric units. */
export function formatScrollDistance(pixels: number, unit: UnitSystem): string {
  const meters = pixelsToMeters(pixels);
  if (unit === 'metric') {
    const cm = Math.round(meters * 100);
    if (cm < 100) {
      return `${cm} cm`;
    }
    if (meters < 9.95) {
      return `${meters.toFixed(1)} m`;
    }
    const roundedMeters = Math.round(meters);
    if (roundedMeters < 1000) {
      return `${roundedMeters.toLocaleString()} m`;
    }
    const km = meters / 1000;
    if (km < 9.995) {
      return `${km.toFixed(2)} km`;
    }
    if (km < 99.95) {
      return `${km.toFixed(1)} km`;
    }
    return `${Math.round(km).toLocaleString()} km`;
  }
  const inches = Math.max(0, pixels) / CSS_PX_PER_INCH;
  const roundedInches = Math.round(inches);
  if (roundedInches < 12) {
    return `${roundedInches} in`;
  }
  const feet = meters / METERS_PER_FOOT;
  if (feet < 528) {
    // Under 0.1 mile, show feet for crisp immediate feedback.
    return `${feet < 19.95 ? feet.toFixed(1) : Math.round(feet).toLocaleString()} ft`;
  }
  const miles = meters / METERS_PER_MILE;
  if (miles < 9.995) {
    return `${miles.toFixed(2)} mi`;
  }
  if (miles < 99.95) {
    return `${miles.toFixed(1)} mi`;
  }
  return `${Math.round(miles).toLocaleString()} mi`;
}

export type AbsurdUnitId =
  | 'bananas'
  | 'raccoons'
  | 'cvs_receipts'
  | 'giraffes'
  | 'blue_whales'
  | 'football_fields'
  | 'titanics'
  | 'eiffel_towers'
  | 'everests'
  | 'moon_trips';

export interface AbsurdUnitSpec {
  readonly id: AbsurdUnitId;
  readonly glyph: string;
  readonly label: string;
  readonly singular: string;
  readonly plural: string;
  readonly meters: number;
  readonly quip: string;
}

export const ABSURD_UNITS: readonly AbsurdUnitSpec[] = [
  {
    id: 'bananas',
    glyph: '🍌',
    label: 'Bananas',
    singular: 'banana',
    plural: 'bananas',
    meters: 0.1778,
    quip: 'Official internet unit of scale (7 in each).',
  },
  {
    id: 'raccoons',
    glyph: '🦝',
    label: 'Raccoons',
    singular: 'raccoon',
    plural: 'raccoons',
    meters: 0.75,
    quip: 'Suburban trash pandas lined up nose-to-tail.',
  },
  {
    id: 'cvs_receipts',
    glyph: '🧾',
    label: 'CVS Receipts',
    singular: 'CVS receipt',
    plural: 'CVS receipts',
    meters: 1.3716,
    quip: 'Assuming you only bought one pack of gum.',
  },
  {
    id: 'giraffes',
    glyph: '🦒',
    label: 'Giraffes',
    singular: 'giraffe',
    plural: 'giraffes',
    meters: 5.5,
    quip: 'Stacked vertically in a very precarious tower.',
  },
  {
    id: 'blue_whales',
    glyph: '🐋',
    label: 'Blue Whales',
    singular: 'blue whale',
    plural: 'blue whales',
    meters: 25,
    quip: 'Largest animal on Earth, now a scroll unit.',
  },
  {
    id: 'football_fields',
    glyph: '🏈',
    label: 'Football Fields',
    singular: 'football field',
    plural: 'football fields',
    meters: 91.44,
    quip: 'Touchdown-to-touchdown (excluding end zones).',
  },
  {
    id: 'titanics',
    glyph: '🚢',
    label: 'Titanics',
    singular: 'Titanic',
    plural: 'Titanics',
    meters: 269.1,
    quip: 'RMS Titanic bow-to-stern (iceberg sold separately).',
  },
  {
    id: 'eiffel_towers',
    glyph: '🗼',
    label: 'Eiffel Towers',
    singular: 'Eiffel Tower',
    plural: 'Eiffel Towers',
    meters: 330,
    quip: 'Including the broadcast antenna on top.',
  },
  {
    id: 'everests',
    glyph: '🏔️',
    label: 'Mount Everests',
    singular: 'Mount Everest',
    plural: 'Mount Everests',
    meters: 8848.86,
    quip: 'Base camp to summit, purely via scroll wheel.',
  },
  {
    id: 'moon_trips',
    glyph: '🌕',
    label: 'Trips to the Moon',
    singular: 'trip to the Moon',
    plural: 'trips to the Moon',
    meters: 384_400_000,
    quip: 'Average Earth-to-Moon orbital distance.',
  },
];

const ABSURD_UNIT_BY_ID: ReadonlyMap<AbsurdUnitId, AbsurdUnitSpec> = new Map(
  ABSURD_UNITS.map((unit) => [unit.id, unit]),
);

const BANANA_METERS = ABSURD_UNIT_BY_ID.get('bananas')!.meters;
const TITANIC_METERS = ABSURD_UNIT_BY_ID.get('titanics')!.meters;
const EVEREST_METERS = ABSURD_UNIT_BY_ID.get('everests')!.meters;

export interface AbsurdLengthReading {
  readonly unit: AbsurdUnitSpec;
  readonly count: number;
  readonly formatted: string;
}

export function formatAbsurdLength(
  pixels: number,
  unitId: AbsurdUnitId = 'bananas',
): AbsurdLengthReading {
  const unit = ABSURD_UNIT_BY_ID.get(unitId) ?? ABSURD_UNITS[0]!;
  const meters = pixelsToMeters(pixels);
  const count = meters / unit.meters;
  if (count === 0) {
    return { unit, count: 0, formatted: `0 ${unit.plural}` };
  }
  if (unit.id === 'moon_trips') {
    const pct = count * 100;
    const formattedPct = pct < 0.0001 ? `${pct.toExponential(1)}%` : `${pct.toFixed(4)}%`;
    return { unit, count, formatted: `${formattedPct} of a ${unit.singular}` };
  }
  let formattedCount: string;
  if (count < 0.01) {
    formattedCount = count.toFixed(4);
  } else if (count < 1) {
    formattedCount = count.toFixed(2);
  } else if (count < 100) {
    formattedCount = count.toFixed(1);
  } else {
    formattedCount = Math.round(count).toLocaleString();
  }
  const noun = formattedCount === '1' || formattedCount === '1.0' ? unit.singular : unit.plural;
  return {
    unit,
    count,
    formatted: `${formattedCount} ${noun}`,
  };
}

// ---------------------------------------------------------------------------
// RPG Levels, XP Curve & Rank Titles
// ---------------------------------------------------------------------------

export interface NerdRankSpec {
  readonly title: string;
  readonly glyph: string;
  readonly minLevel: number;
  readonly tagline: string;
}

const LEVEL_XP_BASE = 250;
const LEVEL_XP_EXPONENT = 2.15;

/** Total cumulative XP required to reach `level` (1-indexed; LVL 1 starts at 0 XP). */
export function xpForLevel(level: number): number {
  const clamped = Math.max(1, Math.floor(level));
  if (clamped <= 1) {
    return 0;
  }
  return Math.round(LEVEL_XP_BASE * (clamped - 1) ** LEVEL_XP_EXPONENT);
}

/** Resolves the unbounded numeric level for `xp` (`>= 1`). */
export function levelFromXp(xp: number): number {
  const cleanXp = Math.max(0, Math.floor(xp));
  if (cleanXp < xpForLevel(2)) {
    return 1;
  }
  let level = Math.max(1, Math.floor((cleanXp / LEVEL_XP_BASE) ** (1 / LEVEL_XP_EXPONENT)) + 1);
  while (xpForLevel(level + 1) <= cleanXp) {
    level++;
  }
  while (level > 1 && xpForLevel(level) > cleanXp) {
    level--;
  }
  return level;
}

export const NERD_RANKS: readonly NerdRankSpec[] = [
  {
    title: 'Lab Intern',
    glyph: '🧪',
    minLevel: 1,
    tagline: 'Fresh lab coat. Calibrating the baseline noise floor.',
  },
  {
    title: 'Field Technician',
    glyph: '📋',
    minLevel: 3,
    tagline: 'Tagging sponsored static and logging clean readings.',
  },
  {
    title: 'Filter Engineer',
    glyph: '🔧',
    minLevel: 6,
    tagline: 'Tuning the noise gates so only real posts get through.',
  },
  {
    title: 'Signal Analyst',
    glyph: '🎛️',
    minLevel: 10,
    tagline: 'Separating human signal from algorithmic carrier waves.',
  },
  {
    title: 'Senior Noise Specialist',
    glyph: '📡',
    minLevel: 15,
    tagline: 'Running multi-feed interference suppression at scale.',
  },
  {
    title: 'Lead Feed Physicist',
    glyph: '🔬',
    minLevel: 22,
    tagline: 'Bending recommendation engines to the laws of thermodynamics.',
  },
  {
    title: 'Chief Sanity Officer',
    glyph: '🏛️',
    minLevel: 32,
    tagline: 'Executive clearance. Zero ad leakage tolerated on your watch.',
  },
  {
    title: 'Director of Signal Purity',
    glyph: '🛰️',
    minLevel: 45,
    tagline: 'Commanding orbital ad-shields across every open tab.',
  },
  {
    title: 'Sanity Laureate',
    glyph: '🏅',
    minLevel: 65,
    tagline: 'Nobel-grade ad suppression. Algorithms cite your work in fear.',
  },
  {
    title: 'Supreme Architect of Silence',
    glyph: '🌌',
    minLevel: 90,
    tagline: 'Absolute quiet across every timeline. The lab reports to you now.',
  },
];

export interface NerdRankProgress {
  readonly level: number;
  readonly current: NerdRankSpec;
  readonly nextRank: NerdRankSpec | null;
  readonly xp: number;
  /** XP earned inside the current level. */
  readonly xpIntoLevel: number;
  /** Total XP span needed to go from `level` to `level + 1`. */
  readonly levelXpSpan: number;
  /** Progress (0..1) toward `level + 1`. */
  readonly progress: number;
  /** Remaining XP needed to reach `level + 1`. */
  readonly xpToNextLevel: number;
}

export function computeNerdRank(stats: SiteNerdStats): NerdRankProgress {
  const scrollMeters = pixelsToMeters(stats.scrollPixels);
  const xp = Math.round(
    stats.itemsHidden * 10 + stats.adsBlocked * 5 + scrollMeters * 2 + stats.itemsSeen * 0.5,
  );
  const level = levelFromXp(xp);
  const floorXp = xpForLevel(level);
  const nextLevelXp = xpForLevel(level + 1);
  const levelXpSpan = Math.max(1, nextLevelXp - floorXp);
  const xpIntoLevel = Math.max(0, xp - floorXp);
  const progress = Math.max(0, Math.min(1, xpIntoLevel / levelXpSpan));

  let rankIdx = 0;
  for (let i = 0; i < NERD_RANKS.length; i++) {
    if (level >= NERD_RANKS[i]!.minLevel) {
      rankIdx = i;
    }
  }

  return {
    level,
    current: NERD_RANKS[rankIdx]!,
    nextRank: NERD_RANKS[rankIdx + 1] ?? null,
    xp,
    xpIntoLevel,
    levelXpSpan,
    progress,
    xpToNextLevel: Math.max(0, nextLevelXp - xp),
  };
}

// ---------------------------------------------------------------------------
// Signal-to-Noise Purity, Ad Density, Velocity, Calories
// ---------------------------------------------------------------------------

export interface FeedPurityReading {
  readonly junkPercent: number;
  readonly signalPercent: number;
  readonly rating: string;
  readonly ratioNote: string;
  readonly adDensityNote: string;
  readonly tone: 'neutral' | 'success' | 'warning' | 'accent';
}

export function computeFeedPurity(stats: SiteNerdStats): FeedPurityReading {
  const denominator = Math.max(stats.itemsSeen, stats.itemsHidden);
  if (denominator === 0) {
    return {
      junkPercent: 0,
      signalPercent: 100,
      rating: 'Calibrating sensors',
      ratioNote: 'Scroll a feed to sample purity',
      adDensityNote: 'Across active feeds',
      tone: 'neutral',
    };
  }
  const junkPercent = Math.min(100, (stats.itemsHidden / denominator) * 100);
  const signalPercent = Math.max(0, 100 - junkPercent);

  let ratioNote: string;
  if (stats.itemsHidden === 0) {
    ratioNote = '0 junk dodged so far';
  } else {
    const oneInJunk = Math.max(1, Math.round(denominator / stats.itemsHidden));
    ratioNote = oneInJunk === 1 ? 'Nearly every post was junk' : `1 in ${oneInJunk} posts was junk`;
  }

  let adDensityNote: string;
  if (stats.adsBlocked === 0) {
    adDensityNote = 'No ads spotted yet';
  } else {
    const oneInAd = Math.max(
      1,
      Math.round(Math.max(denominator, stats.adsBlocked) / stats.adsBlocked),
    );
    adDensityNote =
      oneInAd === 1 ? 'Wall-to-wall sponsored ads' : `1 in ${oneInAd} posts was an ad`;
  }

  if (junkPercent < 8) {
    return {
      junkPercent,
      signalPercent,
      rating: 'Pristine Alpine Air',
      ratioNote,
      adDensityNote,
      tone: 'success',
    };
  }
  if (junkPercent < 20) {
    return {
      junkPercent,
      signalPercent,
      rating: 'Mildly Sponsored',
      ratioNote,
      adDensityNote,
      tone: 'accent',
    };
  }
  if (junkPercent < 38) {
    return {
      junkPercent,
      signalPercent,
      rating: 'Heavy Ad Smog',
      ratioNote,
      adDensityNote,
      tone: 'warning',
    };
  }
  return {
    junkPercent,
    signalPercent,
    rating: 'Biohazard Timeline',
    ratioNote,
    adDensityNote,
    tone: 'warning',
  };
}

export const SCROLL_VELOCITY_TIER_COUNT = 5;

export interface VelocityReading {
  readonly formatted: string;
  readonly tier: string;
  /** 0 when parked; 1..`SCROLL_VELOCITY_TIER_COUNT` across ascending active speed classes. */
  readonly tierLevel: number;
}

export function computeScrollVelocity(peakPxPerSec: number, unit: UnitSystem): VelocityReading {
  if (peakPxPerSec <= 0) {
    return { formatted: unit === 'metric' ? '0.0 km/h' : '0.0 mph', tier: 'Parked', tierLevel: 0 };
  }
  const metersPerSec = pixelsToMeters(peakPxPerSec);
  const mph = (metersPerSec * 3600) / METERS_PER_MILE;
  const kmh = metersPerSec * 3.6;
  const formatted = unit === 'metric' ? `${kmh.toFixed(1)} km/h` : `${mph.toFixed(1)} mph`;

  let tier: string;
  let tierLevel: number;
  if (mph < 0.8) {
    tier = 'Gentle Scroll';
    tierLevel = 1;
  } else if (mph < 2) {
    tier = 'Brisk Browse';
    tierLevel = 2;
  } else if (mph < 4.5) {
    tier = 'Caffeine Flick';
    tierLevel = 3;
  } else if (mph < 8) {
    tier = 'Free-Spin Wheel';
    tierLevel = 4;
  } else {
    tier = 'Ludicrous Scroll';
    tierLevel = 5;
  }
  return { formatted, tier, tierLevel };
}

/** Standard desktop mouse wheel detent (~100 CSS px per notch, 24 notches per full revolution). */
const PX_PER_WHEEL_NOTCH = 100;
const NOTCHES_PER_REVOLUTION = 24;

export interface WheelSpinReading {
  readonly notches: number;
  readonly revolutions: number;
  /** Fractional progress `[0, 1)` through the current wheel revolution. */
  readonly turnFraction: number;
  readonly formatted: string;
  readonly note: string;
}

export function computeWheelSpins(scrollPixels: number): WheelSpinReading {
  const cleanPx = Math.max(0, scrollPixels);
  const notches = Math.round(cleanPx / PX_PER_WHEEL_NOTCH);
  const revolutions = cleanPx / (PX_PER_WHEEL_NOTCH * NOTCHES_PER_REVOLUTION);
  const turnFraction = revolutions % 1;
  if (notches === 0) {
    return {
      notches: 0,
      revolutions: 0,
      turnFraction: 0,
      formatted: '0 revs',
      note: '24 clicks per full wheel spin',
    };
  }
  let formatted: string;
  if (revolutions < 1) {
    formatted = `${notches} ${notches === 1 ? 'click' : 'clicks'}`;
  } else if (revolutions < 10) {
    formatted = `${revolutions.toFixed(1)} revs`;
  } else {
    formatted = `${Math.round(revolutions).toLocaleString()} revs`;
  }
  return {
    notches,
    revolutions,
    turnFraction,
    formatted,
    note: `${notches.toLocaleString()} wheel clicks (~100 px)`,
  };
}

export interface AdSpacingReading {
  readonly formatted: string;
  readonly note: string;
  /** Normalized cleanliness gauge fill `[0, 1]` (higher = farther between ads). */
  readonly fill: number;
  readonly tone: 'neutral' | 'success' | 'warning' | 'error';
}

/** Average scroll distance travelled between blocked ads — a desktop feed-economy gauge. */
export function computeAdSpacing(
  scrollPixels: number,
  adsBlocked: number,
  unit: UnitSystem,
): AdSpacingReading {
  if (scrollPixels <= 0 && adsBlocked <= 0) {
    return {
      formatted: '—',
      note: 'Scroll a feed to measure',
      fill: 0,
      tone: 'neutral',
    };
  }
  if (adsBlocked <= 0) {
    return {
      formatted: 'Ad-free',
      note: 'Zero sponsored posts spotted',
      fill: 1,
      tone: 'success',
    };
  }
  if (scrollPixels <= 0) {
    return {
      formatted: `${formatScrollDistance(0, unit)} / ad`,
      note: 'Ads caught before scrolling',
      fill: 0.08,
      tone: 'warning',
    };
  }
  const pxPerAd = scrollPixels / adsBlocked;
  const metersPerAd = pixelsToMeters(pxPerAd);
  // 4+ meters between ads reads as clean/green; under 0.6 m is heavy ad density.
  const fill = Math.max(0.08, Math.min(1, metersPerAd / 4));
  let tone: AdSpacingReading['tone'];
  if (metersPerAd >= 2.2) {
    tone = 'success';
  } else if (metersPerAd >= 0.8) {
    tone = 'warning';
  } else {
    tone = 'error';
  }
  return {
    formatted: `${formatScrollDistance(pxPerAd, unit)} / ad`,
    note: 'Avg scroll between ads',
    fill,
    tone,
  };
}

// ---------------------------------------------------------------------------
// 14-Day EKG Series & Sanity Streak
// ---------------------------------------------------------------------------

export interface DailySeriesPoint {
  readonly dateKey: string;
  readonly shortLabel: string;
  readonly hidden: number;
  readonly ads: number;
  readonly seen: number;
}

const SHORT_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export function computeLast14Days(
  daily: Readonly<Record<string, DailyBucket>>,
  now: number = Date.now(),
): DailySeriesPoint[] {
  const points: DailySeriesPoint[] = [];
  const anchor = noonAnchorMs(now);
  for (let offset = MAX_DAILY_BUCKETS - 1; offset >= 0; offset--) {
    const day = dateAtDayOffset(anchor, offset);
    const key = formatLocalDate(day);
    const bucket = daily[key];
    const weekday = SHORT_WEEKDAYS[day.getDay()] ?? '';
    points.push({
      dateKey: key,
      shortLabel: offset === 0 ? 'Today' : `${weekday} ${day.getDate()}`,
      hidden: bucket?.hidden ?? 0,
      ads: bucket?.ads ?? 0,
      seen: bucket?.seen ?? 0,
    });
  }
  return points;
}

export function computeSanityStreak(
  daily: Readonly<Record<string, DailyBucket>>,
  now: number = Date.now(),
): number {
  if (Object.keys(daily).length === 0) {
    return 0;
  }
  const anchor = noonAnchorMs(now);
  const hasActivity = (offset: number): boolean =>
    hasBucketActivity(daily[formatLocalDate(dateAtDayOffset(anchor, offset))]);

  let offset: number;
  if (hasActivity(0)) {
    offset = 1;
  } else if (hasActivity(1)) {
    offset = 2;
  } else {
    return 0;
  }
  let streak = 1;
  while (offset < 365 && hasActivity(offset)) {
    streak++;
    offset++;
  }
  return streak;
}

// ---------------------------------------------------------------------------
// Evolving Mastery Trophy Case (12 Multi-Tier Feats with Endless Prestige)
// ---------------------------------------------------------------------------

export type TrophyRankTier = 'locked' | AchievementTier;

interface TrophyStageSpec {
  readonly tier: AchievementTier;
  readonly glyph: string;
  readonly title: string;
  readonly description: string;
  readonly target: number;
}

export interface NerdAchievement {
  readonly id: string;
  readonly track: string;
  readonly glyph: string;
  readonly title: string;
  readonly description: string;
  /** Highest unlocked tier, or `'locked'` before Tier I (Bronze). */
  readonly tier: TrophyRankTier;
  /** Unlocked base tiers (`0..4`). */
  readonly rankIndex: number;
  readonly maxRank: number;
  /** Mythic completion multiplier (`0` below Mythic, `1` at Mythic, `2+` for endless laps). */
  readonly prestige: number;
  /** Lifetime Mastery Stars earned from this feat (`rankIndex + max(0, prestige - 1)`). */
  readonly stars: number;
  /** True when the feat keeps earning `×2`, `×3`, … prestige laps past Mythic forever. */
  readonly endless: boolean;
  readonly unlocked: boolean;
  readonly maxed: boolean;
  readonly badgeLabel: string;
  /** Progress `[0, 1]` toward the next tier or next `×N` prestige lap (`1` when `maxed`). */
  readonly progress: number;
  readonly progressLabel: string;
  readonly nextTitle: string | null;
  readonly nextGlyph: string;
}

interface EvolvingAchievementInput {
  readonly id: string;
  readonly track: string;
  readonly value: number;
  readonly endless: boolean;
  /** Increment per prestige lap past Mythic (defaults to the Mythic target). */
  readonly prestigeStep?: number;
  readonly stages: readonly [TrophyStageSpec, TrophyStageSpec, TrophyStageSpec, TrophyStageSpec];
  readonly formatValue?: (v: number) => string;
}

function capitalizeTier(tier: AchievementTier): string {
  return `${tier.slice(0, 1).toUpperCase()}${tier.slice(1)}`;
}

function buildEvolvingAchievement(spec: EvolvingAchievementInput): NerdAchievement {
  const { id, track, value, endless, stages, formatValue } = spec;
  const cleanValue = Math.max(0, Number.isFinite(value) ? value : 0);
  const fmt = formatValue ?? ((v: number) => Math.round(v).toLocaleString());

  let rankIndex = 0;
  for (const stage of stages) {
    if (cleanValue >= stage.target) {
      rankIndex++;
    } else {
      break;
    }
  }

  // Locked (working toward Tier I Bronze)
  if (rankIndex === 0) {
    const first = stages[0];
    return {
      id,
      track,
      glyph: first.glyph,
      title: first.title,
      description: first.description,
      tier: 'locked',
      rankIndex: 0,
      maxRank: stages.length,
      prestige: 0,
      stars: 0,
      endless,
      unlocked: false,
      maxed: false,
      badgeLabel: 'Locked',
      progress: Math.max(0, Math.min(1, cleanValue / first.target)),
      progressLabel: `${fmt(cleanValue)} / ${fmt(first.target)}`,
      nextTitle: `${first.title} (Bronze)`,
      nextGlyph: first.glyph,
    };
  }

  // Intermediate tiers (Bronze, Silver, Gold — climbing toward the next metallic rank)
  if (rankIndex < stages.length) {
    const active = stages[rankIndex - 1]!;
    const next = stages[rankIndex]!;
    return {
      id,
      track,
      glyph: active.glyph,
      title: active.title,
      description: active.description,
      tier: active.tier,
      rankIndex,
      maxRank: stages.length,
      prestige: 0,
      stars: rankIndex,
      endless,
      unlocked: true,
      maxed: false,
      badgeLabel: capitalizeTier(active.tier),
      progress: Math.max(0, Math.min(1, cleanValue / next.target)),
      progressLabel: `${fmt(cleanValue)} / ${fmt(next.target)}`,
      nextTitle: `${next.title} (${capitalizeTier(next.tier)})`,
      nextGlyph: next.glyph,
    };
  }

  // Mythic tier reached: capped feats max out; endless feats loop ×2, ×3, … forever
  const mythic = stages[3];
  if (!endless) {
    return {
      id,
      track,
      glyph: mythic.glyph,
      title: mythic.title,
      description: mythic.description,
      tier: 'mythic',
      rankIndex: stages.length,
      maxRank: stages.length,
      prestige: 1,
      stars: stages.length,
      endless: false,
      unlocked: true,
      maxed: true,
      badgeLabel: 'Mythic',
      progress: 1,
      progressLabel: `Maxed · ${fmt(cleanValue)}`,
      nextTitle: null,
      nextGlyph: mythic.glyph,
    };
  }

  const step = Math.max(1e-6, spec.prestigeStep ?? mythic.target);
  const prestige = 1 + Math.floor((cleanValue - mythic.target) / step);
  const lapFloor = mythic.target + (prestige - 1) * step;
  const nextLapTarget = lapFloor + step;
  const progress = Math.max(0, Math.min(1, (cleanValue - lapFloor) / step));

  return {
    id,
    track,
    glyph: mythic.glyph,
    title: mythic.title,
    description: mythic.description,
    tier: 'mythic',
    rankIndex: stages.length,
    maxRank: stages.length,
    prestige,
    stars: stages.length + (prestige - 1),
    endless: true,
    unlocked: true,
    maxed: false,
    badgeLabel: prestige > 1 ? `Mythic ×${prestige}` : 'Mythic',
    progress,
    progressLabel: `${fmt(cleanValue)} / ${fmt(nextLapTarget)} → ×${prestige + 1}`,
    nextTitle: `${mythic.title} ×${prestige + 1}`,
    nextGlyph: mythic.glyph,
  };
}

function formatExpeditionMeters(meters: number): string {
  if (meters < 1000) {
    return `${Math.round(meters).toLocaleString()} m`;
  }
  const km = meters / 1000;
  return km < 100 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString()} km`;
}

/** Picks the single non-maxed trophy closest to its next rank or endless `×N` prestige lap. */
export function findClosestMilestone(
  achievements: readonly NerdAchievement[],
): NerdAchievement | null {
  let best: NerdAchievement | null = null;
  for (const trophy of achievements) {
    if (trophy.maxed) {
      continue;
    }
    if (!best || trophy.progress > best.progress) {
      best = trophy;
    }
  }
  return best;
}

export function evaluateAchievements(
  total: SiteNerdStats,
  bySite: Readonly<Record<string, SiteNerdStats>>,
): NerdAchievement[] {
  const scrollMeters = pixelsToMeters(total.scrollPixels);
  const wheelRevs = computeWheelSpins(total.scrollPixels).revolutions;
  const activePlatforms = Object.values(bySite).filter(hasSiteNerdStats).length;
  const { level } = computeNerdRank(total);

  return [
    buildEvolvingAchievement({
      id: 'ad-annihilator',
      track: 'Ads Squashed',
      value: total.adsBlocked,
      endless: true,
      stages: [
        {
          tier: 'bronze',
          glyph: '🛡️',
          title: 'First Blood',
          description: 'Squash your very first sponsored ad.',
          target: 1,
        },
        {
          tier: 'silver',
          glyph: '🪰',
          title: 'Ad Swatter',
          description: 'Block 250 sponsored ads across your feeds.',
          target: 250,
        },
        {
          tier: 'gold',
          glyph: '🧨',
          title: 'Ad-Pocalypse Survivor',
          description: 'Block 2,500 sponsored ads without flinching.',
          target: 2500,
        },
        {
          tier: 'mythic',
          glyph: '🌋',
          title: "Madison Ave's Nemesis",
          description: 'Vaporize 15,000 ads, then prestige every 15,000 forever.',
          target: 15_000,
        },
      ],
    }),
    buildEvolvingAchievement({
      id: 'noise-vaporizer',
      track: 'Noise Vaporized',
      value: total.itemsHidden,
      endless: true,
      stages: [
        {
          tier: 'bronze',
          glyph: '🧹',
          title: 'Spring Cleaning',
          description: 'Hide 100 noisy posts across all platforms.',
          target: 100,
        },
        {
          tier: 'silver',
          glyph: '🌪️',
          title: 'Algorithmic Deflector',
          description: 'Vaporize 2,000 unwanted posts from your timelines.',
          target: 2000,
        },
        {
          tier: 'gold',
          glyph: '👻',
          title: 'Slop Exorcist',
          description: 'Banish 15,000 noisy posts into the void.',
          target: 15_000,
        },
        {
          tier: 'mythic',
          glyph: '🕳️',
          title: 'Black Hole Feed',
          description: 'Swallow 75,000 noisy posts, then prestige every 75,000.',
          target: 75_000,
        },
      ],
    }),
    buildEvolvingAchievement({
      id: 'timeline-archivist',
      track: 'Posts Scanned',
      value: total.itemsSeen,
      endless: true,
      stages: [
        {
          tier: 'bronze',
          glyph: '👀',
          title: 'Warm-Up Lap',
          description: 'Scan 1,000 posts across your feeds.',
          target: 1000,
        },
        {
          tier: 'silver',
          glyph: '🧘',
          title: 'Feed Zen',
          description: 'Scan 10,000 posts while keeping your cool.',
          target: 10_000,
        },
        {
          tier: 'gold',
          glyph: '📖',
          title: 'Chronicle Keeper',
          description: 'Inspect 50,000 posts across your timelines.',
          target: 50_000,
        },
        {
          tier: 'mythic',
          glyph: '📚',
          title: 'Library of Alexandria',
          description: 'Scan 250,000 posts, then prestige every 250,000.',
          target: 250_000,
        },
      ],
    }),
    buildEvolvingAchievement({
      id: 'scroll-expedition',
      track: 'Distance Scrolled',
      value: scrollMeters,
      endless: true,
      prestigeStep: METERS_PER_MARATHON,
      formatValue: formatExpeditionMeters,
      stages: [
        {
          tier: 'bronze',
          glyph: '🍌',
          title: 'Banana Republic',
          description: 'Scroll 1,000 bananas (178 m) of social feeds.',
          target: 1000 * BANANA_METERS,
        },
        {
          tier: 'silver',
          glyph: '🚢',
          title: 'Unsinkable Scroller',
          description: 'Scroll past 5 full RMS Titanics (1.35 km).',
          target: 5 * TITANIC_METERS,
        },
        {
          tier: 'gold',
          glyph: '🏔️',
          title: 'Everest Summit',
          description: 'Scroll the full height of Mount Everest (8.85 km).',
          target: EVEREST_METERS,
        },
        {
          tier: 'mythic',
          glyph: '🏅',
          title: 'Scroll Marathoner',
          description: 'Complete a 42.2 km marathon, then log extra marathons forever.',
          target: METERS_PER_MARATHON,
        },
      ],
    }),
    buildEvolvingAchievement({
      id: 'wheel-spinner',
      track: 'Mouse Wheel',
      value: wheelRevs,
      endless: true,
      formatValue: (v) => `${Math.round(v).toLocaleString()} revs`,
      stages: [
        {
          tier: 'bronze',
          glyph: '🖱️',
          title: 'Scroll Rookie',
          description: 'Spin your mouse wheel 250 full revolutions.',
          target: 250,
        },
        {
          tier: 'silver',
          glyph: '⚙️',
          title: 'Bearing Warm-Up',
          description: 'Log 2,500 full mouse-wheel revolutions.',
          target: 2500,
        },
        {
          tier: 'gold',
          glyph: '🛞',
          title: 'Flywheel Fanatic',
          description: 'Clock 15,000 full scroll-wheel revolutions.',
          target: 15_000,
        },
        {
          tier: 'mythic',
          glyph: '🌀',
          title: 'Perpetual Motion Wheel',
          description: 'Spin 100,000 revolutions, then prestige every 100,000.',
          target: 100_000,
        },
      ],
    }),
    buildEvolvingAchievement({
      id: 'algorithm-dodger',
      track: 'Suggested Blocked',
      value: total.suggestedHidden,
      endless: true,
      stages: [
        {
          tier: 'bronze',
          glyph: '🤖',
          title: 'Not Interested',
          description: 'Dodge 50 algorithmic "Suggested" posts.',
          target: 50,
        },
        {
          tier: 'silver',
          glyph: '🚧',
          title: 'Rec-Engine Roadblock',
          description: 'Deflect 1,000 recommended posts.',
          target: 1000,
        },
        {
          tier: 'gold',
          glyph: '🧭',
          title: 'Chronological Purist',
          description: 'Keep 7,500 algorithmic suggestions off your screen.',
          target: 7500,
        },
        {
          tier: 'mythic',
          glyph: '🛸',
          title: 'Off the Algorithm',
          description: 'Reject 30,000 suggested posts, then prestige every 30,000.',
          target: 30_000,
        },
      ],
    }),
    buildEvolvingAchievement({
      id: 'rule-architect',
      track: 'Custom Rules',
      value: total.customHidden,
      endless: true,
      stages: [
        {
          tier: 'bronze',
          glyph: '✂️',
          title: "Curator's Cut",
          description: 'Hide 25 posts via your own keywords or rules.',
          target: 25,
        },
        {
          tier: 'silver',
          glyph: '🗡️',
          title: 'Iron Filter',
          description: 'Hide 500 posts with custom rules & blocklists.',
          target: 500,
        },
        {
          tier: 'gold',
          glyph: '🧱',
          title: 'Keyword Fortress',
          description: 'Block 3,000 posts with bespoke filters.',
          target: 3000,
        },
        {
          tier: 'mythic',
          glyph: '🏰',
          title: 'Sovereign Censor',
          description: 'Block 15,000 custom-filtered posts, then prestige every 15,000.',
          target: 15_000,
        },
      ],
    }),
    buildEvolvingAchievement({
      id: 'night-shift',
      track: 'Late-Night Blocks',
      value: total.nightOwlHidden,
      endless: true,
      stages: [
        {
          tier: 'bronze',
          glyph: '🌙',
          title: 'Past Bedtime',
          description: 'Block 25 posts between midnight and 5 AM.',
          target: 25,
        },
        {
          tier: 'silver',
          glyph: '🦉',
          title: '3 AM Doomscroller',
          description: 'Block 250 posts between midnight and 5 AM.',
          target: 250,
        },
        {
          tier: 'gold',
          glyph: '🦇',
          title: 'Timeline Vampire',
          description: 'Block 1,500 late-night posts. Go to bed.',
          target: 1500,
        },
        {
          tier: 'mythic',
          glyph: '🌌',
          title: 'Insomniac Sentinel',
          description: 'Block 7,500 midnight-to-5 AM posts, then prestige every 7,500.',
          target: 7500,
        },
      ],
    }),
    buildEvolvingAchievement({
      id: 'session-veteran',
      track: 'Shielded Sessions',
      value: total.sessions,
      endless: true,
      stages: [
        {
          tier: 'bronze',
          glyph: '☕',
          title: 'Regular Visitor',
          description: 'Complete 10 shielded browsing sessions.',
          target: 10,
        },
        {
          tier: 'silver',
          glyph: '🪪',
          title: 'Lab Badge Holder',
          description: 'Log 75 shielded browsing sessions.',
          target: 75,
        },
        {
          tier: 'gold',
          glyph: '🏛️',
          title: 'Feed Sanity Resident',
          description: 'Check in for 300 shielded browsing sessions.',
          target: 300,
        },
        {
          tier: 'mythic',
          glyph: '🕰️',
          title: 'Timeless Veteran',
          description: 'Log 1,000 sessions, then prestige every 1,000 forever.',
          target: 1000,
        },
      ],
    }),
    buildEvolvingAchievement({
      id: 'nerd-climber',
      track: 'Nerd Level',
      value: level,
      endless: true,
      prestigeStep: 50,
      formatValue: (v) => `LVL ${Math.floor(v)}`,
      stages: [
        {
          tier: 'bronze',
          glyph: '⭐',
          title: 'Rising Nerd',
          description: 'Reach Nerd Level 5 across your feeds.',
          target: 5,
        },
        {
          tier: 'silver',
          glyph: '📡',
          title: 'Lab Veteran',
          description: 'Reach Nerd Level 15 across your feeds.',
          target: 15,
        },
        {
          tier: 'gold',
          glyph: '👑',
          title: 'Level 30 Legend',
          description: 'Reach Nerd Level 30 across your feeds.',
          target: 30,
        },
        {
          tier: 'mythic',
          glyph: '🌟',
          title: 'Prestige Paragon',
          description: 'Reach Level 50, then earn a new prestige lap every 50 levels.',
          target: 50,
        },
      ],
    }),
    buildEvolvingAchievement({
      id: 'speed-demon',
      track: 'Peak Velocity',
      value: total.peakScrollSpeedPxPerSec,
      endless: false,
      formatValue: (v) => `${Math.round(v).toLocaleString()} px/s`,
      stages: [
        {
          tier: 'bronze',
          glyph: '💨',
          title: 'Brisk Flick',
          description: 'Hit a peak scroll velocity over 2,500 px/s.',
          target: 2500,
        },
        {
          tier: 'silver',
          glyph: '⚡',
          title: 'Supersonic Scroll',
          description: 'Hit a peak scroll velocity over 6,000 px/s.',
          target: 6000,
        },
        {
          tier: 'gold',
          glyph: '🚀',
          title: 'Free-Spin Record',
          description: 'Hit a peak scroll velocity over 12,000 px/s.',
          target: 12_000,
        },
        {
          tier: 'mythic',
          glyph: '☄️',
          title: 'Warp-Speed Wheel',
          description: 'Break 25,000 px/s in a single desktop flick.',
          target: 25_000,
        },
      ],
    }),
    buildEvolvingAchievement({
      id: 'multiverse-shield',
      track: 'Platforms Shielded',
      value: activePlatforms,
      endless: false,
      formatValue: (v) => `${Math.round(v)} sites`,
      stages: [
        {
          tier: 'bronze',
          glyph: '🌉',
          title: 'Dual-Wielder',
          description: 'Shield yourself across 2 supported platforms.',
          target: 2,
        },
        {
          tier: 'silver',
          glyph: '🌐',
          title: 'Multiverse Hopper',
          description: 'Shield yourself across 3 supported platforms.',
          target: 3,
        },
        {
          tier: 'gold',
          glyph: '🛰️',
          title: 'Quad-Feed Commander',
          description: 'Shield yourself across 4 supported platforms.',
          target: 4,
        },
        {
          tier: 'mythic',
          glyph: '🪐',
          title: 'Total Coverage',
          description: 'Shield yourself across all 5 supported platforms.',
          target: 5,
        },
      ],
    }),
  ];
}

// ---------------------------------------------------------------------------
// Top Offender & Kitschy Thermal Receipt
// ---------------------------------------------------------------------------

export interface TopOffender {
  readonly siteId: string;
  readonly displayName: string;
  readonly adsBlocked: number;
  readonly itemsHidden: number;
  readonly junkPercent: number;
}

export function findTopOffender(
  bySite: Readonly<Record<string, SiteNerdStats>>,
): TopOffender | null {
  let winner: TopOffender | null = null;
  for (const [siteId, stats] of Object.entries(bySite)) {
    if (stats.itemsHidden === 0 && stats.adsBlocked === 0) {
      continue;
    }
    const purity = computeFeedPurity(stats);
    const candidate: TopOffender = {
      siteId,
      displayName: SITE_DISPLAY_NAME_BY_ID.get(siteId) ?? siteId,
      adsBlocked: stats.adsBlocked,
      itemsHidden: stats.itemsHidden,
      junkPercent: purity.junkPercent,
    };
    if (
      !winner ||
      candidate.adsBlocked > winner.adsBlocked ||
      (candidate.adsBlocked === winner.adsBlocked && candidate.itemsHidden > winner.itemsHidden)
    ) {
      winner = candidate;
    }
  }
  return winner;
}

function receiptRow(label: string, value: string, width = 36): string {
  const gap = Math.max(1, width - label.length - value.length);
  return `${label}${' '.repeat(gap)}${value}`;
}

/** Formats a kitschy retro thermal-printer receipt summarizing Feed Sanity telemetry. */
export function formatNerdReceipt(
  total: SiteNerdStats,
  bySite: Readonly<Record<string, SiteNerdStats>>,
  unit: UnitSystem,
  now: number = Date.now(),
): string {
  const rank = computeNerdRank(total);
  const purity = computeFeedPurity(total);
  const distance = formatScrollDistance(total.scrollPixels, unit);
  const bananas = formatAbsurdLength(total.scrollPixels, 'bananas');
  const titanics = formatAbsurdLength(total.scrollPixels, 'titanics');
  const offender = findTopOffender(bySite);
  const achievements = evaluateAchievements(total, bySite);
  const unlockedCount = achievements.filter((a) => a.unlocked).length;
  const totalStars = achievements.reduce((sum, a) => sum + a.stars, 0);
  const bar = '====================================';
  const thin = '------------------------------------';

  const lines = [
    bar,
    '     FEED SANITY · NERD RECEIPT     ',
    `          ${localDateKey(now)}`,
    bar,
    receiptRow('LEVEL', `LVL ${rank.level}`),
    receiptRow('RANK', `${rank.current.glyph} ${rank.current.title}`),
    receiptRow('XP SCORE', rank.xp.toLocaleString()),
    thin,
    receiptRow('POSTS SCANNED', total.itemsSeen.toLocaleString()),
    receiptRow('NOISE VAPORIZED', total.itemsHidden.toLocaleString()),
    receiptRow('  - ADS SQUASHED', total.adsBlocked.toLocaleString()),
    receiptRow('  - SUGGESTED SLOP', total.suggestedHidden.toLocaleString()),
    receiptRow('  - CUSTOM RULES', total.customHidden.toLocaleString()),
    receiptRow('SIGNAL PURITY', `${purity.signalPercent.toFixed(1)}%`),
    thin,
    receiptRow('DISTANCE SCROLLED', distance),
    receiptRow('  - IN BANANAS', bananas.formatted),
    receiptRow('  - IN TITANICS', titanics.formatted),
    receiptRow('TROPHIES', `${unlockedCount}/${achievements.length} (★${totalStars})`),
  ];

  if (offender) {
    lines.push(receiptRow('NOISIEST PLATFORM', offender.displayName));
  }
  lines.push(bar, '  THANK YOU FOR TOUCHING GRASS.     ', bar);
  return lines.join('\n');
}
