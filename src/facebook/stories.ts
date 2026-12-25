import type { Locate, Locator } from '../core/locator';
import { isOwnUiElement } from '../core/surface';
import { STORY_CARD, STORY_ID, STORY_MENU, STORY_STRIP, VIDEO_CONTROL } from './selectors';

// How the stories viewer is built, as recorded in docs/facebook-notes.md under
// "The stories viewer". A story's picture, video or photo, is inside its
// card (`STORY_CARD`). The header's buttons on the right, the menu button
// and the pause and play button among them, lie over the top of the card
// but outside it, so they are found from the card by where they are on the
// screen.

/** How many levels above a story card the search for its header goes. */
const MAX_HEADER_LEVELS = 6;

/** How many levels above the menu button the search for the pause button goes. */
const MAX_BUTTON_LEVELS = 4;

/** How far apart, in pixels, two edges can be to count as touching. */
const TOUCHING = 2;

/** The tallest, in pixels, that an empty strip along a card's bottom edge can be to count as Facebook's. */
const MAX_STRIP_HEIGHT = 24;

/** True on `/stories/` and the pages under it, the stories viewer. Reads only the path. */
const onStoriesPage = (): boolean => /^\/stories(?:\/|$)/.test(location.pathname);

/** The story card `element` is in, or null when it is in none or the page is not a stories page. */
export function storyCardOf(element: Element, locate: Locate): HTMLElement | null {
  if (!onStoriesPage()) {
    return null;
  }
  const card = locate(STORY_CARD).closest(element);
  return card instanceof HTMLElement ? card : null;
}

/**
 * The first element `locator` finds under `start` or the elements above it,
 * up to `levels` levels, for which `keep` is true, and the element it was
 * found under.
 */
function findUp(
  start: Element | null,
  levels: number,
  locator: Locator,
  keep: (found: Element) => boolean,
): { root: Element; found: Element } | null {
  let node = start;
  for (let level = 0; node && level < levels; level++) {
    const found = locator.all(node).find(keep);
    if (found) {
      return { root: node, found };
    }
    node = node.parentElement;
  }
  return null;
}

/** A story card's header: the menu button, and the element that holds it and the card. */
export interface StoryHeader {
  readonly root: Element;
  readonly menu: Element;
}

/** True when `button` lies over the top quarter of `card`, as a header's buttons do. */
const overTop = (button: DOMRect, card: DOMRect): boolean => {
  const middle = button.left + button.width / 2;
  return (
    button.width > 0 &&
    middle >= card.left &&
    middle <= card.right &&
    button.top >= card.top &&
    button.top <= card.top + card.height / 4
  );
};

/** The header last found for each card, used again while its menu button still lies over the card's top. */
const headers = new WeakMap<Element, StoryHeader>();

/**
 * The header of the story in `card`: the nearest element above the card
 * that holds a menu button lying over the card's top. Null when there is
 * none within a few levels. Reads layout.
 */
export function storyHeaderOf(card: Element, locate: Locate): StoryHeader | null {
  const box = card.getBoundingClientRect();
  const known = headers.get(card);
  if (
    known?.root.contains(card) &&
    known.root.contains(known.menu) &&
    overTop(known.menu.getBoundingClientRect(), box)
  ) {
    return known;
  }
  const hit = findUp(card.parentElement, MAX_HEADER_LEVELS, locate(STORY_MENU), (menu) =>
    overTop(menu.getBoundingClientRect(), box),
  );
  if (!hit) {
    headers.delete(card);
    return null;
  }
  const header = { root: hit.root, menu: hit.found };
  headers.set(card, header);
  return header;
}

/**
 * The story's own pause and play button: the control just to the left of
 * the header's menu button, with the same top and its right edge at the
 * menu button's left edge. Its label is translated, so it is found by where
 * it is. Null when it is not there. Reads layout.
 */
export function storyPauseButton(card: Element, locate: Locate): Element | null {
  const header = storyHeaderOf(card, locate);
  if (!header) {
    return null;
  }
  const { menu } = header;
  const edge = menu.getBoundingClientRect();
  const hit = findUp(menu.parentElement, MAX_BUTTON_LEVELS, locate(VIDEO_CONTROL), (found) => {
    if (found === menu || found.contains(menu)) {
      return false;
    }
    const box = found.getBoundingClientRect();
    return (
      box.width > 0 &&
      Math.abs(box.top - edge.top) <= TOUCHING &&
      Math.abs(box.right - edge.left) <= TOUCHING
    );
  });
  return hit?.found ?? null;
}

/**
 * Facebook's invisible strip along the bottom edge of `picture`, the video
 * of the story in `card`, which takes the pointer there above anything this
 * project puts in the card: an empty child of the card, at least half as
 * wide as the picture, along its bottom edge, no taller than 24 pixels, that
 * takes pointer events. Null when there is none. Reads layout and style.
 */
export function storyBottomStrip(card: Element, picture: Element, locate: Locate): Element | null {
  const box = picture.getBoundingClientRect();
  const strips = locate(STORY_STRIP);
  const strip = [...card.children].find((found) => {
    if (!strips.matches(found)) {
      return false;
    }
    const edge = found.getBoundingClientRect();
    return (
      edge.height > 0 &&
      edge.height <= MAX_STRIP_HEIGHT &&
      edge.width >= box.width / 2 &&
      Math.abs(edge.bottom - box.bottom) <= TOUCHING &&
      getComputedStyle(found).pointerEvents !== 'none'
    );
  });
  return strip ?? null;
}

/** True while the story's menu is open, when a press on the story is meant to close it. */
export function storyMenuOpen(card: Element, locate: Locate): boolean {
  return storyHeaderOf(card, locate)?.menu.getAttribute('aria-expanded') === 'true';
}

const STORIES_CHROME_SELECTOR = '[role="navigation"], [role="banner"]';
const STAGE_BOUNDARY_SELECTOR = `${STORIES_CHROME_SELECTOR}, [role="feed"]`;
const HARD_HIDDEN_SELECTOR = '[hidden]';
const ARIA_HIDDEN_SELECTOR = '[aria-hidden="true"]';
const HIDDEN_ANCESTOR_SELECTOR = `${HARD_HIDDEN_SELECTOR}, ${ARIA_HIDDEN_SELECTOR}`;
const STORY_CARD_EXCLUDED_ANCESTOR = `${STAGE_BOUNDARY_SELECTOR}, [data-pagelet="Stories"]`;
const INTERACTIVE_LEAF_SELECTOR = 'button, a, [role="button"], [role="link"]';
const SIDEBAR_CHROME_CONTENT_SELECTOR = 'h1, h2, a[href]';
const STORIES_STAGE_TRIGGER_SELECTOR = `[${STORY_ID}], [data-pagelet], [role="dialog"], [role="main"], [role="navigation"], [role="banner"], video`;

function isHiddenOrOwn(el: Element, allowAriaHidden: boolean): boolean {
  return (
    isOwnUiElement(el) ||
    el.closest(allowAriaHidden ? HARD_HIDDEN_SELECTOR : HIDDEN_ANCESTOR_SELECTOR) !== null
  );
}

function isSelfHiddenOrOwn(el: Element, allowAriaHidden: boolean): boolean {
  return (
    isOwnUiElement(el) ||
    el.hasAttribute('hidden') ||
    (!allowAriaHidden && el.getAttribute('aria-hidden') === 'true')
  );
}

function isStageBoundaryRole(el: Element): boolean {
  const role = el.getAttribute('role');
  return role === 'navigation' || role === 'banner' || role === 'feed';
}

function matchesOrContains(el: Element, selector: string): boolean {
  return el.matches(selector) || (el.childElementCount > 0 && el.querySelector(selector) !== null);
}

function hasDirectPageletChild(el: Element): boolean {
  for (const child of el.children) {
    if (child.hasAttribute('data-pagelet')) {
      return true;
    }
  }
  return false;
}

/** True when an added subtree may create or reshape Facebook's Stories stage container. */
export function isStoriesStageTrigger(el: Element): boolean {
  return matchesOrContains(el, STORIES_STAGE_TRIGGER_SELECTOR);
}

/**
 * Climbs from an anchor inside the Stories media stage to the highest stage
 * container that stays strictly outside the Stories navigation sidebar,
 * top banner, and any underlying feed. Inspects only newly added sibling
 * branches at each ancestor so `cur`'s subtree is never re-scanned.
 */
function climbToStageRoot(
  anchor: Element,
  body: Element,
  allowAriaHidden: boolean,
): Element | null {
  if (
    isHiddenOrOwn(anchor, allowAriaHidden) ||
    anchor.closest(STAGE_BOUNDARY_SELECTOR) !== null ||
    matchesOrContains(anchor, STAGE_BOUNDARY_SELECTOR)
  ) {
    return null;
  }
  const dialog = anchor.closest('[role="dialog"]');
  let cur: Element = anchor;
  while (cur.parentElement && cur.parentElement !== body) {
    if (cur === dialog) {
      break;
    }
    const parent = cur.parentElement;
    if (isOwnUiElement(parent) || isStageBoundaryRole(parent)) {
      break;
    }
    let hasBoundarySibling = false;
    for (const sibling of parent.children) {
      if (sibling !== cur && matchesOrContains(sibling, STAGE_BOUNDARY_SELECTOR)) {
        hasBoundarySibling = true;
        break;
      }
    }
    if (hasBoundarySibling) {
      break;
    }
    cur = parent;
  }
  return cur;
}

function findLatestStage(
  root: Element,
  selector: string,
  body: Element,
  allowAriaHidden: boolean,
  accept?: (el: Element) => boolean,
): Element | null {
  const nodes = root.querySelectorAll(selector);
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (!node || (accept && !accept(node))) {
      continue;
    }
    const stage = climbToStageRoot(node, body, allowAriaHidden);
    if (stage) {
      return stage;
    }
  }
  return null;
}

/**
 * Finds the outermost loading stage pane sibling beside `[role="navigation"]`
 * inside a Stories push-view `[role="dialog"]` before the first story card mounts.
 * Climbs all the way to `dialog` and keeps the highest valid split so sidebar-internal
 * headers or scrollbar tracks never hijack the stage marker.
 */
function findLoadingDialogStage(
  dialog: Element,
  nav: Element,
  allowAriaHidden: boolean,
): Element | null {
  let branch: Element | null = nav;
  let outermostCandidate: Element | null = null;
  while (branch && branch !== dialog) {
    const parent: Element | null = branch.parentElement;
    if (!parent) {
      break;
    }
    let candidate: Element | null = null;
    let count = 0;
    for (const sibling of parent.children) {
      if (
        sibling === branch ||
        isSelfHiddenOrOwn(sibling, allowAriaHidden) ||
        sibling.matches(INTERACTIVE_LEAF_SELECTOR) ||
        matchesOrContains(sibling, STORIES_CHROME_SELECTOR)
      ) {
        continue;
      }
      candidate = sibling;
      count++;
      if (count > 1) {
        break;
      }
    }
    if (
      count === 1 &&
      candidate &&
      candidate.childElementCount > 0 &&
      !matchesOrContains(candidate, SIDEBAR_CHROME_CONTENT_SELECTOR)
    ) {
      outermostCandidate = candidate;
    }
    branch = parent;
  }
  return outermostCandidate;
}

function findLoadingStageInDialog(dialog: Element, allowAriaHidden: boolean): Element | null {
  const navs = dialog.querySelectorAll('[role="navigation"]');
  for (let i = navs.length - 1; i >= 0; i--) {
    const nav = navs[i];
    if (nav && !isHiddenOrOwn(nav, allowAriaHidden) && nav.closest('[role="banner"]') === null) {
      const stage = findLoadingDialogStage(dialog, nav, allowAriaHidden);
      if (stage) {
        return stage;
      }
    }
  }
  return null;
}

function findCardStage(body: Element, allowAriaHidden: boolean): Element | null {
  return findLatestStage(
    body,
    `[${STORY_ID}]`,
    body,
    allowAriaHidden,
    (card) =>
      !isOwnUiElement(card) &&
      hasDirectPageletChild(card) &&
      card.closest(STORY_CARD_EXCLUDED_ANCESTOR) === null,
  );
}

function findDialogStage(body: Element, allowAriaHidden: boolean): Element | null {
  const dialogs = body.querySelectorAll('[role="dialog"]');
  for (let i = dialogs.length - 1; i >= 0; i--) {
    const dialog = dialogs[i];
    if (
      !dialog ||
      isHiddenOrOwn(dialog, allowAriaHidden) ||
      matchesOrContains(dialog, '[role="feed"]')
    ) {
      continue;
    }
    const stage =
      findLatestStage(
        dialog,
        'video',
        body,
        allowAriaHidden,
        (video) => video.closest(STORIES_CHROME_SELECTOR) === null,
      ) ??
      findLatestStage(dialog, '[role="main"]', body, allowAriaHidden) ??
      findLoadingStageInDialog(dialog, allowAriaHidden);
    if (stage) {
      return stage;
    }
  }
  return null;
}

/**
 * Locates Facebook's Stories viewer media stage container across both direct
 * `/stories/` loads (`[role="main"]` or its enclosing stage pane) and SPA
 * push-views opened from Home inside `div[role="dialog"]`. Within each tier,
 * prefers active non-`aria-hidden` stages and falls back to `aria-hidden="true"`
 * stages (which remain visually painted behind transient Comet modal scrims like
 * Mute/Share) before dropping to a lower tier, while always excluding `[hidden]`,
 * feeds, and unrelated modal popups.
 */
export function findStoriesStage(doc: Document = document): Element | null {
  const { body } = doc;
  if (!body) {
    return null;
  }
  return (
    findCardStage(body, false) ??
    findCardStage(body, true) ??
    findDialogStage(body, false) ??
    findDialogStage(body, true) ??
    findLatestStage(body, '[role="main"]', body, false) ??
    findLatestStage(body, '[role="main"]', body, true)
  );
}
