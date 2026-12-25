// Composable lazy `ItemFilterSource<Item>` primitives:
// - `createLazyItemSource`: shared multi-subscriber lifecycle hub with replay,
//   hide-container swap handling, and symmetric start/stop idle teardown.
// - `createDomItemStream`: pure-DOM `ItemFilterSource` built on
//   `DomEnvironment.watch` + `onUrlChange` with coalesced attribute updates
//   and SPA route permalink recomputation.

import type { DomEnvironment } from '../../core/dom-env';
import type { Logger } from '../../core/log';
import type { Watch } from '../../core/page-watcher';
import type { FilterableItem, ItemFilterSource } from './item-filters';
import { callSafely, Listeners } from '../../core/listeners';
import { createLogger } from '../../core/log';

export interface LazyItemSourceEmit<Item extends FilterableItem> {
  /** Tracks or updates `item` under `key`, handling hide-container swaps automatically. */
  readonly upsert: (key: HTMLElement, item: Item) => void;
  /** Evicts `key` if tracked and notifies `onRemove` listeners. */
  readonly evict: (key: HTMLElement) => void;
  /** Evicts every tracked key whose DOM node is disconnected. */
  readonly pruneDisconnected: () => void;
  /** Emits `onReset` to subscribers. */
  readonly reset: () => void;
  /** Currently tracked `(key -> item)` entries. */
  readonly items: ReadonlyMap<HTMLElement, Item>;
  readonly isStarted: () => boolean;
}

/**
 * Shared lazy, multi-subscriber-safe `ItemFilterSource` hub: starts `onStart`
 * when the first subscriber attaches (replaying tracked items to late `onAdd`
 * subscribers) and tears down symmetrically when the last subscriber leaves.
 */
export function createLazyItemSource<Item extends FilterableItem>(
  log: Logger,
  onStart: (hub: LazyItemSourceEmit<Item>) => () => void,
): { readonly source: ItemFilterSource<Item>; readonly hub: LazyItemSourceEmit<Item> } {
  const items = new Map<HTMLElement, Item>();
  const addListeners = new Listeners<[Item]>(log);
  const updateListeners = new Listeners<[Item]>(log);
  const removeListeners = new Listeners<[Item]>(log);
  const resetListeners = new Listeners<[]>(log);

  let started = false;
  let stopInner: (() => void) | undefined;
  let activeEmittingAdd: Item | undefined;

  const evict = (key: HTMLElement): void => {
    if (!started) {
      return;
    }
    const prev = items.get(key);
    if (prev) {
      items.delete(key);
      removeListeners.emit(prev);
    }
  };

  const emitAdd = (item: Item): void => {
    const outer = activeEmittingAdd;
    activeEmittingAdd = item;
    try {
      addListeners.emit(item);
    } finally {
      activeEmittingAdd = outer;
    }
  };

  const upsert = (key: HTMLElement, item: Item): void => {
    if (!started) {
      return;
    }
    const prev = items.get(key);
    if (prev && prev.element !== item.element) {
      // Hide container changed (e.g. virtualizer wrapper swap): release the old container first.
      items.delete(key);
      removeListeners.emit(prev);
      if (!started) {
        return;
      }
      items.set(key, item);
      emitAdd(item);
      return;
    }
    items.set(key, item);
    if (prev) {
      updateListeners.emit(item);
    } else {
      emitAdd(item);
    }
  };

  const pruneDisconnected = (): void => {
    for (const key of [...items.keys()]) {
      if (!started) {
        break;
      }
      if (!key.isConnected) {
        evict(key);
      }
    }
  };

  const hub: LazyItemSourceEmit<Item> = {
    upsert,
    evict,
    pruneDisconnected,
    reset: () => resetListeners.emit(),
    items,
    isStarted: () => started,
  };

  const ensureStarted = (): void => {
    if (started) {
      return;
    }
    started = true;
    let stop: () => void;
    try {
      stop = onStart(hub);
    } catch (error) {
      started = false;
      items.clear();
      throw error;
    }
    if (!started) {
      stop();
      return;
    }
    stopInner = stop;
  };

  const maybeStop = (): void => {
    if (addListeners.size + updateListeners.size + removeListeners.size + resetListeners.size > 0) {
      return;
    }
    started = false;
    stopInner?.();
    stopInner = undefined;
    items.clear();
  };

  const subscribe = <Args extends unknown[]>(
    listeners: Listeners<Args>,
    listener: (...args: Args) => void,
  ): (() => void) => {
    const remove = listeners.add(listener);
    try {
      ensureStarted();
    } catch (error) {
      remove();
      throw error;
    }
    return () => {
      remove();
      maybeStop();
    };
  };

  const source: ItemFilterSource<Item> = {
    onAdd(listener) {
      if (!started) {
        return subscribe(addListeners, listener);
      }
      const snapshot = [...items.values()];
      const skipInFlight = activeEmittingAdd;
      let unsubscribed = false;
      const stop = subscribe(addListeners, listener);
      for (const item of snapshot) {
        if (unsubscribed) {
          break;
        }
        if (item !== skipInFlight) {
          callSafely(log, listener, item);
        }
      }
      return () => {
        unsubscribed = true;
        stop();
      };
    },
    onUpdate: (listener) => subscribe(updateListeners, listener),
    onRemove: (listener) => subscribe(removeListeners, listener),
    onReset: (listener) => subscribe(resetListeners, listener),
  };

  return { source, hub };
}

export interface DomItemStreamConfig<Item extends FilterableItem> {
  readonly logName: string;
  readonly env: Pick<DomEnvironment, 'watch' | 'onUrlChange'>;
  /** CSS selector, selector factory, or `Locator` matching candidate DOM nodes. */
  readonly target: Parameters<DomEnvironment['watch']>[0];
  /** Optional attributes whose mutations re-run `parse` and emit `onUpdate` / container swaps. */
  readonly watchAttrs?: readonly string[];
  /**
   * Builds a `FilterableItem` from a matched DOM element, or returns `null` to skip it.
   * Re-invoked on `watchAttrs` mutations, `reparse()`, and (when enabled) URL changes.
   */
  readonly parse: (element: HTMLElement) => Item | null;
  /**
   * When true, re-parses still-connected elements on `env.onUrlChange` (e.g. to
   * refresh `item.permalink`) before firing `onReset`. Defaults to `false`.
   */
  readonly recomputeOnUrlChange?: boolean;
}

export interface DomItemStream<Item extends FilterableItem> extends ItemFilterSource<Item> {
  /** Re-runs the underlying DOM watch (e.g. after dynamic layout changes). */
  readonly refresh: () => void;
  /** Re-parses every currently tracked element and emits `onAdd`/`onUpdate`/`onRemove` diffs. */
  readonly reparse: () => void;
}

/**
 * Creates a multi-subscriber-safe, lazy `ItemFilterSource` backed by
 * `DomEnvironment.watch`. Starts watching when the first subscriber attaches
 * and tears down all observers automatically when the last subscriber leaves.
 */
/** True when `el` is a non-null HTML element (has `style` and `nodeType === 1`). */
export function isHtmlElement(el: Element | null): el is HTMLElement {
  return el !== null && el.nodeType === 1 && 'style' in el;
}

export function createDomItemStream<Item extends FilterableItem>(
  config: DomItemStreamConfig<Item>,
): DomItemStream<Item> {
  const log = createLogger(config.logName);
  let activeWatch: Watch | undefined;

  const syncElement = (hub: LazyItemSourceEmit<Item>, raw: Element): void => {
    if (!isHtmlElement(raw)) {
      return;
    }
    const next = config.parse(raw);
    if (next) {
      hub.upsert(raw, next);
    } else {
      hub.evict(raw);
    }
  };

  const { source, hub } = createLazyItemSource<Item>(log, (activeHub) => {
    const watchAttrs = config.watchAttrs;
    const watchOptions =
      watchAttrs && watchAttrs.length > 0 ? { attributes: watchAttrs } : undefined;
    const coalesceAttrChanges = Boolean(watchAttrs && watchAttrs.length > 1);
    const pendingAttrEls = new Set<HTMLElement>();
    let attrFlushQueued = false;

    const handleChanged = (raw: Element): void => {
      if (!isHtmlElement(raw)) {
        return;
      }
      if (!coalesceAttrChanges) {
        syncElement(activeHub, raw);
        return;
      }
      pendingAttrEls.add(raw);
      if (attrFlushQueued) {
        return;
      }
      attrFlushQueued = true;
      queueMicrotask(() => {
        attrFlushQueued = false;
        if (!activeHub.isStarted()) {
          pendingAttrEls.clear();
          return;
        }
        const batch = [...pendingAttrEls];
        pendingAttrEls.clear();
        for (const el of batch) {
          if (!activeHub.isStarted()) {
            break;
          }
          if (el.isConnected) {
            syncElement(activeHub, el);
          } else {
            activeHub.evict(el);
          }
        }
      });
    };

    const stopWatch = config.env.watch(
      config.target,
      {
        added: (raw) => syncElement(activeHub, raw),
        ...(watchOptions ? { changed: handleChanged } : {}),
        removed: (raw) => {
          if (isHtmlElement(raw)) {
            pendingAttrEls.delete(raw);
            activeHub.evict(raw);
          }
        },
      },
      watchOptions,
    );
    activeWatch = stopWatch;

    const stopUrl = config.env.onUrlChange(() => {
      activeHub.pruneDisconnected();
      if (config.recomputeOnUrlChange) {
        for (const [sourceEl, prev] of [...activeHub.items]) {
          if (!activeHub.isStarted()) {
            break;
          }
          const next = config.parse(sourceEl);
          if (!next) {
            activeHub.evict(sourceEl);
          } else if (
            next.element !== prev.element ||
            next.id !== prev.id ||
            next.permalink !== prev.permalink
          ) {
            activeHub.upsert(sourceEl, next);
          }
        }
      }
      activeHub.reset();
    });

    return () => {
      attrFlushQueued = false;
      pendingAttrEls.clear();
      stopWatch();
      if (activeWatch === stopWatch) {
        activeWatch = undefined;
      }
      stopUrl();
    };
  });

  return {
    ...source,
    refresh: () => {
      activeWatch?.refresh();
    },
    reparse: () => {
      if (!hub.isStarted()) {
        return;
      }
      for (const sourceEl of [...hub.items.keys()]) {
        if (!hub.isStarted()) {
          break;
        }
        if (sourceEl.isConnected) {
          syncElement(hub, sourceEl);
        } else {
          hub.evict(sourceEl);
        }
      }
    },
  };
}
