import { describe, expect, it } from 'vitest';
import {
  collectCommentSubtree,
  readCommentAuthor,
  readCommentDepth,
  readCommentFadeLevel,
} from './comments';
import { hackernewsAccountId, hackernewsPageType, scrubHackerNewsPii } from './page';
import { parseHackerNewsTimestamp } from './stories';
import { isHackerNewsHost } from './urls';

describe('Hacker News page helpers', () => {
  it('matches only news.ycombinator.com hosts', () => {
    expect(isHackerNewsHost('news.ycombinator.com')).toBe(true);
    expect(isHackerNewsHost('NEWS.YCOMBINATOR.COM')).toBe(true);
    expect(isHackerNewsHost('hn.algolia.com')).toBe(false);
    expect(isHackerNewsHost('ycombinator.com')).toBe(false);
  });

  it('uses a stable anonymous storage bucket to avoid document_start/auto-attach drift', () => {
    expect(hackernewsAccountId()).toBe('anonymous');
  });

  it('classifies page types from html[op] and pathname fallback without leaking PII', () => {
    const withOp = (op: string) => ({
      documentElement: {
        getAttribute: (name: string) => (name === 'op' ? op : null),
      } as HTMLElement,
    });
    expect(hackernewsPageType({ pathname: '/' }, withOp('news'))).toBe('news');
    expect(hackernewsPageType({ pathname: '/newest' }, withOp('newest'))).toBe('newest');
    expect(hackernewsPageType({ pathname: '/asknew' }, withOp('asknew'))).toBe('ask');
    expect(hackernewsPageType({ pathname: '/show' }, withOp('show'))).toBe('show');
    expect(hackernewsPageType({ pathname: '/jobs' }, withOp('jobs'))).toBe('jobs');
    expect(hackernewsPageType({ pathname: '/item' }, withOp('item'))).toBe('item');
    expect(hackernewsPageType({ pathname: '/threads' }, withOp('threads'))).toBe('personal');
    expect(hackernewsPageType({ pathname: '/user' }, withOp('user'))).toBe('user');
    expect(hackernewsPageType({ pathname: '/from' }, withOp('from'))).toBe('from');
    expect(hackernewsPageType({ pathname: '/newcomments' }, withOp('newcomments'))).toBe(
      'comments',
    );
    expect(hackernewsPageType({ pathname: '/login' }, withOp(''))).toBe('auth');
    expect(hackernewsPageType({ pathname: '/' }, undefined)).toBe('news');
    expect(hackernewsPageType({ pathname: '/unknown-page' }, undefined)).toBe('other');
  });

  it('scrubs HN URLs, auth/hmac/goto tokens, usernames, and item IDs from diagnostics', () => {
    const raw =
      'Failed on https://news.ycombinator.com/vote?id=123456&how=up&auth=secret123&goto=news and user?id=alice_hn item?id=999888 hmac=deadbeef';
    const scrubbed = scrubHackerNewsPii(raw);
    expect(scrubbed).not.toContain('news.ycombinator.com');
    expect(scrubbed).not.toContain('secret123');
    expect(scrubbed).not.toContain('alice_hn');
    expect(scrubbed).not.toContain('999888');
    expect(scrubbed).toContain('<address>');
    expect(scrubbed).toContain('user?id=<user>');
    expect(scrubbed).toContain('item?id=<id>');
    expect(
      scrubHackerNewsPii('vote?id=42&auth=tok_abc&hmac=xyz999&goto=item%3Fid%3D42'),
    ).not.toMatch(/tok_abc|xyz999|item%3Fid%3D42/);
    const personal = scrubHackerNewsPii(
      'threads?id=alice_hn submitted?id=bob42 favorites?comments=t&id=carol_9',
    );
    expect(personal).not.toMatch(/alice_hn|bob42|carol_9/);
    expect(personal).toContain('threads?id=<user>');
    expect(personal).toContain('submitted?id=<user>');
    expect(personal).toContain('favorites?comments=t&id=<user>');
  });

  it('parses HN ISO and ISO+unix timestamps into UTC Date instances', () => {
    expect(parseHackerNewsTimestamp('2026-12-04T10:00:00')?.toISOString()).toBe(
      '2026-12-04T10:00:00.000Z',
    );
    expect(parseHackerNewsTimestamp('2026-12-04T10:00:00 1796378400')?.getTime()).toBe(
      1_796_378_400 * 1000,
    );
    expect(parseHackerNewsTimestamp(null)).toBeNull();
    expect(parseHackerNewsTimestamp('not-a-date')).toBeNull();
  });

  it('reads flat comment indents, case-insensitive fade classes, authors, and subtrees', () => {
    const table = document.createElement('table');
    table.className = 'comment-tree';
    const tbody = document.createElement('tbody');

    const makeComment = (id: string, indent: number, fadeClass: string, author: string) => {
      const tr = document.createElement('tr');
      tr.id = id;
      tr.className = 'athing comtr';
      const td = document.createElement('td');
      const inner = document.createElement('table');
      const innerRow = document.createElement('tr');
      const ind = document.createElement('td');
      ind.className = 'ind';
      ind.setAttribute('indent', String(indent));
      const def = document.createElement('td');
      def.className = 'default';
      const comhead = document.createElement('span');
      comhead.className = 'comhead';
      const user = document.createElement('a');
      user.href = `user?id=${author}`;
      user.textContent = author;
      comhead.append(user);
      const body = document.createElement('div');
      body.className = `commtext ${fadeClass}`;
      body.textContent = `Comment ${id}`;
      def.append(comhead, body);
      innerRow.append(ind, def);
      inner.append(innerRow);
      td.append(inner);
      tr.append(td);
      return tr;
    };

    const c1 = makeComment('c1', 0, 'c00', 'alice');
    const c2 = makeComment('c2', 1, 'c5A', 'bob');
    const c3 = makeComment('c3', 2, 'c9C', 'carol');
    const c4 = makeComment('c4', 1, 'cDD', 'dave');
    const c5 = makeComment('c5', 0, 'c00', 'erin');
    tbody.append(c1, c2, c3, c4, c5);
    table.append(tbody);

    expect(readCommentDepth(c1)).toBe(0);
    expect(readCommentDepth(c3)).toBe(2);
    expect(readCommentAuthor(c2)).toBe('bob');

    // Quirks-mode mixed-case fade classes must match case-insensitively.
    expect(readCommentFadeLevel(c1)).toBe(0);
    expect(readCommentFadeLevel(c2)).toBe(1);
    expect(readCommentFadeLevel(c3)).toBe(5);
    expect(readCommentFadeLevel(c4)).toBe(9);

    expect(collectCommentSubtree(c1).map((el) => el.id)).toEqual(['c2', 'c3', 'c4']);
    expect(collectCommentSubtree(c2).map((el) => el.id)).toEqual(['c3']);
    expect(collectCommentSubtree(c3)).toEqual([]);
    expect(collectCommentSubtree(c5)).toEqual([]);
  });
});
