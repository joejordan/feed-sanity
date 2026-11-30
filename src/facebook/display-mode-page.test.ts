import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSetDisplayModeAction, FB_MODE_SYNC_ATTR } from './display-mode-page';

const FIBER_KEY = '__reactFiber$displaymode';

interface Hook {
  memoizedState: unknown;
  queue: { dispatch: ReturnType<typeof vi.fn> } | null;
  next: Hook | null;
}

function settingHook(value: string): Hook {
  const hook: Hook = {
    memoizedState: value,
    queue: {
      dispatch: vi.fn((next: string) => {
        hook.memoizedState = next;
      }),
    },
    next: null,
  };
  return hook;
}

/** Builds a host root fiber; `current` points at itself unless another root is passed. */
function hostRoot(current?: Record<string, unknown>): Record<string, unknown> {
  const root: Record<string, unknown> = { tag: 3 };
  root.stateNode = { current: current ?? root };
  return root;
}

/** A fake Comet page: module registry plus a fiber chain from `[role="banner"]` to the provider. */
function setup({
  setting = 'DISABLED',
  saved = 'DISABLED',
  mounted = true,
}: {
  setting?: string;
  saved?: string;
  mounted?: boolean;
} = {}) {
  const context = { Provider: { name: 'CometDarkModeContext.Provider' } };
  const hook = settingHook(setting);
  // react-compiler's memo cache sits before the setting state in the real provider.
  const owner: Record<string, unknown> = {
    tag: 0,
    type: function CometDarkModeStateProvider() {
      return null;
    },
    memoizedState: { memoizedState: [], queue: null, next: hook },
    return: hostRoot(),
  };
  const contextValue = { setDarkModeSetting: vi.fn(), onDarkModeToggle: vi.fn() };
  const provider = {
    tag: 10,
    type: context.Provider,
    memoizedProps: { value: contextValue },
    return: owner,
  };
  const listeners = new Set<() => void>();
  const darkMode = {
    getDarkModeSetting: vi.fn(() => saved),
    saveDarkModeSetting: vi.fn(),
    onDarkModeChange: vi.fn((listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  const rootClass = { updateDarkModeRootClass: vi.fn() };
  const modulesMap = {
    CometDarkMode: { exports: darkMode },
    CometDarkModeRootClass: { exports: rootClass },
    CometDarkModeContext: { exports: { default: context } },
  };
  const loader = {
    require: (name: string): unknown => (name === '__debug' ? { modulesMap } : undefined),
  };
  const mount = (hostFiberReturn: unknown = provider): void => {
    document.body.innerHTML = '<div role="banner"></div>';
    Object.assign(document.querySelector('[role="banner"]')!, {
      [FIBER_KEY]: { tag: 5, return: hostFiberReturn },
    });
  };
  if (mounted) {
    mount();
  }
  const action = createSetDisplayModeAction(loader);
  const neverSaved = (): void => {
    expect(darkMode.saveDarkModeSetting).not.toHaveBeenCalled();
    expect(contextValue.setDarkModeSetting).not.toHaveBeenCalled();
    expect(contextValue.onDarkModeToggle).not.toHaveBeenCalled();
  };
  const emitChange = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };
  return {
    action,
    hook,
    owner,
    provider,
    listeners,
    rootClass,
    mount,
    neverSaved,
    emitChange,
  };
}

const stamp = (): string | null => document.documentElement.getAttribute(FB_MODE_SYNC_ATTR);

describe('facebook/display-mode-page', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    document.documentElement.removeAttribute(FB_MODE_SYNC_ATTR);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("switches Facebook's mode for this tab without calling anything that saves", () => {
    const page = setup({ setting: 'DISABLED' });

    expect(page.action({ mode: 'dark' })).toBe(true);
    expect(page.hook.queue?.dispatch).toHaveBeenCalledWith('ENABLED');
    expect(page.rootClass.updateDarkModeRootClass).toHaveBeenCalledWith('ENABLED');
    expect(stamp()).toBe('dark');
    page.neverSaved();
  });

  it('leaves a matching setting alone and pins USE_SYSTEM to an explicit one', () => {
    const enabled = setup({ setting: 'ENABLED' });
    enabled.action({ mode: 'dark' });
    expect(enabled.hook.queue?.dispatch).not.toHaveBeenCalled();
    expect(stamp()).toBe('dark');

    // An explicit setting keeps the tab aligned even if the OS flips mid-session.
    const system = setup({ setting: 'USE_SYSTEM', saved: 'USE_SYSTEM' });
    system.action({ mode: 'dark' });
    expect(system.hook.queue?.dispatch).toHaveBeenCalledWith('ENABLED');
    system.action({ mode: null });
    expect(system.hook.queue?.dispatch).toHaveBeenLastCalledWith('USE_SYSTEM');
  });

  it("puts back the account's saved setting and clears the stamp", () => {
    const page = setup({ setting: 'DISABLED', saved: 'DISABLED' });
    page.action({ mode: 'dark' });

    expect(page.action({ mode: null })).toBe(false);
    expect(page.hook.queue?.dispatch).toHaveBeenLastCalledWith('DISABLED');
    expect(page.rootClass.updateDarkModeRootClass).toHaveBeenLastCalledWith('DISABLED');
    expect(stamp()).toBeNull();
    expect(page.listeners.size).toBe(0);
    page.neverSaved();

    // When the account already matched the theme nothing was switched, so restoring leaves
    // Facebook's state and root class alone (it may be forcing dark on this route).
    const matched = setup({ setting: 'ENABLED', saved: 'ENABLED' });
    matched.action({ mode: 'dark' });
    matched.action({ mode: null });
    expect(matched.hook.queue?.dispatch).not.toHaveBeenCalled();
    expect(matched.rootClass.updateDarkModeRootClass).not.toHaveBeenCalled();
    expect(stamp()).toBeNull();
    matched.neverSaved();
  });

  it("re-applies the theme's mode after the user saves a different Facebook setting", () => {
    vi.useFakeTimers();
    const page = setup({ setting: 'DISABLED' });
    page.action({ mode: 'dark' });

    // Facebook's own save path: local state, then listeners.
    page.hook.memoizedState = 'DISABLED';
    page.emitChange();
    vi.runAllTimers();

    expect(page.hook.queue?.dispatch).toHaveBeenLastCalledWith('ENABLED');
    expect(page.rootClass.updateDarkModeRootClass).toHaveBeenLastCalledWith('ENABLED');
    page.neverSaved();
  });

  it('keeps retrying while Facebook is still booting', () => {
    vi.useFakeTimers();
    const page = setup({ mounted: false });

    expect(page.action({ mode: 'dark' })).toBe(false);
    expect(stamp()).toBeNull();

    page.mount();
    vi.advanceTimersByTime(250);
    expect(page.hook.queue?.dispatch).toHaveBeenCalledWith('ENABLED');
    expect(stamp()).toBe('dark');
  });

  it('reads the committed provider when the DOM node points at the stale fiber tree', () => {
    const page = setup({ setting: 'DISABLED' });
    // React committed `ENABLED`; the DOM node still references the stale alternate tree.
    const committedOwner = { ...page.owner, memoizedState: settingHook('ENABLED') };
    const staleOwner = {
      ...page.owner,
      alternate: committedOwner,
      return: hostRoot({ tag: 3 }),
    };
    page.mount({ ...page.provider, return: staleOwner });

    page.action({ mode: 'dark' });
    expect(committedOwner.memoizedState.queue?.dispatch).not.toHaveBeenCalled();
    expect(page.hook.queue?.dispatch).not.toHaveBeenCalled();
  });

  it("stops listening and puts back the account's setting when disposed", () => {
    vi.useFakeTimers();
    const page = setup({ setting: 'DISABLED', saved: 'DISABLED' });
    page.action({ mode: 'dark' });
    page.hook.queue?.dispatch.mockClear();

    page.action.dispose();
    expect(page.hook.queue?.dispatch).toHaveBeenCalledWith('DISABLED');
    expect(stamp()).toBeNull();
    page.hook.queue?.dispatch.mockClear();

    page.emitChange();
    vi.runAllTimers();

    expect(page.listeners.size).toBe(0);
    expect(page.hook.queue?.dispatch).not.toHaveBeenCalled();
    page.neverSaved();
  });

  it('leaves the page alone when disposed before any mode was applied', () => {
    const page = setup({ mounted: false });
    page.action({ mode: 'dark' });
    page.mount();

    page.action.dispose();
    expect(page.hook.queue?.dispatch).not.toHaveBeenCalled();
  });
});
