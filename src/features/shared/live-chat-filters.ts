// Shared site-agnostic Live Chat filtering factory designed for YouTube Live Chat
// today and Kick.com / Twitch.tv live chat adapters next:
// - Unified Content Shields (`emojis` + `minWords` + muted `keywords`) backed by
//   `core/content-signals` & `bindContentShieldScope`
// - Shared floating lower-right filter dock (`ScopeFilterInstrument`) with live
//   filtered counts, presets, Emojis (`Allow` | `Emoji-only` | `Limit` + `Max` stepper),
//   Minimum written words stepper, Show all / Resume pause, and optional CSS clutter toggles
// - Optional anti-jitter pre-hide CSS, child-mutation hydration coalescing (via
//   `PageWatcher.watchTree` with zero duplicate `MutationObserver`s), and layout-sync hooks
// - Zero idle observers, styles, or docks when all message shields are inactive

import type {
  ContentShieldCapability,
  ContentSignals,
  LiveChatSignalsExtractOptions,
} from '../../core/content-signals';
import type { DomEnvironment } from '../../core/dom-env';
import type { Feature } from '../../core/feature';
import type { OptionSpec } from '../../core/options';
import type { Scope } from '../../core/scope';
import type { ContentShieldHideReason, ContentShieldOptionKeys } from './content-shields';
import type { FilterableItem, ItemFilterController } from './item-filters';
import type { QuickToggleSpec } from './quick-toggles';
import {
  extractLiveChatMessageSignals,
  isDefaultChatEmojiImage,
  LIVE_CHAT_SHIELD_CAPABILITIES,
} from '../../core/content-signals';
import { addStyle, parentAcrossShadows } from '../../core/dom';
import { createLogger } from '../../core/log';
import { watchOptionChange, watchOptionScope } from '../../core/options';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import {
  bindContentShieldScope,
  buildContentShieldOptionSpecs,
  classifyContentShieldItem,
  createShieldPatchHandler,
  isContentShieldReason,
} from './content-shields';
import { createItemFilterController } from './item-filters';
import { createLazyItemSource, isHtmlElement } from './item-stream';
import { buildQuickToggleOptionSpecs, createQuickToggleGroup } from './quick-toggles';
import { createScopeFilterHost } from './scope-filter-bar';

export interface LiveChatFilterablePage {
  readonly env: DomEnvironment;
}

/** CSS-only live chat clutter toggle (e.g. Super Chats, reactions, cheers, pinned banners). */
export interface LiveChatCssToggleSpec extends QuickToggleSpec {
  readonly styleId: string;
  readonly css: string;
}

export interface LiveChatPrehideConfig {
  readonly styleId: string;
  readonly checkedAttr: string;
  /** Optional custom pre-hide CSS (defaults to hiding unchecked `messageSelector` rows). */
  readonly css?: string;
}

export interface LiveChatMessageClassifierOptions {
  /** Resolves the message-body element inside a row (return `null` if unhydrated). */
  readonly resolveMessageContainer: (row: Element) => Element | null;
  /** Predicate identifying custom emote `<img>` elements (defaults to `isDefaultChatEmojiImage`). */
  readonly isEmojiImage?: (img: Element) => boolean;
  /** Optional predicate identifying `@mention` elements excluded from written word counts. */
  readonly isMentionElement?: (el: Element) => boolean;
  /** Optional predicate skipping non-body chrome inside the resolved message container. */
  readonly skipElement?: (el: Element) => boolean;
  /** Optional lowercase text reader for muted-keyword matching (defaults to `row.textContent`). */
  readonly readLowerText?: (row: Element) => string;
  /** Whether to pierce open `ShadowRoot`s when extracting message signals (defaults to `false`). */
  readonly pierceShadow?: boolean;
  /** Supported Content Shield capabilities (defaults to `LIVE_CHAT_SHIELD_CAPABILITIES`). */
  readonly capabilities?: readonly ContentShieldCapability[];
}

export interface SharedLiveChatFiltersConfig<P extends LiveChatFilterablePage>
  extends LiveChatMessageClassifierOptions {
  readonly id: string;
  readonly logName: string;
  readonly shieldKeys: ContentShieldOptionKeys;
  /** Scope ID reported to `ContentShieldTracker` (defaults to `'live-chat'`). */
  readonly shieldScopeId?: string;
  /** Optional legacy option migrations forwarded to `buildContentShieldOptionSpecs`. */
  readonly migrations?: Partial<
    Record<keyof ContentShieldOptionKeys, NonNullable<OptionSpec['migrate']>>
  >;
  readonly showDockKey: string;
  readonly dockOptionSection?: string;
  readonly dockOptionGroup?: string;
  readonly dockOptionTitle?: string;
  readonly dockOptionDescription?: string;
  /** CSS selector matching individual live-chat message rows inside a chat environment. */
  readonly messageSelector: string;
  /** Optional stable message ID reader (defaults to `row.id || null`). */
  readonly readMessageId?: (row: Element) => string | null;
  /** Optional message-list container finder used to bound mutation walks and layout syncs. */
  readonly findListContainer?: (row: Element) => Element | null;
  /** Coalesce late framework hydration & recycled-row child mutations (default `true`). */
  readonly watchChildMutations?: boolean;
  /** Optional pre-hide stylesheet configuration to prevent scroll-jitter before evaluation. */
  readonly prehide?: LiveChatPrehideConfig;
  /** Optional post-flush hook invoked for list containers whose visibility changed. */
  readonly onContainersChanged?: (containers: Iterable<Element>) => void;
  /**
   * Discovers each chat `DomEnvironment` on the page and invokes `onEnv(chatEnv)`.
   * Defaults to `page.env` directly (for main-document chats like Twitch & Kick);
   * iframe-hosted chats like YouTube supply an `onIframe`-based adapter while
   * the factory manages the dual-lifetime child scope automatically.
   */
  readonly forEachChatEnv?: (
    page: P,
    parentScope: Scope,
    onEnv: (chatEnv: DomEnvironment) => void,
  ) => void;
  /** Optional CSS-only clutter toggles mirrored into every chat environment & shown in the dock. */
  readonly cssToggles?: readonly LiveChatCssToggleSpec[];
  readonly tagPrefix: string;
  readonly popoverId?: string;
  readonly scopeTitle?: string;
  readonly dockObstacleSelector?: string;
  readonly dockObstacleAttributes?: readonly string[];
}

interface ChatMessageItem extends FilterableItem {
  readonly container: Element | null;
}

function buildExtractOptions(
  options: Pick<
    LiveChatMessageClassifierOptions,
    'isEmojiImage' | 'isMentionElement' | 'skipElement' | 'pierceShadow'
  >,
): LiveChatSignalsExtractOptions {
  return {
    isEmojiImage: options.isEmojiImage ?? isDefaultChatEmojiImage,
    skipAttr: OWN_ATTR,
    ...(options.isMentionElement ? { isMentionElement: options.isMentionElement } : {}),
    ...(options.skipElement ? { skipElement: options.skipElement } : {}),
    pierceShadow: options.pierceShadow ?? false,
  };
}

/** Extracts `ContentSignals` for one live-chat row, or `null` when unhydrated/empty. */
export function readLiveChatMessageSignals(
  row: Element,
  options: Pick<
    LiveChatMessageClassifierOptions,
    'resolveMessageContainer' | 'isEmojiImage' | 'isMentionElement' | 'skipElement' | 'pierceShadow'
  >,
  precomputedExtract?: LiveChatSignalsExtractOptions,
): ContentSignals | null {
  const container = options.resolveMessageContainer(row);
  if (!container) {
    return null;
  }
  return extractLiveChatMessageSignals(
    container,
    precomputedExtract ?? buildExtractOptions(options),
  );
}

function getParentElement(el: Element): Element | null {
  return el.parentElement;
}

interface ChatFlushTracker {
  readonly onStart: () => void;
  readonly onRemoved: (row: HTMLElement) => void;
  readonly onStop: (containers: readonly Element[]) => void;
  readonly recordEvaluation: (row: HTMLElement) => void;
  readonly flush: (
    containerOf: (row: HTMLElement) => Element | null,
    allContainers: () => Iterable<Element>,
  ) => void;
  readonly flushPendingStop: () => void;
}

function createChatFlushTracker(
  checkedAttr: string | undefined,
  onContainersChanged: ((containers: Iterable<Element>) => void) | undefined,
): ChatFlushTracker {
  const pendingCheck = new Map<HTMLElement, boolean>();
  const lastHiddenRows = new Set<HTMLElement>();
  const dirtyContainers = new Set<Element>();
  const pendingStopContainers = new Set<Element>();
  let needInitialSync = false;

  const flushContainers = (containers: Set<Element>): void => {
    if (containers.size === 0) {
      return;
    }
    onContainersChanged?.(containers);
    containers.clear();
  };

  return {
    onStart: () => {
      needInitialSync = true;
    },
    onRemoved: (row) => {
      pendingCheck.delete(row);
      lastHiddenRows.delete(row);
    },
    onStop: (containers) => {
      pendingCheck.clear();
      lastHiddenRows.clear();
      needInitialSync = false;
      for (const container of containers) {
        pendingStopContainers.add(container);
      }
    },
    recordEvaluation: (row) => {
      const wasChecked = checkedAttr ? row.hasAttribute(checkedAttr) : true;
      pendingCheck.set(row, wasChecked && !lastHiddenRows.has(row));
    },
    flush: (containerOf, allContainers) => {
      if (pendingCheck.size === 0 && pendingStopContainers.size === 0 && !needInitialSync) {
        return;
      }
      for (const [row, wasVisible] of pendingCheck) {
        if (!row.isConnected) {
          lastHiddenRows.delete(row);
          continue;
        }
        if (checkedAttr && !row.hasAttribute(checkedAttr)) {
          row.setAttribute(checkedAttr, '');
        }
        const isVisible = row.getAttribute(HIDDEN_ATTR) !== 'none';
        if (isVisible) {
          lastHiddenRows.delete(row);
        } else {
          lastHiddenRows.add(row);
        }
        if (onContainersChanged && wasVisible !== isVisible) {
          const container = containerOf(row);
          if (container) {
            dirtyContainers.add(container);
          }
        }
      }
      pendingCheck.clear();
      if (needInitialSync) {
        needInitialSync = false;
        if (onContainersChanged) {
          for (const container of allContainers()) {
            dirtyContainers.add(container);
          }
        }
      }
      for (const container of pendingStopContainers) {
        dirtyContainers.add(container);
      }
      pendingStopContainers.clear();
      flushContainers(dirtyContainers);
    },
    flushPendingStop: () => {
      flushContainers(pendingStopContainers);
    },
  };
}

function createLiveChatMessageStream(
  chatEnv: DomEnvironment,
  config: {
    readonly log: ReturnType<typeof createLogger>;
    readonly messageSelector: string;
    readonly readMessageId: (row: Element) => string | null;
    readonly findListContainer?: (row: Element) => Element | null;
    readonly watchChildMutations: boolean;
    readonly pierceShadow: boolean;
    readonly prehide?: LiveChatPrehideConfig;
    readonly tracker?: ChatFlushTracker;
  },
) {
  const rows = new Map<HTMLElement, ChatMessageItem>();
  const listContainers = new Map<Element, number>();
  const prehideBaseSelector = config.messageSelector.includes(',')
    ? `:is(${config.messageSelector})`
    : config.messageSelector;
  const resolvedPrehide = config.prehide
    ? {
        styleId: config.prehide.styleId,
        checkedAttr: config.prehide.checkedAttr,
        css:
          config.prehide.css ??
          `${prehideBaseSelector}:not([${config.prehide.checkedAttr}]) { display: none !important; }`,
      }
    : undefined;

  const releaseRow = (row: HTMLElement): void => {
    const existing = rows.get(row);
    rows.delete(row);
    const container = existing?.container;
    if (!container) {
      return;
    }
    const next = (listContainers.get(container) ?? 1) - 1;
    if (next <= 0) {
      listContainers.delete(container);
    } else {
      listContainers.set(container, next);
    }
  };

  const retainRow = (row: HTMLElement): ChatMessageItem => {
    if (rows.has(row)) {
      releaseRow(row);
    }
    const container = config.findListContainer?.(row) ?? null;
    const item: ChatMessageItem = { element: row, id: config.readMessageId(row), container };
    rows.set(row, item);
    if (container) {
      listContainers.set(container, (listContainers.get(container) ?? 0) + 1);
    }
    return item;
  };

  const nextParent = config.pierceShadow ? parentAcrossShadows : getParentElement;

  const findTrackedRow = (el: Element): HTMLElement | null => {
    for (let cur: Element | null = el; cur !== null; cur = nextParent(cur)) {
      if (rows.has(cur as HTMLElement)) {
        return cur as HTMLElement;
      }
      if (listContainers.has(cur)) {
        return null;
      }
    }
    return null;
  };

  const { source } = createLazyItemSource<ChatMessageItem>(config.log, (hub) => {
    config.tracker?.onStart();
    const stopPrehideStyle = resolvedPrehide
      ? addStyle(resolvedPrehide.styleId, resolvedPrehide.css, chatEnv.doc)
      : undefined;
    const checkedAttr = resolvedPrehide?.checkedAttr;
    const pendingMutated = new Set<HTMLElement>();
    let mutationFlushQueued = false;

    const flushMutated = (): void => {
      mutationFlushQueued = false;
      if (!hub.isStarted() || pendingMutated.size === 0) {
        pendingMutated.clear();
        return;
      }
      const batch = [...pendingMutated];
      pendingMutated.clear();
      for (const row of batch) {
        if (!hub.isStarted()) {
          break;
        }
        const cached = rows.get(row);
        if (cached && row.isConnected) {
          const nextId = config.readMessageId(row);
          if (nextId === cached.id) {
            hub.upsert(row, cached);
          } else {
            const refreshed: ChatMessageItem = { ...cached, id: nextId };
            rows.set(row, refreshed);
            hub.upsert(row, refreshed);
          }
        }
      }
    };

    const evictTrackedRow = (row: HTMLElement): void => {
      pendingMutated.delete(row);
      releaseRow(row);
      if (checkedAttr) {
        row.removeAttribute(checkedAttr);
      }
      config.tracker?.onRemoved(row);
      hub.evict(row);
    };

    const stopWatch = chatEnv.watch(config.messageSelector, {
      added: (el) => {
        if (!isHtmlElement(el)) {
          return;
        }
        hub.upsert(el, retainRow(el));
      },
      removed: (el) => {
        if (!isHtmlElement(el)) {
          return;
        }
        evictTrackedRow(el);
      },
    });

    const stopUrl = chatEnv.onUrlChange(() => {
      for (const row of [...rows.keys()]) {
        if (!hub.isStarted()) {
          return;
        }
        if (!row.isConnected) {
          evictTrackedRow(row);
        }
      }
      hub.reset();
    });

    const onParentMutated = (parent: Element): void => {
      if (rows.size === 0 || listContainers.has(parent)) {
        return;
      }
      const row = findTrackedRow(parent);
      if (!row) {
        return;
      }
      pendingMutated.add(row);
      if (!mutationFlushQueued) {
        mutationFlushQueued = true;
        queueMicrotask(flushMutated);
      }
    };

    const stopTree = config.watchChildMutations
      ? chatEnv.watcher.watchTree({ mutated: onParentMutated })
      : undefined;
    const shadowTreeCleanups = new Set<() => void>();
    const stopShadowRoots =
      config.watchChildMutations && config.pierceShadow && chatEnv.pierceShadow
        ? chatEnv.onShadowRoot((root, rootScope) => {
            const shadowWatcher = chatEnv.shadowWatcherOf(root);
            if (!shadowWatcher) {
              return;
            }
            const stopShadowTree = shadowWatcher.watchTree({ mutated: onParentMutated });
            let cleaned = false;
            const cleanup = (): void => {
              if (cleaned) {
                return;
              }
              cleaned = true;
              shadowTreeCleanups.delete(cleanup);
              unbindRootScope();
              stopShadowTree();
            };
            const unbindRootScope = rootScope.add(cleanup);
            shadowTreeCleanups.add(cleanup);
          })
        : undefined;

    return () => {
      mutationFlushQueued = false;
      pendingMutated.clear();
      stopShadowRoots?.();
      for (const cleanup of [...shadowTreeCleanups]) {
        cleanup();
      }
      shadowTreeCleanups.clear();
      stopTree?.();
      stopUrl();
      stopWatch();
      stopPrehideStyle?.();
      if (checkedAttr) {
        for (const row of rows.keys()) {
          row.removeAttribute(checkedAttr);
        }
      }
      const stoppedContainers = [...listContainers.keys()];
      rows.clear();
      listContainers.clear();
      config.tracker?.onStop(stoppedContainers);
    };
  });

  return {
    source,
    containerOf: (row: HTMLElement): Element | null => rows.get(row)?.container ?? null,
    containers: (): Iterable<Element> => listContainers.keys(),
  };
}

function attachScopedEnv(
  parentScope: Scope,
  chatEnv: DomEnvironment,
  attach: (chatEnv: DomEnvironment, chatScope: Scope) => void,
): void {
  if (parentScope.disposed || chatEnv.scope.disposed) {
    return;
  }
  const chatScope = parentScope.child();
  const unbindEnv = chatEnv.scope.add(() => chatScope.dispose());
  chatScope.add(unbindEnv);
  attach(chatEnv, chatScope);
}

function defaultForEachChatEnv<P extends LiveChatFilterablePage>(
  page: P,
  _parentScope: Scope,
  onEnv: (chatEnv: DomEnvironment) => void,
): void {
  onEnv(page.env);
}

/**
 * Factory for site-agnostic Live Chat filtering (YouTube Live Chat, Kick, Twitch).
 * Wires Content Shields (`emojis` + `minWords` + muted `keywords`), optional
 * CSS-only stream clutter toggles, lazy DOM watching with zero idle observers,
 * and a compact floating lower-right filter dock with live presets & steppers.
 */
export function createLiveChatFiltersFeature<P extends LiveChatFilterablePage>(
  config: SharedLiveChatFiltersConfig<P>,
): Feature<P> {
  const capabilities = config.capabilities ?? LIVE_CHAT_SHIELD_CAPABILITIES;
  const shieldScopeId = config.shieldScopeId ?? 'live-chat';
  const cssToggles = config.cssToggles ?? [];
  const log = createLogger(config.logName);
  const discoverChatEnvs = config.forEachChatEnv ?? defaultForEachChatEnv;
  const readMessageId = config.readMessageId ?? ((row: Element) => row.id || null);
  const watchChildMutations = config.watchChildMutations ?? true;
  const pierceShadow = config.pierceShadow ?? false;
  const checkedAttr = config.prehide?.checkedAttr;
  const needsFlushTracking = Boolean(checkedAttr || config.onContainersChanged);
  const extractOptions = buildExtractOptions(config);
  const readLowerText =
    config.readLowerText ?? ((row: Element) => (row.textContent ?? '').toLowerCase());

  const optionsSpec: Record<string, OptionSpec> = {
    ...buildQuickToggleOptionSpecs(cssToggles),
    ...buildContentShieldOptionSpecs(config.shieldKeys, {
      section: 'Filtering',
      group: 'Content shields',
      nounSingular: 'message',
      nounPlural: 'messages',
      capabilities,
      ...(config.migrations ? { migrations: config.migrations } : {}),
    }),
    [config.showDockKey]: {
      section: config.dockOptionSection ?? 'Live Chat',
      group: config.dockOptionGroup ?? 'Chat Filtering',
      title: config.dockOptionTitle ?? 'Show floating Live Chat filter dock',
      description:
        config.dockOptionDescription ??
        'Show a compact lower-right filter pill inside Live Chat with live filtered counts, presets, and emoji/word shields.',
      keywords: ['dock', 'floating', 'toolbar', 'pill', 'counter', 'chat'],
      default: true,
    },
  };

  return {
    id: config.id,
    options: optionsSpec,
    setup({ page, options, data, scope }) {
      const forEachScopedEnv = (
        parentScope: Scope,
        attach: (chatEnv: DomEnvironment, chatScope: Scope) => void,
      ): void => {
        discoverChatEnvs(page, parentScope, (chatEnv) => {
          attachScopedEnv(parentScope, chatEnv, attach);
        });
      };

      for (const toggle of cssToggles) {
        watchOptionScope(options, scope, toggle.optionKey, (optScope) => {
          forEachScopedEnv(optScope, (chatEnv, chatScope) => {
            chatEnv.addStyle(chatScope, toggle.styleId, toggle.css);
          });
        });
      }

      let showDock = options.get(config.showDockKey) === true;
      let messageFilterScope: Scope | undefined;
      const envControllers = new Set<{
        readonly controller: ItemFilterController;
        readonly flushDock: () => void;
      }>();

      const cssToggleGroup =
        cssToggles.length > 0
          ? createQuickToggleGroup(options, scope, cssToggles, {
              onChange: () => {
                for (const entry of envControllers) {
                  entry.flushDock();
                }
              },
            })
          : undefined;

      const shieldBinding = bindContentShieldScope(options, scope, {
        keys: config.shieldKeys,
        capabilities,
        onChange: () => syncMessageFilters(),
      });

      const attachMessageFilterEnv = (chatEnv: DomEnvironment, chatScope: Scope): void => {
        const tracker = needsFlushTracking
          ? createChatFlushTracker(checkedAttr, config.onContainersChanged)
          : undefined;

        // Registered FIRST so LIFO `chatScope.dispose()` runs it LAST — after `controller`
        // and `chatStream` have removed every hidden mark and pre-hide style — letting
        // host layout hooks measure the true restored height when all filters disable.
        if (tracker && config.onContainersChanged) {
          chatScope.add(() => tracker.flushPendingStop());
        }

        const chatStream = createLiveChatMessageStream(chatEnv, {
          log,
          messageSelector: config.messageSelector,
          readMessageId,
          ...(config.findListContainer ? { findListContainer: config.findListContainer } : {}),
          watchChildMutations,
          pierceShadow,
          ...(config.prehide ? { prehide: config.prehide } : {}),
          ...(tracker ? { tracker } : {}),
        });

        const controller = createItemFilterController<
          ChatMessageItem,
          ContentShieldHideReason | null
        >({
          source: chatStream.source,
          data,
          scope: chatScope,
          badge: () => undefined,
          itemNoun: 'message',
          pierceShadow,
          useCustomFilters: false,
          onRouteChange: chatEnv.onUrlChange,
          shieldScope: {
            scopeId: shieldScopeId,
            isShieldReason: (reason) => isContentShieldReason(reason, true),
          },
          hasBuiltInRules: shieldBinding.hasActive,
          shouldBuiltInHide: (item) => {
            const row = item.element;
            tracker?.recordEvaluation(row);
            return classifyContentShieldItem(
              shieldBinding.getState(),
              shieldBinding.getKeywords(),
              () => readLiveChatMessageSignals(row, config, extractOptions),
              () => readLowerText(row),
              capabilities,
            );
          },
          classifyHidden: (_item, result) =>
            result.builtInReason === 'keyword' ? 'custom' : 'other',
        });

        if (tracker) {
          chatScope.add(
            controller.onFlush(() => tracker.flush(chatStream.containerOf, chatStream.containers)),
          );
        }

        const dockHost = createScopeFilterHost({
          doc: chatEnv.doc,
          scope: chatScope,
          env: chatEnv,
          controller,
          config: {
            mode: 'floating',
            tagPrefix: config.tagPrefix,
            popoverId: config.popoverId ?? `fs-${config.tagPrefix}-popover`,
            nounSingular: 'message',
            nounPlural: 'messages',
            scopeTitle: config.scopeTitle ?? 'Live Chat',
            shieldCapabilities: capabilities,
            ...(config.dockObstacleSelector
              ? { dockObstacleSelector: config.dockObstacleSelector }
              : {}),
            ...(config.dockObstacleAttributes
              ? { dockObstacleAttributes: config.dockObstacleAttributes }
              : {}),
          },
          handlers: {
            patchShields: createShieldPatchHandler(shieldBinding, controller.isPaused, () =>
              controller.setPaused(false),
            ),
          },
          shouldMount: () => showDock,
          canSchedule: () => showDock,
          getExtraState: () => ({
            shields: shieldBinding.getState(),
            ...(cssToggleGroup ? { extraToggles: cssToggleGroup.dockItems() } : {}),
          }),
        });

        const entry = {
          controller,
          flushDock: () => dockHost.flush(),
        };
        envControllers.add(entry);
        chatScope.add(() => {
          envControllers.delete(entry);
        });

        controller.sync();
        dockHost.flush();
        // Direct-DOM hosts run at `document_start` before `<body>` parses; re-flush once
        // `<body>` mounts so the floating dock still appears when no message shields are active.
        if (!chatEnv.doc.body) {
          chatScope.add(
            chatEnv.watcher.watchOnce('body', () => {
              dockHost.flush();
              return true;
            }),
          );
        }
      };

      const syncMessageFilters = (resyncFilters = true): void => {
        const wantEnvAttachment = showDock || shieldBinding.hasActive();
        if (!wantEnvAttachment) {
          messageFilterScope?.dispose();
          messageFilterScope = undefined;
          return;
        }
        if (messageFilterScope) {
          for (const entry of envControllers) {
            if (resyncFilters) {
              entry.controller.sync();
            }
            entry.flushDock();
          }
          return;
        }
        if (scope.disposed) {
          return;
        }
        messageFilterScope = scope.child();
        forEachScopedEnv(messageFilterScope, attachMessageFilterEnv);
      };

      watchOptionChange(options, scope, config.showDockKey, (val) => {
        const next = val === true;
        if (next === showDock) {
          return;
        }
        showDock = next;
        syncMessageFilters(false);
      });

      syncMessageFilters();
    },
  };
}
