import type { SiteAdapter } from '../../core/site';
import type { FacebookPage } from '../../facebook/feature';
import { readLocatorOverrides } from '../../core/locator';
import { siteDataPanel } from '../../data/data-panel';
import { createSiteDiagnosticsCollector } from '../../diagnostics/collect';
import { diagnosticsPanel } from '../../diagnostics/diagnostics-panel';
import { createDisplayModeSync } from '../../facebook/display-mode';
import { createPage, LOCATOR_OVERRIDES } from '../../facebook/feature';
import { pageContext, reportedFacebookPageType, scrubFacebookPii } from '../../facebook/page';
import { savedReadHistory } from '../../facebook/read-history';
import facebookTheme from '../../facebook/theme.css?inline';
import { isFacebookHost } from '../../facebook/urls';
import { currentUserId } from '../../facebook/user';
import { features, optionsPanels } from '../../features';
import { facebookThemeMapping } from './theme-mapping';

/**
 * Facebook `SiteAdapter` wiring Feed Sanity's Facebook features, Meta Comet
 * page-world bridge, theme tokens, data backup panel, and diagnostics panel
 * into the multi-site kernel.
 */
export const facebookSite: SiteAdapter<FacebookPage, ReturnType<typeof createPage>> = {
  id: 'facebook',
  displayName: 'Facebook',
  matchesHost: isFacebookHost,
  themeCss: facebookTheme,
  themeMapping: facebookThemeMapping,
  accountId: currentUserId,
  scrubPii: scrubFacebookPii,
  createPage,
  features,
  createHostModeSync: (page) => createDisplayModeSync(page.bridge),
  createPanels({ options, data, page, runner, platform, siteSettings, themeLibrary }) {
    const { stats } = page;
    const overrides = data.value(LOCATOR_OVERRIDES, readLocatorOverrides);
    return [
      ...optionsPanels(data),
      siteDataPanel({
        siteId: 'facebook',
        siteName: 'Facebook',
        options,
        data,
        locators: overrides,
        siteSettings,
        themeLibrary,
        readHistory: savedReadHistory(data),
      }),
      diagnosticsPanel({
        collect: createSiteDiagnosticsCollector({
          site: 'facebook',
          build: platform.build,
          pageType: () => pageContext().type,
          runner,
          items: stats.posts,
          locators: stats.locators,
          bridge: stats.bridge,
        }),
        data,
        overrides,
        locatorNames: () => stats.locators.names(),
        scrubMessage: scrubFacebookPii,
        scrubPageType: reportedFacebookPageType,
      }),
    ];
  },
};
