import { describe, expect, it, vi } from 'vitest';
import type { SiteModePatchSource } from './onboarding';
import {
  affectsCurrentMode,
  buildOnboardingSiteDefaults,
  completeOnboarding,
  ONBOARDING_STATE_KEY,
  readCurrentMode,
  readOnboardingSiteDefaults,
  readOnboardingState,
  shouldOpenOnboardingOnInstall,
} from './onboarding';
import { siteAccountStorageKey } from './site-storage';
import { inMemoryStore } from './testing';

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
});

describe('starter modes on saved settings', () => {
  const source: SiteModePatchSource = {
    modeDefaults: { hide_ads: true, hide_reels: false },
    modes: [
      { id: 'clean', patch: { hide_ads: true } },
      { id: 'focus', patch: { hide_ads: true, hide_reels: true } },
    ],
  };
  const CONFIGS = { facebook: source, x: source };
  const SITES = ['facebook', 'x'];
  const focus = { hide_ads: true, hide_reels: true };

  it('tells sites with nothing saved from sites left on their defaults', async () => {
    const store = inMemoryStore({ 'v2/x/anonymous/options': { unrelated: true } });
    expect(await readCurrentMode(store, SITES, CONFIGS)).toBe('none');
    // Settings on a site that is switched off would be overwritten too.
    await store.set('v2/x/anonymous/options', { hide_ads: false });
    expect(await readCurrentMode(store, ['facebook'], CONFIGS)).toBe('clean');
    expect(await readCurrentMode(store, [], CONFIGS)).toBe('custom');
  });

  it('reads the mode the sites are on, or custom when they differ or match none', async () => {
    const store = inMemoryStore();
    await store.set('v2/facebook/anonymous/options', focus);
    expect(await readCurrentMode(store, SITES, CONFIGS)).toBe('custom');
    expect(await readCurrentMode(store, ['facebook'], CONFIGS)).toBe('focus');
    await store.set('v2/x/anonymous/options', focus);
    expect(await readCurrentMode(store, SITES, CONFIGS)).toBe('focus');
    await store.set('v2/facebook/anonymous/options', { ...focus, hide_ads: false });
    expect(await readCurrentMode(store, ['facebook'], CONFIGS)).toBe('custom');
  });

  it('reads the recorded account, and the mode waiting for a site with nothing saved', async () => {
    const store = inMemoryStore({
      [siteAccountStorageKey('facebook')]: '42',
      'v2/facebook/42/options': focus,
      [ONBOARDING_STATE_KEY]: { siteDefaults: { x: focus } },
    });
    expect(await readCurrentMode(store, SITES, CONFIGS)).toBe('focus');
  });

  it('knows which saves can change the current mode', () => {
    expect(affectsCurrentMode('v2/facebook/42/options')).toBe(true);
    expect(affectsCurrentMode(siteAccountStorageKey('facebook'))).toBe(true);
    expect(affectsCurrentMode(ONBOARDING_STATE_KEY)).toBe(true);
    expect(affectsCurrentMode('v2/facebook/42/custom-filters')).toBe(false);
    expect(affectsCurrentMode('v2/theme-library')).toBe(false);
  });

  it('puts every site and recorded account on a mode, keeping settings outside it', async () => {
    const store = inMemoryStore({
      [siteAccountStorageKey('facebook')]: '42',
      'v2/facebook/42/options': { hide_ads: false, read_posts: true },
    });
    await completeOnboarding(store, 'focus', CONFIGS);
    expect(await store.get('v2/facebook/42/options')).toEqual({ ...focus, read_posts: true });
    expect(await store.get('v2/facebook/anonymous/options')).toEqual(focus);
    expect(await store.get('v2/x/anonymous/options')).toEqual(focus);
    const state = readOnboardingState(await store.get(ONBOARDING_STATE_KEY));
    expect(state).toMatchObject({ starterMode: 'focus', siteDefaults: { x: focus } });
    expect(state.completedAt).toBeGreaterThan(0);
    expect(await readCurrentMode(store, SITES, CONFIGS)).toBe('focus');
  });

  it('only marks setup as done when no mode is given', async () => {
    const own = { hide_ads: false };
    const store = inMemoryStore({
      'v2/x/anonymous/options': own,
      [ONBOARDING_STATE_KEY]: { starterMode: 'focus', siteDefaults: { facebook: focus } },
    });
    await completeOnboarding(store, null, CONFIGS);
    expect(await store.get('v2/x/anonymous/options')).toEqual(own);
    expect(await store.get('v2/facebook/anonymous/options')).toBeUndefined();
    const raw = await store.get(ONBOARDING_STATE_KEY);
    expect(readOnboardingState(raw).completedAt).toBeGreaterThan(0);
    expect(readOnboardingSiteDefaults(raw, 'facebook')).toEqual(focus);
  });

  it('writes everything at once where the store can, and rejects when that fails', async () => {
    const store = inMemoryStore();
    const set = vi.spyOn(store, 'set');
    const setMany = vi.fn().mockRejectedValue(new Error('quota'));
    await expect(completeOnboarding({ ...store, setMany }, 'focus', CONFIGS)).rejects.toThrow(
      'quota',
    );
    expect(setMany).toHaveBeenCalledTimes(1);
    expect(set).not.toHaveBeenCalled();
  });
});
