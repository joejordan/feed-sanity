// Automatically marks outer layout wrapper ancestors (`data-fs-shell`) between
// `<body>` and semantic landmarks (`main`, `[role="main"]`, columns, cards) so
// Studio backdrops shine through without brittle per-site `> div > div` chains.

import type { SurfaceSelectors } from './types';
import { isOwnUiElement, SHELL_ATTR } from '../surface';
import {
  DEFAULT_POPUPS,
  DEFAULT_SHELL_LANDMARKS,
  resolveOverlayScopes,
} from '../theme-effects/surfaces';
import { splitMediaPreserveSelectors } from './types';

const SHELL_SYNC_DEBOUNCE_MS = 60;

interface SelectorGroup {
  readonly basic: string;
  readonly hasList: readonly string[];
}

function compileSelectorGroup(selectors: readonly string[]): SelectorGroup {
  const unique = [...new Set(selectors)];
  return {
    basic: unique.filter((sel) => !sel.includes(':has(')).join(', '),
    hasList: unique.filter((sel) => sel.includes(':has(')),
  };
}

function matchesGroup(el: Element, group: SelectorGroup): boolean {
  if (group.basic) {
    try {
      if (el.matches(group.basic)) {
        return true;
      }
    } catch {
      // Invalid or unsupported selector syntax on host engine.
    }
  }
  for (const hasSel of group.hasList) {
    try {
      if (el.matches(hasSel)) {
        return true;
      }
    } catch {
      // Older engines without `:has()` support skip only that rule.
    }
  }
  return false;
}

function hasDescendantInGroup(el: Element, group: SelectorGroup): boolean {
  if (el.childElementCount === 0) {
    return false;
  }
  if (group.basic) {
    try {
      if (el.querySelector(group.basic) !== null) {
        return true;
      }
    } catch {
      // Invalid or unsupported selector syntax on host engine.
    }
  }
  for (const hasSel of group.hasList) {
    try {
      if (el.querySelector(hasSel) !== null) {
        return true;
      }
    } catch {
      // Older engines without `:has()` support skip only that rule.
    }
  }
  return false;
}

function forEachInGroup(doc: Document, group: SelectorGroup, visit: (el: Element) => void): void {
  if (!doc.body) {
    return;
  }
  if (group.basic) {
    try {
      for (const el of doc.body.querySelectorAll(group.basic)) {
        visit(el);
      }
    } catch {
      // Ignore invalid selector group.
    }
  }
  for (const hasSel of group.hasList) {
    try {
      for (const el of doc.body.querySelectorAll(hasSel)) {
        visit(el);
      }
    } catch {
      // Ignore unsupported `:has()` rule.
    }
  }
}

export interface BackdropShellManager {
  readonly sync: () => void;
  readonly scheduleSync: (isActive: () => boolean) => void;
  readonly isSyncScheduled: () => boolean;
  readonly clear: () => void;
  readonly isSyncedForBody: () => boolean;
  readonly matchesAnchor: (el: Element) => boolean;
  readonly hasStructuralAnchor: (el: Element) => boolean;
  readonly isInsideContainedSurface: (el: Element) => boolean;
  readonly pruneRemoved: (el: Element) => void;
}

/** Manages `data-fs-shell` ancestor transparency markers for active Studio backdrops. */
export function createBackdropShellManager(
  doc: Document,
  surfaces: SurfaceSelectors | undefined,
  mediaPreserveSelectors?: readonly string[],
  onMarked?: (added: readonly Element[]) => void,
): BackdropShellManager {
  // Always keep semantic overlay/dialog scopes and popup cards as hard traversal boundaries
  // so modal centering frames and floating menus are never marked `data-fs-shell`.
  const popupBoundaries = [
    ...resolveOverlayScopes(surfaces),
    ...DEFAULT_POPUPS,
    ...(surfaces?.popups ?? []),
  ];
  const structuralSurfaces = [
    ...(surfaces?.columns ?? []),
    ...(surfaces?.leafCards ?? []),
    ...(surfaces?.softSurfaces ?? []),
  ];
  const contentSurfaces = [...new Set([...structuralSurfaces, ...(surfaces?.feedCards ?? [])])];
  const preservedBases = splitMediaPreserveSelectors(mediaPreserveSelectors).allBases;
  const popupGroup = compileSelectorGroup(popupBoundaries);
  const opaqueSurfaceGroup = compileSelectorGroup([
    ...contentSurfaces,
    ...(surfaces?.searchContainers ?? []),
    ...preservedBases,
  ]);
  const landmarkAnchorGroup = compileSelectorGroup(DEFAULT_SHELL_LANDMARKS);
  // Declared `transparentShell` landmarks (e.g. `[role="feed"]`) also anchor ancestor
  // traversal so opaque wrappers nested between `[role="main"]` and the feed shell (such as
  // per-group/page wash containers) become transparent even when no feed card selectors match.
  const structuralParentAnchors = [
    ...structuralSurfaces,
    ...(surfaces?.transparentShell ?? []),
    ...(surfaces?.shellAnchors ?? []),
  ];
  const parentAnchors = [...structuralParentAnchors, ...(surfaces?.feedCards ?? [])];
  const parentAnchorGroup = compileSelectorGroup(parentAnchors);
  const allAnchorGroup = compileSelectorGroup([...DEFAULT_SHELL_LANDMARKS, ...parentAnchors]);
  const feedCardSet = new Set(surfaces?.feedCards ?? []);
  const feedCardGroup = compileSelectorGroup(surfaces?.feedCards ?? []);
  // Structural anchors exclude high-churn `feedCards` (even if also listed in
  // `softSurfaces`, e.g. Instagram `article`) so virtualized feed unmounts do
  // not trigger full-document `sync()` scans on every scroll step.
  const structuralAnchorGroup =
    feedCardSet.size > 0
      ? compileSelectorGroup([
          ...DEFAULT_SHELL_LANDMARKS,
          ...structuralParentAnchors.filter((sel) => !feedCardSet.has(sel)),
        ])
      : allAnchorGroup;

  // Popups (hard traversal boundaries), preserved media theaters, and leaf cards cannot wrap new outer shell ancestors.
  const containedSurfaceSelector = compileSelectorGroup([
    ...popupBoundaries,
    ...preservedBases,
    ...(surfaces?.feedCards ?? []),
    ...(surfaces?.leafCards ?? []),
  ]).basic;
  const markedShells = new Set<Element>();
  let shellSyncTimer: ReturnType<typeof setTimeout> | undefined;
  let shellsSyncedForBody = false;

  const cancelSync = (): void => {
    if (shellSyncTimer !== undefined) {
      clearTimeout(shellSyncTimer);
      shellSyncTimer = undefined;
    }
  };

  const sync = (): void => {
    if (!doc.body) {
      return;
    }
    cancelSync();
    shellsSyncedForBody = true;
    const visited = new Set<Element>();
    const blocked = new Set<Element>();
    const nextMarked = new Set<Element>();

    const markAncestors = (start: Element | null): void => {
      if (!start || start === doc.body || start === doc.documentElement || visited.has(start)) {
        return;
      }
      const path: Element[] = [];
      let abortedByBoundary = false;
      for (
        let cur: Element | null = start;
        cur && cur !== doc.body && cur !== doc.documentElement;
        cur = cur.parentElement
      ) {
        if (blocked.has(cur)) {
          abortedByBoundary = true;
          break;
        }
        if (visited.has(cur)) {
          break;
        }
        if (isOwnUiElement(cur) || matchesGroup(cur, popupGroup)) {
          blocked.add(cur);
          visited.add(cur);
          abortedByBoundary = true;
          break;
        }
        path.push(cur);
      }
      if (abortedByBoundary) {
        for (const el of path) {
          blocked.add(el);
          visited.add(el);
        }
        return;
      }
      for (const el of path) {
        visited.add(el);
        if (!matchesGroup(el, opaqueSurfaceGroup)) {
          nextMarked.add(el);
        }
      }
    };

    forEachInGroup(doc, landmarkAnchorGroup, (landmark) => {
      // When a site omits declarative `surfaces`, `compileBackdropRevealCss` paints
      // `main` / `[role="main"]` as fallback translucent cards, so only mark wrappers above them.
      markAncestors(surfaces ? landmark : landmark.parentElement);
    });
    forEachInGroup(doc, parentAnchorGroup, (surface) => {
      markAncestors(surface.parentElement);
    });

    for (const prev of markedShells) {
      if (!prev.isConnected || !nextMarked.has(prev)) {
        prev.removeAttribute(SHELL_ATTR);
        markedShells.delete(prev);
      }
    }
    let added: Element[] | undefined;
    for (const el of nextMarked) {
      if (!markedShells.has(el)) {
        el.setAttribute(SHELL_ATTR, '');
        markedShells.add(el);
        if (onMarked) {
          added ??= [];
          added.push(el);
        }
      }
    }
    if (added) {
      onMarked?.(added);
    }
  };

  return {
    sync,
    scheduleSync(isActive) {
      if (shellSyncTimer !== undefined || !isActive()) {
        return;
      }
      shellSyncTimer = setTimeout(() => {
        shellSyncTimer = undefined;
        if (!isActive()) {
          return;
        }
        sync();
      }, SHELL_SYNC_DEBOUNCE_MS);
    },
    isSyncScheduled: () => shellSyncTimer !== undefined,
    clear() {
      cancelSync();
      shellsSyncedForBody = false;
      for (const el of markedShells) {
        el.removeAttribute(SHELL_ATTR);
      }
      markedShells.clear();
    },
    isSyncedForBody: () => shellsSyncedForBody,
    matchesAnchor: (el) => matchesGroup(el, allAnchorGroup),
    hasStructuralAnchor(el) {
      if (matchesGroup(el, structuralAnchorGroup)) {
        return true;
      }
      // Virtualized feed cards are removed continuously on scroll; skip subtree scans inside them.
      if (el.childElementCount === 0 || matchesGroup(el, feedCardGroup)) {
        return false;
      }
      return hasDescendantInGroup(el, structuralAnchorGroup);
    },
    isInsideContainedSurface(el) {
      if (!containedSurfaceSelector || !el.parentElement) {
        return false;
      }
      try {
        return el.parentElement.closest(containedSurfaceSelector) !== null;
      } catch {
        return false;
      }
    },
    pruneRemoved(el) {
      const removedSelf = markedShells.delete(el);
      if (removedSelf) {
        el.removeAttribute(SHELL_ATTR);
      }
      // `watchTree.removed` only reports the topmost removed element, so sweep
      // tracked shells whenever a container subtree leaves the document.
      if (markedShells.size > 0 && (removedSelf || el.childElementCount > 0)) {
        for (const prev of markedShells) {
          if (!prev.isConnected) {
            prev.removeAttribute(SHELL_ATTR);
            markedShells.delete(prev);
          }
        }
      }
    },
  };
}
