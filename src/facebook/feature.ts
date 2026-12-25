import type { DomEnvironment } from '../core/dom-env';
import type { Binder, Feature, FeatureDefinition, PageFactory } from '../core/feature';
import type { Locate } from '../core/locator';
import type { OptionSpecs } from '../core/options';
import type { PageWatcher } from '../core/page-watcher';
import type { FeatureData } from '../core/saved';
import type { SetHomeFeedResult } from './home-rails';
import type { KeepFeedPostsAnswer } from './keep-feed-posts';
import type { ComposerInfo, ComposerMode } from './post-composer';
import type { StopFeedRefreshAnswer } from './stop-feed-refresh';
import type { VideoSources } from './video-sources';
import { bindLocate, bindWatch } from '../core/bind';
import { PageBridge } from '../core/bridge';
import { defineFeature as defineCoreFeature } from '../core/feature';
import { IDENTITY_RESOLVER, isLocatorSpec, Locators, readLocatorOverrides } from '../core/locator';
import { pageWatcher } from '../core/page-watcher';
import { isOwnUiElement } from '../core/surface';
import { mountHomeLeftRail, mountHomeRightRail, setHomeFeed } from './home-rails';
import { setKeepFeedPosts } from './keep-feed-posts';
import { isReelPageType, pageContext } from './page';
import { STOP_FEED_REFRESH } from './page-toggles';
import { composerInfo, openPostComposer } from './post-composer';
import { Posts } from './posts';
import * as selectors from './selectors';
import { postSponsored, rightRailSponsored } from './sponsored';
import { setStopFeedRefresh } from './stop-feed-refresh';
import { findStoriesStage, isStoriesStageTrigger } from './stories';
import { videoSources } from './video-sources';
import { Videos } from './videos';

/** Document root marker stamped on always-dark Facebook media-theater routes (`/reel/`, `/reels/`). */
export const FB_THEATER_ATTR = 'data-fs-fb-theater';

/** Document root marker stamped on Facebook Stories routes (`/stories/`). */
export const FB_STORIES_ATTR = 'data-fs-fb-stories';

/** Element marker stamped on Facebook's Stories viewer media stage (direct or push-view dialog). */
export const FB_STORIES_STAGE_ATTR = 'data-fs-fb-stories-stage';

function syncFlagAttr(root: Element, attr: string, active: boolean): void {
  if (active) {
    if (root.getAttribute(attr) !== '1') {
      root.setAttribute(attr, '1');
    }
  } else if (root.hasAttribute(attr)) {
    root.removeAttribute(attr);
  }
}

function watchFacebookRouteAttrs(env: DomEnvironment): () => void {
  let stopStoriesStageWatch: (() => void) | undefined;
  let markedStoriesStage: Element | null = null;
  let storiesStageSyncQueued = false;

  const clearMarkedStoriesStage = (): void => {
    if (markedStoriesStage) {
      markedStoriesStage.removeAttribute(FB_STORIES_STAGE_ATTR);
      markedStoriesStage = null;
    }
  };

  const syncStoriesStage = (): void => {
    storiesStageSyncQueued = false;
    const next = findStoriesStage(env.doc);
    if (next !== markedStoriesStage) {
      clearMarkedStoriesStage();
      markedStoriesStage = next;
    }
    if (next) {
      syncFlagAttr(next, FB_STORIES_STAGE_ATTR, true);
    }
  };

  const scheduleStoriesStageSync = (): void => {
    if (storiesStageSyncQueued) {
      return;
    }
    storiesStageSyncQueued = true;
    queueMicrotask(() => {
      if (storiesStageSyncQueued && stopStoriesStageWatch) {
        syncStoriesStage();
      }
    });
  };

  const setStoriesStageWatchActive = (active: boolean): void => {
    if (!active) {
      storiesStageSyncQueued = false;
      stopStoriesStageWatch?.();
      stopStoriesStageWatch = undefined;
      clearMarkedStoriesStage();
      return;
    }
    syncStoriesStage();
    if (stopStoriesStageWatch) {
      return;
    }
    stopStoriesStageWatch = env.watcher.watchTree({
      added: (el) => {
        if (storiesStageSyncQueued || isOwnUiElement(el)) {
          return;
        }
        if (!markedStoriesStage?.isConnected || isStoriesStageTrigger(el)) {
          scheduleStoriesStageSync();
        }
      },
      removed: (el) => {
        if (storiesStageSyncQueued || isOwnUiElement(el)) {
          return;
        }
        if (!markedStoriesStage || el === markedStoriesStage || !markedStoriesStage.isConnected) {
          scheduleStoriesStageSync();
        }
      },
    });
  };

  const syncRouteAttrs = (): void => {
    const root = env.doc.documentElement;
    if (!root) {
      return;
    }
    const type = pageContext().type;
    const isStories = type === 'stories';
    syncFlagAttr(root, FB_THEATER_ATTR, isReelPageType(type));
    syncFlagAttr(root, FB_STORIES_ATTR, isStories);
    setStoriesStageWatchActive(isStories);
  };

  syncRouteAttrs();
  const stopRouteAttrs = env.watcher.onUrlChange(syncRouteAttrs, { phase: 'teardown' });
  return () => {
    stopRouteAttrs();
    setStoriesStageWatchActive(false);
    env.doc.documentElement?.removeAttribute(FB_THEATER_ATTR);
    env.doc.documentElement?.removeAttribute(FB_STORIES_ATTR);
  };
}

/**
 * The saved value that holds the user's replacement selectors, by locator
 * name: `{ "post-article": ["[role=article]"] }`. Each list replaces that locator's
 * own strategies.
 */
export const LOCATOR_OVERRIDES = 'locators';

/** What a feature can use on a Facebook page. It arrives as `ctx.page` in `setup`. */
export interface FacebookPage {
  /**
   * The locator for one of the specs in `src/facebook/selectors.ts`, with
   * the user's replacement selectors applied. Its `onChange` ends with the
   * feature's scope.
   */
  locate: Locate;
  /** The posts on the page. Subscribing with `onAdd` or `onTrack` starts post detection. */
  posts: Pick<Posts, 'onAdd' | 'onRemove' | 'onReset' | 'onTrack' | 'onUntrack' | 'onUpdate'>;
  /** The videos on the page. Subscribing with `onAdd` starts looking for them. */
  videos: Pick<Videos, 'around' | 'onAdd' | 'onControls' | 'onRemove'>;
  /**
   * What only the page's own world can read, through the page-world bridge
   * (`PageBridge` in `src/core/bridge.ts`). The first question or `onStatus`
   * starts the bridge. A question still open when the feature's scope is
   * disposed is withdrawn, and rejects with `cancelled`.
   */
  bridge: FacebookBridge;
  /**
   * Reports the elements a locator or selector finds as they enter and
   * leave the page, for anything that is not a post. See `PageWatcher.watch`
   * in `src/core/page-watcher.ts`. A locator is looked at again whenever
   * the user's selectors change.
   */
  watch: PageWatcher['watch'];
  /** Optional `DomEnvironment` for Shadow-DOM-aware helpers and route/overlay scoping. */
  env?: DomEnvironment;
  /** Opens Feed Sanity's Options dialog, optionally jumping straight to `initialSection`. */
  openOptions?: (initialSection?: string) => void;
}

/** The page-world bridge as features use it, with Facebook's readers. */
export interface FacebookBridge {
  status: PageBridge['status'];
  onStatus: PageBridge['onStatus'];
  /**
   * The files of the video `element`, checked; see `videoSources` in
   * `src/facebook/video-sources.ts`. Null when no player data was found for
   * it. Rejects with a `BridgeError` when the question could not be asked.
   */
  videoSources: (element: HTMLVideoElement, signal?: AbortSignal) => Promise<VideoSources | null>;
  /**
   * Whether the feed post `element` is an ad, checked; see `postSponsored`
   * in `src/facebook/sponsored.ts`. Null when no feed unit was found for
   * it. Rejects with a `BridgeError` when the question could not be asked.
   */
  postSponsored: (element: Element, signal?: AbortSignal) => Promise<boolean | null>;
  /**
   * Disables Facebook's automatic feed refreshes and return-to-feed redirects
   * while this feature's scope is alive, and restores them when the scope is
   * disposed. Rejects with a `BridgeError` when the toggle could not be sent.
   */
  stopFeedRefresh: (signal?: AbortSignal) => Promise<StopFeedRefreshAnswer | null>;
  /**
   * Keeps scrolled-past feed posts mounted (`maxPosts = 0` for unlimited, or a
   * positive cap) while this feature's scope is alive, and restores Facebook's
   * defaults when the scope is disposed.
   */
  keepFeedPosts: (maxPosts?: number, signal?: AbortSignal) => Promise<KeepFeedPostsAnswer | null>;
  /**
   * The signed-in user's short name and ID for the inline post composer,
   * checked; see `composerInfo` in `src/facebook/post-composer.ts`.
   */
  composerInfo: (element: Element, signal?: AbortSignal) => Promise<ComposerInfo | null>;
  /**
   * Opens Facebook's native "Create post" composer dialog on the current page.
   * Resolves true when Facebook's dialog launcher accepted the request.
   */
  openPostComposer: (mode?: ComposerMode, signal?: AbortSignal) => Promise<boolean>;
  /**
   * Sets Facebook's Home feed style in place on `/` and optionally triggers a
   * Relay refresh so the URL stays `https://www.facebook.com/`.
   */
  setHomeFeed: (
    feedStyle: number | null,
    refresh?: boolean,
    signal?: AbortSignal,
  ) => Promise<SetHomeFeedResult>;
  /** Mounts Facebook's native Home left rail inside `target`, auto-unmounting with scope. */
  mountHomeLeftRail: (target: Element, signal?: AbortSignal) => Promise<(() => void) | null>;
  /** Mounts Facebook's native Home right rail inside `target`, auto-unmounting with scope. */
  mountHomeRightRail: (target: Element, signal?: AbortSignal) => Promise<(() => void) | null>;
  /** Whether a Right Rail unit element is a Sponsored ad unit. */
  rightRailSponsored: (element: Element, signal?: AbortSignal) => Promise<boolean | null>;
}

/** The page-world bridge as `bindPage` takes it, before it is tied to a feature. */
export type PageWorld = Pick<PageBridge, 'ask' | 'mount' | 'onStatus' | 'run' | 'set' | 'status'>;

/** Per-bridge generation counter so stale scope disposals never disable a newer `keepFeedPosts` run. */
const keepFeedPostsGenerations = new WeakMap<PageWorld, number>();

/**
 * `bridge` with `onStatus` tied to the binder's scope, and each question
 * withdrawn when the scope is disposed, with Facebook's readers and toggles
 * on top. A new reader or toggle needs only its typed call here.
 */
function bindBridge(bridge: PageWorld, { scope, listen }: Binder): FacebookBridge {
  const withScope = <T>(
    run: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    // Joined by hand: AbortSignal.any needs Chrome 116, and the page-world
    // script runs from Chrome 111.
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    // Runs at once when the scope is disposed already.
    const settled = scope.add(abort);
    if (signal?.aborted) {
      abort();
    }
    signal?.addEventListener('abort', abort, { once: true });
    return run(controller.signal).finally(() => {
      signal?.removeEventListener('abort', abort);
      settled();
    });
  };
  const ask: PageWorld['ask'] = (element, reader, signal) =>
    withScope((scoped) => bridge.ask(element, reader, scoped), signal);
  const set: PageWorld['set'] = (toggle, enabled, signal) =>
    withScope((scoped) => bridge.set(toggle, enabled, scoped), signal);
  const run: PageWorld['run'] = (action, payload, signal) =>
    withScope((scoped) => bridge.run(action, payload, scoped), signal);
  const mount: PageWorld['mount'] = async (element, name, payload, signal) => {
    const handle = await withScope(
      (scoped) => bridge.mount(element, name, payload, scoped),
      signal,
    );
    if (!handle) {
      return null;
    }
    const stop = scope.add(handle);
    return scope.disposed ? null : stop;
  };
  let keepFeedPostsActive = false;
  let keepFeedPostsPending = 0;
  let keepFeedPostsGen = 0;
  let keepFeedPostsDisabled = false;
  let keepFeedPostsCleanupRegistered = false;

  const disableKeepFeedPostsOnce = (): void => {
    if (keepFeedPostsDisabled || keepFeedPostsGenerations.get(bridge) !== keepFeedPostsGen) {
      return;
    }
    keepFeedPostsDisabled = true;
    void setKeepFeedPosts(bridge, false).catch(() => undefined);
  };

  const ensureKeepFeedPostsCleanup = (): void => {
    if (keepFeedPostsCleanupRegistered) {
      return;
    }
    keepFeedPostsCleanupRegistered = true;
    scope.add(() => {
      const shouldDisable =
        keepFeedPostsActive || (keepFeedPostsPending > 0 && bridge.status().state === 'connected');
      keepFeedPostsActive = false;
      if (shouldDisable) {
        disableKeepFeedPostsOnce();
      }
    });
  };

  return {
    status: () => bridge.status(),
    onStatus: (listener) => listen((guarded) => bridge.onStatus(guarded), listener),
    videoSources: (element, signal) => videoSources({ ask }, element, signal),
    postSponsored: (element, signal) => postSponsored({ ask }, element, signal),
    rightRailSponsored: (element, signal) => rightRailSponsored({ ask }, element, signal),
    composerInfo: (element, signal) => composerInfo({ ask }, element, signal),
    openPostComposer: (mode, signal) => openPostComposer({ run }, mode, signal),
    setHomeFeed: (feedStyle, refresh, signal) => setHomeFeed({ run }, feedStyle, refresh, signal),
    mountHomeLeftRail: (target, signal) => mountHomeLeftRail({ mount }, target, signal),
    mountHomeRightRail: (target, signal) => mountHomeRightRail({ mount }, target, signal),
    keepFeedPosts: (maxPosts = 0, signal) => {
      ensureKeepFeedPostsCleanup();
      keepFeedPostsGen = (keepFeedPostsGenerations.get(bridge) ?? 0) + 1;
      keepFeedPostsGenerations.set(bridge, keepFeedPostsGen);
      keepFeedPostsPending++;
      return setKeepFeedPosts({ run }, true, maxPosts, signal)
        .then((answer) => {
          if (scope.disposed) {
            disableKeepFeedPostsOnce();
          } else {
            keepFeedPostsActive = true;
          }
          return answer;
        })
        .finally(() => {
          keepFeedPostsPending--;
        });
    },
    stopFeedRefresh: (signal) => {
      let active = false;
      let disposed = false;
      // Restores the page-world toggle through the raw bridge so the already-
      // disposed feature scope does not abort the turn-off call.
      const release = scope.add(() => {
        disposed = true;
        if (active) {
          active = false;
          void bridge.set(STOP_FEED_REFRESH, false).catch(() => undefined);
        }
      });
      return setStopFeedRefresh({ set }, true, signal).then(
        (answer) => {
          if (disposed) {
            void bridge.set(STOP_FEED_REFRESH, false).catch(() => undefined);
          } else {
            active = true;
          }
          return answer;
        },
        (error: unknown) => {
          release();
          throw error;
        },
      );
    },
  };
}

/** The page services `bindPage` ties to each feature: a `FacebookPage` with the bridge as it comes. */
export interface PageServices extends Omit<FacebookPage, 'bridge'> {
  bridge: PageWorld;
}

/**
 * Turns page services into a `PageFactory`: each feature gets a view of
 * `page` whose subscriptions end with the feature's scope and whose
 * callbacks are guarded.
 */
export function bindPage(page: PageServices): PageFactory<FacebookPage> {
  return (binder) => {
    const { listen } = binder;
    return {
      locate: bindLocate(page.locate, binder),
      posts: {
        onTrack: (listener) => listen((guarded) => page.posts.onTrack(guarded), listener),
        onUntrack: (listener) => listen((guarded) => page.posts.onUntrack(guarded), listener),
        onAdd: (listener) => listen((guarded) => page.posts.onAdd(guarded), listener),
        onRemove: (listener) => listen((guarded) => page.posts.onRemove(guarded), listener),
        onReset: (listener) => listen((guarded) => page.posts.onReset(guarded), listener),
        onUpdate: (listener) => listen((guarded) => page.posts.onUpdate(guarded), listener),
      },
      videos: {
        around: (element, within) => page.videos.around(element, within),
        onAdd: (listener) => listen((guarded) => page.videos.onAdd(guarded), listener),
        onControls: (listener) => listen((guarded) => page.videos.onControls(guarded), listener),
        onRemove: (listener) => listen((guarded) => page.videos.onRemove(guarded), listener),
      },
      bridge: bindBridge(page.bridge, binder),
      watch: bindWatch({ watch: page.watch }, binder),
      ...(page.env ? { env: page.env } : {}),
      ...(page.openOptions ? { openOptions: page.openOptions } : {}),
    };
  };
}

/** The page services' counts, read by the diagnostics. */
export interface PageStats {
  readonly locators: Pick<Locators, 'names' | 'stats'>;
  readonly posts: Pick<Posts, 'stats'>;
  readonly bridge: Pick<PageBridge, 'status'>;
}

/**
 * Builds the page services. Nothing in them runs until a feature uses it,
 * except reading the user's replacement selectors from `data`, which are
 * applied again whenever they change. `installPageWorld`, from the build's
 * `Platform`, puts the page-world side of the bridge in the page when the
 * bridge is first used. `stats` reads their counts, and `bridge` is the shared page
 * bridge for site-level services outside any feature (such as display-mode sync).
 */
export function createPage(
  data: FeatureData,
  installPageWorld: () => Promise<void>,
  env?: DomEnvironment,
  openOptions?: (initialSection?: string) => void,
): PageFactory<FacebookPage> & { readonly stats: PageStats; readonly bridge: PageBridge } {
  const locators = new Locators(IDENTITY_RESOLVER, Object.values(selectors).filter(isLocatorSpec));
  const overrides = data.value(LOCATOR_OVERRIDES, readLocatorOverrides);
  // The value may have been read already, if something else asked for it first.
  locators.override(overrides.get());
  const stopOverrides = overrides.onChange((value) => locators.override(value));
  const { locate } = locators;
  const posts = new Posts(locate);
  const bridge = new PageBridge(installPageWorld, { reconnectOnReady: Boolean(env) });
  if (env) {
    const stopRouteAttrs = watchFacebookRouteAttrs(env);
    env.scope.add(() => {
      stopRouteAttrs();
      stopOverrides();
      posts.dispose();
      bridge.dispose();
    });
  }
  const page = bindPage({
    locate,
    posts,
    videos: new Videos(locate),
    bridge,
    watch: (selector, handlers, options) =>
      (env ? env.watcher : pageWatcher).watch(selector, handlers, options),
    ...(env ? { env } : {}),
    ...(openOptions ? { openOptions } : {}),
  });
  return Object.assign(page, { stats: { locators, posts, bridge }, bridge });
}

/**
 * Declares a feature. Inside `setup`, `ctx.options` only accepts the keys
 * listed in `options`, and `ctx.page` gives access to the Facebook page.
 */
export function defineFeature<S extends OptionSpecs = Record<never, never>>(
  feature: FeatureDefinition<S, FacebookPage>,
): Feature<FacebookPage> {
  return defineCoreFeature(feature);
}
