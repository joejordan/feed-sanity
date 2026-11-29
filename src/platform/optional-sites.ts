import type { AttachableScriptFile, AttachableSiteSpec } from './auto-attach';
import type { ContentScriptRegistry } from './content-script-registry';
import { runtimeGrantSites } from '../sites/manifest';
import { ATTACHABLE_SITES } from './auto-attach';
import { BUILD_BROWSER } from './build-target';
import { upsertContentScripts } from './content-script-registry';

/**
 * Sites marked `access: 'optional'` in `SITE_MANIFEST` for this build. Their content
 * scripts are not in the manifest (see `withoutOptionalSiteScripts`), so the
 * background registers them here once the user grants their hosts. Empty on Safari,
 * where optional sites ship as required (see `optionalAccessApplies`).
 */
export const OPTIONAL_SITES: readonly AttachableSiteSpec[] = /* @__PURE__ */ (() => {
  const optionalIds = new Set(runtimeGrantSites(BUILD_BROWSER).map((site) => site.id));
  return ATTACHABLE_SITES.filter((spec) => optionalIds.has(spec.siteId));
})();

export interface OptionalSiteRegisteredScript {
  id: string;
  matches: string[];
  excludeMatches: string[];
  js: [AttachableScriptFile];
  runAt: 'document_start';
  world?: 'MAIN';
  persistAcrossSessions: true;
}

export interface OptionalSitesApi {
  readonly permissions: {
    contains: (permissions: { origins: string[] }) => Promise<boolean>;
  };
  readonly scripting: ContentScriptRegistry<OptionalSiteRegisteredScript>;
}

const isolatedScriptId = (siteId: string): string => `feed-sanity-optional-${siteId}`;
const pageWorldScriptId = (siteId: string): string => `feed-sanity-optional-${siteId}-page-world`;

/**
 * Dynamic registrations matching what the manifest would declare for `site`,
 * limited to `grantedMatches`. Registered scripts take no `excludeGlobs`, so a
 * site that needs them must check `isExcludedByGlob` in its own `main()` (as
 * Facebook does).
 */
export function optionalSiteRegistrations(
  site: AttachableSiteSpec,
  grantedMatches: readonly string[],
): OptionalSiteRegisteredScript[] {
  if (grantedMatches.length === 0) {
    return [];
  }
  const base: Omit<OptionalSiteRegisteredScript, 'id' | 'js'> = {
    matches: [...grantedMatches],
    excludeMatches: [...site.excludeMatches],
    runAt: 'document_start',
    persistAcrossSessions: true,
  };
  const isolated: OptionalSiteRegisteredScript = {
    ...base,
    id: isolatedScriptId(site.siteId),
    js: [site.contentScript],
  };
  if (!site.pageWorldScript) {
    return [isolated];
  }
  return [
    isolated,
    { ...base, id: pageWorldScriptId(site.siteId), js: [site.pageWorldScript], world: 'MAIN' },
  ];
}

/** Asks per pattern so a partial grant (one of a site's hosts) still registers that host. */
async function grantedMatchesOf(
  permissions: OptionalSitesApi['permissions'],
  site: AttachableSiteSpec,
): Promise<string[]> {
  const granted = await Promise.all(
    site.matches.map((origin) => permissions.contains({ origins: [origin] }).catch(() => false)),
  );
  return site.matches.filter((_, index) => granted[index]);
}

async function syncOnce(
  api: OptionalSitesApi,
  sites: readonly AttachableSiteSpec[],
): Promise<void> {
  const ids = sites.flatMap((site) => [
    isolatedScriptId(site.siteId),
    pageWorldScriptId(site.siteId),
  ]);
  const [registrations, existing] = await Promise.all([
    Promise.all(
      sites.map(async (site) =>
        optionalSiteRegistrations(site, await grantedMatchesOf(api.permissions, site)),
      ),
    ),
    api.scripting.getRegisteredContentScripts({ ids }),
  ]);
  const desired = registrations.flat();
  const existingIds = new Set(existing.map((entry) => entry.id));
  const desiredIds = new Set(desired.map((script) => script.id));
  const stale = [...existingIds].filter((id) => !desiredIds.has(id));
  if (stale.length > 0 && api.scripting.unregisterContentScripts) {
    await api.scripting.unregisterContentScripts({ ids: stale });
  }
  if (desired.length > 0) {
    await upsertContentScripts(api.scripting, desired, existingIds);
  }
}

let queue: Promise<void> | undefined;

/**
 * Registers the content scripts of every optional site whose hosts are granted and
 * unregisters the rest. Call it on install, startup, and `permissions.onAdded` /
 * `onRemoved`; `attachExistingTabs` then covers tabs that were already open.
 *
 * Calls run one after another rather than coalescing, so a grant followed quickly
 * by a revoke always ends on the latest permission state. Resolves at once when no
 * site is optional.
 */
export function syncOptionalSiteScripts(
  api: OptionalSitesApi,
  sites: readonly AttachableSiteSpec[] = OPTIONAL_SITES,
): Promise<void> {
  if (sites.length === 0) {
    return Promise.resolve();
  }
  const run = (queue ?? Promise.resolve()).then(() => syncOnce(api, sites));
  queue = run.catch(() => undefined);
  return run;
}
