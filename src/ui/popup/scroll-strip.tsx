import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { previewLeaveProps, scrollBehavior, UiIcon } from '../primitives';

export interface ScrollStripProps {
  readonly ariaLabel: string;
  /** Extra class for the scrolling track, which lays out the buttons. */
  readonly className?: string;
  /** Runs when the pointer or focus leaves the buttons, including onto a scroll arrow. */
  readonly onLeave?: () => void;
  readonly children: ReactNode;
}

const ITEM_SELECTOR = 'button:not([disabled])';
/** Share of the visible width one arrow click scrolls, so an item stays in view as an anchor. */
const PAGE_FRACTION = 0.75;
const MOVE_KEYS: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

function getStripItems(track: HTMLElement | null): HTMLElement[] {
  return [...(track?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? [])];
}

/**
 * One row of buttons that scrolls sideways. The row is a single tab stop: Left, Right,
 * Home and End move between its buttons. Edges with more content fade out and show an
 * arrow, which is how a mouse without sideways scrolling gets to the rest. The vertical
 * wheel is left alone so it keeps scrolling the menu.
 */
export function ScrollStrip({ ariaLabel, className, onLeave, children }: ScrollStripProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  /** The button the user last focused, which Tab returns to while it is still there. */
  const tabStopRef = useRef<HTMLElement | null>(null);
  /** The button that has `tabIndex` 0 right now. */
  const tabbableRef = useRef<HTMLElement | null>(null);
  const [more, setMore] = useState({ start: false, end: false });

  const measure = useCallback((): void => {
    const track = trackRef.current;
    if (!track) {
      return;
    }
    const start = track.scrollLeft > 1;
    const end = track.scrollLeft + track.clientWidth < track.scrollWidth - 1;
    setMore((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);

  // Sync roving tabindex and edge fades whenever the rendered children change.
  useEffect(() => {
    void children;
    const all = getStripItems(trackRef.current);
    const tabStop =
      (tabStopRef.current && all.includes(tabStopRef.current) ? tabStopRef.current : undefined) ??
      all.find((item) => item.getAttribute('aria-pressed') === 'true') ??
      all[0];
    for (const item of all) {
      const tabIndex = item === tabStop ? 0 : -1;
      if (item.tabIndex !== tabIndex) {
        item.tabIndex = tabIndex;
      }
    }
    tabbableRef.current = tabStop ?? null;
    measure();
  }, [children, measure]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver !== 'function') {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, [measure]);

  const moveFocus = (event: {
    readonly key: string;
    readonly altKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly target: EventTarget | null;
    readonly preventDefault: () => void;
  }): void => {
    // Leave every other key alone, and shortcuts such as Alt+Left to the browser.
    if (!MOVE_KEYS.has(event.key) || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const all = getStripItems(trackRef.current);
    const current = all.indexOf(event.target as HTMLElement);
    if (current === -1) {
      return;
    }
    const targets: Readonly<Record<string, number>> = {
      ArrowLeft: current - 1,
      ArrowRight: current + 1,
      Home: 0,
      End: all.length - 1,
    };
    event.preventDefault();
    all[targets[event.key] ?? -1]?.focus();
  };

  const page = (direction: -1 | 1): void => {
    const track = trackRef.current;
    track?.scrollBy?.({
      left: direction * track.clientWidth * PAGE_FRACTION,
      behavior: scrollBehavior(),
    });
  };

  return (
    <div
      className="qp-strip"
      data-more-start={more.start ? 'true' : undefined}
      data-more-end={more.end ? 'true' : undefined}
    >
      <div
        ref={trackRef}
        className={className ? `qp-strip-track ${className}` : 'qp-strip-track'}
        role="group"
        aria-label={ariaLabel}
        onScroll={measure}
        onKeyDown={moveFocus}
        onFocusCapture={(event) => {
          const item = (event.target as HTMLElement).closest<HTMLElement>(ITEM_SELECTOR);
          if (!item) {
            return;
          }
          tabStopRef.current = item;
          if (item !== tabbableRef.current) {
            if (tabbableRef.current) {
              tabbableRef.current.tabIndex = -1;
            }
            item.tabIndex = 0;
            tabbableRef.current = item;
          }
        }}
        {...(onLeave ? previewLeaveProps(onLeave) : {})}
      >
        {children}
      </div>
      {/* Pointer-only helpers: keyboard and screen-reader users move with the arrow keys. */}
      {(['start', 'end'] as const).map((side) => (
        <button
          key={side}
          type="button"
          className="qp-strip-arrow"
          data-side={side}
          tabIndex={-1}
          aria-hidden="true"
          hidden={!more[side]}
          // Keeps focus where it is: this button is hidden from assistive technology.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => page(side === 'start' ? -1 : 1)}
        >
          <UiIcon name="chevronRight" size={12} />
        </button>
      ))}
    </div>
  );
}
