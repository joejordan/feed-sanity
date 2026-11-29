import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import type { PopupTabState } from '../../core/platform';
import type { ThemeDocumentV1 } from '../../core/theming/document';
import type { UnattachedSupportedTab } from '../../ui/popup/quick-popup';
import { createSiteSettings } from '../../core/site-settings';
import { isRecord } from '../../core/storage';
import { createThemeLibrary } from '../../core/theming/library';
import { matchAttachableSite, queryTabPopupState } from '../../platform/auto-attach';
import { extensionStore } from '../../platform/extension-store';
import {
  attachTabMessage,
  isAttachTabReply,
  isPopupTabState,
  navigateOptionsMessage,
  openOptionsMessage,
  THEME_PREVIEW_PORT,
  themePreviewMessage,
} from '../../platform/messages';
import {
  compileDocumentUiTheme,
  EXTENSION_THEME_TOKENS_CSS,
  injectDocumentStyle,
  toDocumentCss,
} from '../../ui/document-theme';
import { QuickPopup } from '../../ui/popup/quick-popup';
import quickPopupCss from '../../ui/popup/quick-popup.css?inline';
import { BrandMark, BrandWordmark, primitivesCss } from '../../ui/primitives';
import baseThemeCss from '../../ui/theme.css?inline';

injectDocumentStyle(
  'fs-popup-base-style',
  [toDocumentCss(baseThemeCss), EXTENSION_THEME_TOKENS_CSS, primitivesCss, quickPopupCss].join(
    '\n',
  ),
);

// Kick off storage reads and the active-tab lookup immediately at module load so
// they run in parallel with Preact's initial mount instead of sequentially afterward.
const preloadedSiteSettings = createSiteSettings(extensionStore);
const preloadedThemeLibrary = createThemeLibrary(extensionStore);
let initialActiveTabsPromise: Promise<
  Array<{ readonly id?: number | undefined; readonly url?: string | undefined }>
> | null = browser.tabs.query({ active: true, currentWindow: true }).catch(() => []);

const STANDALONE_WINDOW_WIDTH = 980;
const STANDALONE_WINDOW_HEIGHT = 720;
const POPUP_CACHE_KEY = 'feed-sanity/popup-cache-v1';
const POPUP_TAB_CACHE_TTL_MS = 10 * 60_000;
const CACHE_WRITE_COALESCE_MS = 5000;
const MAX_CACHED_TABS = 16;

interface CachedTabEntry {
  readonly state: PopupTabState;
  readonly themeCss: string;
  readonly updatedAt: number;
}

interface CachedSiteEntry {
  readonly storagePrefix: string;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly themeCss: string;
  readonly updatedAt: number;
}

interface PopupCacheStore {
  tabs: Record<string, CachedTabEntry>;
  sites: Record<string, CachedSiteEntry>;
}

let memoizedCache: PopupCacheStore | null = null;

function samePopupTabState(a: PopupTabState, b: PopupTabState): boolean {
  return (
    a.siteId === b.siteId &&
    a.displayName === b.displayName &&
    a.storagePrefix === b.storagePrefix &&
    a.enabled === b.enabled &&
    a.hiddenCount === b.hiddenCount
  );
}

function readPopupCache(): PopupCacheStore {
  if (memoizedCache) {
    return memoizedCache;
  }
  const empty: PopupCacheStore = { tabs: {}, sites: {} };
  try {
    const raw = globalThis.localStorage?.getItem(POPUP_CACHE_KEY);
    if (!raw) {
      memoizedCache = empty;
      return empty;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      memoizedCache = empty;
      return empty;
    }
    const tabs: Record<string, CachedTabEntry> = {};
    if (isRecord(parsed.tabs)) {
      for (const [key, entry] of Object.entries(parsed.tabs)) {
        if (
          isRecord(entry) &&
          isPopupTabState(entry.state) &&
          typeof entry.themeCss === 'string' &&
          typeof entry.updatedAt === 'number'
        ) {
          tabs[key] = {
            state: entry.state,
            themeCss: entry.themeCss,
            updatedAt: entry.updatedAt,
          };
        }
      }
    }
    const sites: Record<string, CachedSiteEntry> = {};
    if (isRecord(parsed.sites)) {
      for (const [key, entry] of Object.entries(parsed.sites)) {
        if (
          isRecord(entry) &&
          typeof entry.storagePrefix === 'string' &&
          typeof entry.displayName === 'string' &&
          typeof entry.enabled === 'boolean' &&
          typeof entry.themeCss === 'string' &&
          typeof entry.updatedAt === 'number'
        ) {
          sites[key] = {
            storagePrefix: entry.storagePrefix,
            displayName: entry.displayName,
            enabled: entry.enabled,
            themeCss: entry.themeCss,
            updatedAt: entry.updatedAt,
          };
        }
      }
    }
    memoizedCache = { tabs, sites };
    return memoizedCache;
  } catch {
    memoizedCache = empty;
    return empty;
  }
}

function writePopupCache(cache: PopupCacheStore): void {
  const tabEntries = Object.entries(cache.tabs);
  if (tabEntries.length > MAX_CACHED_TABS) {
    tabEntries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    cache.tabs = Object.fromEntries(tabEntries.slice(0, MAX_CACHED_TABS));
  }
  memoizedCache = cache;
  try {
    globalThis.localStorage?.setItem(POPUP_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota / disabled localStorage in restricted contexts.
  }
}

function resolveLatestCachedThemeCss(
  tabEntry: CachedTabEntry | undefined,
  siteEntry: CachedSiteEntry | undefined,
  siteId: string,
): string {
  const matchingTab = tabEntry?.state.siteId === siteId ? tabEntry : undefined;
  if (matchingTab && (!siteEntry || matchingTab.updatedAt >= siteEntry.updatedAt)) {
    return matchingTab.themeCss;
  }
  return siteEntry?.themeCss ?? matchingTab?.themeCss ?? '';
}

function saveCachedTabState(
  tabId: number,
  state: PopupTabState,
  themeCss?: string,
  options?: { readonly siteOnly?: boolean },
): void {
  const cache = readPopupCache();
  const key = String(tabId);
  const prevTab = cache.tabs[key];
  const prevSite = cache.sites[state.siteId];
  const nextCss = themeCss ?? resolveLatestCachedThemeCss(prevTab, prevSite, state.siteId);
  const now = Date.now();
  if (options?.siteOnly) {
    if (
      prevSite &&
      prevSite.storagePrefix === state.storagePrefix &&
      prevSite.displayName === state.displayName &&
      prevSite.enabled === state.enabled &&
      prevSite.themeCss === nextCss &&
      now - prevSite.updatedAt < CACHE_WRITE_COALESCE_MS
    ) {
      return;
    }
    cache.sites[state.siteId] = {
      storagePrefix: state.storagePrefix,
      displayName: state.displayName,
      enabled: state.enabled,
      themeCss: nextCss,
      updatedAt: now,
    };
    writePopupCache(cache);
    return;
  }
  if (
    prevTab &&
    samePopupTabState(prevTab.state, state) &&
    prevTab.themeCss === nextCss &&
    now - prevTab.updatedAt < CACHE_WRITE_COALESCE_MS
  ) {
    return;
  }
  cache.tabs[key] = { state, themeCss: nextCss, updatedAt: now };
  cache.sites[state.siteId] = {
    storagePrefix: state.storagePrefix,
    displayName: state.displayName,
    enabled: state.enabled,
    themeCss: nextCss,
    updatedAt: now,
  };
  writePopupCache(cache);
}

function evictCachedTabState(tabId: number): void {
  const cache = readPopupCache();
  const key = String(tabId);
  if (!Object.hasOwn(cache.tabs, key)) {
    return;
  }
  const { [key]: _removed, ...restTabs } = cache.tabs;
  cache.tabs = restTabs;
  writePopupCache(cache);
}

async function openStandaloneSettingsWindow(args: {
  readonly siteId?: string;
  readonly section?: string;
}): Promise<void> {
  const baseUrl = browser.runtime.getURL('/options.html');
  const url = new URL(baseUrl);
  if (args.siteId) {
    url.searchParams.set('site', args.siteId);
  }
  if (args.section) {
    url.searchParams.set('section', args.section);
  }
  const targetUrl = url.toString();

  // Focus and navigate an existing standalone Settings window if one is already open.
  try {
    const existingTabs = await browser.tabs.query({ url: `${baseUrl}*` });
    const existing = existingTabs.find((tab) => tab.id !== undefined);
    if (existing?.id !== undefined) {
      let navigated = false;
      try {
        const reply: unknown = await browser.tabs.sendMessage(
          existing.id,
          navigateOptionsMessage(args),
        );
        navigated = Boolean(reply);
      } catch {
        // Tab may still be loading; fall back to updating its URL directly.
      }
      const tabUpdate = browser.tabs.update(
        existing.id,
        navigated ? { active: true } : { url: targetUrl, active: true },
      );
      const windowUpdate =
        existing.windowId !== undefined && typeof browser.windows?.update === 'function'
          ? browser.windows.update(existing.windowId, { focused: true }).catch(() => undefined)
          : undefined;
      await Promise.all([tabUpdate, windowUpdate]);
      return;
    }
  } catch {
    // Fall through to creating a fresh window/tab.
  }

  if (typeof browser.windows?.create === 'function') {
    try {
      await browser.windows.create({
        url: targetUrl,
        type: 'popup',
        width: STANDALONE_WINDOW_WIDTH,
        height: STANDALONE_WINDOW_HEIGHT,
        focused: true,
      });
      return;
    } catch {
      // Mobile or restricted browser environments fall back to opening a tab.
    }
  }
  await browser.tabs.create({ url: targetUrl });
}

interface ActiveTabInfo {
  readonly tabId: number;
  readonly state: PopupTabState;
  readonly confirmed: boolean;
}

interface UnattachedTabInfo extends UnattachedSupportedTab {
  readonly tabId: number;
}

type TabConnectionResult =
  | { readonly kind: 'active'; readonly active: ActiveTabInfo }
  | { readonly kind: 'unattached'; readonly unattached: UnattachedTabInfo }
  | { readonly kind: 'unsupported' };

/** Upper bound on waiting for a live tab reply before falling back or using cached state. */
const POPUP_STATE_TIMEOUT_MS = 500;
/** Short probe timeout when `tab.url` is hidden (unsupported origin without host permission). */
const UNKNOWN_URL_PROBE_TIMEOUT_MS = 250;
/** Grace window before rendering cached site state while a busy tab is still answering. */
const OPTIMISTIC_FALLBACK_MS = 150;
/** Extended background reconciliation timeout after rendering optimistically on a busy tab. */
const BUSY_TAB_RECONCILE_TIMEOUT_MS = 2000;

function buildUnattachedInfo(
  tabId: number,
  matched: NonNullable<ReturnType<typeof matchAttachableSite>>,
): UnattachedTabInfo {
  return {
    tabId,
    siteId: matched.siteId,
    displayName: matched.displayName,
    origins: matched.matches,
  };
}

function PopupApp() {
  const [loaded, setLoaded] = useState(false);
  const [active, setActive] = useState<ActiveTabInfo | null>(null);
  const [unattached, setUnattached] = useState<UnattachedTabInfo | null>(null);
  const connectSeqRef = useRef(0);
  const connectAbortRef = useRef<AbortController | null>(null);
  const activeTabRef = useRef<ActiveTabInfo | null>(null);
  activeTabRef.current = active;
  const savedThemeCssRef = useRef('');
  const previewingRef = useRef(false);
  const previewPortRef = useRef<ReturnType<typeof browser.tabs.connect> | null>(null);

  const connectActiveTab = useCallback(async (): Promise<boolean> => {
    const seq = ++connectSeqRef.current;
    connectAbortRef.current?.abort();
    const controller = new AbortController();
    connectAbortRef.current = controller;
    const { signal } = controller;

    const tabsPromise =
      initialActiveTabsPromise ?? browser.tabs.query({ active: true, currentWindow: true });
    initialActiveTabsPromise = null;

    const applyOptimistic = (tabId: number, state: PopupTabState, themeCss: string): void => {
      if (signal.aborted || seq !== connectSeqRef.current) {
        return;
      }
      if (themeCss && !previewingRef.current && !savedThemeCssRef.current) {
        savedThemeCssRef.current = themeCss;
        injectDocumentStyle('fs-popup-user-theme', themeCss);
      }
      setActive({ tabId, state, confirmed: false });
      setUnattached(null);
      setLoaded(true);
    };

    const tryAttachTab = async (
      tabId: number,
      matched: NonNullable<ReturnType<typeof matchAttachableSite>>,
    ): Promise<TabConnectionResult> => {
      evictCachedTabState(tabId);
      try {
        const attachReply: unknown = await browser.runtime.sendMessage(
          attachTabMessage(tabId, { skipProbe: true }),
        );
        if (isAttachTabReply(attachReply) && attachReply.attached) {
          const retried = await queryTabPopupState(
            browser.tabs,
            tabId,
            POPUP_STATE_TIMEOUT_MS,
            signal,
          );
          if (retried.kind === 'ok') {
            saveCachedTabState(tabId, retried.state);
            return { kind: 'active', active: { tabId, state: retried.state, confirmed: true } };
          }
        }
      } catch {
        // Unsupported tab or background unavailable.
      }
      return { kind: 'unattached', unattached: buildUnattachedInfo(tabId, matched) };
    };

    const applyResult = (result: TabConnectionResult): boolean => {
      if (signal.aborted || seq !== connectSeqRef.current) {
        return false;
      }
      if (result.kind === 'active') {
        activeTabRef.current = result.active;
        setActive(result.active);
        setUnattached(null);
        setLoaded(true);
        return true;
      }
      if (result.kind === 'unattached') {
        evictCachedTabState(result.unattached.tabId);
      }
      activeTabRef.current = null;
      setActive(null);
      setUnattached(result.kind === 'unattached' ? result.unattached : null);
      savedThemeCssRef.current = '';
      previewingRef.current = false;
      injectDocumentStyle('fs-popup-user-theme', '');
      setLoaded(true);
      return false;
    };

    const resolveConnection = async (): Promise<TabConnectionResult> => {
      const activeTabs = await tabsPromise;
      const ownOrigin = browser.runtime.getURL('');
      let targetTab = activeTabs[0];
      // When `popup.html` is opened directly in a tab (e.g., dev inspection or E2E),
      // target the most recent non-extension tab in the same window instead of itself.
      if (targetTab?.url?.startsWith(ownOrigin)) {
        const windowTabs = await browser.tabs.query({ currentWindow: true });
        targetTab = windowTabs.find(
          (tab) => tab.id !== targetTab?.id && !tab.url?.startsWith(ownOrigin),
        );
      }
      if (!targetTab || targetTab.id === undefined) {
        return { kind: 'unsupported' };
      }
      const tabId = targetTab.id;
      const matched = matchAttachableSite(targetTab.url);
      if (!matched) {
        // Known unsupported URL: return immediately without messaging or waking the MV3 SW.
        if (targetTab.url !== undefined) {
          return { kind: 'unsupported' };
        }
        // Hidden URL (outside `host_permissions`): `background.ts` also sees `undefined`,
        // so run one short probe and never wake the service worker.
        const probe = await queryTabPopupState(
          browser.tabs,
          tabId,
          UNKNOWN_URL_PROBE_TIMEOUT_MS,
          signal,
        );
        return probe.kind === 'ok'
          ? { kind: 'active', active: { tabId, state: probe.state, confirmed: true } }
          : { kind: 'unsupported' };
      }

      const cache = readPopupCache();
      const cachedTab = cache.tabs[String(tabId)];
      const hasFreshTabCache =
        cachedTab !== undefined &&
        cachedTab.state.siteId === matched.siteId &&
        Date.now() - cachedTab.updatedAt < POPUP_TAB_CACHE_TTL_MS;
      const cachedSite = cache.sites[matched.siteId];
      let optimisticState: PopupTabState | null = null;

      if (hasFreshTabCache) {
        optimisticState = cachedTab.state;
        applyOptimistic(
          tabId,
          cachedTab.state,
          resolveLatestCachedThemeCss(cachedTab, cachedSite, matched.siteId),
        );
      }

      const queryPromise = queryTabPopupState(browser.tabs, tabId, POPUP_STATE_TIMEOUT_MS, signal);
      let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
      if (!optimisticState && cachedSite) {
        const siteState: PopupTabState = {
          siteId: matched.siteId,
          displayName: cachedSite.displayName,
          storagePrefix: cachedSite.storagePrefix,
          enabled: cachedSite.enabled,
          hiddenCount: 0,
        };
        fallbackTimer = setTimeout(() => {
          optimisticState = siteState;
          applyOptimistic(tabId, siteState, cachedSite.themeCss);
        }, OPTIMISTIC_FALLBACK_MS);
        signal.addEventListener('abort', () => clearTimeout(fallbackTimer), { once: true });
      }

      const probe = await queryPromise;
      if (fallbackTimer !== undefined) {
        clearTimeout(fallbackTimer);
      }

      if (probe.kind === 'ok') {
        saveCachedTabState(tabId, probe.state);
        return { kind: 'active', active: { tabId, state: probe.state, confirmed: true } };
      }

      if (probe.kind === 'timeout') {
        // A timeout means the tab is busy/throttled rather than unattached: avoid waking
        // the MV3 service worker to re-probe. Keep optimistic UI interactive and reconcile
        // once the busy tab answers.
        if (optimisticState) {
          void queryTabPopupState(browser.tabs, tabId, BUSY_TAB_RECONCILE_TIMEOUT_MS, signal).then(
            async (late) => {
              if (signal.aborted || seq !== connectSeqRef.current) {
                return;
              }
              if (late.kind === 'ok') {
                saveCachedTabState(tabId, late.state);
                const nextActive: ActiveTabInfo = { tabId, state: late.state, confirmed: true };
                activeTabRef.current = nextActive;
                setActive(nextActive);
              } else if (late.kind === 'unattached') {
                applyResult(await tryAttachTab(tabId, matched));
              }
            },
          );
          return { kind: 'active', active: { tabId, state: optimisticState, confirmed: false } };
        }
        return { kind: 'unattached', unattached: buildUnattachedInfo(tabId, matched) };
      }

      // `probe.kind === 'unattached'`: content script rejected immediately (e.g. tab predated
      // install/reload or permission just granted). Ask background to attach without re-probing.
      return tryAttachTab(tabId, matched);
    };

    let result: TabConnectionResult;
    try {
      result = await resolveConnection();
    } catch {
      result = { kind: 'unsupported' };
    }
    return applyResult(result);
  }, []);

  useEffect(() => {
    void connectActiveTab();
    return () => {
      connectSeqRef.current++;
      connectAbortRef.current?.abort();
      connectAbortRef.current = null;
    };
  }, [connectActiveTab]);

  useEffect(() => {
    const disconnectPreview = (): void => {
      const port = previewPortRef.current;
      previewPortRef.current = null;
      try {
        port?.disconnect();
      } catch {
        // Port already closed.
      }
    };
    const cleanupOnClose = (): void => {
      disconnectPreview();
      preloadedSiteSettings.dispose?.();
      preloadedThemeLibrary.dispose();
    };
    globalThis.addEventListener('pagehide', cleanupOnClose);
    return () => {
      globalThis.removeEventListener('pagehide', cleanupOnClose);
      disconnectPreview();
    };
  }, []);

  const handleThemeChange = useCallback(
    (doc: ThemeDocumentV1, meta?: { readonly committed?: boolean }) => {
      const css = compileDocumentUiTheme(doc);
      savedThemeCssRef.current = css;
      const currentTab = activeTabRef.current;
      if (currentTab) {
        saveCachedTabState(currentTab.tabId, currentTab.state, css, {
          siteOnly: !currentTab.confirmed,
        });
      }
      if (meta?.committed) {
        previewingRef.current = false;
      }
      if (!previewingRef.current) {
        injectDocumentStyle('fs-popup-user-theme', css);
      }
    },
    [],
  );

  const handlePreviewTheme = useCallback((doc: ThemeDocumentV1 | null) => {
    previewingRef.current = doc !== null;
    injectDocumentStyle(
      'fs-popup-user-theme',
      doc ? compileDocumentUiTheme(doc) : savedThemeCssRef.current,
    );
    const currentTab = activeTabRef.current;
    if (!currentTab) {
      return;
    }
    if (!doc && !previewPortRef.current) {
      return;
    }
    let port = previewPortRef.current;
    try {
      if (!port) {
        port = browser.tabs.connect(currentTab.tabId, { name: THEME_PREVIEW_PORT });
        previewPortRef.current = port;
        port.onDisconnect.addListener(() => {
          if (previewPortRef.current === port) {
            previewPortRef.current = null;
          }
        });
      }
      port.postMessage(themePreviewMessage(doc));
    } catch {
      if (previewPortRef.current === port) {
        previewPortRef.current = null;
      }
      try {
        port?.disconnect();
      } catch {
        // Port already disconnected.
      }
    }
  }, []);

  if (!loaded) {
    return (
      <div className="qp-loading" role="status">
        <span className="qp-brand-lockup" aria-hidden="true">
          <BrandMark size={26} />
          <BrandWordmark height={19} />
        </span>
        <span className="qp-loading-text">Connecting to tab…</span>
      </div>
    );
  }

  const canRequestPermissions = typeof browser.permissions?.request === 'function';
  const unattachedProps = unattached
    ? {
        ...(canRequestPermissions
          ? {
              onRequestAccess: async () => {
                try {
                  const granted = await browser.permissions.request({
                    origins: [...unattached.origins],
                  });
                  return granted ? await connectActiveTab() : false;
                } catch {
                  return false;
                }
              },
            }
          : {}),
        onRetryConnect: () => {
          void connectActiveTab();
        },
        onReloadTab: () => {
          void browser.tabs.reload(unattached.tabId).finally(() => globalThis.close());
        },
      }
    : {};

  return (
    <QuickPopup
      store={extensionStore}
      siteSettings={preloadedSiteSettings}
      themeLibrary={preloadedThemeLibrary}
      activeTab={active?.state ?? null}
      unattachedTab={unattached}
      {...unattachedProps}
      onThemeChange={handleThemeChange}
      {...(active ? { onPreviewTheme: handlePreviewTheme } : {})}
      onOpenSettings={(section) => {
        if (active) {
          void browser.tabs
            .sendMessage(active.tabId, openOptionsMessage(section))
            .catch(() => undefined)
            .finally(() => globalThis.close());
          return;
        }
        void openStandaloneSettingsWindow({
          ...(unattached ? { siteId: unattached.siteId } : {}),
          ...(section ? { section } : {}),
        })
          .catch(() => undefined)
          .finally(() => globalThis.close());
      }}
      onOpenSiteUrl={(url) => {
        void browser.tabs.create({ url }).finally(() => globalThis.close());
      }}
    />
  );
}

const rootEl = document.querySelector('#root');
if (rootEl) {
  createRoot(rootEl).render(<PopupApp />);
}
