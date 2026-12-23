import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOME_REFRESH_MODULE } from './home-refresh';
import {
  createStopFeedRefreshToggle,
  GROUPS_REFRESH_MODULE,
  RETURN_TO_FEED_MODULE,
  STALENESS_MODULE,
} from './page-toggles';
import { checkStopFeedRefresh } from './stop-feed-refresh';
import { debugLoader } from './testing';

interface FakeLoader {
  requireLazy?:
    | ((deps: readonly string[], callback: (...modules: unknown[]) => void) => void)
    | undefined;
  define: (name: string, mod: unknown) => void;
  requested: string[];
}

/** A stand-in for Facebook's `requireLazy` that resolves modules present now or defined later. */
function makeLoader(initial: Record<string, unknown> = {}): FakeLoader {
  const modules = new Map<string, unknown>(Object.entries(initial));
  const waiting = new Map<string, ((mod: unknown) => void)[]>();
  const requested: string[] = [];

  const requireLazy = (deps: readonly string[], callback: (...loaded: unknown[]) => void): void => {
    const [name] = deps;
    if (!name) {
      return;
    }
    requested.push(name);
    if (modules.has(name)) {
      callback(modules.get(name));
    } else {
      const list = waiting.get(name) ?? [];
      list.push(callback);
      waiting.set(name, list);
    }
  };

  return {
    requireLazy,
    requested,
    define(name: string, mod: unknown) {
      modules.set(name, mod);
      const callbacks = waiting.get(name);
      if (callbacks) {
        waiting.delete(name);
        for (const callback of callbacks) {
          callback(mod);
        }
      }
    },
  };
}

/** A stand-in for Facebook's `require`, with every module in `modules` already run. */
function makeRequireLoader(modules: Record<string, unknown>) {
  const modulesMap = Object.fromEntries(
    Object.entries(modules).map(([name, exports]) => [name, { exports, factoryFinished: true }]),
  );
  return debugLoader(modulesMap, modules);
}

describe('createStopFeedRefreshToggle', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('overrides staleness timeouts and restores the exact original values when turned off', () => {
    const staleness = {
      FEED_STALE_TIMEOUT: 600_000,
      FEED_VISIBILITY_TIMEOUT: 120_000,
      FEED_STALE_PUSH_VIEW_TIMEOUT: 1_800_000,
      BADGE_STALE_TIMEOUT: 600_000,
      FEED_MAX_QUERY_AGE_IN_SEC: 180,
      STALE_REFRESH_MODE: 'WARM',
    };
    const loader = makeLoader({ [STALENESS_MODULE]: staleness });
    const toggle = createStopFeedRefreshToggle(loader);

    expect(toggle(true)).toEqual({ enabled: true, patched: [STALENESS_MODULE] });
    expect(staleness.FEED_STALE_TIMEOUT).toBe(Number.POSITIVE_INFINITY);
    expect(staleness.FEED_VISIBILITY_TIMEOUT).toBe(Number.POSITIVE_INFINITY);
    expect(staleness.FEED_STALE_PUSH_VIEW_TIMEOUT).toBeNull();
    // Unrelated constants stay untouched.
    expect(staleness.BADGE_STALE_TIMEOUT).toBe(600_000);
    expect(staleness.FEED_MAX_QUERY_AGE_IN_SEC).toBe(180);
    expect(staleness.STALE_REFRESH_MODE).toBe('WARM');

    expect(toggle(false)).toEqual({ enabled: false, patched: [] });
    expect(staleness.FEED_STALE_TIMEOUT).toBe(600_000);
    expect(staleness.FEED_VISIBILITY_TIMEOUT).toBe(120_000);
    expect(staleness.FEED_STALE_PUSH_VIEW_TIMEOUT).toBe(1_800_000);

    // Turning it back on re-applies without subscribing again.
    expect(toggle(true)).toEqual({ enabled: true, patched: [STALENESS_MODULE] });
    expect(staleness.FEED_VISIBILITY_TIMEOUT).toBe(Number.POSITIVE_INFINITY);
    expect(staleness.FEED_STALE_PUSH_VIEW_TIMEOUT).toBeNull();
    expect(loader.requested).toEqual([
      STALENESS_MODULE,
      RETURN_TO_FEED_MODULE,
      GROUPS_REFRESH_MODULE,
    ]);
  });

  it('disables return-to-feed route eligibility while on and restores the original function when off', () => {
    const original = vi.fn((route: string) => route === 'comet.group' || route === 'comet.watch');
    const rtf = { isRouteEligible: original };
    const loader = makeLoader({ [RETURN_TO_FEED_MODULE]: rtf });
    const toggle = createStopFeedRefreshToggle(loader);

    expect(toggle(true)).toEqual({ enabled: true, patched: [RETURN_TO_FEED_MODULE] });
    expect(rtf.isRouteEligible('comet.group')).toBe(false);
    expect(original).not.toHaveBeenCalled();

    expect(toggle(false)).toEqual({ enabled: false, patched: [] });
    expect(rtf.isRouteEligible).toBe(original);
    expect(rtf.isRouteEligible('comet.group')).toBe(true);
    expect(rtf.isRouteEligible('comet.home')).toBe(false);
  });

  it('gates useGroupsCometCrossFeedRefresh refreshHandler with a stable reference and restores cleanly', () => {
    const seenHandlers: ((...args: unknown[]) => unknown)[] = [];
    const originalHook = vi.fn((props: { refreshHandler: () => void; extra?: string }) => {
      seenHandlers.push(props.refreshHandler);
      return props.extra;
    });
    const groupsMod = { default: originalHook };
    const loader = makeLoader({ [GROUPS_REFRESH_MODULE]: groupsMod });
    const toggle = createStopFeedRefreshToggle(loader);

    expect(toggle(true)).toEqual({ enabled: true, patched: [GROUPS_REFRESH_MODULE] });

    const refreshHandler = vi.fn();
    expect(groupsMod.default({ refreshHandler, extra: 'ok' })).toBe('ok');
    groupsMod.default({ refreshHandler });

    // React Compiler memoizes on `refreshHandler`, so repeated renders must see the same reference.
    expect(seenHandlers).toHaveLength(2);
    expect(seenHandlers[0]).toBe(seenHandlers[1]);

    // While enabled, calling the captured handler does nothing.
    seenHandlers[0]?.();
    expect(refreshHandler).not.toHaveBeenCalled();

    // Turning off restores the hook AND lets an already-captured handler call through.
    expect(toggle(false)).toEqual({ enabled: false, patched: [] });
    expect(groupsMod.default).toBe(originalHook);
    seenHandlers[0]?.();
    expect(refreshHandler).toHaveBeenCalledTimes(1);

    // Turning back on blocks that same already-captured handler again.
    toggle(true);
    seenHandlers[0]?.();
    expect(refreshHandler).toHaveBeenCalledTimes(1);
  });

  it('patches unwrapped default exports via __debug.modulesMap as Facebook delivers them', () => {
    const seen: ((...args: unknown[]) => unknown)[] = [];
    const originalHook = (props: { refreshHandler: () => void }) => {
      seen.push(props.refreshHandler);
    };
    const entry = {
      exports: { default: originalHook },
      defaultExport: originalHook,
      factoryFinished: true,
      hasError: false,
    };
    const modulesMap: Record<string, unknown> = {
      [GROUPS_REFRESH_MODULE]: entry,
    };
    const requireLazy = vi.fn();
    const loader = {
      require: (name: string) => (name === '__debug' ? { modulesMap } : undefined),
      requireLazy,
    };
    const toggle = createStopFeedRefreshToggle(loader);

    expect(toggle(true)).toEqual({ enabled: true, patched: [GROUPS_REFRESH_MODULE] });
    // Passive modulesMap mode must never call requireLazy.
    expect(requireLazy).not.toHaveBeenCalled();
    expect(entry.defaultExport).not.toBe(originalHook);
    expect(entry.exports.default).not.toBe(originalHook);

    const refreshHandler = vi.fn();
    entry.defaultExport({ refreshHandler });
    seen[0]?.();
    expect(refreshHandler).not.toHaveBeenCalled();

    expect(toggle(false)).toEqual({ enabled: false, patched: [] });
    expect(entry.defaultExport).toBe(originalHook);
    expect(entry.exports.default).toBe(originalHook);
    seen[0]?.();
    expect(refreshHandler).toHaveBeenCalledTimes(1);
  });

  it('never executes an uninitialized module factory early and patches it when Facebook initializes it', async () => {
    let qexReady = false;
    const exportsObj: Record<string, unknown> = {};
    const entry: {
      exports: Record<string, unknown>;
      factoryFinished: boolean;
      hasError: boolean;
      factory: (...args: unknown[]) => void;
    } = {
      exports: exportsObj,
      factoryFinished: false,
      hasError: false,
      factory: (_g, _d, _r, _rd, _rl, _m, exportsArg) => {
        if (!qexReady) {
          throw new Error('Invariant Violation: qex 2712 not loaded yet');
        }
        const out = exportsArg as Record<string, unknown>;
        out.FEED_STALE_TIMEOUT = 600_000;
        out.FEED_VISIBILITY_TIMEOUT = 120_000;
        out.FEED_STALE_PUSH_VIEW_TIMEOUT = 1_800_000;
      },
    };
    const modulesMap: Record<string, unknown> = {
      [STALENESS_MODULE]: entry,
    };
    const requireLazy = vi.fn(() => {
      throw new Error('requireLazy must not be called when modulesMap exists');
    });
    const loader = {
      require: (name: string) => (name === '__debug' ? { modulesMap } : undefined),
      requireLazy,
    };
    const toggle = createStopFeedRefreshToggle(loader);

    // Turning on while qex is not ready yet must NOT invoke the factory or throw.
    expect(toggle(true)).toEqual({ enabled: true, patched: [] });
    expect(requireLazy).not.toHaveBeenCalled();
    expect(entry.factoryFinished).toBe(false);

    // Later, Facebook finishes loading qex and invokes the module factory itself.
    qexReady = true;
    entry.factory(null, null, null, null, null, null, exportsObj);
    entry.factoryFinished = true;
    await Promise.resolve();

    expect(exportsObj.FEED_STALE_TIMEOUT).toBe(Number.POSITIVE_INFINITY);
    expect(exportsObj.FEED_VISIBILITY_TIMEOUT).toBe(Number.POSITIVE_INFINITY);
    expect(exportsObj.FEED_STALE_PUSH_VIEW_TIMEOUT).toBeNull();

    // Turning off restores the exact originals.
    expect(toggle(false)).toEqual({ enabled: false, patched: [] });
    expect(exportsObj.FEED_STALE_TIMEOUT).toBe(600_000);
    expect(exportsObj.FEED_VISIBILITY_TIMEOUT).toBe(120_000);
    expect(exportsObj.FEED_STALE_PUSH_VIEW_TIMEOUT).toBe(1_800_000);
  });

  it('waits for requireLazy when started at document_start, and applies to modules loaded later', () => {
    vi.useFakeTimers();
    const loader: FakeLoader = makeLoader();
    const realRequireLazy = loader.requireLazy;
    loader.requireLazy = undefined;

    const toggle = createStopFeedRefreshToggle(loader);
    expect(toggle(true)).toEqual({ enabled: true, patched: [] });

    // Facebook's bootloader defines `requireLazy` shortly after document_start.
    loader.requireLazy = realRequireLazy;
    vi.advanceTimersByTime(60);

    const staleness = {
      FEED_STALE_TIMEOUT: 600_000,
      FEED_VISIBILITY_TIMEOUT: 120_000,
      FEED_STALE_PUSH_VIEW_TIMEOUT: 1_800_000,
    };
    loader.define(STALENESS_MODULE, staleness);
    expect(staleness.FEED_STALE_TIMEOUT).toBe(Number.POSITIVE_INFINITY);
    expect(staleness.FEED_STALE_PUSH_VIEW_TIMEOUT).toBeNull();

    // A module arriving after the toggle was turned off is cached without mutating it.
    toggle(false);
    const rtf = { isRouteEligible: (route: string) => route === 'comet.group' };
    loader.define(RETURN_TO_FEED_MODULE, rtf);
    expect(rtf.isRouteEligible('comet.group')).toBe(true);

    // Turning the toggle back on patches the cached module immediately.
    expect(toggle(true)).toEqual({
      enabled: true,
      patched: [STALENESS_MODULE, RETURN_TO_FEED_MODULE],
    });
    expect(rtf.isRouteEligible('comet.group')).toBe(false);
  });

  it('does not throw when a module is frozen and still patches the rest', () => {
    const frozen = Object.freeze({
      FEED_STALE_TIMEOUT: 600_000,
      FEED_VISIBILITY_TIMEOUT: 120_000,
      FEED_STALE_PUSH_VIEW_TIMEOUT: 1_800_000,
    });
    const rtf = { isRouteEligible: () => true };
    const loader = makeLoader({
      [STALENESS_MODULE]: frozen,
      [RETURN_TO_FEED_MODULE]: rtf,
    });
    const toggle = createStopFeedRefreshToggle(loader);

    expect(toggle(true)).toEqual({ enabled: true, patched: [RETURN_TO_FEED_MODULE] });
    expect(frozen.FEED_STALE_TIMEOUT).toBe(600_000);
    expect(rtf.isRouteEligible()).toBe(false);
  });
});

/**
 * A stand-in for Facebook's Home feed as read on 2026-12-22: the hook copies the
 * timeouts when it renders, and asks its blockers when it is about to refresh.
 */
function mountHomeFeed(staleness: { FEED_VISIBILITY_TIMEOUT: number }, context: object) {
  const visibilityTimeout = staleness.FEED_VISIBILITY_TIMEOUT;
  const blockers = new Set<object>();
  const refresh = vi.fn();
  const blockStaleFeedRefresh = vi.fn(() => {
    const blocker = {};
    blockers.add(blocker);
    return { dispose: () => blockers.delete(blocker) };
  });
  const feed = document.createElement('div');
  feed.setAttribute('role', 'feed');
  Object.assign(feed, {
    __reactFiber$1: {
      tag: 10,
      type: context,
      memoizedProps: { value: { blockStaleFeedRefresh } },
      return: null,
    },
  });
  document.body.replaceChildren(feed);
  return {
    blockers,
    blockStaleFeedRefresh,
    refresh,
    returnAfter(ms: number) {
      globalThis.dispatchEvent(new Event('blur'));
      if (ms > visibilityTimeout && blockers.size === 0) {
        refresh();
      }
    },
  };
}

describe('a Home feed that rendered before the toggle reached it', () => {
  const HOUR = 3_600_000;
  const context = {};
  const makeStaleness = () => ({
    FEED_STALE_TIMEOUT: 600_000,
    FEED_VISIBILITY_TIMEOUT: 120_000,
    FEED_STALE_PUSH_VIEW_TIMEOUT: 1_800_000,
  });
  let toggle: ReturnType<typeof createStopFeedRefreshToggle> | undefined;

  afterEach(() => {
    toggle?.dispose();
    document.body.replaceChildren();
  });

  it('is kept from refreshing, and refreshes again once turned off', () => {
    const staleness = makeStaleness();
    const feed = mountHomeFeed(staleness, context);
    toggle = createStopFeedRefreshToggle(
      makeRequireLoader({ [STALENESS_MODULE]: staleness, [HOME_REFRESH_MODULE]: context }),
    );

    expect(checkStopFeedRefresh(toggle(true))?.patched).toContain(HOME_REFRESH_MODULE);
    feed.returnAfter(HOUR);
    feed.returnAfter(HOUR);
    expect(feed.refresh).not.toHaveBeenCalled();
    expect(feed.blockStaleFeedRefresh).toHaveBeenCalledTimes(1);

    toggle(false);
    expect(feed.blockers.size).toBe(0);
    feed.returnAfter(HOUR);
    expect(feed.refresh).toHaveBeenCalledTimes(1);
  });

  it('is found when the tab is left, however late it mounted', () => {
    const staleness = makeStaleness();
    toggle = createStopFeedRefreshToggle(makeRequireLoader({ [HOME_REFRESH_MODULE]: context }));
    expect(checkStopFeedRefresh(toggle(true))?.patched).toEqual([]);

    const first = mountHomeFeed(staleness, context);
    first.returnAfter(HOUR);
    expect(first.refresh).not.toHaveBeenCalled();

    // Leaving Home and coming back mounts a new feed. The old one is let go.
    const second = mountHomeFeed(staleness, context);
    second.returnAfter(HOUR);
    expect(second.refresh).not.toHaveBeenCalled();
    expect(first.blockers.size).toBe(0);

    toggle.dispose();
    second.returnAfter(HOUR);
    expect(second.refresh).toHaveBeenCalledTimes(1);
  });

  it("still patches and restores the other modules when Facebook's block fails", () => {
    const staleness = makeStaleness();
    const feed = mountHomeFeed(staleness, context);
    toggle = createStopFeedRefreshToggle(
      makeRequireLoader({ [STALENESS_MODULE]: staleness, [HOME_REFRESH_MODULE]: context }),
    );
    const fail = () => {
      throw new Error('Facebook changed this');
    };

    feed.blockStaleFeedRefresh.mockImplementationOnce(fail);
    expect(checkStopFeedRefresh(toggle(true))?.patched).toEqual([STALENESS_MODULE]);

    feed.blockStaleFeedRefresh.mockImplementationOnce(() => ({ dispose: fail }));
    globalThis.dispatchEvent(new Event('blur'));
    expect(feed.blockStaleFeedRefresh).toHaveBeenCalledTimes(2);
    expect(toggle(false)).toEqual({ enabled: false, patched: [] });
    expect(staleness).toEqual(makeStaleness());
  });

  it.each([{ capture: false }, { capture: true }])(
    'is found when an extension hides the event from later listeners (capture: $capture)',
    ({ capture }) => {
      toggle = createStopFeedRefreshToggle(makeRequireLoader({ [HOME_REFRESH_MODULE]: context }), {
        prewarm: true,
      });
      const swallow = (event: Event) => event.stopImmediatePropagation();
      globalThis.addEventListener('blur', swallow, capture);
      try {
        toggle(true);
        const feed = mountHomeFeed(makeStaleness(), context);
        feed.returnAfter(HOUR);
        expect(feed.refresh).not.toHaveBeenCalled();

        toggle(false);
        feed.returnAfter(HOUR);
        expect(feed.refresh).toHaveBeenCalledTimes(1);

        // Switching off and on again keeps our place ahead of the extension.
        toggle(true);
        const next = mountHomeFeed(makeStaleness(), context);
        next.returnAfter(HOUR);
        expect(next.refresh).not.toHaveBeenCalled();
      } finally {
        globalThis.removeEventListener('blur', swallow, capture);
      }
    },
  );

  it('is blocked when the tab is hidden, but not when a field on the page loses focus', () => {
    toggle = createStopFeedRefreshToggle(makeRequireLoader({ [HOME_REFRESH_MODULE]: context }), {
      prewarm: true,
    });
    toggle(true);
    const feed = mountHomeFeed(makeStaleness(), context);
    const field = document.createElement('input');
    document.body.append(field);

    field.dispatchEvent(new FocusEvent('blur'));
    expect(feed.blockStaleFeedRefresh).not.toHaveBeenCalled();

    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    expect(feed.blockStaleFeedRefresh).toHaveBeenCalledTimes(1);
  });

  it('never runs the context module itself', () => {
    mountHomeFeed(makeStaleness(), context);
    const run = vi.fn();
    const modules = {
      get [HOME_REFRESH_MODULE]() {
        return run();
      },
    };
    const modulesMap = { [HOME_REFRESH_MODULE]: { factoryFinished: false } };
    toggle = createStopFeedRefreshToggle(debugLoader(modulesMap, modules));
    toggle(true);
    globalThis.dispatchEvent(new Event('blur'));
    expect(run).not.toHaveBeenCalled();
  });
});

describe('a Groups feed that mounted before the toggle reached it', () => {
  let mountedHandler: (() => void) | undefined;
  const originalHook = (props: { refreshHandler: () => void }) => {
    mountedHandler = props.refreshHandler;
  };
  const makeEntry = () => ({
    exports: { default: originalHook },
    defaultExport: originalHook,
    factoryFinished: true,
  });

  afterEach(() => {
    vi.useRealTimers();
    mountedHandler = undefined;
  });

  it('is kept from refreshing when it loaded while the option was off', () => {
    vi.useFakeTimers();
    const modulesMap: Record<string, unknown> = {};
    const toggle = createStopFeedRefreshToggle(debugLoader(modulesMap), { prewarm: true });
    toggle(true);
    toggle(false);

    const entry = makeEntry();
    modulesMap[GROUPS_REFRESH_MODULE] = entry;
    vi.advanceTimersByTime(1000);
    const refreshHandler = vi.fn();
    entry.defaultExport({ refreshHandler });

    toggle(true);
    mountedHandler?.();
    expect(refreshHandler).not.toHaveBeenCalled();
    toggle.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stays wrapped when an older page-world side is disposed after the new one starts', () => {
    const entry = makeEntry();
    const loader = debugLoader({ [GROUPS_REFRESH_MODULE]: entry });
    const older = createStopFeedRefreshToggle(loader, { prewarm: true });
    const newer = createStopFeedRefreshToggle(loader, { prewarm: true });
    older.dispose();

    const refreshHandler = vi.fn();
    entry.defaultExport({ refreshHandler });
    newer(true);
    mountedHandler?.();
    expect(refreshHandler).not.toHaveBeenCalled();
    newer.dispose();
  });

  it('is kept from refreshing when the hook was prewarmed', () => {
    const entry = makeEntry();
    const toggle = createStopFeedRefreshToggle(debugLoader({ [GROUPS_REFRESH_MODULE]: entry }), {
      prewarm: true,
    });

    const refreshHandler = vi.fn();
    entry.defaultExport({ refreshHandler });
    mountedHandler?.();
    expect(refreshHandler).toHaveBeenCalledTimes(1);

    toggle(true);
    mountedHandler?.();
    expect(refreshHandler).toHaveBeenCalledTimes(1);

    toggle(false);
    mountedHandler?.();
    expect(refreshHandler).toHaveBeenCalledTimes(2);

    toggle.dispose();
    expect(entry.defaultExport).toBe(originalHook);
    expect(entry.exports.default).toBe(originalHook);
  });
});

describe('checkStopFeedRefresh', () => {
  it('accepts a valid toggle answer and rejects malformed data', () => {
    expect(checkStopFeedRefresh({ enabled: true, patched: [STALENESS_MODULE] })).toEqual({
      enabled: true,
      patched: [STALENESS_MODULE],
    });
    expect(checkStopFeedRefresh(null)).toBeNull();
    expect(checkStopFeedRefresh({ enabled: 'yes', patched: [] })).toBeNull();
    expect(checkStopFeedRefresh({ enabled: true, patched: [123] })).toBeNull();
  });
});
