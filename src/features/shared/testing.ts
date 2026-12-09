// Shared test helpers for `ItemFilterSource` / filtering controller unit tests.

import type { FilterableItem, ItemFilterSource } from './item-filters';

export interface FakeItemSource<Item extends FilterableItem> {
  readonly source: ItemFilterSource<Item>;
  readonly emitAdd: (item: Item) => void;
  readonly emitUpdate: (item: Item) => void;
  readonly emitRemove: (item: Item) => void;
  readonly emitReset: () => void;
}

/**
 * Creates an in-memory `ItemFilterSource<Item>` with synchronous initial replay
 * of `initialItems` (matching `SiteFeed` / `createDomItemStream`) and imperative
 * `emitAdd` / `emitUpdate` / `emitRemove` / `emitReset` triggers.
 */
export function createFakeItemSource<Item extends FilterableItem>(
  initialItems: readonly Item[] = [],
): FakeItemSource<Item> {
  const add = new Set<(item: Item) => void>();
  const update = new Set<(item: Item) => void>();
  const remove = new Set<(item: Item) => void>();
  const reset = new Set<() => void>();

  const source: ItemFilterSource<Item> = {
    onAdd: (fn) => {
      add.add(fn);
      for (const item of initialItems) {
        fn(item);
      }
      return () => {
        add.delete(fn);
      };
    },
    onUpdate: (fn) => {
      update.add(fn);
      return () => {
        update.delete(fn);
      };
    },
    onRemove: (fn) => {
      remove.add(fn);
      return () => {
        remove.delete(fn);
      };
    },
    onReset: (fn) => {
      reset.add(fn);
      return () => {
        reset.delete(fn);
      };
    },
  };

  return {
    source,
    emitAdd: (item) => {
      for (const fn of [...add]) {
        fn(item);
      }
    },
    emitUpdate: (item) => {
      for (const fn of [...update]) {
        fn(item);
      }
    },
    emitRemove: (item) => {
      for (const fn of [...remove]) {
        fn(item);
      }
    },
    emitReset: () => {
      for (const fn of [...reset]) {
        fn();
      }
    },
  };
}
