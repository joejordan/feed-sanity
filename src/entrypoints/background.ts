import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import type { ToolbarButton } from '../platform/badge';
import { createLogger } from '../core/log';
import { fetchThemeTextFromUrl } from '../core/theming/url-import';
import { attachExistingTabs, attachTabListener } from '../platform/auto-attach';
import { badgeListener } from '../platform/badge';
import { diagnosticsEnvListener } from '../platform/diagnostics-ipc';
import {
  PING_RUNTIME,
  parseFetchThemeUrlMessage,
  parsePopOutOptionsMessage,
} from '../platform/messages';
import { syncOptionalSiteScripts } from '../platform/optional-sites';
import {
  ensureSafariPageWorldScripts,
  safariPageWorldListener,
} from '../platform/safari-page-world';
import { openSettingsWindow } from '../platform/settings-window';
import { SITE_SETTINGS_PATH, siteAccessListener } from '../platform/site-access';

const BOOT_ATTACH_SESSION_KEY = 'feed-sanity/boot-attached';

/**
 * Runs `task` at most once per browser session (falling back to immediate execution
 * when `browser.storage.session` is unavailable), preventing MV3 service-worker
 * idle wake-ups from repeating cold-start work.
 */
function runOncePerSession(key: string, task: () => void): void {
  const session = browser.storage?.session;
  if (!session) {
    task();
    return;
  }
  void session
    .get(key)
    .then((stored) => {
      if (stored[key]) {
        return;
      }
      return session.set({ [key]: true }).then(() => task());
    })
    .catch(() => task());
}

export default defineBackground(() => {
  // Manifest V2, which the Firefox build uses, calls the toolbar button browserAction.
  // Toolbar clicks open `popup.html` directly via `default_popup`, so the background
  // script only updates per-tab failure badges and paused toolbar icons from content scripts.
  const action = (browser.action ?? browser.browserAction) as unknown as ToolbarButton;
  // On Firefox, passing `null` clears any per-tab paused override so manifest `theme_icons`
  // keeps auto-switching between light and dark browser toolbars.
  const listener =
    import.meta.env.BROWSER === 'firefox' ? badgeListener(action, null) : badgeListener(action);
  browser.runtime.onMessage.addListener(listener);

  let popOutQueue: Promise<void> = Promise.resolve();

  // Liveness ping used by content scripts to authenticate cross-world teardown
  // events so untrusted host-page scripts cannot spoof instance replacement.
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message === PING_RUNTIME) {
      sendResponse({ ok: true });
      return true;
    }
    const themeUrl = parseFetchThemeUrlMessage(message);
    if (themeUrl !== null && sender.id === browser.runtime.id) {
      void fetchThemeTextFromUrl(themeUrl).then(
        (result) => sendResponse(result),
        () => sendResponse({ ok: false, error: 'Could not fetch theme URL.' }),
      );
      return true;
    }
    // Content scripts can't open windows, so the dialog's pop-out asks here. Requests
    // run one at a time, so two at once find the first one's window, not open two.
    const popOut = parsePopOutOptionsMessage(message);
    if (popOut && sender.id === browser.runtime.id) {
      const opened = popOutQueue.then(() =>
        openSettingsWindow({ ...popOut, tabId: sender.tab?.id }),
      );
      popOutQueue = opened.catch(() => undefined);
      void opened.then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false }),
      );
      return true;
    }
  });

  browser.runtime.onMessage.addListener(
    diagnosticsEnvListener(
      {
        ...(browser.permissions ? { permissions: browser.permissions } : {}),
        ...(browser.scripting ? { scripting: browser.scripting } : {}),
      },
      browser.runtime.id,
    ),
  );

  // Automatically attach or live-upgrade already-open supported tabs whenever the
  // extension installs, updates, reloads, starts up, or receives host permissions.
  if (browser.scripting && browser.tabs) {
    const autoAttachApi = { tabs: browser.tabs, scripting: browser.scripting };
    const { permissions } = browser;
    const optionalSitesLog = createLogger('optional-sites');
    // Optional sites (`access: 'optional'`) have no manifest content scripts:
    // register the granted ones before sweeping tabs so new loads get them too.
    // `HAS_OPTIONAL_SITES` is a build constant, so builds without one drop this code.
    const syncOptionalSites = (): Promise<void> =>
      import.meta.env.HAS_OPTIONAL_SITES && permissions
        ? syncOptionalSiteScripts({ permissions, scripting: browser.scripting }).catch(
            (error: unknown) => optionalSitesLog.error('could not register optional sites', error),
          )
        : Promise.resolve();
    const syncOpenTabs = (): void => {
      void syncOptionalSites()
        .then(() => attachExistingTabs(autoAttachApi))
        .catch(() => undefined);
    };
    browser.runtime.onInstalled.addListener(syncOpenTabs);
    browser.runtime.onStartup.addListener(syncOpenTabs);
    permissions?.onAdded?.addListener(syncOpenTabs);
    if (import.meta.env.HAS_OPTIONAL_SITES && permissions) {
      permissions.onRemoved?.addListener(() => void syncOptionalSites());
      // The in-page Sites panel asks here which sites still need their hosts,
      // and opens the settings page, where the browser can prompt for them.
      browser.runtime.onMessage.addListener(
        siteAccessListener({
          permissions,
          openSettings: () =>
            browser.tabs.create({ url: browser.runtime.getURL(SITE_SETTINGS_PATH) }),
        }),
      );
    }
    browser.runtime.onMessage.addListener(
      attachTabListener(autoAttachApi, { ownOrigin: browser.runtime.getURL('') }),
    );
    // Run at most once per browser session on cold background startup (covers Safari
    // contexts that activate without firing `onInstalled`) without re-sweeping on
    // every MV3 idle service-worker wake-up.
    runOncePerSession(BOOT_ATTACH_SESSION_KEY, syncOpenTabs);
  }

  // Safari does not support `world: 'MAIN'` in manifest `content_scripts`. Register
  // the 4 site MAIN-world scripts dynamically at `document_start` and also answer
  // cold-start fallback requests from tabs that were already open.
  if (import.meta.env.BROWSER === 'safari' && browser.scripting) {
    const syncScripts = (): void => {
      void ensureSafariPageWorldScripts(browser.scripting).catch(() => undefined);
    };
    runOncePerSession('feed-sanity/safari-scripts-synced', syncScripts);
    browser.runtime.onInstalled.addListener(syncScripts);
    browser.runtime.onStartup.addListener(syncScripts);
    browser.runtime.onMessage.addListener(safariPageWorldListener(browser.scripting));
  }
});
