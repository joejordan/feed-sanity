// Cross-site capability feature for filtering inbox/messaging thread rows
// (inline Promotions/Social ads, quick keywords, and custom Filter Rules) on
// any site exposing `ThreadListCapability` (Gmail, Proton Mail, Outlook Web),
// with optional compact lower-right floating filter dock (`ScopeFilterInstrument`).

import type { CapablePage, ThreadRow } from '../../capabilities';
import type { DomEnvironment } from '../../core/dom-env';
import type { Feature } from '../../core/feature';
import type { FilterFields } from '../../core/filter-engine';
import type { OptionSpec } from '../../core/options';
import type { ScopeHideReason } from './page-tally';
import type { QuickToggleSpec } from './quick-toggles';
import type { ScopeFilterObstacleEnv } from './scope-filter-bar';
import { defineCapabilityFeature } from '../../capabilities';
import { createLazyFields } from '../../core/filter-engine';
import { watchOptionChange } from '../../core/options';
import { parseKeywords } from './apply-filter-outcome';
import { createItemFilterController } from './item-filters';
import { buildQuickToggleOptionSpecs, createQuickToggleGroup } from './quick-toggles';
import { createScopeFilterHost } from './scope-filter-bar';

export interface ThreadFilterablePage extends CapablePage {
  readonly doc?: Document;
  readonly env?: Pick<DomEnvironment, 'onUrlChange'> & ScopeFilterObstacleEnv;
}

export interface ThreadFiltersDockConfig<P extends ThreadFilterablePage> {
  /** Optional bottom-right host obstacle selector (e.g. compose button or dock). */
  readonly dockObstacleSelector?: string;
  /** Optional attribute names toggled in-place on `dockObstacleSelector` matches. */
  readonly dockObstacleAttributes?: readonly string[];
  /** Optional route gate (return `false` on non-list routes). */
  readonly shouldShowOnRoute?: (page: P) => boolean;
  /** Default enabled state for `${prefix}_show_filter_dock` (default `true`). */
  readonly defaultEnabled?: boolean;
}

export interface ThreadFiltersConfig<P extends ThreadFilterablePage = ThreadFilterablePage> {
  readonly id: string;
  readonly prefix: string;
  readonly section?: string;
  readonly adsTitle?: string;
  readonly adsDescription?: string;
  readonly adsDefault?: boolean;
  readonly keywordsTitle?: string;
  readonly keywordsDescription?: string;
  /** Optional compact lower-right floating filter dock for inbox lists. */
  readonly floatingDock?: ThreadFiltersDockConfig<P>;
}

function fallbackRowFields(row: ThreadRow): FilterFields {
  return createLazyFields({
    text: () => row.element.textContent ?? '',
    sponsored: () => (row.isAd ? 'sponsored' : null),
  });
}

/**
 * Declares a site-agnostic thread-list filtering feature built purely on
 * `ThreadListCapability`. Evaluates built-in ad/keyword toggles and saved
 * custom Filter Rules reversibly via `applyFilterOutcome`, reporting hidden
 * count on the toolbar badge and optional floating filter dock.
 */
export function createThreadFiltersFeature<P extends ThreadFilterablePage>(
  config: ThreadFiltersConfig<P>,
): Feature<P> {
  const adsKey = `${config.prefix}_hide_ads`;
  const keywordsKey = `${config.prefix}_keywords`;
  const dockKey = `${config.prefix}_show_filter_dock`;
  const section = config.section ?? 'Inbox Filtering';
  const dockConfig = config.floatingDock;

  const toggleSpecs: readonly QuickToggleSpec<ThreadRow>[] = [
    {
      id: 'ads',
      optionKey: adsKey,
      section,
      group: 'Quick Shields',
      title: config.adsTitle ?? 'Hide inbox ads',
      description:
        config.adsDescription ?? 'Hide sponsored ad rows in Promotions and Social inbox tabs.',
      keywords: ['ads', 'sponsored', 'promotions'],
      default: config.adsDefault ?? true,
      reason: 'ad',
      statsCategory: 'ad',
      matches: (row) => row.isAd === true,
    },
  ];

  const optionsSpec: Record<string, OptionSpec> = {
    ...buildQuickToggleOptionSpecs(toggleSpecs),
  };
  if (dockConfig) {
    optionsSpec[dockKey] = {
      section,
      group: 'Quick Shields',
      title: 'Show floating filter dock',
      description:
        'Show a compact lower-right filter pill with live filtered inbox counts and quick toggles.',
      keywords: ['dock', 'floating', 'toolbar', 'pill', 'counter'],
      default: dockConfig.defaultEnabled ?? true,
    };
  }
  optionsSpec[keywordsKey] = {
    section,
    group: 'Bulk Keyword Blocklist',
    advanced: true,
    title: config.keywordsTitle ?? 'Hide threads containing keywords',
    description:
      config.keywordsDescription ??
      'Hide inbox threads whose sender, subject, or snippet matches any keyword (one per line).',
    keywords: ['mute', 'words', 'blocklist'],
    default: '',
    multiline: true,
  };

  return defineCapabilityFeature<typeof optionsSpec, 'threads', P>({
    id: config.id,
    requires: ['threads'],
    options: optionsSpec,
    setup({ page, caps, options, data, scope, badge }) {
      const { threads } = caps;

      let showDock = dockConfig ? options.get(dockKey) === true : false;
      let rawKeywords = String(options.get(keywordsKey) ?? '');
      let keywords = parseKeywords(rawKeywords);

      const syncAll = (): void => {
        controller.sync();
        dockHost?.flush();
      };

      const toggles = createQuickToggleGroup(options, scope, toggleSpecs, {
        onAfterToggle: () => controller.setPaused(false),
        onChange: () => syncAll(),
      });

      const controller = createItemFilterController<ThreadRow, ScopeHideReason | null>({
        source: threads,
        data,
        scope,
        badge,
        itemNoun: 'thread',
        pierceShadow: false,
        ...(dockConfig && page.env?.onUrlChange ? { onRouteChange: page.env.onUrlChange } : {}),
        hasBuiltInRules: () => toggles.hasActive() || keywords.length > 0,
        shouldBuiltInHide: (row) => {
          const toggleReason = toggles.match(row);
          if (toggleReason !== null) {
            return toggleReason;
          }
          if (keywords.length === 0) {
            return null;
          }
          const text = row.readLowerText
            ? row.readLowerText()
            : (row.element.textContent ?? '').toLowerCase();
          return keywords.some((word) => text.includes(word)) ? 'keyword' : null;
        },
        fallbackFields: fallbackRowFields,
        classifyHidden: (_row, result) =>
          result.builtInReason === null
            ? 'custom'
            : (toggles.statsCategoryFor(result.builtInReason) ?? 'custom'),
        persistAcrossUnmount: false,
      });

      const dockHost =
        dockConfig && page.doc
          ? createScopeFilterHost({
              doc: page.doc,
              scope,
              controller,
              ...(page.env ? { env: page.env } : {}),
              config: {
                mode: 'floating',
                tagPrefix: `${config.prefix}-inbox`,
                popoverId: `fs-${config.prefix}-inbox-popover`,
                nounSingular: 'thread',
                nounPlural: 'threads',
                scopeTitle: 'Inbox',
                ...(dockConfig.dockObstacleSelector
                  ? { dockObstacleSelector: dockConfig.dockObstacleSelector }
                  : {}),
                ...(dockConfig.dockObstacleAttributes
                  ? { dockObstacleAttributes: dockConfig.dockObstacleAttributes }
                  : {}),
              },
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
              canSchedule: () => showDock,
              getExtraState: () => ({
                extraToggles: toggles.dockItems(),
              }),
            })
          : undefined;

      if (dockHost && dockConfig?.shouldShowOnRoute && page.env?.onUrlChange) {
        scope.add(page.env.onUrlChange(() => dockHost.scheduleFlush()));
      }

      if (dockHost) {
        watchOptionChange(options, scope, dockKey, (val) => {
          const next = val === true;
          if (next === showDock) {
            return;
          }
          showDock = next;
          dockHost.flush();
        });
      }

      watchOptionChange(options, scope, keywordsKey, (val) => {
        const nextRaw = String(val ?? '');
        if (nextRaw === rawKeywords) {
          return;
        }
        rawKeywords = nextRaw;
        keywords = parseKeywords(rawKeywords);
        syncAll();
      });

      syncAll();
    },
  });
}
