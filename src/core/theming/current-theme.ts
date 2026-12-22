// Works out which theme the user's sites wear right now. Every site keeps its own copy
// of the theme, and a global theme only reaches a site once that site next loads.

import type { Store } from '../storage';
import type { ThemeDocumentV1 } from './document';
import type { GlobalThemeOverride } from './library';
import { readActiveSitePrefixes } from '../site-storage';
import { readStoreMany } from '../storage';
import { isSiteDefaultDocument, readThemeDocument } from './config';
import { analyzeThemeDocument } from './document';
import { pendingGlobalTheme, readGlobalThemeRevision, THEME_GLOBAL_REV_KEY } from './library';
import { THEME_DATA_KEY } from './types';

export type CurrentTheme =
  | { readonly kind: 'none' }
  /** Every site wears the same theme. */
  | { readonly kind: 'shared'; readonly document: ThemeDocumentV1 }
  /** Sites wear different themes, or only some have one. */
  | { readonly kind: 'mixed' };

export const NO_CURRENT_THEME: CurrentTheme = { kind: 'none' };

/** Whether `a` and `b` look the same, whatever their themes are called. */
export function sameCurrentTheme(a: CurrentTheme, b: CurrentTheme): boolean {
  if (a.kind === 'shared' && b.kind === 'shared') {
    return (
      analyzeThemeDocument(a.document).fingerprint === analyzeThemeDocument(b.document).fingerprint
    );
  }
  return a.kind === b.kind;
}

/** Reads the theme `siteIds` wear in `store`, counting a global theme they have yet to pick up. */
export async function readCurrentTheme(
  store: Store,
  siteIds: readonly string[],
  global: GlobalThemeOverride | undefined,
): Promise<CurrentTheme> {
  const prefixes = Object.values(await readActiveSitePrefixes(store, siteIds));
  const sites = prefixes.map((prefix) => ({
    themeKey: `${prefix}/${THEME_DATA_KEY}`,
    revisionKey: `${prefix}/${THEME_GLOBAL_REV_KEY}`,
  }));
  const rows = await readStoreMany(
    store,
    sites.flatMap((site) => [site.themeKey, site.revisionKey]),
  );
  const documents = sites.map(
    ({ themeKey, revisionKey }) =>
      pendingGlobalTheme(global, readGlobalThemeRevision(rows[revisionKey]))?.document ??
      readThemeDocument(rows[themeKey]),
  );

  const [first] = documents;
  if (!first || documents.every(isSiteDefaultDocument)) {
    return NO_CURRENT_THEME;
  }
  const { fingerprint } = analyzeThemeDocument(first);
  return documents.every((doc) => analyzeThemeDocument(doc).fingerprint === fingerprint)
    ? { kind: 'shared', document: first }
    : { kind: 'mixed' };
}
