// Shared Document fullscreen suspension coordinator for Studio backdrops,
// foreground layers, click emitters, and reactive signals.
//
// While any element in the document is in DOM fullscreen (e.g. a YouTube video
// player), live backdrops and viewport overlays are occluded by the browser's
// top layer. Keeping GPU-promoted canvases, ResizeObserver backing-store
// reallocations, and WAAPI layers active across fullscreen entry/exit directly
// collides with Chromium's Windows DirectComposition swapchain handoff and can
// freeze presentation until the window is minimized and restored.
//
// Suspending immediately on fullscreen entry and holding suspension briefly
// across fullscreen exit lets the browser finish tearing down the fullscreen
// hardware video overlay and present a clean windowed frame before backdrops
// resume (typically reusing the pre-fullscreen canvas dimensions with zero
// reallocation).

type FullscreenDocument = Document & {
  readonly webkitFullscreenElement?: Element | null;
};

/**
 * Grace window (ms) after exiting fullscreen before unhiding and resuming GPU
 * backdrop/foreground layers, keeping Chromium's fullscreen-to-windowed
 * DirectComposition swapchain handoff free of competing canvas allocations.
 */
export const FULLSCREEN_EXIT_SETTLE_MS = 220;

const FULLSCREEN_EVENTS = ['fullscreenchange', 'webkitfullscreenchange'] as const;

/** True when any element in `doc` is currently presented via the DOM Fullscreen API. */
export function isDocumentFullscreen(doc: Document | null | undefined): boolean {
  if (!doc) {
    return false;
  }
  const fsDoc = doc as FullscreenDocument;
  return Boolean(fsDoc.fullscreenElement ?? fsDoc.webkitFullscreenElement);
}

interface FullscreenMonitor {
  suspended: boolean;
  settleTimer: ReturnType<typeof setTimeout> | undefined;
  settleRaf: number;
  readonly listeners: Set<(suspended: boolean) => void>;
  readonly onFullscreenChange: () => void;
}

const monitors = new WeakMap<Document, FullscreenMonitor>();

function cancelSettle(doc: Document, mon: FullscreenMonitor): void {
  if (mon.settleTimer !== undefined) {
    clearTimeout(mon.settleTimer);
    mon.settleTimer = undefined;
  }
  if (mon.settleRaf !== 0) {
    const win = doc.defaultView ?? globalThis;
    win.cancelAnimationFrame?.(mon.settleRaf);
    mon.settleRaf = 0;
  }
}

function notifyMonitor(mon: FullscreenMonitor, next: boolean): void {
  if (mon.suspended === next) {
    return;
  }
  mon.suspended = next;
  for (const listener of [...mon.listeners]) {
    if (!mon.listeners.has(listener)) {
      continue;
    }
    try {
      listener(next);
    } catch {
      // Isolate individual subscriber failures.
    }
  }
}

function getOrCreateMonitor(doc: Document): FullscreenMonitor {
  let mon = monitors.get(doc);
  if (mon) {
    return mon;
  }
  const listeners = new Set<(suspended: boolean) => void>();
  const onFullscreenChange = (): void => {
    const active = monitors.get(doc);
    if (!active) {
      return;
    }
    if (isDocumentFullscreen(doc)) {
      cancelSettle(doc, active);
      notifyMonitor(active, true);
      return;
    }
    if (!active.suspended || active.settleTimer !== undefined || active.settleRaf !== 0) {
      return;
    }
    active.settleTimer = setTimeout(() => {
      active.settleTimer = undefined;
      if (isDocumentFullscreen(doc)) {
        return;
      }
      const win = doc.defaultView ?? globalThis;
      const resume = (): void => {
        active.settleRaf = 0;
        if (!isDocumentFullscreen(doc)) {
          notifyMonitor(active, false);
        }
      };
      if (!doc.hidden && typeof win.requestAnimationFrame === 'function') {
        active.settleRaf = win.requestAnimationFrame(resume);
      } else {
        resume();
      }
    }, FULLSCREEN_EXIT_SETTLE_MS);
  };
  mon = {
    suspended: isDocumentFullscreen(doc),
    settleTimer: undefined,
    settleRaf: 0,
    listeners,
    onFullscreenChange,
  };
  monitors.set(doc, mon);
  for (const evt of FULLSCREEN_EVENTS) {
    doc.addEventListener(evt, onFullscreenChange, { passive: true });
  }
  return mon;
}

/**
 * True while `doc` is in DOM fullscreen or finishing its brief post-fullscreen
 * compositor settle window.
 */
export function isFullscreenSuspended(doc: Document | null | undefined): boolean {
  if (!doc) {
    return false;
  }
  const mon = monitors.get(doc);
  return mon ? mon.suspended : isDocumentFullscreen(doc);
}

/**
 * Subscribes `listener` to fullscreen suspension transitions for `doc` using one
 * ref-counted `fullscreenchange` monitor per `Document`. Returns an unsubscribe
 * callback that cleans up listeners and timers when the last subscriber leaves.
 */
export function watchFullscreenSuspension(
  doc: Document,
  listener: (suspended: boolean) => void,
): () => void {
  const mon = getOrCreateMonitor(doc);
  mon.listeners.add(listener);
  return () => {
    mon.listeners.delete(listener);
    if (mon.listeners.size === 0 && monitors.get(doc) === mon) {
      cancelSettle(doc, mon);
      for (const evt of FULLSCREEN_EVENTS) {
        doc.removeEventListener(evt, mon.onFullscreenChange);
      }
      monitors.delete(doc);
    }
  };
}
