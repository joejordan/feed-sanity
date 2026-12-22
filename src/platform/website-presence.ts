// Lightweight presence & action protocol between Feed Sanity and feed-sanity.com.
// Kept free of top-level DOM/browser-API references so build configs (`wxt.config.ts`,
// `vite.userscript.config.ts`) can import the host match patterns directly in Node.

/** Relative output path of the website-detector content script. */
export const WEBSITE_DETECTOR_SCRIPT = 'content-scripts/website-detector.js' as const;

/** Production website origins where Feed Sanity announces its installed status. */
export const WEBSITE_PROD_MATCHES: readonly string[] = [
  'https://feed-sanity.com/*',
  'https://www.feed-sanity.com/*',
];

/** Local development origins added only in WXT `development` builds, never in releases. */
export const WEBSITE_DEV_MATCHES: readonly string[] = ['http://localhost/*', 'http://127.0.0.1/*'];

export const WEBSITE_PROD_HOSTNAMES: ReadonlySet<string> = new Set([
  'feed-sanity.com',
  'www.feed-sanity.com',
]);

const WEBSITE_DEV_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1']);

/** Returns the website match patterns for the current build mode. */
export function websiteMatches(includeDev: boolean): string[] {
  return includeDev ? [...WEBSITE_PROD_MATCHES, ...WEBSITE_DEV_MATCHES] : [...WEBSITE_PROD_MATCHES];
}

/** True when `hostname` belongs to feed-sanity.com (or localhost when `allowDev` is true). */
export function isWebsiteHost(hostname: string, allowDev = false): boolean {
  const normalized = hostname.toLowerCase();
  if (WEBSITE_PROD_HOSTNAMES.has(normalized)) {
    return true;
  }
  return allowDev && WEBSITE_DEV_HOSTNAMES.has(normalized);
}

/** True when `url` belongs to feed-sanity.com (or localhost when `allowDev` is true). */
export function isWebsiteUrl(url: string | undefined, allowDev = false): boolean {
  if (!url) {
    return false;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') {
      return WEBSITE_PROD_HOSTNAMES.has(parsed.hostname.toLowerCase());
    }
    if (allowDev && parsed.protocol === 'http:') {
      return WEBSITE_DEV_HOSTNAMES.has(parsed.hostname.toLowerCase());
    }
    return false;
  } catch {
    return false;
  }
}

/** DOM attributes placed on `document.documentElement` (zero `window.*` globals). */
export const PRESENCE_INSTALLED_ATTR = 'data-feed-sanity-installed';
export const PRESENCE_RUNTIME_ATTR = 'data-feed-sanity-runtime';
export const PRESENCE_BROWSER_ATTR = 'data-feed-sanity-browser';
export const PRESENCE_ACTIONS_ATTR = 'data-feed-sanity-actions';

/**
 * CustomEvent names dispatched on `document`.
 * Events carry no `detail` object so Firefox Xray wrappers never throw when the
 * website handles them; the website reads `document.documentElement` attributes directly.
 */
export const PRESENCE_INSTALLED_EVENT = 'feed-sanity:installed';
export const WEBSITE_OPEN_SETTINGS_EVENT = 'feed-sanity:open-settings';
export const WEBSITE_OPEN_ONBOARDING_EVENT = 'feed-sanity:open-onboarding';

/** Runtime message types shared by lightweight content scripts and background. */
export const PING_RUNTIME = 'feed-sanity/ping';
export const OPEN_SETTINGS_PAGE = 'feed-sanity/open-settings-page';
export const OPEN_ONBOARDING = 'feed-sanity/open-onboarding';

export type PresenceRuntime = 'extension' | 'userscript';

export interface PresenceInfo {
  readonly version: string;
  readonly runtime: PresenceRuntime;
  readonly browser: string;
  readonly supportsActions: boolean;
}

export interface WebsiteActionHandlers {
  readonly onOpenSettings?: () => void;
  readonly onOpenOnboarding?: () => void;
}

/**
 * Stamps `document.documentElement` with read-only presence attributes, dispatches
 * `feed-sanity:installed`, and optionally wires website-to-extension action listeners.
 * Returns a cleanup callback that removes event listeners when torn down.
 */
export function announceFeedSanityPresence(
  doc: Document,
  info: PresenceInfo,
  handlers?: WebsiteActionHandlers,
): () => void {
  const root = doc.documentElement;
  if (root) {
    root.setAttribute(PRESENCE_INSTALLED_ATTR, info.version);
    root.setAttribute(PRESENCE_RUNTIME_ATTR, info.runtime);
    root.setAttribute(PRESENCE_BROWSER_ATTR, info.browser);
    if (info.supportsActions) {
      root.setAttribute(PRESENCE_ACTIONS_ATTR, 'true');
    } else {
      root.removeAttribute(PRESENCE_ACTIONS_ATTR);
    }
  }

  doc.dispatchEvent(new CustomEvent(PRESENCE_INSTALLED_EVENT));

  const cleanups: Array<() => void> = [];
  if (handlers?.onOpenSettings) {
    const onSettings = (): void => {
      handlers.onOpenSettings?.();
    };
    doc.addEventListener(WEBSITE_OPEN_SETTINGS_EVENT, onSettings);
    cleanups.push(() => doc.removeEventListener(WEBSITE_OPEN_SETTINGS_EVENT, onSettings));
  }
  if (handlers?.onOpenOnboarding) {
    const onOnboarding = (): void => {
      handlers.onOpenOnboarding?.();
    };
    doc.addEventListener(WEBSITE_OPEN_ONBOARDING_EVENT, onOnboarding);
    cleanups.push(() => doc.removeEventListener(WEBSITE_OPEN_ONBOARDING_EVENT, onOnboarding));
  }

  return () => {
    for (const stop of cleanups) {
      stop();
    }
  };
}
