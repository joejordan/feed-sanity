import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { SiteAccessClient } from '../../core/site-access';
import type { SiteStatus } from '../../core/site-settings';
import type { ThemeDocumentV1 } from '../../core/theming/document';
import type { GlobalThemeOverride } from '../../core/theming/library';
import type { DragHandleProps } from '../primitives';
import type { AnalyzedSavedTheme } from './popup-theme-card';
import { NAME, WEBSITE_URL } from '../../../project';
import { isSiteVisible } from '../../core/site-settings';
import { analyzeThemeDocument } from '../../core/theming/document';
import { extensionPageSiteAccess } from '../../platform/site-access';
import { APP_STORE_BUILD, SUPPORT_LINK_URL } from '../../platform/store-policy';
import {
  Badge,
  BrandMark,
  BrandWordmark,
  getSiteMark,
  SettingCard,
  Switch,
  UiIcon,
} from '../primitives';
import { useSiteGrants } from '../use-site-grants';
import { SavedThemesStrip } from './popup-theme-card';
import { SITE_QUICK_CONFIGS } from './starter-modes';

export interface UnattachedSupportedTab {
  readonly siteId: string;
  readonly displayName: string;
  readonly origins: readonly string[];
}

export interface PopupBrandBarProps {
  readonly asHeading?: boolean;
  readonly dragAttrs?: DragHandleProps & {
    readonly 'data-draggable': 'true';
    readonly title: string;
  };
  readonly showGrip?: boolean;
  readonly headerActions: ReactNode;
  readonly onOpenWebsite: () => void;
  readonly onSupport?: () => void;
}

export function PopupBrandBar({
  asHeading = false,
  dragAttrs,
  showGrip = false,
  headerActions,
  onOpenWebsite,
  onSupport,
}: PopupBrandBarProps) {
  const wordmark = <BrandWordmark height={17} {...(asHeading ? { label: NAME } : {})} />;
  const brandButton = (
    <button
      type="button"
      className="qp-brand-link"
      title={`Visit ${WEBSITE_URL.replace(/^https?:\/\//, '')}`}
      aria-label={`Visit ${NAME} website`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onOpenWebsite}
    >
      <BrandMark size={22} />
      {wordmark}
    </button>
  );
  return (
    <div className="qp-brand-bar" {...dragAttrs}>
      <div className="qp-brand-lockup">
        {showGrip && (
          <span className="qp-grip" aria-hidden="true">
            <UiIcon name="grip" size={12} />
          </span>
        )}
        {/* The button's aria-label would otherwise become the heading's name. */}
        {asHeading ? (
          <h1 className="qp-title" aria-label={NAME}>
            {brandButton}
          </h1>
        ) : (
          brandButton
        )}
      </div>
      <div className="qp-brand-actions">
        {/* No support link in the App Store build (see APP_STORE_BUILD). */}
        {!APP_STORE_BUILD && onSupport && (
          <button
            type="button"
            className="qp-support-btn"
            title={`Keep ${NAME} Alive`}
            onClick={onSupport}
          >
            <span className="qp-btn-label">{`Keep ${NAME} Alive`}</span>
          </button>
        )}
        {headerActions}
      </div>
    </div>
  );
}

export interface PopupFooterProps {
  readonly settingsLabel: string;
  readonly settingsSection?: string;
  readonly onOpenSettings: (section?: string) => void;
}

export function PopupFooter({ settingsLabel, settingsSection, onOpenSettings }: PopupFooterProps) {
  return (
    <footer className="qp-footer">
      <button
        type="button"
        className="qp-btn qp-btn-ghost"
        aria-label="Theme Studio"
        title="Theme Studio"
        onClick={() => onOpenSettings('Appearance')}
      >
        <UiIcon name="sparkles" size={13} />
        <span className="qp-btn-label">Studio</span>
      </button>
      <button
        type="button"
        className="qp-btn qp-btn-ghost qp-btn-icon-only"
        aria-label="Stats for Nerds"
        title="Stats for Nerds"
        onClick={() => onOpenSettings('Stats for Nerds')}
      >
        <UiIcon name="barChart" size={14} />
      </button>
      <button
        type="button"
        className="qp-btn primary qp-btn-grow"
        title={settingsLabel}
        // No argument at all when there is no section, as callers and tests expect.
        onClick={() =>
          settingsSection === undefined ? onOpenSettings() : onOpenSettings(settingsSection)
        }
      >
        <span className="qp-btn-label">{settingsLabel}</span>
        <span className="qp-btn-arrow" aria-hidden="true">
          →
        </span>
      </button>
    </footer>
  );
}

interface UnsupportedTabViewProps {
  readonly sites: readonly SiteStatus[];
  readonly experimentalUnlocked: boolean;
  readonly unattachedTab?: UnattachedSupportedTab | null;
  readonly onRequestAccess?: () => Promise<boolean>;
  readonly onRetryConnect?: () => void;
  readonly onReloadTab?: () => void;
  readonly savedThemes: readonly AnalyzedSavedTheme[];
  readonly globalTheme: GlobalThemeOverride | undefined;
  readonly headerActions: ReactNode;
  readonly toastEl: ReactNode;
  readonly onSetSiteEnabled: (siteId: string, enabled: boolean) => void;
  readonly onApplyAllSites: (doc: ThemeDocumentV1) => void;
  readonly onOpenSettings: (section?: string) => void;
  readonly onOpenSiteUrl: (url: string) => void;
  /**
   * Host grants for sites that ask at runtime. Defaults to the extension page's
   * client; `null` turns grants off (the userscript has none to ask for).
   */
  readonly siteAccess?: SiteAccessClient | null;
}

// The popup's stylesheet has no rule for a note under a site row.
const SITE_NOTE_STYLE = { padding: '0 12px 9px' } as const;

export function UnsupportedTabView({
  sites,
  experimentalUnlocked,
  unattachedTab,
  onRequestAccess,
  onRetryConnect,
  onReloadTab,
  savedThemes,
  globalTheme,
  headerActions,
  toastEl,
  onSetSiteEnabled,
  onApplyAllSites,
  onOpenSettings,
  onOpenSiteUrl,
  siteAccess = extensionPageSiteAccess(),
}: UnsupportedTabViewProps) {
  const siteIdPrefix = useId();
  const [showExperimental, setShowExperimental] = useState(false);
  const [requestingAccess, setRequestingAccess] = useState(false);
  const grants = useSiteGrants(siteAccess ?? undefined);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // Keep experimental rows visible for the rest of the current popup session if
  // they were enabled when opened so toggling one off doesn't drop focus or trap undo.
  const seenEnabledRef = useRef<Set<string> | null>(null);
  seenEnabledRef.current ??= new Set();
  const seenEnabled = seenEnabledRef.current;
  for (const site of sites) {
    if (site.experimental && site.enabled) {
      seenEnabled.add(site.id);
    }
  }
  const betaExpanded = experimentalUnlocked && showExperimental;
  const canToggleBeta =
    experimentalUnlocked &&
    sites.some((site) => site.experimental && !isSiteVisible(site) && !seenEnabled.has(site.id));
  const visibleSites = sites.filter(
    (site) => betaExpanded || isSiteVisible(site) || seenEnabled.has(site.id),
  );

  const globalThemeFingerprint = useMemo(
    () =>
      savedThemes.length > 0 && globalTheme
        ? analyzeThemeDocument(globalTheme.document).fingerprint
        : '',
    [savedThemes.length, globalTheme],
  );

  const setSiteEnabled = (siteId: string, enabled: boolean): void => {
    // Ask during the click, then turn the site on at once: the browser's prompt can
    // close the popup, and the choice should not be lost with it. A declined prompt
    // turns the site back off while the popup is still open.
    const grant = enabled ? grants.request(siteId) : undefined;
    if (!grant) {
      grants.clearDeclined();
    }
    onSetSiteEnabled(siteId, enabled);
    void grant?.then((granted) => {
      if (!granted) {
        onSetSiteEnabled(siteId, false);
      }
    });
  };

  const siteNote = (site: SiteStatus): ReactNode => {
    // A site granted since, perhaps in the browser's own UI, needs no note.
    if (!grants.missing.has(site.id)) {
      return null;
    }
    if (grants.declined === site.id) {
      return (
        <p className="qp-permission-hint" role="status" style={SITE_NOTE_STYLE}>
          Access to {site.displayName} was not granted
          {site.enabled ? '.' : ', so it stays off.'}
        </p>
      );
    }
    if (!site.enabled) {
      return null;
    }
    return (
      <p className="qp-permission-hint" role="status" style={SITE_NOTE_STYLE}>
        {NAME} needs access to {site.displayName} to run there.{' '}
        {siteAccess?.request && (
          <button
            type="button"
            className="qp-open-link"
            aria-label={`Grant access to ${site.displayName}`}
            disabled={grants.granting === site.id}
            onClick={() => void grants.request(site.id)}
          >
            {grants.granting === site.id ? 'Requesting…' : 'Grant access'}
          </button>
        )}
      </p>
    );
  };

  const handleRequestAccess = (): void => {
    if (!onRequestAccess || requestingAccess) {
      return;
    }
    setRequestingAccess(true);
    void onRequestAccess()
      .catch(() => undefined)
      .finally(() => {
        if (aliveRef.current) {
          setRequestingAccess(false);
        }
      });
  };

  const supportUrl = SUPPORT_LINK_URL;
  return (
    <div className="qp-root" role="region" aria-label={`${NAME} quick controls`}>
      <header className="qp-unsupported-header">
        <PopupBrandBar
          asHeading
          headerActions={headerActions}
          onOpenWebsite={() => onOpenSiteUrl(WEBSITE_URL)}
          {...(supportUrl ? { onSupport: () => onOpenSiteUrl(supportUrl) } : {})}
        />
        <div className="qp-unsupported-bar">
          <span className="qp-status">
            {unattachedTab
              ? `Permission needed on ${unattachedTab.displayName}`
              : 'Not active on this page'}
          </span>
        </div>
      </header>

      <div className="qp-body">
        {unattachedTab && (
          <SettingCard title={`Connect ${unattachedTab.displayName}`}>
            <div className="qp-permission-card" role="status">
              <p className="qp-permission-copy">
                {NAME} doesn&apos;t have access to {unattachedTab.displayName} on this tab yet.
                Grant site access or reload the tab to connect.
              </p>
              <div className="qp-permission-actions">
                {onRequestAccess && (
                  <button
                    type="button"
                    className="qp-btn primary"
                    disabled={requestingAccess}
                    onClick={handleRequestAccess}
                  >
                    {requestingAccess ? 'Requesting…' : 'Grant access'}
                  </button>
                )}
                {onRetryConnect && (
                  <button type="button" className="qp-btn" onClick={onRetryConnect}>
                    Retry
                  </button>
                )}
                {onReloadTab && (
                  <button type="button" className="qp-btn" onClick={onReloadTab}>
                    Reload tab
                  </button>
                )}
                <button
                  type="button"
                  className="qp-btn"
                  onClick={() => onOpenSettings('Diagnostics')}
                >
                  Diagnostics
                </button>
              </div>
              <p className="qp-permission-hint">
                In Safari, you can also enable access in Safari → Settings → Extensions.
              </p>
            </div>
          </SettingCard>
        )}

        <SettingCard
          title="Supported sites"
          action={
            canToggleBeta ? (
              <button
                type="button"
                className="qp-presets-btn"
                aria-expanded={betaExpanded}
                onClick={() => setShowExperimental((open) => !open)}
              >
                {betaExpanded ? 'Hide beta' : 'Show beta'}
              </button>
            ) : undefined
          }
        >
          {visibleSites.map((site) => {
            const cfg = SITE_QUICK_CONFIGS[site.id];
            const switchId = `${siteIdPrefix}-${site.id}`;
            return (
              <div key={site.id}>
                <div className="qp-site-row">
                  <div className="qp-site-left">
                    <span className="qp-site-badge" aria-hidden="true">
                      {getSiteMark(site.id, site.displayName)}
                    </span>
                    <label className="qp-site-name" htmlFor={switchId}>
                      {site.displayName}
                    </label>
                    {site.experimental && <Badge tone="warning">Beta</Badge>}
                  </div>
                  <div className="qp-site-controls">
                    <Switch
                      id={switchId}
                      checked={site.enabled}
                      disabled={grants.granting === site.id}
                      ariaLabel={`Enable ${NAME} on ${site.displayName}`}
                      onChange={(next) => setSiteEnabled(site.id, next)}
                    />
                    {cfg && (
                      <button
                        type="button"
                        className="qp-open-link"
                        onClick={() => onOpenSiteUrl(cfg.launchUrl)}
                      >
                        Open
                        <UiIcon name="externalLink" size={11} />
                      </button>
                    )}
                  </div>
                </div>
                {siteNote(site)}
              </div>
            );
          })}
        </SettingCard>

        {savedThemes.length > 0 && (
          <SettingCard title="My Themes" action={<Badge tone="neutral">All sites</Badge>}>
            <div className="qp-saved-card-pad">
              <SavedThemesStrip
                items={savedThemes}
                activeFingerprint={globalThemeFingerprint}
                ariaLabel="My Themes"
                onSelect={(entry) => onApplyAllSites(entry.document)}
              />
            </div>
          </SettingCard>
        )}
      </div>

      {toastEl}

      <PopupFooter settingsLabel="All settings" onOpenSettings={onOpenSettings} />
    </div>
  );
}
