import { defineConfig } from 'wxt';
import { PREACT_ALIAS } from './preact-alias';
import {
  ACTIVE_ICON_PATHS,
  DESCRIPTION,
  FIREFOX_THEME_ICONS,
  FIREFOX_TOOLBAR_ICON,
  NAME,
  OPTIONS_TITLE,
} from './project';
import {
  WEBSITE_DETECTOR_SCRIPT,
  WEBSITE_DEV_MATCHES,
  websiteMatches,
} from './src/platform/website-presence';
import { splitSiteHostPermissions, withoutOptionalSiteScripts } from './src/sites/manifest';

const MANIFEST_ICONS = {
  ...ACTIVE_ICON_PATHS,
  48: 'icon/icon-48.png',
  96: 'icon/icon-96.png',
  128: 'icon/icon-128.png',
} as const;

const FIREFOX_ONLY_ASSETS = new Set<string>(
  FIREFOX_THEME_ICONS.flatMap((entry) => [entry.light, entry.dark]),
);

export default defineConfig({
  srcDir: 'src',
  // Every import is written out, so the linter and the type checker see
  // the same names as the bundler.
  imports: false,
  // Keep AMO's sources zip clean, reproducible, and free of local traces,
  // bug screenshots, marketing assets, or accidental signing keys.
  zip: {
    excludeSources: [
      'test-results/**',
      'playwright-report/**',
      'coverage/**',
      'web-ext-artifacts/**',
      'docs/bugs/**',
      'docs/assets/**',
      'store/assets/**',
      '**/*.crx',
      '**/*.p12',
      '**/*.p8',
      '**/*.pem',
      '**/*.xpi',
      '**/*.zip',
    ],
  },
  vite: ({ browser }) => ({
    resolve: { alias: PREACT_ALIAS },
    // Lets the background drop the optional-site registration code (see
    // `src/platform/optional-sites.ts`) from builds where no site is optional.
    define: {
      'import.meta.env.HAS_OPTIONAL_SITES': JSON.stringify(
        splitSiteHostPermissions(browser).optional.length > 0,
      ),
    },
  }),
  manifest: ({ browser, manifestVersion, mode }) => {
    const firefox = browser === 'firefox';
    const safari = browser === 'safari';
    const isDev = mode === 'development';
    // Optional sites' hosts (the experimental ones) are requested at runtime, when the
    // user turns the site on, so they stay out of the install warning, and adding one
    // in an update does not make Chrome disable the extension until users accept it.
    const hosts = splitSiteHostPermissions(browser);
    const requiredHosts = [...hosts.required, ...websiteMatches(isDev)];
    const toolbarAction = {
      default_title: OPTIONS_TITLE,
      default_icon: firefox ? FIREFOX_TOOLBAR_ICON : ACTIVE_ICON_PATHS,
      ...(firefox ? { theme_icons: FIREFOX_THEME_ICONS.map((entry) => ({ ...entry })) } : {}),
    };
    return {
      name: NAME,
      description: DESCRIPTION,
      permissions:
        manifestVersion === 2
          ? ['storage', 'scripting', ...requiredHosts]
          : ['storage', 'scripting'],
      ...(manifestVersion === 3 && { host_permissions: requiredHosts }),
      ...(hosts.optional.length > 0 &&
        (manifestVersion === 2
          ? { optional_permissions: hosts.optional }
          : { optional_host_permissions: hosts.optional })),
      icons: MANIFEST_ICONS,
      // Fallback toolbar title and icon; clicking opens `src/entrypoints/popup/index.html`.
      // Firefox MV2 reads `browser_action` and scales the small-cut SVG across arbitrary HiDPI factors.
      ...(manifestVersion === 2 ? { browser_action: toolbarAction } : { action: toolbarAction }),
      ...(firefox && {
        browser_specific_settings: {
          // Do not change this ID once the add-on is published: Firefox would
          // treat it as a different add-on and users would lose their settings.
          // Firefox stays on MV2 intentionally so content-script host matches apply
          // automatically on install (MV3 makes host permissions opt-in per site).
          gecko: {
            id: 'feed-sanity@feed-sanity.com',
            // Matches Firefox 140 ESR, which supports data_collection_permissions,
            // content_scripts[].world: "MAIN", popover="manual", @layer, and scrollbar-gutter.
            strict_min_version: '140.0',
            // The extension sends no data anywhere. Update this if that changes.
            data_collection_permissions: { required: ['none'] },
          },
          gecko_android: {
            strict_min_version: '142.0',
          },
        },
      }),
      ...(safari && {
        browser_specific_settings: {
          // `URL.canParse`, Popover API, and `scripting.registerContentScripts({ world: 'MAIN' })`.
          safari: {
            strict_min_version: '17.0',
          },
        },
      }),
    };
  },
  hooks: {
    'build:publicAssets'(wxt, files) {
      if (wxt.config.browser === 'firefox') {
        return;
      }
      for (let i = files.length - 1; i >= 0; i--) {
        const dest = files[i]?.relativeDest.replaceAll('\\', '/');
        if (dest && FIREFOX_ONLY_ASSETS.has(dest)) {
          files.splice(i, 1);
        }
      }
    },
    'build:manifestGenerated': (wxt, manifest) => {
      const optionalHosts = new Set(splitSiteHostPermissions(wxt.config.browser).optional);
      if (optionalHosts.size > 0) {
        // Keep optional sites out of install-time access: WXT lists every content
        // script in `content_scripts`, and in dev mode adds their matches to
        // `host_permissions`. The background registers them once granted.
        if (manifest.content_scripts) {
          manifest.content_scripts = withoutOptionalSiteScripts(manifest.content_scripts);
        }
        if (manifest.host_permissions) {
          manifest.host_permissions = manifest.host_permissions.filter(
            (host: string) => !optionalHosts.has(host),
          );
        }
      }
      // Firefox refuses to install an extension whose `exclude_matches` is an empty
      // list, which a site with nothing to exclude (Hacker News) would otherwise emit.
      manifest.content_scripts = manifest.content_scripts?.map(({ exclude_matches, ...script }) =>
        exclude_matches?.length ? { ...script, exclude_matches } : script,
      );
      if (wxt.config.mode === 'development' && manifest.content_scripts) {
        manifest.content_scripts = manifest.content_scripts.map((script) =>
          script.js?.includes(WEBSITE_DETECTOR_SCRIPT)
            ? {
                ...script,
                matches: [...new Set([...(script.matches ?? []), ...WEBSITE_DEV_MATCHES])],
              }
            : script,
        );
      }
      if (wxt.config.browser !== 'safari' || !manifest.content_scripts) {
        return;
      }
      // Safari does not support `exclude_globs` in manifest `content_scripts`;
      // Facebook's content and page-world scripts check `isExcludedByGlob` instead.
      manifest.content_scripts = manifest.content_scripts.map(
        ({ exclude_globs: _, ...script }) => script,
      );
    },
  },
});
