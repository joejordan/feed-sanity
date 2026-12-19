import type { NerdStatsClient } from '../../core/nerd-stats';
import type { OptionSpecs } from '../../core/options';
import type { SavedValue } from '../../core/saved';
import type { SiteAccessClient } from '../../core/site-access';
import type { SiteSettingsClient } from '../../core/site-settings';
import type { Store } from '../../core/storage';
import type {
  ResolvedTheme,
  ThemeController,
  ThemeLibraryClient,
  ThemeUrlFetcher,
} from '../../core/theming';
import type { DiagnosticsEnvInfo, DiagnosticsReportV2 } from '../../diagnostics/schema';
import type { ReadHistory } from '../../facebook/read-history';
import type { GetTabDiagnosticsOptions } from '../../platform/diagnostics-ipc';
import type { SiteId } from '../../sites/manifest';
import type { SavedVideoSpeed } from '../../sites/x/features/video-speed-model';
import type { OptionsPanel } from './panel';
import { version as PACKAGE_VERSION } from '../../../package.json';
import { isLocatorSpec, readLocatorOverrides } from '../../core/locator';
import { createLogger } from '../../core/log';
import { createNerdStatsClient } from '../../core/nerd-stats';
import { Options } from '../../core/options';
import { SavedData } from '../../core/saved';
import { compileUiThemeCss, resolveTheme } from '../../core/theming';
import { siteDataPanel } from '../../data/data-panel';
import { NOT_USED_BRIDGE } from '../../diagnostics/collect';
import { diagnosticsPanel } from '../../diagnostics/diagnostics-panel';
import { collectDiagnosticsV2 } from '../../diagnostics/v2';
import { LOCATOR_OVERRIDES as FB_LOCATOR_OVERRIDES } from '../../facebook/feature';
import { savedReadHistory } from '../../facebook/read-history';
import * as facebookSelectors from '../../facebook/selectors';
import {
  features as facebookFeatures,
  optionsPanels as facebookOptionsPanels,
} from '../../features';
import { GMAIL_LOCATOR_OVERRIDES } from '../../sites/gmail/feature';
import { GMAIL_FILTER_SCHEMA } from '../../sites/gmail/filter-schema';
import { gmailFeatures } from '../../sites/gmail/index';
import * as gmailSelectors from '../../sites/gmail/selectors';
import { HACKERNEWS_LOCATOR_OVERRIDES } from '../../sites/hackernews/feature';
import { HACKERNEWS_FILTER_SCHEMA } from '../../sites/hackernews/filter-schema';
import { hackernewsFeatures } from '../../sites/hackernews/index';
import * as hackernewsSelectors from '../../sites/hackernews/selectors';
import { INSTAGRAM_CONTENT_SHIELDS_CONFIG } from '../../sites/instagram/content-shields';
import { IG_LOCATOR_OVERRIDES } from '../../sites/instagram/feature';
import { INSTAGRAM_FILTER_SCHEMA } from '../../sites/instagram/filter-schema';
import { instagramFeatures } from '../../sites/instagram/index';
import * as instagramSelectors from '../../sites/instagram/selectors';
import { SITE_DISPLAY_NAME_BY_ID, SITE_MANIFEST } from '../../sites/manifest';
import { REDDIT_CONTENT_SHIELDS_CONFIG } from '../../sites/reddit/content-shields';
import { REDDIT_LOCATOR_OVERRIDES } from '../../sites/reddit/feature';
import { REDDIT_FILTER_SCHEMA } from '../../sites/reddit/filter-schema';
import { redditFeatures } from '../../sites/reddit/index';
import * as redditSelectors from '../../sites/reddit/selectors';
import { TRUTHSOCIAL_CONTENT_SHIELDS_CONFIG } from '../../sites/truthsocial/content-shields';
import { TRUTHSOCIAL_LOCATOR_OVERRIDES } from '../../sites/truthsocial/feature';
import { TRUTHSOCIAL_FILTER_SCHEMA } from '../../sites/truthsocial/filter-schema';
import { truthSocialFeatures } from '../../sites/truthsocial/index';
import * as truthSocialSelectors from '../../sites/truthsocial/selectors';
import { X_CONTENT_SHIELDS_CONFIG } from '../../sites/x/content-shields';
import { X_LOCATOR_OVERRIDES } from '../../sites/x/feature';
import { readSavedVideoSpeed, X_VIDEO_SPEED_KEY } from '../../sites/x/features/video-speed-model';
import { X_FILTER_SCHEMA } from '../../sites/x/filter-schema';
import { xFeatures } from '../../sites/x/index';
import * as xSelectors from '../../sites/x/selectors';
import { YOUTUBE_CONTENT_SHIELDS_CONFIG } from '../../sites/youtube/content-shields';
import { YOUTUBE_LOCATOR_OVERRIDES } from '../../sites/youtube/feature';
import { YOUTUBE_FILTER_SCHEMA } from '../../sites/youtube/filter-schema';
import { youtubeFeatures } from '../../sites/youtube/index';
import * as youtubeSelectors from '../../sites/youtube/selectors';
import { connectGlobalThemeSync } from '../appearance';
import { appearancePanel, readThemeDocument, THEME_DATA_KEY } from '../appearance/appearance-panel';
import { createFiltersPanel } from '../filters/filters-panel';
import { nerdStatsPanel } from '../nerd-stats/nerd-stats-panel';
import { sitesPanel } from '../sites-panel';

const log = createLogger('standalone-options');

interface FeatureWithOptions {
  readonly id: string;
  readonly options?: OptionSpecs;
}

const locatorNamesFrom = (moduleExports: Record<string, unknown>): readonly string[] =>
  Object.values(moduleExports)
    .filter(isLocatorSpec)
    .map((spec) => spec.name);

interface StandaloneSiteSpec {
  readonly features: readonly FeatureWithOptions[];
  readonly locatorKey: string;
  readonly locatorNames: readonly string[];
  readonly itemNoun?: string;
  readonly createFilterPanels: (data: SavedData) => OptionsPanel[];
  readonly extraDataStores?: (data: SavedData) => {
    readonly readHistory?: SavedValue<ReadHistory>;
    readonly videoSpeed?: SavedValue<SavedVideoSpeed>;
  };
}

const STANDALONE_SITES: Readonly<Record<SiteId, StandaloneSiteSpec>> = {
  facebook: {
    features: facebookFeatures,
    locatorKey: FB_LOCATOR_OVERRIDES,
    locatorNames: locatorNamesFrom(facebookSelectors),
    createFilterPanels: (data) => facebookOptionsPanels(data),
    extraDataStores: (data) => ({ readHistory: savedReadHistory(data) }),
  },
  x: {
    features: xFeatures,
    locatorKey: X_LOCATOR_OVERRIDES,
    locatorNames: locatorNamesFrom(xSelectors),
    createFilterPanels: (data) => [
      createFiltersPanel(data, X_FILTER_SCHEMA, { shields: X_CONTENT_SHIELDS_CONFIG }),
    ],
    extraDataStores: (data) => ({
      videoSpeed: data.value(X_VIDEO_SPEED_KEY, readSavedVideoSpeed),
    }),
  },
  youtube: {
    features: youtubeFeatures,
    locatorKey: YOUTUBE_LOCATOR_OVERRIDES,
    locatorNames: locatorNamesFrom(youtubeSelectors),
    itemNoun: 'Videos',
    createFilterPanels: (data) => [
      createFiltersPanel(data, YOUTUBE_FILTER_SCHEMA, { shields: YOUTUBE_CONTENT_SHIELDS_CONFIG }),
    ],
  },
  instagram: {
    features: instagramFeatures,
    locatorKey: IG_LOCATOR_OVERRIDES,
    locatorNames: locatorNamesFrom(instagramSelectors),
    createFilterPanels: (data) => [
      createFiltersPanel(data, INSTAGRAM_FILTER_SCHEMA, {
        shields: INSTAGRAM_CONTENT_SHIELDS_CONFIG,
      }),
    ],
  },
  reddit: {
    features: redditFeatures,
    locatorKey: REDDIT_LOCATOR_OVERRIDES,
    locatorNames: locatorNamesFrom(redditSelectors),
    createFilterPanels: (data) => [
      createFiltersPanel(data, REDDIT_FILTER_SCHEMA, { shields: REDDIT_CONTENT_SHIELDS_CONFIG }),
    ],
  },
  gmail: {
    features: gmailFeatures,
    locatorKey: GMAIL_LOCATOR_OVERRIDES,
    locatorNames: locatorNamesFrom(gmailSelectors),
    itemNoun: 'Threads',
    createFilterPanels: (data) => [
      createFiltersPanel(data, GMAIL_FILTER_SCHEMA, { section: 'Inbox Filtering' }),
    ],
  },
  hackernews: {
    features: hackernewsFeatures,
    locatorKey: HACKERNEWS_LOCATOR_OVERRIDES,
    locatorNames: locatorNamesFrom(hackernewsSelectors),
    itemNoun: 'Stories',
    createFilterPanels: (data) => [createFiltersPanel(data, HACKERNEWS_FILTER_SCHEMA)],
  },
  truthsocial: {
    features: truthSocialFeatures,
    locatorKey: TRUTHSOCIAL_LOCATOR_OVERRIDES,
    locatorNames: locatorNamesFrom(truthSocialSelectors),
    createFilterPanels: (data) => [
      createFiltersPanel(data, TRUTHSOCIAL_FILTER_SCHEMA, {
        shields: TRUTHSOCIAL_CONTENT_SHIELDS_CONFIG,
      }),
    ],
  },
};

export function isKnownSiteId(id: string | null | undefined): id is SiteId {
  return typeof id === 'string' && Object.hasOwn(STANDALONE_SITES, id);
}

/** Default site shown when opening standalone Settings with no explicit `?site=` parameter. */
export const DEFAULT_STANDALONE_SITE_ID: SiteId = SITE_MANIFEST[0]?.id ?? 'facebook';

/**
 * Lightweight `ThemeController` for standalone Settings mode (no live host DOM):
 * updates the standalone Settings window's own UI theme live on apply/preview
 * while omitting host-only `audit` / `healNow` capabilities.
 */
function createStandaloneThemeController(onUiThemeCss: (css: string) => void): ThemeController {
  let applied: ResolvedTheme | null = null;
  let previewing: ResolvedTheme | null | undefined;
  let disposed = false;

  const current = (): ResolvedTheme | null => (previewing === undefined ? applied : previewing);

  const paint = (): void => {
    if (disposed) {
      return;
    }
    const effective = current();
    onUiThemeCss(effective ? compileUiThemeCss(effective) : '');
  };

  return {
    current,
    apply(theme, opts) {
      applied = theme;
      if (opts?.clearPreview) {
        previewing = undefined;
      }
      paint();
    },
    preview(theme) {
      previewing = theme;
      paint();
    },
    clearPreview() {
      if (previewing !== undefined) {
        previewing = undefined;
        paint();
      }
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      applied = null;
      previewing = undefined;
    },
  };
}

export interface StandaloneSiteSession {
  readonly siteId: SiteId;
  readonly displayName: string;
  /** The account these settings belong to, as `v2/<site>/<account>`. */
  readonly storagePrefix: string;
  readonly options: Options;
  readonly panels: readonly OptionsPanel[];
  readonly ready: Promise<void>;
  readonly dispose: () => void;
}

export interface CreateStandaloneSiteSessionArgs {
  readonly siteId: SiteId;
  readonly storagePrefix: string;
  readonly store: Store;
  readonly siteSettings: SiteSettingsClient;
  /** Host grants for sites that ask at runtime; omitted where none do. */
  readonly siteAccess?: SiteAccessClient;
  readonly themeLibrary: ThemeLibraryClient;
  readonly nerdStats?: NerdStatsClient;
  readonly fetchThemeUrl?: ThemeUrlFetcher;
  readonly build?: string;
  readonly loadDiagnosticsEnv?: (siteId: SiteId) => Promise<DiagnosticsEnvInfo>;
  readonly loadLiveDiagnostics?: (
    options?: GetTabDiagnosticsOptions,
  ) => Promise<DiagnosticsReportV2 | null>;
  readonly onUiThemeCss?: (css: string) => void;
}

/**
 * Builds a complete, storage-backed `OptionsDialog` session for `siteId` without
 * touching any host page DOM or starting site features. Changes written here
 * persist to the site's real storage prefix and sync live to open tabs.
 */
export function createStandaloneSiteSession({
  siteId,
  storagePrefix,
  store,
  siteSettings,
  siteAccess,
  themeLibrary,
  nerdStats: providedNerdStats,
  fetchThemeUrl,
  build = 'Standalone settings',
  loadDiagnosticsEnv,
  loadLiveDiagnostics,
  onUiThemeCss = () => undefined,
}: CreateStandaloneSiteSessionArgs): StandaloneSiteSession {
  const spec = STANDALONE_SITES[siteId];
  const displayName = SITE_DISPLAY_NAME_BY_ID.get(siteId) ?? siteId;
  const options = new Options(store, `${storagePrefix}/options`);
  for (const feature of spec.features) {
    if (feature.options) {
      options.register(feature.options);
    }
  }
  const data = new SavedData(store, storagePrefix);

  let disposed = false;
  const cleanups: Array<() => void> = [];

  const savedTheme = data.value(THEME_DATA_KEY, readThemeDocument);
  const controller = createStandaloneThemeController(onUiThemeCss);
  const syncTheme = (clearPreview = false): void => {
    controller.apply(
      resolveTheme(savedTheme.get()),
      clearPreview ? { clearPreview: true } : undefined,
    );
  };

  cleanups.push(
    savedTheme.onChange((_next, source) => {
      if (source !== 'init') {
        syncTheme(source === 'external');
      }
    }),
  );

  const globalSync = connectGlobalThemeSync({
    data,
    saved: savedTheme,
    library: themeLibrary,
    onAdopted: () => controller.clearPreview(),
    logger: log,
  });
  const initialThemeReady = globalSync.ready.then(() => {
    if (!disposed) {
      syncTheme();
    }
  });
  cleanups.push(() => {
    globalSync.dispose();
    controller.dispose();
  });

  const ownsNerdStats = !providedNerdStats;
  const nerdStats = providedNerdStats ?? createNerdStatsClient(store);
  if (ownsNerdStats) {
    cleanups.push(() => nerdStats.dispose());
  }

  const extra = spec.extraDataStores?.(data);
  const locatorOverrides = data.value(spec.locatorKey, readLocatorOverrides);
  const staticFeatures = spec.features.map((f) => ({
    id: f.id,
    state: 'off' as const,
    errors: 0,
    lastError: null,
  }));
  const collectStandaloneBase = () => ({
    version: PACKAGE_VERSION,
    build,
    site: siteId,
    pageType: 'standalone',
    badge: { count: 0, failed: false, paused: !siteSettings.isEnabled(siteId) },
    features: staticFeatures,
    posts: { started: false, tracked: 0, withId: 0, withoutId: 0, identifying: 0, unrecognised: 0 },
    locators: [],
    bridge: NOT_USED_BRIDGE,
    at: Date.now(),
  });
  const panels: OptionsPanel[] = [
    appearancePanel(
      savedTheme,
      controller,
      () => undefined,
      themeLibrary,
      initialThemeReady,
      fetchThemeUrl,
    ),
    ...spec.createFilterPanels(data),
    nerdStatsPanel(nerdStats, siteId),
    siteDataPanel({
      siteId,
      siteName: displayName,
      options,
      data,
      locators: locatorOverrides,
      siteSettings,
      themeLibrary,
      ...(extra?.readHistory ? { readHistory: extra.readHistory } : {}),
      ...(extra?.videoSpeed ? { videoSpeed: extra.videoSpeed } : {}),
    }),
    sitesPanel(siteSettings, siteId, undefined, siteAccess),
    diagnosticsPanel({
      collect: collectStandaloneBase,
      collectV2: (opts) =>
        collectDiagnosticsV2({
          base: opts?.base ?? collectStandaloneBase(),
          siteId,
          displayName,
          attached: false,
          siteEnabled: siteSettings.isEnabled(siteId),
          options,
          data,
          ...(opts?.envInfo ? { envInfo: opts.envInfo } : {}),
        }),
      ...(loadDiagnosticsEnv ? { loadEnvInfo: () => loadDiagnosticsEnv(siteId) } : {}),
      ...(loadLiveDiagnostics ? { loadLiveReport: loadLiveDiagnostics } : {}),
      overrides: locatorOverrides,
      locatorNames: () => spec.locatorNames,
      ...(spec.itemNoun ? { itemNoun: spec.itemNoun } : {}),
    }),
  ];

  const ready = Promise.all([options.load(), ...panels.map((panel) => panel.ready)]).then(
    () => undefined,
  );

  return {
    siteId,
    displayName,
    storagePrefix,
    options,
    panels,
    ready,
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const cleanup of cleanups.splice(0)) {
        cleanup();
      }
      options.dispose();
      data.dispose();
    },
  };
}
