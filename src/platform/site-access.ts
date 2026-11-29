import type { SiteAccessClient } from '../core/site-access';
import type { SiteManifestEntry } from '../sites/manifest';
import { Listeners } from '../core/listeners';
import { createLogger } from '../core/log';
import { isRecord } from '../core/storage';
import { runtimeGrantSites } from '../sites/manifest';
import { BUILD_BROWSER } from './build-target';

/** The part of a `SITE_MANIFEST` entry that runtime grants need. */
export type GrantSite = Pick<SiteManifestEntry, 'id' | 'matches'>;

/**
 * Sites whose hosts this build asks for at runtime (`access: 'optional'`). Empty in
 * Safari, where they ship as required hosts, and in the userscript, which has no
 * WXT target and no permissions to grant.
 */
export const RUNTIME_GRANT_SITES: readonly GrantSite[] = BUILD_BROWSER
  ? runtimeGrantSites(BUILD_BROWSER)
  : [];

interface PermissionsEvent {
  addListener: (listener: () => void) => void;
}

/** The `browser.permissions` surface used here. */
export interface SitePermissionsApi {
  contains: (permissions: { origins: string[] }) => Promise<boolean>;
  request?: (permissions: { origins: string[] }) => Promise<boolean>;
  onAdded?: PermissionsEvent;
  onRemoved?: PermissionsEvent;
}

/** Sent by a content script to read which runtime-grant sites lack their hosts. */
export const SITE_ACCESS_STATE = 'feed-sanity/site-access-state';
/** Sent by a content script to open the settings page at Sites, where hosts can be granted. */
export const OPEN_SITE_SETTINGS = 'feed-sanity/open-site-settings';

export interface SiteAccessReply {
  /** Ids of the runtime-grant sites whose hosts are not all granted. */
  readonly missing: string[];
}

/** The settings page path the in-page dialog opens to grant access. */
export const SITE_SETTINGS_PATH = '/options.html?section=Sites';

const log = createLogger('site-access');

/** Ids of the `sites` whose hosts are not all granted. A failed check counts as granted. */
export async function sitesMissingAccess(
  permissions: Pick<SitePermissionsApi, 'contains'>,
  sites: readonly GrantSite[] = RUNTIME_GRANT_SITES,
): Promise<string[]> {
  const granted = await Promise.all(
    sites.map((site) => permissions.contains({ origins: [...site.matches] }).catch(() => true)),
  );
  return sites.filter((_, index) => !granted[index]).map((site) => site.id);
}

interface ClientParts {
  readonly sites: readonly GrantSite[];
  readonly readMissing: () => Promise<readonly string[]>;
  readonly request?: (origins: string[]) => Promise<boolean>;
  readonly openSettings?: () => void;
}

function createSiteAccess(parts: ClientParts): SiteAccessClient & { readonly refresh: () => void } {
  const listeners = new Listeners(log);
  let missing: ReadonlySet<string> = new Set();
  let generation = 0;

  const update = (next: ReadonlySet<string>): void => {
    const changed = next.size !== missing.size || [...next].some((id) => !missing.has(id));
    missing = next;
    if (changed) {
      listeners.emit();
    }
  };

  const refresh = (): void => {
    const run = ++generation;
    void parts.readMissing().then(
      (next) => {
        if (run === generation) {
          update(new Set(next));
        }
      },
      (error: unknown) => log.error('could not read site access', error),
    );
  };

  const { request, openSettings } = parts;
  return {
    missing: () => missing,
    refresh,
    onChange: (listener) => listeners.add(listener),
    ...(request && {
      request(siteId) {
        const site = parts.sites.find((entry) => entry.id === siteId);
        if (!site) {
          return Promise.resolve(true);
        }
        // Called before any `await` so the prompt still has the click's user gesture.
        return request([...site.matches]).then(
          (granted) => {
            if (granted) {
              update(new Set([...missing].filter((id) => id !== siteId)));
              // Supersedes a read still in flight, which may predate the grant, with
              // a new one, so the other sites' state is not lost with it.
              refresh();
            }
            return granted;
          },
          (error: unknown) => {
            log.error('could not request site access', error);
            return false;
          },
        );
      },
    }),
    ...(openSettings && { openSettings }),
  };
}

/**
 * Site access for extension pages (settings page, toolbar popup) from
 * `browser.permissions`. Reads the grants at once and follows grants and revokes
 * made in the browser's own UI (chrome://extensions, about:addons).
 */
export function createPermissionsSiteAccess(
  permissions: SitePermissionsApi,
  sites: readonly GrantSite[] = RUNTIME_GRANT_SITES,
): SiteAccessClient {
  const { request } = permissions;
  const { refresh, ...client } = createSiteAccess({
    sites,
    readMissing: () => sitesMissingAccess(permissions, sites),
    ...(request && { request: (origins: string[]) => request.call(permissions, { origins }) }),
  });
  refresh();
  permissions.onAdded?.addListener(refresh);
  permissions.onRemoved?.addListener(refresh);
  return client;
}

/**
 * Site access for content scripts, which have no permissions API: the background
 * answers `SITE_ACCESS_STATE` and opens the settings page for `OPEN_SITE_SETTINGS`.
 * Content scripts cannot watch permission changes, so nothing is read until the
 * caller asks with `refresh`.
 */
export function createMessagedSiteAccess(
  sendMessage: (message: unknown) => Promise<unknown>,
  sites: readonly GrantSite[] = RUNTIME_GRANT_SITES,
): SiteAccessClient {
  return createSiteAccess({
    sites,
    readMissing: async () => parseSiteAccessReply(await sendMessage(SITE_ACCESS_STATE)) ?? [],
    openSettings: () => void sendMessage(OPEN_SITE_SETTINGS).catch(() => undefined),
  });
}

export function parseSiteAccessReply(value: unknown): string[] | undefined {
  if (!isRecord(value) || !Array.isArray(value.missing)) {
    return undefined;
  }
  return value.missing.filter((id): id is string => typeof id === 'string');
}

/**
 * Background `runtime.onMessage` listener for the content-script client above.
 * Answers only the extension's own scripts: web pages cannot message it.
 */
export function siteAccessListener(api: {
  readonly permissions: Pick<SitePermissionsApi, 'contains'>;
  readonly openSettings: () => Promise<unknown>;
  readonly sites?: readonly GrantSite[];
}): (
  message: unknown,
  sender: unknown,
  sendResponse: (reply: SiteAccessReply) => void,
) => true | undefined {
  return (message, _sender, sendResponse) => {
    if (message === SITE_ACCESS_STATE) {
      void sitesMissingAccess(api.permissions, api.sites).then(
        (missing) => sendResponse({ missing }),
        () => sendResponse({ missing: [] }),
      );
      return true;
    }
    if (message === OPEN_SITE_SETTINGS) {
      void api.openSettings().catch(() => undefined);
    }
  };
}

/** `browser.permissions` where it can prompt: extension pages, not content scripts or web pages. */
function pagePermissions(): SitePermissionsApi | undefined {
  // Only the extension's own pages can prompt. Content scripts have no permissions
  // API, and web pages (the userscript) have no extension at all.
  if (!/^(chrome|moz|safari-web)-extension:$/.test(globalThis.location?.protocol ?? '')) {
    return undefined;
  }
  const scope = globalThis as {
    browser?: { permissions?: SitePermissionsApi };
    chrome?: { permissions?: SitePermissionsApi };
  };
  const permissions = scope.browser?.permissions ?? scope.chrome?.permissions;
  return typeof permissions?.request === 'function' ? permissions : undefined;
}

let pageClient: SiteAccessClient | null | undefined;

/**
 * The shared site access client for this extension page, or `undefined` where no
 * site needs a runtime grant or the permissions API cannot prompt (content
 * scripts, the userscript).
 */
export function extensionPageSiteAccess(): SiteAccessClient | undefined {
  if (pageClient === undefined) {
    const permissions = RUNTIME_GRANT_SITES.length > 0 ? pagePermissions() : undefined;
    pageClient = permissions ? createPermissionsSiteAccess(permissions) : null;
  }
  return pageClient ?? undefined;
}
