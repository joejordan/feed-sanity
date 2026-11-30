// Page-world action that renders Facebook's own Comet UI in the active theme's light or
// dark mode for this tab only. It never saves anything to the account. Design:
// `docs/ideas/facebook-display-mode-sync.md`. Runs in the page's own world, so it
// imports only small page-world helpers and types.
//
// Facebook internals used here, read from the module source on 2026-11-29:
// - `makeCometDarkModeStateProvider` keeps the setting in `useState(getDarkModeSetting)`.
//   Its context value's `setDarkModeSetting` calls that state setter and then
//   `CometDarkMode.saveDarkModeSetting`, which commits `CometSetDarkModeSettingMutation`.
//   We dispatch the state setter directly and never call the saving path.
// - `CometDarkModeRootClass.updateDarkModeRootClass(setting)` sets the `<html>` class;
//   Facebook's own save path calls it, so a direct dispatch has to as well.
// - `CometDarkMode.onDarkModeChange(listener)` fires when the user saves a new setting
//   (settings page, profile menu, keyboard shortcut, system-preference toast).
// - `CometDarkMode.getDarkModeSetting()` keeps returning the saved account value.

import type { DisposablePageAction } from '../core/page-world';
import type { Loose, PageLoader } from './module-hook';
import { isObject, readModuleEntry } from './module-hook';
import { findContextProviderFiber } from './react-host';

/** The page-world action that sets Facebook's display mode for this tab. */
export const SET_DISPLAY_MODE = 'set-display-mode';

/**
 * Stamped on `<html>` with the mode this action applied (`light` or `dark`). Theme CSS
 * uses it to know that Facebook's nested mode wrappers follow the theme's polarity.
 */
export const FB_MODE_SYNC_ATTR = 'data-fs-fb-mode-sync';

export type DisplayMode = 'light' | 'dark';

const DARK_MODE_MODULE = 'CometDarkMode';
const ROOT_CLASS_MODULE = 'CometDarkModeRootClass';
const CONTEXT_MODULE = 'CometDarkModeContext';
const SETTINGS: ReadonlySet<string> = new Set(['DISABLED', 'ENABLED', 'USE_SYSTEM', 'UNDECLARED']);
/** Anchors inside Comet's mode provider; the banner exists on every Comet page. */
const ANCHOR_SELECTOR = '[role="banner"], [role="main"]';
const HOST_ROOT_TAG = 3;
const MAX_FIBER_DEPTH = 400;
const MAX_OWNER_STEPS = 8;
const RETRY_MS = 250;
const RETRY_WINDOW_MS = 15_000;

interface SettingHook {
  readonly value: string;
  readonly dispatch: (setting: string) => void;
}

const settingFor = (mode: DisplayMode): string => (mode === 'dark' ? 'ENABLED' : 'DISABLED');

function moduleExports(loader: PageLoader, name: string): Loose | undefined {
  const exported = readModuleEntry(loader, name)?.exports;
  return isObject(exported) ? exported : undefined;
}

/** Returns `fiber` from the tree React last committed; a DOM node can point at the stale alternate. */
function committed(fiber: Loose): Loose {
  let node: unknown = fiber;
  for (let depth = 0; depth < MAX_FIBER_DEPTH && isObject(node); depth++) {
    if (node.tag === HOST_ROOT_TAG) {
      const root = node.stateNode;
      const stale = isObject(root) && root.current !== node;
      return stale && isObject(fiber.alternate) ? fiber.alternate : fiber;
    }
    node = node.return;
  }
  return fiber;
}

/** Finds the `useState` hook that holds Facebook's dark mode setting in its state provider. */
function findSettingHook(loader: PageLoader, doc: Document): SettingHook | null {
  const context = moduleExports(loader, CONTEXT_MODULE)?.default;
  const anchor = doc.querySelector(ANCHOR_SELECTOR);
  if (!anchor) {
    return null;
  }
  const provider = findContextProviderFiber(anchor, context, MAX_FIBER_DEPTH);
  let owner: unknown = provider?.return;
  for (
    let step = 0;
    step < MAX_OWNER_STEPS && isObject(owner) && typeof owner.type !== 'function';
    step++
  ) {
    owner = owner.return;
  }
  if (!isObject(owner) || typeof owner.type !== 'function') {
    return null;
  }
  for (let hook: unknown = committed(owner).memoizedState; isObject(hook); hook = hook.next) {
    const { memoizedState: value, queue } = hook;
    if (
      typeof value === 'string' &&
      SETTINGS.has(value) &&
      isObject(queue) &&
      typeof queue.dispatch === 'function'
    ) {
      return { value, dispatch: queue.dispatch as (setting: string) => void };
    }
  }
  return null;
}

/**
 * Builds the `set-display-mode` action. `{ mode: 'light' | 'dark' }` switches Facebook's
 * mode provider for this tab to that explicit setting and keeps it there when the user saves
 * a different one; `{ mode: null }` puts back the account's saved setting. Answers whether
 * the mode is in place; while Facebook is still booting it answers false and keeps retrying.
 */
export function createSetDisplayModeAction(
  loader: PageLoader = globalThis as PageLoader,
  doc: Document = document,
): DisposablePageAction {
  let target: DisplayMode | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stopListening: (() => void) | undefined;
  /**
   * True once this action dispatched a setting that has not been put back. Tracked here, not
   * read from the hook, because the hook can be read from a stale fiber tree.
   */
  let switched = false;

  const setStamp = (mode: DisplayMode | null): void => {
    const root = doc.documentElement;
    if (mode) {
      root.setAttribute(FB_MODE_SYNC_ATTR, mode);
    } else {
      root.removeAttribute(FB_MODE_SYNC_ATTR);
    }
  };

  const switchTo = (hook: SettingHook, setting: string): void => {
    hook.dispatch(setting);
    const update = moduleExports(loader, ROOT_CLASS_MODULE)?.updateDarkModeRootClass;
    if (typeof update === 'function') {
      update(setting);
    }
  };

  /**
   * Puts `mode` in place; false while Facebook's provider has not mounted yet. `force`
   * dispatches even when the committed state already matches, because right after a user
   * save the committed state still shows the old value (re-dispatching a held value is a
   * no-op in React).
   */
  const apply = (mode: DisplayMode, force = false): boolean => {
    const hook = findSettingHook(loader, doc);
    if (!hook) {
      return false;
    }
    const setting = settingFor(mode);
    if (force || hook.value !== setting) {
      switchTo(hook, setting);
      switched = true;
    }
    setStamp(mode);
    listen();
    return true;
  };

  const onChange = (): void => {
    // Let Facebook's own save path (state update and root class) finish first.
    setTimeout(() => {
      if (target) {
        apply(target, true);
      }
    }, 0);
  };

  const listen = (): void => {
    if (stopListening) {
      return;
    }
    const subscribe = moduleExports(loader, DARK_MODE_MODULE)?.onDarkModeChange;
    if (typeof subscribe !== 'function') {
      // Not loaded yet: the next `apply` subscribes again.
      return;
    }
    // Facebook's emitters hand back either an unsubscribe function or a `{ remove }` subscription.
    const subscription: unknown = subscribe(onChange);
    stopListening = () => {
      if (typeof subscription === 'function') {
        subscription();
      } else if (isObject(subscription) && typeof subscription.remove === 'function') {
        subscription.remove();
      }
    };
  };

  const stop = (): void => {
    clearTimeout(retryTimer);
    stopListening?.();
    stopListening = undefined;
  };

  const retry = (mode: DisplayMode, deadline: number): void => {
    if (target === mode && !apply(mode) && Date.now() < deadline) {
      retryTimer = setTimeout(retry, RETRY_MS, mode, deadline);
    }
  };

  const restore = (): void => {
    stop();
    setStamp(null);
    // Only undo our own dispatch: touching the root class when nothing was switched would
    // override Facebook's own class on routes that force dark mode.
    if (!switched) {
      return;
    }
    switched = false;
    const read = moduleExports(loader, DARK_MODE_MODULE)?.getDarkModeSetting;
    const saved = typeof read === 'function' ? read() : undefined;
    const hook = findSettingHook(loader, doc);
    if (hook && typeof saved === 'string' && SETTINGS.has(saved)) {
      switchTo(hook, saved);
    }
  };

  const action = (payload: Record<string, unknown>): boolean => {
    const mode = payload.mode === 'light' || payload.mode === 'dark' ? payload.mode : null;
    target = mode;
    clearTimeout(retryTimer);
    if (!mode) {
      restore();
      return false;
    }
    if (apply(mode)) {
      return true;
    }
    retryTimer = setTimeout(retry, RETRY_MS, mode, Date.now() + RETRY_WINDOW_MS);
    return false;
  };

  return Object.assign(action, {
    // Like the other page actions, put back what this one changed: once the content side
    // disconnects nothing would ever send `{ mode: null }`, leaving the tab in the theme's mode.
    dispose: () => {
      target = null;
      restore();
    },
  });
}
