// Static site host registry shared by wxt.config.ts, vite.userscript.config.ts,
// auto-attach, Safari page-world registration, site settings, and the Sites
// options panel. Keep this file free of DOM or browser-API imports so Node build
// configs can import it directly.

import {
  EXCLUDE_GLOBS as FACEBOOK_EXCLUDE_GLOBS,
  EXCLUDE_MATCHES as FACEBOOK_EXCLUDE_MATCHES,
  MATCHES as FACEBOOK_MATCHES,
} from '../facebook/urls.ts';
import { GMAIL_EXCLUDE_MATCHES, GMAIL_MATCHES } from './gmail/urls.ts';
import { HACKERNEWS_EXCLUDE_MATCHES, HACKERNEWS_MATCHES } from './hackernews/urls.ts';
import { INSTAGRAM_EXCLUDE_MATCHES, INSTAGRAM_MATCHES } from './instagram/urls.ts';
import { REDDIT_EXCLUDE_MATCHES, REDDIT_MATCHES } from './reddit/urls.ts';
import { TRUTHSOCIAL_EXCLUDE_MATCHES, TRUTHSOCIAL_MATCHES } from './truthsocial/urls.ts';
import { X_EXCLUDE_MATCHES, X_MATCHES } from './x/urls.ts';
import { YOUTUBE_EXCLUDE_MATCHES, YOUTUBE_MATCHES } from './youtube/urls.ts';

export type SiteId =
  | 'facebook'
  | 'instagram'
  | 'x'
  | 'youtube'
  | 'gmail'
  | 'reddit'
  | 'hackernews'
  | 'truthsocial';
export type PageWorldSiteId = Exclude<SiteId, 'gmail' | 'hackernews' | 'truthsocial'>;

/**
 * How a site's hosts are granted.
 *
 * - `'required'` (default): hosts go in install-time `host_permissions` (MV3) or
 *   `permissions` (Firefox MV2) and the content scripts in manifest `content_scripts`.
 * - `'optional'`: hosts go in `optional_host_permissions` (MV3) or
 *   `optional_permissions` (Firefox MV2) and the content scripts are left out of the
 *   manifest. The background registers them with `scripting.registerContentScripts`
 *   once the user grants the hosts (see `src/platform/optional-sites.ts`), and the
 *   Sites panel asks for them when the user turns the site on (see
 *   `src/platform/site-access.ts`). Use it for experimental sites, which start
 *   paused, and for a site added after release: on Chrome, an update that adds
 *   required hosts disables the extension until every user accepts the new permission.
 *
 * Safari builds keep optional sites required (see `optionalAccessApplies`).
 */
export type SiteAccess = 'required' | 'optional';

interface SiteManifestBase {
  readonly displayName: string;
  readonly description: string;
  /** Defaults to `'required'`. */
  readonly access?: SiteAccess;
  /** Sites still in early development stay hidden behind the Sites experimental toggle and disabled by default. */
  readonly experimental?: boolean;
  readonly matches: readonly string[];
  readonly excludeMatches: readonly string[];
  readonly excludeGlobs: readonly string[];
}

export type SiteManifestEntry =
  | (SiteManifestBase & {
      readonly id: PageWorldSiteId;
      /** True when the site installs a companion MAIN-world `PageBridge` script. */
      readonly hasPageWorld: true;
    })
  | (SiteManifestBase & {
      readonly id: Exclude<SiteId, PageWorldSiteId>;
      readonly hasPageWorld?: false;
    });

export const SITE_MANIFEST: readonly SiteManifestEntry[] = [
  {
    id: 'facebook',
    displayName: 'Facebook',
    description:
      'Filters ads and suggested posts, locks your Home feed, stops surprise refreshes, and adds video controls and themes.',
    hasPageWorld: true,
    matches: FACEBOOK_MATCHES,
    excludeMatches: FACEBOOK_EXCLUDE_MATCHES,
    excludeGlobs: FACEBOOK_EXCLUDE_GLOBS,
  },
  {
    id: 'x',
    displayName: 'X (Twitter)',
    description:
      'Drops promoted posts before render, opens to Following, clears Grok and sidebar clutter, and adds custom video speeds and themes.',
    hasPageWorld: true,
    matches: X_MATCHES,
    excludeMatches: X_EXCLUDE_MATCHES,
    excludeGlobs: [],
  },
  {
    id: 'youtube',
    displayName: 'YouTube',
    description:
      'Filters feed ads, Mixes, and watched videos, hides Shorts and AI clutter, adds Watch player & Live Chat controls, and themes YouTube.',
    hasPageWorld: true,
    matches: YOUTUBE_MATCHES,
    excludeMatches: YOUTUBE_EXCLUDE_MATCHES,
    excludeGlobs: [],
  },
  {
    id: 'instagram',
    displayName: 'Instagram',
    description:
      'Hides sponsored and suggested posts, defaults to Following, trims sidebar clutter, and adds video saves and themes.',
    access: 'optional',
    experimental: true,
    hasPageWorld: true,
    matches: INSTAGRAM_MATCHES,
    excludeMatches: INSTAGRAM_EXCLUDE_MATCHES,
    excludeGlobs: [],
  },
  {
    id: 'reddit',
    displayName: 'Reddit',
    description:
      'Filters promoted and recommended posts, clears sidebars and app promos, and adds video controls and full theming.',
    access: 'optional',
    experimental: true,
    hasPageWorld: true,
    matches: REDDIT_MATCHES,
    excludeMatches: REDDIT_EXCLUDE_MATCHES,
    excludeGlobs: [],
  },
  {
    id: 'gmail',
    displayName: 'Gmail',
    description:
      'Blocks inbox ad rows, filters noisy threads, hides Gemini and workspace clutter, and themes Gmail including message frames.',
    access: 'optional',
    experimental: true,
    matches: GMAIL_MATCHES,
    excludeMatches: GMAIL_EXCLUDE_MATCHES,
    excludeGlobs: [],
  },
  {
    id: 'hackernews',
    displayName: 'Hacker News',
    description:
      'Filters stories by keyword, domain, author, points, comments, or age, collapses deep comment trees, trims clutter, and brings dark themes to HN.',
    access: 'optional',
    experimental: true,
    matches: HACKERNEWS_MATCHES,
    excludeMatches: HACKERNEWS_EXCLUDE_MATCHES,
    excludeGlobs: [],
  },
  {
    id: 'truthsocial',
    displayName: 'Truth Social',
    description:
      'Blocks ads, Truth+ promos, and distractions, filters image-only and emoji-spam posts and replies, adds video controls & saves, and themes Truth Social.',
    access: 'optional',
    experimental: true,
    matches: TRUTHSOCIAL_MATCHES,
    excludeMatches: TRUTHSOCIAL_EXCLUDE_MATCHES,
    excludeGlobs: [],
  },
];

export const SITE_DISPLAY_NAME_BY_ID: ReadonlyMap<string, string> = /* @__PURE__ */ new Map(
  SITE_MANIFEST.map((site) => [site.id, site.displayName]),
);

export const ALL_SITE_HOST_PERMISSIONS: string[] = /* @__PURE__ */ (() =>
  SITE_MANIFEST.flatMap((site) => [...site.matches]))();

/**
 * Whether `access: 'optional'` takes effect for a WXT target browser. Safari asks
 * the user for every site on its own and never disables an extension whose update
 * adds hosts, so its build keeps optional sites as required hosts with manifest
 * content scripts and the existing per-site grant flow.
 */
export const optionalAccessApplies = (browser: string): boolean => browser !== 'safari';

export function isOptionalSite(site: Pick<SiteManifestEntry, 'access'>): boolean {
  return site.access === 'optional';
}

/** Sites whose hosts a `browser` build requests at runtime instead of at install. */
export function runtimeGrantSites(
  browser: string,
  sites: readonly SiteManifestEntry[] = SITE_MANIFEST,
): SiteManifestEntry[] {
  return optionalAccessApplies(browser) ? sites.filter(isOptionalSite) : [];
}

export interface SiteHostPermissions {
  readonly required: string[];
  readonly optional: string[];
}

/** Splits site hosts into install-time and runtime-requested lists for `browser`. */
export function splitSiteHostPermissions(
  browser: string,
  sites: readonly SiteManifestEntry[] = SITE_MANIFEST,
): SiteHostPermissions {
  const optionalApplies = optionalAccessApplies(browser);
  const required: string[] = [];
  const optional: string[] = [];
  for (const site of sites) {
    (optionalApplies && isOptionalSite(site) ? optional : required).push(...site.matches);
  }
  return { required, optional };
}

/** Where WXT writes a site's isolated-world content script (`src/entrypoints/<id>.content.ts`). */
export const siteContentScriptFile = <Id extends string>(siteId: Id): `content-scripts/${Id}.js` =>
  `content-scripts/${siteId}.js`;

/** Where WXT writes a site's MAIN-world script (`<id>-page-world.content.ts`), outside Safari. */
export const sitePageWorldScriptFile = <Id extends string>(
  siteId: Id,
): `content-scripts/${Id}-page-world.js` => `content-scripts/${siteId}-page-world.js`;

const siteContentScriptFiles = (siteId: string): readonly string[] => [
  siteContentScriptFile(siteId),
  sitePageWorldScriptFile(siteId),
];

interface ManifestContentScript {
  js?: string[] | undefined;
}

/**
 * Drops optional sites' scripts from generated manifest `content_scripts`, which
 * would otherwise make their hosts install-time permissions. WXT's own
 * `registration: 'runtime'` is not used for this because it adds the script's
 * `matches` to `host_permissions`, and because it would have to be repeated in
 * every entrypoint instead of read from `SITE_MANIFEST`.
 */
export function withoutOptionalSiteScripts<T extends ManifestContentScript>(
  contentScripts: readonly T[],
  sites: readonly SiteManifestEntry[] = SITE_MANIFEST,
): T[] {
  const optionalFiles = new Set(
    sites.filter(isOptionalSite).flatMap((site) => siteContentScriptFiles(site.id)),
  );
  return contentScripts.flatMap((script) => {
    const js = script.js?.filter((file) => !optionalFiles.has(file));
    if (!js || js.length === script.js?.length) {
      return [script];
    }
    // An entry left with no scripts still lists its `matches`, so drop it whole.
    return js.length > 0 ? [{ ...script, js }] : [];
  });
}

// Userscript @match lists include optional sites: userscript managers show and
// apply new @match patterns on update themselves, with no install-time disable.
export const ALL_USERSCRIPT_MATCHES: string[] = /* @__PURE__ */ (() => [
  ...ALL_SITE_HOST_PERMISSIONS,
])();

export const ALL_USERSCRIPT_EXCLUDES: string[] = /* @__PURE__ */ (() =>
  SITE_MANIFEST.flatMap((site) => [...site.excludeMatches, ...site.excludeGlobs]))();
