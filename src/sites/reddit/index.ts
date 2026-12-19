import type { Feature } from '../../core/feature';
import type { SiteAdapter } from '../../core/site';
import type { RedditPage } from './feature';
import { readLocatorOverrides } from '../../core/locator';
import { siteDataPanel } from '../../data/data-panel';
import { createSiteDiagnosticsCollector } from '../../diagnostics/collect';
import { diagnosticsPanel } from '../../diagnostics/diagnostics-panel';
import customStylesheet from '../../features/custom-stylesheet';
import { createFiltersPanel } from '../../ui/filters/filters-panel';
import { REDDIT_CONTENT_SHIELDS_CONFIG } from './content-shields';
import { createRedditPage, REDDIT_LOCATOR_OVERRIDES } from './feature';
import redditCommentFilters from './features/comment-filters';
import redditFeedFilters from './features/feed-filters';
import redditHideClutter from './features/hide-clutter';
import redditVideoControls from './features/video-controls';
import { REDDIT_FILTER_SCHEMA } from './filter-schema';
import { redditAccountId, redditPageType, scrubRedditPii } from './page';
import redditTheme from './theme.css?inline';
import { redditThemeMapping } from './theme-mapping';
import { isRedditHost } from './urls';

export const redditFeatures: readonly Feature<RedditPage>[] = [
  redditFeedFilters,
  redditCommentFilters,
  redditHideClutter,
  redditVideoControls,
  customStylesheet,
];

/**
 * Reddit (Shreddit) `SiteAdapter` exercising the platform's full Shadow DOM
 * architecture: `envOptions: { pierceShadow: true }`, zero-polling
 * `engines/shadow` `attachShadow` notifications, `engines/hydration` SSR ad
 * indexing, shadow-piercing `SiteFeed` + `SiteVideos`, `shadowExtraCss` live
 * theming, `createFiltersPanel`, `dataPanel`, `diagnosticsPanel`, and
 * `custom_stylesheet`.
 */
export const redditSite: SiteAdapter<RedditPage, ReturnType<typeof createRedditPage>> = {
  id: 'reddit',
  displayName: 'Reddit',
  pageWorldActiveToggle: 'reddit-active',
  matchesHost: isRedditHost,
  themeCss: redditTheme,
  themeMapping: redditThemeMapping,
  envOptions: { pierceShadow: true },
  accountId: redditAccountId,
  scrubPii: scrubRedditPii,
  createPage: createRedditPage,
  features: redditFeatures,
  createPanels({ options, data, page, runner, platform, siteSettings, themeLibrary }) {
    const { stats } = page;
    const overrides = data.value(REDDIT_LOCATOR_OVERRIDES, readLocatorOverrides);
    return [
      createFiltersPanel(data, REDDIT_FILTER_SCHEMA, { shields: REDDIT_CONTENT_SHIELDS_CONFIG }),
      siteDataPanel({
        siteId: 'reddit',
        siteName: 'Reddit',
        options,
        data,
        locators: overrides,
        siteSettings,
        themeLibrary,
      }),
      diagnosticsPanel({
        collect: createSiteDiagnosticsCollector({
          site: 'reddit',
          build: platform.build,
          pageType: redditPageType,
          runner,
          items: stats.feed,
          locators: stats.locators,
          bridge: stats.bridge,
          extraSections: () => {
            const runtime = stats.runtimeStats();
            return [
              {
                title: 'Reddit Shadow DOM & hydration',
                lines: [
                  `Tracked open Shadow Roots: ${stats.env.shadowRoots.size}`,
                  `Shadow attachments captured: ${runtime.shadowAttachments}`,
                  `Hydration scripts scanned: ${runtime.scannedScripts}`,
                  `Hydration-indexed ads: ${runtime.indexedAds}`,
                  `Hydration-indexed recommendations: ${runtime.indexedSuggested}`,
                ],
              },
            ];
          },
        }),
        data,
        overrides,
        locatorNames: () => stats.locators.names(),
        scrubMessage: scrubRedditPii,
      }),
    ];
  },
};
