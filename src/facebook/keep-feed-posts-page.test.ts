import { describe, expect, it, vi } from 'vitest';
import type { KeepFeedPostsAnswer } from './keep-feed-posts-page';
import type { AnyFunction, PageLoader } from './module-hook';
import { checkKeepFeedPosts, normalizeMaxPosts } from './keep-feed-posts';
import {
  CAPPED_LIST_FACTORY_MODULE,
  CAPPED_LIST_TRACKER_MODULE,
  COMET_VIRTUALIZATION_MODULE,
  createKeepFeedPostsAction,
  USE_CAPPED_LIST_MODULE,
  VIRTUALIZATION_SETTINGS_MODULE,
} from './keep-feed-posts-page';

interface FakeModuleEntry {
  exports?: Record<string, unknown>;
  defaultExport?: AnyFunction;
  factory?: (...args: unknown[]) => unknown;
  factoryFinished?: boolean;
}

const defaultEntry = (fn: AnyFunction): FakeModuleEntry => ({
  exports: { default: fn },
  defaultExport: fn,
  factoryFinished: true,
});

function makeDebugLoader(modulesMap: Record<string, FakeModuleEntry>): PageLoader {
  return {
    require: (name: string) => (name === '__debug' ? { modulesMap } : undefined),
  };
}

describe('keep-feed-posts helpers', () => {
  it('normalizes maxPosts to 0 for unlimited and floors positive numbers', () => {
    expect(normalizeMaxPosts(0)).toBe(0);
    expect(normalizeMaxPosts(-5)).toBe(0);
    expect(normalizeMaxPosts(Number.NaN)).toBe(0);
    expect(normalizeMaxPosts(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeMaxPosts('50')).toBe(0);
    expect(normalizeMaxPosts(250.9)).toBe(250);
  });

  it('validates page-world answers strictly', () => {
    expect(checkKeepFeedPosts({ enabled: true, maxPosts: 0, patched: ['a'] })).toEqual({
      enabled: true,
      maxPosts: 0,
      patched: ['a'],
    });
    expect(checkKeepFeedPosts({ enabled: true, maxPosts: 120.7, patched: [] })).toEqual({
      enabled: true,
      maxPosts: 120,
      patched: [],
    });
    expect(checkKeepFeedPosts({ enabled: true, maxPosts: -1, patched: [] })).toBeNull();
    expect(checkKeepFeedPosts({ enabled: 'yes', maxPosts: 0, patched: [] })).toBeNull();
    expect(checkKeepFeedPosts({ enabled: true, maxPosts: 0, patched: [1] })).toBeNull();
    expect(checkKeepFeedPosts(null)).toBeNull();
  });
});

describe('createKeepFeedPostsAction', () => {
  it('patches all five Comet modules immediately, supports custom caps, and restores cleanly', () => {
    const useCappedList = vi.fn((list: unknown, maxLength: unknown) => ({ list, maxLength }));
    const tracker = vi.fn((props: unknown) => props);
    const closedUseCappedList = vi.fn((list: unknown, maxLength: unknown) => ({
      closed: true,
      list,
      maxLength,
    }));
    const closedTracker = vi.fn((props: unknown) => ({ closed: true, props }));
    const factory = vi.fn(() => ({
      useCometCappedList: closedUseCappedList,
      CappedListItemTracker: closedTracker,
    }));
    const isSurfaceEnabled = vi.fn((_surface: unknown) => true);
    const isHidingDisabled = vi.fn((_surface: unknown) => false);
    const cometVirtualization = vi.fn((props: unknown) => props);

    const useCappedEntry = defaultEntry(useCappedList);
    const trackerEntry = defaultEntry(tracker);
    const factoryEntry = defaultEntry(factory);
    const settingsExports: { isSurfaceEnabled: AnyFunction; isHidingDisabled: AnyFunction } = {
      isSurfaceEnabled,
      isHidingDisabled,
    };
    const settingsEntry: FakeModuleEntry = {
      exports: settingsExports,
      factoryFinished: true,
    };
    const virtEntry = defaultEntry(cometVirtualization);

    const modulesMap: Record<string, FakeModuleEntry> = {
      [USE_CAPPED_LIST_MODULE]: useCappedEntry,
      [CAPPED_LIST_TRACKER_MODULE]: trackerEntry,
      [CAPPED_LIST_FACTORY_MODULE]: factoryEntry,
      [VIRTUALIZATION_SETTINGS_MODULE]: settingsEntry,
      [COMET_VIRTUALIZATION_MODULE]: virtEntry,
    };

    const action = createKeepFeedPostsAction(makeDebugLoader(modulesMap));
    const answer = action({ enabled: true, maxPosts: 0 }) as KeepFeedPostsAnswer;

    expect(answer.enabled).toBe(true);
    expect(answer.maxPosts).toBe(0);
    expect(answer.patched).toEqual([
      USE_CAPPED_LIST_MODULE,
      CAPPED_LIST_TRACKER_MODULE,
      CAPPED_LIST_FACTORY_MODULE,
      COMET_VIRTUALIZATION_MODULE,
      VIRTUALIZATION_SETTINGS_MODULE,
    ]);

    // 1) useCometCappedList overrides maxLength -> 0 (unlimited).
    const patchedHook = useCappedEntry.defaultExport as AnyFunction;
    expect(patchedHook(['a', 'b'], 35)).toEqual({ list: ['a', 'b'], maxLength: 0 });

    // 2) CappedListItemTracker strips cappedItemIDs & visibility callbacks in unlimited mode,
    //    and passes nullish props through with zero cloning.
    const patchedTracker = trackerEntry.defaultExport as AnyFunction;
    expect(
      patchedTracker({
        id: '1',
        children: 'post',
        cappedItemIDs: new Set(['1']),
        onItemOffScreen: vi.fn(),
        onItemOnScreen: vi.fn(),
      }),
    ).toEqual({
      id: '1',
      children: 'post',
      cappedItemIDs: undefined,
      onItemOffScreen: undefined,
      onItemOnScreen: undefined,
    });
    const nullishProps = {
      id: '2',
      children: 'post',
      cappedItemIDs: null,
      onItemOffScreen: null,
      onItemOnScreen: null,
    };
    expect(patchedTracker(nullishProps)).toBe(nullishProps);

    // 3) cometCappedListFactory wraps closure-captured functions with stable identity.
    const patchedFactory = factoryEntry.defaultExport as AnyFunction;
    const firstBuilt = patchedFactory() as {
      useCometCappedList: AnyFunction;
      CappedListItemTracker: AnyFunction;
    };
    const secondBuilt = patchedFactory() as {
      useCometCappedList: AnyFunction;
      CappedListItemTracker: AnyFunction;
    };
    expect(firstBuilt.CappedListItemTracker).toBe(secondBuilt.CappedListItemTracker);
    expect(firstBuilt.useCometCappedList).toBe(secondBuilt.useCometCappedList);
    expect(firstBuilt.useCometCappedList(['x'], 40)).toEqual({
      closed: true,
      list: ['x'],
      maxLength: 0,
    });
    expect(firstBuilt.CappedListItemTracker({ id: '1', cappedItemIDs: new Set(['1']) })).toEqual({
      closed: true,
      props: {
        id: '1',
        cappedItemIDs: undefined,
        onItemOffScreen: undefined,
        onItemOnScreen: undefined,
      },
    });

    // 4) VirtualizationExperimentSettings disables only feed card surfaces.
    expect(settingsExports.isSurfaceEnabled('comet_feed_unit_card')).toBe(false);
    expect(settingsExports.isSurfaceEnabled('comet_feed_show_case_unit')).toBe(false);
    expect(settingsExports.isSurfaceEnabled('thread_list')).toBe(true);
    expect(settingsExports.isHidingDisabled('comet_feed_unit_card')).toBe(true);
    expect(settingsExports.isHidingDisabled('marketplace_item')).toBe(false);

    // 5) CometVirtualization forces disableHiding & unmountHiddenChildren=false only on feed surfaces.
    const patchedVirt = virtEntry.defaultExport as AnyFunction;
    expect(
      patchedVirt({
        callingSurface: 'comet_feed_unit_card',
        disableHiding: false,
        unmountHiddenChildren: true,
      }),
    ).toEqual({
      callingSurface: 'comet_feed_unit_card',
      disableHiding: true,
      unmountHiddenChildren: false,
    });
    const nonFeedProps = {
      callingSurface: 'thread_list',
      disableHiding: false,
      unmountHiddenChildren: true,
    };
    expect(patchedVirt(nonFeedProps)).toBe(nonFeedProps);

    // Switching to an advanced cap passes maxPosts to useCometCappedList and lets tracker honor it.
    action({ enabled: true, maxPosts: 200 });
    expect(patchedHook(['a'], 35)).toEqual({ list: ['a'], maxLength: 200 });
    expect(firstBuilt.useCometCappedList(['x'], 40)).toEqual({
      closed: true,
      list: ['x'],
      maxLength: 200,
    });
    const cappedProps = { id: '1', cappedItemIDs: new Set(['1']) };
    expect(patchedTracker(cappedProps)).toBe(cappedProps);

    // Turning off restores hook/settings immediately and keeps React component & factory identity stable.
    const offAnswer = action({ enabled: false, maxPosts: 0 }) as KeepFeedPostsAnswer;
    expect(offAnswer).toEqual({ enabled: false, maxPosts: 0, patched: [] });
    expect(useCappedEntry.defaultExport).toBe(useCappedList);
    expect(settingsExports.isSurfaceEnabled).toBe(isSurfaceEnabled);
    expect(settingsExports.isHidingDisabled).toBe(isHidingDisabled);
    // Component & factory wrappers stay identity-stable while alive, passing through unchanged.
    expect(trackerEntry.defaultExport).toBe(patchedTracker);
    expect(factoryEntry.defaultExport).toBe(patchedFactory);
    expect(virtEntry.defaultExport).toBe(patchedVirt);
    const offBuilt = patchedFactory() as {
      useCometCappedList: AnyFunction;
      CappedListItemTracker: AnyFunction;
    };
    expect(offBuilt.CappedListItemTracker).toBe(firstBuilt.CappedListItemTracker);
    expect(offBuilt.useCometCappedList(['x'], 40)).toEqual({
      closed: true,
      list: ['x'],
      maxLength: 40,
    });
    expect(patchedTracker(cappedProps)).toBe(cappedProps);
    const feedProps = {
      callingSurface: 'comet_feed_unit_card',
      disableHiding: false,
      unmountHiddenChildren: true,
    };
    expect(patchedVirt(feedProps)).toBe(feedProps);

    // dispose() restores original React component & factory exports cleanly as well.
    action.dispose();
    expect(trackerEntry.defaultExport).toBe(tracker);
    expect(trackerEntry.exports?.default).toBe(tracker);
    expect(factoryEntry.defaultExport).toBe(factory);
    expect(factoryEntry.exports?.default).toBe(factory);
    expect(virtEntry.defaultExport).toBe(cometVirtualization);
    expect(virtEntry.exports?.default).toBe(cometVirtualization);
  });

  it('passively wraps uninitialized Comet factories populating args[6] before entry.exports is assigned', async () => {
    const useCappedList = vi.fn((_list: unknown, maxLength: unknown) => maxLength);
    let factoryCalls = 0;
    const entry: FakeModuleEntry = {
      factoryFinished: false,
      factory: (...args: unknown[]) => {
        factoryCalls++;
        const exportsArg = args[6] as Record<string, unknown>;
        exportsArg.default = useCappedList;
        // Simulate Haste finalizing `entry.exports` and `entry.defaultExport` after factory returns.
        queueMicrotask(() => {
          entry.exports = exportsArg;
          entry.defaultExport = exportsArg.default as AnyFunction;
          entry.factoryFinished = true;
        });
      },
    };
    const modulesMap: Record<string, FakeModuleEntry> = {
      [USE_CAPPED_LIST_MODULE]: entry,
    };

    const action = createKeepFeedPostsAction(makeDebugLoader(modulesMap));
    action({ enabled: true, maxPosts: 0 });
    expect(factoryCalls).toBe(0);

    // Comet initializes the module via Haste's 7-arg factory signature.
    const exportsArg: Record<string, unknown> = {};
    entry.factory?.(null, null, null, null, null, null, exportsArg);
    // Synchronously patched on `exportsArg.default` before Haste copies it to `defaultExport`.
    expect(exportsArg.default).not.toBe(useCappedList);
    expect((exportsArg.default as AnyFunction)([], 50)).toBe(0);

    await Promise.resolve();
    await Promise.resolve();

    expect(factoryCalls).toBe(1);
    const wrapped = entry.defaultExport as AnyFunction;
    expect(wrapped).not.toBe(useCappedList);
    expect(wrapped([], 50)).toBe(0);

    action.dispose();
    expect(entry.defaultExport).toBe(useCappedList);
    expect(entry.exports?.default).toBe(useCappedList);
  });

  it('prewarms at document_start so callers capturing cometCappedListFactory before enable still switch live', () => {
    const rawUseCappedList = vi.fn((_list: unknown, maxLength: unknown) => maxLength);
    const rawTracker = vi.fn((props: unknown) => props);
    const rawFactory = vi.fn(() => ({
      useCometCappedList: rawUseCappedList,
      CappedListItemTracker: rawTracker,
    }));
    const rawIsSurfaceEnabled = vi.fn((_surface: unknown) => true);

    const factoryEntry = defaultEntry(rawFactory);
    const settingsExports: { isSurfaceEnabled: AnyFunction } = {
      isSurfaceEnabled: rawIsSurfaceEnabled,
    };
    const modulesMap: Record<string, FakeModuleEntry> = {
      [CAPPED_LIST_FACTORY_MODULE]: factoryEntry,
      [VIRTUALIZATION_SETTINGS_MODULE]: { exports: settingsExports, factoryFinished: true },
    };

    // Start prewarmed at document_start before the content script enables the feature.
    const action = createKeepFeedPostsAction(makeDebugLoader(modulesMap), { prewarm: true });

    // CometNewsFeed calls cometCappedListFactory() during early boot while enabled is still false.
    const captured = (factoryEntry.defaultExport as AnyFunction)() as {
      useCometCappedList: AnyFunction;
      CappedListItemTracker: AnyFunction;
    };

    // Before enable: behaves identically to native Facebook (pass-through).
    expect(captured.useCometCappedList([], 35)).toBe(35);
    expect(settingsExports.isSurfaceEnabled('comet_feed_unit_card')).toBe(true);

    // Content script finishes reading storage and enables keep-feed-posts.
    action({ enabled: true, maxPosts: 0 });
    expect(captured.useCometCappedList([], 35)).toBe(0);
    expect(captured.CappedListItemTracker({ id: '1', cappedItemIDs: new Set(['1']) })).toEqual({
      id: '1',
      cappedItemIDs: undefined,
      onItemOffScreen: undefined,
      onItemOnScreen: undefined,
    });
    expect(settingsExports.isSurfaceEnabled('comet_feed_unit_card')).toBe(false);

    // Disposing restores every original export cleanly.
    action.dispose();
    expect(factoryEntry.defaultExport).toBe(rawFactory);
    expect(settingsExports.isSurfaceEnabled).toBe(rawIsSurfaceEnabled);
  });
});
