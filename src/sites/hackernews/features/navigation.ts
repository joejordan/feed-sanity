// Hacker News navigation, layout, and keyboard shortcuts:
// - Default front page redirect (`/` or `/news` -> `/best`, `/newest`, `/front`, `/active`)
// - Open external story links in new tabs (reversible)
// - Widen `#hnmain` past 85% for comfortable widescreen reading
// - Keyboard navigation (`j`/`k` step items, `o`/`Enter` open story, `c` open comments,
//   `x` visually toggle comment subtree locally without triggering HN's `.clicky` handler)

import { addStyle, isEditableTarget } from '../../../core/dom';
import { watchOptionScope } from '../../../core/options';
import { HIDDEN_ATTR, hideElement, OWN_ATTR } from '../../../core/surface';
import { collectCommentSubtree } from '../comments';
import { defineHackerNewsFeature } from '../feature';
import { HN_COMMENT_ROW, HN_STORY_ROW } from '../selectors';
import { findStoryCommentsLink, findStoryTitleLink, findSubtextRow } from '../stories';
import { isHackerNewsHost } from '../urls';

const WIDEN_STYLE_ID = 'feed_sanity_hn_widen';
const WIDEN_CSS = `
table#hnmain {
  width: min(1200px, 96%) !important;
}
.commtext,
.toptext {
  max-width: 78ch;
}
`.trim();

const KEYNAV_STYLE_ID = 'feed_sanity_hn_keynav';
const KEYNAV_ACTIVE_ATTR = 'data-feed-sanity-hn-focus';
const KEYNAV_CSS = `
tr[${KEYNAV_ACTIVE_ATTR}] {
  outline: 2px solid var(--fs-host-accent, #ff6600) !important;
  outline-offset: -2px;
}
`.trim();

const INTERACTIVE_ENTER_SELECTOR = 'a[href], button, summary, [role="button"], [role="link"]';
const STORY_TITLE_LINK_SELECTOR = 'tr.athing span.titleline > a';

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest(INTERACTIVE_ENTER_SELECTOR) !== null;
}

function parseHttpUrl(href: string | null | undefined): URL | null {
  if (!href) {
    return null;
  }
  try {
    const parsed = new URL(href, location.href);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
  } catch {
    return null;
  }
}

function isExternalHref(href: string | null): boolean {
  const parsed = parseHttpUrl(href);
  return parsed !== null && !isHackerNewsHost(parsed.hostname);
}

function isVisibleRow(el: HTMLElement): boolean {
  return (
    el.isConnected && el.getAttribute(HIDDEN_ATTR) !== 'none' && !el.classList.contains('noshow')
  );
}

/** Walks sibling rows in O(1) hops to find the next or previous visible matching row. */
function stepSiblingRow(
  current: HTMLElement,
  forward: boolean,
  rowClass: string,
): HTMLElement | null {
  let cursor = forward ? current.nextElementSibling : current.previousElementSibling;
  while (cursor) {
    if (
      cursor instanceof HTMLElement &&
      cursor.localName === 'tr' &&
      cursor.classList.contains(rowClass) &&
      isVisibleRow(cursor)
    ) {
      return cursor;
    }
    cursor = forward ? cursor.nextElementSibling : cursor.previousElementSibling;
  }
  return null;
}

export default defineHackerNewsFeature({
  id: 'hn_navigation',
  options: {
    hn_default_landing: {
      section: 'Navigation & Layout',
      group: 'Navigation',
      title: 'Default front page',
      description:
        'Automatically redirect the bare front page (/ or /news) to another Hacker News listing.',
      keywords: ['front', 'best', 'newest', 'active', 'default', 'landing', 'redirect'],
      default: 'news',
      choices: [
        { value: 'news', label: 'Front page (default)' },
        { value: 'best', label: 'Best' },
        { value: 'newest', label: 'Newest' },
        { value: 'front', label: 'Past (Front)' },
        { value: 'active', label: 'Active' },
      ],
    },
    hn_open_in_new_tab: {
      section: 'Navigation & Layout',
      group: 'Navigation',
      title: 'Open stories in a new tab',
      description: 'Open external story links in a background/new browser tab.',
      keywords: ['tab', 'blank', 'links', 'external'],
      default: false,
    },
    hn_widen_layout: {
      section: 'Navigation & Layout',
      group: 'Layout',
      title: 'Widen page container',
      description: 'Expand the main Hacker News table beyond its fixed 85% width.',
      keywords: ['wide', 'width', 'layout', 'container'],
      default: false,
    },
    hn_keyboard_nav: {
      section: 'Navigation & Layout',
      group: 'Navigation',
      title: 'Keyboard navigation',
      description:
        'Use j/k to move between stories or comments, o/Enter to open a story, c for comments, and x to toggle a comment subtree locally.',
      keywords: ['keyboard', 'shortcuts', 'vim', 'j', 'k', 'navigation'],
      default: false,
    },
  },
  setup({ page, options, scope }) {
    options.watch('hn_default_landing', (target) => {
      if (target === 'news') {
        return;
      }
      const { pathname, search } = location;
      if ((pathname === '/' || pathname === '/news') && search === '') {
        location.replace(`/${encodeURIComponent(target)}`);
      }
    });

    watchOptionScope(options, scope, 'hn_widen_layout', (optScope) => {
      optScope.add(addStyle(WIDEN_STYLE_ID, WIDEN_CSS, page.doc));
    });

    watchOptionScope(options, scope, 'hn_open_in_new_tab', (optScope) => {
      const updated = new Map<
        HTMLAnchorElement,
        { readonly target: string | null; readonly rel: string | null }
      >();

      const patchLink = (el: Element): void => {
        if (!(el instanceof HTMLAnchorElement) || updated.has(el)) {
          return;
        }
        if (!isExternalHref(el.getAttribute('href'))) {
          return;
        }
        updated.set(el, {
          target: el.getAttribute('target'),
          rel: el.getAttribute('rel'),
        });
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
      };

      optScope.add(
        page.watch(STORY_TITLE_LINK_SELECTOR, {
          added: patchLink,
        }),
      );
      optScope.add(() => {
        for (const [link, prev] of updated) {
          if (prev.target === null) {
            link.removeAttribute('target');
          } else {
            link.setAttribute('target', prev.target);
          }
          if (prev.rel === null) {
            link.removeAttribute('rel');
          } else {
            link.setAttribute('rel', prev.rel);
          }
        }
        updated.clear();
      });
    });

    watchOptionScope(options, scope, 'hn_keyboard_nav', (optScope) => {
      optScope.add(addStyle(KEYNAV_STYLE_ID, KEYNAV_CSS, page.doc));

      let focused: HTMLElement | null = null;
      const collapsedReleases = new Map<HTMLElement, Array<() => void>>();

      const setFocused = (next: HTMLElement | null): void => {
        if (focused && focused !== next) {
          focused.removeAttribute(KEYNAV_ACTIVE_ATTR);
        }
        focused = next;
        if (focused) {
          focused.setAttribute(KEYNAV_ACTIVE_ATTR, '1');
          focused.scrollIntoView?.({ block: 'nearest' });
        }
      };

      const findEdgeRow = (first: boolean): HTMLElement | null => {
        const hasComments = page.doc.querySelector('table.comment-tree') !== null;
        const rows = page
          .locate(hasComments ? HN_COMMENT_ROW : HN_STORY_ROW)
          .all(page.doc)
          .filter((el): el is HTMLElement => el instanceof HTMLElement && isVisibleRow(el));
        return first ? (rows[0] ?? null) : (rows.at(-1) ?? null);
      };

      const toggleLocalCollapse = (row: HTMLElement): void => {
        // When `hn_comment_filters` already attached a local depth-collapse button,
        // delegate to it so both triggers share a single ref-counted collapse state.
        const commentToggle = row.querySelector<HTMLButtonElement>(
          `button[${OWN_ATTR}="hn-collapse-toggle"]`,
        );
        const existing = collapsedReleases.get(row);
        if (existing) {
          for (const release of existing) {
            release();
          }
          collapsedReleases.delete(row);
          if (!commentToggle) {
            return;
          }
        }
        if (commentToggle) {
          commentToggle.click();
          return;
        }
        const subtree = collectCommentSubtree(row);
        if (subtree.length === 0) {
          return;
        }
        collapsedReleases.set(
          row,
          subtree.map((desc) => hideElement(optScope, desc)),
        );
      };

      const onKeyDown = (event: KeyboardEvent): void => {
        if (
          event.defaultPrevented ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          isEditableTarget(event.target)
        ) {
          return;
        }
        const { key } = event;
        if (key === 'j' || key === 'k') {
          const forward = key === 'j';
          let next: HTMLElement | null;
          if (focused && isVisibleRow(focused)) {
            const rowClass = focused.classList.contains('comtr') ? 'comtr' : 'submission';
            next = stepSiblingRow(focused, forward, rowClass) ?? focused;
          } else {
            next = findEdgeRow(forward);
          }
          if (next) {
            event.preventDefault();
            setFocused(next);
          }
          return;
        }
        if (!focused || !isVisibleRow(focused)) {
          return;
        }
        if (key === 'x' && focused.classList.contains('comtr')) {
          event.preventDefault();
          toggleLocalCollapse(focused);
          return;
        }
        if (
          (key === 'o' || (key === 'Enter' && !isInteractiveTarget(event.target))) &&
          focused.classList.contains('submission')
        ) {
          const link = findStoryTitleLink(focused);
          const url = parseHttpUrl(link?.getAttribute('href'));
          if (url) {
            event.preventDefault();
            if (options.get('hn_open_in_new_tab') && !isHackerNewsHost(url.hostname)) {
              globalThis.open(url.href, '_blank', 'noopener,noreferrer');
            } else {
              location.assign(url.href);
            }
          }
          return;
        }
        if (key === 'c' && focused.classList.contains('submission')) {
          const commentsLink = findStoryCommentsLink(findSubtextRow(focused));
          const url = parseHttpUrl(commentsLink?.getAttribute('href'));
          if (url) {
            event.preventDefault();
            location.assign(url.href);
          }
        }
      };

      page.doc.addEventListener('keydown', onKeyDown);
      optScope.add(() => {
        page.doc.removeEventListener('keydown', onKeyDown);
        if (focused) {
          focused.removeAttribute(KEYNAV_ACTIVE_ATTR);
          focused = null;
        }
        collapsedReleases.clear();
      });
    });
  },
});
