import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import type { ToolbarButton } from '../platform/badge';
import { createLogger } from '../core/log';
import { shouldOpenOnboardingOnInstall } from '../core/onboarding';
import { fetchThemeTextFromUrl } from '../core/theming/url-import';
import { attachExistingTabs, attachTabListener } from '../platform/auto-attach';
import { badgeListener } from '../platform/badge';
import { diagnosticsEnvListener } from '../platform/diagnostics-ipc';
import {
  OPEN_ONBOARDING,
  OPEN_SETTINGS_PAGE,
  PING_RUNTIME,
  parseFetchThemeUrlMessage,
  parsePopOutOptionsMessage,
} from '../platform/messages';
import { syncOptionalSiteScripts } from '../platform/optional-sites';
import {
  ensureSafariPageWorldScripts,
  safariPageWorldListener,
} from '../platform/safari-page-world';
import { openOnboardingWindow, openSettingsWindow } from '../platform/settings-window';
import { SITE_SETTINGS_PATH, siteAccessListener } from '../platform/site-access';
import {
  isWebsiteUrl,
  WEBSITE_DETECTOR_SCRIPT,
  websiteMatches,
} from '../platform/website-presence';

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

  let windowActionQueue: Promise<void> = Promise.resolve();
  const ownOrigin = browser.runtime.getURL('');
  const allowDevWebsite = Boolean(import.meta.env.DEV);
  const enqueueWindow = (task: () => Promise<void>): Promise<void> => {
    const opened = windowActionQueue.then(task);
    windowActionQueue = opened.catch(() => undefined);
    return opened;
  };
  const enqueueWindowAction = (
    task: () => Promise<void>,
    sendResponse: (reply: { readonly ok: boolean }) => void,
  ): true => {
    void enqueueWindow(task).then(
      () => sendResponse({ ok: true }),
      () => sendResponse({ ok: false }),
    );
    return true;
  };
  const isTrustedWebsiteOrExtensionSender = (sender: { readonly url?: string }): boolean => {
    const senderUrl = sender.url;
    if (!senderUrl) {
      return false;
    }
    return senderUrl.startsWith(ownOrigin) || isWebsiteUrl(senderUrl, allowDevWebsite);
  };

  // Liveness ping used by content scripts to authenticate cross-world teardown
  // events so untrusted host-page scripts cannot spoof instance replacement.
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message === PING_RUNTIME) {
      sendResponse({ ok: true });
      return true;
    }
    if (sender.id !== browser.runtime.id) {
      return;
    }
    if (message === OPEN_SETTINGS_PAGE && isTrustedWebsiteOrExtensionSender(sender)) {
      return enqueueWindowAction(() => openSettingsWindow({}), sendResponse);
    }
    // The in-page Settings dialog asks for this from any supported site.
    if (message === OPEN_ONBOARDING) {
      return enqueueWindowAction(openOnboardingWindow, sendResponse);
    }
    const themeUrl = parseFetchThemeUrlMessage(message);
    if (themeUrl !== null) {
      void fetchThemeTextFromUrl(themeUrl).then(
        (result) => sendResponse(result),
        () => sendResponse({ ok: false, error: 'Could not fetch theme URL.' }),
      );
      return true;
    }
    // Content scripts can't open windows, so the dialog's pop-out asks here. Requests
    // run one at a time, so two at once find the first one's window, not open two.
    const popOut = parsePopOutOptionsMessage(message);
    if (popOut) {
      return enqueueWindowAction(
        () => openSettingsWindow({ ...popOut, tabId: sender.tab?.id }),
        sendResponse,
      );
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

  // Open the onboarding window once on fresh install.
  browser.runtime.onInstalled.addListener((details) => {
    if (shouldOpenOnboardingOnInstall(details)) {
      void enqueueWindow(openOnboardingWindow).catch(() => undefined);
    }
  });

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
    const attachWebsiteTabs = async (): Promise<void> => {
      try {
        const tabs = await browser.tabs.query({ url: websiteMatches(allowDevWebsite) });
        await Promise.all(
          tabs.map((tab) => {
            if (
              tab.id === undefined ||
              tab.discarded === true ||
              tab.status === 'unloaded' ||
              tab.status === 'loading'
            ) {
              return Promise.resolve();
            }
            return browser.scripting
              .executeScript({
                target: { tabId: tab.id },
                files: [`/${WEBSITE_DETECTOR_SCRIPT}`],
              })
              .catch(() => undefined);
          }),
        );
      } catch {
        // Tabs or scripting unavailable in this environment.
      }
    };
    const syncSiteTabs = (): void => {
      void syncOptionalSites()
        .then(() => attachExistingTabs(autoAttachApi))
        .catch(() => undefined);
    };
    const syncAllOpenTabs = (): void => {
      syncSiteTabs();
      void attachWebsiteTabs();
    };
    browser.runtime.onInstalled.addListener(syncAllOpenTabs);
    browser.runtime.onStartup.addListener(syncAllOpenTabs);
    permissions?.onAdded?.addListener(syncSiteTabs);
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
    browser.runtime.onMessage.addListener(attachTabListener(autoAttachApi, { ownOrigin }));
    // Run at most once per browser session on cold background startup (covers Safari
    // contexts that activate without firing `onInstalled`) without re-sweeping on
    // every MV3 idle service-worker wake-up.
    runOncePerSession(BOOT_ATTACH_SESSION_KEY, syncAllOpenTabs);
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
