// Whether the browser lets Feed Sanity run on a site. Sites marked
// `access: 'optional'` in `SITE_MANIFEST` ask for their hosts at runtime, so a
// site can be turned on in settings while the browser still blocks it. The
// extension implements this in `src/platform/site-access.ts`; the userscript has
// no runtime grants and passes no client, which means every site has access.

/** Host access for sites whose hosts are granted at runtime. */
export interface SiteAccessClient {
  /**
   * Ids of the sites that ask for their hosts at runtime and do not have them all.
   * Sites with install-time hosts are never listed, and nothing is listed before
   * the first read, so nothing warns before it knows. The set is replaced, never
   * changed in place, so it works as a `useSyncExternalStore` snapshot.
   */
  readonly missing: () => ReadonlySet<string>;
  /**
   * Asks the browser for `siteId`'s hosts and resolves whether they were granted;
   * a site with install-time hosts resolves `true` with no prompt. Browsers show
   * the prompt only during a user gesture, so call it from the click handler
   * itself, before any `await`. Absent in content scripts, which have no
   * permissions API.
   */
  readonly request?: (siteId: string) => Promise<boolean>;
  /** Opens the extension's settings page at Sites, where access can be granted. */
  readonly openSettings?: () => void;
  /** Reads the grants again. Content scripts cannot watch permission changes. */
  readonly refresh?: () => void;
  readonly onChange: (listener: () => void) => () => void;
}
