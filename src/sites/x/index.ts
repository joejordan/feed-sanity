import type { Feature } from '../../core/feature';
import type { SiteAdapter } from '../../core/site';
import type { XPage } from './feature';
import { readLocatorOverrides } from '../../core/locator';
import { siteDataPanel } from '../../data/data-panel';
import { createSiteDiagnosticsCollector } from '../../diagnostics/collect';
import { diagnosticsPanel } from '../../diagnostics/diagnostics-panel';
import { getDiagnosticsHub } from '../../diagnostics/hub';
import customStylesheet from '../../features/custom-stylesheet';
import { createFiltersPanel } from '../../ui/filters/filters-panel';
import { X_CONTENT_SHIELDS_CONFIG } from './content-shields';
import { createXPage, X_LOCATOR_OVERRIDES } from './feature';
import xDefaultFollowing from './features/default-following';
import xDisplayNotice from './features/display-notice';
import xFeedFilters from './features/feed-filters';
import xHideClutter from './features/hide-clutter';
import xReplyFilters from './features/reply-filters';
import xVideoScrubber from './features/video-controls';
import xVideoSpeed, { readSavedVideoSpeed, X_VIDEO_SPEED_KEY } from './features/video-speed';
import { X_FILTER_SCHEMA } from './filter-schema';
import { scrubXPii, xAccountId, xPageType } from './page';
import xTheme from './theme.css?inline';
import { xThemeMapping } from './theme-mapping';
import { isXHost } from './urls';

export const xFeatures: readonly Feature<XPage>[] = [
  xDefaultFollowing,
  xDisplayNotice,
  xFeedFilters,
  xReplyFilters,
  xHideClutter,
  xVideoScrubber,
  xVideoSpeed,
  customStylesheet,
];

/**
 * X (Twitter) `SiteAdapter` built on the shared multi-site kernel (`DomEnvironment`,
 * `PageBridge` v2, `engines/react`, transforming `engines/network-tap`, shared
 * `createFeedFiltersFeature`, `overlayEachVideo`, and site-agnostic `custom_stylesheet`).
 */
export const xSite: SiteAdapter<XPage, ReturnType<typeof createXPage>> = {
  id: 'x',
  displayName: 'X (Twitter)',
  pageWorldActiveToggle: 'x-active',
  matchesHost: isXHost,
  themeCss: xTheme,
  themeMapping: xThemeMapping,
  envOptions: { pierceShadow: true },
  accountId: xAccountId,
  scrubPii: scrubXPii,
  createPage: createXPage,
  features: xFeatures,
  createPanels({ options, data, page, runner, platform, siteSettings, themeLibrary }) {
    const { stats } = page;
    const overrides = data.value(X_LOCATOR_OVERRIDES, readLocatorOverrides);
    getDiagnosticsHub(data)?.registerNetworkTap(() => stats.networkStats().tap ?? null);
    return [
      createFiltersPanel(data, X_FILTER_SCHEMA, { shields: X_CONTENT_SHIELDS_CONFIG }),
      siteDataPanel({
        siteId: 'x',
        siteName: 'X (Twitter)',
        options,
        data,
        locators: overrides,
        siteSettings,
        themeLibrary,
        videoSpeed: data.value(X_VIDEO_SPEED_KEY, readSavedVideoSpeed),
      }),
      diagnosticsPanel({
        collect: createSiteDiagnosticsCollector({
          site: 'x',
          build: platform.build,
          pageType: xPageType,
          runner,
          items: stats.feed,
          locators: stats.locators,
          bridge: stats.bridge,
          extraSections: () => {
            const net = stats.networkStats();
            return [
              {
                title: 'X network tap',
                lines: [
                  `Matched timeline responses: ${net.matchedResponses}`,
                  `Promoted entries stripped before render: ${net.strippedPromoted}`,
                  ...(net.errors ? [`Tap errors: ${net.errors}`] : []),
                ],
              },
            ];
          },
        }),
        data,
        overrides,
        locatorNames: () => stats.locators.names(),
        scrubMessage: scrubXPii,
      }),
    ];
  },
};
