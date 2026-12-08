import type { CapablePage, FeedItem } from '../../capabilities';
import type { ContentShieldState } from '../../core/content-signals';
import type { DomEnvironment } from '../../core/dom-env';
import type { Feature } from '../../core/feature';
import type { FilterFields } from '../../core/filter-engine';
import type { OptionSpec } from '../../core/options';
import type { Scope } from '../../core/scope';
import type { ContentShieldOptionKeys } from './content-shields';
import { defineCapabilityFeature } from '../../capabilities';
import {
  DEFAULT_CONTENT_SHIELD_STATE,
  evaluateContentShields,
  hasActiveContentShields,
} from '../../core/content-signals';
import { createLazyFields } from '../../core/filter-engine';
import { parseKeywords, pauseMediaIn } from './apply-filter-outcome';
import {
  buildContentShieldOptionSpecs,
  createShieldScopeTally,
  readContentShieldKeywords,
  readContentShieldState,
  watchContentShieldOptions,
} from './content-shields';
import { createItemFilterController } from './item-filters';

export interface ExtraFeedToggle {
  readonly key: string;
  readonly title: string;
  readonly description: string;
  readonly default?: boolean;
  readonly keywords?: readonly string[];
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
  /** Optional hook notified whenever the sponsored-hiding toggle changes (e.g. MAIN-world Network Tap). */
  readonly onSponsoredChange?: (page: P, enabled: boolean, scope: Scope) => void;
}

export interface FeedFilterablePage extends CapablePage {
  readonly doc: Document;
  readonly env?: Pick<DomEnvironment, 'doc' | 'onShadowRoot'>;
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
 * reversible `applyFilterOutcome`. Powers Instagram, X.com, and future
 * feed-based adapters with both quick toggles and custom Filter Rules.
 */
export function createFeedFiltersFeature<P extends FeedFilterablePage>(
  config: SharedFeedFiltersConfig<P>,
): Feature<P> {
  const sponsoredKey = `${config.prefix}_hide_sponsored`;
  const suggestedKey = `${config.prefix}_hide_suggested`;
  const keywordsKey = `${config.prefix}_keywords`;
  const activeAttr = `data-feed-sanity-${config.prefix}-filtering`;
  const checkedAttr = `data-feed-sanity-${config.prefix}-checked`;
  const concealStyleId = `feed_sanity_${config.prefix}_conceal`;

  const extraToggles = config.extraToggles ?? [];
  const shieldsConfig = config.shields;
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
  if (shieldsConfig) {
    const nounSingular = shieldsConfig.nounSingular ?? config.itemNoun ?? 'post';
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
      const activeExtras = new Set<ExtraFeedToggle>(
        extraToggles.filter((extra) => options.get(extra.key) === true),
      );
      let shieldState: ContentShieldState = shieldsConfig
        ? readContentShieldState(options, shieldsConfig.keys)
        : DEFAULT_CONTENT_SHIELD_STATE;
      let rawKeywords = shieldOwnsKeywords ? '' : String(options.get(keywordsKey) ?? '');
      let keywords: readonly string[] =
        shieldOwnsKeywords && shieldsConfig
          ? readContentShieldKeywords(options, shieldsConfig.keys)
          : parseKeywords(rawKeywords);
      let shieldKeywords: readonly string[] =
        hasDistinctShieldKeywords && shieldsConfig
          ? readContentShieldKeywords(options, shieldsConfig.keys)
          : [];

      const shieldTally = shieldsConfig
        ? createShieldScopeTally(data, scope, shieldScopeId)
        : undefined;

      const { sync } = createItemFilterController<FeedItem, 'platform' | 'shield' | null>({
        source: feed,
        data,
        scope,
        badge,
        itemNoun: config.itemNoun ?? 'post',
        hasBuiltInRules: () =>
          hideSponsored ||
          hideSuggested ||
          keywords.length > 0 ||
          shieldKeywords.length > 0 ||
          activeExtras.size > 0 ||
          (shieldsConfig !== undefined && hasActiveContentShields(shieldState)),
        shouldBuiltInHide: (item) => {
          if (
            (hideSponsored && item.isAd === true) ||
            (hideSuggested && item.isSuggested === true)
          ) {
            return 'platform';
          }
          for (const extra of activeExtras) {
            if (extra.matches(item)) {
              return 'platform';
            }
          }
          if (
            shieldsConfig &&
            hasActiveContentShields(shieldState) &&
            item.readSignals &&
            evaluateContentShields(item.readSignals(), shieldState) !== null
          ) {
            return 'shield';
          }
          if (keywords.length > 0 || shieldKeywords.length > 0) {
            const lower = readItemLowerText(item);
            if (shieldKeywords.length > 0 && shieldKeywords.some((kw) => lower.includes(kw))) {
              return 'shield';
            }
            if (keywords.length > 0 && keywords.some((kw) => lower.includes(kw))) {
              return shieldOwnsKeywords ? 'shield' : 'platform';
            }
          }
          return null;
        },
        ...(shieldTally
          ? shieldTally.controllerHooks((result) => result.builtInReason === 'shield')
          : {}),
        fallbackFields,
        onHide: pauseMediaIn,
        classifyHidden: (item) => {
          if (item.isAd === true) {
            return 'ad';
          }
          if (item.isSuggested === true) {
            return 'suggested';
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

      config.onSponsoredChange?.(page, hideSponsored, scope);
      sync();
      shieldTally?.flush();

      options.watch(sponsoredKey, (val) => {
        const next = val === true;
        if (next === hideSponsored) {
          return;
        }
        hideSponsored = next;
        config.onSponsoredChange?.(page, hideSponsored, scope);
        sync();
      });
      options.watch(suggestedKey, (val) => {
        const next = val === true;
        if (next === hideSuggested) {
          return;
        }
        hideSuggested = next;
        sync();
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
          sync();
        });
      }
      if (shieldsConfig) {
        scope.add(
          watchContentShieldOptions(options, shieldsConfig.keys, {
            onState: (next) => {
              shieldState = next;
              sync();
            },
            ...(shieldKeywordsKey
              ? {
                  onKeywords: (next: readonly string[]) => {
                    if (shieldOwnsKeywords) {
                      keywords = next;
                    } else {
                      shieldKeywords = next;
                    }
                    sync();
                  },
                }
              : {}),
          }),
        );
      }
      if (!shieldOwnsKeywords) {
        options.watch(keywordsKey, (val) => {
          const nextRaw = String(val ?? '');
          if (nextRaw === rawKeywords) {
            return;
          }
          rawKeywords = nextRaw;
          keywords = parseKeywords(rawKeywords);
          sync();
        });
      }
    },
  });
}
