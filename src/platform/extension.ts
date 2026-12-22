import { browser } from 'wxt/browser';
import type { Badge, Platform } from '../core/platform';
import { isRecord } from '../core/storage';
import {
  getDiagnosticsEnvMessage,
  isDiagnosticsEnvInfo,
  parseGetTabDiagnosticsMessage,
} from './diagnostics-ipc';
import { extensionStore, isExtensionContextAlive, subscribeBrowserEvent } from './extension-store';
import {
  badgeMessage,
  badgeVisualKey,
  fetchThemeUrlMessage,
  GET_POPUP_STATE,
  isThemeUrlFetchResult,
  OPEN_ONBOARDING,
  PING_RUNTIME,
  parseOpenOptionsMessage,
  parseThemePreviewMessage,
  popOutOptionsMessage,
  THEME_PREVIEW_PORT,
} from './messages';
import { requestSafariPageWorld } from './safari-page-world';
import { createMessagedSiteAccess, RUNTIME_GRANT_SITES } from './site-access';

const BUILDS: Record<string, string> = {
  firefox: 'Firefox extension',
  chrome: 'Chrome extension',
  safari: 'Safari extension',
};

/** The build name shown in Diagnostics for WXT's `import.meta.env.BROWSER`. */
export const buildName = (target: string): string => BUILDS[target] ?? `${target} extension`;

/** How long a new badge waits before it is sent, so that changes close together are sent once. */
export const BADGE_DELAY_MS = 100;

/** The badge last set, which is sent once the wait is over. */
let latestBadge: Badge | undefined;
/** Key for the last toolbar-visible state (`failed`, `paused`) delivered to the background script. */
let lastSentBadgeKey: string | undefined;
let badgeInFlight = false;
let pendingForce = false;
let badgeGeneration = 0;
let badgeTimer: ReturnType<typeof setTimeout> | undefined;
let pageShowListener: ((event: PageTransitionEvent) => void) | undefined;

function clearBadgeTimer(): void {
  if (badgeTimer !== undefined) {
    clearTimeout(badgeTimer);
    badgeTimer = undefined;
  }
}

async function sendBadge(force = false): Promise<void> {
  clearBadgeTimer();
  const badge = latestBadge;
  if (!badge) {
    return;
  }
  if (badgeInFlight) {
    pendingForce = pendingForce || force;
    return;
  }
  const visualKey = badgeVisualKey(badge);
  // The toolbar button only reacts to `failed` (`!`) and `paused` (monochrome icon),
  // so skip redundant IPCs when only `count` changed to avoid waking the MV3 service worker.
  if (!force && lastSentBadgeKey === visualKey) {
    return;
  }
  const generation = badgeGeneration;
  badgeInFlight = true;
  let succeeded = false;
  try {
    // Chrome throws at once, rather than rejecting, once the extension has
    // been reloaded or updated under this page.
    await browser.runtime.sendMessage(badgeMessage(badge));
    succeeded = true;
    if (generation === badgeGeneration) {
      lastSentBadgeKey = visualKey;
    }
  } catch {
    // The background script is being updated or reloaded. The next change sends the badge again.
  } finally {
    if (generation === badgeGeneration) {
      badgeInFlight = false;
      const nextForce = pendingForce;
      pendingForce = false;
      const current = latestBadge;
      if (current) {
        const currentKey = badgeVisualKey(current);
        const shouldDrain =
          nextForce || (currentKey !== lastSentBadgeKey && (succeeded || currentKey !== visualKey));
        if (shouldDrain) {
          void sendBadge(nextForce);
        }
      }
    }
  }
}

/** Whether the background did what `message` asks. False when it can't be reached. */
async function askBackground(message: unknown): Promise<boolean> {
  try {
    const reply: unknown = await browser.runtime.sendMessage(message);
    return isRecord(reply) && reply.ok === true;
  } catch {
    return false;
  }
}

/** The browser extension builds. */
export const extensionPlatform: Platform = {
  store: extensionStore,
  build: buildName(import.meta.env.BROWSER),
  onOpenOptions(listener) {
    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (message) => {
      const parsed = parseOpenOptionsMessage(message);
      if (parsed.matched) {
        listener(parsed.section);
      }
    };
    return subscribeBrowserEvent(() => browser.runtime?.onMessage, onMessage);
  },
  onPopupStateRequest(handler) {
    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (
      message,
      _sender,
      sendResponse,
    ) => {
      if (message !== GET_POPUP_STATE) {
        return;
      }
      void handler().then(
        (state) => sendResponse(state),
        () => sendResponse(undefined),
      );
      return true;
    };
    return subscribeBrowserEvent(() => browser.runtime?.onMessage, onMessage);
  },
  onDiagnosticsRequest(handler) {
    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (
      message,
      _sender,
      sendResponse,
    ) => {
      const parsed = parseGetTabDiagnosticsMessage(message);
      if (!parsed.matched) {
        return;
      }
      void handler({
        includeAudit: parsed.includeAudit,
        detailedDocks: parsed.detailedDocks,
        includeEnvInfo: parsed.includeEnvInfo,
      }).then(
        (report) => sendResponse(report),
        () => sendResponse(null),
      );
      return true;
    };
    return subscribeBrowserEvent(() => browser.runtime?.onMessage, onMessage);
  },
  async getDiagnosticsEnv(siteId) {
    try {
      const reply: unknown = await browser.runtime.sendMessage(getDiagnosticsEnvMessage(siteId));
      return isDiagnosticsEnvInfo(reply) ? reply : { permissionState: 'unknown' };
    } catch {
      return { permissionState: 'unknown' };
    }
  },
  onThemePreview(listener) {
    const onConnect: Parameters<typeof browser.runtime.onConnect.addListener>[0] = (port) => {
      if (port.name !== THEME_PREVIEW_PORT) {
        return;
      }
      let previewActive = false;
      const clearPreview = (): void => {
        if (previewActive) {
          previewActive = false;
          listener(null);
        }
      };
      port.onMessage.addListener((message) => {
        const parsed = parseThemePreviewMessage(message);
        if (!parsed) {
          return;
        }
        if (parsed.type === 'preview') {
          previewActive = true;
          listener(parsed.document);
        } else {
          clearPreview();
        }
      });
      port.onDisconnect.addListener(clearPreview);
    };
    return subscribeBrowserEvent(() => browser.runtime?.onConnect, onConnect);
  },
  setBadge(badge) {
    if (!pageShowListener) {
      // A page restored from the browser's back and forward cache has lost its badge.
      pageShowListener = (event) => {
        if (event.persisted) {
          void sendBadge(true);
        }
      };
      globalThis.addEventListener('pageshow', pageShowListener);
    }
    latestBadge = badge;
    // Filtering a page of posts changes the count once for each post; skip arming
    // a no-op debounce timer when the toolbar-visible state is already delivered.
    if (badgeTimer === undefined && (badgeInFlight || lastSentBadgeKey !== badgeVisualKey(badge))) {
      badgeTimer = setTimeout(() => void sendBadge(), BADGE_DELAY_MS);
    }
  },
  stopBadge() {
    badgeGeneration += 1;
    latestBadge = undefined;
    lastSentBadgeKey = undefined;
    badgeInFlight = false;
    pendingForce = false;
    clearBadgeTimer();
    if (pageShowListener) {
      globalThis.removeEventListener('pageshow', pageShowListener);
      pageShowListener = undefined;
    }
  },
  isContextInvalidated() {
    if (!isExtensionContextAlive()) {
      return true;
    }
    return askBackground(PING_RUNTIME).then((ok) => !ok);
  },
  async fetchThemeUrl(url) {
    try {
      const reply: unknown = await browser.runtime.sendMessage(fetchThemeUrlMessage(url));
      if (isThemeUrlFetchResult(reply)) {
        return reply;
      }
      return { ok: false, error: 'Unexpected response while fetching theme URL.' };
    } catch {
      return {
        ok: false,
        error: 'Extension background is unavailable — reload the tab and retry.',
      };
    }
  },
  popOutOptions: (request) => askBackground(popOutOptionsMessage(request)),
  openSetupGuide: () => askBackground(OPEN_ONBOARDING),
  // Content scripts have no permissions API, so the background reads the grants.
  ...(RUNTIME_GRANT_SITES.length > 0 && {
    createSiteAccess: () =>
      createMessagedSiteAccess((message) =>
        Promise.resolve().then(() => browser.runtime.sendMessage(message)),
      ),
  }),
  // Chrome and Firefox register each site's `*-page-world.content.ts` with
  // `world: 'MAIN'` in the manifest. Safari uses dynamic `registerContentScripts`
  // at `document_start`, with this on-demand `executeScript` fallback for
  // cold-start or already-open tabs when `PageBridge` does not connect synchronously.
  installPageWorld: (siteId) =>
    import.meta.env.BROWSER === 'safari' ? requestSafariPageWorld(siteId) : Promise.resolve(),
};
