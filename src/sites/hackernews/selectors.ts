import type { LocatorSpec } from '../../core/locator';

/** Story title rows on Hacker News list pages (excludes `/leaders` user rows). */
export const HN_STORY_ROW: LocatorSpec = {
  name: 'hn-story-row',
  mode: 'first',
  strategies: [
    {
      selector: 'tr.athing.submission',
      seen: '2026-12-04',
      note: 'Primary Hacker News story row class on list pages and item headers.',
    },
    {
      selector: 'tr.athing:not(.comtr):has(.titleline)',
      seen: '2026-12-04',
      note: 'Structural fallback matching story rows without capturing comment or `/leaders` rows.',
    },
  ],
};

/** Comment rows in an item page's flat tree, on `/threads`, and on comment lists. */
export const HN_COMMENT_ROW: LocatorSpec = {
  name: 'hn-comment-row',
  mode: 'first',
  strategies: [
    {
      selector: 'table.comment-tree tr.athing.comtr',
      seen: '2026-12-04',
      note: 'Primary flat comment rows inside the item comment tree.',
    },
    {
      selector: 'tr.athing.comtr',
      seen: '2026-12-04',
      note: 'Comment rows on `/threads`, which has no `table.comment-tree`.',
    },
    {
      // No `:has()`: a row can be added before its cells while the page streams in, and the
      // watcher never re-checks it.
      selector:
        'html:not([op="item"], [op="leaders"], [op="user"]) table:not(.fatitem) > tbody > tr.athing:not(.submission)',
      seen: '2026-12-22',
      note: 'Rows on `/newcomments`, `/bestcomments`, and `/highlights`, which lack `.comtr`. Skips focal comments (`.fatitem`), poll options, and user rows.',
    },
  ],
};

/** Upvote and downvote arrow controls inside `td.votelinks` (keeps the `<td>` in HN's 3-column grid). */
export const HN_VOTE_ARROWS: LocatorSpec = {
  name: 'hn-vote-arrows',
  mode: 'any',
  strategies: [
    {
      selector: 'td.votelinks > *',
      seen: '2026-12-04',
    },
  ],
};

/** Numbered story rank cells (`1.`, `2.`, ...). */
export const HN_RANKS: LocatorSpec = {
  name: 'hn-ranks',
  mode: 'any',
  strategies: [
    {
      selector: 'span.rank',
      seen: '2026-12-04',
    },
  ],
};

/** Story point counters (`142 points`). */
export const HN_SCORES: LocatorSpec = {
  name: 'hn-scores',
  mode: 'any',
  strategies: [
    {
      selector: 'span.subline span.score',
      seen: '2026-12-04',
    },
  ],
};

/** Signed-in user karma counter in the top header bar. */
export const HN_HEADER_KARMA: LocatorSpec = {
  name: 'hn-header-karma',
  mode: 'any',
  strategies: [
    {
      selector: 'span#karma',
      seen: '2026-12-04',
    },
  ],
};

/** Bottom footer row containing guidelines links and the Algolia search form. */
export const HN_FOOTER: LocatorSpec = {
  name: 'hn-footer',
  mode: 'any',
  strategies: [
    {
      selector: 'table#hnmain > tbody > tr:has(.yclinks)',
      seen: '2026-12-04',
    },
  ],
};

/** Top-level comment reply form inside `table.fatitem` on item pages. */
export const HN_REPLY_FORM: LocatorSpec = {
  name: 'hn-reply-form',
  mode: 'any',
  strategies: [
    {
      selector: 'table.fatitem form[action="comment"]',
      seen: '2026-12-04',
    },
  ],
};
