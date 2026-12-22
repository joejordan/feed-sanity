import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { OnboardingStarterMode } from '../../core/onboarding';
import type { SiteAccessClient } from '../../core/site-access';
import type { SiteSettingsClient, SiteStatus } from '../../core/site-settings';
import type { ThemeDocumentV1 } from '../../core/theming/document';
import type { ThemeLibraryClient } from '../../core/theming/library';
import { NAME, WEBSITE_URL } from '../../../project';
import { applyThemePreset, DEFAULT_THEME_DOCUMENT } from '../../core/theming/config';
import { findThemePreset } from '../../core/theming/presets';
import { SITE_QUICK_CONFIGS } from '../popup/starter-modes';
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

export type OnboardingStepId = 'welcome' | 'sites' | 'vibe' | 'ready';

const STEPS: readonly { readonly id: OnboardingStepId; readonly label: string }[] = [
  { id: 'welcome', label: 'Welcome' },
  { id: 'sites', label: 'Sites' },
  { id: 'vibe', label: 'Mode & Theme' },
  { id: 'ready', label: 'Ready' },
];

interface StarterModeCardSpec {
  readonly id: OnboardingStarterMode;
  readonly label: string;
  readonly level: 1 | 2 | 3;
  readonly summary: string;
}

const STARTER_MODE_CARDS: readonly StarterModeCardSpec[] = [
  {
    id: 'clean',
    label: 'Clean',
    level: 1,
    summary:
      'Removes ads, sponsored posts, and suggested clutter while keeping your feeds familiar.',
  },
  {
    id: 'calm',
    label: 'Calm',
    level: 2,
    summary: 'Everything in Clean, plus hides Reels/Shorts rails, sidebars, and noisy AI prompts.',
  },
  {
    id: 'focus',
    label: 'Focus',
    level: 3,
    summary: 'Distraction-free reading across feeds with maximum decluttering and quieter layouts.',
  },
];

const CURATED_THEME_IDS = [
  'midnight-slate',
  'catppuccin-mocha',
  'nord-frost',
  'warm-paper',
  'emerald-obsidian',
  'synthwave-dusk',
  'botanical-matcha',
] as const;

export const NATIVE_THEME_CHOICE = 'native';

const SWATCH_SLOTS = ['bg', 'surface', 'accent'] as const;

interface OnboardingThemeChoice {
  readonly id: string;
  readonly name: string;
  readonly tag: string;
  readonly swatches: readonly [string, string, string];
}

const CURATED_THEMES = CURATED_THEME_IDS.map((id) => findThemePreset(id)).filter(
  (preset): preset is NonNullable<typeof preset> => preset !== undefined,
);

const THEME_CHOICES: readonly OnboardingThemeChoice[] = [
  {
    id: NATIVE_THEME_CHOICE,
    name: 'Site native',
    tag: 'Default',
    swatches: ['#f8fafc', '#0e1a3d', '#5be9e0'],
  },
  ...CURATED_THEMES.map((preset) => ({
    id: preset.id,
    name: preset.name,
    tag: preset.palette.colorScheme === 'dark' ? 'Dark' : 'Light',
    swatches: [preset.palette.background, preset.palette.surface, preset.palette.accent] as const,
  })),
];

function resolveSelectedTheme(presetId: string): ThemeDocumentV1 | null {
  return presetId === NATIVE_THEME_CHOICE
    ? null
    : applyThemePreset(DEFAULT_THEME_DOCUMENT, presetId);
}

function sameSiteStatuses(a: readonly SiteStatus[], b: readonly SiteStatus[]): boolean {
  return (
    a.length === b.length &&
    a.every((site, index) => site.id === b[index]?.id && site.enabled === b[index]?.enabled)
  );
}

function toolbarPinHint(browserTarget: string | undefined): {
  readonly title: string;
  readonly description: string;
} {
  if (browserTarget === 'firefox') {
    return {
      title: 'Pin Feed Sanity to your Firefox toolbar',
      description:
        'Click the Extensions button in the toolbar, open the gear menu next to Feed Sanity, and choose Pin to Toolbar for one-click Quick Controls.',
    };
  }
  if (browserTarget === 'safari') {
    return {
      title: 'Allow Feed Sanity in Safari',
      description:
        'Enable Feed Sanity in Safari → Settings → Extensions and allow access on the sites you visit so filtering and themes activate automatically.',
    };
  }
  return {
    title: 'Pin Feed Sanity to your browser toolbar',
    description:
      'Click the puzzle-piece Extensions icon in your toolbar, then click the pin next to Feed Sanity so Quick Controls stay one click away.',
  };
}

export interface OnboardingApplyChoice {
  readonly starterMode: OnboardingStarterMode;
  readonly themePresetId: string;
  readonly themeDocument: ThemeDocumentV1 | null;
}

export interface OnboardingAppProps {
  readonly siteSettings: SiteSettingsClient;
  readonly themeLibrary: ThemeLibraryClient;
  readonly siteAccess?: SiteAccessClient;
  readonly browserTarget?: string;
  readonly initialStarterMode?: OnboardingStarterMode;
  readonly onPreviewTheme?: (doc: ThemeDocumentV1 | null) => void;
  readonly onCommitSetup: (choice: OnboardingApplyChoice) => Promise<void>;
  readonly onOpenUrl: (url: string) => void;
  readonly onOpenSettings: () => void;
  readonly onFinish: () => void;
}

export function OnboardingApp({
  siteSettings,
  themeLibrary,
  siteAccess,
  browserTarget,
  initialStarterMode = 'clean',
  onPreviewTheme,
  onCommitSetup,
  onOpenUrl,
  onOpenSettings,
  onFinish,
}: OnboardingAppProps) {
  const siteIdPrefix = useId();
  const expToggleId = useId();
  const [stepIndex, setStepIndex] = useState(0);
  const [sites, setSites] = useState<SiteStatus[]>(() => siteSettings.list());
  const [showExperimental, setShowExperimental] = useState<boolean>(
    () =>
      siteSettings.isExperimentalUnlocked() ||
      siteSettings.list().some((site) => site.experimental && site.enabled),
  );
  const [starterMode, setStarterMode] = useState<OnboardingStarterMode>(initialStarterMode);
  const [selectedThemeId, setSelectedThemeId] = useState<string>(NATIVE_THEME_CHOICE);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const grants = useSiteGrants(siteAccess);
  const aliveRef = useRef(true);
  const appliedThemeInSessionRef = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    const sync = (): void => {
      if (!aliveRef.current) {
        return;
      }
      const next = siteSettings.list();
      setSites((prev) => (sameSiteStatuses(prev, next) ? prev : next));
    };
    const stop = siteSettings.onChange(sync);
    void siteSettings.ready.then(sync);
    return () => {
      aliveRef.current = false;
      stop();
    };
  }, [siteSettings]);

  const selectedThemePreset = useMemo(
    () => (selectedThemeId === NATIVE_THEME_CHOICE ? undefined : findThemePreset(selectedThemeId)),
    [selectedThemeId],
  );

  const handleSelectTheme = useCallback(
    (presetId: string) => {
      setSelectedThemeId(presetId);
      onPreviewTheme?.(resolveSelectedTheme(presetId));
    },
    [onPreviewTheme],
  );

  const handleToggleSite = (site: SiteStatus, nextEnabled: boolean): void => {
    const grant = nextEnabled ? grants.request(site.id) : undefined;
    if (!grant) {
      grants.clearDeclined();
    }
    void (async () => {
      if (grant && !(await grant)) {
        return;
      }
      await siteSettings.setEnabled(site.id, nextEnabled);
      if (site.experimental && nextEnabled && !siteSettings.isExperimentalUnlocked()) {
        await siteSettings.setExperimentalUnlocked(true);
      }
    })().catch(() => undefined);
  };

  const handleToggleExperimental = (next: boolean): void => {
    setShowExperimental(next);
    void siteSettings.setExperimentalUnlocked(next).catch(() => undefined);
  };

  const commitChoices = useCallback(async (): Promise<boolean> => {
    setSaving(true);
    setSaveError(null);
    try {
      const themeDocument = resolveSelectedTheme(selectedThemeId);
      const shouldRevertTheme = themeDocument === null && appliedThemeInSessionRef.current;
      let themeSave: Promise<unknown> = Promise.resolve();
      if (themeDocument) {
        themeSave = themeLibrary.applyToAllSites(themeDocument).then(() => {
          appliedThemeInSessionRef.current = true;
        });
      } else if (shouldRevertTheme) {
        themeSave = themeLibrary.applyToAllSites(DEFAULT_THEME_DOCUMENT).then(() => {
          appliedThemeInSessionRef.current = false;
        });
      }
      await Promise.all([
        themeSave,
        onCommitSetup({
          starterMode,
          themePresetId: selectedThemeId,
          themeDocument,
        }),
      ]);
      return true;
    } catch {
      if (aliveRef.current) {
        setSaveError('Could not save your setup choices. Please try again.');
      }
      return false;
    } finally {
      if (aliveRef.current) {
        setSaving(false);
      }
    }
  }, [onCommitSetup, selectedThemeId, starterMode, themeLibrary]);

  const currentStep = STEPS[stepIndex] ?? { id: 'welcome' as const, label: 'Welcome' };

  const advanceStep = (): void => {
    setStepIndex((index) => Math.min(index + 1, STEPS.length - 1));
  };

  const goNext = (): void => {
    if (currentStep.id === 'vibe') {
      void commitChoices().then((ok) => {
        if (ok && aliveRef.current) {
          advanceStep();
        }
      });
      return;
    }
    advanceStep();
  };

  const goBack = (): void => {
    setStepIndex((index) => Math.max(index - 1, 0));
  };

  let nextButtonLabel = 'Continue';
  if (saving) {
    nextButtonLabel = 'Applying…';
  } else if (currentStep.id === 'vibe') {
    nextButtonLabel = 'Apply & continue';
  }

  const { productionSites, experimentalSites, enabledSites } = useMemo(() => {
    const production: SiteStatus[] = [];
    const experimental: SiteStatus[] = [];
    const enabled: SiteStatus[] = [];
    for (const site of sites) {
      if (site.experimental) {
        experimental.push(site);
      } else {
        production.push(site);
      }
      if (site.enabled) {
        enabled.push(site);
      }
    }
    return { productionSites: production, experimentalSites: experimental, enabledSites: enabled };
  }, [sites]);
  const pinHint = toolbarPinHint(browserTarget);
  const activeModeLabel =
    STARTER_MODE_CARDS.find((card) => card.id === starterMode)?.label ?? 'Clean';

  const renderSiteRow = (site: SiteStatus) => {
    const switchId = `${siteIdPrefix}-${site.id}`;
    const missingAccess = grants.missing.has(site.id);
    const declined = missingAccess && grants.declined === site.id;
    const needsAccess = missingAccess && site.enabled && !declined;

    return (
      <li key={site.id} className="ob-site-row">
        <span className="ob-site-mark" aria-hidden="true">
          {getSiteMark(site.id, site.displayName)}
        </span>
        <div className="ob-site-meta">
          <div className="ob-site-name-row">
            <label className="ob-site-name" htmlFor={switchId}>
              {site.displayName}
            </label>
            {site.experimental && <Badge tone="warning">Experimental</Badge>}
            {needsAccess && <Badge tone="warning">Needs access</Badge>}
          </div>
          <p className="ob-site-desc">{site.description}</p>
          {declined && (
            <p className="ob-access-note" role="status">
              Access to {site.displayName} was not granted, so it stays off.
            </p>
          )}
          {needsAccess && siteAccess?.request && (
            <p className="ob-access-note" role="status">
              <span>
                Allow access so {NAME} can run on {site.displayName}.
              </span>
              <button
                type="button"
                className="ob-btn ob-btn-sm"
                disabled={grants.granting === site.id}
                onClick={() => void grants.request(site.id)}
              >
                {grants.granting === site.id ? 'Requesting…' : 'Grant access'}
              </button>
            </p>
          )}
        </div>
        <Switch
          id={switchId}
          checked={site.enabled}
          disabled={grants.granting === site.id}
          ariaLabel={`Enable ${NAME} on ${site.displayName}`}
          onChange={(next) => handleToggleSite(site, next)}
        />
      </li>
    );
  };

  return (
    <div className="ob-shell">
      <header className="ob-header">
        <div className="ob-brand">
          <BrandMark size={24} />
          <BrandWordmark height={17} />
        </div>
        <nav aria-label="Setup steps">
          <ol className="ob-steps">
            {STEPS.map((step, index) => {
              const active = index === stepIndex;
              const done = index < stepIndex;
              return (
                <li key={step.id}>
                  <button
                    type="button"
                    className="ob-step-btn"
                    aria-current={active ? 'step' : undefined}
                    data-done={done ? 'true' : undefined}
                    onClick={() => {
                      if (!saving && index <= stepIndex) {
                        setStepIndex(index);
                      }
                    }}
                  >
                    <span className="ob-step-num" aria-hidden="true">
                      {done ? <UiIcon name="check" size={11} /> : index + 1}
                    </span>
                    <span>{step.label}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      </header>

      <main className="ob-body">
        {currentStep.id === 'welcome' && (
          <>
            <section className="ob-hero">
              <span className="ob-hero-eyebrow">
                <UiIcon name="sparkles" size={12} />
                Quick Setup
              </span>
              <h1 className="ob-title">Welcome to {NAME}</h1>
              <p className="ob-subtitle">
                Your feed, minus the noise. Strip promoted posts, declutter sidebars, control video
                playback, and restyle the web with calm local-first themes.
              </p>
            </section>

            <div className="ob-pillars">
              <article className="ob-pillar">
                <span className="ob-pillar-icon" aria-hidden="true">
                  <UiIcon name="shield" size={16} />
                </span>
                <h2 className="ob-pillar-title">100% Local &amp; Private</h2>
                <p className="ob-pillar-desc">
                  Zero telemetry, zero accounts, and zero remote tracking. Every rule and theme
                  stays strictly in your browser storage.
                </p>
              </article>

              <article className="ob-pillar">
                <span className="ob-pillar-icon" aria-hidden="true">
                  <UiIcon name="sliders" size={16} />
                </span>
                <h2 className="ob-pillar-title">Instant Live Controls</h2>
                <p className="ob-pillar-desc">
                  Switch between Clean, Calm, and Focus modes or mute keywords from the toolbar
                  popup with zero page reloads.
                </p>
              </article>

              <article className="ob-pillar">
                <span className="ob-pillar-icon" aria-hidden="true">
                  <UiIcon name="palette" size={16} />
                </span>
                <h2 className="ob-pillar-title">Theme Studio</h2>
                <p className="ob-pillar-desc">
                  Keep native site styles or apply curated palettes and Live Themes consistently
                  across every supported site.
                </p>
              </article>
            </div>

            <div className="ob-pin-card">
              <span className="ob-pin-badge" aria-hidden="true">
                <BrandMark size={20} />
              </span>
              <div className="ob-pin-copy">
                <h2 className="ob-pin-title">{pinHint.title}</h2>
                <p className="ob-pin-desc">{pinHint.description}</p>
              </div>
            </div>
          </>
        )}

        {currentStep.id === 'sites' && (
          <>
            <div className="ob-section-head">
              <h1 className="ob-section-title">Choose your sites</h1>
              <p className="ob-section-desc">
                Production sites are ready out of the box. You can pause or re-enable any site live
                at any time.
              </p>
            </div>

            <SettingCard title="Supported sites">
              <ul className="ob-site-list">{productionSites.map(renderSiteRow)}</ul>
            </SettingCard>

            {experimentalSites.length > 0 && (
              <>
                <div className="ob-exp-bar">
                  <div className="ob-site-meta">
                    <div className="ob-site-name-row">
                      <label className="ob-site-name" htmlFor={expToggleId}>
                        Experimental sites
                      </label>
                      <Badge tone="warning">Beta</Badge>
                    </div>
                    <p className="ob-site-desc">
                      Early support for sites that are still being worked on. Enabling one asks your
                      browser for access to that site only.
                    </p>
                  </div>
                  <Switch
                    id={expToggleId}
                    checked={showExperimental}
                    ariaLabel="Show experimental sites"
                    onChange={handleToggleExperimental}
                  />
                </div>

                {showExperimental && (
                  <SettingCard title="Experimental sites">
                    <ul className="ob-site-list">{experimentalSites.map(renderSiteRow)}</ul>
                  </SettingCard>
                )}
              </>
            )}
          </>
        )}

        {currentStep.id === 'vibe' && (
          <>
            <div className="ob-section-head">
              <h1 className="ob-section-title">Pick your starting mode &amp; theme</h1>
              <p className="ob-section-desc">
                Choose how quiet you want your feeds to start and preview a theme right here. Every
                setting can be customized per site later.
              </p>
            </div>

            <div>
              <div className="fs-kicker-row">
                <h2 className="fs-kicker">Starter Mode</h2>
                <Badge tone="accent">{activeModeLabel}</Badge>
              </div>
              <div className="ob-mode-grid" role="group" aria-label="Starter mode">
                {STARTER_MODE_CARDS.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    className="ob-mode-card"
                    aria-pressed={starterMode === card.id}
                    onClick={() => setStarterMode(card.id)}
                  >
                    <div className="ob-mode-top">
                      <span className="ob-mode-label">{card.label}</span>
                      <span className="ob-mode-bars" aria-hidden="true">
                        <span
                          className="ob-mode-bar"
                          data-on={card.level >= 1 ? 'true' : undefined}
                        />
                        <span
                          className="ob-mode-bar"
                          data-on={card.level >= 2 ? 'true' : undefined}
                        />
                        <span
                          className="ob-mode-bar"
                          data-on={card.level >= 3 ? 'true' : undefined}
                        />
                      </span>
                    </div>
                    <p className="ob-mode-desc">{card.summary}</p>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="fs-kicker-row">
                <h2 className="fs-kicker">Global Theme (Optional)</h2>
                <span className="fs-row-hint">
                  {selectedThemePreset
                    ? selectedThemePreset.name
                    : 'Keep each site’s native colors'}
                </span>
              </div>
              <div className="ob-theme-grid" role="group" aria-label="Starter theme">
                {THEME_CHOICES.map((choice) => (
                  <button
                    key={choice.id}
                    type="button"
                    className="ob-theme-card"
                    aria-pressed={selectedThemeId === choice.id}
                    onClick={() => handleSelectTheme(choice.id)}
                  >
                    <span className="ob-swatch-strip" aria-hidden="true">
                      {choice.swatches.map((color, index) => (
                        <span
                          key={SWATCH_SLOTS[index]}
                          className="ob-swatch-dot"
                          style={{ background: color }}
                        />
                      ))}
                    </span>
                    <span className="ob-theme-name">{choice.name}</span>
                    <span className="ob-theme-tag">{choice.tag}</span>
                  </button>
                ))}
              </div>
            </div>
            {saveError && (
              <p className="ob-save-error" role="alert">
                {saveError}
              </p>
            )}
          </>
        )}

        {currentStep.id === 'ready' && (
          <>
            <section className="ob-hero">
              <span className="ob-hero-eyebrow">
                <UiIcon name="check" size={12} />
                All Set
              </span>
              <h1 className="ob-title">You&apos;re ready for calmer feeds</h1>
              <p className="ob-subtitle">
                {NAME} is active and saved locally. Open any enabled site below to see it in action,
                or jump into full Settings to fine-tune filters and Live Themes.
              </p>
              <div className="ob-summary-row">
                <Badge tone="success">
                  {enabledSites.length} {enabledSites.length === 1 ? 'site' : 'sites'} enabled
                </Badge>
                <Badge tone="accent">{activeModeLabel} mode</Badge>
                <Badge tone="neutral">
                  {selectedThemePreset ? `${selectedThemePreset.name} theme` : 'Native site colors'}
                </Badge>
              </div>
            </section>

            {enabledSites.length > 0 && (
              <div>
                <div className="fs-kicker-row">
                  <h2 className="fs-kicker">Open a site</h2>
                </div>
                <div className="ob-launch-grid">
                  {enabledSites.map((site) => {
                    const launchUrl = SITE_QUICK_CONFIGS[site.id]?.launchUrl;
                    if (!launchUrl) {
                      return null;
                    }
                    return (
                      <button
                        key={site.id}
                        type="button"
                        className="ob-launch-btn"
                        onClick={() => onOpenUrl(launchUrl)}
                      >
                        <span className="ob-launch-left">
                          <span className="ob-site-mark" aria-hidden="true">
                            {getSiteMark(site.id, site.displayName)}
                          </span>
                          <span className="ob-launch-name">{site.displayName}</span>
                        </span>
                        <UiIcon name="externalLink" size={14} className="ob-launch-ext" />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="ob-pin-card">
              <span className="ob-pin-badge" aria-hidden="true">
                <UiIcon name="globe" size={17} />
              </span>
              <div className="ob-pin-copy">
                <h2 className="ob-pin-title">
                  Visit {WEBSITE_URL.replace(/^https?:\/\//, '')} anytime
                </h2>
                <p className="ob-pin-desc">
                  You can verify release builds, browse docs, or launch Settings and this setup
                  guide directly from the official site.
                </p>
              </div>
            </div>
          </>
        )}
      </main>

      <footer className="ob-footer">
        <div className="ob-footer-group">
          {currentStep.id === 'welcome' ? (
            <button
              type="button"
              className="ob-btn ob-btn-ghost"
              disabled={saving}
              onClick={onFinish}
            >
              Skip setup
            </button>
          ) : (
            <button type="button" className="ob-btn" disabled={saving} onClick={goBack}>
              Back
            </button>
          )}
        </div>

        <div className="ob-footer-group">
          {currentStep.id === 'ready' ? (
            <>
              <button type="button" className="ob-btn" onClick={onOpenSettings}>
                <UiIcon name="sliders" size={14} />
                Open Settings
              </button>
              <button type="button" className="ob-btn ob-btn-primary" onClick={onFinish}>
                Done
              </button>
            </>
          ) : (
            <button
              type="button"
              className="ob-btn ob-btn-primary"
              disabled={saving}
              onClick={goNext}
            >
              {nextButtonLabel}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
