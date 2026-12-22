// Build constants defined in `wxt.config.ts` (`vite.define`), next to WXT's own
// `import.meta.env` fields in `.wxt/types/globals.d.ts`. Undefined under Vitest.
interface ImportMetaEnv {
  /** True when a site in `SITE_MANIFEST` is `access: 'optional'` for this browser. */
  readonly HAS_OPTIONAL_SITES?: boolean;
  /** Package version injected into the userscript build (`vite.userscript.config.ts`). */
  readonly FEED_SANITY_VERSION?: string;
}
