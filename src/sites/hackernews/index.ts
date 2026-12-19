import type { Feature } from '../../core/feature';
import type { SiteAdapter } from '../../core/site';
import type { HackerNewsPage } from './feature';
import { readLocatorOverrides } from '../../core/locator';
import { siteDataPanel } from '../../data/data-panel';
import { createSiteDiagnosticsCollector } from '../../diagnostics/collect';
import { diagnosticsPanel } from '../../diagnostics/diagnostics-panel';
import { createFiltersPanel } from '../../ui/filters/filters-panel';
import { createHackerNewsPage, HACKERNEWS_LOCATOR_OVERRIDES } from './feature';
import hnCommentFilters from './features/comment-filters';
import hnHideClutter from './features/hide-clutter';
import hnNavigation from './features/navigation';
import hnStoryFilters from './features/story-filters';
import { HACKERNEWS_FILTER_SCHEMA } from './filter-schema';
import { hackernewsAccountId, hackernewsPageType, scrubHackerNewsPii } from './page';
import hackernewsTheme from './theme.css?inline';
import { hackernewsThemeMapping } from './theme-mapping';
import { isHackerNewsHost } from './urls';

/**
 * Note: `customStylesheet` is intentionally omitted because Hacker News's
 * `style-src 'self' 'unsafe-inline'` CSP blocks external stylesheet links
 * (inline Custom CSS in the Appearance panel works cleanly).
 */
export const hackernewsFeatures: readonly Feature<HackerNewsPage>[] = [
  hnStoryFilters,
  hnCommentFilters,
  hnHideClutter,
  hnNavigation,
];

/**
 * Hacker News `SiteAdapter`: server-rendered HTML, zero React, zero MAIN-world
 * bridge, quirks-mode table layout, 3-row story items, flat indent-encoded
 * comment trees, and full first-class dark/Studio theming.
 */
export const hackernewsSite: SiteAdapter<
  HackerNewsPage,
  ReturnType<typeof createHackerNewsPage>
> = {
  id: 'hackernews',
  displayName: 'Hacker News',
  matchesHost: isHackerNewsHost,
  themeCss: hackernewsTheme,
  themeMapping: hackernewsThemeMapping,
  accountId: hackernewsAccountId,
  scrubPii: scrubHackerNewsPii,
  createPage: createHackerNewsPage,
  features: hackernewsFeatures,
  createPanels({ options, data, page, runner, platform, siteSettings, themeLibrary }) {
    const { stats } = page;
    const overrides = data.value(HACKERNEWS_LOCATOR_OVERRIDES, readLocatorOverrides);
    return [
      createFiltersPanel(data, HACKERNEWS_FILTER_SCHEMA),
      siteDataPanel({
        siteId: 'hackernews',
        siteName: 'Hacker News',
        options,
        data,
        locators: overrides,
        siteSettings,
        themeLibrary,
      }),
      diagnosticsPanel({
        collect: createSiteDiagnosticsCollector({
          site: 'hackernews',
          build: platform.build,
          pageType: () => hackernewsPageType(),
          runner,
          items: stats.stories,
          locators: stats.locators,
        }),
        data,
        overrides,
        locatorNames: () => stats.locators.names(),
        itemNoun: 'Stories',
        scrubMessage: scrubHackerNewsPii,
      }),
    ];
  },
};
