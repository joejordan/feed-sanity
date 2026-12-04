import { createRoot } from 'react-dom/client';
import type { ReactNode } from 'react';
import { OWN_ATTR } from '../core/surface';
import { colorSchemeOf, parseCssColor } from '../core/theming/color';
import { HOST_SCHEME_ATTRS } from '../core/theming/host-scheme';
import {
  attachTransitionStyle,
  canAnimateThemeTransition,
  THEME_TRANSITION_CLEANUP_MS,
  UI_THEME_TRANSITION_CSS,
} from '../core/theming/transition';
import theme from './theme.css?inline';

/** The tag of every host element, so they are easy to find in the page. */
export const HOST_TAG = 'feed-sanity-ui';

const BRAND_SCHEME_ATTR = 'data-fs-brand-scheme';
const ROOT_SCHEME_ATTRS = ['class', 'style', ...HOST_SCHEME_ATTRS];

/** Optional site-specific theme overrides (mapping host CSS vars onto `--fs-*`). */
let siteThemeCss = '';

/** Optional user-selected theme overrides applied on top of `siteThemeCss`. */
let userThemeCss = '';
/** Dedicated short-lived transition `<style>` nodes active only while switching user themes. */
const uiTransitionStyles = new Map<Document | ShadowRoot, HTMLStyleElement>();
let uiTransitionTimer: ReturnType<typeof setTimeout> | undefined;

interface MountedEntry {
  readonly host: HTMLElement;
  readonly extraCss: string;
}

/** Live style elements inside currently mounted shadow roots, updated reactively on theme changes. */
const mountedStyles = new Map<HTMLStyleElement, MountedEntry>();

/** Per-document scheme watchers active only while at least one shadow root is mounted in that document. */
const docWatchers = new Map<Document, () => void>();

interface PendingBrandSync {
  readonly cancel: () => void;
  /** True once `rAF` has run and we are only waiting for the post-paint macrotask. */
  inPostPaintGap: boolean;
}

/** Per-document coalesced post-paint brand-scheme sync handles. */
const pendingBrandSyncs = new Map<Document, PendingBrandSync>();

const buildShadowCss = (extraCss: string): string =>
  [theme, siteThemeCss, extraCss, userThemeCss].filter(Boolean).join('\n');

const clearUiTransitions = (): void => {
  if (uiTransitionTimer !== undefined) {
    clearTimeout(uiTransitionTimer);
    uiTransitionTimer = undefined;
  }
  for (const style of uiTransitionStyles.values()) {
    style.remove();
  }
  uiTransitionStyles.clear();
};

function detectShadowUiScheme(host: HTMLElement): 'dark' | 'light' | null {
  if (!host.isConnected) {
    return null;
  }
  try {
    const view = host.ownerDocument.defaultView ?? globalThis;
    const style = view.getComputedStyle(host);
    for (const token of ['--fs-background', '--fs-surface'] as const) {
      const parsed = parseCssColor(style.getPropertyValue(token));
      if (parsed && parsed.a >= 0.5) {
        return colorSchemeOf(parsed);
      }
    }
  } catch {
    // Ignore detached or non-styled test hosts.
  }
  return null;
}

function applyBrandScheme(host: HTMLElement, scheme: 'dark' | 'light' | null): void {
  if (scheme === null) {
    if (host.hasAttribute(BRAND_SCHEME_ATTR)) {
      host.removeAttribute(BRAND_SCHEME_ATTR);
    }
    return;
  }
  if (host.getAttribute(BRAND_SCHEME_ATTR) !== scheme) {
    host.setAttribute(BRAND_SCHEME_ATTR, scheme);
  }
}

function syncDocumentBrandSchemes(doc: Document): void {
  const touchedDocs = new Set<Document>();
  const connectedHosts: HTMLElement[] = [];
  for (const [style, entry] of mountedStyles) {
    if (!style.isConnected) {
      mountedStyles.delete(style);
      touchedDocs.add(entry.host.ownerDocument);
      continue;
    }
    if (entry.host.ownerDocument === doc) {
      connectedHosts.push(entry.host);
    }
  }
  if (connectedHosts.length === 0) {
    touchedDocs.add(doc);
  } else {
    // Batch reads separately from attribute writes to avoid interleaved style recalcs.
    const nextSchemes = connectedHosts.map((host) => [host, detectShadowUiScheme(host)] as const);
    for (const [host, scheme] of nextSchemes) {
      applyBrandScheme(host, scheme);
    }
  }
  for (const touched of touchedDocs) {
    releaseDocumentWatcher(touched);
  }
}

function cancelPendingBrandSync(doc: Document): void {
  const pending = pendingBrandSyncs.get(doc);
  if (pending) {
    pendingBrandSyncs.delete(doc);
    pending.cancel();
  }
}

/**
 * Schedules a coalesced post-paint read of `--fs-background` / `--fs-surface`
 * for all mounted shadow hosts in `doc`.
 *
 * Calling `getComputedStyle(host).getPropertyValue(...)` synchronously from an
 * isolated-world content script during initial load or DOM mutations forces
 * Blink to recalculate dirty host-page styles under the extension's world,
 * causing `cross-world-for-csp` preload mismatch warnings for page CSS images.
 * Waiting until `DOMContentLoaded` and reading in the macrotask after the
 * browser's own `rAF` -> Style/Layout/Paint cycle ensures styles are already
 * clean and page resources are fetched in the main world.
 */
function scheduleBrandSchemeSync(doc: Document): void {
  const existing = pendingBrandSyncs.get(doc);
  if (existing) {
    if (!existing.inPostPaintGap) {
      return;
    }
    // Styles were dirtied again after `rAF` fired; re-arm for the next paint.
    cancelPendingBrandSync(doc);
  }

  let rafId: number | undefined;
  let rafView: typeof globalThis | Window | undefined;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  let onDomReady: (() => void) | undefined;

  const entry: PendingBrandSync = {
    inPostPaintGap: false,
    cancel: () => {
      if (onDomReady) {
        doc.removeEventListener('DOMContentLoaded', onDomReady);
        onDomReady = undefined;
      }
      if (rafId !== undefined) {
        rafView?.cancelAnimationFrame?.(rafId);
        rafId = undefined;
        rafView = undefined;
      }
      if (timerId !== undefined) {
        clearTimeout(timerId);
        timerId = undefined;
      }
    },
  };

  const flush = (): void => {
    timerId = undefined;
    if (pendingBrandSyncs.get(doc) === entry) {
      pendingBrandSyncs.delete(doc);
    }
    syncDocumentBrandSchemes(doc);
  };

  const scheduleAfterPaint = (): void => {
    const view = doc.defaultView ?? globalThis;
    if (typeof view.requestAnimationFrame === 'function') {
      rafView = view;
      rafId = view.requestAnimationFrame(() => {
        rafId = undefined;
        rafView = undefined;
        entry.inPostPaintGap = true;
        timerId = setTimeout(flush, 0);
      });
    } else {
      timerId = setTimeout(flush, 0);
    }
  };

  pendingBrandSyncs.set(doc, entry);
  if (doc.readyState === 'loading') {
    onDomReady = (): void => {
      onDomReady = undefined;
      scheduleAfterPaint();
    };
    doc.addEventListener('DOMContentLoaded', onDomReady, { once: true });
  } else {
    scheduleAfterPaint();
  }
}

function ensureDocumentWatcher(doc: Document): void {
  if (docWatchers.has(doc)) {
    return;
  }
  const cleanups: Array<() => void> = [];
  const rootEl = doc.documentElement;
  if (rootEl && typeof MutationObserver === 'function') {
    const observer = new MutationObserver(() => scheduleBrandSchemeSync(doc));
    observer.observe(rootEl, { attributes: true, attributeFilter: ROOT_SCHEME_ATTRS });
    cleanups.push(() => observer.disconnect());
  }
  const view = doc.defaultView ?? globalThis;
  const media =
    typeof view.matchMedia === 'function' ? view.matchMedia('(prefers-color-scheme: dark)') : null;
  if (media && typeof media.addEventListener === 'function') {
    const onChange = (): void => scheduleBrandSchemeSync(doc);
    media.addEventListener('change', onChange);
    cleanups.push(() => media.removeEventListener('change', onChange));
  }
  docWatchers.set(doc, () => {
    for (const stop of cleanups) {
      stop();
    }
  });
}

function releaseDocumentWatcher(doc: Document): void {
  for (const entry of mountedStyles.values()) {
    if (entry.host.ownerDocument === doc) {
      return;
    }
  }
  cancelPendingBrandSync(doc);
  const stop = docWatchers.get(doc);
  if (stop) {
    docWatchers.delete(doc);
    stop();
  }
}

const refreshMountedStyles = (): void => {
  const touchedDocs = new Set<Document>();
  const activeDocs = new Set<Document>();
  for (const [style, entry] of mountedStyles) {
    if (!style.isConnected) {
      mountedStyles.delete(style);
      touchedDocs.add(entry.host.ownerDocument);
      continue;
    }
    style.textContent = buildShadowCss(entry.extraCss);
    activeDocs.add(entry.host.ownerDocument);
  }
  for (const doc of activeDocs) {
    scheduleBrandSchemeSync(doc);
  }
  for (const doc of touchedDocs) {
    releaseDocumentWatcher(doc);
  }
};

/** Registers the active site's CSS token layer injected into every shadow root. */
export function setSiteThemeCss(css: string): void {
  if (css === siteThemeCss) {
    return;
  }
  siteThemeCss = css;
  refreshMountedStyles();
}

/** Applies or clears user-selected theme overrides across all active and future shadow roots. */
export function setUserThemeCss(css: string, options?: { readonly animate?: boolean }): void {
  if (css === userThemeCss) {
    return;
  }
  const hasMountedUi = mountedStyles.size > 0;
  const firstDoc = hasMountedUi
    ? mountedStyles.values().next().value?.host.ownerDocument
    : undefined;
  userThemeCss = css;
  if (options?.animate !== false && hasMountedUi && canAnimateThemeTransition(firstDoc)) {
    for (const [style, entry] of mountedStyles) {
      const root = style.getRootNode();
      if (!(root instanceof ShadowRoot) || !entry.host.isConnected) {
        continue;
      }
      attachTransitionStyle(
        entry.host.ownerDocument,
        root,
        UI_THEME_TRANSITION_CSS,
        uiTransitionStyles,
      );
    }
    if (uiTransitionStyles.size > 0) {
      if (uiTransitionTimer !== undefined) {
        clearTimeout(uiTransitionTimer);
      }
      uiTransitionTimer = setTimeout(clearUiTransitions, THEME_TRANSITION_CLEANUP_MS);
    } else {
      clearUiTransitions();
    }
  } else {
    clearUiTransitions();
  }
  refreshMountedStyles();
}

/**
 * Keys typed into this project's inputs stop at the host element. Otherwise
 * they would reach Facebook's keyboard shortcuts, which listen on the
 * document.
 */
const KEY_EVENTS = ['keydown', 'keypress', 'keyup'] as const;

const stop = (event: Event): void => event.stopPropagation();

/** Keeps events of these types that start inside `host` from going further up the page. */
export function stopAtHost(host: HTMLElement, types: readonly string[]): void {
  for (const type of types) {
    host.addEventListener(type, stop);
  }
}

export interface MountOptions {
  /** The host element's ID. */
  id: string;
  /** Style sheet for inside the shadow root, added after the shared themes. */
  css?: string;
}

/**
 * Renders `ui` into a new shadow root on `host`, with the shared themes and
 * then `css`. Keys typed inside stop at the host. Returns a function that
 * unmounts the UI and leaves the host where it is.
 */
export function renderInShadow(host: HTMLElement, ui: ReactNode, css = ''): () => void {
  stopAtHost(host, KEY_EVENTS);
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = buildShadowCss(css);
  mountedStyles.set(style, { host, extraCss: css });
  const container = document.createElement('div');
  shadow.append(style, container);
  ensureDocumentWatcher(host.ownerDocument);
  scheduleBrandSchemeSync(host.ownerDocument);
  const root = createRoot(container);
  root.render(ui);
  return () => {
    mountedStyles.delete(style);
    const transitionEl = uiTransitionStyles.get(shadow);
    if (transitionEl) {
      transitionEl.remove();
      uiTransitionStyles.delete(shadow);
    }
    if (mountedStyles.size === 0) {
      clearUiTransitions();
    }
    releaseDocumentWatcher(host.ownerDocument);
    root.unmount();
  };
}

/**
 * Renders `ui` into a new shadow root at the end of the page body, where
 * host styles cannot reach it and its own styles stay inside. Returns a
 * function that unmounts it and removes the host element.
 *
 * The toolbar button and the userscript menu work while the page is still
 * loading, so before the body exists the host goes on the root element.
 */
export function mount(ui: ReactNode, { id, css = '' }: MountOptions): () => void {
  const host = document.createElement(HOST_TAG);
  host.id = id;
  host.setAttribute(OWN_ATTR, 'ui');
  (document.body ?? document.documentElement).append(host);
  const unmount = renderInShadow(host, ui, css);
  return () => {
    unmount();
    host.remove();
  };
}
