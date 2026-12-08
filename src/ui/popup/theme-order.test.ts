import { describe, expect, it } from 'vitest';
import { LIVE_THEME_METAS } from '../../core/theme-effects/model';
import { QUICK_THEME_PRESET_IDS } from './starter-modes';
import {
  COLOR_THEMES,
  isLiveThemeInSeason,
  orderColorThemes,
  orderLiveThemes,
} from './theme-order';

const ids = (items: readonly { readonly id: string }[]): string[] => items.map((item) => item.id);
const liveIds = (date: Date, active?: string, recents: readonly `live:${string}`[] = []) =>
  orderLiveThemes(active, recents, date).map((slot) => slot.liveTheme.id);

const JULY = new Date(2026, 6, 15);

describe('ui/popup/theme-order', () => {
  it('leaves out the palettes made for one Live Theme and keeps the ones a Live Theme borrows', () => {
    const colorIds = ids(COLOR_THEMES);
    const ownPalettes = [
      'luminous-tide',
      'christmas-eve',
      'sweet-shop',
      'rainforest-canopy',
      'coral-lagoon',
      'event-horizon',
      'deep-space',
    ];
    for (const id of ownPalettes) {
      expect(colorIds).not.toContain(id);
    }
    // Phosphor Rain and Miami Coast sit on palettes that are color themes in their own right.
    expect(colorIds).toContain('hacker-terminal');
    expect(colorIds).toContain('miami-sunset');
    for (const id of QUICK_THEME_PRESET_IDS) {
      expect(colorIds).toContain(id);
    }
    // No color is offered under a Live Theme's name.
    const liveNames = new Set(LIVE_THEME_METAS.map((liveTheme) => liveTheme.name));
    expect(COLOR_THEMES.some((preset) => liveNames.has(preset.name))).toBe(false);
  });

  it('fills the color picks with curated favorites when nothing has been applied', () => {
    const { picks, rest } = orderColorThemes(undefined, []);
    expect(ids(picks)).toEqual(QUICK_THEME_PRESET_IDS.slice(0, 6));
    expect([...ids(picks), ...ids(rest)].sort()).toEqual(ids(COLOR_THEMES).sort());
  });

  it('leads the color picks with the active color, then the three most recent', () => {
    const { picks, rest } = orderColorThemes('nord-frost', [
      'preset:royal-cobalt',
      'live:deep-space',
      'preset:warm-paper',
      'preset:nord-frost',
      'preset:high-contrast',
      'preset:midnight-slate',
    ]);
    expect(ids(picks)).toEqual([
      'nord-frost',
      'royal-cobalt',
      'warm-paper',
      'high-contrast',
      'prism-aurora',
      'cotton-candy-prism',
    ]);
    expect(ids(rest)).not.toContain('nord-frost');
    expect(ids(rest)).toContain('midnight-slate');
  });

  it('ignores recents that no longer name a built-in color', () => {
    const { picks } = orderColorThemes(undefined, ['preset:long-gone']);
    expect(ids(picks)).toEqual(QUICK_THEME_PRESET_IDS.slice(0, 6));
  });

  it('shows the first six Live Themes in catalogue order by default', () => {
    expect(liveIds(JULY)).toEqual(ids(LIVE_THEME_METAS).slice(0, 6));
  });

  it('puts the active Live Theme first, then the two most recent', () => {
    const order = liveIds(JULY, 'blueprint-studio', [
      'live:velvet-silk',
      'live:blueprint-studio',
      'live:midnight-grid',
      'live:prism-dream',
    ]);
    expect(order.slice(0, 3)).toEqual(['blueprint-studio', 'velvet-silk', 'midnight-grid']);
    expect(order).toHaveLength(6);
    expect(order).not.toContain('prism-dream');
  });

  it('brings Christmas Eve forward from 1 to 25 December only', () => {
    expect(isLiveThemeInSeason('christmas-eve', new Date(2026, 10, 30))).toBe(false);
    expect(isLiveThemeInSeason('christmas-eve', new Date(2026, 11, 1))).toBe(true);
    expect(isLiveThemeInSeason('christmas-eve', new Date(2026, 11, 25))).toBe(true);
    expect(isLiveThemeInSeason('christmas-eve', new Date(2026, 11, 26))).toBe(false);
    expect(isLiveThemeInSeason('deep-space', new Date(2026, 11, 10))).toBe(false);

    const december = orderLiveThemes('deep-space', ['live:velvet-silk'], new Date(2026, 11, 10));
    expect(december.slice(0, 3).map((slot) => slot.liveTheme.id)).toEqual([
      'deep-space',
      'christmas-eve',
      'velvet-silk',
    ]);
    expect(december.map((slot) => slot.inSeason)).toEqual([
      false,
      true,
      false,
      false,
      false,
      false,
    ]);
  });
});
