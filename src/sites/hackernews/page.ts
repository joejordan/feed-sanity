import { scrubCommonPii } from '../../core/pii';

/**
 * Returns `'anonymous'` as Hacker News's storage bucket ID.
 *
 * HN's `user` session cookie is `HttpOnly`, and the logged-in username (`a#me`)
 * does not exist at `document_start` when `startSite()` reads `accountId()` and
 * applies early cached theme CSS. Returning `'anonymous'` matches
 * `resolveSiteAccountId()`'s default so Standalone Settings, `document_start`
 * boot, and late auto-attach share one storage prefix with zero drift.
 */
export function hackernewsAccountId(): string {
  return 'anonymous';
}

export type HackerNewsPageType =
  | 'ask'
  | 'auth'
  | 'best'
  | 'comments'
  | 'from'
  | 'front'
  | 'item'
  | 'jobs'
  | 'lists'
  | 'news'
  | 'newest'
  | 'other'
  | 'personal'
  | 'show'
  | 'user';

const OP_BUCKETS: ReadonlyMap<string, HackerNewsPageType> = new Map([
  ['news', 'news'],
  ['newest', 'newest'],
  ['front', 'front'],
  ['ask', 'ask'],
  ['asknew', 'ask'],
  ['show', 'show'],
  ['shownew', 'show'],
  ['jobs', 'jobs'],
  ['best', 'best'],
  ['active', 'best'],
  ['classic', 'best'],
  ['noobstories', 'best'],
  ['launches', 'best'],
  ['pool', 'best'],
  ['invited', 'best'],
  ['newcomments', 'comments'],
  ['bestcomments', 'comments'],
  ['highlights', 'comments'],
  ['noobcomments', 'comments'],
  ['item', 'item'],
  ['user', 'user'],
  ['from', 'from'],
  ['lists', 'lists'],
  ['leaders', 'lists'],
  ['topcolors', 'lists'],
  ['threads', 'personal'],
  ['submitted', 'personal'],
  ['upvoted', 'personal'],
  ['favorites', 'personal'],
  ['flagged', 'personal'],
  ['hidden', 'personal'],
  ['login', 'auth'],
  ['submit', 'auth'],
]);

/**
 * Classifies a Hacker News page from `<html op="...">` (with a pathname
 * fallback) without exposing usernames, item IDs, or domains. Safe for
 * Diagnostics bug reports.
 */
export function hackernewsPageType(
  loc: Pick<Location, 'pathname'> = location,
  doc: Pick<Document, 'documentElement'> | undefined = typeof document === 'undefined'
    ? undefined
    : document,
): HackerNewsPageType {
  const op = doc?.documentElement?.getAttribute('op')?.trim().toLowerCase() ?? '';
  const fromOp = op ? OP_BUCKETS.get(op) : undefined;
  if (fromOp) {
    return fromOp;
  }
  const slug = loc.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!slug) {
    return 'news';
  }
  return OP_BUCKETS.get(slug) ?? 'other';
}

/**
 * Strips Hacker News URLs, `auth`/`hmac`/`goto` action tokens, `user?id=...`,
 * `item?id=...`, and common PII from diagnostic messages before bug reports.
 */
export const scrubHackerNewsPii = (message: string): string =>
  scrubCommonPii(
    message
      .replaceAll(/\S*\bnews\.ycombinator\.com\S*/gi, '<address>')
      .replaceAll(/([?&])(auth|hmac|goto)=[^&\s),;'"\]]+/gi, '$1$2=<redacted>')
      .replaceAll(
        /(\b(?:user|threads|submitted|upvoted|favorites|flagged|hidden)\?(?:[^?\s"'<>]*&)?id=)[A-Za-z0-9_-]+/gi,
        '$1<user>',
      )
      .replaceAll(/(\bitem\?id=)\d+/gi, '$1<id>'),
  );
