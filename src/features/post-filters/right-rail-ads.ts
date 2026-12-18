import type { Scope } from '../../core/scope';
import type { FacebookPage } from '../../facebook/feature';
import { pageWatcher } from '../../core/page-watcher';
import { hideElement } from '../../core/surface';
import { RAIL_CHECKED, RIGHT_RAIL } from '../../facebook/selectors';
import {
  isRightRailSponsoredDom,
  isRightRailSponsoredHeadingOnly,
  rightRailSponsoredHeadings,
  rightRailUnits,
} from '../../facebook/sponsored';

/** Tight initial retry schedule to catch SSR -> React fiber hydration quickly without polling. */
const RETRY_DELAYS_MS = [80, 120, 180, 260, 400, 600, 900] as const;

function isEmptyElement(el: Element): boolean {
  return el.childElementCount === 0 && (el.textContent?.trim().length ?? 0) === 0;
}

/**
 * Hides Sponsored ad units in Facebook's Home right rail (including the right
 * rail mounted on alternate feeds), leaving Birthdays and other cards intact.
 * Runs until `scope` is disposed, which restores every hidden card.
 */
export function watchRightRailAds(
  page: Pick<FacebookPage, 'bridge' | 'locate' | 'watch'>,
  scope: Scope,
  onAdHidden?: (unit: Element) => void,
): void {
  const settled = new WeakSet<Element>();
  const inFlight = new WeakSet<Element>();
  const retries = new WeakMap<Element, number>();
  const retryTimers = new Map<Element, ReturnType<typeof setTimeout>>();

  const clearRetry = (unit: Element): void => {
    const timer = retryTimers.get(unit);
    if (timer !== undefined) {
      clearTimeout(timer);
      retryTimers.delete(unit);
    }
  };

  const hideAndSettle = (el: Element): void => {
    clearRetry(el);
    settled.add(el);
    hideElement(scope, el);
  };

  const maybeMarkRailChecked = (rail: Element, knownUnits?: readonly Element[]): void => {
    if (scope.disposed || !rail.isConnected || rail.hasAttribute(RAIL_CHECKED)) {
      return;
    }
    const units = knownUnits ?? rightRailUnits(rail);
    if (units.length === 0) {
      return;
    }
    let hasContent = false;
    for (const unit of units) {
      if (inFlight.has(unit) || retryTimers.has(unit)) {
        return;
      }
      if (!hasContent && (settled.has(unit) || !isEmptyElement(unit))) {
        hasContent = true;
      }
    }
    if (hasContent) {
      rail.setAttribute(RAIL_CHECKED, '');
    }
  };

  const hideSponsoredUnit = (unit: Element, headingOnly: boolean): void => {
    hideAndSettle(unit);
    if (!headingOnly) {
      // Collapse a paired "Sponsored" header sibling inside the same unit list.
      // Any trailing empty 1px divider is collapsed declaratively via CSS (`:empty`)
      // so empty React Suspense placeholders are never permanently hidden.
      const prev = unit.previousElementSibling;
      if (prev && !settled.has(prev) && isRightRailSponsoredHeadingOnly(prev)) {
        hideAndSettle(prev);
      }
      onAdHidden?.(unit);
    }
  };

  const inspectUnit = (unit: Element, rail: Element): void => {
    if (
      scope.disposed ||
      settled.has(unit) ||
      inFlight.has(unit) ||
      !unit.isConnected ||
      unit.childElementCount === 0
    ) {
      return;
    }
    // Fast synchronous SSR detection so ads hide before React attaches fibers.
    if (isRightRailSponsoredHeadingOnly(unit)) {
      hideSponsoredUnit(unit, true);
      return;
    }
    if (isRightRailSponsoredDom(unit)) {
      hideSponsoredUnit(unit, false);
      return;
    }
    if (retryTimers.has(unit)) {
      return;
    }
    inFlight.add(unit);
    void page.bridge
      .rightRailSponsored(unit)
      .then((sponsored) => {
        inFlight.delete(unit);
        if (scope.disposed) {
          return;
        }
        if (settled.has(unit) || !unit.isConnected) {
          maybeMarkRailChecked(rail);
          return;
        }
        if (sponsored === true) {
          hideSponsoredUnit(unit, isRightRailSponsoredHeadingOnly(unit));
          maybeMarkRailChecked(rail);
          return;
        }
        if (sponsored === false) {
          // Only cache a negative answer once the card has rendered text;
          // empty Suspense placeholders may still resolve into an ad unit.
          if ((unit.textContent?.trim().length ?? 0) > 0) {
            settled.add(unit);
          }
          maybeMarkRailChecked(rail);
          return;
        }
        // Null means React has not attached a fiber to this SSR node yet.
        const attempt = retries.get(unit) ?? 0;
        const delayMs = RETRY_DELAYS_MS[attempt];
        if (delayMs === undefined) {
          maybeMarkRailChecked(rail);
          return;
        }
        retries.set(unit, attempt + 1);
        const timer = setTimeout(() => {
          retryTimers.delete(unit);
          if (!scope.disposed) {
            inspectUnit(unit, rail);
            maybeMarkRailChecked(rail);
          }
        }, delayMs);
        retryTimers.set(unit, timer);
      })
      .catch(() => {
        inFlight.delete(unit);
        maybeMarkRailChecked(rail);
      });
  };

  const inspectRail = (rail: Element): void => {
    const units = rightRailUnits(rail);
    if (units.length === 0) {
      return;
    }
    for (const unit of units) {
      inspectUnit(unit, rail);
    }
    for (const heading of rightRailSponsoredHeadings(rail, settled)) {
      hideAndSettle(heading);
    }
    maybeMarkRailChecked(rail, units);
  };

  const isInsideSettled = (node: Node, rail: Element): boolean => {
    let cur: Element | null = node instanceof Element ? node : node.parentElement;
    while (cur && cur !== rail) {
      if (settled.has(cur)) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  };

  const rails = new Set<Element>();
  const queued = new WeakSet<Element>();
  let stopTree: (() => void) | undefined;

  const scheduleInspect = (rail: Element): void => {
    if (queued.has(rail)) {
      return;
    }
    queued.add(rail);
    queueMicrotask(() => {
      queued.delete(rail);
      if (!scope.disposed && rail.isConnected) {
        inspectRail(rail);
      }
    });
  };

  const syncTreeWatch = (): void => {
    if (rails.size > 0 && !stopTree) {
      stopTree = pageWatcher.watchTree({
        added: (node) => {
          for (const rail of rails) {
            if (rail.contains(node)) {
              if (!isInsideSettled(node, rail)) {
                scheduleInspect(rail);
              }
              break;
            }
          }
        },
      });
    } else if (rails.size === 0 && stopTree) {
      stopTree();
      stopTree = undefined;
    }
  };

  const stopWatch = page.watch(page.locate(RIGHT_RAIL), {
    added: (rail) => {
      rails.add(rail);
      syncTreeWatch();
      inspectRail(rail);
    },
    removed: (rail) => {
      rail.removeAttribute(RAIL_CHECKED);
      rails.delete(rail);
      syncTreeWatch();
    },
  });
  scope.add(() => {
    stopWatch();
    stopTree?.();
    stopTree = undefined;
    for (const rail of rails) {
      rail.removeAttribute(RAIL_CHECKED);
    }
    rails.clear();
    for (const timer of retryTimers.values()) {
      clearTimeout(timer);
    }
    retryTimers.clear();
  });
}
