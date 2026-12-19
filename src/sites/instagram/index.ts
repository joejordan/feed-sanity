import type { Feature } from '../../core/feature';
import type { SiteAdapter } from '../../core/site';
import type { InstagramPage } from './feature';
import { readLocatorOverrides } from '../../core/locator';
import { siteDataPanel } from '../../data/data-panel';
import { createSiteDiagnosticsCollector } from '../../diagnostics/collect';
import { diagnosticsPanel } from '../../diagnostics/diagnostics-panel';
import { getDiagnosticsHub } from '../../diagnostics/hub';
import customStylesheet from '../../features/custom-stylesheet';
import { APP_STORE_BUILD } from '../../platform/store-policy';
import { createFiltersPanel } from '../../ui/filters/filters-panel';
import { INSTAGRAM_CONTENT_SHIELDS_CONFIG } from './content-shields';
import { createInstagramPage, IG_LOCATOR_OVERRIDES } from './feature';
import igCommentFilters from './features/comment-filters';
import igDefaultFollowing from './features/default-following';
import igFeedFilters from './features/feed-filters';
import igHideClutter from './features/hide-clutter';
import igVideoControls from './features/video-controls';
import igVideoDownload from './features/video-download';
import { INSTAGRAM_FILTER_SCHEMA } from './filter-schema';
import { instagramAccountId, instagramPageType, scrubInstagramPii } from './page';
import instagramTheme from './theme.css?inline';
import { instagramThemeMapping } from './theme-mapping';
import { isInstagramHost } from './urls';

export const instagramFeatures: readonly Feature<InstagramPage>[] = [
  igDefaultFollowing,
  igFeedFilters,
  igCommentFilters,
  igHideClutter,
  igVideoControls,
  // Video download stays out of the App Store build (see APP_STORE_BUILD).
  ...(APP_STORE_BUILD ? [] : [igVideoDownload]),
  customStylesheet,
];

/**
 * Instagram `SiteAdapter` built on the shared multi-site kernel (`DomEnvironment`,
 * `PageBridge` v2, `engines/react`, `engines/network-tap`, `capabilities`,
 * and site-agnostic `custom_stylesheet` + `SitesPanel`).
 */
export const instagramSite: SiteAdapter<InstagramPage, ReturnType<typeof createInstagramPage>> = {
  id: 'instagram',
  displayName: 'Instagram',
  pageWorldActiveToggle: 'ig-active',
  matchesHost: isInstagramHost,
  themeCss: instagramTheme,
  themeMapping: instagramThemeMapping,
  accountId: instagramAccountId,
  scrubPii: scrubInstagramPii,
  createPage: createInstagramPage,
  features: instagramFeatures,
  createPanels({ options, data, page, runner, platform, siteSettings, themeLibrary }) {
    const { stats } = page;
    const overrides = data.value(IG_LOCATOR_OVERRIDES, readLocatorOverrides);
    getDiagnosticsHub(data)?.registerNetworkTap(() => stats.networkStats().tap ?? null);
    return [
      createFiltersPanel(data, INSTAGRAM_FILTER_SCHEMA, {
        shields: INSTAGRAM_CONTENT_SHIELDS_CONFIG,
      }),
      siteDataPanel({
        siteId: 'instagram',
        siteName: 'Instagram',
        options,
        data,
        locators: overrides,
        siteSettings,
        themeLibrary,
      }),
      diagnosticsPanel({
        collect: createSiteDiagnosticsCollector({
          site: 'instagram',
          build: platform.build,
          pageType: instagramPageType,
          runner,
          items: stats.feed,
          locators: stats.locators,
          bridge: stats.bridge,
          extraSections: () => {
            const net = stats.networkStats();
            return [
              {
                title: 'Instagram network tap',
                lines: [
                  `Matched API responses: ${net.matchedResponses}`,
                  `Cached media entries: ${net.cachedItems}`,
                  ...(net.errors ? [`Tap errors: ${net.errors}`] : []),
                ],
              },
            ];
          },
        }),
        data,
        overrides,
        locatorNames: () => stats.locators.names(),
        scrubMessage: scrubInstagramPii,
      }),
    ];
  },
};
