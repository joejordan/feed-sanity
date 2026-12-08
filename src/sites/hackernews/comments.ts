// Pure DOM helpers for Hacker News's flat, indent-encoded comment tree
// (`table.comment-tree tr.athing.comtr`) and quirks-mode fade classes.

/**
 * HN's comment downvote fade ladder from normal (`c00`, level 0) to most
 * heavily faded (`cdd`, level 9). Markup uses mixed case (`c5A`, `c9C`, ...)
 * while quirks-mode CSS matches ASCII case-insensitively, so JS always
 * compares lowercased class tokens.
 */
export const HN_FADE_CLASSES = [
  'c00',
  'c5a',
  'c73',
  'c82',
  'c88',
  'c9c',
  'cae',
  'cbe',
  'cce',
  'cdd',
] as const;

const FADE_LEVEL_BY_CLASS: ReadonlyMap<string, number> = new Map(
  HN_FADE_CLASSES.map((cls, index) => [cls, index]),
);

const COMMENT_AUTHOR_SELECTOR = 'span.comhead a[href^="user?id="]';

/** Reads a comment row's nesting depth from `td.ind[indent]`, defaulting to `0`. */
export function readCommentDepth(row: Element): number {
  const raw = row.querySelector('td.ind')?.getAttribute('indent');
  if (raw === null || raw === undefined) {
    return 0;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * Reads a comment's fade level (`0` for normal `c00`, `1..9` for increasingly
 * downvoted `c5A`..`cDD`), comparing class names ASCII case-insensitively so
 * quirks-mode mixed-case markup (`c5A`, `c9C`) is always recognized.
 */
export function readCommentFadeLevel(row: Element, body?: Element | null): number {
  const commtext = body === undefined ? row.querySelector('div.commtext') : body;
  if (!commtext) {
    return 0;
  }
  for (const token of commtext.classList) {
    const level = FADE_LEVEL_BY_CLASS.get(token.toLowerCase());
    if (level !== undefined) {
      return level;
    }
  }
  return 0;
}

/** Returns a comment row's author `<a>` element inside `span.comhead`, if present. */
export function findCommentAuthorLink(row: Element): HTMLAnchorElement | null {
  return row.querySelector<HTMLAnchorElement>(COMMENT_AUTHOR_SELECTOR);
}

/** Reads a comment's author username from `span.comhead a[href^="user?id="]`. */
export function readCommentAuthor(row: Element): string | null {
  return findCommentAuthorLink(row)?.textContent?.trim() || null;
}

/** Reads the story OP's username from `table.fatitem` on an item page. */
export function readStoryOpAuthor(doc: Document): string | null {
  return doc.querySelector('table.fatitem a[href^="user?id="]')?.textContent?.trim() || null;
}

/**
 * Collects all descendant comment rows belonging to `rootRow`'s subtree: every
 * immediately following sibling `tr.comtr` whose `td.ind[indent]` is strictly
 * greater than `rootRow`'s indent. Never mutates the DOM or calls HN's
 * `toggleCollapse` (which writes collapse state to the user's account).
 */
export function collectCommentSubtree(rootRow: Element, rootDepth?: number): HTMLElement[] {
  const baseDepth = rootDepth ?? readCommentDepth(rootRow);
  const descendants: HTMLElement[] = [];
  let cursor = rootRow.nextElementSibling;
  while (cursor) {
    if (cursor.localName === 'tr' && cursor.classList.contains('comtr')) {
      if (readCommentDepth(cursor) <= baseDepth) {
        break;
      }
      if (cursor instanceof HTMLElement) {
        descendants.push(cursor);
      }
    }
    cursor = cursor.nextElementSibling;
  }
  return descendants;
}
