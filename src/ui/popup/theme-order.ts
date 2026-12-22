// Decides which built-in themes the quick menu's Theme card shows and in what order.
// Pure functions of the active theme, the recently applied list and the date, so the
// card can compute an order once when it opens and keep it still while it is open.

import type { LiveThemeMeta } from '../../core/theme-effects/model';
import type { RecentThemeKey } from '../../core/theming/recent-themes';
import type { ThemePreset } from '../../core/theming/types';
import { LIVE_THEME_METAS } from '../../core/theme-effects/model';
import { parseCssColor, rgbToOklch } from '../../core/theming/color';
import { BUILTIN_THEMES, findThemePreset } from '../../core/theming/presets';
import { recentThemeIds } from '../../core/theming/recent-themes';
import { QUICK_THEME_PRESET_IDS } from './starter-modes';

/** Color themes shown before the divider: the ones reachable without scrolling. */
const COLOR_PICK_COUNT = 6;
const COLOR_RECENT_COUNT = 3;
/** Live Theme tiles in the rail; the rest are behind its "All Live Themes" end cap. */
const LIVE_RAIL_COUNT = 6;
const LIVE_RECENT_COUNT = 2;

const DECEMBER = 11;
/** Live Themes with a season, as `[month, firstDay, lastDay]` on the viewer's clock. */
const LIVE_THEME_SEASONS: Readonly<Record<string, readonly [number, number, number]>> = {
  // Matches the December ramp in `core/theme-effects/calendar.ts`.
  'christmas-eve': [DECEMBER, 1, 25],
};

/** Palettes made for one Live Theme: they carry its id as well as its name. */
const LIVE_THEME_OWN_PALETTES = new Set(
  LIVE_THEME_METAS.filter((liveTheme) => liveTheme.preset === liveTheme.id).map(
    (liveTheme) => liveTheme.preset,
  ),
);

function accentHue(preset: ThemePreset): number {
  const color = parseCssColor(preset.palette.accent);
  return color ? rgbToOklch(color).H : 0;
}

/**
 * Color themes offered as swatches, in a fixed walk around the color wheel. A palette
 * made for one Live Theme is left out: that Live Theme's tile is the way in, and turning
 * its effects off leaves the same palette. Palettes a Live Theme merely borrows stay.
 */
export const COLOR_THEMES: readonly ThemePreset[] = BUILTIN_THEMES.filter(
  (preset) => !LIVE_THEME_OWN_PALETTES.has(preset.id),
)
  .map((preset) => ({ preset, hue: accentHue(preset) }))
  .sort((a, b) => a.hue - b.hue)
  .map(({ preset }) => preset);

export interface ColorThemeOrder {
  /** The active color, recently applied ones, then curated favorites. */
  readonly picks: readonly ThemePreset[];
  /** Every other color theme. */
  readonly rest: readonly ThemePreset[];
}

export function orderColorThemes(
  activePresetId: string | undefined,
  recents: readonly RecentThemeKey[],
): ColorThemeOrder {
  const candidateIds = [
    ...(activePresetId ? [activePresetId] : []),
    ...recentThemeIds(recents, 'preset', activePresetId, COLOR_RECENT_COUNT),
    ...QUICK_THEME_PRESET_IDS,
  ];
  const picks = [...new Set(candidateIds)]
    .flatMap((id) => findThemePreset(id) ?? [])
    .slice(0, COLOR_PICK_COUNT);
  return { picks, rest: COLOR_THEMES.filter((preset) => !picks.includes(preset)) };
}

export function isLiveThemeInSeason(liveThemeId: string, date: Date): boolean {
  const season = LIVE_THEME_SEASONS[liveThemeId];
  if (!season) {
    return false;
  }
  const [month, firstDay, lastDay] = season;
  const day = date.getDate();
  return date.getMonth() === month && day >= firstDay && day <= lastDay;
}

export interface LiveThemeSlot {
  readonly liveTheme: LiveThemeMeta;
  readonly inSeason: boolean;
}

/**
 * The first `count` Live Themes (the rail's worth by default): the active one, any in
 * season, recently applied ones, then catalogue order.
 */
export function orderLiveThemes(
  activeLiveThemeId: string | undefined,
  recents: readonly RecentThemeKey[],
  date: Date,
  count = LIVE_RAIL_COUNT,
): readonly LiveThemeSlot[] {
  const slots = LIVE_THEME_METAS.map((liveTheme) => ({
    liveTheme,
    inSeason: isLiveThemeInSeason(liveTheme.id, date),
  }));
  const recentLive = recentThemeIds(recents, 'live', activeLiveThemeId, LIVE_RECENT_COUNT);
  const rank = (slot: LiveThemeSlot): number => {
    if (slot.liveTheme.id === activeLiveThemeId) {
      return 0;
    }
    if (slot.inSeason) {
      return 1;
    }
    const recentIndex = recentLive.indexOf(slot.liveTheme.id);
    return recentIndex === -1 ? 2 + LIVE_RECENT_COUNT : 2 + recentIndex;
  };
  // `sort` is stable, so equal ranks keep catalogue order.
  return slots.sort((a, b) => rank(a) - rank(b)).slice(0, count);
}
