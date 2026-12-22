import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import type { OnboardingStarterMode } from '../../core/onboarding';
import type { OptionValue } from '../../core/options';
import type { ThemeDocumentV1 } from '../../core/theming/document';
import type { OnboardingApplyChoice } from '../../ui/onboarding/onboarding-app';
import { createLogger } from '../../core/log';
import {
  buildOnboardingSiteDefaults,
  ONBOARDING_STATE_KEY,
  readOnboardingState,
  readOptionPatch,
  saveOnboardingState,
} from '../../core/onboarding';
import { createSiteSettings } from '../../core/site-settings';
import {
  readStoredAccountId,
  siteAccountStorageKey,
  siteStoragePrefix,
} from '../../core/site-storage';
import { createThemeLibrary } from '../../core/theming/library';
import { BUILD_BROWSER } from '../../platform/build-target';
import { extensionStore } from '../../platform/extension-store';
import { openSettingsWindow } from '../../platform/settings-window';
import { extensionPageSiteAccess } from '../../platform/site-access';
import {
  compileDocumentUiTheme,
  EXTENSION_THEME_TOKENS_CSS,
  injectDocumentStyle,
  toDocumentCss,
  triggerDocumentThemeTransition,
} from '../../ui/document-theme';
import onboardingCss from '../../ui/onboarding/onboarding.css?inline';
import { OnboardingApp } from '../../ui/onboarding/onboarding-app';
import { SITE_QUICK_CONFIGS } from '../../ui/popup/starter-modes';
import { BrandMark, BrandWordmark, primitivesCss } from '../../ui/primitives';
import baseThemeCss from '../../ui/theme.css?inline';

const log = createLogger('onboarding-page');
const siteAccess = extensionPageSiteAccess();

const LOADING_CSS = `
.ob-loading {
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
.ob-loading-lockup {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.ob-loading-text {
  font-size: 13px;
  color: var(--fs-text-secondary);
}
`;

injectDocumentStyle(
  'fs-onboarding-base-style',
  [
    toDocumentCss(baseThemeCss),
    EXTENSION_THEME_TOKENS_CSS,
    primitivesCss,
    onboardingCss,
    LOADING_CSS,
  ].join('\n'),
);

const preloadedSiteSettings = createSiteSettings(extensionStore);
const preloadedThemeLibrary = createThemeLibrary(extensionStore);

async function applyStarterModeToExistingAccounts(
  siteDefaults: Readonly<Record<string, Readonly<Record<string, OptionValue>>>>,
): Promise<void> {
  const siteIds = Object.keys(siteDefaults);
  if (siteIds.length === 0) {
    return;
  }
  try {
    const accountKeys = siteIds.map(siteAccountStorageKey);
    const accountRows = await browser.storage.local.get(accountKeys);
    const targets: Array<{
      readonly optionsKey: string;
      readonly patch: Readonly<Record<string, OptionValue>>;
    }> = [];
    const seenKeys = new Set<string>();
    const addTarget = (
      siteId: string,
      accountId: string,
      patch: Readonly<Record<string, OptionValue>>,
    ): void => {
      const optionsKey = `${siteStoragePrefix(siteId, accountId)}/options`;
      if (!seenKeys.has(optionsKey)) {
        seenKeys.add(optionsKey);
        targets.push({ optionsKey, patch });
      }
    };
    for (const siteId of siteIds) {
      const patch = siteDefaults[siteId];
      if (!patch) {
        continue;
      }
      // Always update the `'anonymous'` bucket (used by YouTube, Hacker News, logged-out
      // visits, and standalone Settings before first login) plus any recorded account.
      addTarget(siteId, 'anonymous', patch);
      const recordedAccount = readStoredAccountId(accountRows[siteAccountStorageKey(siteId)]);
      if (recordedAccount) {
        addTarget(siteId, recordedAccount, patch);
      }
    }
    if (targets.length === 0) {
      return;
    }
    const existingRows = await browser.storage.local.get(targets.map((t) => t.optionsKey));
    const updates: Record<string, Record<string, OptionValue>> = {};
    for (const { optionsKey, patch } of targets) {
      updates[optionsKey] = { ...(readOptionPatch(existingRows[optionsKey]) ?? {}), ...patch };
    }
    await browser.storage.local.set(updates);
  } catch (error: unknown) {
    log.error('could not apply starter mode to existing accounts', error);
  }
}

async function closeOwnWindow(): Promise<void> {
  try {
    const own = await browser.tabs.getCurrent();
    if (own?.id !== undefined) {
      await browser.tabs.remove(own.id);
      return;
    }
  } catch {
    // Fall back to window.close below.
  }
  globalThis.close();
}

function StandaloneOnboarding() {
  const [ready, setReady] = useState(false);
  const [initialMode, setInitialMode] = useState<OnboardingStarterMode>('clean');
  const committedRef = useRef(false);
  const closingRef = useRef(false);

  useEffect(() => {
    let alive = true;
    void Promise.all([
      preloadedSiteSettings.ready,
      preloadedThemeLibrary.ready,
      extensionStore.get(ONBOARDING_STATE_KEY).catch(() => undefined),
    ]).then(([, , rawOnboarding]) => {
      if (!alive) {
        return;
      }
      const state = readOnboardingState(rawOnboarding);
      if (state.starterMode) {
        setInitialMode(state.starterMode);
      }
      setReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const cleanup = (): void => {
      preloadedSiteSettings.dispose?.();
      preloadedThemeLibrary.dispose();
    };
    globalThis.addEventListener('pagehide', cleanup);
    return () => globalThis.removeEventListener('pagehide', cleanup);
  }, []);

  const handlePreviewTheme = useCallback((doc: ThemeDocumentV1 | null) => {
    triggerDocumentThemeTransition();
    injectDocumentStyle('fs-onboarding-user-theme', compileDocumentUiTheme(doc));
  }, []);

  const handleCommitSetup = useCallback(async (choice: OnboardingApplyChoice) => {
    const siteDefaults = buildOnboardingSiteDefaults(choice.starterMode, SITE_QUICK_CONFIGS);
    await Promise.all([
      saveOnboardingState(extensionStore, {
        completedAt: Date.now(),
        starterMode: choice.starterMode,
        siteDefaults,
      }),
      applyStarterModeToExistingAccounts(siteDefaults),
    ]);
    committedRef.current = true;
  }, []);

  const handleOpenUrl = useCallback((url: string) => {
    void browser.tabs.create({ url }).catch((error: unknown) => {
      log.error('could not open site url from onboarding', error);
    });
  }, []);

  const completeAndClose = useCallback((beforeClose?: () => Promise<void>) => {
    if (closingRef.current) {
      return;
    }
    closingRef.current = true;
    const markDone = committedRef.current
      ? Promise.resolve()
      : saveOnboardingState(extensionStore, { completedAt: Date.now() }).catch(() => undefined);
    void markDone
      .then(() => beforeClose?.())
      .catch((error: unknown) => {
        log.error('could not complete onboarding action before closing', error);
      })
      .finally(() => void closeOwnWindow());
  }, []);

  const handleOpenSettings = useCallback(() => {
    completeAndClose(() => openSettingsWindow({}));
  }, [completeAndClose]);

  const handleFinish = useCallback(() => {
    completeAndClose();
  }, [completeAndClose]);

  if (!ready) {
    return (
      <div className="ob-loading" role="status">
        <span className="ob-loading-lockup" aria-hidden="true">
          <BrandMark size={28} />
          <BrandWordmark height={20} />
        </span>
        <span className="ob-loading-text">Preparing setup…</span>
      </div>
    );
  }

  return (
    <OnboardingApp
      siteSettings={preloadedSiteSettings}
      themeLibrary={preloadedThemeLibrary}
      {...(siteAccess ? { siteAccess } : {})}
      browserTarget={BUILD_BROWSER}
      initialStarterMode={initialMode}
      onPreviewTheme={handlePreviewTheme}
      onCommitSetup={handleCommitSetup}
      onOpenUrl={handleOpenUrl}
      onOpenSettings={handleOpenSettings}
      onFinish={handleFinish}
    />
  );
}

const rootEl = document.querySelector('#root');
if (rootEl) {
  createRoot(rootEl).render(<StandaloneOnboarding />);
}
