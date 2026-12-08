import type { Feature } from '../../core/feature';
import type { SiteAdapter } from '../../core/site';
import type { TruthSocialPage } from './feature';
import { readLocatorOverrides } from '../../core/locator';
import { siteDataPanel } from '../../data/data-panel';
import { createSiteDiagnosticsCollector } from '../../diagnostics/collect';
import { diagnosticsPanel } from '../../diagnostics/diagnostics-panel';
import { APP_STORE_BUILD } from '../../platform/store-policy';
import { createFiltersPanel } from '../../ui/filters/filters-panel';
import { TRUTHSOCIAL_CONTENT_SHIELDS_CONFIG } from './content-shields';
import { createTruthSocialPage, TRUTHSOCIAL_LOCATOR_OVERRIDES } from './feature';
import tsFeedFilters from './features/feed-filters';
import tsHideClutter from './features/hide-clutter';
import { tsStopAutoplay, tsVideoControls, tsVideoDownload } from './features/media';
import tsNavigation from './features/navigation';
import tsReplyFilters from './features/reply-filters';
import tsThreadAids from './features/thread-aids';
import { TRUTHSOCIAL_FILTER_SCHEMA } from './filter-schema';
import { scrubTruthSocialPii, truthSocialAccountId, truthSocialPageType } from './page';
import truthSocialTheme from './theme.css?inline';
import { truthSocialThemeMapping } from './theme-mapping';
import { isTruthSocialHost } from './urls';

/**
 * Note: `customStylesheet` is intentionally omitted because Truth Social's
 * `style-src 'self' 'unsafe-inline'` and `font-src 'self'` CSP blocks external
 * stylesheets and remote fonts (inline Custom CSS in Appearance works cleanly).
 */
export const truthSocialFeatures: readonly Feature<TruthSocialPage>[] = [
  tsFeedFilters,
  tsReplyFilters,
  tsThreadAids,
  tsHideClutter,
  tsNavigation,
  // Order `tsStopAutoplay` before `tsVideoControls` so its window-capture user-gesture
  // detector runs before `tsVideoControls`'s `intercept()` calls `stopImmediatePropagation()`.
  tsStopAutoplay,
  tsVideoControls,
  // Video download stays out of the App Store build (see APP_STORE_BUILD).
  ...(APP_STORE_BUILD ? [] : [tsVideoDownload]),
];

/**
 * Truth Social `SiteAdapter`: zero MAIN-world bridge (strict script CSP),
 * Virtuoso-safe 1 px collapse hiding, dedicated reply/post image & emoji spam
 * filtering, Truth+ & distraction blocking, Rumble MP4 download & scrubber,
 * and full shadcn + Tailwind v4 theming.
 */
export const truthSocialSite: SiteAdapter<
  TruthSocialPage,
  ReturnType<typeof createTruthSocialPage>
> = {
  id: 'truthsocial',
  displayName: 'Truth Social',
  matchesHost: isTruthSocialHost,
  themeCss: truthSocialTheme,
  themeMapping: truthSocialThemeMapping,
  accountId: truthSocialAccountId,
  scrubPii: scrubTruthSocialPii,
  createPage: createTruthSocialPage,
  features: truthSocialFeatures,
  createPanels({ options, data, page, runner, platform, siteSettings, themeLibrary }) {
    const { stats } = page;
    const overrides = data.value(TRUTHSOCIAL_LOCATOR_OVERRIDES, readLocatorOverrides);
    return [
      createFiltersPanel(data, TRUTHSOCIAL_FILTER_SCHEMA, {
        shields: TRUTHSOCIAL_CONTENT_SHIELDS_CONFIG,
      }),
      siteDataPanel({
        siteId: 'truthsocial',
        siteName: 'Truth Social',
        options,
        data,
        locators: overrides,
        siteSettings,
        themeLibrary,
      }),
      diagnosticsPanel({
        collect: createSiteDiagnosticsCollector({
          site: 'truthsocial',
          build: platform.build,
          pageType: () => truthSocialPageType(),
          runner,
          items: stats.statuses,
          locators: stats.locators,
        }),
        overrides,
        locatorNames: () => stats.locators.names(),
        itemNoun: 'Posts',
        scrubMessage: scrubTruthSocialPii,
      }),
    ];
  },
};
