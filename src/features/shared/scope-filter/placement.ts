// Site-agnostic floating dock placement & viewport obstacle avoidance.
// Keeps the floating filter dock (and its anchored popover) clear of bottom-right
// host chrome such as New Chat / Messenger FABs, Grok / DM drawers, Messages pills,
// Live Chat input bars, and open Compose / Miniplayer panels.

import type {
  CompactRect,
  DockDiagnosticsSnapshot,
  DockObstacleVerdict,
} from '../../../diagnostics/schema';
import { closestAcrossShadows, parentAcrossShadows } from '../../../core/dom';
import { describeDiagnosticElement } from '../../../core/pii';
import { isOwnUiElement, OWN_ATTR, OWN_UI_TAG } from '../../../core/surface';
import { clampNumber } from './dom-controls';

const BASE_DOCK_OFFSET = 20;
const MIN_VIEWPORT_MARGIN = 16;
const OBSTACLE_GAP = 12;
const OVERLAP_PAD = 4;
const COMPACT_OBSTACLE_MAX_HEIGHT = 160;
const COMPACT_OBSTACLE_MAX_WIDTH_RATIO = 0.65;
const MAX_VERTICAL_LIFT_BOTTOM = 220;
const TALL_DRAWER_MAX_WIDTH_RATIO = 0.55;
const FALLBACK_DOCK_WIDTH = 136;
const FALLBACK_DOCK_HEIGHT = 36;
const MAX_RESOLVE_STEPS = 10;
const MAX_ANCESTOR_DEPTH = 24;
const MAX_SHADOW_PIERCE_DEPTH = 4;

const OWN_ELEMENT_SELECTOR = `[${OWN_ATTR}], ${OWN_UI_TAG}`;

const INTERACTIVE_OR_WIDGET_SELECTOR = [
  'button',
  'a[href]',
  '[role="button"]',
  '[role="link"]',
  '[role="textbox"]',
  '[role="combobox"]',
  'input',
  'textarea',
  '[contenteditable="true"]',
  '[role="dialog"]',
  '[role="complementary"]',
].join(', ');

interface ViewportBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

interface MeasuredObstacle {
  readonly element: Element;
  readonly rect: DOMRectReadOnly;
}

interface PlacementCache {
  readonly styles: Map<Element, CSSStyleDeclaration | null>;
  readonly rects: Map<Element, DOMRectReadOnly>;
  readonly classifiedHits: Map<Element, MeasuredObstacle | null>;
}

export interface DockPlacement {
  readonly right: number;
  readonly bottom: number;
  /** Measured (or fallback) height of the dock used when positioning the anchored popover. */
  readonly dockHeight: number;
  /** Host obstacle elements cleared by this placement (suitable for `ResizeObserver`). */
  readonly obstacles: readonly Element[];
  /** Number of obstacle-avoidance iterations executed for this placement. */
  readonly resolveSteps: number;
  /** True when the solver stopped because it reached `MAX_RESOLVE_STEPS`. */
  readonly hitMaxSteps: boolean;
}

export interface DockObstacleContext {
  readonly obstacleSelector?: string;
  /** Optional Shadow-piercing query (e.g. `env.queryAll`). Falls back to `doc.querySelectorAll`. */
  readonly queryObstacles?: (selector: string) => readonly Element[];
}

function isVisibleRect(rect: DOMRectReadOnly): boolean {
  return rect.width > 0 && rect.height > 0;
}

function rectsOverlap(a: ViewportBox, b: DOMRectReadOnly, pad = OVERLAP_PAD): boolean {
  return (
    a.left < b.right + pad &&
    a.right > b.left - pad &&
    a.top < b.bottom + pad &&
    a.bottom > b.top - pad
  );
}

function getCachedStyle(
  el: Element,
  view: Window & typeof globalThis,
  cache: PlacementCache,
): CSSStyleDeclaration | null {
  const cached = cache.styles.get(el);
  if (cached !== undefined) {
    return cached;
  }
  const style = typeof view.getComputedStyle === 'function' ? view.getComputedStyle(el) : null;
  cache.styles.set(el, style);
  return style;
}

function getCachedRect(el: Element, cache: PlacementCache): DOMRectReadOnly {
  const cached = cache.rects.get(el);
  if (cached) {
    return cached;
  }
  const rect = el.getBoundingClientRect();
  cache.rects.set(el, rect);
  return rect;
}

function isFullHeightSidebar(rect: DOMRectReadOnly, vh: number): boolean {
  return vh > 0 && rect.height > vh * 0.8 && rect.top <= Math.min(120, vh * 0.18);
}

function isBoundedFloatingDrawer(rect: DOMRectReadOnly, vw: number, vh: number): boolean {
  return (
    isVisibleRect(rect) &&
    rect.width <= vw * TALL_DRAWER_MAX_WIDTH_RATIO &&
    !isFullHeightSidebar(rect, vh) &&
    rect.bottom >= vh - 80
  );
}

function isFloatingObstacleRect(rect: DOMRectReadOnly, vw: number, vh: number): boolean {
  if (!isVisibleRect(rect)) {
    return false;
  }
  if (
    rect.width <= vw * COMPACT_OBSTACLE_MAX_WIDTH_RATIO &&
    rect.height <= COMPACT_OBSTACLE_MAX_HEIGHT
  ) {
    return true;
  }
  return isBoundedFloatingDrawer(rect, vw, vh);
}

function isHiddenByVisibility(
  el: Element,
  view: Window & typeof globalThis,
  cache: PlacementCache,
): boolean {
  const style = getCachedStyle(el, view, cache);
  return style !== null && (style.visibility === 'hidden' || style.display === 'none');
}

function collectSelectorObstacles(
  doc: Document,
  cache: PlacementCache,
  ctx?: DockObstacleContext,
): MeasuredObstacle[] {
  const selector = ctx?.obstacleSelector;
  if (!selector) {
    return [];
  }
  let matches: readonly Element[];
  try {
    matches = ctx.queryObstacles
      ? ctx.queryObstacles(selector)
      : [...doc.querySelectorAll(selector)];
  } catch {
    return [];
  }
  const out: MeasuredObstacle[] = [];
  for (const el of matches) {
    if (closestAcrossShadows(el, OWN_ELEMENT_SELECTOR) !== null) {
      continue;
    }
    const rect = getCachedRect(el, cache);
    if (!isVisibleRect(rect)) {
      continue;
    }
    out.push({ element: el, rect });
  }
  return out;
}

function pierceElementsFromPoint(doc: Document, px: number, py: number): Element[] {
  if (typeof doc.elementsFromPoint !== 'function') {
    return [];
  }
  const topHits = doc.elementsFromPoint(px, py);
  if (topHits.length === 0) {
    return [];
  }
  const out: Element[] = [];
  const visited = new Set<Element>();

  const pushHit = (el: Element, depth: number): void => {
    if (visited.has(el)) {
      return;
    }
    visited.add(el);
    // Descend into open ShadowRoots first so inner buttons/drawers are classified before their host.
    // `ShadowRoot.elementsFromPoint` also includes light-DOM ancestors/elements behind the host, so
    // only recurse into nodes actually belonging to `sr` to preserve front-to-back z-order & depth.
    const sr = el.shadowRoot;
    if (sr && depth < MAX_SHADOW_PIERCE_DEPTH && typeof sr.elementsFromPoint === 'function') {
      const innerHits = sr.elementsFromPoint(px, py);
      for (const inner of innerHits) {
        if (inner.getRootNode() === sr) {
          pushHit(inner, depth + 1);
        }
      }
    }
    out.push(el);
  };

  for (const hit of topHits) {
    pushHit(hit, 0);
  }
  return out;
}

function classifyHitAsFloatingObstacle(
  hit: Element,
  doc: Document,
  view: Window & typeof globalThis,
  vw: number,
  vh: number,
  cache: PlacementCache,
): MeasuredObstacle | null {
  if (
    hit === doc.body ||
    hit === doc.documentElement ||
    typeof view.getComputedStyle !== 'function'
  ) {
    return null;
  }
  const cachedHit = cache.classifiedHits.get(hit);
  if (cachedHit !== undefined) {
    return cachedHit;
  }

  let interactive: MeasuredObstacle | null = null;
  let pinned: MeasuredObstacle | null = null;
  let pinnedIsPortal = false;
  const walked: Element[] = [];

  let cur: Element | null = hit;
  for (
    let depth = 0;
    cur && cur !== doc.body && cur !== doc.documentElement && depth < MAX_ANCESTOR_DEPTH;
    depth++
  ) {
    if (isOwnUiElement(cur)) {
      for (const node of walked) {
        cache.classifiedHits.set(node, null);
      }
      cache.classifiedHits.set(cur, null);
      return null;
    }
    walked.push(cur);

    const style = getCachedStyle(cur, view, cache);
    if (!style || style.visibility === 'hidden' || style.display === 'none') {
      cache.classifiedHits.set(hit, null);
      return null;
    }
    const pos = style.position;

    if (
      !interactive &&
      style.pointerEvents !== 'none' &&
      cur.matches(INTERACTIVE_OR_WIDGET_SELECTOR)
    ) {
      const rect = getCachedRect(cur, cache);
      if (isVisibleRect(rect) && !isFullHeightSidebar(rect, vh)) {
        interactive = { element: cur, rect };
      }
    }

    if (pos === 'fixed') {
      const rect = getCachedRect(cur, cache);
      const isPortal = style.pointerEvents === 'none' || !isVisibleRect(rect);
      if (!isPortal && isFullHeightSidebar(rect, vh)) {
        // Full-height opaque fixed rail (e.g. Facebook Contacts sidebar): not a bottom-corner FAB.
        cache.classifiedHits.set(hit, null);
        return null;
      }
      pinned = { element: cur, rect };
      pinnedIsPortal = isPortal;
      break;
    }

    if (pos === 'sticky') {
      const rect = getCachedRect(cur, cache);
      if (isVisibleRect(rect) && rect.height <= COMPACT_OBSTACLE_MAX_HEIGHT) {
        pinned = { element: cur, rect };
        pinnedIsPortal = style.pointerEvents === 'none';
        break;
      }
      // Full-height sticky sidebar column: items inside it scroll with sidebar content.
      if (isFullHeightSidebar(rect, vh)) {
        cache.classifiedHits.set(hit, null);
        return null;
      }
    }

    if (
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      isFullHeightSidebar(getCachedRect(cur, cache), vh)
    ) {
      cache.classifiedHits.set(hit, null);
      return null;
    }

    cur = parentAcrossShadows(cur);
  }

  if (!pinned) {
    // Only poison every walked ancestor when we genuinely reached the document root; if the loop
    // stopped at `MAX_ANCESTOR_DEPTH`, an intermediate interactive ancestor may still reach a
    // fixed portal within `MAX_ANCESTOR_DEPTH` hops on its own walk.
    const reachedRoot = !cur || cur === doc.body || cur === doc.documentElement;
    if (reachedRoot) {
      for (const node of walked) {
        cache.classifiedHits.set(node, null);
      }
    } else {
      cache.classifiedHits.set(hit, null);
    }
    return null;
  }

  if (!pinnedIsPortal && isFloatingObstacleRect(pinned.rect, vw, vh)) {
    cache.classifiedHits.set(hit, pinned);
    return pinned;
  }

  // Transparent full-viewport portal wrapper (e.g. Facebook/X `#layers` with `pointer-events: none`):
  // clear the bounded interactive control or floating drawer rendered inside it.
  if (interactive && isFloatingObstacleRect(interactive.rect, vw, vh)) {
    cache.classifiedHits.set(hit, interactive);
    return interactive;
  }

  cache.classifiedHits.set(hit, null);
  return null;
}

function findPointObstacles(
  doc: Document,
  view: Window & typeof globalThis,
  cand: ViewportBox,
  vw: number,
  vh: number,
  cache: PlacementCache,
): MeasuredObstacle[] {
  if (typeof doc.elementsFromPoint !== 'function') {
    return [];
  }
  const midY = clampNumber(Math.round((cand.top + cand.bottom) / 2), 1, vh - 1);
  const lowY = clampNumber(Math.round(cand.bottom - 4), 1, vh - 1);
  const xs = [
    clampNumber(Math.round(cand.right - 12), 1, vw - 1),
    clampNumber(Math.round((cand.left + cand.right) / 2), 1, vw - 1),
    clampNumber(Math.round(cand.left + 12), 1, vw - 1),
  ];

  const found: MeasuredObstacle[] = [];
  const seen = new Set<Element>();

  const probeRow = (py: number): void => {
    for (const px of xs) {
      const hits = pierceElementsFromPoint(doc, px, py);
      for (const hit of hits) {
        const obstacle = classifyHitAsFloatingObstacle(hit, doc, view, vw, vh, cache);
        if (!obstacle) {
          continue;
        }
        if (!seen.has(obstacle.element) && rectsOverlap(cand, obstacle.rect)) {
          seen.add(obstacle.element);
          found.push(obstacle);
        }
        break;
      }
    }
  };

  probeRow(midY);
  if (found.length === 0 && lowY !== midY) {
    probeRow(lowY);
  }
  return found;
}

/**
 * Computes a collision-free `{ right, bottom }` viewport position for the floating
 * filter dock by checking both optional declarative `obstacleSelector` hints and
 * live viewport-pinned interactive widgets under the candidate dock footprint.
 *
 * - Compact bottom-right obstacles (FABs, New Chat/Messages buttons, collapsed drawers,
 *   Live Chat input panels) lift the dock cleanly above `rect.top + 12px` (iterating
 *   above stacked buttons).
 * - Tall right-anchored drawers (expanded DM/Messenger popups, Compose boxes, YouTube
 *   Miniplayer) shift the dock cleanly to the left of `rect.left + 12px`.
 */
function createPlacementCache(): PlacementCache {
  return {
    styles: new Map(),
    rects: new Map(),
    classifiedHits: new Map(),
  };
}

export function computeDockPlacement(
  doc: Document,
  dock?: Element | null,
  ctx?: DockObstacleContext,
): DockPlacement {
  return computeDockPlacementWithCache(doc, dock ?? null, ctx, createPlacementCache());
}

function computeDockPlacementWithCache(
  doc: Document,
  dock: Element | null,
  ctx: DockObstacleContext | undefined,
  cache: PlacementCache,
): DockPlacement {
  const view = (doc.defaultView ?? globalThis) as Window & typeof globalThis;
  const vw = view.innerWidth || 0;
  const vh = view.innerHeight || 0;
  const selectorObstacles = collectSelectorObstacles(doc, cache, ctx);

  // Synthetic DOM / unit tests without viewport dimensions: keep backward-compatible lift math.
  if (vw === 0 || vh === 0) {
    let bestBottom = BASE_DOCK_OFFSET;
    const obstacles: Element[] = [];
    for (const obs of selectorObstacles) {
      if (
        obs.rect.height <= COMPACT_OBSTACLE_MAX_HEIGHT &&
        !isHiddenByVisibility(obs.element, view, cache)
      ) {
        const lifted = clampNumber(Math.round(obs.rect.height + 16), BASE_DOCK_OFFSET, 140);
        if (lifted > bestBottom) {
          bestBottom = lifted;
        }
        obstacles.push(obs.element);
      }
    }
    return {
      right: BASE_DOCK_OFFSET,
      bottom: bestBottom,
      dockHeight: FALLBACK_DOCK_HEIGHT,
      obstacles,
      resolveSteps: 0,
      hitMaxSteps: false,
    };
  }

  const measuredDock = dock ? getCachedRect(dock, cache) : null;
  const dockW = measuredDock && measuredDock.width > 0 ? measuredDock.width : FALLBACK_DOCK_WIDTH;
  const dockH =
    measuredDock && measuredDock.height > 0 ? measuredDock.height : FALLBACK_DOCK_HEIGHT;

  let right = BASE_DOCK_OFFSET;
  let bottom = BASE_DOCK_OFFSET;
  let shiftedLeft = false;
  let resolveSteps = 0;
  const encountered = new Set<Element>();

  const shiftLeftRightFor = (obs: MeasuredObstacle): number | null => {
    if (obs.rect.width > vw * TALL_DRAWER_MAX_WIDTH_RATIO) {
      return null;
    }
    const nextRight = Math.round(vw - obs.rect.left + OBSTACLE_GAP);
    if (nextRight <= right || vw - nextRight - dockW < MIN_VIEWPORT_MARGIN) {
      return null;
    }
    return nextRight;
  };

  const tryShiftLeft = (obs: MeasuredObstacle): boolean => {
    const nextRight = shiftLeftRightFor(obs);
    if (nextRight === null) {
      return false;
    }
    right = nextRight;
    bottom = BASE_DOCK_OFFSET;
    shiftedLeft = true;
    return true;
  };

  let step = 0;
  for (; step < MAX_RESOLVE_STEPS; step++) {
    resolveSteps = step + 1;
    const cand: ViewportBox = {
      left: vw - right - dockW,
      right: vw - right,
      top: vh - bottom - dockH,
      bottom: vh - bottom,
    };

    const overlapping: MeasuredObstacle[] = [];
    const seenStep = new Set<Element>();
    for (const obs of selectorObstacles) {
      if (rectsOverlap(cand, obs.rect) && !isHiddenByVisibility(obs.element, view, cache)) {
        seenStep.add(obs.element);
        overlapping.push(obs);
      }
    }
    for (const obs of findPointObstacles(doc, view, cand, vw, vh, cache)) {
      if (!seenStep.has(obs.element)) {
        seenStep.add(obs.element);
        overlapping.push(obs);
      }
    }

    if (overlapping.length === 0) {
      break;
    }

    // Prefer resolving shiftable tall right-anchored drawers first (ignoring wide unshiftable
    // overlays so they never shadow narrower drawers or compact FABs); otherwise jump above the
    // tallest overlapping compact obstacle in a single step.
    let tallObs: MeasuredObstacle | null = null;
    let highestCompact: MeasuredObstacle | null = null;
    for (const obs of overlapping) {
      encountered.add(obs.element);
      if (obs.rect.height > COMPACT_OBSTACLE_MAX_HEIGHT) {
        if (shiftLeftRightFor(obs) !== null && (!tallObs || obs.rect.left < tallObs.rect.left)) {
          tallObs = obs;
        }
      } else if (!highestCompact || obs.rect.top < highestCompact.rect.top) {
        highestCompact = obs;
      }
    }

    if (tallObs && tryShiftLeft(tallObs)) {
      continue;
    }
    if (!highestCompact) {
      break;
    }

    const liftedBottom = Math.round(vh - highestCompact.rect.top + OBSTACLE_GAP);
    if (liftedBottom > bottom && liftedBottom <= MAX_VERTICAL_LIFT_BOTTOM) {
      bottom = liftedBottom;
      continue;
    }
    if (!shiftedLeft && tryShiftLeft(highestCompact)) {
      continue;
    }
    if (liftedBottom > bottom) {
      bottom = clampNumber(liftedBottom, bottom, MAX_VERTICAL_LIFT_BOTTOM);
    }
    break;
  }

  const maxRight = Math.max(MIN_VIEWPORT_MARGIN, Math.round(vw - dockW - MIN_VIEWPORT_MARGIN));
  const maxBottom = Math.max(MIN_VIEWPORT_MARGIN, Math.round(vh - dockH - MIN_VIEWPORT_MARGIN));

  return {
    right: clampNumber(right, MIN_VIEWPORT_MARGIN, maxRight),
    bottom: clampNumber(bottom, MIN_VIEWPORT_MARGIN, maxBottom),
    dockHeight: dockH,
    obstacles: [...encountered],
    resolveSteps,
    hitMaxSteps: step === MAX_RESOLVE_STEPS,
  };
}

function toCompactRect(rect: DOMRectReadOnly): CompactRect {
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    w: Math.round(rect.width),
    h: Math.round(rect.height),
  };
}

/**
 * Pull-based diagnostic snapshot for a mounted floating dock: captures final
 * placement, solver step budget, matched obstacle rects, and shadow-piercing
 * `elementsFromPoint` corner stack hits with classifier verdicts.
 */
export function diagnoseDockPlacement(
  doc: Document,
  dock: HTMLElement | null,
  context?: DockObstacleContext,
): Omit<DockDiagnosticsSnapshot, 'tagPrefix' | 'visible'> {
  const cache = createPlacementCache();
  const placement = computeDockPlacementWithCache(doc, dock, context, cache);
  const view = (doc.defaultView ?? globalThis) as Window & typeof globalThis;
  const vw = view.innerWidth || doc.documentElement?.clientWidth || 0;
  const vh = view.innerHeight || doc.documentElement?.clientHeight || 0;

  const matchedObstacles = placement.obstacles.slice(0, 10).map((el) => ({
    desc: describeDiagnosticElement(el),
    rect: toCompactRect(getCachedRect(el, cache)),
  }));

  const cornerStackHits: DockDiagnosticsSnapshot['cornerStackHits'][number][] = [];
  if (dock && vw > 0 && vh > 0 && typeof doc.elementsFromPoint === 'function') {
    const dockRect = getCachedRect(dock, cache);
    const points: Array<readonly [number, number]> =
      dockRect.width > 0 && dockRect.height > 0
        ? [
            [dockRect.left + 4, dockRect.top + 4],
            [dockRect.right - 4, dockRect.bottom - 4],
            [dockRect.left + dockRect.width / 2, dockRect.top + dockRect.height / 2],
          ]
        : [[vw - placement.right - 20, vh - placement.bottom - 16]];
    const seen = new Set<Element>();
    for (const [px, py] of points) {
      if (px < 0 || py < 0 || px >= vw || py >= vh) {
        continue;
      }
      for (const hit of pierceElementsFromPoint(doc, px, py).slice(0, 8)) {
        if (seen.has(hit) || cornerStackHits.length >= 12) {
          continue;
        }
        seen.add(hit);
        const rect = getCachedRect(hit, cache);
        const style = getCachedStyle(hit, view, cache);
        let verdict: DockObstacleVerdict = 'rejected:non-interactive';
        if (isOwnUiElement(hit)) {
          verdict = 'own';
        } else if (isFullHeightSidebar(rect, vh)) {
          verdict = 'rejected:full-height-sidebar';
        } else if (classifyHitAsFloatingObstacle(hit, doc, view, vw, vh, cache) !== null) {
          verdict = 'accepted';
        } else if (
          style?.pointerEvents === 'none' ||
          !isVisibleRect(rect) ||
          (rect.width >= vw * 0.9 && rect.height >= vh * 0.9)
        ) {
          verdict = 'rejected:portal';
        }
        cornerStackHits.push({
          desc: describeDiagnosticElement(hit),
          rect: toCompactRect(rect),
          verdict,
          position: style?.position ?? 'static',
          zIndex: style?.zIndex ?? 'auto',
          overflowY: style?.overflowY ?? 'visible',
        });
      }
    }
  }

  return {
    placement: {
      right: placement.right,
      bottom: placement.bottom,
      dockHeight: Math.round(placement.dockHeight),
    },
    resolveSteps: placement.resolveSteps,
    hitMaxSteps: placement.hitMaxSteps,
    matchedObstacles,
    cornerStackHits,
  };
}
