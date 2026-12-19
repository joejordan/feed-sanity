import type { Feature } from '../../core/feature';
import type { SiteAdapter } from '../../core/site';
import type { YouTubePage } from './feature';
import { readLocatorOverrides } from '../../core/locator';
import { siteDataPanel } from '../../data/data-panel';
import { createSiteDiagnosticsCollector } from '../../diagnostics/collect';
import { diagnosticsPanel } from '../../diagnostics/diagnostics-panel';
import customStylesheet from '../../features/custom-stylesheet';
import { createFiltersPanel } from '../../ui/filters/filters-panel';
import { YOUTUBE_CONTENT_SHIELDS_CONFIG } from './content-shields';
import { createYouTubePage, YOUTUBE_LOCATOR_OVERRIDES } from './feature';
import ytCommentFilters from './features/comment-filters';
import ytFeedFilters from './features/feed-filters';
import ytHideClutter from './features/hide-clutter';
import ytLiveChat from './features/live-chat';
import ytNavigation from './features/navigation';
import ytPlayerControls from './features/player-controls';
import ytVideoControls from './features/video-controls';
import { YOUTUBE_FILTER_SCHEMA } from './filter-schema';
import { scrubYouTubePii, youtubeAccountId, youtubePageType } from './page';
import youtubeTheme from './theme.css?inline';
import { youtubeThemeMapping } from './theme-mapping';
import { isYouTubeHost } from './urls';

export const youtubeFeatures: readonly Feature<YouTubePage>[] = [
  ytFeedFilters,
  ytCommentFilters,
  ytHideClutter,
  ytNavigation,
  ytPlayerControls,
  ytLiveChat,
  ytVideoControls,
  customStylesheet,
];

/**
 * YouTube `SiteAdapter` built for Polymer + Signals ViewModels (`yt-lockup-view-model`),
 * strict Trusted Types CSP, `color-version="v2_0"` (`--yt-sys-color-baseline--*`) theming,
 * Watch/Shorts player QoL (including presentation-only ad auto-mute via `#movie_player.ad-showing`),
 * and live same-origin `iframe#chatframe` theming & Live Chat filtering (`envOptions: { includeIframes: true }`).
 */
export const youtubeSite: SiteAdapter<YouTubePage, ReturnType<typeof createYouTubePage>> = {
  id: 'youtube',
  displayName: 'YouTube',
  pageWorldActiveToggle: 'youtube-active',
  matchesHost: isYouTubeHost,
  themeCss: youtubeTheme,
  themeMapping: youtubeThemeMapping,
  envOptions: { includeIframes: true },
  accountId: youtubeAccountId,
  scrubPii: scrubYouTubePii,
  createPage: createYouTubePage,
  features: youtubeFeatures,
  createPanels({ options, data, page, runner, platform, siteSettings, themeLibrary }) {
    const { stats } = page;
    const overrides = data.value(YOUTUBE_LOCATOR_OVERRIDES, readLocatorOverrides);
    return [
      createFiltersPanel(data, YOUTUBE_FILTER_SCHEMA, { shields: YOUTUBE_CONTENT_SHIELDS_CONFIG }),
      siteDataPanel({
        siteId: 'youtube',
        siteName: 'YouTube',
        options,
        data,
        locators: overrides,
        siteSettings,
        themeLibrary,
      }),
      diagnosticsPanel({
        collect: createSiteDiagnosticsCollector({
          site: 'youtube',
          build: platform.build,
          pageType: youtubePageType,
          runner,
          items: stats.feed,
          locators: stats.locators,
          bridge: stats.bridge,
          extraSections: () => {
            const runtime = stats.runtimeStats();
            return [
              {
                title: 'YouTube Polymer & ViewModel runtime',
                lines: [
                  `SPA navigations observed: ${runtime.navigations}`,
                  `ViewModel lockups read: ${runtime.lockupsRead}`,
                  `Legacy cards read: ${runtime.legacyCardsRead}`,
                  `In-feed/search ads read: ${runtime.adsRead}`,
                  `Premium session detected: ${runtime.isPremium ? 'yes' : 'no'}`,
                ],
              },
            ];
          },
        }),
        data,
        overrides,
        locatorNames: () => stats.locators.names(),
        itemNoun: 'Videos',
        scrubMessage: scrubYouTubePii,
      }),
    ];
  },
};
