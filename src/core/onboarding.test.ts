import { describe, expect, it } from 'vitest';
import type { Store } from './storage';
import {
  buildOnboardingSiteDefaults,
  ONBOARDING_STATE_KEY,
  readOnboardingSiteDefaults,
  readOnboardingState,
  saveOnboardingState,
  shouldOpenOnboardingOnInstall,
} from './onboarding';

function memoryStore(initial: Record<string, unknown> = {}): Store {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    get: (key) => Promise.resolve(data.get(key)),
    set: (key, value) => {
      data.set(key, value);
      return Promise.resolve();
    },
    onChange: () => () => undefined,
  };
}

describe('onboarding state helpers', () => {
  it('opens onboarding only on fresh installs', () => {
    expect(shouldOpenOnboardingOnInstall({ reason: 'install' })).toBe(true);
    expect(shouldOpenOnboardingOnInstall({ reason: 'update' })).toBe(false);
    expect(shouldOpenOnboardingOnInstall({ reason: 'chrome_update' })).toBe(false);
    expect(shouldOpenOnboardingOnInstall(undefined)).toBe(false);
  });

  it('validates stored onboarding payloads and drops malformed fields', () => {
    expect(readOnboardingState(undefined)).toEqual({});
    expect(readOnboardingState('bad')).toEqual({});
    expect(
      readOnboardingState({
        completedAt: 1_700_000_000_000.9,
        starterMode: 'calm',
        siteDefaults: {
          facebook: { hide_ads: true, nested: { bad: true } },
          empty: { onlyBad: null },
        },
      }),
    ).toEqual({
      completedAt: 1_700_000_000_000,
      starterMode: 'calm',
      siteDefaults: {
        facebook: { hide_ads: true },
      },
    });
    expect(readOnboardingState({ starterMode: 'invalid', completedAt: -5 })).toEqual({});
  });

  it('builds per-site starter defaults from quick configs', () => {
    const defaults = buildOnboardingSiteDefaults('focus', {
      facebook: {
        modeDefaults: { hide_ads: true, hide_reels: false },
        modes: [
          { id: 'clean', patch: { hide_ads: true } },
          { id: 'focus', patch: { hide_ads: true, hide_reels: true } },
        ],
      },
      x: {
        modeDefaults: { hide_grok: false },
        modes: [{ id: 'clean', patch: {} }],
      },
    });
    expect(defaults).toEqual({
      facebook: { hide_ads: true, hide_reels: true },
    });
  });

  it('merges saved onboarding updates without clobbering existing fields', async () => {
    const store = memoryStore();
    await saveOnboardingState(store, {
      starterMode: 'calm',
      siteDefaults: { facebook: { hide_ads: true } },
    });
    const finalState = await saveOnboardingState(store, { completedAt: 12_345 });
    expect(finalState).toEqual({
      completedAt: 12_345,
      starterMode: 'calm',
      siteDefaults: { facebook: { hide_ads: true } },
    });
    expect(readOnboardingSiteDefaults(await store.get(ONBOARDING_STATE_KEY), 'facebook')).toEqual({
      hide_ads: true,
    });
  });
});
