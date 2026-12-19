// Lazy-loaded, Shadow-DOM-isolated interactive element picker for Diagnostics
// Phase 2 ("Pinpoint broken element"). Strict Trusted Types compliance (zero
// innerHTML), rAF-throttled passive pointermove hit-testing piercing open Shadow
// DOM, GPU-composited highlight box, and AbortSignal-safe cleanup.

import { pierceElementsFromPoint } from '../core/dom';
import { describeDiagnosticElement } from '../core/pii';
import { isOwnUiElement, OWN_ATTR, OWN_UI_TAG } from '../core/surface';

export interface PickedElementResult {
  readonly element: Element;
  readonly x: number;
  readonly y: number;
}

const PICKER_CSS = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483646;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
.fs-pick-box {
  position: fixed;
  top: 0;
  left: 0;
  box-sizing: border-box;
  border: 2px solid #38bdf8;
  background: rgba(56, 189, 248, 0.16);
  border-radius: 4px;
  pointer-events: none;
  display: none;
  will-change: transform, width, height;
  box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.45);
}
.fs-pick-hud {
  position: fixed;
  top: 14px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.94);
  color: #f8fafc;
  border: 1px solid rgba(56, 189, 248, 0.55);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  font-size: 12.5px;
  line-height: 1.3;
  pointer-events: auto;
  white-space: nowrap;
}
.fs-pick-target {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  color: #7dd3fc;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.fs-pick-cancel {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.4);
  background: rgba(30, 41, 59, 0.9);
  color: #f8fafc;
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 11.5px;
  cursor: pointer;
}
.fs-pick-cancel:hover {
  background: rgba(51, 65, 85, 0.95);
}
`;

function pickHostElementAt(doc: Document, x: number, y: number): Element | null {
  for (const hit of pierceElementsFromPoint(doc, x, y, 4, isOwnUiElement)) {
    if (hit === doc.documentElement || hit === doc.body || isOwnUiElement(hit)) {
      continue;
    }
    return hit;
  }
  return null;
}

/**
 * Starts an interactive element picker overlay on `doc`. Resolves with the
 * clicked host `Element` and viewport coordinates, or `null` if cancelled.
 */
export function pickElementForDiagnostics(
  doc: Document = document,
  signal?: AbortSignal,
): Promise<PickedElementResult | null> {
  const rootParent = doc.documentElement;
  if (!rootParent || signal?.aborted) {
    return Promise.resolve(null);
  }
  const view = (doc.defaultView ?? globalThis) as Window & typeof globalThis;

  return new Promise<PickedElementResult | null>((resolve) => {
    const host = doc.createElement(OWN_UI_TAG);
    host.setAttribute(OWN_ATTR, 'element-picker');
    const shadow = host.attachShadow({ mode: 'open' });

    const styleEl = doc.createElement('style');
    styleEl.textContent = PICKER_CSS;

    const box = doc.createElement('div');
    box.className = 'fs-pick-box';

    const hud = doc.createElement('div');
    hud.className = 'fs-pick-hud';
    hud.setAttribute('role', 'status');

    const promptSpan = doc.createElement('span');
    promptSpan.textContent = 'Click the broken element · Esc to cancel';

    const targetSpan = doc.createElement('span');
    targetSpan.className = 'fs-pick-target';

    const cancelBtn = doc.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'fs-pick-cancel';
    cancelBtn.textContent = 'Cancel';

    hud.append(promptSpan, targetSpan, cancelBtn);
    shadow.append(styleEl, box, hud);
    rootParent.append(host);

    let finished = false;
    let pendingPoint: { x: number; y: number } | null = null;
    let rafId = 0;
    let hovered: Element | null = null;

    const finish = (result: PickedElementResult | null): void => {
      if (finished) {
        return;
      }
      finished = true;
      hovered = null;
      pendingPoint = null;
      if (rafId) {
        view.cancelAnimationFrame?.(rafId);
        rafId = 0;
      }
      doc.removeEventListener('pointermove', onPointerMove, true);
      for (const evt of SUPPRESSED_POINTER_EVENTS) {
        doc.removeEventListener(evt, onSuppressPointer, true);
      }
      doc.removeEventListener('click', onClick, true);
      doc.removeEventListener('keydown', onKeyDown, true);
      view.removeEventListener('scroll', onViewportShift, true);
      view.removeEventListener('resize', onViewportShift);
      view.removeEventListener('pagehide', onCancel);
      signal?.removeEventListener('abort', onCancel);
      host.remove();
      resolve(result);
    };

    const paintHover = (): void => {
      rafId = 0;
      if (finished || !pendingPoint) {
        return;
      }
      const { x, y } = pendingPoint;
      pendingPoint = null;
      const target = pickHostElementAt(doc, x, y);
      if (target === hovered) {
        return;
      }
      hovered = target;
      if (!target) {
        box.style.display = 'none';
        targetSpan.textContent = '';
        return;
      }
      const rect = target.getBoundingClientRect();
      box.style.display = 'block';
      box.style.transform = `translate3d(${Math.round(rect.left)}px, ${Math.round(rect.top)}px, 0)`;
      box.style.width = `${Math.max(2, Math.round(rect.width))}px`;
      box.style.height = `${Math.max(2, Math.round(rect.height))}px`;
      targetSpan.textContent = `${describeDiagnosticElement(target)} (${Math.round(rect.width)}×${Math.round(rect.height)})`;
    };

    const onPointerMove = (event: PointerEvent): void => {
      pendingPoint = { x: event.clientX, y: event.clientY };
      if (!rafId) {
        if (typeof view.requestAnimationFrame === 'function') {
          rafId = view.requestAnimationFrame(paintHover);
        } else {
          paintHover();
        }
      }
    };

    const onViewportShift = (): void => {
      hovered = null;
      box.style.display = 'none';
    };

    const SUPPRESSED_POINTER_EVENTS = [
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'auxclick',
      'contextmenu',
    ] as const;

    const onSuppressPointer = (event: Event): void => {
      const path = event.composedPath();
      if (path.includes(hud)) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    const onClick = (event: MouseEvent): void => {
      const path = event.composedPath();
      if (path.includes(cancelBtn)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        finish(null);
        return;
      }
      if (path.includes(hud)) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      const target =
        pickHostElementAt(doc, event.clientX, event.clientY) ??
        (hovered?.isConnected ? hovered : null);
      finish(target ? { element: target, x: event.clientX, y: event.clientY } : null);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        finish(null);
      }
    };

    const onCancel = (): void => finish(null);

    doc.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
    for (const evt of SUPPRESSED_POINTER_EVENTS) {
      doc.addEventListener(evt, onSuppressPointer, true);
    }
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('keydown', onKeyDown, true);
    view.addEventListener('scroll', onViewportShift, { capture: true, passive: true });
    view.addEventListener('resize', onViewportShift, { passive: true });
    view.addEventListener('pagehide', onCancel);
    signal?.addEventListener('abort', onCancel, { once: true });
  });
}
