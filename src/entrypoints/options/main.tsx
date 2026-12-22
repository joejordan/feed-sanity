import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import type { SiteStatus } from '../../core/site-settings';
import type { Store } from '../../core/storage';
import type { DiagnosticsReportV2 } from '../../diagnostics/schema';
import type { PopInTarget } from '../../platform/pop-in';
import type { WindowedTab } from '../../platform/settings-window';
import type { SiteId } from '../../sites/manifest';
import type { StandaloneSiteSession } from '../../ui/options-dialog/standalone-site';
import { OPTIONS_TITLE } from '../../../project';
import { createLogger } from '../../core/log';
import { createNerdStatsClient } from '../../core/nerd-stats';
import { createSiteSettings, isSiteVisible } from '../../core/site-settings';
import {
  readSiteAccountsFromSnapshot,
  readStoredAccountId,
  resolveSiteAccountId,
  siteAccountStorageKey,
  siteStoragePrefix,
} from '../../core/site-storage';
import { watchStoreKey } from '../../core/storage';
import { createThemeLibrary } from '../../core/theming/library';
import { getTabDiagnosticsMessage, isDiagnosticsReportV2 } from '../../platform/diagnostics-ipc';
import { extensionPlatform } from '../../platform/extension';
import { extensionStore, subscribeBrowserEvent } from '../../platform/extension-store';
import { parseNavigateOptionsMessage } from '../../platform/messages';
import {
  findLiveSiteStoragePrefix,
  findPopInTab,
  isSiteTab,
  openDialogInTab,
} from '../../platform/pop-in';
import { readTabParam, showTab } from '../../platform/settings-window';
import { extensionPageSiteAccess } from '../../platform/site-access';
import {
  EXTENSION_THEME_TOKENS_CSS,
  injectDocumentStyle,
  toDocumentCss,
  triggerDocumentThemeTransition,
} from '../../ui/document-theme';
import { OptionsDialog } from '../../ui/options-dialog/options-dialog';
import optionsDialogCss from '../../ui/options-dialog/options-dialog.css?inline';
import {
  createStandaloneSiteSession,
  DEFAULT_STANDALONE_SITE_ID,
  isKnownSiteId,
} from '../../ui/options-dialog/standalone-site';
import { BrandMark, BrandWordmark, primitivesCss } from '../../ui/primitives';
import baseThemeCss from '../../ui/theme.css?inline';

const log = createLogger('options-page');
/** Host grants for sites that ask at runtime, or undefined when none do in this build. */
const siteAccess = extensionPageSiteAccess();

const STANDALONE_LOADING_CSS = `
.fs-options-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  width: 100%;
  height: 100%;
  background: var(--fs-dialog-bg);
  color: var(--fs-text);
}
.fs-options-loading-lockup {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.fs-options-loading-text {
  font-size: 13px;
  color: var(--fs-text-secondary);
}
`;

injectDocumentStyle(
  'fs-options-base-style',
  [
    toDocumentCss(baseThemeCss),
    EXTENSION_THEME_TOKENS_CSS,
    primitivesCss,
    optionsDialogCss,
    STANDALONE_LOADING_CSS,
  ].join('\n'),
);

interface InitialParams {
  readonly siteId: SiteId;
  readonly section?: string;
  /** The account to show for `siteId` when the settings were popped out of a tab. */
  readonly accountId?: string;
  /** The tab the settings were popped out of. */
  readonly tabId?: number;
}

function readInitialParams(): InitialParams {
  const { search } = globalThis.location;
  const params = new URLSearchParams(search);
  const requestedSite = params.get('site');
  const requestedSection = params.get('section') ?? undefined;
  const knownSite = isKnownSiteId(requestedSite);
  // The account belongs to the requested site, so it is dropped with an unknown one.
  const accountId = knownSite ? readStoredAccountId(params.get('account')) : undefined;
  const tabId = readTabParam(search);
  return {
    siteId: knownSite ? requestedSite : DEFAULT_STANDALONE_SITE_ID,
    ...(requestedSection ? { section: requestedSection } : {}),
    ...(accountId ? { accountId } : {}),
    ...(tabId === undefined ? {} : { tabId }),
  };
}

function mapSectionForSite(section: string | undefined, targetSiteId: SiteId): string | undefined {
  if (!section) {
    return undefined;
  }
  if (targetSiteId === 'gmail' && section === 'Filtering') {
    return 'Inbox Filtering';
  }
  if (targetSiteId !== 'gmail' && section === 'Inbox Filtering') {
    return 'Filtering';
  }
  return section;
}

function syncUrlParams(siteId: SiteId, section?: string): void {
  try {
    const url = new URL(globalThis.location.href);
    url.searchParams.set('site', siteId);
    if (section) {
      url.searchParams.set('section', section);
    } else {
      url.searchParams.delete('section');
    }
    globalThis.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore history API restrictions.
  }
}

/**
 * Wraps `base` with a complete one-shot `storage.local.get(null)` snapshot so
 * boot-time `createSiteSettings`, `createThemeLibrary`, and the initial site
 * session hydrate in a single storage IPC (including absent keys as `undefined`)
 * before clearing back to live storage reads.
 */
function createSnapshotStore(
  base: Store,
  snapshot: Readonly<Record<string, unknown>>,
): Store & { readonly clear: () => void } {
  let active: Readonly<Record<string, unknown>> | null = snapshot;
  const readKey = (key: string): Promise<unknown> =>
    active === null ? base.get(key) : Promise.resolve(active[key]);
  return {
    get: readKey,
    getMany(keys) {
      if (active !== null) {
        const current = active;
        return Promise.resolve(Object.fromEntries(keys.map((key) => [key, current[key]])));
      }
      return base.getMany
        ? base.getMany(keys)
        : Promise.all(keys.map(async (key) => [key, await base.get(key)] as const)).then(
            Object.fromEntries,
          );
    },
    set: (key, value) => base.set(key, value),
    onChange: (key, listener) => base.onChange(key, listener),
    clear() {
      active = null;
    },
  };
}

interface StorageBootstrap {
  readonly accounts: Readonly<Record<string, string>>;
  readonly allKeys: readonly string[];
  readonly snapshotStore: Store & { readonly clear: () => void };
}

async function loadStorageBootstrap(): Promise<StorageBootstrap> {
  try {
    const all = await browser.storage.local.get(null);
    return {
      accounts: readSiteAccountsFromSnapshot(all),
      allKeys: Object.keys(all),
      snapshotStore: createSnapshotStore(extensionStore, all),
    };
  } catch (error: unknown) {
    log.error('could not inspect storage keys for standalone settings', error);
    return {
      accounts: {},
      allKeys: [],
      snapshotStore: Object.assign(extensionStore, { clear: () => undefined }),
    };
  }
}

/** How long tab changes settle before looking again for a tab to pop back into. */
const POP_IN_RECHECK_MS = 400;

/**
 * The open tab these settings can pop back into, or undefined when none is open,
 * and a function that looks again at once. Also looks again when one of the site's
 * tabs finishes loading, or the chosen tab navigates or closes.
 */
function usePopInTab(
  target: PopInTarget | undefined,
  preferredTabId: number | undefined,
): readonly [WindowedTab | undefined, () => void] {
  const [tab, setTab] = useState<WindowedTab | undefined>(undefined);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const checkRef = useRef<(() => void) | undefined>(undefined);
  const siteId = target?.siteId;
  const storagePrefix = target?.storagePrefix;
  useEffect(() => {
    setTab(undefined);
    if (!siteId || !storagePrefix) {
      return;
    }
    let run = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = (): void => {
      const current = ++run;
      void findPopInTab(browser.tabs, { siteId, storagePrefix }, preferredTabId).then((found) => {
        if (current === run) {
          setTab((previous) =>
            previous?.id === found?.id && previous?.windowId === found?.windowId ? previous : found,
          );
        }
      });
    };
    const schedule = (): void => {
      clearTimeout(timer);
      timer = setTimeout(check, POP_IN_RECHECK_MS);
    };
    checkRef.current = check;
    check();
    const stops = [
      subscribeBrowserEvent(
        () => browser.tabs?.onUpdated,
        (tabId, change, updated) => {
          if (
            change.status === 'complete' &&
            (tabId === tabRef.current?.id || isSiteTab(updated, siteId))
          ) {
            schedule();
          }
        },
      ),
      subscribeBrowserEvent(
        () => browser.tabs?.onRemoved,
        (tabId) => {
          if (tabId === tabRef.current?.id) {
            schedule();
          }
        },
      ),
    ];
    return () => {
      run += 1;
      checkRef.current = undefined;
      clearTimeout(timer);
      for (const stop of stops) {
        stop();
      }
    };
  }, [siteId, storagePrefix, preferredTabId]);
  const recheck = useCallback(() => checkRef.current?.(), []);
  return [tab, recheck];
}

/**
 * Opens the in-page dialog on `section` in `tab`, brings the tab forward and closes
 * this window. Stays put, resolving false, if the tab no longer shows the same site
 * and account.
 */
async function popInto(tab: WindowedTab, target: PopInTarget, section?: string): Promise<boolean> {
  const own = browser.tabs.getCurrent().catch(() => undefined);
  if (!(await openDialogInTab(browser.tabs, tab, target, section))) {
    return false;
  }
  await showTab(tab).catch(() => undefined);
  const ownId = (await own)?.id;
  if (ownId === undefined) {
    globalThis.close();
    return true;
  }
  await browser.tabs.remove(ownId).catch(() => globalThis.close());
  return true;
}

function StandaloneOptionsApp() {
  const initial = useMemo(readInitialParams, []);
  const [selectedSiteId, setSelectedSiteId] = useState<SiteId>(initial.siteId);
  const [targetSection, setTargetSection] = useState<string | undefined>(initial.section);
  const [sites, setSites] = useState<SiteStatus[]>([]);
  const [experimentalUnlocked, setExperimentalUnlocked] = useState(false);
  const [session, setSession] = useState<StandaloneSiteSession | null>(null);
  const [bootstrap, setBootstrap] = useState<StorageBootstrap | null>(null);
  const [liveAccount, setLiveAccount] = useState<{
    readonly siteId: SiteId;
    readonly accountId: string;
  } | null>(null);
  const usedBootstrapSnapshotRef = useRef(false);

  const siteSettingsRef = useRef<ReturnType<typeof createSiteSettings> | null>(null);
  const themeLibraryRef = useRef<ReturnType<typeof createThemeLibrary> | null>(null);
  const nerdStatsRef = useRef<ReturnType<typeof createNerdStatsClient> | null>(null);
  const activeSessionRef = useRef<StandaloneSiteSession | null>(null);
  const sectionJumpRef = useRef<((section: string) => void) | undefined>(undefined);
  const currentSectionRef = useRef<string | undefined>(initial.section);
  const selectedSiteIdRef = useRef<SiteId>(selectedSiteId);
  selectedSiteIdRef.current = selectedSiteId;
  const popInTabRef = useRef<WindowedTab | undefined>(undefined);
  const recheckPopInTabRef = useRef<() => void>(() => undefined);

  // Dispose the currently committed session when the standalone page unmounts.
  useEffect(() => {
    return () => {
      activeSessionRef.current?.dispose();
      activeSessionRef.current = null;
    };
  }, []);

  // Read storage once on boot, then initialize shared clients against the snapshot.
  useEffect(() => {
    let alive = true;
    let stopSites: (() => void) | undefined;
    let siteSettings: ReturnType<typeof createSiteSettings> | undefined;
    let themeLibrary: ReturnType<typeof createThemeLibrary> | undefined;
    let nerdStats: ReturnType<typeof createNerdStatsClient> | undefined;

    void loadStorageBootstrap().then(async (loaded) => {
      if (!alive) {
        return;
      }
      siteSettings = createSiteSettings(loaded.snapshotStore);
      themeLibrary = createThemeLibrary(loaded.snapshotStore);
      nerdStats = createNerdStatsClient(loaded.snapshotStore);
      siteSettingsRef.current = siteSettings;
      themeLibraryRef.current = themeLibrary;
      nerdStatsRef.current = nerdStats;

      const syncSites = (): void => {
        if (!alive || !siteSettings) {
          return;
        }
        setSites(siteSettings.list());
        setExperimentalUnlocked(siteSettings.isExperimentalUnlocked());
      };
      stopSites = siteSettings.onChange(syncSites);
      await Promise.all([siteSettings.ready, themeLibrary.ready, nerdStats.load()]);
      if (!alive) {
        return;
      }
      syncSites();
      setBootstrap(loaded);
    });

    return () => {
      alive = false;
      stopSites?.();
      siteSettings?.dispose?.();
      themeLibrary?.dispose();
      nerdStats?.dispose();
      siteSettingsRef.current = null;
      themeLibraryRef.current = null;
      nerdStatsRef.current = null;
    };
  }, []);

  // Watch the active site's recorded account key so opening or enabling a logged-in
  // tab while Standalone Settings is open rebinds Settings to that account automatically.
  useEffect(() => {
    const pinnedToInitialAccount = selectedSiteId === initial.siteId && Boolean(initial.accountId);
    if (pinnedToInitialAccount) {
      return;
    }
    return watchStoreKey(extensionStore, siteAccountStorageKey(selectedSiteId), (newValue) => {
      const nextAccount = readStoredAccountId(newValue);
      if (!nextAccount) {
        return;
      }
      const nextPrefix = siteStoragePrefix(selectedSiteId, nextAccount);
      if (activeSessionRef.current?.storagePrefix !== nextPrefix) {
        setLiveAccount({ siteId: selectedSiteId, accountId: nextAccount });
      }
    });
  }, [selectedSiteId, initial]);

  // Load the selected site's options & panels whenever `selectedSiteId`, `bootstrap`,
  // or the site's recorded account changes. Keep the previously committed session alive
  // until the replacement is ready so `<OptionsDialog>` never renders against a disposed instance.
  useEffect(() => {
    const siteSettings = siteSettingsRef.current;
    const themeLibrary = themeLibraryRef.current;
    const nerdStats = nerdStatsRef.current;
    if (!bootstrap || !siteSettings || !themeLibrary || !nerdStats) {
      return;
    }
    let alive = true;
    let committed = false;
    let pendingUiThemeCss: string | undefined;
    let createdSession: StandaloneSiteSession | null = null;
    const syncedAccountId =
      liveAccount?.siteId === selectedSiteId ? liveAccount.accountId : undefined;

    const resolvePrefix = async (): Promise<string> => {
      if (selectedSiteId === initial.siteId && initial.accountId) {
        return siteStoragePrefix(selectedSiteId, initial.accountId);
      }
      if (syncedAccountId) {
        return siteStoragePrefix(selectedSiteId, syncedAccountId);
      }
      // Prefer an open live tab's exact storagePrefix so Standalone Settings always
      // writes/reads the same account bucket as the toolbar popup and popped-out menu.
      try {
        const livePrefix = await findLiveSiteStoragePrefix(
          browser.tabs,
          selectedSiteId,
          selectedSiteId === initial.siteId ? initial.tabId : undefined,
        );
        if (livePrefix) {
          return livePrefix;
        }
      } catch {
        // Tabs API unavailable or failed; fall back to storage lookup.
      }
      if (usedBootstrapSnapshotRef.current) {
        try {
          const fresh = await browser.storage.local.get(null);
          const accountId = resolveSiteAccountId(
            selectedSiteId,
            readSiteAccountsFromSnapshot(fresh),
            Object.keys(fresh),
          );
          return siteStoragePrefix(selectedSiteId, accountId);
        } catch {
          // Fall back to the initial boot snapshot below.
        }
      }
      const accountId = resolveSiteAccountId(selectedSiteId, bootstrap.accounts, bootstrap.allKeys);
      return siteStoragePrefix(selectedSiteId, accountId);
    };

    void resolvePrefix().then((storagePrefix) => {
      if (!alive) {
        return;
      }
      if (activeSessionRef.current?.storagePrefix === storagePrefix) {
        bootstrap.snapshotStore.clear();
        usedBootstrapSnapshotRef.current = true;
        return;
      }
      const storeForSession = usedBootstrapSnapshotRef.current
        ? extensionStore
        : bootstrap.snapshotStore;
      usedBootstrapSnapshotRef.current = true;
      const preferredTabId = selectedSiteId === initial.siteId ? initial.tabId : undefined;
      let resolvedLiveTabId: number | undefined = preferredTabId;
      const nextSession = createStandaloneSiteSession({
        siteId: selectedSiteId,
        storagePrefix,
        store: storeForSession,
        siteSettings,
        ...(siteAccess ? { siteAccess } : {}),
        themeLibrary,
        nerdStats,
        build: extensionPlatform.build,
        ...(extensionPlatform.getDiagnosticsEnv
          ? { loadDiagnosticsEnv: extensionPlatform.getDiagnosticsEnv }
          : {}),
        ...(browser.tabs?.sendMessage
          ? {
              loadLiveDiagnostics: async (opts) => {
                const tryTab = async (tabId: number): Promise<DiagnosticsReportV2 | null> => {
                  try {
                    const reply: unknown = await browser.tabs.sendMessage(
                      tabId,
                      getTabDiagnosticsMessage(opts),
                    );
                    return isDiagnosticsReportV2(reply) && reply.site.id === selectedSiteId
                      ? reply
                      : null;
                  } catch {
                    return null;
                  }
                };
                const cachedTabId =
                  resolvedLiveTabId ??
                  (activeSessionRef.current?.storagePrefix === storagePrefix
                    ? popInTabRef.current?.id
                    : undefined);
                if (cachedTabId !== undefined) {
                  const direct = await tryTab(cachedTabId);
                  if (direct) {
                    resolvedLiveTabId = cachedTabId;
                    return direct;
                  }
                  resolvedLiveTabId = undefined;
                  recheckPopInTabRef.current();
                }
                // Only probe candidate tabs on explicit Refresh/Export (never on periodic 2s polls).
                if (!opts?.detailedDocks) {
                  return null;
                }
                try {
                  const discovered = await findPopInTab(
                    browser.tabs,
                    { siteId: selectedSiteId, storagePrefix },
                    preferredTabId,
                  );
                  if (discovered?.id !== undefined) {
                    resolvedLiveTabId = discovered.id;
                    return await tryTab(discovered.id);
                  }
                } catch {
                  // Tabs API unavailable or permission absent.
                }
                return null;
              },
            }
          : {}),
        ...(extensionPlatform.fetchThemeUrl
          ? { fetchThemeUrl: extensionPlatform.fetchThemeUrl }
          : {}),
        onUiThemeCss: (css) => {
          if (!alive) {
            return;
          }
          if (committed) {
            triggerDocumentThemeTransition();
            injectDocumentStyle('fs-options-user-theme', toDocumentCss(css));
          } else {
            pendingUiThemeCss = css;
          }
        },
      });
      createdSession = nextSession;

      void nextSession.ready
        .then(() => {
          bootstrap.snapshotStore.clear();
          usedBootstrapSnapshotRef.current = true;
          if (!alive) {
            return;
          }
          const previous = activeSessionRef.current;
          committed = true;
          activeSessionRef.current = nextSession;
          previous?.dispose();
          if (pendingUiThemeCss !== undefined) {
            if (previous) {
              triggerDocumentThemeTransition();
            }
            injectDocumentStyle('fs-options-user-theme', toDocumentCss(pendingUiThemeCss));
          }
          injectDocumentStyle(
            'fs-options-panel-styles',
            nextSession.panels.map((panel) => panel.css ?? '').join('\n'),
          );
          document.title = `${nextSession.displayName} · ${OPTIONS_TITLE}`;
          setSession(nextSession);
        })
        .catch((error: unknown) => {
          bootstrap.snapshotStore.clear();
          usedBootstrapSnapshotRef.current = true;
          nextSession.dispose();
          log.error('could not load standalone site settings', error);
          if (
            alive &&
            activeSessionRef.current &&
            activeSessionRef.current.siteId !== selectedSiteId
          ) {
            const fallbackSiteId = activeSessionRef.current.siteId;
            setLiveAccount(null);
            setSelectedSiteId(fallbackSiteId);
            syncUrlParams(fallbackSiteId, currentSectionRef.current);
          }
        });
    });

    return () => {
      alive = false;
      if (!committed) {
        createdSession?.dispose();
      }
    };
  }, [selectedSiteId, bootstrap, initial, liveAccount]);

  const switchSite = useCallback((nextSiteId: string, requestedSection?: string) => {
    if (!isKnownSiteId(nextSiteId)) {
      return;
    }
    const mappedSection = mapSectionForSite(
      requestedSection ?? currentSectionRef.current,
      nextSiteId,
    );
    currentSectionRef.current = mappedSection;
    setLiveAccount(null);
    setTargetSection(mappedSection);
    setSelectedSiteId(nextSiteId);
    syncUrlParams(nextSiteId, mappedSection);
  }, []);

  // Allow the toolbar popup to navigate this already-open window to a site/section.
  useEffect(() => {
    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (
      message,
      sender,
      sendResponse,
    ) => {
      if (sender.id !== browser.runtime.id) {
        return;
      }
      const parsed = parseNavigateOptionsMessage(message);
      if (!parsed) {
        return;
      }
      const currentSiteId = selectedSiteIdRef.current;
      if (isKnownSiteId(parsed.siteId) && parsed.siteId !== currentSiteId) {
        switchSite(parsed.siteId, parsed.section);
      } else if (parsed.section) {
        const mapped = mapSectionForSite(parsed.section, currentSiteId);
        if (mapped) {
          currentSectionRef.current = mapped;
          setTargetSection(mapped);
          syncUrlParams(currentSiteId, mapped);
          if (activeSessionRef.current?.siteId === currentSiteId) {
            sectionJumpRef.current?.(mapped);
          }
        }
      }
      sendResponse({ ok: true });
    };
    browser.runtime.onMessage.addListener(onMessage);
    return () => browser.runtime.onMessage.removeListener(onMessage);
  }, [switchSite]);

  const handleSelectSite = useCallback(
    (nextSiteId: string) => switchSite(nextSiteId),
    [switchSite],
  );

  const handleSectionChange = useCallback(
    (nextSection: string) => {
      currentSectionRef.current = nextSection;
      syncUrlParams(selectedSiteId, nextSection);
    },
    [selectedSiteId],
  );

  const registerSectionJump = useCallback((jump: ((section: string) => void) | undefined) => {
    sectionJumpRef.current = jump;
  }, []);

  const sessionSiteId = session?.siteId;
  const handleToggleSite = useCallback(
    (enabled: boolean) => {
      const client = siteSettingsRef.current;
      if (!client || !sessionSiteId) {
        return;
      }
      // Turning on a site whose hosts are granted at runtime asks for them first,
      // during the click; `request` resolves at once, with no prompt, for a site
      // with install-time hosts or hosts already granted. A declined prompt
      // rejects, which puts the switch back.
      if (enabled && siteAccess?.request) {
        return siteAccess.request(sessionSiteId).then((granted) => {
          if (!granted) {
            throw new Error('site access was not granted');
          }
          return client.setEnabled(sessionSiteId, true).catch((error: unknown) => {
            log.error('could not toggle site state', error);
            throw error;
          });
        });
      }
      void client.setEnabled(sessionSiteId, enabled).catch((error: unknown) => {
        log.error('could not toggle site state', error);
      });
    },
    [sessionSiteId],
  );

  const handleSiteEnabledChange = useCallback(
    (listener: (enabled: boolean) => void) => {
      const client = siteSettingsRef.current;
      if (!client || !sessionSiteId) {
        return () => undefined;
      }
      return client.onChange(() => listener(client.isEnabled(sessionSiteId)));
    },
    [sessionSiteId],
  );

  const siteSwitcher = useMemo(() => {
    const available = sites.filter(
      (site) => experimentalUnlocked || isSiteVisible(site) || site.id === selectedSiteId,
    );
    const hasHiddenExperimental =
      !experimentalUnlocked &&
      sites.some((site) => site.experimental && !site.enabled && site.id !== selectedSiteId);
    return {
      sites: available,
      onSelectSite: handleSelectSite,
      hasHiddenExperimental,
    };
  }, [sites, experimentalUnlocked, selectedSiteId, handleSelectSite]);

  const [popInTab, recheckPopInTab] = usePopInTab(session ?? undefined, initial.tabId);
  popInTabRef.current = popInTab;
  recheckPopInTabRef.current = recheckPopInTab;
  // A tab that stopped matching gets replaced by another one, or the button goes away.
  const handlePopIn =
    popInTab && session
      ? (section?: string) =>
          void popInto(popInTab, session, section).then((moved) => {
            if (!moved) {
              recheckPopInTab();
            }
          })
      : undefined;

  const siteSettings = siteSettingsRef.current;
  if (!session || !siteSettings) {
    return (
      <div className="fs-options-loading" role="status">
        <span className="fs-options-loading-lockup" aria-hidden="true">
          <BrandMark size={28} />
          <BrandWordmark height={20} />
        </span>
        <span className="fs-options-loading-text">Loading settings…</span>
      </div>
    );
  }

  return (
    <OptionsDialog
      key={session.storagePrefix}
      standalone
      options={session.options}
      panels={session.panels}
      site={{ id: session.siteId, displayName: session.displayName }}
      siteEnabled={siteSettings.isEnabled(session.siteId)}
      onToggleSite={handleToggleSite}
      onSiteEnabledChange={handleSiteEnabledChange}
      siteSwitcher={siteSwitcher}
      {...(targetSection ? { initialSection: targetSection } : {})}
      onSectionChange={handleSectionChange}
      registerSectionJump={registerSectionJump}
      {...(extensionPlatform.openSetupGuide
        ? { onOpenSetupGuide: extensionPlatform.openSetupGuide }
        : {})}
      {...(handlePopIn ? { onPopIn: handlePopIn } : {})}
    />
  );
}

const rootEl = document.querySelector('#root');
if (rootEl) {
  createRoot(rootEl).render(<StandaloneOptionsApp />);
}
