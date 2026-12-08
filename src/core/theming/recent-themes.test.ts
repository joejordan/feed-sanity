import { describe, expect, it } from 'vitest';
import type { RecentThemeKey } from './recent-themes';
import { readRecentThemes, recentThemeIds, withRecentTheme } from './recent-themes';

describe('core/theming/recent-themes', () => {
  it('drops stored junk, duplicates and anything past the cap', () => {
    expect(readRecentThemes(undefined)).toEqual([]);
    expect(readRecentThemes({ 0: 'live:deep-space' })).toEqual([]);
    expect(
      readRecentThemes(['live:deep-space', 'nonsense', 42, 'live:deep-space', 'preset:Bad Id']),
    ).toEqual(['live:deep-space']);
    expect(
      readRecentThemes(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => `preset:${id}`)),
    ).toEqual(['preset:a', 'preset:b', 'preset:c', 'preset:d', 'preset:e', 'preset:f']);
  });

  it('moves an applied theme to the front and keeps the list capped', () => {
    let recents: readonly RecentThemeKey[] = [];
    recents = withRecentTheme(recents, 'preset:nord-frost');
    recents = withRecentTheme(recents, 'live:deep-space');
    recents = withRecentTheme(recents, 'preset:nord-frost');
    expect(recents).toEqual(['preset:nord-frost', 'live:deep-space']);

    // Nothing changes, not even the array, when the theme already leads.
    expect(withRecentTheme(recents, 'preset:nord-frost')).toBe(recents);
    expect(withRecentTheme(recents, 'preset:Bad Id' as RecentThemeKey)).toBe(recents);

    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
      recents = withRecentTheme(recents, `preset:${id}`);
    }
    expect(recents).toEqual([
      'preset:g',
      'preset:f',
      'preset:e',
      'preset:d',
      'preset:c',
      'preset:b',
    ]);
  });

  it('lists recent ids of one kind, leaving out the theme in use', () => {
    const recents: readonly RecentThemeKey[] = [
      'preset:warm-paper',
      'live:deep-space',
      'preset:nord-frost',
      'live:sweet-shop',
      'preset:royal-cobalt',
    ];
    expect(recentThemeIds(recents, 'preset', 'nord-frost', 3)).toEqual([
      'warm-paper',
      'royal-cobalt',
    ]);
    expect(recentThemeIds(recents, 'live', undefined, 1)).toEqual(['deep-space']);
  });
});
