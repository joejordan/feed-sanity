import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { OptionValue } from '../../core/options';
import type { PopupTabState } from '../../core/platform';
import type { SiteSettingsClient, SiteStatus } from '../../core/site-settings';
import type { Store } from '../../core/storage';
import type { EffectsMode, LiveTheme } from '../../core/theme-effects/model';
import type { ThemeDocumentV1 } from '../../core/theming/document';
import type {
  GlobalThemeOverride,
  SavedThemeEntry,
  ThemeLibraryClient,
} from '../../core/theming/library';
import type { RecentThemeKey } from '../../core/theming/recent-themes';
import type { SavedVideoSpeed } from '../../sites/x/features/video-speed-model';
import type { DragHandleProps } from '../primitives';
import type { AnalyzedSavedTheme, LiveThemePreviewDepth } from './popup-theme-card';
import type { QuickControlSpec, SiteQuickConfig, StarterModeId } from './starter-modes';
import type { UnattachedSupportedTab } from './unsupported-tab-view';
import { NAME, WEBSITE_URL } from '../../../project';
import { CUSTOM_FILTERS_KEY, readFilters } from '../../core/filter-types';
import { createLogger } from '../../core/log';
import { detectActiveMode } from '../../core/onboarding';
import { createSiteSettings } from '../../core/site-settings';
import { isRecord, readStoreMany, watchStoreKey } from '../../core/storage';
import { loadLiveThemes, peekLiveThemes } from '../../core/theme-effects/load-live-themes';
import {
  DEFAULT_EFFECTS_MODE,
  getEffectsModeMeta,
  LIVE_THEME_METAS,
} from '../../core/theme-effects/model';
import {
  applyLiveTheme,
  applyThemeDocument,
  applyThemePreset,
  clearThemeEffects,
  DEFAULT_THEME_DOCUMENT,
  flipThemeColorScheme,
  hasEngineEffects,
  readThemeDocument,
  updateThemeEffects,
} from '../../core/theming/config';
import { analyzeThemeDocument, documentEffectsToConfig } from '../../core/theming/document';
import { createThemeLibrary, EMPTY_THEME_LIBRARY } from '../../core/theming/library';
import { findThemePreset } from '../../core/theming/presets';
import {
  RECENT_THEMES_KEY,
  readRecentThemes,
  withRecentTheme,
} from '../../core/theming/recent-themes';
import { THEME_DATA_KEY } from '../../core/theming/types';
import { SUPPORT_LINK_URL } from '../../platform/store-policy';
import {
  clampVideoSpeed,
  DEFAULT_VIDEO_SPEED,
  formatSpeedNumber,
  isNativeXSpeed,
  readSavedVideoSpeed,
  X_VIDEO_SPEED_KEY,
} from '../../sites/x/features/video-speed-model';
import {
  Badge,
  getSiteMark,
  SegmentedControl,
  SettingCard,
  SettingRow,
  Switch,
  Toast,
  UiIcon,
  useToast,
} from '../primitives';
import { useThemePreview } from '../use-theme-preview';
import { PopupThemeCard, useAnalyzedSavedThemes } from './popup-theme-card';
import {
  createQuickMuteFilter,
  diffStarterMode,
  evaluateBundleControl,
  formatHiddenOverrideSummary,
  getSiteQuickConfig,
  getVisibleControlKeys,
  hasCustomModeValue,
  previewControlModeDelta,
  readOption,
  stepOptionSpeed,
} from './starter-modes';
import { PopupBrandBar, PopupFooter, UnsupportedTabView } from './unsupported-tab-view';

export type { UnattachedSupportedTab } from './unsupported-tab-view';

const log = createLogger('quick-popup');
const TOAST_MS = 4500;

/** The pointer or focus reached the Live Themes rail, so one may be applied next. */
function warmLiveThemes(): void {
  void loadLiveThemes().catch(() => undefined);
}
const SPEED_STEP = 0.05;
const FINE_SPEED_STEP = 0.01;
const CONFIRM_HIDDEN_THRESHOLD = 2;

const MODE_STEP_LEVEL: Readonly<Record<StarterModeId, 1 | 2 | 3>> = {
  clean: 1,
  calm: 2,
  focus: 3,
};

function ModeStepBars({ level }: { readonly level: 1 | 2 | 3 }) {
  return (
    <span className="qp-mode-bars" aria-hidden="true">
      <span className="qp-mode-bar" data-on={level >= 1 ? 'true' : undefined} />
      <span className="qp-mode-bar" data-on={level >= 2 ? 'true' : undefined} />
      <span className="qp-mode-bar" data-on={level >= 3 ? 'true' : undefined} />
    </span>
  );
}

export interface QuickPopupProps {
  readonly store: Store;
  /** Active supported tab state, or `null` when opened on an unsupported page. */
  readonly activeTab: PopupTabState | null;
  /** Present when the active tab matches a supported site but could not connect (e.g. missing Safari/Chrome host permission). */
  readonly unattachedTab?: UnattachedSupportedTab | null;
  /** Requests host permission for `unattachedTab` and reconnects when granted. */
  readonly onRequestAccess?: () => Promise<boolean>;
  /** Retries connecting to `unattachedTab` without reloading. */
  readonly onRetryConnect?: () => void;
  /** Reloads `unattachedTab` so content scripts inject fresh. */
  readonly onReloadTab?: () => void;
  /** Optional caller-owned site settings client (reused by userscript runtime). */
  readonly siteSettings?: SiteSettingsClient;
  /** Optional caller-owned cross-site theme library client (reused by userscript runtime). */
  readonly themeLibrary?: ThemeLibraryClient;
  /** Optional callback notified whenever the active site's theme config loads or changes. */
  readonly onThemeChange?: (doc: ThemeDocumentV1, meta?: { readonly committed?: boolean }) => void;
  /** Optional callback for live hover/focus theme previews (`null` ends preview). */
  readonly onPreviewTheme?: (doc: ThemeDocumentV1 | null) => void;
  /** Opens the full Options dialog on the active tab, optionally jumping to `section`. */
  readonly onOpenSettings: (section?: string) => void;
  /** Opens a supported site URL (used in the unsupported-tab launcher). */
  readonly onOpenSiteUrl: (url: string) => void;
  /** Optional drag handle handlers (enabled for the on-page Userscript overlay). */
  readonly headerDragProps?: DragHandleProps;
  /** Optional close callback (rendered in the floating Userscript quick overlay). */
  readonly onClose?: () => void;
  /** Opens this menu in its own window; the button is left out when absent. */
  readonly onPopOut?: () => void;
}

function sameSiteStatuses(a: readonly SiteStatus[], b: readonly SiteStatus[]): boolean {
  return (
    a.length === b.length &&
    a.every((site, i) => site.id === b[i]?.id && site.enabled === b[i]?.enabled)
  );
}

interface ManagedClient {
  readonly ready: Promise<void>;
  readonly onChange: (listener: () => void) => () => void;
  readonly dispose?: () => void;
}

/** Subscribes to a caller-provided or self-owned reactive store client and disposes owned instances on unmount. */
function useOwnedClient<C extends ManagedClient>(
  store: Store,
  provided: C | undefined,
  create: (store: Store) => C,
  onSync: (client: C) => void,
) {
  const clientRef = useRef<C | undefined>(provided);
  const onSyncRef = useRef(onSync);
  onSyncRef.current = onSync;

  useEffect(() => {
    let alive = true;
    const owned = !provided;
    const client = provided ?? create(store);
    clientRef.current = client;
    if (owned) {
      onSyncRef.current(client);
    }

    const sync = (): void => {
      if (alive) {
        onSyncRef.current(client);
      }
    };
    const stopWatch = client.onChange(sync);
    void client.ready.then(sync);

    return () => {
      alive = false;
      stopWatch();
      if (owned) {
        client.dispose?.();
      }
      if (clientRef.current === client) {
        clientRef.current = undefined;
      }
    };
  }, [provided, store, create]);

  return clientRef;
}

function sameOptionMap(
  a: Readonly<Record<string, OptionValue>>,
  b: Readonly<Record<string, OptionValue>>,
): boolean {
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) {
    return false;
  }
  return keysA.every((k) => a[k] === b[k]);
}

function readOptionMap(raw: unknown): Record<string, OptionValue> {
  if (!isRecord(raw)) {
    return {};
  }
  const out: Record<string, OptionValue> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number') {
      out[key] = value;
    }
  }
  return out;
}

interface QuickMuteFormProps {
  readonly placeholder: string;
  readonly onSubmitTerm: (term: string) => void;
}

/** Isolated 1-line Quick Mute input so typing never re-renders the rest of the popup. */
function QuickMuteForm({ placeholder, onSubmitTerm }: QuickMuteFormProps) {
  const [draft, setDraft] = useState('');
  return (
    <form
      className="qp-mute-form"
      onSubmit={(event) => {
        event.preventDefault();
        const term = draft.trim();
        if (!term) {
          return;
        }
        setDraft('');
        onSubmitTerm(term);
      }}
    >
      <input
        type="text"
        className="qp-mute-input"
        aria-label="Quick mute keyword"
        placeholder={placeholder}
        value={draft}
        onChange={(event) => setDraft(event.currentTarget.value)}
      />
      <button type="submit" className="qp-btn primary" disabled={draft.trim() === ''}>
        Hide
      </button>
    </form>
  );
}

interface SpeedStepperRowProps {
  readonly title: string;
  readonly description: string;
  readonly valueLabel: string;
  readonly resetLabel: string;
  readonly decreaseTitle: string;
  readonly increaseTitle: string;
  readonly decreaseDisabled?: boolean;
  readonly increaseDisabled?: boolean;
  readonly onDecrease: (fine: boolean) => void;
  readonly onReset: () => void;
  readonly onIncrease: (fine: boolean) => void;
}

function SpeedStepperRow({
  title,
  description,
  valueLabel,
  resetLabel,
  decreaseTitle,
  increaseTitle,
  decreaseDisabled = false,
  increaseDisabled = false,
  onDecrease,
  onReset,
  onIncrease,
}: SpeedStepperRowProps) {
  return (
    <SettingRow title={title} description={description}>
      <div className="qp-stepper" role="group" aria-label="Video playback speed">
        <button
          type="button"
          className="qp-stepper-btn"
          aria-label="Decrease video speed"
          title={decreaseTitle}
          disabled={decreaseDisabled}
          onClick={(event) => onDecrease(event.shiftKey)}
        >
          −
        </button>
        <button
          type="button"
          className="qp-stepper-val"
          aria-label={`Reset playback speed to ${resetLabel}`}
          title={`Click to reset to ${resetLabel}`}
          onClick={onReset}
        >
          {valueLabel}
        </button>
        <button
          type="button"
          className="qp-stepper-btn"
          aria-label="Increase video speed"
          title={increaseTitle}
          disabled={increaseDisabled}
          onClick={(event) => onIncrease(event.shiftKey)}
        >
          +
        </button>
      </div>
    </SettingRow>
  );
}

interface SiteControlsSectionProps {
  readonly displayName: string;
  readonly siteConfig: SiteQuickConfig;
  readonly optionsMap: Readonly<Record<string, OptionValue>>;
  readonly videoSpeed: SavedVideoSpeed;
  readonly onPatchOptions: (
    patch: Readonly<Record<string, OptionValue>>,
    toastLabel?: string,
  ) => void;
  readonly onResetSite: () => void;
  readonly onStepVideoSpeed: (delta: number) => void;
  readonly onResetVideoSpeed: () => void;
}

/** Isolated Mode + Quick Controls section so hovering modes never re-renders the Theme card. */
function SiteControlsSection({
  displayName,
  siteConfig,
  optionsMap,
  videoSpeed,
  onPatchOptions,
  onResetSite,
  onStepVideoSpeed,
  onResetVideoSpeed,
}: SiteControlsSectionProps) {
  const toggleIdPrefix = useId();
  const [hoveredMode, setHoveredMode] = useState<StarterModeId | null>(null);
  const [pendingMode, setPendingMode] = useState<StarterModeId | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);

  const visibleControlKeys = useMemo(
    () => getVisibleControlKeys(siteConfig.controls),
    [siteConfig],
  );

  const modeOptions = useMemo(
    () =>
      siteConfig.modes.map((m) => ({
        value: m.id,
        label: m.label,
        icon: <ModeStepBars level={MODE_STEP_LEVEL[m.id]} />,
      })),
    [siteConfig],
  );

  const { activeMode, activeModeSpec, isCustomized } = useMemo(() => {
    const active = detectActiveMode(siteConfig.modes, optionsMap, siteConfig.modeDefaults);
    return {
      activeMode: active,
      activeModeSpec: siteConfig.modes.find((m) => m.id === active),
      isCustomized: active === null && hasCustomModeValue(optionsMap, siteConfig.modeDefaults),
    };
  }, [siteConfig, optionsMap]);

  const pendingModeSpec =
    isCustomized && pendingMode ? siteConfig.modes.find((m) => m.id === pendingMode) : undefined;

  const pendingDiff = useMemo(
    () =>
      pendingModeSpec
        ? diffStarterMode(
            pendingModeSpec,
            optionsMap,
            siteConfig.modeDefaults,
            visibleControlKeys,
            siteConfig.optionLabels,
          )
        : null,
    [pendingModeSpec, optionsMap, siteConfig, visibleControlKeys],
  );

  // Clear stale confirmation if external option updates leave Custom or drop below threshold.
  useEffect(() => {
    if (
      pendingMode !== null &&
      (!isCustomized ||
        (pendingDiff !== null && pendingDiff.hiddenCustomOverrides < CONFIRM_HIDDEN_THRESHOLD))
    ) {
      setPendingMode(null);
    }
  }, [pendingMode, isCustomized, pendingDiff]);

  const hoveredModeSpec =
    !pendingModeSpec && hoveredMode
      ? siteConfig.modes.find((m) => m.id === hoveredMode)
      : undefined;
  const previewModeSpec =
    pendingModeSpec ??
    (hoveredModeSpec && hoveredModeSpec.id !== activeMode ? hoveredModeSpec : undefined);

  const projectedOptions = useMemo<Readonly<Record<string, OptionValue>> | null>(
    () =>
      previewModeSpec
        ? { ...optionsMap, ...siteConfig.modeDefaults, ...previewModeSpec.patch }
        : null,
    [previewModeSpec, optionsMap, siteConfig.modeDefaults],
  );

  const applyStarterMode = (modeId: StarterModeId): void => {
    const mode = siteConfig.modes.find((m) => m.id === modeId);
    if (mode) {
      setPendingMode(null);
      setHoveredMode(null);
      setConfirmingReset(false);
      onPatchOptions({ ...siteConfig.modeDefaults, ...mode.patch }, `${mode.label} mode applied`);
    }
  };

  const handleModeSelect = (modeId: StarterModeId): void => {
    const mode = siteConfig.modes.find((m) => m.id === modeId);
    if (!mode) {
      return;
    }
    if (!isCustomized || pendingModeSpec?.id === modeId) {
      applyStarterMode(modeId);
      return;
    }
    const diff = diffStarterMode(
      mode,
      optionsMap,
      siteConfig.modeDefaults,
      visibleControlKeys,
      siteConfig.optionLabels,
    );
    if (diff.hiddenCustomOverrides < CONFIRM_HIDDEN_THRESHOLD) {
      applyStarterMode(modeId);
      return;
    }
    setHoveredMode(null);
    setConfirmingReset(false);
    setPendingMode(modeId);
  };

  const handleModePreview = (modeId: StarterModeId | null): void => {
    if (modeId === null) {
      setHoveredMode(null);
      return;
    }
    if (pendingModeSpec) {
      return;
    }
    setHoveredMode(modeId === activeMode ? null : modeId);
  };

  let idleModeHint = `Pick a mode for ${displayName}`;
  if (hoveredModeSpec) {
    idleModeHint = hoveredModeSpec.summary;
  } else if (activeModeSpec) {
    idleModeHint = activeModeSpec.summary;
  } else if (isCustomized) {
    idleModeHint = 'Custom setup · Hover a mode to preview changes';
  }
  let modeHintContent = <span className="qp-mode-hint-text">{idleModeHint}</span>;
  if (pendingModeSpec && pendingDiff) {
    const overrideSummary = formatHiddenOverrideSummary(pendingDiff.hiddenOverrideLabels);
    const detail = overrideSummary
      ? `also resets ${overrideSummary}`
      : `changes ${pendingDiff.totalChanges} ${pendingDiff.totalChanges === 1 ? 'setting' : 'settings'}`;
    modeHintContent = (
      <>
        <span className="qp-mode-hint-text">
          {pendingModeSpec.label}: {detail}
        </span>
        <span className="qp-mode-confirm-actions">
          <button
            type="button"
            className="qp-link-btn accent"
            onClick={() => applyStarterMode(pendingModeSpec.id)}
          >
            Apply
          </button>
          <button type="button" className="qp-link-btn" onClick={() => setPendingMode(null)}>
            Cancel
          </button>
        </span>
      </>
    );
  }

  const renderQuickControl = (control: QuickControlSpec) => {
    const bundleEval =
      control.kind === 'bundle' ? evaluateBundleControl(control, optionsMap) : undefined;
    const delta = projectedOptions
      ? previewControlModeDelta(control, projectedOptions, optionsMap, bundleEval)
      : null;
    const deltaNode = delta ? (
      <span className="qp-row-delta" data-tone={delta.tone}>
        {delta.label}
      </span>
    ) : null;

    if (control.kind === 'toggle') {
      const checked = readOption(optionsMap, control.key, control.defaultValue);
      const switchId = `${toggleIdPrefix}-${control.id}`;
      return (
        <SettingRow
          key={control.id}
          title={control.label}
          description={control.description}
          badge={deltaNode}
          htmlFor={switchId}
        >
          <Switch
            id={switchId}
            checked={checked}
            ariaLabel={control.label}
            onChange={(next) => {
              setPendingMode(null);
              setConfirmingReset(false);
              onPatchOptions({ [control.key]: next });
            }}
          />
        </SettingRow>
      );
    }

    if (control.kind === 'bundle' && bundleEval) {
      const switchId = `${toggleIdPrefix}-${control.id}`;
      const partialNode =
        bundleEval.state === 'partial' ? (
          <span className="qp-row-partial">
            {bundleEval.activeCount}/{bundleEval.totalCount}
          </span>
        ) : null;
      return (
        <SettingRow
          key={control.id}
          title={control.label}
          description={control.description}
          badge={deltaNode ?? partialNode}
          htmlFor={switchId}
        >
          <Switch
            id={switchId}
            checked={bundleEval.state === 'on'}
            indeterminate={bundleEval.state === 'partial'}
            ariaLabel={control.label}
            onChange={(next) => {
              setPendingMode(null);
              setConfirmingReset(false);
              onPatchOptions(next ? control.onPatch : control.offPatch);
            }}
          />
        </SettingRow>
      );
    }

    if (control.kind !== 'choice') {
      return null;
    }

    const currentValue = readOption(optionsMap, control.key, control.defaultValue);
    const matchedChoice = control.choices.find((choice) => choice.value === currentValue)?.value;
    const otherLabel =
      matchedChoice === undefined
        ? (control.otherLabels?.[currentValue] ?? currentValue)
        : undefined;
    const otherNode = otherLabel ? <span className="qp-row-partial">{otherLabel}</span> : null;
    return (
      <SettingRow
        key={control.id}
        title={control.label}
        description={control.description}
        badge={deltaNode ?? otherNode}
      >
        <SegmentedControl
          ariaLabel={control.label}
          compact
          value={matchedChoice ?? null}
          options={control.choices}
          onChange={(next) => {
            setPendingMode(null);
            setConfirmingReset(false);
            onPatchOptions({ [control.key]: next });
          }}
        />
      </SettingRow>
    );
  };

  const renderVideoSpeedRow = () => {
    const speedCfg = siteConfig.videoSpeed;
    if (!speedCfg) {
      return null;
    }
    if (speedCfg.kind === 'x-saved') {
      if (optionsMap.x_video_speed === false) {
        return null;
      }
      return (
        <SpeedStepperRow
          title="Video speed"
          description="Custom playback rate across X videos"
          valueLabel={`${formatSpeedNumber(videoSpeed.rate)}×`}
          resetLabel="1×"
          decreaseTitle="Decrease speed (Shift for 0.01×)"
          increaseTitle="Increase speed (Shift for 0.01×)"
          onDecrease={(fine) => onStepVideoSpeed(-(fine ? FINE_SPEED_STEP : SPEED_STEP))}
          onReset={onResetVideoSpeed}
          onIncrease={(fine) => onStepVideoSpeed(fine ? FINE_SPEED_STEP : SPEED_STEP)}
        />
      );
    }

    const currentVal = readOption(optionsMap, speedCfg.key, speedCfg.defaultValue);
    const currentLabel =
      currentVal === speedCfg.defaultValue
        ? speedCfg.defaultLabel
        : (speedCfg.steps.find((s) => s.value === currentVal)?.label ?? currentVal);
    return (
      <SpeedStepperRow
        title="Playback speed"
        description="Default speed on Watch videos"
        valueLabel={currentLabel}
        resetLabel={speedCfg.defaultLabel}
        decreaseTitle="Decrease playback speed"
        increaseTitle="Increase playback speed"
        decreaseDisabled={currentVal === speedCfg.steps[0]?.value}
        increaseDisabled={currentVal === speedCfg.steps.at(-1)?.value}
        onDecrease={() =>
          onPatchOptions({ [speedCfg.key]: stepOptionSpeed(speedCfg, currentVal, -1) })
        }
        onReset={() => {
          if (currentVal !== speedCfg.defaultValue) {
            onPatchOptions(
              { [speedCfg.key]: speedCfg.defaultValue },
              `Playback speed reset to ${speedCfg.defaultLabel}`,
            );
          }
        }}
        onIncrease={() =>
          onPatchOptions({ [speedCfg.key]: stepOptionSpeed(speedCfg, currentVal, 1) })
        }
      />
    );
  };

  return (
    <>
      <div className="qp-mode-wrap" data-custom={isCustomized ? 'true' : undefined}>
        <div className="fs-kicker-row">
          <h4 className="fs-kicker">Mode</h4>
          {isCustomized && <Badge tone="accent">Custom</Badge>}
        </div>
        <SegmentedControl
          ariaLabel={`${displayName} mode`}
          fullWidth
          value={activeMode}
          armedValue={pendingModeSpec?.id ?? null}
          options={modeOptions}
          onChange={handleModeSelect}
          onPreview={handleModePreview}
        />
        <div className="qp-mode-hint" role={pendingModeSpec ? 'status' : undefined}>
          {modeHintContent}
        </div>
      </div>

      <SettingCard
        title="Quick Controls"
        action={
          <button
            type="button"
            className="qp-link-btn"
            aria-label={`Reset ${displayName} to defaults`}
            title={`Reset all ${displayName} options, filters & theme to defaults`}
            aria-expanded={confirmingReset}
            onClick={() => {
              setPendingMode(null);
              setHoveredMode(null);
              setConfirmingReset((open) => !open);
            }}
          >
            Reset
          </button>
        }
      >
        {confirmingReset && (
          <div className="qp-reset-confirm" role="alert">
            <span className="qp-reset-confirm-text">
              Reset all {displayName} options, filters &amp; theme?
            </span>
            <span className="qp-mode-confirm-actions">
              <button
                type="button"
                className="qp-link-btn danger"
                onClick={() => {
                  setConfirmingReset(false);
                  onResetSite();
                }}
              >
                Reset all
              </button>
              <button
                type="button"
                className="qp-link-btn"
                onClick={() => setConfirmingReset(false)}
              >
                Cancel
              </button>
            </span>
          </div>
        )}
        {siteConfig.controls.map(renderQuickControl)}
        {renderVideoSpeedRow()}
      </SettingCard>
    </>
  );
}

interface ActiveTabViewProps {
  readonly store: Store;
  readonly activeTab: PopupTabState;
  readonly siteConfig: SiteQuickConfig;
  readonly siteEnabled: boolean;
  readonly hoverPreviewEnabled: boolean;
  readonly effectsMode: EffectsMode;
  readonly onChangeEffectsMode: (mode: EffectsMode) => void;
  readonly savedThemes: readonly AnalyzedSavedTheme[];
  readonly recentThemes: readonly RecentThemeKey[];
  /** False until the recently applied list has loaded. */
  readonly recentThemesLoaded: boolean;
  readonly onThemeApplied: (key: RecentThemeKey) => void;
  readonly headerActions: ReactNode;
  readonly toastEl: ReactNode;
  readonly notify: (message: string, onUndo?: () => void) => void;
  readonly onThemeChange?: QuickPopupProps['onThemeChange'];
  readonly onPreviewTheme?: QuickPopupProps['onPreviewTheme'];
  readonly onSetSiteEnabled: (siteId: string, enabled: boolean) => void;
  readonly onOpenSettings: (section?: string) => void;
  readonly onOpenSiteUrl: (url: string) => void;
  readonly headerDragProps?: DragHandleProps;
}

function ActiveTabView({
  store,
  activeTab,
  siteConfig,
  siteEnabled,
  hoverPreviewEnabled,
  effectsMode,
  onChangeEffectsMode,
  savedThemes,
  recentThemes,
  recentThemesLoaded,
  onThemeApplied,
  headerActions,
  toastEl,
  notify,
  onThemeChange,
  onPreviewTheme,
  onSetSiteEnabled,
  onOpenSettings,
  onOpenSiteUrl,
  headerDragProps,
}: ActiveTabViewProps) {
  const [optionsMap, setOptionsMap] = useState<Record<string, OptionValue>>({});
  const [theme, setTheme] = useState<ThemeDocumentV1>(() => readThemeDocument(undefined));
  const [themeLoaded, setThemeLoaded] = useState(false);
  const [videoSpeed, setVideoSpeed] = useState<SavedVideoSpeed>(() => ({ ...DEFAULT_VIDEO_SPEED }));

  const mountedRef = useRef(true);
  const onThemeChangeRef = useRef(onThemeChange);
  onThemeChangeRef.current = onThemeChange;
  const onPreviewThemeRef = useRef(onPreviewTheme);
  onPreviewThemeRef.current = onPreviewTheme;
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingSavesRef = useRef(new Map<string, number>());
  const dirtyKeysRef = useRef(new Set<string>());
  /** Counts theme changes, so a Live Theme that finishes loading late can tell it was overtaken. */
  const themeChangeCountRef = useRef(0);

  const optionsKey = `${activeTab.storagePrefix}/options`;
  const themeKey = `${activeTab.storagePrefix}/${THEME_DATA_KEY}`;
  const filtersKey = `${activeTab.storagePrefix}/${CUSTOM_FILTERS_KEY}`;
  const locatorsKey = `${activeTab.storagePrefix}/${siteConfig.locatorKey}`;
  const readHistoryKey = siteConfig.readHistoryKey
    ? `${activeTab.storagePrefix}/${siteConfig.readHistoryKey}`
    : null;
  const speedKey =
    siteConfig.videoSpeed?.kind === 'x-saved'
      ? `${activeTab.storagePrefix}/${X_VIDEO_SPEED_KEY}`
      : null;

  const syncTheme = useCallback((next: ThemeDocumentV1, committed = false): void => {
    if (!mountedRef.current) {
      return;
    }
    setTheme(next);
    onThemeChangeRef.current?.(next, committed ? { committed: true } : undefined);
  }, []);

  const hoverPreview = useThemePreview(theme, onPreviewTheme, siteEnabled && hoverPreviewEnabled);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** Serializes writes per popup while suppressing self-echoes on `keys` and isolating per-key hydration. */
  const enqueueWriteMany = (keys: readonly string[], task: () => Promise<void>): void => {
    const saves = pendingSavesRef.current;
    for (const key of keys) {
      dirtyKeysRef.current.add(key);
      saves.set(key, (saves.get(key) ?? 0) + 1);
    }
    writeQueueRef.current = writeQueueRef.current
      .then(async () => {
        try {
          await task();
        } finally {
          for (const key of keys) {
            const remaining = (saves.get(key) ?? 1) - 1;
            if (remaining <= 0) {
              saves.delete(key);
            } else {
              saves.set(key, remaining);
            }
          }
        }
      })
      .catch((error: unknown) => log.error('could not save quick popup change', error));
  };

  const enqueueWrite = (key: string, task: () => Promise<void>): void => {
    enqueueWriteMany([key], task);
  };

  useEffect(() => {
    let alive = true;
    const dirtyKeys = new Set<string>();
    dirtyKeysRef.current = dirtyKeys;
    const keys = speedKey ? [optionsKey, themeKey, speedKey] : [optionsKey, themeKey];

    void readStoreMany(store, keys)
      .then((loaded) => {
        if (!alive) {
          return;
        }
        if (!dirtyKeys.has(optionsKey)) {
          const loadedOptions = readOptionMap(loaded[optionsKey]);
          setOptionsMap(loadedOptions);
        }
        if (!dirtyKeys.has(themeKey)) {
          syncTheme(readThemeDocument(loaded[themeKey]));
        }
        if (speedKey && !dirtyKeys.has(speedKey)) {
          setVideoSpeed(readSavedVideoSpeed(loaded[speedKey]));
        }
      })
      .catch((error: unknown) => log.error('could not load quick popup state', error))
      .finally(() => {
        if (alive) {
          setThemeLoaded(true);
        }
      });

    const watchKey = (key: string, onExternal: (next: unknown) => void): (() => void) =>
      watchStoreKey(store, key, (next) => {
        if (alive && (pendingSavesRef.current.get(key) ?? 0) === 0) {
          dirtyKeys.add(key);
          onExternal(next);
        }
      });

    const unsubs = [
      watchKey(optionsKey, (next) => setOptionsMap(readOptionMap(next))),
      watchKey(themeKey, (next) => syncTheme(readThemeDocument(next))),
      ...(speedKey ? [watchKey(speedKey, (next) => setVideoSpeed(readSavedVideoSpeed(next)))] : []),
    ];

    return () => {
      alive = false;
      themeChangeCountRef.current += 1;
      for (const unsub of unsubs) {
        unsub();
      }
    };
  }, [optionsKey, themeKey, speedKey, store, syncTheme]);

  const activeThemeFingerprint = useMemo(
    () => (savedThemes.length > 0 ? analyzeThemeDocument(theme).fingerprint : ''),
    [savedThemes.length, theme],
  );

  const patchOptions = (
    patch: Readonly<Record<string, OptionValue>>,
    toastLabel?: string,
  ): void => {
    const patchKeys = Object.keys(patch);
    let previousValues: Record<string, OptionValue | undefined> = {};
    setOptionsMap((current) => ({ ...current, ...patch }));
    enqueueWrite(optionsKey, async () => {
      const latest = readOptionMap(await store.get(optionsKey));
      previousValues = {};
      for (const k of patchKeys) {
        previousValues[k] = Object.hasOwn(latest, k) ? latest[k] : undefined;
      }
      const next = { ...latest, ...patch };
      await store.set(optionsKey, next);
      if (mountedRef.current) {
        setOptionsMap((prev) => (sameOptionMap(prev, next) ? prev : next));
      }
    });
    if (toastLabel) {
      notify(toastLabel, () => {
        enqueueWrite(optionsKey, async () => {
          const latest = readOptionMap(await store.get(optionsKey));
          const restored: Record<string, OptionValue> = {};
          for (const [k, v] of Object.entries(latest)) {
            if (!Object.hasOwn(previousValues, k)) {
              restored[k] = v;
            }
          }
          for (const k of patchKeys) {
            const prev = previousValues[k];
            if (prev !== undefined) {
              restored[k] = prev;
            }
          }
          await store.set(optionsKey, restored);
          if (mountedRef.current) {
            setOptionsMap(restored);
          }
        });
      });
    }
  };

  const updateThemeDocument = (
    transform: (current: ThemeDocumentV1) => ThemeDocumentV1,
    toastLabel: string,
  ): void => {
    themeChangeCountRef.current += 1;
    const hadPreview = hoverPreview.markCommitted();
    let previous: ThemeDocumentV1 = theme;
    const optimistic = transform(theme);
    const optimisticJson = JSON.stringify(optimistic);
    syncTheme(optimistic, true);
    enqueueWrite(themeKey, async () => {
      try {
        const latest = readThemeDocument(await store.get(themeKey));
        previous = latest;
        const next = transform(latest);
        const nextJson = JSON.stringify(next);
        const unchanged = nextJson === JSON.stringify(latest);
        await store.set(themeKey, next);
        if (nextJson !== optimisticJson) {
          syncTheme(next, true);
        }
        if (hadPreview && unchanged && !hoverPreview.isActive()) {
          onPreviewThemeRef.current?.(null);
        }
      } catch (error: unknown) {
        syncTheme(previous, true);
        if (hadPreview && !hoverPreview.isActive()) {
          onPreviewThemeRef.current?.(null);
        }
        throw error;
      }
    });
    notify(toastLabel, () => {
      hoverPreview.markCommitted();
      enqueueWrite(themeKey, async () => {
        await store.set(themeKey, previous);
        syncTheme(previous, true);
      });
    });
  };

  const applyQuickTheme = (presetId: string): void => {
    const label =
      presetId === 'default' ? 'Site Default' : (findThemePreset(presetId)?.name ?? presetId);
    const hasFx =
      Boolean(documentEffectsToConfig(theme.effects)) || hasEngineEffects(theme.engineSpec);
    const suffix = hasFx ? ' (FX cleared)' : '';
    updateThemeDocument(
      (current) => applyThemePreset(current, presetId),
      `Theme: ${label}${suffix}`,
    );
    if (presetId !== 'default') {
      onThemeApplied(`preset:${presetId}`);
    }
  };

  const updateThemeDocumentRef = useRef(updateThemeDocument);
  updateThemeDocumentRef.current = updateThemeDocument;

  const applyLiveThemeById = (liveThemeId: string): void => {
    const requestedAt = ++themeChangeCountRef.current;
    const apply = (liveThemes: readonly LiveTheme[]): void => {
      const liveTheme = liveThemes.find((item) => item.id === liveThemeId);
      // A theme chosen while the shaders were loading wins over this one.
      if (!liveTheme || !mountedRef.current || themeChangeCountRef.current !== requestedAt) {
        return;
      }
      // The shaders may have just finished loading, so apply through the latest render.
      updateThemeDocumentRef.current(
        (current) => applyLiveTheme(current, liveTheme),
        `Theme: ${liveTheme.name}`,
      );
      onThemeApplied(`live:${liveThemeId}`);
    };
    const loaded = peekLiveThemes();
    if (loaded) {
      apply(loaded);
      return;
    }
    void loadLiveThemes()
      .then(apply)
      .catch((error: unknown) => log.error('could not load Live Themes', error));
  };

  const previewLiveTheme = (liveThemeId: string, depth: LiveThemePreviewDepth): void => {
    if (depth === 'palette') {
      const presetId = LIVE_THEME_METAS.find((item) => item.id === liveThemeId)?.preset;
      if (presetId) {
        hoverPreview.preview(`live-palette:${liveThemeId}`, () =>
          applyThemePreset(theme, presetId),
        );
      }
      return;
    }
    // The scene needs the shaders; if they are still loading, the colors stay up.
    const liveTheme = peekLiveThemes()?.find((item) => item.id === liveThemeId);
    if (liveTheme) {
      hoverPreview.preview(`live:${liveThemeId}`, () => applyLiveTheme(theme, liveTheme));
    }
  };

  const applySavedTheme = (entry: SavedThemeEntry): void => {
    updateThemeDocument(
      () => applyThemeDocument(entry.document),
      `Theme: ${entry.document.meta.name}`,
    );
  };

  const flipPalettePolarity = (): void => {
    if (!theme.palette) {
      return;
    }
    const nextScheme = theme.palette.colorScheme === 'dark' ? 'light' : 'dark';
    updateThemeDocument(
      (current) => flipThemeColorScheme(current),
      nextScheme === 'light' ? 'Switched to light palette' : 'Switched to dark palette',
    );
  };

  const toggleBackdropMotion = (): void => {
    const activeEffects = documentEffectsToConfig(theme.effects);
    if (!activeEffects) {
      return;
    }
    const nextPaused = !activeEffects.paused;
    updateThemeDocument(
      (current) => {
        if (!documentEffectsToConfig(current.effects)) {
          return current;
        }
        return updateThemeEffects(current, { paused: nextPaused });
      },
      nextPaused ? 'Background motion paused' : 'Background motion resumed',
    );
  };

  const clearStudioEffects = (): void => {
    if (!documentEffectsToConfig(theme.effects) && !hasEngineEffects(theme.engineSpec)) {
      return;
    }
    updateThemeDocument((current) => clearThemeEffects(current), 'Studio effects off');
  };

  const stepVideoSpeed = (delta: number): void => {
    if (!speedKey) {
      return;
    }
    const optimisticRate = clampVideoSpeed(videoSpeed.rate + delta);
    setVideoSpeed({ rate: optimisticRate, custom: !isNativeXSpeed(optimisticRate) });
    enqueueWrite(speedKey, async () => {
      const latest = readSavedVideoSpeed(await store.get(speedKey));
      const nextRate = clampVideoSpeed(latest.rate + delta);
      const next: SavedVideoSpeed = { rate: nextRate, custom: !isNativeXSpeed(nextRate) };
      await store.set(speedKey, next);
      if (mountedRef.current) {
        setVideoSpeed((prev) =>
          prev.rate === next.rate && prev.custom === next.custom ? prev : next,
        );
      }
    });
  };

  const resetVideoSpeed = (): void => {
    if (!speedKey || videoSpeed.rate === 1) {
      return;
    }
    let previous = videoSpeed;
    const next: SavedVideoSpeed = { rate: 1, custom: false };
    setVideoSpeed(next);
    enqueueWrite(speedKey, async () => {
      previous = readSavedVideoSpeed(await store.get(speedKey));
      await store.set(speedKey, next);
    });
    notify('Video speed reset to 1×', () => {
      setVideoSpeed(previous);
      enqueueWrite(speedKey, async () => {
        await store.set(speedKey, previous);
      });
    });
  };

  const resetSiteToDefaults = (): void => {
    themeChangeCountRef.current += 1;
    const hadPreview = hoverPreview.markCommitted();
    const defaultTheme: ThemeDocumentV1 = { ...DEFAULT_THEME_DOCUMENT };
    const defaultSpeed: SavedVideoSpeed = { ...DEFAULT_VIDEO_SPEED };
    const resetEntries: Array<readonly [key: string, value: unknown]> = [
      [optionsKey, {}],
      [filtersKey, []],
      [themeKey, defaultTheme],
      [locatorsKey, {}],
      ...(readHistoryKey ? [[readHistoryKey, {}] as const] : []),
      ...(speedKey ? [[speedKey, defaultSpeed] as const] : []),
    ];
    const allKeys = resetEntries.map(([key]) => key);
    let previousSnapshot: Record<string, unknown> = {};
    let snapshotLoaded = false;

    setOptionsMap({});
    syncTheme(defaultTheme, true);
    if (speedKey) {
      setVideoSpeed(defaultSpeed);
    }

    enqueueWriteMany(allKeys, async () => {
      previousSnapshot = await readStoreMany(store, allKeys);
      snapshotLoaded = true;
      await Promise.all(resetEntries.map(([key, value]) => store.set(key, value)));
      if (hadPreview && !hoverPreview.isActive()) {
        onPreviewThemeRef.current?.(null);
      }
    });

    notify(`Reset all ${activeTab.displayName} settings to defaults`, () => {
      themeChangeCountRef.current += 1;
      hoverPreview.markCommitted();
      enqueueWriteMany(allKeys, async () => {
        if (!snapshotLoaded) {
          return;
        }
        await Promise.all(
          resetEntries.map(([key, fallback]) =>
            store.set(key, previousSnapshot[key] === undefined ? fallback : previousSnapshot[key]),
          ),
        );
        if (mountedRef.current) {
          setOptionsMap(readOptionMap(previousSnapshot[optionsKey]));
          syncTheme(readThemeDocument(previousSnapshot[themeKey]), true);
          if (speedKey) {
            setVideoSpeed(readSavedVideoSpeed(previousSnapshot[speedKey]));
          }
        }
      });
    });
  };

  const handleQuickMute = (term: string): void => {
    const created = createQuickMuteFilter(term, activeTab.siteId);
    if (!created) {
      return;
    }
    enqueueWrite(filtersKey, async () => {
      const existing = readFilters(await store.get(filtersKey));
      await store.set(filtersKey, [...existing, created]);
    });
    notify(`Muted "${term}"`, () => {
      enqueueWrite(filtersKey, async () => {
        const current = readFilters(await store.get(filtersKey));
        const next = current.filter((item) => item.id !== created.id);
        if (next.length !== current.length) {
          await store.set(filtersKey, next);
        }
      });
    });
  };

  let statusText = 'Paused here';
  if (siteEnabled) {
    statusText =
      activeTab.hiddenCount > 0
        ? `Active · ${activeTab.hiddenCount} hidden here`
        : 'Active on this tab';
  }

  const dragAttrs = headerDragProps
    ? {
        'data-draggable': 'true' as const,
        title: 'Drag to move · Double-click to reset',
        ...headerDragProps,
      }
    : undefined;

  const supportUrl = SUPPORT_LINK_URL;
  return (
    <div className="qp-root" role="region" aria-label={`${activeTab.displayName} quick controls`}>
      <PopupBrandBar
        {...(dragAttrs ? { dragAttrs, showGrip: true } : {})}
        headerActions={headerActions}
        onOpenWebsite={() => onOpenSiteUrl(WEBSITE_URL)}
        {...(supportUrl ? { onSupport: () => onOpenSiteUrl(supportUrl) } : {})}
      />

      <header className="qp-header" {...dragAttrs}>
        <div className="qp-identity">
          <span className="qp-mark" aria-hidden="true">
            {getSiteMark(activeTab.siteId, activeTab.displayName)}
          </span>
          <div className="qp-meta">
            <h1 className="qp-title">{activeTab.displayName}</h1>
            <span className="qp-status">
              <span
                className="qp-dot"
                data-paused={siteEnabled ? undefined : 'true'}
                aria-hidden="true"
              />
              {statusText}
            </span>
          </div>
        </div>
        <Switch
          checked={siteEnabled}
          ariaLabel={`Enable ${NAME} on ${activeTab.displayName}`}
          onChange={(next) => onSetSiteEnabled(activeTab.siteId, next)}
        />
      </header>

      <div className="qp-body" data-paused={siteEnabled ? undefined : 'true'}>
        {!siteEnabled && (
          <div className="qp-paused-banner" role="status">
            {NAME} is paused on {activeTab.displayName}. Turn the switch above back on to resume
            filtering and theming.
          </div>
        )}
        {siteEnabled && (activeTab.failed || activeTab.guardTripped) && (
          <div className="qp-alert-banner" role="alert">
            <span>
              {activeTab.failed
                ? `A feature stopped with errors on ${activeTab.displayName}.`
                : 'Feed filters auto-paused to prevent rate-limiting (ads stay blocked).'}
            </span>
            <button
              type="button"
              className="qp-btn qp-alert-btn"
              onClick={() => onOpenSettings('Diagnostics')}
            >
              Diagnostics
            </button>
          </div>
        )}

        <SiteControlsSection
          displayName={activeTab.displayName}
          siteConfig={siteConfig}
          optionsMap={optionsMap}
          videoSpeed={videoSpeed}
          onPatchOptions={patchOptions}
          onResetSite={resetSiteToDefaults}
          onStepVideoSpeed={stepVideoSpeed}
          onResetVideoSpeed={resetVideoSpeed}
        />

        <PopupThemeCard
          theme={theme}
          savedThemes={savedThemes}
          activeFingerprint={activeThemeFingerprint}
          recentThemes={recentThemes}
          ready={themeLoaded && recentThemesLoaded}
          previewEnabled={siteEnabled && hoverPreviewEnabled && Boolean(onPreviewTheme)}
          onApplyQuickTheme={applyQuickTheme}
          onPreviewQuickTheme={(presetId) =>
            hoverPreview.preview(`preset:${presetId}`, () => applyThemePreset(theme, presetId))
          }
          onApplyLiveTheme={applyLiveThemeById}
          onPreviewLiveTheme={previewLiveTheme}
          onWarmLiveThemes={warmLiveThemes}
          onApplySavedTheme={applySavedTheme}
          onPreviewSavedTheme={(item) =>
            hoverPreview.previewDocument(
              `saved:${item.entry.id}`,
              item.entry.document,
              activeThemeFingerprint !== '' && item.fingerprint === activeThemeFingerprint,
            )
          }
          onClearPreview={hoverPreview.clear}
          onFlipPolarity={flipPalettePolarity}
          onToggleMotion={toggleBackdropMotion}
          effectsMode={effectsMode}
          onChangeEffectsMode={onChangeEffectsMode}
          onClearEffects={clearStudioEffects}
          onOpenThemeStudio={() => onOpenSettings('Appearance')}
        />

        {/* No title: the field says what it does, and the Theme card needs the height. */}
        <SettingCard>
          <QuickMuteForm
            placeholder={siteConfig.quickMutePlaceholder}
            onSubmitTerm={handleQuickMute}
          />
        </SettingCard>
      </div>

      {toastEl}

      <PopupFooter
        settingsLabel={`All ${activeTab.displayName} settings`}
        settingsSection={siteConfig.filterSection}
        onOpenSettings={onOpenSettings}
      />
    </div>
  );
}

/**
 * Shared Quick Control Center rendered inside both the browser extension
 * toolbar popup (`popup.html`) and the Userscript quick-controls overlay.
 */
export function QuickPopup({
  store,
  activeTab,
  unattachedTab,
  onRequestAccess,
  onRetryConnect,
  onReloadTab,
  siteSettings: providedSiteSettings,
  themeLibrary: providedThemeLibrary,
  onThemeChange,
  onPreviewTheme,
  onOpenSettings,
  onOpenSiteUrl,
  headerDragProps,
  onClose,
  onPopOut,
}: QuickPopupProps) {
  const [sites, setSites] = useState<SiteStatus[]>(() => providedSiteSettings?.list() ?? []);
  const [experimentalUnlocked, setExperimentalUnlocked] = useState<boolean>(
    () => providedSiteSettings?.isExperimentalUnlocked() ?? false,
  );
  const [savedThemes, setSavedThemes] = useState<readonly SavedThemeEntry[]>(
    () => providedThemeLibrary?.list() ?? EMPTY_THEME_LIBRARY.themes,
  );
  const [globalTheme, setGlobalTheme] = useState<GlobalThemeOverride | undefined>(() =>
    providedThemeLibrary?.getGlobalTheme(),
  );
  const [hoverPreviewEnabled, setHoverPreviewEnabled] = useState<boolean>(
    () => providedThemeLibrary?.getHoverPreview() ?? false,
  );
  const [effectsMode, setEffectsMode] = useState<EffectsMode>(
    () => providedThemeLibrary?.getEffectsMode() ?? DEFAULT_EFFECTS_MODE,
  );
  const pendingEffectsModeWritesRef = useRef(0);
  const [recentThemes, setRecentThemes] = useState<readonly RecentThemeKey[]>([]);
  const [recentThemesLoaded, setRecentThemesLoaded] = useState(false);
  const recentThemesWriteRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let alive = true;
    const show = (raw: unknown): void => {
      if (alive) {
        setRecentThemes(readRecentThemes(raw));
      }
    };
    void store
      .get(RECENT_THEMES_KEY)
      .then(show)
      .catch((error: unknown) => log.error('could not read recently applied themes', error))
      .finally(() => {
        if (alive) {
          setRecentThemesLoaded(true);
        }
      });
    const stopWatch = watchStoreKey(store, RECENT_THEMES_KEY, show);
    return () => {
      alive = false;
      stopWatch();
    };
  }, [store]);
  const { toast, notify, dismiss } = useToast(TOAST_MS);
  const activeStoragePrefix = activeTab?.storagePrefix ?? null;

  useEffect(() => {
    void activeStoragePrefix;
    dismiss();
  }, [activeStoragePrefix, dismiss]);

  const siteSettingsRef = useOwnedClient(
    store,
    providedSiteSettings,
    createSiteSettings,
    (client) => {
      const next = client.list();
      setSites((prev) => (sameSiteStatuses(prev, next) ? prev : next));
      setExperimentalUnlocked(client.isExperimentalUnlocked());
    },
  );

  const themeLibraryRef = useOwnedClient(
    store,
    providedThemeLibrary,
    createThemeLibrary,
    (client) => {
      setSavedThemes(client.list());
      setGlobalTheme(client.getGlobalTheme());
      setHoverPreviewEnabled(client.getHoverPreview());
      if (pendingEffectsModeWritesRef.current === 0) {
        setEffectsMode(client.getEffectsMode());
      }
    },
  );

  const analyzedSavedThemes = useAnalyzedSavedThemes(savedThemes);

  const changeEffectsMode = (next: EffectsMode): void => {
    if (!themeLibraryRef.current || next === effectsMode) {
      return;
    }
    const previous = effectsMode;
    const persistEffectsMode = (mode: EffectsMode, errorMessage: string): void => {
      const activeClient = themeLibraryRef.current;
      if (!activeClient) {
        return;
      }
      setEffectsMode(mode);
      pendingEffectsModeWritesRef.current += 1;
      void activeClient
        .setEffectsMode(mode)
        .catch((error: unknown) => {
          log.error(errorMessage, error);
        })
        .finally(() => {
          pendingEffectsModeWritesRef.current -= 1;
          const liveClient = themeLibraryRef.current;
          if (pendingEffectsModeWritesRef.current === 0 && liveClient) {
            setEffectsMode(liveClient.getEffectsMode());
          }
        });
    };
    persistEffectsMode(next, 'could not save live effects intensity');
    notify(getEffectsModeMeta(next).toast, () =>
      persistEffectsMode(previous, 'could not restore live effects intensity'),
    );
  };

  const applyDocumentToAllSites = (doc: ThemeDocumentV1): void => {
    const client = themeLibraryRef.current;
    if (!client) {
      return;
    }
    void client.applyToAllSites(doc).then(
      () => {
        notify(`Applied "${doc.meta.name}" to all sites`);
      },
      (error: unknown) => {
        log.error('could not apply theme to all sites', error);
        notify(error instanceof Error ? error.message : 'Could not apply theme to all sites');
      },
    );
  };

  const noteThemeApplied = (key: RecentThemeKey): void => {
    setRecentThemes((prev) => withRecentTheme(prev, key));
    // Add to the stored list, not the one on screen, which may not have loaded yet.
    recentThemesWriteRef.current = recentThemesWriteRef.current
      .then(async () => {
        const stored = readRecentThemes(await store.get(RECENT_THEMES_KEY));
        const next = withRecentTheme(stored, key);
        if (next !== stored) {
          await store.set(RECENT_THEMES_KEY, next);
        }
      })
      .catch((error: unknown) => log.error('could not remember the applied theme', error));
  };

  const setSiteEnabled = (siteId: string, enabled: boolean): void => {
    const client = siteSettingsRef.current;
    if (!client) {
      return;
    }
    void client
      .setEnabled(siteId, enabled)
      .catch((error: unknown) => log.error('could not toggle site state', error));
  };

  const headerActions = (
    <>
      {onPopOut && (
        <button
          type="button"
          className="qp-close"
          aria-label="Pop out"
          title="Open in its own window"
          onClick={onPopOut}
        >
          <UiIcon name="popOut" size={14} />
        </button>
      )}
      {onClose && (
        <button type="button" className="qp-close" aria-label="Close" onClick={onClose}>
          <UiIcon name="x" size={15} />
        </button>
      )}
    </>
  );

  const toastEl = toast ? (
    <Toast message={toast.message} {...(toast.onUndo ? { onUndo: toast.onUndo } : {})} />
  ) : null;

  const siteConfig = activeTab ? getSiteQuickConfig(activeTab.siteId) : undefined;
  if (!activeTab || !siteConfig) {
    return (
      <UnsupportedTabView
        sites={sites}
        experimentalUnlocked={experimentalUnlocked}
        {...(unattachedTab ? { unattachedTab } : {})}
        {...(onRequestAccess ? { onRequestAccess } : {})}
        {...(onRetryConnect ? { onRetryConnect } : {})}
        {...(onReloadTab ? { onReloadTab } : {})}
        savedThemes={analyzedSavedThemes}
        globalTheme={globalTheme}
        headerActions={headerActions}
        toastEl={toastEl}
        onSetSiteEnabled={setSiteEnabled}
        onApplyAllSites={applyDocumentToAllSites}
        onOpenSettings={onOpenSettings}
        onOpenSiteUrl={onOpenSiteUrl}
      />
    );
  }

  const siteEnabled = sites.find((s) => s.id === activeTab.siteId)?.enabled ?? activeTab.enabled;
  return (
    <ActiveTabView
      key={activeTab.storagePrefix}
      store={store}
      activeTab={activeTab}
      siteConfig={siteConfig}
      siteEnabled={siteEnabled}
      hoverPreviewEnabled={hoverPreviewEnabled}
      effectsMode={effectsMode}
      onChangeEffectsMode={changeEffectsMode}
      savedThemes={analyzedSavedThemes}
      recentThemes={recentThemes}
      recentThemesLoaded={recentThemesLoaded}
      onThemeApplied={noteThemeApplied}
      headerActions={headerActions}
      toastEl={toastEl}
      notify={notify}
      {...(onThemeChange ? { onThemeChange } : {})}
      {...(onPreviewTheme ? { onPreviewTheme } : {})}
      onSetSiteEnabled={setSiteEnabled}
      onOpenSettings={onOpenSettings}
      onOpenSiteUrl={onOpenSiteUrl}
      {...(headerDragProps ? { headerDragProps } : {})}
    />
  );
}
