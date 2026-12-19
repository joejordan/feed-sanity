// Lazy-loaded, Shadow-DOM-isolated interactive element picker for Diagnostics
// Phase 2 ("Pinpoint broken element"). Strict Trusted Types compliance (zero
// innerHTML), rAF-throttled passive pointermove hit-testing piercing open Shadow
// DOM, GPU-composited highlight box, parent/child stepping (ArrowUp/ArrowDown),
// z-index layer cycling ([ / ]), top-header HUD auto-dodge, 3s delayed capture
// for hover menus/tooltips, and AbortSignal-safe cleanup.

import { parentAcrossShadows, pierceElementsFromPoint } from '../core/dom';
import { describeDiagnosticElement } from '../core/pii';
import { isOwnUiElement, OWN_ATTR, OWN_UI_TAG } from '../core/surface';

export interface PickedElementResult {
  readonly element: Element;
  readonly x: number;
  readonly y: number;
}

const DELAY_PICK_SECONDS = 3;
const HUD_DODGE_Y = 88;
const PICKER_CURSOR_STYLE_ID = 'feed_sanity_picker_cursor';
const DEFAULT_PROMPT = 'Click broken element · ↑/↓ step · Esc cancel';
const SUPPRESSED_POINTER_EVENTS = [
  'pointerdown',
  'mousedown',
  'pointerup',
  'mouseup',
  'auxclick',
  'contextmenu',
] as const;

function consumeEvent(event: Event): void {
  event.preventDefault();
  event.stopImmediatePropagation();
}

function isHostPickable(doc: Document, el: Element): boolean {
  return el !== doc.documentElement && el !== doc.body && !isOwnUiElement(el);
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
  gap: 8px;
  padding: 7px 12px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.94);
  color: #f8fafc;
  border: 1px solid rgba(56, 189, 248, 0.55);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  font-size: 12px;
  line-height: 1.3;
  pointer-events: auto;
  white-space: nowrap;
  max-width: calc(100vw - 24px);
}
.fs-pick-hud[data-dock="bottom"] {
  top: auto;
  bottom: 14px;
}
.fs-pick-target {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  color: #7dd3fc;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.fs-pick-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.4);
  background: rgba(30, 41, 59, 0.9);
  color: #f8fafc;
  border-radius: 999px;
  padding: 3px 9px;
  font-size: 11.5px;
  cursor: pointer;
}
.fs-pick-btn:hover:not(:disabled) {
  background: rgba(51, 65, 85, 0.95);
}
.fs-pick-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.fs-pick-btn[data-active="true"] {
  border-color: #38bdf8;
  background: rgba(14, 116, 144, 0.9);
}
`;

function pickHostHitsAt(doc: Document, x: number, y: number): Element[] {
  const out: Element[] = [];
  for (const hit of pierceElementsFromPoint(doc, x, y, 4, isOwnUiElement)) {
    if (isHostPickable(doc, hit)) {
      out.push(hit);
    }
  }
  return out;
}

function nextSteppableParent(doc: Document, el: Element): Element | null {
  const parent = parentAcrossShadows(el);
  return parent && isHostPickable(doc, parent) ? parent : null;
}

/**
 * Starts an interactive element picker overlay on `doc`. Resolves with the
 * selected host `Element` and viewport coordinates, or `null` if cancelled.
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
    const cursorStyle = doc.createElement('style');
    cursorStyle.id = PICKER_CURSOR_STYLE_ID;
    cursorStyle.setAttribute(OWN_ATTR, 'picker-cursor');
    cursorStyle.textContent = '* { cursor: crosshair !important; }';
    (doc.head ?? rootParent).append(cursorStyle);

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
    promptSpan.textContent = DEFAULT_PROMPT;

    const targetSpan = doc.createElement('span');
    targetSpan.className = 'fs-pick-target';

    const makeHudBtn = (label: string, title: string): HTMLButtonElement => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'fs-pick-btn';
      btn.textContent = label;
      btn.title = title;
      return btn;
    };

    const broaderBtn = makeHudBtn('↑', 'Select parent container (ArrowUp)');
    broaderBtn.disabled = true;
    const narrowerBtn = makeHudBtn('↓', 'Select inner element (ArrowDown)');
    narrowerBtn.disabled = true;
    const layerBtn = makeHudBtn('Layer 1', 'Cycle overlapping elements behind cursor ([ / ])');
    layerBtn.hidden = true;
    const delayBtn = makeHudBtn(
      '3s delay',
      'Interact normally for 3s to open hover menus/tooltips',
    );
    const cancelBtn = makeHudBtn('Cancel', 'Cancel picker (Esc)');

    hud.append(promptSpan, targetSpan, broaderBtn, narrowerBtn, layerBtn, delayBtn, cancelBtn);
    shadow.append(styleEl, box, hud);
    rootParent.append(host);

    let finished = false;
    let hasPendingPoint = false;
    let pendingX = 0;
    let pendingY = 0;
    let lastX = 0;
    let lastY = 0;
    let rafId = 0;
    let hovered: Element | null = null;
    let currentHits: Element[] = [];
    let layerIndex = 0;
    let childStack: Element[] = [];
    let steppedManually = false;
    let hudDockedBottom = false;
    let lastBroaderDisabled = true;
    let lastNarrowerDisabled = true;
    let lastLayerHidden = true;
    let lastLayerText = 'Layer 1';
    let delayRemaining = 0;
    let delayTimer: ReturnType<typeof setInterval> | undefined;

    const clearDelayTimer = (): void => {
      if (delayTimer !== undefined) {
        clearInterval(delayTimer);
        delayTimer = undefined;
      }
      delayRemaining = 0;
      delayBtn.removeAttribute('data-active');
      delayBtn.textContent = '3s delay';
      cursorStyle.disabled = false;
    };

    const syncHudButtons = (targetChanged: boolean): void => {
      if (targetChanged) {
        const nextBroaderDisabled = !hovered || !nextSteppableParent(doc, hovered);
        if (nextBroaderDisabled !== lastBroaderDisabled) {
          lastBroaderDisabled = nextBroaderDisabled;
          broaderBtn.disabled = nextBroaderDisabled;
        }
      }
      const nextNarrowerDisabled = childStack.length === 0;
      if (nextNarrowerDisabled !== lastNarrowerDisabled) {
        lastNarrowerDisabled = nextNarrowerDisabled;
        narrowerBtn.disabled = nextNarrowerDisabled;
      }
      const nextLayerHidden = currentHits.length <= 1;
      if (nextLayerHidden !== lastLayerHidden) {
        lastLayerHidden = nextLayerHidden;
        layerBtn.hidden = nextLayerHidden;
      }
      if (!nextLayerHidden) {
        const nextLayerText = `Layer ${layerIndex + 1}/${currentHits.length}`;
        if (nextLayerText !== lastLayerText) {
          lastLayerText = nextLayerText;
          layerBtn.textContent = nextLayerText;
        }
      }
    };

    const highlightTarget = (target: Element | null): void => {
      hovered = target;
      if (!target) {
        box.style.display = 'none';
        targetSpan.textContent = '';
        syncHudButtons(true);
        return;
      }
      const rect = target.getBoundingClientRect();
      box.style.display = 'block';
      box.style.transform = `translate3d(${Math.round(rect.left)}px, ${Math.round(rect.top)}px, 0)`;
      box.style.width = `${Math.max(2, Math.round(rect.width))}px`;
      box.style.height = `${Math.max(2, Math.round(rect.height))}px`;
      targetSpan.textContent = `${describeDiagnosticElement(target)} (${Math.round(rect.width)}×${Math.round(rect.height)})`;
      syncHudButtons(true);
    };

    const stepBroader = (): void => {
      if (!hovered) {
        return;
      }
      const parent = nextSteppableParent(doc, hovered);
      if (!parent) {
        return;
      }
      childStack.push(hovered);
      steppedManually = true;
      highlightTarget(parent);
    };

    const stepNarrower = (): void => {
      const prev = childStack.pop();
      if (prev?.isConnected) {
        steppedManually = true;
        highlightTarget(prev);
      } else {
        syncHudButtons(false);
      }
    };

    const cycleLayer = (delta: 1 | -1): void => {
      if (currentHits.length < 2) {
        return;
      }
      layerIndex = (layerIndex + delta + currentHits.length) % currentHits.length;
      childStack = [];
      steppedManually = true;
      highlightTarget(currentHits[layerIndex] ?? null);
    };

    const finish = (result: PickedElementResult | null): void => {
      if (finished) {
        return;
      }
      finished = true;
      clearDelayTimer();
      hovered = null;
      currentHits = [];
      childStack = [];
      hasPendingPoint = false;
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
      cursorStyle.remove();
      host.remove();
      resolve(result);
    };

    const syncDelayText = (): void => {
      delayBtn.textContent = `Cancel (${delayRemaining}s)`;
      promptSpan.textContent = `Open menu/hover target — capturing in ${delayRemaining}s…`;
    };

    const startDelayedCapture = (): void => {
      if (delayTimer !== undefined) {
        clearDelayTimer();
        promptSpan.textContent = DEFAULT_PROMPT;
        return;
      }
      delayRemaining = DELAY_PICK_SECONDS;
      cursorStyle.disabled = true;
      delayBtn.setAttribute('data-active', 'true');
      syncDelayText();
      delayTimer = setInterval(() => {
        delayRemaining--;
        if (delayRemaining <= 0) {
          clearDelayTimer();
          const hits = pickHostHitsAt(doc, lastX, lastY);
          const target = hits[0] ?? (hovered?.isConnected ? hovered : null);
          finish(target ? { element: target, x: lastX, y: lastY } : null);
          return;
        }
        syncDelayText();
      }, 1000);
    };

    const hudActions = new Map<EventTarget, () => void>([
      [cancelBtn, () => finish(null)],
      [broaderBtn, stepBroader],
      [narrowerBtn, stepNarrower],
      [layerBtn, () => cycleLayer(1)],
      [delayBtn, startDelayedCapture],
    ]);

    const isFromPickerHost = (event: Event): boolean =>
      event.target === host || (event.target instanceof Node && shadow.contains(event.target));

    const isHorizontallyNearHud = (x: number): boolean => {
      const rect = hud.getBoundingClientRect();
      if (rect.width > 0) {
        return x >= rect.left - 24 && x <= rect.right + 24;
      }
      const center = (view.innerWidth || 1024) / 2;
      return x >= center - 200 && x <= center + 200;
    };

    const paintHover = (): void => {
      rafId = 0;
      if (finished || !hasPendingPoint) {
        return;
      }
      const x = pendingX;
      const y = pendingY;
      lastX = x;
      lastY = y;
      hasPendingPoint = false;
      // Auto-dodge the opposite viewport edge only when the cursor enters that edge
      // horizontally outside the HUD, so HUD buttons remain reachable by mouse.
      const viewportH = view.innerHeight || 768;
      if (!hudDockedBottom && y < HUD_DODGE_Y && !isHorizontallyNearHud(x)) {
        hudDockedBottom = true;
        hud.setAttribute('data-dock', 'bottom');
      } else if (hudDockedBottom && y > viewportH - HUD_DODGE_Y && !isHorizontallyNearHud(x)) {
        hudDockedBottom = false;
        hud.removeAttribute('data-dock');
      }
      const hits = pickHostHitsAt(doc, x, y);
      const nextTarget = hits[0] ?? null;
      currentHits = hits;
      layerIndex = 0;
      steppedManually = false;
      if (nextTarget === hovered) {
        syncHudButtons(false);
        return;
      }
      childStack = [];
      highlightTarget(nextTarget);
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (isFromPickerHost(event)) {
        return;
      }
      pendingX = event.clientX;
      pendingY = event.clientY;
      hasPendingPoint = true;
      if (!rafId) {
        if (typeof view.requestAnimationFrame === 'function') {
          rafId = view.requestAnimationFrame(paintHover);
        } else {
          paintHover();
        }
      }
    };

    const onViewportShift = (): void => {
      if (!hovered && currentHits.length === 0 && childStack.length === 0) {
        return;
      }
      hovered = null;
      currentHits = [];
      childStack = [];
      box.style.display = 'none';
      syncHudButtons(true);
    };

    const onSuppressPointer = (event: Event): void => {
      if (delayRemaining > 0) {
        return;
      }
      if (isFromPickerHost(event) && event.composedPath().includes(hud)) {
        return;
      }
      consumeEvent(event);
    };

    const onClick = (event: MouseEvent): void => {
      if (isFromPickerHost(event)) {
        const path = event.composedPath();
        for (const [btn, action] of hudActions) {
          if (path.includes(btn)) {
            consumeEvent(event);
            action();
            return;
          }
        }
        if (path.includes(hud)) {
          return;
        }
      }
      if (delayRemaining > 0) {
        return;
      }
      consumeEvent(event);
      const target =
        (steppedManually && hovered?.isConnected ? hovered : null) ??
        pickHostHitsAt(doc, event.clientX, event.clientY)[0] ??
        (hovered?.isConnected ? hovered : null);
      finish(target ? { element: target, x: event.clientX, y: event.clientY } : null);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        consumeEvent(event);
        finish(null);
        return;
      }
      if (delayRemaining > 0) {
        return;
      }
      switch (event.key) {
        case 'ArrowUp':
          consumeEvent(event);
          stepBroader();
          break;
        case 'ArrowDown':
          consumeEvent(event);
          stepNarrower();
          break;
        case ']':
          consumeEvent(event);
          cycleLayer(1);
          break;
        case '[':
          consumeEvent(event);
          cycleLayer(-1);
          break;
        case 'Enter':
          if (!isFromPickerHost(event) && hovered?.isConnected) {
            consumeEvent(event);
            const rect = hovered.getBoundingClientRect();
            finish({
              element: hovered,
              x: Math.round(rect.left + rect.width / 2),
              y: Math.round(rect.top + rect.height / 2),
            });
          }
          break;
        default:
          break;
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
    view.addEventListener('resize', onViewportShift);
    view.addEventListener('pagehide', onCancel);
    signal?.addEventListener('abort', onCancel, { once: true });
  });
}
