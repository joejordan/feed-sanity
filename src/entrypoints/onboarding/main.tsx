import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import type { CurrentMode, OnboardingStarterMode } from '../../core/onboarding';
import type { CurrentTheme } from '../../core/theming/current-theme';
import type { ThemeDocumentV1 } from '../../core/theming/document';
import { createLogger } from '../../core/log';
import { affectsCurrentMode, completeOnboarding, readCurrentMode } from '../../core/onboarding';
import { createSiteSettings } from '../../core/site-settings';
import {
  NO_CURRENT_THEME,
  readCurrentTheme,
  sameCurrentTheme,
} from '../../core/theming/current-theme';
import { createThemeLibrary } from '../../core/theming/library';
import { BUILD_BROWSER } from '../../platform/build-target';
import { extensionStore, subscribeBrowserEvent } from '../../platform/extension-store';
import { ensureExtendedOnboardingWindow, openSettingsWindow } from '../../platform/settings-window';
import { extensionPageSiteAccess } from '../../platform/site-access';
import {
  compileDocumentUiTheme,
  EXTENSION_THEME_TOKENS_CSS,
  injectDocumentStyle,
  toDocumentCss,
} from '../../ui/document-theme';
import onboardingCss from '../../ui/onboarding/onboarding.css?inline';
import { OnboardingApp } from '../../ui/onboarding/onboarding-app';
import quicksandUrl from '../../ui/onboarding/quicksand-variable.woff2?url';
import { SITE_QUICK_CONFIGS } from '../../ui/popup/starter-modes';
import { BrandMark, BrandWordmark, primitivesCss } from '../../ui/primitives';
import baseThemeCss from '../../ui/theme.css?inline';

const log = createLogger('onboarding-page');
const siteAccess = extensionPageSiteAccess();

/** The brand headline face, shipped unmodified (see `public/THIRD_PARTY_NOTICES.txt`). */
const HEADLINE_FONT_CSS = `
@font-face {
  font-family: "Quicksand";
  font-weight: 300 700;
  font-display: swap;
  src: url("${quicksandUrl}") format("woff2");
}
`;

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
    HEADLINE_FONT_CSS,
    primitivesCss,
    onboardingCss,
    LOADING_CSS,
  ].join('\n'),
);

// Fetches the headline font alongside the storage reads, before any heading needs it.
void document.fonts.load('700 1em Quicksand').catch(() => undefined);
// Grows the popup window to its full size whenever the monitor has room.
void ensureExtendedOnboardingWindow();

const preloadedSiteSettings = createSiteSettings(extensionStore);
const preloadedThemeLibrary = createThemeLibrary(extensionStore);

/** Dresses this page in `doc`, or in the default colors for `null`. */
function previewTheme(doc: ThemeDocumentV1 | null): void {
  injectDocumentStyle('fs-onboarding-user-theme', compileDocumentUiTheme(doc));
}

interface CurrentSetup {
  readonly theme: CurrentTheme;
  readonly mode: CurrentMode;
}

/** Waits for settings and themes to load, then reads the theme and mode the enabled sites use. */
async function loadCurrentSetup(): Promise<CurrentSetup> {
  await Promise.all([preloadedSiteSettings.ready, preloadedThemeLibrary.ready]);
  const siteIds = preloadedSiteSettings
    .list()
    .filter((site) => site.enabled)
    .map((site) => site.id);
  const [theme, mode] = await Promise.all([
    readCurrentTheme(extensionStore, siteIds, preloadedThemeLibrary.getGlobalTheme()).catch(
      (error: unknown) => {
        log.error('could not read the current theme', error);
        return NO_CURRENT_THEME;
      },
    ),
    readCurrentMode(extensionStore, siteIds, SITE_QUICK_CONFIGS).catch((error: unknown) => {
      log.error('could not read the current mode', error);
      return 'custom' as const;
    }),
  ]);
  return { theme, mode };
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
  const [current, setCurrent] = useState<CurrentSetup | null>(null);
  const committedRef = useRef(false);
  const closingRef = useRef(false);

  useEffect(() => {
    let alive = true;
    let latestRead = 0;
    let dressed = false;
    const refreshCurrentSetup = async (): Promise<void> => {
      latestRead++;
      const read = latestRead;
      const next = await loadCurrentSetup();
      if (!alive || read !== latestRead) {
        return;
      }
      if (!dressed) {
        // Ahead of the guide's first paint, so it never flashes the default colors.
        dressed = true;
        previewTheme(next.theme.kind === 'shared' ? next.theme.document : null);
      }
      setCurrent((prev) => ({
        mode: next.mode,
        theme: prev && sameCurrentTheme(prev.theme, next.theme) ? prev.theme : next.theme,
      }));
    };
    void refreshCurrentSetup();
    // Switching a site on or off changes which themes and modes count.
    const stopSites = preloadedSiteSettings.onChange(() => void refreshCurrentSetup());
    // Settings saved elsewhere while the guide is open must not be overwritten by the mode
    // it suggests for a new install.
    const stopStorage = subscribeBrowserEvent(
      () => browser.storage?.onChanged,
      (changes: Record<string, unknown>, area: string) => {
        if (area === 'local' && Object.keys(changes).some(affectsCurrentMode)) {
          void refreshCurrentSetup();
        }
      },
    );
    return () => {
      alive = false;
      stopSites();
      stopStorage();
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

  const handleCommitSetup = useCallback(async (mode: OnboardingStarterMode | null) => {
    await completeOnboarding(extensionStore, mode, SITE_QUICK_CONFIGS);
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
      : completeOnboarding(extensionStore, null, SITE_QUICK_CONFIGS).catch(() => undefined);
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

  if (!current) {
    return (
      <div className="ob-loading" role="status">
        <span className="ob-loading-lockup" aria-hidden="true">
          <BrandMark size={28} />
          <BrandWordmark height={20} />
        </span>
        <span className="ob-loading-text">Getting things ready…</span>
      </div>
    );
  }

  return (
    <OnboardingApp
      siteSettings={preloadedSiteSettings}
      themeLibrary={preloadedThemeLibrary}
      {...(siteAccess ? { siteAccess } : {})}
      browserTarget={BUILD_BROWSER}
      currentMode={current.mode}
      currentTheme={current.theme}
      onPreviewTheme={previewTheme}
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
