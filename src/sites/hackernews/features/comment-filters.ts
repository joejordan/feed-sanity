// Hacker News comment tree filtering and reading aids:
// - Unified `createDomItemStream` + `createItemFilterController` with automatic
//   `cascadeHide` for flat indent-encoded comment subtrees (faded/downvoted
//   comments, keyword blocklist, and muted authors)
// - Optional inline filter bar above the comment tree or comment list morphing into
//   a compact lower-right dock on scroll (`ScopeFilterInstrument`)
// - Local depth auto-collapse toggle (never calling HN's `toggleCollapse` or
//   using `.clicky`) and `[OP]` author highlight badges

import type { OptionSpec } from '../../../core/options';
import type { Scope } from '../../../core/scope';
import type { FilterableItem } from '../../../features/shared/item-filters';
import type { ScopeHideReason } from '../../../features/shared/page-tally';
import type { QuickToggleSpec } from '../../../features/shared/quick-toggles';
import { addStyle } from '../../../core/dom';
import { watchOptionChange } from '../../../core/options';
import { HIDDEN_ATTR, hideElement, OWN_ATTR } from '../../../core/surface';
import { parseKeywords } from '../../../features/shared/apply-filter-outcome';
import { createItemFilterController } from '../../../features/shared/item-filters';
import { createDomItemStream } from '../../../features/shared/item-stream';
import {
  buildQuickToggleOptionSpecs,
  createQuickToggleGroup,
} from '../../../features/shared/quick-toggles';
import { createScopeFilterHost } from '../../../features/shared/scope-filter-bar';
import {
  collectCommentSubtree,
  findCommentAuthorLink,
  readCommentDepth,
  readCommentFadeLevel,
  readStoryOpAuthor,
} from '../comments';
import { defineHackerNewsFeature } from '../feature';
import { HN_COMMENT_ROW } from '../selectors';

const COMMENT_FILTER_STYLE_ID = 'feed_sanity_hn_comment_filters';
// `#hnmain` has no cell padding, so the bar needs its own side margin.
const COMMENT_FILTER_CSS = `
tr.athing[${HIDDEN_ATTR}="none"] + tr.spacer { display: none !important; }
.fs-rf-bar[${OWN_ATTR}="hn-comments-bar"] { margin-inline: 8px; }
`.trim();

const COMMENT_UI_STYLE_ID = 'feed_sanity_hn_comment_ui';
const COMMENT_UI_CSS = `
.fs-hn-op-badge {
  display: inline-block;
  margin-left: 4px;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 9px;
  font-weight: 700;
  line-height: 1.4;
  vertical-align: middle;
  background: var(--fs-host-accent, #ff6600);
  color: var(--fs-host-accent-text, #ffffff);
}
.fs-hn-expand-btn {
  display: inline;
  margin-left: 6px;
  padding: 0 4px;
  border: 1px solid currentColor;
  border-radius: 3px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 9px;
  cursor: pointer;
  opacity: 0.85;
}
.fs-hn-expand-btn:hover {
  opacity: 1;
}
`.trim();

interface HackerNewsComment extends FilterableItem {
  readonly depth: number;
  readonly fadeLevel: number;
  readonly authorLink: HTMLAnchorElement | null;
  readonly authorLower: string | null;
  readonly readBodyLower: () => string;
}

function parseMaxDepth(value: string): number | null {
  if (value === 'all') {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function attachCollapseToggle(
  scope: Scope,
  doc: Document,
  row: HTMLElement,
  subtree: readonly HTMLElement[],
): void {
  const comhead = row.querySelector('span.comhead');
  if (!comhead) {
    return;
  }
  let collapsed = true;
  const releaseFns: Array<() => void> = [];
  const btn = doc.createElement('button');
  btn.type = 'button';
  // Intentionally never uses `.clicky` so HN's document click handler ignores it.
  btn.className = 'fs-hn-expand-btn';
  btn.setAttribute(OWN_ATTR, 'hn-collapse-toggle');

  const setCollapsed = (nextCollapsed: boolean): void => {
    collapsed = nextCollapsed;
    for (const fn of releaseFns.splice(0)) {
      fn();
    }
    if (collapsed) {
      for (const desc of subtree) {
        releaseFns.push(hideElement(scope, desc));
      }
    }
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.textContent = collapsed
      ? `[+${subtree.length} ${subtree.length === 1 ? 'reply' : 'replies'}]`
      : '[hide replies]';
  };

  btn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    setCollapsed(!collapsed);
  });
  setCollapsed(true);
  comhead.append(btn);
  scope.add(() => btn.remove());
}

const COMMENT_TOGGLES: readonly QuickToggleSpec<HackerNewsComment>[] = [
  {
    id: 'faded',
    optionKey: 'hn_hide_faded_comments',
    section: 'Comments',
    group: 'Comment Filtering',
    title: 'Hide downvoted comments',
    description:
      'Hide flagged or downvoted comments (faded gray text) together with their reply subtrees.',
    keywords: ['downvoted', 'faded', 'troll', 'gray', 'comments'],
    default: false,
    reason: 'faded',
    matches: (comment) => comment.fadeLevel > 0,
  },
];

const COMMENT_FILTER_OPTIONS: Record<string, OptionSpec> = {
  ...buildQuickToggleOptionSpecs(COMMENT_TOGGLES),
  hn_max_comment_depth: {
    section: 'Comments',
    group: 'Comment Filtering',
    title: 'Auto-collapse deep replies',
    description:
      'Visually collapse reply subtrees beyond this nesting depth locally without saving to your HN account.',
    keywords: ['collapse', 'depth', 'top-level', 'replies', 'tree'],
    default: 'all',
    choices: [
      { value: 'all', label: 'Show all depths' },
      { value: '0', label: 'Top-level comments only' },
      { value: '1', label: 'Up to 1 reply level' },
      { value: '2', label: 'Up to 2 reply levels' },
      { value: '3', label: 'Up to 3 reply levels' },
    ],
  },
  hn_highlight_op: {
    section: 'Comments',
    group: 'Reading Aids',
    title: 'Highlight OP comments',
    description: 'Show an [OP] badge next to comments written by the story submitter.',
    keywords: ['op', 'author', 'submitter', 'badge', 'highlight'],
    default: false,
  },
  hn_comments_show_filter_bar: {
    section: 'Comments',
    group: 'Reading Aids',
    title: 'Show inline comment filter bar',
    description:
      'Display a compact filter bar above comments while any comment filter is on, morphing into a lower-right dock on scroll.',
    keywords: ['bar', 'dock', 'toolbar', 'reveal', 'comments', 'counter'],
    default: true,
  },
  hn_comment_keywords: {
    section: 'Comments',
    group: 'Comment Filtering',
    advanced: true,
    title: 'Hide comments matching keywords',
    description:
      'Hide comments containing any listed phrase (one per line) along with their reply subtrees.',
    keywords: ['mute', 'keywords', 'comments', 'blocklist'],
    default: '',
    multiline: true,
  },
  hn_muted_commenters: {
    section: 'Comments',
    group: 'Comment Filtering',
    advanced: true,
    title: 'Mute comment authors',
    description:
      'Hide comments from these Hacker News usernames (one per line, case-insensitive) and their subtrees.',
    keywords: ['mute', 'author', 'user', 'block', 'comments'],
    default: '',
    multiline: true,
  },
};

function parseCommentRow(row: HTMLElement): HackerNewsComment | null {
  if (row.hasAttribute(OWN_ATTR)) {
    return null;
  }
  const body = row.querySelector('div.commtext');
  const authorLink = findCommentAuthorLink(row);
  const author = authorLink?.textContent?.trim();
  let cachedBodyLower: string | undefined;
  const readBodyLower = (): string => {
    cachedBodyLower ??= (body?.textContent ?? '').toLowerCase();
    return cachedBodyLower;
  };
  return {
    element: row,
    id: row.id || null,
    depth: readCommentDepth(row),
    fadeLevel: readCommentFadeLevel(row, body),
    authorLink,
    authorLower: author ? author.toLowerCase() : null,
    readBodyLower,
  };
}

export default defineHackerNewsFeature({
  id: 'hn_comment_filters',
  options: COMMENT_FILTER_OPTIONS,
  setup({ page, options, data, scope, badge }) {
    scope.add(addStyle(COMMENT_FILTER_STYLE_ID, COMMENT_FILTER_CSS, page.doc));

    let maxDepth = parseMaxDepth(String(options.get('hn_max_comment_depth') ?? 'all'));
    let highlightOp = options.get('hn_highlight_op') === true;
    let showFilterBar = options.get('hn_comments_show_filter_bar') === true;
    let rawKeywords = String(options.get('hn_comment_keywords') ?? '');
    let commentKeywords = parseKeywords(rawKeywords);
    let rawMuted = String(options.get('hn_muted_commenters') ?? '');
    let mutedAuthors = new Set(parseKeywords(rawMuted));

    const commentStream = createDomItemStream<HackerNewsComment>({
      logName: 'hn-comments',
      env: page.env,
      target: page.locate(HN_COMMENT_ROW),
      parse: parseCommentRow,
    });

    const syncFiltering = (): void => {
      controller.sync();
      barHost.flush();
    };

    const toggles = createQuickToggleGroup(options, scope, COMMENT_TOGGLES, {
      onAfterToggle: () => controller.setPaused(false),
      onChange: () => syncFiltering(),
    });

    const controller = createItemFilterController<HackerNewsComment, ScopeHideReason | null>({
      source: commentStream,
      data,
      scope,
      badge,
      itemNoun: 'comment',
      pierceShadow: false,
      useCustomFilters: false,
      hasBuiltInRules: () =>
        toggles.hasActive() || commentKeywords.length > 0 || mutedAuthors.size > 0,
      shouldBuiltInHide: (comment) => {
        if (mutedAuthors.size > 0 && comment.authorLower && mutedAuthors.has(comment.authorLower)) {
          return 'keyword';
        }
        const toggleReason = toggles.match(comment);
        if (toggleReason !== null) {
          return toggleReason;
        }
        if (commentKeywords.length > 0) {
          const text = comment.readBodyLower();
          if (commentKeywords.some((kw) => text.includes(kw))) {
            return 'keyword';
          }
        }
        return null;
      },
      cascadeHide: (comment) => collectCommentSubtree(comment.element, comment.depth),
      classifyHidden: (_comment, result) => (result.builtInReason === 'faded' ? 'other' : 'custom'),
    });

    const barHost = createScopeFilterHost({
      doc: page.doc,
      scope,
      controller,
      config: {
        mode: 'bar-and-dock',
        tagPrefix: 'hn-comments',
        popoverId: 'fs-hn-comments-popover',
        nounSingular: 'comment',
        nounPlural: 'comments',
        scopeTitle: 'Comment',
        mountInline: (bar) => {
          const list = page.locate(HN_COMMENT_ROW).first(page.doc)?.closest('table');
          if (!list) {
            return false;
          }
          if (list.id === 'hnmain') {
            // `/threads` rows sit directly in the page table, below an empty `#bigbox` cell.
            const cell = list.querySelector('#bigbox > td');
            cell?.append(bar);
            return cell !== null;
          }
          list.before(bar);
          return true;
        },
      },
      shouldMount: () =>
        controller.hasActiveRules() && page.locate(HN_COMMENT_ROW).first(page.doc) !== null,
      canSchedule: () => showFilterBar,
      getExtraState: () => ({
        extraToggles: toggles.dockItems(),
      }),
    });

    // Reading aids (`[OP]` badges and local max-depth collapse toggles) stay cleanly
    // decoupled from comment hiding so they never run watchers when disabled and
    // only rebuild when the comment list, reading-aid options, or hidden state changes.
    const trackedComments = new Map<HTMLElement, HackerNewsComment>();
    let aidsWatchScope: Scope | undefined;
    let aidsRenderScope: Scope | undefined;
    let aidsScheduled = false;
    let lastAidsVersion = -1;
    let lastAidsPaused = false;

    const hasReadingAids = (): boolean => highlightOp || maxDepth !== null;

    const collectVisibleSubtree = (rootRow: HTMLElement, rootDepth: number): HTMLElement[] => {
      const visible: HTMLElement[] = [];
      let cursor = rootRow.nextElementSibling;
      while (cursor) {
        if (cursor.localName === 'tr' && cursor.classList.contains('comtr')) {
          const desc = cursor as HTMLElement;
          const depth = trackedComments.get(desc)?.depth ?? readCommentDepth(desc);
          if (depth <= rootDepth) {
            break;
          }
          if (!desc.hasAttribute(HIDDEN_ATTR)) {
            visible.push(desc);
          }
        }
        cursor = cursor.nextElementSibling;
      }
      return visible;
    };

    const renderReadingAids = (): void => {
      aidsRenderScope?.dispose();
      aidsRenderScope = undefined;
      if (
        scope.disposed ||
        !aidsWatchScope ||
        aidsWatchScope.disposed ||
        !hasReadingAids() ||
        trackedComments.size === 0
      ) {
        return;
      }
      const nextScope = aidsWatchScope.child();
      aidsRenderScope = nextScope;
      lastAidsVersion = controller.ledger.version;
      lastAidsPaused = controller.isPaused();

      const opAuthor = highlightOp ? readStoryOpAuthor(page.doc)?.toLowerCase() : null;
      const pendingCollapses: Array<readonly [HTMLElement, HTMLElement[]]> = [];
      for (const [row, comment] of trackedComments) {
        if (!row.isConnected || row.hasAttribute(HIDDEN_ATTR)) {
          continue;
        }
        if (opAuthor && comment.authorLower === opAuthor && comment.authorLink) {
          const opBadge = page.doc.createElement('span');
          opBadge.className = 'fs-hn-op-badge';
          opBadge.setAttribute(OWN_ATTR, 'hn-op-badge');
          opBadge.textContent = 'OP';
          comment.authorLink.after(opBadge);
          nextScope.add(() => opBadge.remove());
        }
        if (maxDepth !== null && comment.depth === maxDepth) {
          const subtree = collectVisibleSubtree(row, maxDepth);
          if (subtree.length > 0) {
            pendingCollapses.push([row, subtree]);
          }
        }
      }
      // Attach depth-collapse toggles AFTER the `[OP]` pass so collapsing an ancestor
      // does not mark deeper OP replies hidden before they receive their `[OP]` badge.
      for (const [row, subtree] of pendingCollapses) {
        attachCollapseToggle(nextScope, page.doc, row, subtree);
      }
    };

    const scheduleReadingAids = (): void => {
      if (aidsScheduled || scope.disposed || !hasReadingAids()) {
        return;
      }
      aidsScheduled = true;
      queueMicrotask(() => {
        aidsScheduled = false;
        if (!scope.disposed) {
          renderReadingAids();
        }
      });
    };

    const syncReadingAids = (): void => {
      if (!hasReadingAids()) {
        aidsWatchScope?.dispose();
        aidsWatchScope = undefined;
        return;
      }
      if (!aidsWatchScope && !scope.disposed) {
        aidsWatchScope = scope.child();
        aidsWatchScope.add(addStyle(COMMENT_UI_STYLE_ID, COMMENT_UI_CSS, page.doc));
        aidsWatchScope.add(
          commentStream.onAdd((comment) => {
            trackedComments.set(comment.element, comment);
            scheduleReadingAids();
          }),
        );
        if (commentStream.onUpdate) {
          aidsWatchScope.add(
            commentStream.onUpdate((comment) => {
              trackedComments.set(comment.element, comment);
              scheduleReadingAids();
            }),
          );
        }
        aidsWatchScope.add(
          commentStream.onRemove((comment) => {
            if (trackedComments.delete(comment.element)) {
              scheduleReadingAids();
            }
          }),
        );
        aidsWatchScope.add(() => {
          aidsRenderScope = undefined;
          lastAidsVersion = -1;
          trackedComments.clear();
        });
      }
      scheduleReadingAids();
    };

    // Only rebuild reading aids when comment hidden state or pause state actually changed.
    scope.add(
      controller.onFlush(() => {
        if (
          hasReadingAids() &&
          (controller.ledger.version !== lastAidsVersion ||
            controller.isPaused() !== lastAidsPaused)
        ) {
          scheduleReadingAids();
        }
      }),
    );

    // During initial HTML streaming, re-run subtree hiding & reading aids once the
    // full flat comment table is parsed so children arriving after a filtered parent hide too.
    if (page.doc.readyState === 'loading') {
      const onReady = (): void => {
        if (!scope.disposed) {
          commentStream.reparse();
          if (controller.hasActiveRules()) {
            syncFiltering();
          }
          scheduleReadingAids();
        }
      };
      page.doc.addEventListener('DOMContentLoaded', onReady, { once: true });
      scope.add(() => page.doc.removeEventListener('DOMContentLoaded', onReady));
    }

    watchOptionChange(options, scope, 'hn_max_comment_depth', (val) => {
      const next = parseMaxDepth(String(val ?? 'all'));
      if (next === maxDepth) {
        return;
      }
      maxDepth = next;
      syncReadingAids();
    });
    watchOptionChange(options, scope, 'hn_highlight_op', (val) => {
      const next = val === true;
      if (next === highlightOp) {
        return;
      }
      highlightOp = next;
      syncReadingAids();
    });
    watchOptionChange(options, scope, 'hn_comments_show_filter_bar', (val) => {
      const next = val === true;
      if (next === showFilterBar) {
        return;
      }
      showFilterBar = next;
      barHost.flush();
    });
    watchOptionChange(options, scope, 'hn_comment_keywords', (val) => {
      const nextRaw = String(val ?? '');
      if (nextRaw === rawKeywords) {
        return;
      }
      rawKeywords = nextRaw;
      commentKeywords = parseKeywords(rawKeywords);
      syncFiltering();
    });
    watchOptionChange(options, scope, 'hn_muted_commenters', (val) => {
      const nextRaw = String(val ?? '');
      if (nextRaw === rawMuted) {
        return;
      }
      rawMuted = nextRaw;
      mutedAuthors = new Set(parseKeywords(rawMuted));
      syncFiltering();
    });

    syncFiltering();
    syncReadingAids();
  },
});
