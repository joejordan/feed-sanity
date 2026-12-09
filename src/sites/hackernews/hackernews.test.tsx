import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Filter } from '../../core/filter-types';
import type { Badge, Platform } from '../../core/platform';
import { CUSTOM_FILTERS_KEY } from '../../core/filter-types';
import { startSite } from '../../core/site';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import { enforceStrictTrustedTypes, inMemoryStore } from '../../core/testing';
import { applyThemePreset, DEFAULT_THEME_DOCUMENT, THEME_STYLE_ID } from '../../core/theming';
import { setUserThemeCss } from '../../ui/mount';
import { hackernewsSite } from '.';

function buildStoryRows(opts: {
  readonly id: string;
  readonly rank: number;
  readonly title: string;
  readonly href: string;
  readonly domain?: string;
  readonly points?: number;
  readonly author?: string;
  readonly ageTitle?: string;
  readonly commentsLabel?: string;
}): [HTMLTableRowElement, HTMLTableRowElement, HTMLTableRowElement] {
  const row1 = document.createElement('tr');
  row1.id = opts.id;
  row1.className = 'athing submission';

  const rankTd = document.createElement('td');
  rankTd.className = 'title';
  const rankSpan = document.createElement('span');
  rankSpan.className = 'rank';
  rankSpan.textContent = `${opts.rank}.`;
  rankTd.append(rankSpan);

  const voteTd = document.createElement('td');
  voteTd.className = 'votelinks';
  const upLink = document.createElement('a');
  upLink.id = `up_${opts.id}`;
  upLink.className = 'clicky';
  upLink.href = `vote?id=${opts.id}&how=up`;
  const arrow = document.createElement('div');
  arrow.className = 'votearrow';
  upLink.append(arrow);
  voteTd.append(upLink);

  const titleTd = document.createElement('td');
  titleTd.className = 'title';
  const titleline = document.createElement('span');
  titleline.className = 'titleline';
  const titleLink = document.createElement('a');
  titleLink.href = opts.href;
  titleLink.textContent = opts.title;
  titleline.append(titleLink);
  if (opts.domain) {
    const sitebit = document.createElement('span');
    sitebit.className = 'sitebit comhead';
    const siteLink = document.createElement('a');
    siteLink.href = `from?site=${opts.domain}`;
    const sitestr = document.createElement('span');
    sitestr.className = 'sitestr';
    sitestr.textContent = opts.domain;
    siteLink.append(sitestr);
    sitebit.append(siteLink);
    titleline.append(sitebit);
  }
  titleTd.append(titleline);
  row1.append(rankTd, voteTd, titleTd);

  const row2 = document.createElement('tr');
  const padTd = document.createElement('td');
  padTd.colSpan = 2;
  const subTd = document.createElement('td');
  subTd.className = 'subtext';
  const subline = document.createElement('span');
  subline.className = 'subline';
  if (opts.points !== undefined) {
    const score = document.createElement('span');
    score.id = `score_${opts.id}`;
    score.className = 'score';
    score.textContent = `${opts.points} points`;
    subline.append(score);
  }
  if (opts.author) {
    const userLink = document.createElement('a');
    userLink.href = `user?id=${opts.author}`;
    userLink.textContent = opts.author;
    subline.append(userLink);
  }
  if (opts.ageTitle) {
    const age = document.createElement('span');
    age.className = 'age';
    age.setAttribute('title', opts.ageTitle);
    const ageLink = document.createElement('a');
    ageLink.href = `item?id=${opts.id}`;
    ageLink.textContent = '2 hours ago';
    age.append(ageLink);
    subline.append(age);
  }
  if (opts.commentsLabel) {
    const commentsLink = document.createElement('a');
    commentsLink.href = `item?id=${opts.id}`;
    commentsLink.textContent = opts.commentsLabel;
    subline.append(commentsLink);
  }
  subTd.append(subline);
  row2.append(padTd, subTd);

  const row3 = document.createElement('tr');
  row3.className = 'spacer';
  row3.style.height = '5px';

  return [row1, row2, row3];
}

function buildCommentRow(opts: {
  readonly id: string;
  readonly indent: number;
  readonly author: string;
  readonly text: string;
  readonly fadeClass?: string;
}): HTMLTableRowElement {
  const tr = document.createElement('tr');
  tr.id = opts.id;
  tr.className = 'athing comtr';
  const td = document.createElement('td');
  const inner = document.createElement('table');
  const innerRow = document.createElement('tr');

  const indTd = document.createElement('td');
  indTd.className = 'ind';
  indTd.setAttribute('indent', String(opts.indent));

  const defTd = document.createElement('td');
  defTd.className = 'default';
  const comhead = document.createElement('span');
  comhead.className = 'comhead';
  const userLink = document.createElement('a');
  userLink.href = `user?id=${opts.author}`;
  userLink.textContent = opts.author;
  comhead.append(userLink);

  const commentWrap = document.createElement('div');
  commentWrap.className = 'comment';
  const commtext = document.createElement('div');
  commtext.className = `commtext ${opts.fadeClass ?? 'c00'}`;
  commtext.textContent = opts.text;
  commentWrap.append(commtext);

  defTd.append(comhead, commentWrap);
  innerRow.append(indTd, defTd);
  inner.append(innerRow);
  td.append(inner);
  tr.append(td);
  return tr;
}

describe('hackernewsSite adapter (3-row stories, numeric & age filters, flat comment tree, strict Trusted Types)', () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    document.documentElement.setAttribute('op', 'news');
    document.body.replaceChildren();
    document.head.replaceChildren();
    setUserThemeCss('');
    history.replaceState({}, '', '/news');
  });

  afterEach(() => {
    for (const stop of cleanups.splice(0).reverse()) {
      stop();
    }
    document.documentElement.removeAttribute('op');
    setUserThemeCss('');
    document.body.replaceChildren();
    document.head.replaceChildren();
    vi.restoreAllMocks();
  });

  it('filters stories by jobs, keywords, numeric points, and age without inserting nodes between story rows, and never loads a page-world script', async () => {
    const hnmain = document.createElement('table');
    hnmain.id = 'hnmain';
    hnmain.setAttribute('bgcolor', '#f6f6ef');
    const tbody = document.createElement('tbody');

    const headerTr = document.createElement('tr');
    const headerTd = document.createElement('td');
    headerTd.setAttribute('bgcolor', '#ff6600');
    headerTd.textContent = 'Hacker News';
    headerTr.append(headerTd);

    const bodyTr = document.createElement('tr');
    bodyTr.id = 'bigbox';
    const bodyTd = document.createElement('td');
    const listTable = document.createElement('table');
    const listBody = document.createElement('tbody');

    const recentIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString().slice(0, 19);
    const oldIso = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString().slice(0, 19);

    const [keep1, keep2, keep3] = buildStoryRows({
      id: '1001',
      rank: 1,
      title: 'SQLite internals deep dive',
      href: 'https://sqlite.org/internals',
      domain: 'sqlite.org',
      points: 240,
      author: 'alice',
      ageTitle: recentIso,
      commentsLabel: '85 comments',
    });
    const [job1, job2, job3] = buildStoryRows({
      id: '1002',
      rank: 2,
      title: 'Acme (YC S25) Is Hiring Engineers',
      href: 'https://acme.example/jobs',
      domain: 'acme.example',
      ageTitle: recentIso,
    });
    const [low1, low2, low3] = buildStoryRows({
      id: '1003',
      rank: 3,
      title: 'Low score link',
      href: 'https://example.org/low',
      domain: 'example.org',
      points: 12,
      author: 'bob',
      ageTitle: recentIso,
      commentsLabel: '3 comments',
    });
    const [old1, old2, old3] = buildStoryRows({
      id: '1004',
      rank: 4,
      title: 'Stale discussion from two days ago',
      href: 'https://example.org/old',
      domain: 'example.org',
      points: 180,
      author: 'carol',
      ageTitle: oldIso,
      commentsLabel: '40 comments',
    });
    const [kw1, kw2, kw3] = buildStoryRows({
      id: '1005',
      rank: 5,
      title: 'Crypto hype cycle update',
      href: 'https://hype.example/crypto',
      domain: 'hype.example',
      points: 300,
      author: 'dave',
      ageTitle: recentIso,
      commentsLabel: '120 comments',
    });

    listBody.append(
      keep1,
      keep2,
      keep3,
      job1,
      job2,
      job3,
      low1,
      low2,
      low3,
      old1,
      old2,
      old3,
      kw1,
      kw2,
      kw3,
    );
    listTable.append(listBody);
    bodyTd.append(listTable);
    bodyTr.append(bodyTd);

    const footerTr = document.createElement('tr');
    const footerTd = document.createElement('td');
    const yclinks = document.createElement('span');
    yclinks.className = 'yclinks';
    yclinks.textContent = 'Guidelines | FAQ';
    footerTd.append(yclinks);
    footerTr.append(footerTd);

    tbody.append(headerTr, bodyTr, footerTr);
    hnmain.append(tbody);
    document.body.append(hnmain);

    cleanups.push(enforceStrictTrustedTypes());

    const customFilters: Filter[] = [
      {
        id: 'f-hn-min-points',
        name: 'Hide under 50 points',
        enabled: true,
        join: 'all',
        stopAfter: false,
        conditions: [{ kind: 'number', part: 'points', test: 'lt', value: 50 }],
        actions: [{ kind: 'hide', note: false }],
      },
      {
        id: 'f-hn-old',
        name: 'Hide older than 24 hours',
        enabled: true,
        join: 'all',
        stopAfter: false,
        conditions: [{ kind: 'age', olderThan: true, amount: 24, unit: 'hours' }],
        actions: [{ kind: 'hide', note: true }],
      },
    ];

    const installPageWorld = vi.fn(() => Promise.reject(new Error('should never be called')));
    const badges: Badge[] = [];
    const store = inMemoryStore({
      'v2/sites': { hackernews: true },
      'v2/hackernews/anonymous/options': {
        hn_hide_jobs: true,
        hn_keywords: 'crypto\n',
        hn_hide_footer: true,
        hn_open_in_new_tab: true,
        hn_widen_layout: true,
      },
      [`v2/hackernews/anonymous/${CUSTOM_FILTERS_KEY}`]: customFilters,
      'v2/hackernews/anonymous/theme': applyThemePreset(DEFAULT_THEME_DOCUMENT, 'catppuccin-mocha'),
    });

    const platform: Platform = {
      build: 'test',
      store,
      installPageWorld,
      setBadge: (b) => badges.push(b),
      onOpenOptions: () => () => undefined,
    };

    const failed = await startSite(hackernewsSite, platform);
    expect(failed).toEqual([]);
    expect(installPageWorld).not.toHaveBeenCalled();

    // Organic story stays visible and opens in a new tab; job, low-points, old, and keyword stories hide.
    expect(keep1.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(keep1.querySelector('span.titleline > a')?.getAttribute('target')).toBe('_blank');
    expect(job1.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(low1.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(old1.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(kw1.getAttribute(HIDDEN_ATTR)).toBe('none');

    // Crucial HN invariant: never insert nodes between a story's three sibling rows.
    expect(old1.nextElementSibling).toBe(old2);
    expect(old2.nextElementSibling).toBe(old3);
    // The revealable hide note sits BEFORE `old1`, not between `old1` and `old2`.
    expect(old1.previousElementSibling?.getAttribute(OWN_ATTR)).toBe('filter-note-row');

    // 3-row CSS rule is scoped to non-comment story rows so hiding comments never hides adjacent siblings.
    const rowCss = document.querySelector('#feed_sanity_hn_story_rows')?.textContent ?? '';
    expect(rowCss).toContain(`tr.athing:not(.comtr)[${HIDDEN_ATTR}="none"] + tr:not(.athing)`);
    expect(rowCss).toContain(
      `tr.athing:not(.comtr)[${HIDDEN_ATTR}="none"] + tr:not(.athing) + tr.spacer`,
    );

    // Clutter & layout & dark theme styles are injected.
    expect(document.querySelector('#feed_sanity_clutter_hn_hide_footer')?.textContent).toContain(
      'display: none',
    );
    expect(document.querySelector('#feed_sanity_hn_widen')?.textContent).toContain('table#hnmain');
    await vi.waitFor(() => {
      const themeCss = document.querySelector(`#${THEME_STYLE_ID}`)?.textContent ?? '';
      expect(themeCss).toContain('table#hnmain');
      expect(themeCss).toContain('.votearrow');
    });

    expect(badges.at(-1)?.count).toBe(4);
    await vi.waitFor(() =>
      expect(document.querySelector(`[${OWN_ATTR}="hn-feed-dock"]`)).not.toBeNull(),
    );
    expect(document.querySelector(`[${OWN_ATTR}="hn-feed-dock-badge"]`)?.textContent).toBe('4');
  });

  it('keeps job listings visible on /jobs and supports keyboard navigation without touching .clicky', async () => {
    document.documentElement.setAttribute('op', 'jobs');
    history.replaceState({}, '', '/jobs');

    const table = document.createElement('table');
    const tbody = document.createElement('tbody');
    const [job1, job2, job3] = buildStoryRows({
      id: '6001',
      rank: 1,
      title: 'Beta (YC W26) Is Hiring',
      href: 'https://beta.example/jobs',
      domain: 'beta.example',
    });
    const [job4, job5, job6] = buildStoryRows({
      id: '6002',
      rank: 2,
      title: 'Gamma (YC S26) Is Hiring',
      href: 'https://gamma.example/jobs',
      domain: 'gamma.example',
    });
    tbody.append(job1, job2, job3, job4, job5, job6);
    table.append(tbody);
    document.body.append(table);

    const store = inMemoryStore({
      'v2/sites': { hackernews: true },
      'v2/hackernews/anonymous/options': {
        hn_hide_jobs: true,
        hn_keyboard_nav: true,
      },
    });
    const platform: Platform = {
      build: 'test',
      store,
      installPageWorld: () => Promise.resolve(),
      setBadge: () => undefined,
      onOpenOptions: () => () => undefined,
    };

    await startSite(hackernewsSite, platform);

    // Job rows remain visible on `/jobs` even when `hn_hide_jobs` is enabled.
    expect(job1.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(job4.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Pressing `j` steps keyboard focus across story rows.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(job1.getAttribute('data-feed-sanity-hn-focus')).toBe('1');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(job1.getAttribute('data-feed-sanity-hn-focus')).toBeNull();
    expect(job4.getAttribute('data-feed-sanity-hn-focus')).toBe('1');

    // Pressing `Enter` while focused on an interactive button does NOT hijack navigation.
    const btn = document.createElement('button');
    document.body.append(btn);
    const enterEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    btn.dispatchEvent(enterEvent);
    expect(enterEvent.defaultPrevented).toBe(false);
  });

  it('waits for DOMContentLoaded before classifying partial streaming stories as jobs, and delegates keyboard `x` collapse cleanly', async () => {
    Object.defineProperty(document, 'readyState', {
      value: 'loading',
      configurable: true,
    });
    try {
      const table = document.createElement('table');
      const tbody = document.createElement('tbody');
      // Simulate mid-stream HTML chunk: story row + empty subtext `<tr>` with no spacer yet!
      const [row1, row2, row3] = buildStoryRows({
        id: '7001',
        rank: 1,
        title: 'Organic streaming story',
        href: 'https://example.org/stream',
        domain: 'example.org',
        points: 120,
        author: 'alice',
        commentsLabel: 'discuss',
      });
      const partialSubtext = document.createElement('tr');
      tbody.append(row1, partialSubtext);
      table.append(tbody);
      document.body.append(table);

      const store = inMemoryStore({
        'v2/sites': { hackernews: true },
        'v2/hackernews/anonymous/options': {
          hn_hide_jobs: true,
        },
      });
      const platform: Platform = {
        build: 'test',
        store,
        installPageWorld: () => Promise.resolve(),
        setBadge: () => undefined,
        onOpenOptions: () => () => undefined,
      };

      await startSite(hackernewsSite, platform);

      // Must NOT misclassify the partial streaming row as a YC job post!
      expect(row1.getAttribute(HIDDEN_ATTR)).toBeNull();

      // Finish streaming: replace partial subtext with full subtext + spacer and fire DOMContentLoaded.
      partialSubtext.replaceWith(row2);
      tbody.append(row3);
      Object.defineProperty(document, 'readyState', {
        value: 'interactive',
        configurable: true,
      });
      document.dispatchEvent(new Event('DOMContentLoaded'));
      expect(row1.getAttribute(HIDDEN_ATTR)).toBeNull();
    } finally {
      Object.defineProperty(document, 'readyState', {
        value: 'complete',
        configurable: true,
      });
    }
  });

  it('delegates keyboard `x` collapse to hn_comment_filters button without ref-count desync and hides muted/keyword comment subtrees', async () => {
    document.documentElement.setAttribute('op', 'item');
    history.replaceState({}, '', '/item?id=8000');

    const tree = document.createElement('table');
    tree.className = 'comment-tree';
    const tbody = document.createElement('tbody');
    const c1 = buildCommentRow({ id: 'k1', indent: 0, author: 'alice', text: 'Parent comment' });
    const c2 = buildCommentRow({ id: 'k2', indent: 1, author: 'bob', text: 'Child reply' });
    const c3 = buildCommentRow({
      id: 'k3',
      indent: 0,
      author: 'muted_user',
      text: 'Muted author comment',
    });
    const c4 = buildCommentRow({ id: 'k4', indent: 1, author: 'carol', text: 'Reply to muted' });
    const c5 = buildCommentRow({
      id: 'k5',
      indent: 0,
      author: 'dave',
      text: 'Spammy crypto pitch here',
    });
    const c6 = buildCommentRow({ id: 'k6', indent: 0, author: 'erin', text: 'Innocent sibling' });
    tbody.append(c1, c2, c3, c4, c5, c6);
    tree.append(tbody);
    document.body.append(tree);

    const store = inMemoryStore({
      'v2/sites': { hackernews: true },
      'v2/hackernews/anonymous/options': {
        hn_max_comment_depth: '0',
        hn_muted_commenters: 'MUTED_USER\n',
        hn_comment_keywords: 'crypto\n',
        hn_keyboard_nav: true,
      },
    });
    const platform: Platform = {
      build: 'test',
      store,
      installPageWorld: () => Promise.resolve(),
      setBadge: () => undefined,
      onOpenOptions: () => () => undefined,
    };

    await startSite(hackernewsSite, platform);
    await Promise.resolve();

    expect(c2.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(c3.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(c4.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(c5.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(c6.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Focus `k1` with `j`, then press `x` -> delegates to `[+1 reply]` button and expands `k2` cleanly!
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(c1.getAttribute('data-feed-sanity-hn-focus')).toBe('1');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
    expect(c2.getAttribute(HIDDEN_ATTR)).toBeNull();
    // Pressing `x` again collapses `k2` back cleanly.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
    expect(c2.getAttribute(HIDDEN_ATTR)).toBe('none');
  });

  it('filters flat comment subtrees, handles mixed-case fade classes, highlights OP, and collapses deep replies locally', async () => {
    document.documentElement.setAttribute('op', 'item');
    history.replaceState({}, '', '/item?id=5000');

    const fatitem = document.createElement('table');
    fatitem.className = 'fatitem';
    const fatBody = document.createElement('tbody');
    const [focal1, focal2, focal3] = buildStoryRows({
      id: '5000',
      rank: 1,
      title: 'Crypto discussion thread',
      href: 'https://example.org/thread',
      domain: 'example.org',
      points: 10,
      author: 'op_alice',
      commentsLabel: '5 comments',
    });
    fatBody.append(focal1, focal2, focal3);
    fatitem.append(fatBody);

    const tree = document.createElement('table');
    tree.className = 'comment-tree';
    const treeBody = document.createElement('tbody');
    const cRoot = buildCommentRow({
      id: 'c1',
      indent: 0,
      author: 'op_alice',
      text: 'Welcome to the thread!',
      fadeClass: 'c00',
    });
    const cChild = buildCommentRow({
      id: 'c2',
      indent: 1,
      author: 'op_alice',
      text: 'Great point here.',
      fadeClass: 'c00',
    });
    const cFaded = buildCommentRow({
      id: 'c3',
      indent: 0,
      author: 'troll',
      text: 'Downvoted flamebait',
      fadeClass: 'c5A',
    });
    const cFadedReply = buildCommentRow({
      id: 'c4',
      indent: 1,
      author: 'responder',
      text: 'Reply to faded comment',
      fadeClass: 'c00',
    });
    treeBody.append(cRoot, cChild, cFaded, cFadedReply);
    tree.append(treeBody);
    document.body.append(fatitem, tree);

    cleanups.push(enforceStrictTrustedTypes());

    const store = inMemoryStore({
      'v2/sites': { hackernews: true },
      'v2/hackernews/anonymous/options': {
        hn_keywords: 'crypto\n',
        hn_hide_faded_comments: true,
        hn_max_comment_depth: '0',
        hn_highlight_op: true,
      },
    });
    const platform: Platform = {
      build: 'test',
      store,
      installPageWorld: () => Promise.resolve(),
      setBadge: () => undefined,
      onOpenOptions: () => () => undefined,
    };

    await startSite(hackernewsSite, platform);
    await Promise.resolve();

    // Focal story inside `table.fatitem` is NEVER hidden even when it matches story keywords.
    expect(focal1.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Mixed-case `c5A` comment and its child subtree are hidden.
    expect(cFaded.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(cFadedReply.getAttribute(HIDDEN_ATTR)).toBe('none');

    // OP badge is added to `op_alice`'s root AND depth-collapsed reply comments without `.clicky`.
    const opBadge = cRoot.querySelector(`[${OWN_ATTR}="hn-op-badge"]`);
    expect(opBadge?.textContent).toBe('OP');
    expect(opBadge?.classList.contains('clicky')).toBe(false);
    expect(cChild.querySelector(`[${OWN_ATTR}="hn-op-badge"]`)?.textContent).toBe('OP');

    // Story floating dock stays unmounted on `/item` pages so the comment bar owns the page.
    expect(document.querySelector(`[${OWN_ATTR}="hn-feed-dock"]`)).toBeNull();

    // Depth-0 auto-collapse hides `cChild` locally and attaches a non-`.clicky` toggle button.
    expect(cChild.getAttribute(HIDDEN_ATTR)).toBe('none');
    const toggleBtn = cRoot.querySelector<HTMLButtonElement>(
      `button[${OWN_ATTR}="hn-collapse-toggle"]`,
    );
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn?.classList.contains('clicky')).toBe(false);
    expect(toggleBtn?.textContent).toBe('[+1 reply]');

    // Clicking the local toggle reveals `cChild` without touching HN's `.coll`/`.noshow` classes.
    toggleBtn?.click();
    expect(cChild.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(cRoot.classList.contains('coll')).toBe(false);
    expect(toggleBtn?.textContent).toBe('[hide replies]');

    // Unified inline comment filter bar mounts above `table.comment-tree` with faded chip & Show all pause.
    const commentBar = document.querySelector(`[${OWN_ATTR}="hn-comments-bar"]`);
    expect(commentBar).not.toBeNull();
    expect(commentBar?.nextElementSibling).toBe(tree);
    expect(commentBar?.textContent).toContain('1 faded');

    const revealBtn = commentBar?.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="hn-comments-reveal"]`,
    );
    expect(revealBtn?.textContent).toBe('Show all');
    revealBtn?.click();
    expect(revealBtn?.textContent).toBe('Resume');
    expect(cFaded.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(cFadedReply.getAttribute(HIDDEN_ATTR)).toBeNull();

    // After reading aids rebuild in the microtask, `hn_max_comment_depth: '0'` attaches
    // a local `[+1 reply]` collapse toggle onto the newly revealed depth-0 `cFaded` row.
    await Promise.resolve();
    expect(
      cFaded.querySelector<HTMLButtonElement>(`button[${OWN_ATTR}="hn-collapse-toggle"]`)
        ?.textContent,
    ).toBe('[+1 reply]');
    expect(cFadedReply.getAttribute(HIDDEN_ATTR)).toBe('none');

    revealBtn?.click();
    await Promise.resolve();
    expect(cFaded.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(cFadedReply.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(cFaded.querySelector(`button[${OWN_ATTR}="hn-collapse-toggle"]`)).toBeNull();

    // Turning off `hn_comments_show_filter_bar` while paused unmounts the bar and auto-resumes hiding.
    revealBtn?.click();
    expect(cFaded.getAttribute(HIDDEN_ATTR)).toBeNull();
    await store.set('v2/hackernews/anonymous/options', {
      hn_keywords: 'crypto\n',
      hn_hide_faded_comments: true,
      hn_max_comment_depth: '0',
      hn_highlight_op: true,
      hn_comments_show_filter_bar: false,
    });
    expect(document.querySelector(`[${OWN_ATTR}="hn-comments-bar"]`)).toBeNull();
    expect(cFaded.getAttribute(HIDDEN_ATTR)).toBe('none');
  });
});
