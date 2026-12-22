import { OWN_ATTR } from '../surface';
import { THEME_LAYER_ORDER } from './types';

export const THEME_STYLE_ID = 'feed_sanity_user_theme';
export const LAYER_ORDER_STYLE_ID = 'feed_sanity_layer_order';
export const DARKREADER_LOCK_META_ID = 'feed_sanity_darkreader_lock';
export const DARKREADER_STYLE_SELECTOR = 'style.darkreader';

const EARLY_THEME_CACHE_PREFIX = '__fs_early_theme__:';
const MAX_EARLY_CACHE_CHARS = 128_000;

const earlyThemeKey = (cacheKey: string): string => `${EARLY_THEME_CACHE_PREFIX}${cacheKey}`;

/** Reads the cached host theme CSS for `cacheKey` from `sessionStorage` (empty string if unavailable). */
export function readEarlyThemeCss(cacheKey: string): string {
  try {
    return globalThis.sessionStorage?.getItem(earlyThemeKey(cacheKey)) ?? '';
  } catch {
    return '';
  }
}

/** Persists or clears the synchronous per-origin early theme CSS cache for `cacheKey`. */
export function writeEarlyThemeCss(cacheKey: string, css: string): void {
  try {
    const storage = globalThis.sessionStorage;
    if (!storage) {
      return;
    }
    const key = earlyThemeKey(cacheKey);
    if (css && css.length <= MAX_EARLY_CACHE_CHARS) {
      if (storage.getItem(key) !== css) {
        storage.setItem(key, css);
      }
    } else if (storage.getItem(key) !== null) {
      storage.removeItem(key);
    }
  } catch {
    // Ignore storage quota or sandboxed iframe restrictions.
  }
}

function findStyleById(root: Document | ShadowRoot, id: string): HTMLStyleElement | null {
  const existing = root.querySelector(`#${id}`);
  return existing && existing.localName === 'style' ? (existing as HTMLStyleElement) : null;
}

function createStyleElement(doc: Document, id: string, css: string): HTMLStyleElement {
  const style = doc.createElement('style');
  style.id = id;
  style.textContent = css;
  return style;
}

function findDarkReaderLockMeta(doc: Document): HTMLMetaElement | null {
  const existing = doc.querySelector(`#${DARKREADER_LOCK_META_ID}`);
  return existing && existing.localName === 'meta' ? (existing as HTMLMetaElement) : null;
}

/**
 * Ensures `<meta name="darkreader-lock">` is present in `doc` while a Feed Sanity
 * color palette is active so third-party Dark Reader never double-inverts Feed Sanity's
 * theme stylesheets or darkens accent CTAs/badges. Tagged with `OWN_ATTR` and removed
 * cleanly whenever the palette is cleared or disposed.
 */
export function ensureDarkReaderLockMeta(
  doc: Document = document,
  tracked?: HTMLMetaElement,
): HTMLMetaElement | null {
  const target = doc.head ?? doc.documentElement;
  if (!target) {
    return null;
  }
  const existing = tracked?.isConnected ? tracked : findDarkReaderLockMeta(doc);
  if (existing) {
    if (doc.head && existing.parentElement !== doc.head) {
      doc.head.append(existing);
    }
    return existing;
  }
  const meta = doc.createElement('meta');
  meta.id = DARKREADER_LOCK_META_ID;
  meta.name = 'darkreader-lock';
  meta.setAttribute(OWN_ATTR, '1');
  target.append(meta);
  return meta;
}

/** Removes Feed Sanity's `<meta name="darkreader-lock">` from `doc` without touching host meta tags. */
export function removeDarkReaderLockMeta(
  doc: Document = document,
  tracked?: HTMLMetaElement,
): void {
  const existing = tracked?.isConnected ? tracked : findDarkReaderLockMeta(doc);
  existing?.remove();
}

function findLayerAnchor(container: Element | ShadowRoot): {
  readonly firstHostStyle: Element | null;
  readonly ownLayerStyle: HTMLStyleElement | null;
  readonly ownBeforeFirstHost: boolean;
} {
  let firstHostStyle: Element | null = null;
  let ownLayerStyle: HTMLStyleElement | null = null;
  let ownBeforeFirstHost = false;
  for (const child of container.children) {
    const tag = child.localName;
    if (tag === 'style' && child.id === LAYER_ORDER_STYLE_ID) {
      ownLayerStyle = child as HTMLStyleElement;
      if (firstHostStyle) {
        break;
      }
      continue;
    }
    if (
      firstHostStyle ||
      (tag !== 'style' &&
        !(tag === 'link' && child.getAttribute('rel')?.toLowerCase() === 'stylesheet'))
    ) {
      continue;
    }
    if (child.id.startsWith('feed_sanity_')) {
      continue;
    }
    firstHostStyle = child;
    ownBeforeFirstHost = ownLayerStyle !== null;
    if (ownLayerStyle) {
      break;
    }
  }
  return { firstHostStyle, ownLayerStyle, ownBeforeFirstHost };
}

/**
 * Ensures a minimal `@layer` declaration anchor precedes host stylesheets so
 * Feed Sanity's cascade layers are always registered BEFORE any host `@layer`
 * (e.g. Tailwind v4 `@layer utilities`). Because `!important` layer precedence
 * runs earliest -> highest, this guarantees Feed Sanity `!important` theme rules
 * deterministically beat host `@layer` `!important` utilities regardless of when
 * external host stylesheets finish loading, while keeping `#feed_sanity_user_theme`
 * at the end of `<head>` for normal unlayered user CSS.
 *
 * Inserts directly before the first non-own `<style>` or `<link rel="stylesheet">`
 * child so `<meta charset>` / `<title>` stay untouched in `<head>` (avoiding no-op
 * StyleEngine invalidations when SPAs prepend meta tags) and `:first-child` stays
 * intact inside open `ShadowRoot`s.
 */
export function ensureLayerOrderStyle(
  root: Document | ShadowRoot = document,
  tracked?: HTMLStyleElement,
): HTMLStyleElement | null {
  const isDoc = root.nodeType === Node.DOCUMENT_NODE;
  let owner: Document;
  let existing: HTMLStyleElement | null;
  let place: (style: HTMLStyleElement) => void;

  if (isDoc) {
    const doc = root as Document;
    const target = doc.head ?? doc.documentElement;
    if (!target) {
      return null;
    }
    const { firstHostStyle, ownLayerStyle, ownBeforeFirstHost } = findLayerAnchor(target);
    owner = doc;
    existing = tracked?.isConnected
      ? tracked
      : (ownLayerStyle ?? findStyleById(doc, LAYER_ORDER_STYLE_ID));
    place = (style) => {
      if (firstHostStyle) {
        if (style === ownLayerStyle && ownBeforeFirstHost) {
          return;
        }
        firstHostStyle.before(style);
      } else if (style.parentNode !== target) {
        target.prepend(style);
      }
    };
  } else {
    const shadow = root as ShadowRoot;
    const { firstHostStyle, ownLayerStyle, ownBeforeFirstHost } = findLayerAnchor(shadow);
    existing = tracked?.isConnected ? tracked : ownLayerStyle;
    if (!firstHostStyle) {
      existing?.remove();
      return null;
    }
    owner = shadow.ownerDocument ?? document;
    place = (style) => {
      if (style === ownLayerStyle && ownBeforeFirstHost) {
        return;
      }
      firstHostStyle.before(style);
    };
  }

  if (existing) {
    if (existing.textContent !== THEME_LAYER_ORDER) {
      existing.textContent = THEME_LAYER_ORDER;
    }
    place(existing);
    return existing;
  }
  const style = createStyleElement(owner, LAYER_ORDER_STYLE_ID, THEME_LAYER_ORDER);
  place(style);
  return style;
}

/**
 * Synchronously injects the cached host theme CSS into `doc` before async
 * storage resolves, preventing first-paint FOUC. `ThemeController` reconciles
 * or removes `#feed_sanity_user_theme` once persisted settings load.
 */
export function applyEarlyThemeCss(
  cacheKey: string,
  doc: Document = document,
): HTMLStyleElement | null {
  const css = readEarlyThemeCss(cacheKey);
  if (!css) {
    return null;
  }
  ensureLayerOrderStyle(doc);
  if (css.includes('color-scheme:')) {
    ensureDarkReaderLockMeta(doc);
  }
  const existing = findStyleById(doc, THEME_STYLE_ID);
  if (existing) {
    if (existing.textContent !== css) {
      existing.textContent = css;
    }
    return existing;
  }
  const target = doc.head ?? doc.documentElement;
  if (!target) {
    return null;
  }
  const style = createStyleElement(doc, THEME_STYLE_ID, css);
  target.append(style);
  return style;
}

/** Removes any synchronously injected early theme `<style>` and lock `<meta>` from `doc`. */
export function clearEarlyThemeStyle(doc: Document = document): void {
  for (const id of [THEME_STYLE_ID, LAYER_ORDER_STYLE_ID]) {
    findStyleById(doc, id)?.remove();
  }
  removeDarkReaderLockMeta(doc);
}
