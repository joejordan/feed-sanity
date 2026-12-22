// Onboarding completion state and starter-mode seed defaults backed by `Store` (`v2/onboarding`).
// Keeping seed patches inside `v2/onboarding` lets `startSite` apply the user's chosen
// onboarding starter mode on first visit to any logged-in account without importing UI
// mode tables into every site's content script. Also works out which mode sites are on.

import type { OptionValue } from './options';
import type { Store } from './storage';
import { readActiveSitePrefixes, siteAccountStorageKey, siteStoragePrefix } from './site-storage';
import { isRecord, readStoreMany, writeStoreMany } from './storage';

export const ONBOARDING_STATE_KEY = 'v2/onboarding';

export type OnboardingStarterMode = 'clean' | 'calm' | 'focus';

const VALID_MODES: ReadonlySet<string> = new Set<OnboardingStarterMode>(['clean', 'calm', 'focus']);

export interface OnboardingState {
  readonly completedAt?: number;
  readonly starterMode?: OnboardingStarterMode;
  /** Per-site option patches seeded for accounts that have no saved options yet. */
  readonly siteDefaults?: Readonly<Record<string, Readonly<Record<string, OptionValue>>>>;
}

/** Filters a raw object down to valid primitive `OptionValue` entries, or `undefined` if empty. */
export function readOptionPatch(raw: unknown): Record<string, OptionValue> | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const out: Record<string, OptionValue> = {};
  let hasAny = false;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number') {
      out[key] = value;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

/** Validates a raw stored `v2/onboarding` payload. */
export function readOnboardingState(raw: unknown): OnboardingState {
  if (!isRecord(raw)) {
    return {};
  }
  const completedAt =
    typeof raw.completedAt === 'number' && Number.isFinite(raw.completedAt) && raw.completedAt > 0
      ? Math.floor(raw.completedAt)
      : undefined;
  const starterMode =
    typeof raw.starterMode === 'string' && VALID_MODES.has(raw.starterMode)
      ? (raw.starterMode as OnboardingStarterMode)
      : undefined;

  let siteDefaults: Record<string, Record<string, OptionValue>> | undefined;
  if (isRecord(raw.siteDefaults)) {
    const parsed: Record<string, Record<string, OptionValue>> = {};
    let hasSite = false;
    for (const [siteId, siteRaw] of Object.entries(raw.siteDefaults)) {
      const patch = readOptionPatch(siteRaw);
      if (patch) {
        parsed[siteId] = patch;
        hasSite = true;
      }
    }
    if (hasSite) {
      siteDefaults = parsed;
    }
  }

  return {
    ...(completedAt === undefined ? {} : { completedAt }),
    ...(starterMode === undefined ? {} : { starterMode }),
    ...(siteDefaults === undefined ? {} : { siteDefaults }),
  };
}

/** Reads the starter-mode option patch seeded for `siteId`, if any. */
export function readOnboardingSiteDefaults(
  raw: unknown,
  siteId: string,
): Readonly<Record<string, OptionValue>> | undefined {
  if (!isRecord(raw) || !isRecord(raw.siteDefaults)) {
    return undefined;
  }
  return readOptionPatch(raw.siteDefaults[siteId]);
}

/** True only on a fresh extension install (never on updates or browser restarts). */
export function shouldOpenOnboardingOnInstall(
  details: { readonly reason?: string } | undefined,
): boolean {
  return details?.reason === 'install';
}

export interface ModePatch {
  readonly id: OnboardingStarterMode;
  readonly patch: Readonly<Record<string, OptionValue>>;
}

export interface SiteModePatchSource {
  readonly modeDefaults: Readonly<Record<string, OptionValue>>;
  readonly modes: readonly ModePatch[];
}

/** Every option a mode sets: its own patch over the defaults of the options modes control. */
function modeOptions(
  { patch }: ModePatch,
  defaults: Readonly<Record<string, OptionValue>>,
): Record<string, OptionValue> {
  return { ...defaults, ...patch };
}

/** The quietest mode whose every option matches `saved`, or `null` for the user's own mix. */
export function detectActiveMode(
  modes: readonly ModePatch[],
  saved: Readonly<Record<string, OptionValue>>,
  defaults: Readonly<Record<string, OptionValue>>,
): OnboardingStarterMode | null {
  const active = modes.findLast((mode) =>
    Object.entries(modeOptions(mode, defaults)).every(
      ([key, expected]) => (saved[key] ?? defaults[key]) === expected,
    ),
  );
  return active?.id ?? null;
}

/** Builds per-site option patches for `modeId` across every site config. */
export function buildOnboardingSiteDefaults(
  modeId: OnboardingStarterMode,
  configs: Readonly<Record<string, SiteModePatchSource>>,
): Record<string, Record<string, OptionValue>> {
  const out: Record<string, Record<string, OptionValue>> = {};
  for (const [siteId, config] of Object.entries(configs)) {
    const mode = config.modes.find((entry) => entry.id === modeId);
    if (!mode) {
      continue;
    }
    out[siteId] = modeOptions(mode, config.modeDefaults);
  }
  return out;
}

interface SiteOptionSlots {
  readonly siteId: string;
  readonly config: SiteModePatchSource;
  /** The options the site uses now, for the last account seen there. */
  readonly activeKey: string;
  /** `activeKey` and the `anonymous` slot, which sites use when logged out and some always do. */
  readonly keys: readonly string[];
}

/** Reads every configured site's saved options, along with the onboarding state. */
async function readSavedOptions(
  store: Store,
  configs: Readonly<Record<string, SiteModePatchSource>>,
): Promise<{ readonly slots: SiteOptionSlots[]; readonly rows: Record<string, unknown> }> {
  const prefixes = await readActiveSitePrefixes(store, Object.keys(configs));
  const slots = Object.entries(configs).map(([siteId, config]) => {
    const anonymousPrefix = siteStoragePrefix(siteId, 'anonymous');
    const activeKey = `${prefixes[siteId] ?? anonymousPrefix}/options`;
    const keys = [...new Set([`${anonymousPrefix}/options`, activeKey])];
    return { siteId, config, activeKey, keys };
  });
  const rows = await readStoreMany(store, [
    ONBOARDING_STATE_KEY,
    ...slots.flatMap(({ keys }) => keys),
  ]);
  return { slots, rows };
}

/** A mode, or `custom` for sites that differ or have settings of their own. */
export type SettledMode = OnboardingStarterMode | 'custom';

/** What sites are on. `none` while none has any settings saved for a mode to overwrite. */
export type CurrentMode = SettledMode | 'none';

/** Whether saving `key` can change what `readCurrentMode` returns. */
export function affectsCurrentMode(key: string): boolean {
  return (
    key === ONBOARDING_STATE_KEY ||
    key.startsWith(siteAccountStorageKey('')) ||
    (key.startsWith('v2/') && key.endsWith('/options'))
  );
}

/** Works out the mode the sites in `enabledSiteIds` are on from the options they have saved. */
export async function readCurrentMode(
  store: Store,
  enabledSiteIds: readonly string[],
  configs: Readonly<Record<string, SiteModePatchSource>>,
): Promise<CurrentMode> {
  const { slots, rows } = await readSavedOptions(store, configs);
  // A site with nothing saved picks up the last mode chosen in setup when it next loads.
  const savedIn = (siteId: string, key: string): Readonly<Record<string, OptionValue>> =>
    (rows[key] === undefined
      ? readOnboardingSiteDefaults(rows[ONBOARDING_STATE_KEY], siteId)
      : readOptionPatch(rows[key])) ?? {};
  // Applying a mode reaches sites that are switched off too, so their settings count here.
  const untouched = slots.every(({ siteId, config, keys }) =>
    keys.every((key) => {
      const saved = savedIn(siteId, key);
      return Object.keys(config.modeDefaults).every((option) => saved[option] === undefined);
    }),
  );
  if (untouched) {
    return 'none';
  }
  const [first, ...others] = slots
    .filter(({ siteId }) => enabledSiteIds.includes(siteId))
    .map(({ siteId, config, activeKey }) =>
      detectActiveMode(config.modes, savedIn(siteId, activeKey), config.modeDefaults),
    );
  return first && others.every((mode) => mode === first) ? first : 'custom';
}

/**
 * Marks setup as done and puts every site on `modeId`, or leaves their settings alone when
 * it is `null`. Rejects if the save fails. Where the store can write several keys at once,
 * a failed save changes nothing.
 */
export async function completeOnboarding(
  store: Store,
  modeId: OnboardingStarterMode | null,
  configs: Readonly<Record<string, SiteModePatchSource>>,
): Promise<void> {
  const completedAt = Date.now();
  if (modeId === null) {
    const state = readOnboardingState(await store.get(ONBOARDING_STATE_KEY));
    await store.set(ONBOARDING_STATE_KEY, { ...state, completedAt });
    return;
  }
  const siteDefaults = buildOnboardingSiteDefaults(modeId, configs);
  const state: OnboardingState = { completedAt, starterMode: modeId, siteDefaults };
  const entries: Record<string, unknown> = { [ONBOARDING_STATE_KEY]: state };
  const { slots, rows } = await readSavedOptions(store, configs);
  for (const { siteId, keys } of slots) {
    const patch = siteDefaults[siteId];
    if (!patch) {
      continue;
    }
    for (const key of keys) {
      entries[key] = { ...readOptionPatch(rows[key]), ...patch };
    }
  }
  await writeStoreMany(store, entries);
}
