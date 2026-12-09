import type { PageWatcher, UrlChangeOptions } from '../../core/page-watcher';
import { scrubCommonPii } from '../../core/pii';

const AUTH_STORAGE_KEY = 'truth:auth';

/**
 * Fast non-reversible 64-bit FNV-1a hash encoded as hex so raw Truth Social
 * account URLs/IDs never appear directly in extension storage keys.
 */
function hashAccountMarker(raw: string): string {
  let hi = 0xcb_f2_9c_e4;
  let lo = 0x84_22_23_25;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    lo ^= ch;
    const tLo = Math.imul(lo, 0x01_00_01_93);
    const tHi = Math.imul(hi, 0x01_00_01_93) ^ (lo >>> 16);
    lo = tLo >>> 0;
    hi = tHi >>> 0;
  }
  return `ts_${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
}

/**
 * Derives a stable per-account storage bucket from `localStorage['truth:auth'].me`
 * at `document_start`, immediately dropping the parsed object so OAuth tokens and
 * client secrets are never retained, logged, or transmitted.
 * Falls back to `'anonymous'` when logged out or storage is unavailable.
 */
export function truthSocialAccountId(storage?: Pick<Storage, 'getItem'> | null): string {
  try {
    const source = storage === undefined ? globalThis.localStorage : storage;
    const raw = source?.getItem(AUTH_STORAGE_KEY);
    if (!raw) {
      return 'anonymous';
    }
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      'me' in parsed &&
      typeof parsed.me === 'string'
    ) {
      const me = parsed.me.trim();
      if (me.length > 0) {
        return hashAccountMarker(me);
      }
    }
    return 'anonymous';
  } catch {
    return 'anonymous';
  }
}

export type TruthSocialPageType =
  | 'ai-search'
  | 'alerts'
  | 'bookmarks'
  | 'boosts'
  | 'chats'
  | 'discover'
  | 'feeds'
  | 'group'
  | 'groups-discover'
  | 'home'
  | 'other'
  | 'post'
  | 'profile'
  | 'search'
  | 'settings'
  | 'tag'
  | 'watch';

// Ordered most-specific first so `/settings/boosts` matches before `/settings`.
const PATH_PREFIX_PAGES: readonly (readonly [prefix: string, page: TruthSocialPageType])[] = [
  ['/discover', 'discover'],
  ['/alerts', 'alerts'],
  ['/ai-search', 'ai-search'],
  ['/chats', 'chats'],
  ['/groups/discover', 'groups-discover'],
  ['/feeds', 'feeds'],
  ['/bookmarks', 'bookmarks'],
  ['/settings/boosts', 'boosts'],
  ['/settings', 'settings'],
];

function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

let cachedPathname = '';
let cachedSearch = '';
let cachedPageType: TruthSocialPageType | null = null;

function normalizeTruthSocialPath(pathname: string): string {
  return pathname.replace(/\/+$/, '') || '/';
}

function isWatchSearch(search: string): boolean {
  if (!search || !search.includes('watch=')) {
    return false;
  }
  return new URLSearchParams(search).get('watch') === 'true';
}

function classifyTruthSocialPath(pathname: string, search: string): TruthSocialPageType {
  const path = normalizeTruthSocialPath(pathname);
  if (path === '/') {
    return isWatchSearch(search) ? 'watch' : 'home';
  }
  if (/^\/@[^/]+\/(?:posts\/)?\d+$/.test(path)) {
    return 'post';
  }
  if (/^\/@[^/]+$/.test(path)) {
    return 'profile';
  }
  for (const [prefix, page] of PATH_PREFIX_PAGES) {
    if (matchesPrefix(path, prefix)) {
      return page;
    }
  }
  if (path.startsWith('/group/')) {
    return 'group';
  }
  if (path.startsWith('/tags/')) {
    return 'tag';
  }
  if (path === '/search') {
    return 'search';
  }
  return 'other';
}

/**
 * Classifies a Truth Social URL without returning handles, post IDs, group slugs,
 * or search queries. Safe for Diagnostics bug reports.
 */
export function truthSocialPageType(
  loc?: Pick<Location, 'pathname' | 'search'>,
): TruthSocialPageType {
  if (loc !== undefined) {
    return classifyTruthSocialPath(loc.pathname, loc.search);
  }
  const { pathname, search } = location;
  if (cachedPageType !== null && pathname === cachedPathname && search === cachedSearch) {
    return cachedPageType;
  }
  cachedPathname = pathname;
  cachedSearch = search;
  cachedPageType = classifyTruthSocialPath(pathname, search);
  return cachedPageType;
}

/**
 * Canonical route key for resetting per-page feed/reply tallies on SPA navigation.
 * Preserves tallies across same-post hash or ephemeral query changes while resetting
 * on distinct paths, Home <-> Watch flips (`/?watch=true`), and Search query changes.
 */
export function truthSocialRouteKey(loc: Pick<Location, 'pathname' | 'search'> = location): string {
  const path = normalizeTruthSocialPath(loc.pathname);
  if (path === '/') {
    return isWatchSearch(loc.search) ? '/?watch=true' : '/';
  }
  if (path === '/search' && loc.search) {
    const params = new URLSearchParams(loc.search);
    const q = params.get('q') ?? '';
    const type = params.get('type') ?? '';
    if (q || type) {
      return `/search?q=${encodeURIComponent(q)}&type=${encodeURIComponent(type)}`;
    }
  }
  return path;
}

/**
 * Runs `listener` only when `truthSocialRouteKey()` actually changes, ignoring
 * same-post hashes or unrelated query updates on the current page.
 */
export function onTruthSocialRouteChange(
  watcher: Pick<PageWatcher, 'onUrlChange'>,
  listener: (nextRouteKey: string) => void,
  options?: UrlChangeOptions,
): () => void {
  let lastKey = truthSocialRouteKey();
  return watcher.onUrlChange(() => {
    const nextKey = truthSocialRouteKey();
    if (nextKey === lastKey) {
      return;
    }
    lastKey = nextKey;
    listener(nextKey);
  }, options);
}

/**
 * Strips Truth Social URLs, `/@handle`, `/posts/<id>`, `/group/<slug>`, query
 * parameters, bearer tokens, and common PII from diagnostic messages.
 */
export const scrubTruthSocialPii = (message: string): string =>
  scrubCommonPii(
    message
      .replaceAll(/\S*\btruthsocial\.com\S*/gi, '<address>')
      .replaceAll(/\/@[A-Za-z0-9_.-]+\/(?:posts\/)?\d+/gi, '/<post>')
      .replaceAll(/\/@[A-Za-z0-9_.-]+/gi, '/<profile>')
      .replaceAll(/\/group\/[A-Za-z0-9_.-]+/gi, '/group/<slug>')
      .replaceAll(/([?&])(v|q|access_token|token)=[^&\s),;'"\]]+/gi, '$1$2=<redacted>')
      .replaceAll(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer <redacted>'),
  ).replaceAll(/(^|[^A-Za-z0-9_])@[A-Za-z0-9_.-]{1,32}\b/g, '$1<handle>');
