import type { DiagnosticsEnvInfo, DiagnosticsReportV2 } from '../diagnostics/schema';
import type { GetTabDiagnosticsOptions } from '../platform/diagnostics-ipc';
import type { SiteAccessClient } from './site-access';
import type { SiteSettingsClient } from './site-settings';
import type { Store } from './storage';
import type { ThemeDocumentV1, ThemeLibraryClient, ThemeUrlFetcher } from './theming';

/** What the toolbar button's badge shows for the page. */
export interface Badge {
  /** The sum of the numbers the features report, such as the posts hidden. 0 shows nothing. */
  readonly count: number;
  /** True when a feature has failed. Its mark is shown in place of the count. */
  readonly failed: boolean;
  /** True when Feed Sanity is paused on this supported site, switching the toolbar icon to monochrome. */
  readonly paused?: boolean;
}

/** Live state of the active supported tab, returned to the toolbar popup. */
export interface PopupTabState {
  readonly siteId: string;
  readonly displayName: string;
  readonly storagePrefix: string;
  readonly enabled: boolean;
  readonly hiddenCount: number;
  readonly failed?: boolean;
  readonly guardTripped?: boolean;
}

/** Where a popped-out Settings window opens. */
export interface PopOutOptionsRequest {
  readonly siteId: string;
  /** The account the dialog was showing, so the window opens on the same one. */
  readonly accountId: string;
  readonly section?: string;
}

/** Arguments passed when mounting the Userscript quick-controls overlay. */
export interface QuickPopupRequest {
  readonly store: Store;
  readonly activeTab: PopupTabState;
  readonly siteSettings: SiteSettingsClient;
  readonly themeLibrary?: ThemeLibraryClient;
  readonly onPreviewTheme?: (doc: ThemeDocumentV1 | null) => void;
  readonly onOpenSettings: (section?: string) => void;
}

/**
 * What the extension and the userscript each provide, in `src/platform/`.
 */
export interface Platform {
  store: Store;
  /** Which build this is, such as `Chrome extension` or `userscript`, for the diagnostics. */
  build: string;
  /**
   * Calls `listener` when the user asks for the options dialog: from the
   * toolbar button or popup in the extension, or the userscript manager's menu.
   * When `section` is supplied, the dialog opens directly to that section.
   * May return a cleanup function invoked if the site runtime is replaced.
   */
  onOpenOptions: (listener: (section?: string) => void) => (() => void) | void;
  /**
   * Optional quick-control popup registration (used by the userscript build so
   * browser extension content scripts do not bundle the popup UI).
   */
  registerQuickPopup?: (getRequest: () => Promise<QuickPopupRequest>) => (() => void) | void;
  /**
   * Optional handler answering the extension toolbar popup's state query so the
   * popup can bind to the active tab's site and account-scoped storage prefix
   * without requesting extra host or `tabs` permissions.
   */
  onPopupStateRequest?: (handler: () => Promise<PopupTabState>) => (() => void) | void;
  /**
   * Optional handler answering `GET_TAB_DIAGNOSTICS` requests from popped-out
   * standalone Settings so Diagnostics can pull live `fs-diag-v2` snapshots.
   */
  onDiagnosticsRequest?: (
    handler: (options: GetTabDiagnosticsOptions) => Promise<DiagnosticsReportV2 | null>,
  ) => (() => void) | void;
  /** Optional background probe returning site host-permission & script-registration status. */
  getDiagnosticsEnv?: (siteId: string) => Promise<DiagnosticsEnvInfo>;
  /**
   * Optional handler receiving live hover-to-preview theme updates from the
   * extension toolbar popup (`null` ends the preview, including on popup close).
   */
  onThemePreview?: (listener: (doc: ThemeDocumentV1 | null) => void) => (() => void) | void;
  /**
   * Shows `badge` on the toolbar button, for this tab only. The userscript
   * has no toolbar button, and there it does nothing.
   */
  setBadge: (badge: Badge) => void;
  /** Optional teardown releasing any pending badge timers or `pageshow` listeners. */
  stopBadge?: () => void;
  /**
   * Optional runtime liveness check used to authenticate cross-world instance
   * replacement events: returns `true` when this extension runtime has been
   * reloaded/unloaded/invalidated (allowing teardown), or `false` when this
   * runtime is still live (rejecting spoofed page events).
   */
  isContextInvalidated?: () => boolean | Promise<boolean>;
  /**
   * Optional HTTPS theme URL fetcher routed through the extension background
   * context so host-page `connect-src` CSP never blocks importing `.fstheme.json`
   * files from CORS-enabled hosts.
   */
  fetchThemeUrl?: ThemeUrlFetcher;
  /**
   * Opens the Settings page in its own window on `request`'s site, account and
   * section. Resolves to true once the window is showing, so the in-page dialog
   * can close. Absent in the userscript, which has no Settings page.
   */
  popOutOptions?: (request: PopOutOptionsRequest) => Promise<boolean>;
  /**
   * Shows the setup guide from first install in its own window. Resolves to true once it is
   * showing. Absent in the userscript, which has no guide.
   */
  openSetupGuide?: () => Promise<boolean>;
  /**
   * Creates the Sites panel's view of host grants for sites that ask for their
   * hosts at runtime. Absent in the userscript and in builds with no such site,
   * where every site has access.
   */
  createSiteAccess?: () => SiteAccessClient;
  /**
   * Puts the page-world side of the bridge, `startPageWorld` in
   * `src/page-world.ts`, in the page, where it runs with the page's own
   * scripts. Rejects when the page refuses it. Resolves once it has been
   * added, or at once in a build whose manifest adds it by itself. Whether
   * it runs is known only once it answers; see `PageBridge` in
   * `src/core/bridge.ts`. Called at most once per page load.
   */
  installPageWorld: (siteId?: string) => Promise<void>;
}
