// Onboarding completion state and starter-mode seed defaults backed by `Store` (`v2/onboarding`).
// Keeping seed patches inside `v2/onboarding` lets `startSite` apply the user's chosen
// onboarding starter mode on first visit to any logged-in account without importing UI
// mode tables into every site's content script.

import type { OptionValue } from './options';
import type { Store } from './storage';
import { isRecord } from './storage';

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

export interface SiteModePatchSource {
  readonly modeDefaults: Readonly<Record<string, OptionValue>>;
  readonly modes: readonly {
    readonly id: string;
    readonly patch: Readonly<Record<string, OptionValue>>;
  }[];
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
    out[siteId] = { ...config.modeDefaults, ...mode.patch };
  }
  return out;
}

/** Merges `patch` into `v2/onboarding` in `store` and returns the saved state. */
export async function saveOnboardingState(
  store: Store,
  patch: Partial<OnboardingState>,
): Promise<OnboardingState> {
  const current = readOnboardingState(await store.get(ONBOARDING_STATE_KEY));
  const next: OnboardingState = {
    ...current,
    ...patch,
  };
  await store.set(ONBOARDING_STATE_KEY, next);
  return next;
}
