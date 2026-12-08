// The built-in themes most recently applied from the quick menu, on any site. Kept under
// its own small key so that noting one never rewrites the theme library, which every
// open tab watches.

export const RECENT_THEMES_KEY = 'v2/recent-themes';
export const MAX_RECENT_THEMES = 6;

export type RecentThemeKind = 'preset' | 'live';

/** `preset:<id>` for a color theme, `live:<id>` for a Live Theme. */
export type RecentThemeKey = `${RecentThemeKind}:${string}`;

const RECENT_THEME_KEY_PATTERN = /^(?:preset|live):[a-z0-9-]{1,64}$/;

function isRecentThemeKey(raw: unknown): raw is RecentThemeKey {
  return typeof raw === 'string' && RECENT_THEME_KEY_PATTERN.test(raw);
}

/** Validates a stored recents list: newest first, no duplicates, capped. */
export function readRecentThemes(raw: unknown): readonly RecentThemeKey[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return [...new Set(raw.filter(isRecentThemeKey))].slice(0, MAX_RECENT_THEMES);
}

/** `recents` with `key` moved to the front, or `recents` itself when it already leads. */
export function withRecentTheme(
  recents: readonly RecentThemeKey[],
  key: RecentThemeKey,
): readonly RecentThemeKey[] {
  if (recents[0] === key || !isRecentThemeKey(key)) {
    return recents;
  }
  return [key, ...recents.filter((item) => item !== key)].slice(0, MAX_RECENT_THEMES);
}

/** Ids of the `count` most recent themes of one kind, not counting the one in use. */
export function recentThemeIds(
  recents: readonly RecentThemeKey[],
  kind: RecentThemeKind,
  activeId: string | undefined,
  count: number,
): string[] {
  const prefix = `${kind}:`;
  return recents
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length))
    .filter((id) => id !== activeId)
    .slice(0, count);
}
