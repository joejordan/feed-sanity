import { browser } from 'wxt/browser';
import type { Store } from '../core/storage';
import { isContextInvalidatedError } from '../core/log';

const CONTEXT_INVALIDATED_MESSAGE = 'Extension context invalidated.';

/** Minimal WebExtension event surface (`addListener` / `removeListener`). */
export interface BrowserEvent<T extends (...args: never[]) => unknown> {
  addListener: (listener: T) => void;
  removeListener: (listener: T) => void;
}

/** True while the extension's runtime context is still live (not reloaded/updated under this tab). */
export function isExtensionContextAlive(): boolean {
  try {
    return Boolean(browser.runtime?.id);
  } catch {
    return false;
  }
}

const isInvalidationFailure = (error: unknown): boolean =>
  isContextInvalidatedError(error) || !isExtensionContextAlive();

/**
 * Subscribes `listener` to a WebExtension event and returns a teardown callback
 * that tolerates extension context invalidation (in Chrome, `browser.storage`
 * and `browser.runtime` namespaces disappear or throw once the extension reloads
 * under an already-open tab).
 */
export function subscribeBrowserEvent<T extends (...args: never[]) => unknown>(
  getEvent: () => BrowserEvent<T> | undefined,
  listener: T,
): () => void {
  try {
    const event = getEvent();
    if (!event) {
      return () => undefined;
    }
    event.addListener(listener);
  } catch (error) {
    if (isInvalidationFailure(error)) {
      return () => undefined;
    }
    throw error;
  }
  return () => {
    try {
      getEvent()?.removeListener(listener);
    } catch (error) {
      if (!isInvalidationFailure(error)) {
        throw error;
      }
    }
  };
}

function getLocalStorage() {
  let local: typeof browser.storage.local | undefined;
  try {
    local = browser.storage?.local;
  } catch (error) {
    if (isInvalidationFailure(error)) {
      throw new Error(CONTEXT_INVALIDATED_MESSAGE, { cause: error });
    }
    throw error;
  }
  if (!local) {
    throw new Error(CONTEXT_INVALIDATED_MESSAGE);
  }
  return local;
}

/** Settings storage for the browser extension builds. */
export const extensionStore: Store = {
  async get(key) {
    return (await getLocalStorage().get(key))[key];
  },
  async getMany(keys) {
    if (keys.length === 0) {
      return {};
    }
    const raw = await getLocalStorage().get([...keys]);
    // Include every requested key (even when unset) so `createPreloadedStore`
    // caches absent keys without triggering follow-up IPC reads.
    return Object.fromEntries(keys.map((key) => [key, raw[key]]));
  },
  async set(key, value) {
    await getLocalStorage().set({ [key]: value });
  },
  async setMany(entries) {
    await getLocalStorage().set({ ...entries });
  },
  onChange(key, listener) {
    const handler = (
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      area: string,
    ): void => {
      const change = area === 'local' ? changes[key] : undefined;
      if (change) {
        listener(change.oldValue, change.newValue);
      }
    };
    return subscribeBrowserEvent(() => browser.storage?.onChanged, handler);
  },
};
