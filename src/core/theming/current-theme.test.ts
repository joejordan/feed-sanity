import { describe, expect, it } from 'vitest';
import { siteAccountStorageKey } from '../site-storage';
import { inMemoryStore } from '../testing';
import { applyThemePreset, DEFAULT_THEME_DOCUMENT } from './config';
import { NO_CURRENT_THEME, readCurrentTheme, sameCurrentTheme } from './current-theme';

const SITES = ['facebook', 'youtube'];
const slate = applyThemePreset(DEFAULT_THEME_DOCUMENT, 'midnight-slate');
const paper = applyThemePreset(DEFAULT_THEME_DOCUMENT, 'warm-paper');

describe('readCurrentTheme', () => {
  it('reports no theme for untouched or reset sites', async () => {
    const store = inMemoryStore();
    expect(await readCurrentTheme(store, SITES, undefined)).toEqual({ kind: 'none' });
    await store.set('v2/youtube/anonymous/theme', DEFAULT_THEME_DOCUMENT);
    expect(await readCurrentTheme(store, SITES, undefined)).toEqual({ kind: 'none' });
  });

  it('reads each site under its recorded account and spots a shared theme', async () => {
    const store = inMemoryStore();
    await store.set(siteAccountStorageKey('facebook'), '42');
    await store.set('v2/facebook/42/theme', slate);
    await store.set('v2/youtube/anonymous/theme', slate);
    expect(await readCurrentTheme(store, SITES, undefined)).toMatchObject({
      kind: 'shared',
      document: { id: 'midnight-slate' },
    });
  });

  it('reports mixed themes when sites differ or only some have one', async () => {
    const store = inMemoryStore();
    await store.set('v2/facebook/anonymous/theme', slate);
    expect(await readCurrentTheme(store, SITES, undefined)).toEqual({ kind: 'mixed' });
    await store.set('v2/youtube/anonymous/theme', paper);
    expect(await readCurrentTheme(store, SITES, undefined)).toEqual({ kind: 'mixed' });
  });

  it('counts a global theme only on sites that have not picked it up yet', async () => {
    const store = inMemoryStore();
    const global = { revision: 10, document: slate };
    expect(await readCurrentTheme(store, SITES, global)).toMatchObject({ kind: 'shared' });
    // Both sites adopted it, then the user turned it off on each of them.
    await store.set('v2/facebook/anonymous/theme-global-rev', 10);
    await store.set('v2/youtube/anonymous/theme-global-rev', 10);
    expect(await readCurrentTheme(store, SITES, global)).toEqual({ kind: 'none' });
  });
});

describe('sameCurrentTheme', () => {
  it('compares how themes look, not what they are called', () => {
    const shared = { kind: 'shared', document: slate } as const;
    const renamed = { ...slate, id: 'mine', meta: { name: 'Mine' } };
    expect(sameCurrentTheme(shared, { kind: 'shared', document: renamed })).toBe(true);
    expect(sameCurrentTheme(shared, { kind: 'shared', document: paper })).toBe(false);
    expect(sameCurrentTheme(shared, { kind: 'mixed' })).toBe(false);
    expect(sameCurrentTheme(NO_CURRENT_THEME, { kind: 'none' })).toBe(true);
  });
});
