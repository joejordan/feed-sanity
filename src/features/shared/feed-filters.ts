import type { CapablePage, FeedItem } from '../../capabilities';
import type { ContentShieldState } from '../../core/content-signals';
import type { DomEnvironment } from '../../core/dom-env';
import type { Feature } from '../../core/feature';
import type { FilterContext, FilterFields } from '../../core/filter-engine';
import type { OptionSpec } from '../../core/options';
import type { Scope } from '../../core/scope';
import type { HideMode } from '../../core/surface';
import type { ContentShieldOptionKeys } from './content-shields';
import type { ScopeHideReason } from './page-tally';
import type { QuickToggleSpec } from './quick-toggles';
import type { ScopeFilterObstacleEnv } from './scope-filter-bar';
import { defineCapabilityFeature } from '../../capabilities';
import { DEFAULT_CONTENT_SHIELD_STATE } from '../../core/content-signals';
import { createLazyFields } from '../../core/filter-engine';
import { parseKeywords, pauseMediaIn } from './apply-filter-outcome';
import {
  bindContentShieldScope,
  buildContentShieldOptionSpecs,
  classifyContentShieldItem,
  createShieldPatchHandler,
  isContentShieldReason,
} from './content-shields';
import { createItemFilterController } from './item-filters';
import { buildQuickToggleOptionSpecs, createQuickToggleGroup } from './quick-toggles';
import { createScopeFilterHost } from './scope-filter-bar';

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
  /** Optional attribute names toggled in-place on `dockObstacleSelector` matches (e.g. `['active']`). */
  readonly dockObstacleAttributes?: readonly string[];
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
  /** Optional route gate; when false, feed filtering, pre-paint conceal, and dock pause cleanly (e.g. when a reply scope owns the route). */
  readonly isRouteActive?: (page: P) => boolean;
  /** Skip hiding focal permalink items (`item.permalink === true`, default `true`). */
  readonly skipPermalink?: boolean;
}

export interface FeedFilterablePage extends CapablePage {
  readonly doc: Document;
  readonly env?: Pick<DomEnvironment, 'doc' | 'onShadowRoot'> &
    ScopeFilterObstacleEnv & {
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

  const shieldsConfig = config.shields;
  const dockConfig = config.floatingDock;
  const isRouteActive = config.isRouteActive;
  const itemNoun = config.itemNoun ?? 'post';
  const itemNounPlural = shieldsConfig?.nounPlural ?? `${itemNoun}s`;
  const shieldScopeId = shieldsConfig?.scopeId ?? 'posts';
  const shieldKeywordsKey = shieldsConfig?.keys.keywords;
  const shieldOwnsKeywords = Boolean(shieldKeywordsKey && shieldKeywordsKey === keywordsKey);

  const toggleSpecs: QuickToggleSpec<FeedItem>[] = [
    {
      id: 'sponsored',
      optionKey: sponsoredKey,
      title: config.sponsoredTitle,
      description: config.sponsoredDescription,
      keywords: ['ads', 'sponsored', 'promoted'],
      default: config.sponsoredDefault ?? true,
      reason: 'ad',
      statsCategory: 'ad',
      matches: (item) => item.isAd === true,
    },
    {
      id: 'suggested',
      optionKey: suggestedKey,
      title: config.suggestedTitle,
      description: config.suggestedDescription,
      keywords: ['suggested', 'recommended', 'algorithm'],
      default: config.suggestedDefault ?? true,
      reason: 'suggested',
      statsCategory: 'suggested',
      matches: (item) => item.isSuggested === true,
    },
    ...(config.extraToggles ?? []).map(
      (extra): QuickToggleSpec<FeedItem> => ({
        id: extra.key,
        optionKey: extra.key,
        title: extra.title,
        description: extra.description,
        ...(extra.keywords ? { keywords: extra.keywords } : {}),
        default: extra.default ?? false,
        reason: extra.reason ?? 'extra',
        statsCategory: 'other',
        matches: extra.matches,
      }),
    ),
  ];

  const optionsSpec: Record<string, OptionSpec> = {
    ...buildQuickToggleOptionSpecs(toggleSpecs),
  };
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

      let showDock = dockConfig ? options.get(dockKey) === true : false;
      let rawKeywords = shieldOwnsKeywords ? '' : String(options.get(keywordsKey) ?? '');
      let ownKeywords: readonly string[] = shieldOwnsKeywords ? [] : parseKeywords(rawKeywords);

      const syncAll = (): void => {
        controller.sync();
        dockHost?.flush();
      };

      const shieldBinding = shieldsConfig
        ? bindContentShieldScope(options, scope, {
            keys: shieldsConfig.keys,
            onChange: syncAll,
          })
        : undefined;

      const currentShieldState = (): ContentShieldState =>
        shieldBinding?.getState() ?? DEFAULT_CONTENT_SHIELD_STATE;
      const currentShieldKeywords = (): readonly string[] => shieldBinding?.getKeywords() ?? [];

      const toggles = createQuickToggleGroup(options, scope, toggleSpecs, {
        onAfterToggle: () => controller.setPaused(false),
        onChange: (key, enabled) => {
          if (key === sponsoredKey) {
            config.onSponsoredChange?.(page, enabled, scope);
          }
          syncAll();
        },
      });

      const pierceShadow = page.env?.pierceShadow ?? false;
      const controller = createItemFilterController<FeedItem, ScopeHideReason | null>({
        source: feed,
        data,
        scope,
        badge,
        itemNoun,
        hideMode: config.hideMode ?? 'none',
        pierceShadow,
        skipPermalink: config.skipPermalink ?? true,
        ...(isRouteActive ? { isActive: () => isRouteActive(page) } : {}),
        ...(dockConfig && page.env?.onUrlChange ? { onRouteChange: page.env.onUrlChange } : {}),
        ...(shieldsConfig
          ? {
              shieldScope: {
                scopeId: shieldScopeId,
                isShieldReason: (reason) =>
                  isContentShieldReason(reason, Boolean(shieldKeywordsKey)),
              },
            }
          : {}),
        ...(config.testCondition ? { testCondition: config.testCondition } : {}),
        hasBuiltInRules: () =>
          toggles.hasActive() || ownKeywords.length > 0 || (shieldBinding?.hasActive() ?? false),
        shouldBuiltInHide: (item) => {
          const toggleReason = toggles.match(item);
          if (toggleReason !== null) {
            return toggleReason;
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
          if (ownKeywords.length > 0 && ownKeywords.some((kw) => readLower().includes(kw))) {
            return 'keyword';
          }
          return null;
        },
        fallbackFields,
        onHide: (el) => pauseMediaIn(el, pierceShadow),
        classifyHidden: (_item, result) => {
          if (result.builtInReason !== null) {
            const fromToggle = toggles.statsCategoryFor(result.builtInReason);
            if (fromToggle) {
              return fromToggle;
            }
            if (result.builtInReason !== 'keyword' && !result.customHidden) {
              return 'other';
            }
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
        runawayGuard: { doc: page.doc },
      });

      const patchFeedShields = shieldBinding
        ? createShieldPatchHandler(shieldBinding, controller.isPaused, () =>
            controller.setPaused(false),
          )
        : undefined;

      const dockHost = dockConfig
        ? createScopeFilterHost({
            doc: page.doc,
            scope,
            controller,
            ...(page.env ? { env: page.env } : {}),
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
              ...(dockConfig.dockObstacleAttributes
                ? { dockObstacleAttributes: dockConfig.dockObstacleAttributes }
                : {}),
            },
            ...(patchFeedShields ? { handlers: { patchShields: patchFeedShields } } : {}),
            shouldMount: () => {
              const onAllowedRoute = dockConfig.shouldShowOnRoute
                ? dockConfig.shouldShowOnRoute(page)
                : true;
              return (
                showDock &&
                onAllowedRoute &&
                (controller.isPaused() || controller.ledger.totalCount > 0)
              );
            },
            canSchedule: () =>
              showDock &&
              (dockConfig.shouldShowOnRoute ? dockConfig.shouldShowOnRoute(page) : true),
            getExtraState: () => ({
              ...(shieldsConfig ? { shields: currentShieldState() } : {}),
              extraToggles: toggles.dockItems(),
            }),
          })
        : undefined;

      // Listen on `page.env.onUrlChange` only when route-gated so disabling all
      // feed filters still lets `SiteFeed.#maybeStop()` and `PageWatcher` tear down completely.
      // When `isRouteActive` is set, run in `'teardown'` phase so outgoing feed scopes dispose
      // strictly before `SiteFeed` refreshes or incoming thread scopes activate.
      if ((isRouteActive || (dockHost && dockConfig?.shouldShowOnRoute)) && page.env?.onUrlChange) {
        scope.add(
          page.env.onUrlChange(
            () => {
              if (isRouteActive) {
                controller.sync(false);
              }
              dockHost?.scheduleFlush();
            },
            isRouteActive ? { phase: 'teardown' } : undefined,
          ),
        );
      }

      if (dockHost) {
        scope.add(
          options.watch(dockKey, (val) => {
            const next = val === true;
            if (next === showDock) {
              return;
            }
            showDock = next;
            dockHost.flush();
          }),
        );
      }
      if (!shieldOwnsKeywords) {
        scope.add(
          options.watch(keywordsKey, (val) => {
            const nextRaw = String(val ?? '');
            if (nextRaw === rawKeywords) {
              return;
            }
            rawKeywords = nextRaw;
            ownKeywords = parseKeywords(rawKeywords);
            syncAll();
          }),
        );
      }

      config.onSponsoredChange?.(page, toggles.isEnabled(sponsoredKey), scope);
      syncAll();
    },
  });
}
