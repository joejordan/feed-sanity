// Hacker News comment tree filtering and reading aids:
// - Hide downvoted/faded comments (`c5A`..`cDD`, case-insensitive) and their subtrees
// - Visually collapse deep reply subtrees without calling HN's `toggleCollapse`
//   (which would persist collapse state to the user's HN account)
// - Hide comments by keyword or author (and their subtrees)
// - Highlight OP comments with a clean `[OP]` badge (never using `.clicky`)

import type { Scope } from '../../../core/scope';
import { addStyle } from '../../../core/dom';
import { hideElement, OWN_ATTR } from '../../../core/surface';
import { parseKeywords } from '../../../features/shared/apply-filter-outcome';
import {
  collectCommentSubtree,
  findCommentAuthorLink,
  readCommentDepth,
  readCommentFadeLevel,
  readStoryOpAuthor,
} from '../comments';
import { defineHackerNewsFeature } from '../feature';
import { HN_COMMENT_ROW } from '../selectors';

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

export default defineHackerNewsFeature({
  id: 'hn_comment_filters',
  options: {
    hn_hide_faded_comments: {
      section: 'Comments',
      group: 'Comment Filtering',
      title: 'Hide downvoted comments',
      description:
        'Hide flagged or downvoted comments (faded gray text) together with their reply subtrees.',
      keywords: ['downvoted', 'faded', 'troll', 'gray', 'comments'],
      default: false,
    },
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
  },
  setup({ page, options, scope }) {
    let hideFaded = false;
    let maxDepth: number | null = null;
    let highlightOp = false;
    let commentKeywords: string[] = [];
    let mutedAuthors = new Set<string>();

    const tracked = new Set<HTMLElement>();
    let applyScope: Scope | undefined;
    let watchStop: (() => void) | undefined;
    let readyStop: (() => void) | undefined;
    let uiStyleStop: (() => void) | undefined;
    let renderScheduled = false;

    const hasHideRule = (): boolean =>
      hideFaded || commentKeywords.length > 0 || mutedAuthors.size > 0;
    const hasUiRule = (): boolean => highlightOp || maxDepth !== null;
    const hasAnyRule = (): boolean => hasHideRule() || hasUiRule();

    const syncUiStyle = (): void => {
      if (hasUiRule() && !scope.disposed) {
        uiStyleStop ??= addStyle(COMMENT_UI_STYLE_ID, COMMENT_UI_CSS, page.doc);
      } else {
        uiStyleStop?.();
        uiStyleStop = undefined;
      }
    };

    const stopAll = (): void => {
      watchStop?.();
      watchStop = undefined;
      readyStop?.();
      readyStop = undefined;
      uiStyleStop?.();
      uiStyleStop = undefined;
      tracked.clear();
      applyScope?.dispose();
      applyScope = undefined;
    };

    const applyAll = (): void => {
      applyScope?.dispose();
      applyScope = undefined;
      if (scope.disposed || !hasAnyRule() || tracked.size === 0) {
        return;
      }

      const nextScope = scope.child();
      applyScope = nextScope;
      syncUiStyle();

      const rows = [...tracked].filter((row) => row.isConnected);
      const hiddenRows = new Set<HTMLElement>();
      const authorLinks = new Map<HTMLElement, HTMLAnchorElement | null>();

      const getAuthorLink = (row: HTMLElement): HTMLAnchorElement | null => {
        if (!authorLinks.has(row)) {
          authorLinks.set(row, findCommentAuthorLink(row));
        }
        return authorLinks.get(row) ?? null;
      };

      const hideSubtree = (rootRow: HTMLElement): void => {
        for (const el of [rootRow, ...collectCommentSubtree(rootRow)]) {
          if (!hiddenRows.has(el)) {
            hiddenRows.add(el);
            hideElement(nextScope, el);
          }
        }
      };

      if (hasHideRule()) {
        for (const row of rows) {
          if (hiddenRows.has(row)) {
            continue;
          }
          if (mutedAuthors.size > 0) {
            const author = getAuthorLink(row)?.textContent?.trim();
            if (author && mutedAuthors.has(author.toLowerCase())) {
              hideSubtree(row);
              continue;
            }
          }
          if (hideFaded || commentKeywords.length > 0) {
            const body = row.querySelector('div.commtext');
            if (hideFaded && readCommentFadeLevel(row, body) > 0) {
              hideSubtree(row);
              continue;
            }
            if (commentKeywords.length > 0 && body) {
              const text = (body.textContent ?? '').toLowerCase();
              if (commentKeywords.some((kw) => text.includes(kw))) {
                hideSubtree(row);
              }
            }
          }
        }
      }

      const opAuthor = highlightOp ? readStoryOpAuthor(page.doc)?.toLowerCase() : null;
      if (!opAuthor && maxDepth === null) {
        return;
      }

      for (const row of rows) {
        if (hiddenRows.has(row)) {
          continue;
        }
        if (opAuthor) {
          const authorLink = getAuthorLink(row);
          if (authorLink && authorLink.textContent?.trim().toLowerCase() === opAuthor) {
            const badge = page.doc.createElement('span');
            badge.className = 'fs-hn-op-badge';
            badge.setAttribute(OWN_ATTR, 'hn-op-badge');
            badge.textContent = 'OP';
            authorLink.after(badge);
            nextScope.add(() => badge.remove());
          }
        }
        if (maxDepth !== null && readCommentDepth(row) === maxDepth) {
          const subtree = collectCommentSubtree(row, maxDepth).filter(
            (desc) => !hiddenRows.has(desc),
          );
          if (subtree.length > 0) {
            attachCollapseToggle(nextScope, page.doc, row, subtree);
          }
        }
      }
    };

    const scheduleApply = (): void => {
      if (renderScheduled || scope.disposed) {
        return;
      }
      renderScheduled = true;
      queueMicrotask(() => {
        renderScheduled = false;
        if (!scope.disposed) {
          applyAll();
        }
      });
    };

    const syncWatcher = (): void => {
      if (!hasAnyRule()) {
        stopAll();
        return;
      }
      syncUiStyle();
      if (!watchStop) {
        watchStop = page.watch(page.locate(HN_COMMENT_ROW), {
          added: (el) => {
            if (el instanceof HTMLElement && !el.hasAttribute(OWN_ATTR)) {
              tracked.add(el);
              scheduleApply();
            }
          },
          removed: (el) => {
            if (el instanceof HTMLElement && tracked.delete(el)) {
              scheduleApply();
            }
          },
        });
        if (!readyStop && page.doc.readyState === 'loading') {
          const onReady = (): void => {
            readyStop?.();
            readyStop = undefined;
            scheduleApply();
          };
          page.doc.addEventListener('DOMContentLoaded', onReady, { once: true });
          readyStop = () => page.doc.removeEventListener('DOMContentLoaded', onReady);
        }
      }
      scheduleApply();
    };

    scope.add(stopAll);

    let ready = false;
    const syncIfReady = (): void => {
      if (ready) {
        syncWatcher();
      }
    };

    options.watch('hn_hide_faded_comments', (next) => {
      hideFaded = next;
      syncIfReady();
    });
    options.watch('hn_max_comment_depth', (next) => {
      maxDepth = parseMaxDepth(next);
      syncIfReady();
    });
    options.watch('hn_highlight_op', (next) => {
      highlightOp = next;
      syncIfReady();
    });
    options.watch('hn_comment_keywords', (next) => {
      commentKeywords = parseKeywords(next);
      syncIfReady();
    });
    options.watch('hn_muted_commenters', (next) => {
      mutedAuthors = new Set(parseKeywords(next));
      syncIfReady();
    });

    ready = true;
    syncWatcher();
  },
});
