import { scrubCommonPii } from '../../core/pii';

/**
 * Returns `'anonymous'` as YouTube's storage bucket ID.
 *
 * YouTube's account identity (`ytcfg.data_.DATASYNC_ID`) lives only in the MAIN
 * world after `<head>` parses, while `startSite()` reads `accountId()` synchronously
 * at `document_start` in the isolated world (and we never read auth cookies like
 * `SAPISID`). Returning `'anonymous'` matches `resolveSiteAccountId()`'s default
 * so Standalone Settings edited before visiting YouTube, initial boot, and late
 * auto-attach all share one storage prefix with zero drift.
 */
export function youtubeAccountId(): string {
  return 'anonymous';
}

export type YouTubePageType =
  | 'channel'
  | 'explore'
  | 'history'
  | 'home'
  | 'library'
  | 'other'
  | 'playlist'
  | 'search'
  | 'shorts'
  | 'subscriptions'
  | 'watch';

/**
 * Classifies a YouTube URL without returning channel handles, video IDs, or
 * search queries. Safe to include directly in Diagnostics bug reports.
 */
export function youtubePageType(loc: Pick<Location, 'pathname'> = location): YouTubePageType {
  const path = loc.pathname.replace(/\/+$/, '') || '/';
  if (path === '/') {
    return 'home';
  }
  if (path === '/watch' || path.startsWith('/live/')) {
    return 'watch';
  }
  if (path === '/shorts' || path.startsWith('/shorts/')) {
    return 'shorts';
  }
  if (path === '/results') {
    return 'search';
  }
  if (path === '/feed/subscriptions') {
    return 'subscriptions';
  }
  if (path === '/feed/history') {
    return 'history';
  }
  if (path === '/feed/you' || path === '/feed/library' || path === '/feed/playlists') {
    return 'library';
  }
  if (path === '/playlist') {
    return 'playlist';
  }
  if (
    path === '/gaming' ||
    path.startsWith('/gaming/') ||
    path === '/feed/explore' ||
    path === '/feed/trending' ||
    path === '/feed/courses' ||
    path === '/podcasts' ||
    path === '/news' ||
    path === '/sports'
  ) {
    return 'explore';
  }
  if (
    path.startsWith('/@') ||
    path.startsWith('/channel/') ||
    path.startsWith('/c/') ||
    path.startsWith('/user/')
  ) {
    return 'channel';
  }
  return 'other';
}

/** Extracts the 11-character (or arbitrary URL segment) Shorts video ID from `/shorts/<id>`. */
export function extractShortsId(pathname: string): string | null {
  const match = /^\/shorts\/([A-Za-z0-9_-]{6,32})(?:\/|$)/.exec(pathname);
  return match?.[1] ?? null;
}

/**
 * Strips YouTube URLs, video/playlist IDs, `@handles`, channel IDs, and common
 * PII from error messages before they appear in bug reports.
 */
export const scrubYouTubePii = (message: string): string =>
  scrubCommonPii(
    message
      .replaceAll(/\S*\b(?:(?:www\.|m\.)?youtube\.com|youtu\.be)\S*/gi, '<address>')
      .replaceAll(/\/channel\/UC[A-Za-z0-9_-]+/g, '/channel/<id>')
      .replaceAll(/\/shorts\/[A-Za-z0-9_-]+/g, '/shorts/<id>')
      .replaceAll(/\/live\/[A-Za-z0-9_-]+/g, '/live/<id>')
      .replaceAll(/[?&](?:v|list)=[A-Za-z0-9_-]+/g, '<param>'),
  ).replaceAll(/(^|[^A-Za-z0-9_])@[A-Za-z0-9._-]{2,}\b/g, '$1<handle>');
