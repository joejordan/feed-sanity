import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { CurrentMode, OnboardingStarterMode, SettledMode } from '../../core/onboarding';
import type { SiteAccessClient } from '../../core/site-access';
import type { SiteSettingsClient, SiteStatus } from '../../core/site-settings';
import type { CurrentTheme } from '../../core/theming/current-theme';
import type { ThemeDocumentV1 } from '../../core/theming/document';
import type { ThemeLibraryClient } from '../../core/theming/library';
import type { StepPlaces } from './step-motion';
import { NAME } from '../../../project';
import { LIVE_THEMES } from '../../core/theme-effects/live-themes';
import {
  applyThemePreset,
  DEFAULT_THEME_DOCUMENT,
  describeThemeDocument,
  liveThemeToDocument,
} from '../../core/theming/config';
import { NO_CURRENT_THEME } from '../../core/theming/current-theme';
import { analyzeThemeDocument, documentEffectsToConfig } from '../../core/theming/document';
import { findThemePreset } from '../../core/theming/presets';
import { SUPPORT_LINK_URL } from '../../platform/store-policy';
import { SITE_QUICK_CONFIGS } from '../popup/starter-modes';
import { themeDotFill } from '../popup/theme-dot';
import { isLiveThemeInSeason, orderLiveThemes } from '../popup/theme-order';
import {
  Badge,
  BrandMark,
  BrandWordmark,
  getSiteMark,
  prefersReducedMotion,
  Switch,
  UiIcon,
} from '../primitives';
import { ScrollStrip } from '../primitives/scroll-strip';
import { useSiteGrants } from '../use-site-grants';
import { LiveScene, Water } from './scenery';
import { animateStep, measureStep } from './step-motion';
import { SupportAsk } from './support-ask';

export type OnboardingStepId = 'welcome' | 'sites' | 'mode' | 'theme' | 'ready';

interface OnboardingStep {
  readonly id: OnboardingStepId;
  readonly label: string;
  /** The primary button's label on this step. */
  readonly next: string;
}

const FIRST_STEP: OnboardingStep = { id: 'welcome', label: 'Welcome', next: 'Start setup' };

const STEPS: readonly OnboardingStep[] = [
  FIRST_STEP,
  { id: 'sites', label: 'Sites', next: 'Continue' },
  { id: 'mode', label: 'Mode', next: 'Continue' },
  { id: 'theme', label: 'Theme', next: 'Save and finish' },
  { id: 'ready', label: 'Done', next: 'Done' },
];

interface ModeChoice {
  readonly id: SettledMode;
  readonly label: string;
  /** What it adds to the mode above it, short enough for its bar. */
  readonly adds: string;
  readonly summary: string;
}

/** Each hides more than the one before it, and its bar is shorter: less is left in the feed. */
const STARTER_MODES: readonly ModeChoice[] = [
  {
    id: 'clean',
    label: 'Clean',
    adds: 'No ads or suggestions',
    summary: 'Hides ads, sponsored posts and suggestions. Your sites still look like themselves.',
  },
  {
    id: 'calm',
    label: 'Calm',
    adds: 'Also no Reels or Shorts',
    summary: 'Clean, plus Reels and Shorts go, and most sites open on the people you follow.',
  },
  {
    id: 'focus',
    label: 'Focus',
    adds: 'Also no Stories or sidebars',
    summary: 'Calm, plus Stories and sidebars go, and most videos wait for you to press play.',
  },
];

/** Only offered while sites have settings no mode matches. Choosing it changes nothing. */
const KEEP_SETTINGS: ModeChoice = {
  id: 'custom',
  label: 'Keep my settings',
  adds: 'Nothing changes',
  summary: 'Your sites are set up their own way. Picking a mode replaces those settings.',
};

const CURATED_THEME_IDS = [
  'midnight-slate',
  'catppuccin-mocha',
  'nord-frost',
  'warm-paper',
  'emerald-obsidian',
  'synthwave-dusk',
  'botanical-matcha',
] as const;

interface OnboardingThemeChoice {
  readonly id: string;
  readonly name: string;
  readonly tag?: string;
  /** What picking this puts on every site. Left out when it changes nothing. */
  readonly document?: ThemeDocumentV1;
  /** A picture of a Live Theme's scene, as a CSS background. */
  readonly swatch?: string;
  readonly tagline?: string;
}

const NATIVE_CHOICE: OnboardingThemeChoice = {
  id: 'native',
  name: 'No theme',
  document: DEFAULT_THEME_DOCUMENT,
};

/** Only offered while sites wear different themes. Choosing it changes nothing. */
const MIXED_CHOICE: OnboardingThemeChoice = {
  id: 'mixed',
  name: 'Keep as is',
  tag: 'Differs by site',
};

const CURATED_CHOICES: readonly OnboardingThemeChoice[] = CURATED_THEME_IDS.map((id) =>
  findThemePreset(id),
)
  .filter((preset): preset is NonNullable<typeof preset> => preset !== undefined)
  .map((preset) => ({
    id: preset.id,
    name: preset.name,
    document: applyThemePreset(DEFAULT_THEME_DOCUMENT, preset.id),
  }));

const LIVE_CHOICES: readonly OnboardingThemeChoice[] = LIVE_THEMES.map((liveTheme) => ({
  id: liveTheme.id,
  name: liveTheme.name,
  ...(isLiveThemeInSeason(liveTheme.id, new Date()) ? { tag: 'In season' } : {}),
  document: liveThemeToDocument(liveTheme),
  swatch: liveTheme.swatch,
  tagline: liveTheme.tagline,
}));

const BUILTIN_CHOICES = [...CURATED_CHOICES, ...LIVE_CHOICES];

const isColorChoice = (choice: OnboardingThemeChoice): boolean => !LIVE_CHOICES.includes(choice);

/** The tile for the theme the user's sites already wear, which the theme step starts on. */
function currentThemeChoice(current: CurrentTheme): OnboardingThemeChoice {
  if (current.kind === 'none') {
    return NATIVE_CHOICE;
  }
  if (current.kind === 'mixed') {
    return MIXED_CHOICE;
  }
  const { fingerprint } = analyzeThemeDocument(current.document);
  const builtin = BUILTIN_CHOICES.find(
    (choice) =>
      choice.document && analyzeThemeDocument(choice.document).fingerprint === fingerprint,
  );
  return (
    builtin ?? {
      id: `custom-${fingerprint}`,
      name: describeThemeDocument(current.document).label,
      tag: 'Your theme',
      document: current.document,
    }
  );
}

function sameSiteStatuses(a: readonly SiteStatus[], b: readonly SiteStatus[]): boolean {
  return (
    a.length === b.length &&
    a.every((site, index) => site.id === b[index]?.id && site.enabled === b[index]?.enabled)
  );
}

function toolbarHint(browserTarget: string | undefined): {
  readonly step: OnboardingStepId;
  readonly title: string;
  readonly description: string;
} {
  if (browserTarget === 'firefox') {
    return {
      step: 'ready',
      title: 'Pin it to your toolbar',
      description: `Click the Extensions button in the toolbar, open the gear menu next to ${NAME}, and choose Pin to Toolbar. Its button changes the mode, theme and filters for whatever site you're on.`,
    };
  }
  if (browserTarget === 'safari') {
    // Safari runs nothing until the user allows it, so this can't wait for the last step.
    return {
      step: 'welcome',
      title: `Let ${NAME} run in Safari`,
      description: `In Safari's Settings, open Extensions, turn on ${NAME}, and allow it on the sites you want quieter. It can't hide anything until you do.`,
    };
  }
  return {
    step: 'ready',
    title: 'Pin it to your toolbar',
    description: `Click the puzzle piece in your toolbar, then the pin next to ${NAME}. Its button changes the mode, theme and filters for whatever site you're on.`,
  };
}

function modeLabelOf(mode: OnboardingStarterMode): string {
  return STARTER_MODES.find((entry) => entry.id === mode)?.label ?? 'Clean';
}

function setupSummary(siteCount: number, mode: SettledMode, theme: OnboardingThemeChoice): string {
  if (siteCount === 0) {
    return `Every site is switched off right now, so ${NAME} won't change anything. Go back to turn one on, or do it later in Settings.`;
  }
  const where = siteCount === 1 ? 'one site' : `${siteCount} sites`;
  const settings =
    mode === 'custom'
      ? `Your own settings stay on for ${where}`
      : `${modeLabelOf(mode)} mode is on for ${where}`;
  if (theme === MIXED_CHOICE) {
    return `${settings}. Your sites keep the themes they have now.`;
  }
  const look = theme === NATIVE_CHOICE ? '' : `, with the ${theme.name} theme`;
  return `${settings}${look}.`;
}

/** Joins names as "Instagram, Reddit and Gmail" (British style: no comma before "and"). */
const NAME_LIST = new Intl.ListFormat('en-GB');

/** A step's heading, focusable so `OnboardingApp` can move focus to it, and its opening text. */
function StepIntro({
  title,
  children,
}: {
  readonly title: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="ob-intro">
      <h1 className="ob-title" tabIndex={-1}>
        {title}
      </h1>
      <p className="ob-lede">{children}</p>
    </div>
  );
}

/** A color theme's dot: its page color with a moon in its accent. */
function dotFill({ document }: OnboardingThemeChoice): string {
  if (!document) {
    // Different themes at once.
    return 'conic-gradient(#131926 33%, #fdfaf4 33% 66%, #6d4bd8 66%)';
  }
  const { palette } = document;
  return palette
    ? `radial-gradient(circle, ${palette.accent} 38%, ${palette.background} 42%)`
    : themeDotFill(document);
}

export interface OnboardingAppProps {
  readonly siteSettings: SiteSettingsClient;
  readonly themeLibrary: ThemeLibraryClient;
  readonly siteAccess?: SiteAccessClient;
  readonly browserTarget?: string;
  /** The mode the enabled sites are on. It can change as sites are switched on and off. */
  readonly currentMode?: CurrentMode;
  /** The theme the enabled sites wear. It can change as sites are switched on and off. */
  readonly currentTheme?: CurrentTheme;
  /** Dresses the page in the selected theme, now and whenever it changes. */
  readonly onPreviewTheme?: (doc: ThemeDocumentV1 | null) => void;
  /** Finishes setup, with the mode to put every site on or `null` to leave them as they are. */
  readonly onCommitSetup: (mode: OnboardingStarterMode | null) => Promise<void>;
  readonly onOpenUrl: (url: string) => void;
  readonly onOpenSettings: () => void;
  readonly onFinish: () => void;
}

export function OnboardingApp({
  siteSettings,
  themeLibrary,
  siteAccess,
  browserTarget,
  currentMode = 'none',
  currentTheme = NO_CURRENT_THEME,
  onPreviewTheme,
  onCommitSetup,
  onOpenUrl,
  onOpenSettings,
  onFinish,
}: OnboardingAppProps) {
  const idPrefix = useId();
  const expToggleId = `${idPrefix}-experimental`;
  const [stepIndex, setStepIndex] = useState(0);
  const [sites, setSites] = useState<SiteStatus[]>(() => siteSettings.list());
  const [showExperimental, setShowExperimental] = useState<boolean>(
    () =>
      siteSettings.isExperimentalUnlocked() ||
      siteSettings.list().some((site) => site.experimental && site.enabled),
  );
  // Only a picked mode or theme is ever written, so passing through setup changes nothing.
  // The one exception is Clean on a new install, which has no settings to lose.
  const [pickedMode, setPickedMode] = useState<OnboardingStarterMode | null>(null);
  const [savedMode, setSavedMode] = useState<OnboardingStarterMode | null>(null);
  const activeMode = savedMode ?? currentMode;
  const modeToSave = pickedMode ?? (activeMode === 'none' ? 'clean' : null);
  const selectedMode: SettledMode = pickedMode ?? (activeMode === 'none' ? 'clean' : activeMode);
  const [pickedTheme, setPickedTheme] = useState<OnboardingThemeChoice | null>(null);
  const readChoice = useMemo(() => currentThemeChoice(currentTheme), [currentTheme]);
  // The user's own theme gets a new tile each time it is read, so match a picked one by look.
  const currentChoice = pickedTheme?.id === readChoice.id ? pickedTheme : readChoice;
  /** The last theme saved here, and the one the sites wore before the first save. */
  const [saved, setSaved] = useState<{
    readonly theme: OnboardingThemeChoice;
    readonly startingTheme: OnboardingThemeChoice;
  } | null>(null);
  const startingTheme = saved?.startingTheme ?? currentChoice;
  const wornTheme = saved?.theme ?? currentChoice;
  const selectedTheme = pickedTheme ?? wornTheme;
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const grants = useSiteGrants(siteAccess);
  const aliveRef = useRef(true);
  const bodyRef = useRef<HTMLElement>(null);
  /** Where the moon and marker were on the step being left. Empty until a step has been left. */
  const leftRef = useRef<StepPlaces | null>(null);

  useEffect(() => {
    onPreviewTheme?.(selectedTheme.document ?? null);
  }, [selectedTheme, onPreviewTheme]);

  // Each step starts at the top, with its heading focused so screen readers announce it. The
  // moon and the step marker travel over from where they were on the step before.
  useLayoutEffect(() => {
    void stepIndex;
    const left = leftRef.current;
    const body = bodyRef.current;
    if (!left || !body) {
      return;
    }
    // A theme picked earlier can be far along its row.
    body
      .querySelector('.ob-theme-row > [aria-pressed="true"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
    body.scrollTo?.(0, 0);
    body.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
    return prefersReducedMotion() ? undefined : animateStep(body, left);
  }, [stepIndex]);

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

  // Once a theme is saved over mixed ones, there is nothing left to keep as is.
  const showStartingTheme =
    startingTheme === MIXED_CHOICE
      ? wornTheme === MIXED_CHOICE
      : startingTheme !== NATIVE_CHOICE && !BUILTIN_CHOICES.includes(startingTheme);
  // In both rows the theme in use comes first. Picking another one moves nothing. A picked theme
  // of the user's own stays listed even once no site wears it.
  const colorChoices = new Set([
    NATIVE_CHOICE,
    ...(showStartingTheme ? [startingTheme] : []),
    ...[wornTheme].filter(isColorChoice),
    ...CURATED_CHOICES,
    ...[selectedTheme].filter(isColorChoice),
  ]);
  // Then come any in season.
  const liveChoices = useMemo(
    () =>
      orderLiveThemes(wornTheme.id, [], new Date(), LIVE_CHOICES.length).flatMap(
        ({ liveTheme }) => LIVE_CHOICES.find((choice) => choice.id === liveTheme.id) ?? [],
      ),
    [wornTheme],
  );

  const handleSelectTheme = (choice: OnboardingThemeChoice): void => {
    // "Keep as is" picks nothing, so it goes away if the sites stop differing.
    setPickedTheme(choice.document ? choice : null);
  };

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

  const commitChoices = async (): Promise<boolean> => {
    setSaving(true);
    setSaveError(null);
    try {
      // "No theme" is written even if it was already on: it also clears themes set on
      // single sites, which the guide doesn't list.
      const themeSave =
        pickedTheme?.document && (pickedTheme === NATIVE_CHOICE || pickedTheme !== wornTheme)
          ? themeLibrary.applyToAllSites(pickedTheme.document).then(() => {
              setSaved({ theme: pickedTheme, startingTheme });
              setPickedTheme(null);
            })
          : undefined;
      const modeSave = onCommitSetup(modeToSave).then(() => {
        if (modeToSave) {
          setSavedMode(modeToSave);
          setPickedMode(null);
        }
      });
      // Waits for both, so a save still running can't undo a pick made after the other failed.
      const saves = [themeSave, modeSave];
      await Promise.allSettled(saves);
      await Promise.all(saves);
      return true;
    } catch {
      if (aliveRef.current) {
        setSaveError("Your choices didn't save. Try again.");
      }
      return false;
    } finally {
      if (aliveRef.current) {
        setSaving(false);
      }
    }
  };

  const currentStep = STEPS[stepIndex] ?? FIRST_STEP;

  const showStep = (index: number): void => {
    leftRef.current = bodyRef.current && measureStep(bodyRef.current);
    setStepIndex(index);
  };

  const goNext = (): void => {
    if (currentStep.id === 'theme') {
      void commitChoices().then((ok) => {
        if (ok && aliveRef.current) {
          showStep(stepIndex + 1);
        }
      });
      return;
    }
    showStep(stepIndex + 1);
  };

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
  const hint = toolbarHint(browserTarget);
  const toolbarNote = currentStep.id === hint.step && (
    <div className="ob-note">
      <BrandMark size={30} />
      <div>
        <h2 className="ob-note-title">{hint.title}</h2>
        <p className="ob-note-text">{hint.description}</p>
      </div>
    </div>
  );
  const modes = activeMode === 'custom' ? [...STARTER_MODES, KEEP_SETTINGS] : STARTER_MODES;
  const selectedSummary = modes.find((mode) => mode.id === selectedMode)?.summary;
  const themeEffects = documentEffectsToConfig(selectedTheme.document?.effects);
  const hasScene = themeEffects !== undefined && themeEffects.backdrop !== 'none';

  const renderSite = (site: SiteStatus) => {
    const switchId = `${idPrefix}-${site.id}`;
    const missingAccess = grants.missing.has(site.id);
    const declined = missingAccess && grants.declined === site.id;
    const needsAccess = missingAccess && site.enabled && !declined;

    return (
      <li key={site.id} className="ob-site" data-on={site.enabled ? 'true' : undefined}>
        <span className="ob-site-mark" aria-hidden="true">
          {getSiteMark(site.id, site.displayName)}
        </span>
        <div className="ob-site-meta">
          <div className="ob-site-name-row">
            <label className="ob-site-name" htmlFor={switchId}>
              {site.displayName}
            </label>
            {needsAccess && <Badge tone="warning">Needs access</Badge>}
          </div>
          <p className="ob-site-desc">{site.description}</p>
          {declined && (
            <p className="ob-access-note" role="status">
              Your browser didn't allow access to {site.displayName}, so it stays off.
            </p>
          )}
          {needsAccess && siteAccess?.request && (
            <p className="ob-access-note" role="status">
              <span>
                {NAME} needs your permission to run on {site.displayName}.
              </span>
              <button
                type="button"
                className="ob-btn ob-btn-sm"
                disabled={grants.granting === site.id}
                onClick={() => void grants.request(site.id)}
              >
                {grants.granting === site.id ? 'Asking…' : 'Allow access'}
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

  const renderThemeButton = (choice: OnboardingThemeChoice) => {
    const tag = choice === wornTheme && choice.document?.palette ? 'Current' : choice.tag;
    return (
      <button
        key={choice.id}
        type="button"
        className={choice.swatch ? 'ob-live' : 'ob-color'}
        title={choice.tagline}
        aria-pressed={selectedTheme === choice}
        disabled={saving}
        onClick={() => handleSelectTheme(choice)}
      >
        {choice.swatch ? (
          <span className="ob-live-art" aria-hidden="true" style={{ background: choice.swatch }} />
        ) : (
          <span
            className="ob-theme-dot"
            aria-hidden="true"
            style={{ background: dotFill(choice) }}
          />
        )}
        <span className="ob-theme-name">{choice.name}</span>
        {tag && <span className="ob-theme-tag">{tag}</span>}
      </button>
    );
  };

  const moon = <span className="ob-moon" aria-hidden="true" />;

  return (
    <div
      className="ob-shell"
      data-step={currentStep.id}
      data-mode={selectedMode}
      data-scene={hasScene ? 'true' : undefined}
    >
      <main ref={bodyRef} className="ob-body">
        <div className="ob-page">
          {hasScene && (
            <LiveScene
              key={selectedTheme.id}
              effects={themeEffects}
              palette={selectedTheme.document?.palette ?? null}
            />
          )}
          <header className="ob-header">
            <span className="ob-lockup">
              <BrandMark size={26} />
              <BrandWordmark height={18} />
            </span>
            <nav aria-label="Setup steps">
              <ol className="ob-steps">
                {STEPS.map((step, index) => (
                  <li key={step.id}>
                    <button
                      type="button"
                      className="ob-step-btn"
                      aria-label={`Step ${index + 1} of ${STEPS.length}: ${step.label}`}
                      aria-current={index === stepIndex ? 'step' : undefined}
                      title={step.label}
                      disabled={saving || index > stepIndex}
                      onClick={() => showStep(index)}
                    >
                      <span>{step.label}</span>
                    </button>
                    {index === stepIndex && <span className="ob-step-marker" aria-hidden="true" />}
                  </li>
                ))}
              </ol>
            </nav>
          </header>

          {currentStep.id !== 'mode' && moon}

          <div className="ob-content">
            {currentStep.id === 'welcome' && (
              <>
                <StepIntro
                  title={
                    <>
                      Your feed, <span className="ob-title-glow">minus the noise.</span>
                    </>
                  }
                >
                  You choose the sites, how quiet they get and how they look. {NAME} hides the ads,
                  suggested posts and clutter, and leaves you the people you follow.
                </StepIntro>
                <p className="ob-promise">
                  <UiIcon name="shield" size={16} />
                  No account and no tracking. Your settings stay in this browser.
                </p>
                {toolbarNote}
              </>
            )}

            {currentStep.id === 'sites' && (
              <>
                <StepIntro title="Where do you want some quiet?">
                  {NAME} works where the switch is on and leaves the rest alone. Change your mind
                  any time in Settings.
                </StepIntro>
                <ul className="ob-sites">
                  {productionSites.map(renderSite)}
                  {experimentalSites.length > 0 && (
                    <li className="ob-site ob-site-more">
                      <div className="ob-site-meta">
                        <label className="ob-site-name" htmlFor={expToggleId}>
                          Show sites we&apos;re still testing
                        </label>
                        <p className="ob-site-desc">
                          {NAME_LIST.format(experimentalSites.map((site) => site.displayName))} may
                          have rough edges.
                          {siteAccess?.request && ' Your browser asks permission for each.'}
                        </p>
                      </div>
                      <Switch
                        id={expToggleId}
                        checked={showExperimental}
                        ariaLabel="Show sites we're still testing"
                        onChange={handleToggleExperimental}
                      />
                    </li>
                  )}
                  {showExperimental && experimentalSites.map(renderSite)}
                </ul>
              </>
            )}

            {currentStep.id === 'mode' && (
              <>
                <StepIntro title="How quiet should it get?">
                  Each step down hides more. You can fine-tune any site later.
                </StepIntro>
                {/* Over the bars, which makes the choice look like the brand mark. */}
                {moon}
                <div className="ob-modes" role="group" aria-label="Mode">
                  {modes.map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      className="ob-mode"
                      data-mode={mode.id}
                      aria-pressed={selectedMode === mode.id}
                      aria-labelledby={`${idPrefix}-mode-${mode.id}`}
                      aria-describedby={`${idPrefix}-mode-${mode.id}-adds`}
                      onClick={() => setPickedMode(mode.id === 'custom' ? null : mode.id)}
                    >
                      <span id={`${idPrefix}-mode-${mode.id}`} className="ob-mode-label">
                        {mode.label}
                      </span>
                      <span id={`${idPrefix}-mode-${mode.id}-adds`} className="ob-mode-adds">
                        {mode.adds}
                      </span>
                    </button>
                  ))}
                </div>
                <p className="ob-mode-summary" aria-live="polite">
                  {selectedSummary}
                </p>
              </>
            )}

            {currentStep.id === 'theme' && (
              <>
                <StepIntro title="Want a change of scenery?">
                  Pick one look for all your sites. The top row moves. The bottom row only changes
                  colors.
                </StepIntro>
                <div className="ob-themes" role="group" aria-label="Theme">
                  <ScrollStrip ariaLabel="Live Themes" className="ob-theme-row">
                    {liveChoices.map(renderThemeButton)}
                  </ScrollStrip>
                  <ScrollStrip ariaLabel="Color themes" className="ob-theme-row">
                    {[...colorChoices].map(renderThemeButton)}
                  </ScrollStrip>
                </div>
              </>
            )}

            {currentStep.id === 'ready' && (
              <>
                <StepIntro title="That's it. Enjoy the quiet.">
                  {setupSummary(enabledSites.length, selectedMode, selectedTheme)}
                </StepIntro>

                {enabledSites.length > 0 && (
                  <section>
                    <h2 className="ob-subhead">Go see the difference</h2>
                    <div className="ob-launch-list">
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
                            <span className="ob-site-mark" aria-hidden="true">
                              {getSiteMark(site.id, site.displayName)}
                            </span>
                            {site.displayName}
                            <UiIcon name="externalLink" size={13} className="ob-launch-ext" />
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}

                {toolbarNote}

                {/* Left out of the App Store build, which has no support link. */}
                {SUPPORT_LINK_URL && (
                  <SupportAsk supportUrl={SUPPORT_LINK_URL} onOpenUrl={onOpenUrl} />
                )}
              </>
            )}
          </div>

          <Water />
        </div>
      </main>

      <footer className="ob-footer">
        {currentStep.id === 'theme' && saveError && (
          <p className="ob-save-error" role="alert">
            {saveError}
          </p>
        )}
        {currentStep.id === 'welcome' ? (
          <button type="button" className="ob-btn ob-btn-text" disabled={saving} onClick={onFinish}>
            Skip setup
          </button>
        ) : (
          <button
            type="button"
            className="ob-btn ob-btn-text"
            disabled={saving}
            onClick={() => showStep(stepIndex - 1)}
          >
            Back
          </button>
        )}
        <button
          type="button"
          className="ob-btn ob-btn-primary"
          disabled={saving}
          onClick={currentStep.id === 'ready' ? onFinish : goNext}
        >
          {saving ? 'Saving…' : currentStep.next}
        </button>
        {currentStep.id === 'ready' && (
          <button type="button" className="ob-btn ob-btn-text" onClick={onOpenSettings}>
            Open Settings
          </button>
        )}
      </footer>
    </div>
  );
}
