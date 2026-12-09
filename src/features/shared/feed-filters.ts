import type { CapablePage, FeedItem } from '../../capabilities';
import type { ContentShieldState } from '../../core/content-signals';
import type { DomEnvironment } from '../../core/dom-env';
import type { Feature } from '../../core/feature';
import type { FilterContext, FilterFields } from '../../core/filter-engine';
import type { OptionSpec } from '../../core/options';
import type { Scope } from '../../core/scope';
import type { HideMode } from '../../core/surface';
import type { ContentShieldOptionKeys } from './content-shields';
import type { ScopeExtraToggleItem, ScopeHideReason } from './scope-filter-bar';
import { defineCapabilityFeature } from '../../capabilities';
import { DEFAULT_CONTENT_SHIELD_STATE, hasActiveContentShields } from '../../core/content-signals';
import { createLazyFields } from '../../core/filter-engine';
import { parseKeywords, pauseMediaIn } from './apply-filter-outcome';
import {
  bindContentShieldScope,
  buildContentShieldOptionSpecs,
  classifyContentShieldItem,
  createShieldPatchHandler,
  createShieldScopeTally,
  isContentShieldReason,
} from './content-shields';
import { createItemFilterController } from './item-filters';
import { createHiddenReasonLedger, createScopeFilterHost } from './scope-filter-bar';

export interface ExtraFeedToggle {
  readonly key: string;
  readonly title: string;
  readonly description: string;
  readonly default?: boolean;
  readonly keywords?: readonly string[];
  /** Canonical chip reason bucket for the floating filter dock (defaults to `'extra'`). */
  readonly reason?: ScopeHideReason;
  readonly matches: (item: FeedItem) => boolean;
}

export interface SharedFeedShieldsConfig {
  /** Scope ID reported to `ContentShieldTracker` (defaults to `'posts'`). */
  readonly scopeId?: string;
  /** Option keys built via `contentShieldKeys(...)` (may reuse `${prefix}_keywords`). */
  readonly keys: ContentShieldOptionKeys;
  readonly nounSingular?: string;
  readonly nounPlural?: string;
}

export interface SharedFeedDockConfig<P extends FeedFilterablePage> {
  /** Optional bottom-right host obstacle selector (e.g. DM drawer or Messages button). */
  readonly dockObstacleSelector?: string;
  /** Optional route gate (return `false` on non-feed routes like Messages or Settings). */
  readonly shouldShowOnRoute?: (page: P) => boolean;
  /** Default enabled state for `${prefix}_show_filter_dock` (default `true`). */
  readonly defaultEnabled?: boolean;
}

export interface SharedFeedFiltersConfig<P extends FeedFilterablePage> {
  readonly id: string;
  /** Option key prefix (e.g. `'ig'` -> `ig_hide_sponsored`, `ig_hide_suggested`, `ig_keywords`). */
  readonly prefix: string;
  /** CSS selector matching pending feed items for zero-flash `concealPending`. */
  readonly itemSelector: string;
  /** Singular noun used in filter notes and bulk keyword copy (default `'post'`). */
  readonly itemNoun?: string;
  readonly sponsoredTitle: string;
  readonly sponsoredDescription: string;
  readonly sponsoredDefault?: boolean;
  readonly suggestedTitle: string;
  readonly suggestedDescription: string;
  readonly suggestedDefault?: boolean;
  readonly keywordsTitle?: string;
  readonly keywordsDescription?: string;
  /** Optional site-specific Quick Shield toggles evaluated alongside sponsored/suggested/keywords. */
  readonly extraToggles?: readonly ExtraFeedToggle[];
  /** Optional unified Content Shields integration (media, links, tag-only, @mentions, emojis, min words). */
  readonly shields?: SharedFeedShieldsConfig;
  /** Optional compact lower-right floating filter dock for main feeds. */
  readonly floatingDock?: SharedFeedDockConfig<P>;
  /** Optional hook notified whenever the sponsored-hiding toggle changes (e.g. MAIN-world Network Tap). */
  readonly onSponsoredChange?: (page: P, enabled: boolean, scope: Scope) => void;
  /** Optional hiding strategy (`'collapse'` leaves a 1 px wrapper for virtualized lists). */
  readonly hideMode?: Extract<HideMode, 'none' | 'collapse'>;
  /** Optional site-specific condition hook (e.g. `age` conditions). */
  readonly testCondition?: (item: FeedItem) => FilterContext['testCondition'];
  /** Skip hiding focal permalink items (`item.permalink === true`, default `true`). */
  readonly skipPermalink?: boolean;
}

export interface FeedFilterablePage extends CapablePage {
  readonly doc: Document;
  readonly env?: Pick<DomEnvironment, 'doc' | 'onShadowRoot'> & {
    readonly pierceShadow?: boolean;
    readonly onUrlChange?: DomEnvironment['onUrlChange'];
  };
}

function readItemLowerText(item: FeedItem): string {
  if (item.readLowerText) {
    return item.readLowerText();
  }
  return (item.content.textContent ?? '').toLowerCase();
}

function fallbackFields(item: FeedItem): FilterFields {
  const fields = createLazyFields({
    text: () => item.content.textContent ?? '',
    body: () => fields.get('text'),
    sponsored: () => (item.isAd ? 'sponsored' : null),
    suggested: () => (item.isSuggested ? 'suggested' : null),
  });
  return fields;
}

/**
 * Factory for site-agnostic feed filtering built on `defineCapabilityFeature`
 * (`requires: ['feed']`) + `concealPending` + shared `runFilters` +
 * reversible `applyFilterOutcome` + optional floating lower-right filter dock.
 */
export function createFeedFiltersFeature<P extends FeedFilterablePage>(
  config: SharedFeedFiltersConfig<P>,
): Feature<P> {
  const sponsoredKey = `${config.prefix}_hide_sponsored`;
  const suggestedKey = `${config.prefix}_hide_suggested`;
  const keywordsKey = `${config.prefix}_keywords`;
  const dockKey = `${config.prefix}_show_filter_dock`;
  const activeAttr = `data-feed-sanity-${config.prefix}-filtering`;
  const checkedAttr = `data-feed-sanity-${config.prefix}-checked`;
  const concealStyleId = `feed_sanity_${config.prefix}_conceal`;

  const extraToggles = config.extraToggles ?? [];
  const shieldsConfig = config.shields;
  const dockConfig = config.floatingDock;
  const itemNoun = config.itemNoun ?? 'post';
  const itemNounPlural = shieldsConfig?.nounPlural ?? `${itemNoun}s`;
  const shieldScopeId = shieldsConfig?.scopeId ?? 'posts';
  const shieldKeywordsKey = shieldsConfig?.keys.keywords;
  const shieldOwnsKeywords = Boolean(shieldKeywordsKey && shieldKeywordsKey === keywordsKey);
  const hasDistinctShieldKeywords = Boolean(shieldKeywordsKey && !shieldOwnsKeywords);

  const optionsSpec: Record<string, OptionSpec> = {
    [sponsoredKey]: {
      section: 'Filtering',
      group: 'Quick Shields',
      title: config.sponsoredTitle,
      description: config.sponsoredDescription,
      keywords: ['ads', 'sponsored', 'promoted'],
      default: config.sponsoredDefault ?? true,
    },
    [suggestedKey]: {
      section: 'Filtering',
      group: 'Quick Shields',
      title: config.suggestedTitle,
      description: config.suggestedDescription,
      keywords: ['suggested', 'recommended', 'algorithm'],
      default: config.suggestedDefault ?? true,
    },
  };
  for (const extra of extraToggles) {
    optionsSpec[extra.key] = {
      section: 'Filtering',
      group: 'Quick Shields',
      title: extra.title,
      description: extra.description,
      ...(extra.keywords ? { keywords: extra.keywords } : {}),
      default: extra.default ?? false,
    };
  }
  if (dockConfig) {
    optionsSpec[dockKey] = {
      section: 'Filtering',
      group: 'Quick Shields',
      title: 'Show floating filter dock',
      description: `Show a compact lower-right filter pill while scrolling with live filtered counts, presets, and quick toggles for ${itemNounPlural}.`,
      keywords: ['dock', 'floating', 'toolbar', 'pill', 'counter', 'bar'],
      default: dockConfig.defaultEnabled ?? true,
    };
  }
  if (shieldsConfig) {
    const nounSingular = shieldsConfig.nounSingular ?? itemNoun;
    Object.assign(
      optionsSpec,
      buildContentShieldOptionSpecs(shieldsConfig.keys, {
        section: 'Filtering',
        group: 'Content shields',
        nounSingular,
        nounPlural: shieldsConfig.nounPlural ?? `${nounSingular}s`,
      }),
    );
  }
  if (!shieldOwnsKeywords) {
    optionsSpec[keywordsKey] = {
      section: 'Filtering',
      group: 'Bulk Keyword Blocklist',
      advanced: true,
      title: config.keywordsTitle ?? 'Hide posts matching keywords',
      description:
        config.keywordsDescription ?? 'One keyword or phrase per line (case-insensitive).',
      keywords: ['mute', 'words', 'blocklist'],
      default: '',
      multiline: true,
    };
  }

  return defineCapabilityFeature<typeof optionsSpec, 'feed', P>({
    id: config.id,
    requires: ['feed'],
    options: optionsSpec,
    setup({ page, caps, options, data, scope, badge }) {
      const { feed } = caps;

      let hideSponsored = options.get(sponsoredKey) === true;
      let hideSuggested = options.get(suggestedKey) === true;
      let showDock = dockConfig ? options.get(dockKey) === true : false;
      let revealAllActive = false;
      const activeExtras = new Set<ExtraFeedToggle>(
        extraToggles.filter((extra) => options.get(extra.key) === true),
      );
      let rawKeywords = shieldOwnsKeywords ? '' : String(options.get(keywordsKey) ?? '');
      let ownKeywords: readonly string[] = shieldOwnsKeywords ? [] : parseKeywords(rawKeywords);

      const shieldTally = shieldsConfig
        ? createShieldScopeTally(data, scope, shieldScopeId)
        : undefined;
      const reasonLedger = dockConfig ? createHiddenReasonLedger<FeedItem>() : undefined;

      let syncController: (() => void) | undefined;
      const shieldBinding = shieldsConfig
        ? bindContentShieldScope(options, scope, {
            keys: shieldsConfig.keys,
            onChange: () => syncAll(),
          })
        : undefined;

      const currentShieldState = (): ContentShieldState =>
        shieldBinding?.getState() ?? DEFAULT_CONTENT_SHIELD_STATE;
      const currentShieldKeywords = (): readonly string[] =>
        hasDistinctShieldKeywords && shieldBinding ? shieldBinding.getKeywords() : [];
      const currentKeywords = (): readonly string[] =>
        shieldOwnsKeywords && shieldBinding ? shieldBinding.getKeywords() : ownKeywords;

      const hasHideRule = (): boolean =>
        hideSponsored ||
        hideSuggested ||
        currentKeywords().length > 0 ||
        currentShieldKeywords().length > 0 ||
        activeExtras.size > 0 ||
        (shieldsConfig !== undefined && hasActiveContentShields(currentShieldState()));

      // Pre-bound mutable toggle descriptors avoid per-flush closure & array allocations.
      const toggleEntries: Array<{
        readonly item: {
          readonly id: string;
          readonly label: string;
          checked: boolean;
          readonly onToggle: () => void;
        };
        readonly readChecked: () => boolean;
      }> = [];
      const addToggleEntry = (
        id: string,
        label: string,
        optionKey: string,
        readChecked: () => boolean,
      ): void => {
        toggleEntries.push({
          readChecked,
          item: {
            id,
            label,
            checked: readChecked(),
            onToggle: () => {
              revealAllActive = false;
              void options.set(optionKey, !readChecked());
            },
          },
        });
      };
      if (dockConfig) {
        addToggleEntry('sponsored', config.sponsoredTitle, sponsoredKey, () => hideSponsored);
        addToggleEntry('suggested', config.suggestedTitle, suggestedKey, () => hideSuggested);
        for (const extra of extraToggles) {
          addToggleEntry(extra.key, extra.title, extra.key, () => activeExtras.has(extra));
        }
      }
      const extraToggleItems: readonly ScopeExtraToggleItem[] = toggleEntries.map((e) => e.item);
      const syncToggleItems = (): readonly ScopeExtraToggleItem[] => {
        for (const entry of toggleEntries) {
          entry.item.checked = entry.readChecked();
        }
        return extraToggleItems;
      };

      const patchFeedShields = shieldBinding
        ? createShieldPatchHandler(
            shieldBinding,
            () => revealAllActive,
            () => {
              revealAllActive = false;
            },
          )
        : undefined;

      const dockHost =
        dockConfig && reasonLedger
          ? createScopeFilterHost({
              doc: page.doc,
              scope,
              config: {
                mode: 'floating',
                tagPrefix: `${config.prefix}-feed`,
                popoverId: `fs-${config.prefix}-feed-popover`,
                nounSingular: itemNoun,
                nounPlural: itemNounPlural,
                scopeTitle: 'Feed',
                ...(dockConfig.dockObstacleSelector
                  ? { dockObstacleSelector: dockConfig.dockObstacleSelector }
                  : {}),
              },
              handlers: {
                toggleReveal: () => {
                  revealAllActive = !revealAllActive;
                  syncAll();
                },
                ...(patchFeedShields ? { patchShields: patchFeedShields } : {}),
              },
              shouldMount: () => {
                const onAllowedRoute = dockConfig.shouldShowOnRoute
                  ? dockConfig.shouldShowOnRoute(page)
                  : true;
                return (
                  showDock && onAllowedRoute && (revealAllActive || reasonLedger.reasons.size > 0)
                );
              },
              canSchedule: () => showDock,
              getState: () => {
                reasonLedger.markClean();
                return {
                  hiddenReasons: reasonLedger.reasons,
                  bucketCounts: reasonLedger.bucketCounts,
                  hasHideRule: hasHideRule(),
                  revealAllActive,
                  ...(shieldsConfig ? { shields: currentShieldState() } : {}),
                  extraToggles: syncToggleItems(),
                };
              },
            })
          : undefined;

      const syncAll = (): void => {
        syncController?.();
        dockHost?.flush();
      };

      const shieldHooks = shieldTally
        ? shieldTally.controllerHooks<FeedItem, ScopeHideReason | null>((result) =>
            isContentShieldReason(result.builtInReason, Boolean(shieldKeywordsKey)),
          )
        : undefined;

      const pierceShadow = page.env?.pierceShadow ?? false;
      const { sync } = createItemFilterController<FeedItem, ScopeHideReason | null>({
        source: feed,
        data,
        scope,
        badge,
        itemNoun,
        hideMode: config.hideMode ?? 'none',
        pierceShadow,
        skipPermalink: config.skipPermalink ?? true,
        isPaused: () => revealAllActive,
        ...(config.testCondition ? { testCondition: config.testCondition } : {}),
        hasBuiltInRules: hasHideRule,
        shouldBuiltInHide: (item) => {
          if (hideSponsored && item.isAd === true) {
            return 'ad';
          }
          if (hideSuggested && item.isSuggested === true) {
            return 'suggested';
          }
          for (const extra of activeExtras) {
            if (extra.matches(item)) {
              return extra.reason ?? 'extra';
            }
          }
          let lowerCache: string | undefined;
          const readLower = (): string => {
            lowerCache ??= readItemLowerText(item);
            return lowerCache;
          };
          if (shieldsConfig) {
            const shieldReason = classifyContentShieldItem(
              currentShieldState(),
              currentShieldKeywords(),
              item.readSignals,
              readLower,
            );
            if (shieldReason !== null) {
              return shieldReason;
            }
          }
          const kws = currentKeywords();
          if (kws.length > 0) {
            const lower = readLower();
            if (kws.some((kw) => lower.includes(kw))) {
              return 'keyword';
            }
          }
          return null;
        },
        onEvaluated: (item, result) => {
          shieldHooks?.onEvaluated(item, result);
          reasonLedger?.onEvaluated(item, result);
        },
        onForgotten: (item) => {
          shieldHooks?.onForgotten(item);
          reasonLedger?.onForgotten(item);
        },
        onClearTally: () => {
          shieldHooks?.onClearTally();
          reasonLedger?.onClearTally();
        },
        onFlush: () => {
          shieldHooks?.onFlush();
          if (
            dockHost &&
            reasonLedger &&
            (reasonLedger.isDirty() || (reasonLedger.reasons.size > 0 && !dockHost.isConnected()))
          ) {
            dockHost.scheduleFlush();
          }
        },
        fallbackFields,
        onHide: (el) => pauseMediaIn(el, pierceShadow),
        classifyHidden: (_item, result) => {
          if (result.builtInReason === 'ad') {
            return 'ad';
          }
          if (result.builtInReason === 'suggested') {
            return 'suggested';
          }
          if (
            result.builtInReason !== null &&
            result.builtInReason !== 'keyword' &&
            !result.customHidden
          ) {
            return 'other';
          }
          return 'custom';
        },
        conceal: {
          doc: page.doc,
          ...(page.env ? { env: page.env } : {}),
          activeAttr,
          checkedAttr,
          styleId: concealStyleId,
          itemSelector: config.itemSelector,
          maxMs: 300,
        },
      });
      syncController = sync;

      // Listen on `page.env.onUrlChange` rather than `feed.onReset` so disabling all
      // feed filters still lets `SiteFeed.#maybeStop()` tear down its MutationObserver.
      if (dockHost && page.env?.onUrlChange) {
        scope.add(
          page.env.onUrlChange(() => {
            if (revealAllActive) {
              revealAllActive = false;
              queueMicrotask(() => {
                if (!scope.disposed) {
                  syncAll();
                }
              });
              return;
            }
            dockHost.scheduleFlush();
          }),
        );
      }

      config.onSponsoredChange?.(page, hideSponsored, scope);
      syncAll();
      shieldTally?.flush();

      options.watch(sponsoredKey, (val) => {
        const next = val === true;
        if (next === hideSponsored) {
          return;
        }
        hideSponsored = next;
        config.onSponsoredChange?.(page, hideSponsored, scope);
        syncAll();
      });
      options.watch(suggestedKey, (val) => {
        const next = val === true;
        if (next === hideSuggested) {
          return;
        }
        hideSuggested = next;
        syncAll();
      });
      for (const extra of extraToggles) {
        options.watch(extra.key, (val) => {
          const next = val === true;
          if (next === activeExtras.has(extra)) {
            return;
          }
          if (next) {
            activeExtras.add(extra);
          } else {
            activeExtras.delete(extra);
          }
          syncAll();
        });
      }
      if (dockHost) {
        options.watch(dockKey, (val) => {
          const next = val === true;
          if (next === showDock) {
            return;
          }
          showDock = next;
          if (!showDock && revealAllActive) {
            revealAllActive = false;
            syncAll();
            return;
          }
          dockHost.flush();
        });
      }
      if (!shieldOwnsKeywords) {
        options.watch(keywordsKey, (val) => {
          const nextRaw = String(val ?? '');
          if (nextRaw === rawKeywords) {
            return;
          }
          rawKeywords = nextRaw;
          ownKeywords = parseKeywords(rawKeywords);
          syncAll();
        });
      }
    },
  });
}
