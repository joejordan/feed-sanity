import type { DomEnvironment } from './dom-env';
import type { PageWatcher } from './page-watcher';
import type { Scope } from './scope';
import { addStyle, isShadowRoot, notifyManagedStyleChange } from './dom';
import { OWN_ATTR, pageWatcher } from './page-watcher';

/** Attribute marking one of Facebook's elements that a feature is temporarily hiding. */
export const HIDDEN_ATTR = 'data-feed-sanity-hidden';
/** Attribute marking an outer host layout wrapper made transparent while a Studio backdrop runs. */
export const SHELL_ATTR = 'data-fs-shell';
/** Attribute marking a floating overlay/popover detected at runtime so `--fs-reveal-canvas` stays opaque. */
export const OVERLAY_ATTR = 'data-fs-overlay';
/** Attribute marking an element this project inserted into the host DOM. */
export { OWN_ATTR };
/** Custom element tag hosting Feed Sanity's own Shadow DOM UI. */
export const OWN_UI_TAG = 'feed-sanity-ui';

/** True for Feed Sanity's own injected UI hosts and overlays. */
export function isOwnUiElement(el: Element): boolean {
  return el.localName === OWN_UI_TAG || el.hasAttribute(OWN_ATTR);
}

export type HideMode = 'none' | 'collapse' | 'children';

/** Shared 1 px collapse declarations so virtualized lists (e.g. `react-virtuoso`) never measure 0 px. */
export const COLLAPSE_HIDE_DECLARATIONS =
  'height: 1px !important; min-height: 1px !important; max-height: 1px !important; margin: 0 !important; padding: 0 !important; border: 0 !important; box-sizing: border-box !important; overflow: hidden !important; opacity: 0 !important; pointer-events: none !important; visibility: hidden !important;';

const SURFACE_STYLE_ID = 'feed_sanity_surface';
const CLUTTER_TARGET_CHANGE_ID = 'feed_sanity_clutter_target';
const SURFACE_HIDE_CSS = [
  `[${HIDDEN_ATTR}="none"] { display: none !important; }`,
  `[${HIDDEN_ATTR}="collapse"] { ${COLLAPSE_HIDE_DECLARATIONS} }`,
  `[${HIDDEN_ATTR}="children"] > :not([${OWN_ATTR}]) { display: none !important; }`,
].join('\n');

/**
 * Ref-counts for attributes managed by `markElement` and `hideElement`, so
 * multiple features or scopes can mark the same host node without clobbering
 * each other when one of them tears down.
 */
const attrCounts = new WeakMap<Element, Map<string, number>>();

/**
 * Adds a `<style id="...">` sheet to either a `Document` or a `ShadowRoot`,
 * returning a remover.
 */
export function addRootStyle(root: Document | ShadowRoot, id: string, css: string): () => void {
  return addStyle(id, css, root);
}

const rootHideState = new WeakMap<Document | ShadowRoot, { count: number; remove: () => void }>();

function styleRootFor(element: Element): Document | ShadowRoot {
  const root = element.getRootNode();
  return isShadowRoot(root) ? root : (element.ownerDocument ?? document);
}

export interface StyleAcrossRootsOptions {
  readonly doc?: Document;
  readonly env?: Pick<DomEnvironment, 'doc' | 'onShadowRoot'>;
  /** Optional CSS variant for Shadow Roots (defaults to `lightCss`). */
  readonly shadowCss?: string;
}

/**
 * Adds a `<style id>` to the light document and, when `env` is provided,
 * mirrors it into every current and late-arriving open `ShadowRoot`. Cleans up
 * cleanly on `scope` disposal, individual Shadow Root disconnect, or calling
 * the returned remover.
 */
export function addStyleAcrossRoots(
  scope: Scope,
  id: string,
  lightCss: string,
  { doc, env, shadowCss = lightCss }: StyleAcrossRootsOptions = {},
): () => void {
  if (scope.disposed) {
    return () => undefined;
  }
  const styleScope = scope.child();
  styleScope.add(addStyle(id, lightCss, doc ?? env?.doc ?? document));
  if (env) {
    const shadowRemovers = new Set<() => void>();
    styleScope.add(
      env.onShadowRoot((shadow, rootScope) => {
        if (styleScope.disposed || rootScope.disposed) {
          return;
        }
        const removeStyle = addStyle(id, shadowCss, shadow);
        let unbindRoot: (() => void) | undefined;
        const cleanup = (): void => {
          shadowRemovers.delete(cleanup);
          unbindRoot?.();
          unbindRoot = undefined;
          removeStyle();
        };
        shadowRemovers.add(cleanup);
        unbindRoot = rootScope.add(cleanup);
      }),
    );
    styleScope.add(() => {
      for (const cleanup of [...shadowRemovers]) {
        cleanup();
      }
      shadowRemovers.clear();
    });
  }
  return () => styleScope.dispose();
}

/**
 * Sets `attribute` on `element` while `scope` is alive, ref-counted so
 * overlapping scopes do not remove it early. Uses attributes rather than
 * inline styles so all presentation stays in scoped CSS.
 */
export function markElement(
  scope: Scope,
  element: Element,
  attribute: string,
  value = '',
): () => void {
  if (scope.disposed) {
    return () => undefined;
  }
  let counts = attrCounts.get(element);
  if (!counts) {
    counts = new Map();
    attrCounts.set(element, counts);
  }
  const current = counts.get(attribute) ?? 0;
  counts.set(attribute, current + 1);
  if (current === 0 || element.getAttribute(attribute) !== value) {
    element.setAttribute(attribute, value);
  }

  return scope.add(() => {
    const map = attrCounts.get(element);
    const next = (map?.get(attribute) ?? 1) - 1;
    if (next <= 0) {
      map?.delete(attribute);
      if (map && map.size === 0) {
        attrCounts.delete(element);
      }
      element.removeAttribute(attribute);
    } else {
      map?.set(attribute, next);
    }
  });
}

/**
 * Hides a host element via `data-feed-sanity-hidden="<mode>"` while `scope` is
 * alive, restoring it automatically when the last scope hiding it disposes.
 * Works in both light DOM and open Shadow Roots (injecting the shared rule
 * per root) and stays distinct from `video_scrubber`'s layout-preserving mark.
 *
 * - `'none'` (default): removes the element from layout with `display: none`.
 * - `'collapse'`: collapses the element to an invisible 1 px box so virtualized
 *   list engines such as `react-virtuoso` never measure a 0 px item.
 * - `'children'`: hides direct non-Feed-Sanity children while keeping an
 *   in-item revealable filter note visible inside a virtualized wrapper.
 */
export function hideElement(scope: Scope, element: Element, mode: HideMode = 'none'): () => void {
  if (scope.disposed) {
    return () => undefined;
  }
  const root = styleRootFor(element);
  let state = rootHideState.get(root);
  if (!state) {
    state = { count: 0, remove: addRootStyle(root, SURFACE_STYLE_ID, SURFACE_HIDE_CSS) };
    rootHideState.set(root, state);
  }
  state.count++;
  const releaseMark = markElement(scope, element, HIDDEN_ATTR, mode);
  return scope.add(() => {
    releaseMark();
    const cur = rootHideState.get(root);
    if (!cur) {
      return;
    }
    cur.count--;
    if (cur.count <= 0) {
      cur.remove();
      rootHideState.delete(root);
    }
  });
}

export interface HiddenTargetTracker {
  readonly has: (target: Element) => boolean;
  readonly linkSource: (source: Element, target: Element) => void;
  readonly hide: (source: Element, target: Element) => void;
  readonly releaseFor: (source: Element) => void;
}

interface HiddenEntry {
  readonly release: () => void;
  readonly sources: Set<Element>;
}

/**
 * Ref-counts `hideElement` handles across multiple source elements that resolve
 * to the same hidden container, releasing a hidden target only once every
 * linked source has been removed (or the container itself disconnects).
 */
export function createHiddenTargetTracker(
  scope: Scope,
  mode: HideMode = 'none',
): HiddenTargetTracker {
  const hidden = new Map<Element, HiddenEntry>();
  const sourceTargets = new WeakMap<Element, Element>();
  const notifyTargetDoc = (target: Element): void => {
    notifyManagedStyleChange(target.ownerDocument ?? document, CLUTTER_TARGET_CHANGE_ID);
  };
  scope.add(() => {
    // Runs LIFO after each `hideElement` cleanup has already unhidden its target.
    if (hidden.size === 0) {
      return;
    }
    const docs = new Set<Document>();
    for (const target of hidden.keys()) {
      docs.add(target.ownerDocument ?? document);
    }
    hidden.clear();
    for (const doc of docs) {
      notifyManagedStyleChange(doc, CLUTTER_TARGET_CHANGE_ID);
    }
  });

  const releaseTarget = (target: Element, entry: HiddenEntry): void => {
    for (const source of entry.sources) {
      if (sourceTargets.get(source) === target) {
        sourceTargets.delete(source);
      }
    }
    entry.sources.clear();
    entry.release();
    hidden.delete(target);
    notifyTargetDoc(target);
  };

  const detachSource = (source: Element, target: Element): void => {
    const entry = hidden.get(target);
    if (!entry) {
      return;
    }
    entry.sources.delete(source);
    if (!target.isConnected || entry.sources.size === 0) {
      releaseTarget(target, entry);
    }
  };

  const link = (source: Element, target: Element, entry: HiddenEntry): void => {
    const previous = sourceTargets.get(source);
    if (previous && previous !== target) {
      detachSource(source, previous);
    }
    sourceTargets.set(source, target);
    entry.sources.add(source);
  };

  return {
    has: (target) => hidden.has(target),
    linkSource(source, target) {
      if (scope.disposed) {
        return;
      }
      const entry = hidden.get(target);
      if (entry) {
        link(source, target, entry);
      }
    },
    hide(source, target) {
      if (scope.disposed) {
        return;
      }
      let entry = hidden.get(target);
      if (!entry) {
        entry = { release: hideElement(scope, target, mode), sources: new Set() };
        hidden.set(target, entry);
        notifyTargetDoc(target);
      }
      link(source, target, entry);
    },
    releaseFor(source) {
      const target = sourceTargets.get(source);
      if (!target) {
        return;
      }
      sourceTargets.delete(source);
      detachSource(source, target);
    },
  };
}

export interface ConcealRule {
  /** Style element ID. */
  readonly id: string;
  /** Attribute on `<html>` that enables concealment while present. */
  readonly activeAttr: string;
  /** CSS selector matching items that should stay hidden until checked. */
  readonly pendingSelector: string;
  /** Maximum milliseconds before the CSS `step-end` fail-safe reveals unchecked items. */
  readonly maxMs?: number;
}

/**
 * Installs a pre-paint CSS concealment rule with a `step-end` fail-safe
 * animation so newly inserted feed items or rows never flash before async
 * checks finish, yet automatically reveal after `maxMs` if untracked.
 * When `env` is supplied, also injects the rule into discovered open Shadow Roots.
 */
export function concealPending(
  scope: Scope,
  rule: ConcealRule,
  env?: Pick<DomEnvironment, 'doc' | 'onShadowRoot'>,
): () => void {
  if (scope.disposed) {
    return () => undefined;
  }
  const maxMs = rule.maxMs ?? 300;
  const keyframe = `${rule.id}_reveal`;
  const keyframes = `@keyframes ${keyframe} { 0% { opacity: 0; } 100% { opacity: 1; } }`;
  const lightCss = `html[${rule.activeAttr}] :is(${rule.pendingSelector}) { animation: ${keyframe} ${maxMs}ms step-end 1; } ${keyframes}`;
  const shadowCss = `${rule.pendingSelector} { animation: ${keyframe} ${maxMs}ms step-end 1; } ${keyframes}`;
  return addStyleAcrossRoots(scope, rule.id, lightCss, {
    ...(env ? { env } : {}),
    shadowCss,
  });
}

export type SlotPlacement = 'before' | 'after' | 'prepend' | 'append';

function isPlacedCorrectly(anchor: Element, placement: SlotPlacement, slot: Element): boolean {
  const parent = anchor.parentNode;
  switch (placement) {
    case 'before':
      return parent !== null && slot.parentNode === parent && slot.nextElementSibling === anchor;
    case 'after':
      return parent !== null && slot.parentNode === parent && anchor.nextElementSibling === slot;
    case 'prepend':
      return slot.parentNode === anchor && anchor.firstElementChild === slot;
    case 'append':
      return slot.parentNode === anchor && anchor.lastElementChild === slot;
  }
}

function placeSlot(anchor: Element, placement: SlotPlacement, slot: Element): void {
  if (!anchor.isConnected || anchor === slot || isPlacedCorrectly(anchor, placement, slot)) {
    return;
  }
  switch (placement) {
    case 'before':
      anchor.before(slot);
      break;
    case 'after':
      anchor.after(slot);
      break;
    case 'prepend':
      anchor.prepend(slot);
      break;
    case 'append':
      anchor.append(slot);
      break;
  }
}

export interface ResolvedSlotAnchor {
  readonly anchor: Element;
  readonly placement: SlotPlacement;
}

type MountedSlot =
  | {
      readonly kind: 'static';
      readonly anchor: Element;
      readonly placement: SlotPlacement;
      readonly element: Element;
    }
  | {
      readonly kind: 'dynamic';
      readonly container: Element;
      readonly resolve: (container: Element) => ResolvedSlotAnchor;
      readonly element: Element;
    };

interface SlotWatcherState {
  readonly slots: Set<MountedSlot>;
  readonly dynamicSlots: Set<Extract<MountedSlot, { readonly kind: 'dynamic' }>>;
  stopRemoved: (() => void) | undefined;
  stopAdded: (() => void) | undefined;
  queued: boolean;
}

const slotWatchers = new WeakMap<PageWatcher, SlotWatcherState>();

function scheduleSlotCheck(state: SlotWatcherState): void {
  if (state.queued) {
    return;
  }
  state.queued = true;
  queueMicrotask(() => {
    state.queued = false;
    for (const slot of state.slots) {
      if (slot.kind === 'static') {
        if (!slot.element.isConnected && slot.anchor.isConnected) {
          placeSlot(slot.anchor, slot.placement, slot.element);
        }
      } else if (slot.container.isConnected) {
        const { anchor, placement } = slot.resolve(slot.container);
        placeSlot(anchor, placement, slot.element);
      }
    }
  });
}

function registerSlot(watcher: PageWatcher, slot: MountedSlot): void {
  let state = slotWatchers.get(watcher);
  if (!state) {
    state = {
      slots: new Set(),
      dynamicSlots: new Set(),
      stopRemoved: undefined,
      stopAdded: undefined,
      queued: false,
    };
    slotWatchers.set(watcher, state);
  }
  const targetState = state;
  targetState.slots.add(slot);
  targetState.stopRemoved ??= watcher.watchTree({
    removed: () => scheduleSlotCheck(targetState),
  });
  if (slot.kind === 'dynamic') {
    targetState.dynamicSlots.add(slot);
    targetState.stopAdded ??= watcher.watchTree({
      added: (el) => {
        if (targetState.queued) {
          return;
        }
        for (const entry of targetState.dynamicSlots) {
          if (entry.container.contains(el)) {
            scheduleSlotCheck(targetState);
            return;
          }
        }
      },
    });
  }
}

function unregisterSlot(watcher: PageWatcher, slot: MountedSlot): void {
  const state = slotWatchers.get(watcher);
  if (!state) {
    return;
  }
  state.slots.delete(slot);
  if (slot.kind === 'dynamic') {
    state.dynamicSlots.delete(slot);
    if (state.dynamicSlots.size === 0) {
      state.stopAdded?.();
      state.stopAdded = undefined;
    }
  }
  if (state.slots.size === 0) {
    state.stopRemoved?.();
    state.stopRemoved = undefined;
    state.stopAdded?.();
    state.stopAdded = undefined;
    slotWatchers.delete(watcher);
  }
}

function attachSlot(scope: Scope, watcher: PageWatcher, entry: MountedSlot): () => void {
  if (scope.disposed) {
    return () => undefined;
  }
  entry.element.setAttribute(OWN_ATTR, '');
  if (entry.kind === 'static') {
    placeSlot(entry.anchor, entry.placement, entry.element);
  } else {
    const initial = entry.resolve(entry.container);
    placeSlot(initial.anchor, initial.placement, entry.element);
  }
  registerSlot(watcher, entry);

  return scope.add(() => {
    unregisterSlot(watcher, entry);
    entry.element.remove();
  });
}

/**
 * Mounts an `OWN` (`data-feed-sanity`) slot element relative to `anchor`,
 * re-attaching it via `watcher` (defaults to the shared `pageWatcher`) if the
 * host refills or mutates the parent while `anchor` remains connected, and
 * removing it on dispose.
 */
export function mountSlot<E extends Element>(
  scope: Scope,
  anchor: Element,
  placement: SlotPlacement,
  element: E,
  watcher: PageWatcher = pageWatcher,
): () => void {
  return attachSlot(scope, watcher, { kind: 'static', anchor, placement, element });
}

/**
 * Mounts an `OWN` (`data-feed-sanity`) slot inside `container` using a dynamic
 * `resolve(container)` anchor callback. Automatically re-anchors whenever
 * `container` receives late-rendered children (e.g. async SPA headers) or the
 * host removes the slot, and cleans up on `scope` disposal.
 */
export function mountDynamicSlot<E extends Element>(
  scope: Scope,
  container: Element,
  resolve: (container: Element) => ResolvedSlotAnchor,
  element: E,
  watcher: PageWatcher = pageWatcher,
): () => void {
  return attachSlot(scope, watcher, { kind: 'dynamic', container, resolve, element });
}

export interface RouteWatchOptions {
  readonly watcher?: PageWatcher;
  readonly getLocation?: () => Location;
}

/**
 * Runs `setup(subScope)` whenever the SPA URL satisfies `matches(location)`,
 * disposing `subScope` as soon as navigation leaves a matching route and
 * re-running if navigation enters one again.
 */
export function whileOnRoute(
  scope: Scope,
  matches: (url: Location) => boolean,
  setup: (routeScope: Scope) => void,
  { watcher = pageWatcher, getLocation = () => location }: RouteWatchOptions = {},
): () => void {
  if (scope.disposed) {
    return () => undefined;
  }
  let active: Scope | undefined;
  let stopped = false;

  const sync = (): void => {
    if (stopped) {
      return;
    }
    const want = matches(getLocation());
    if (want && !active) {
      active = scope.child();
      setup(active);
    } else if (!want && active) {
      active.dispose();
      active = undefined;
    }
  };

  sync();
  const stopUrl = watcher.onUrlChange(sync);

  return scope.add(() => {
    stopped = true;
    stopUrl();
    active?.dispose();
    active = undefined;
  });
}
