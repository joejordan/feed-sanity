import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type {
  EffectParamSpec,
  EffectParamUnit,
  EffectParamValue,
  EffectParamValues,
  EffectsMode,
  LiveTheme,
  LiveThemeMeta,
  ThemeEffectsConfig,
} from '../../core/theme-effects';
import type { ThemeParamSpec } from '../../core/theme-engine/types';
import {
  BACKDROP_OPTIONS,
  CLICK_EFFECT_OPTIONS,
  DEFAULT_EFFECTS_MODE,
  EFFECTS_MODE_OPTIONS,
  getActiveBackdropParamSpecs,
  getBackdropDisplayName,
  getClickEffectLabel,
  getClickParamSpecs,
  getEffectsModeMeta,
  getSurfaceFinishLabel,
  getSurfaceParamSpecs,
  LIVE_THEMES,
  mergeEffectsPatch,
  resolveEffectParams,
  SURFACE_FINISH_OPTIONS,
  scaleCalmSpeed,
  THEME_EFFECT_BOUNDS,
  validateEffectParams,
} from '../../core/theme-effects';
import {
  Badge,
  previewLeaveProps,
  SegmentedControl,
  SettingCard,
  SettingRow,
  Switch,
  TextInput,
} from '../primitives';

const SLIDER_COMMIT_DEBOUNCE_MS = 250;

function EffectSlider({
  min,
  max,
  step = 0.05,
  label,
  ariaLabel,
  value,
  valueText,
  onInput,
  onDragStart,
  onCommit,
}: {
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly label: string;
  readonly ariaLabel: string;
  readonly value: number;
  readonly valueText: string;
  readonly onInput: (next: number) => void;
  readonly onDragStart: () => void;
  readonly onCommit: () => void;
}) {
  return (
    <label className="theme-slider-row">
      <span className="theme-slider-meta">
        <span>{label}</span>
        <strong>{valueText}</strong>
      </span>
      <input
        type="range"
        className="theme-range"
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={onDragStart}
        onInput={(event) => onInput(Number.parseFloat(event.currentTarget.value))}
        onPointerUp={onCommit}
        onPointerCancel={onCommit}
        onKeyUp={onCommit}
        onBlur={onCommit}
      />
    </label>
  );
}

function formatParamNumber(value: number, unit: EffectParamUnit | undefined): string {
  if (unit === '%') {
    return `${Math.round(value * 100)}%`;
  }
  if (unit === '×') {
    return `${value.toFixed(2).replace(/\.00$/, '')}×`;
  }
  if (unit === 'px' || unit === '°') {
    return `${Math.round(value)}${unit}`;
  }
  return String(value);
}

function PluginParamsBox({
  groupName,
  specs,
  rawValues,
  defaultValues,
  onUpdateParam,
  onInputParam,
  onResetParams,
  onDragStart,
  onCommit,
}: {
  readonly groupName: string;
  readonly specs: readonly EffectParamSpec[];
  readonly rawValues: EffectParamValues | undefined;
  readonly defaultValues?: EffectParamValues | undefined;
  readonly onUpdateParam: (key: string, value: EffectParamValue) => void;
  readonly onInputParam: (key: string, value: EffectParamValue) => void;
  readonly onResetParams: (defaults: EffectParamValues) => void;
  readonly onDragStart: () => void;
  readonly onCommit: () => void;
}) {
  const paramIdPrefix = useId();
  const values = useMemo(() => resolveEffectParams(specs, rawValues), [specs, rawValues]);
  const defaults = useMemo(() => resolveEffectParams(specs, defaultValues), [specs, defaultValues]);
  const hasCustomParams = useMemo(
    () => specs.some((spec) => values[spec.key] !== defaults[spec.key]),
    [specs, values, defaults],
  );
  const grouped = useMemo(() => {
    const enums: Extract<EffectParamSpec, { kind: 'enum' }>[] = [];
    const numbers: Extract<EffectParamSpec, { kind: 'number' }>[] = [];
    const strings: Extract<EffectParamSpec, { kind: 'string' }>[] = [];
    const colors: Extract<EffectParamSpec, { kind: 'color' }>[] = [];
    const booleans: Extract<EffectParamSpec, { kind: 'boolean' }>[] = [];
    for (const spec of specs) {
      switch (spec.kind) {
        case 'enum':
          enums.push(spec);
          break;
        case 'number':
          numbers.push(spec);
          break;
        case 'string':
          strings.push(spec);
          break;
        case 'color':
          colors.push(spec);
          break;
        case 'boolean':
          booleans.push(spec);
          break;
      }
    }
    return { enums, numbers, strings, colors, booleans };
  }, [specs]);

  return (
    <div className="theme-tuner-box" role="group" aria-label={`${groupName} settings`}>
      {hasCustomParams && (
        <div className="theme-tuner-box-head">
          <span className="theme-studio-hint">{groupName} tuners</span>
          <button
            type="button"
            className="theme-inline-reset"
            aria-label={`Reset ${groupName} tuners`}
            onClick={() => onResetParams(defaults)}
          >
            Reset tuners
          </button>
        </div>
      )}
      {grouped.enums.length > 0 && (
        <div className="theme-tuner-grid">
          {grouped.enums.map((spec) => (
            <label key={spec.key} className="theme-color-row">
              <span>{spec.label}</span>
              <select
                className="field"
                aria-label={spec.ariaLabel ?? spec.label}
                value={String(values[spec.key] ?? spec.defaultValue)}
                onChange={(event) => onUpdateParam(spec.key, event.currentTarget.value)}
              >
                {spec.options.map((opt) => (
                  <option key={opt} value={opt}>
                    {spec.optionLabels?.[opt] ?? opt}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}

      {grouped.numbers.map((spec) => {
        const raw = values[spec.key];
        const num = typeof raw === 'number' ? raw : spec.defaultValue;
        return (
          <EffectSlider
            key={spec.key}
            min={spec.min}
            max={spec.max}
            step={spec.step}
            label={spec.label}
            ariaLabel={spec.ariaLabel ?? spec.label}
            value={num}
            valueText={formatParamNumber(num, spec.unit)}
            onInput={(next) => onInputParam(spec.key, next)}
            onDragStart={onDragStart}
            onCommit={onCommit}
          />
        );
      })}

      {grouped.strings.map((spec) => {
        const raw = rawValues?.[spec.key];
        const current =
          typeof raw === 'string' ? raw : String(values[spec.key] ?? spec.defaultValue);
        return (
          <label key={spec.key} className="theme-color-row">
            <span>{spec.label}</span>
            <TextInput
              className="field"
              ariaLabel={spec.ariaLabel ?? spec.label}
              {...(spec.placeholder === undefined ? {} : { placeholder: spec.placeholder })}
              value={current}
              onValueChange={(next) => {
                if (next !== current) {
                  onInputParam(spec.key, next);
                }
              }}
              onBlur={onCommit}
            />
          </label>
        );
      })}

      {grouped.colors.map((spec) => (
        <label key={spec.key} className="theme-color-row">
          <span>{spec.label}</span>
          <input
            type="color"
            className="theme-picker"
            aria-label={spec.ariaLabel ?? spec.label}
            value={String(values[spec.key] ?? spec.defaultValue)}
            onChange={(event) => onUpdateParam(spec.key, event.currentTarget.value)}
          />
        </label>
      ))}

      {grouped.booleans.length > 0 && (
        <div className="theme-tuner-switches">
          {grouped.booleans.map((spec) => {
            const switchId = `${paramIdPrefix}-${spec.key}`;
            return (
              <span key={spec.key} className="theme-inline-toggle">
                <label htmlFor={switchId}>{spec.label}</label>
                <Switch
                  id={switchId}
                  checked={Boolean(values[spec.key] ?? spec.defaultValue)}
                  ariaLabel={spec.ariaLabel ?? spec.label}
                  onChange={(next) => onUpdateParam(spec.key, next)}
                />
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

function getScopedParamSpecs(
  effects: ThemeEffectsConfig,
  key: 'backdropParams' | 'surfaceParams' | 'clickParams',
): readonly EffectParamSpec[] {
  if (key === 'backdropParams') {
    return getActiveBackdropParamSpecs(effects);
  }
  if (key === 'surfaceParams') {
    return getSurfaceParamSpecs(effects.surface);
  }
  return getClickParamSpecs(effects.click);
}

function matchesCommittedParams(
  actual: EffectParamValues | undefined,
  committed: EffectParamValues | undefined,
  specs: readonly EffectParamSpec[],
): boolean {
  if (!committed) {
    return true;
  }
  const normalized = validateEffectParams(committed, specs);
  return Object.keys(committed).every((key) => actual?.[key] === normalized?.[key]);
}

/**
 * Generic continuous-slider drag & debounce draft hook shared by built-in
 * effect sliders and v2 `engineSpec.params` tuners. Buffers pointer drags into
 * live `onPreview` calls without flooding storage, commits once on pointer
 * release / blur / keyup (or debounce fallback), and keeps the thumb from
 * snapping back while async storage resolves.
 */
function useSliderDraft<TCommitted, TPatch>({
  committed,
  mergePatch,
  applyDraft,
  matchesOwnCommit,
  onPreview,
  onCommit,
}: {
  readonly committed: TCommitted;
  readonly mergePatch: (prev: TPatch | null, patch: TPatch) => TPatch;
  readonly applyDraft: (base: TCommitted, draft: TPatch) => TCommitted;
  readonly matchesOwnCommit: (nextCommitted: TCommitted, pending: TPatch) => boolean;
  readonly onPreview?: ((patch: TPatch) => void) | undefined;
  readonly onCommit: (patch: TPatch) => void;
}) {
  const [sliderDraft, setSliderDraft] = useState<TPatch | null>(null);
  const draftRef = useRef<TPatch | null>(null);
  const lastCommittedRef = useRef<TPatch | null>(null);
  const isDraggingRef = useRef(false);
  const stopWindowDragRef = useRef<(() => void) | undefined>(undefined);
  const prevCommittedRef = useRef(committed);
  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const matchesOwnCommitRef = useRef(matchesOwnCommit);
  matchesOwnCommitRef.current = matchesOwnCommit;

  const clearCommitTimer = useCallback((): void => {
    if (commitTimerRef.current !== undefined) {
      clearTimeout(commitTimerRef.current);
      commitTimerRef.current = undefined;
    }
  }, []);

  const detachWindowDrag = useCallback((): void => {
    stopWindowDragRef.current?.();
    stopWindowDragRef.current = undefined;
  }, []);

  const resetDraft = useCallback((): void => {
    clearCommitTimer();
    detachWindowDrag();
    draftRef.current = null;
    lastCommittedRef.current = null;
    isDraggingRef.current = false;
    setSliderDraft(null);
  }, [clearCommitTimer, detachWindowDrag]);

  useEffect(
    () => () => {
      clearCommitTimer();
      detachWindowDrag();
    },
    [clearCommitTimer, detachWindowDrag],
  );

  useEffect(() => {
    if (prevCommittedRef.current === committed) {
      return;
    }
    prevCommittedRef.current = committed;
    const lastPending = lastCommittedRef.current;
    if (!draftRef.current || !lastPending) {
      resetDraft();
      return;
    }
    if (matchesOwnCommitRef.current(committed, lastPending)) {
      lastCommittedRef.current = null;
      return;
    }
    resetDraft();
  }, [committed, resetDraft]);

  const commitDraft = useCallback((): void => {
    clearCommitTimer();
    detachWindowDrag();
    isDraggingRef.current = false;
    const pending = draftRef.current;
    if (!pending) {
      return;
    }
    draftRef.current = null;
    lastCommittedRef.current = pending;
    onCommitRef.current(pending);
  }, [clearCommitTimer, detachWindowDrag]);

  const onDragStart = (): void => {
    isDraggingRef.current = true;
    clearCommitTimer();
    detachWindowDrag();
    const onRelease = (): void => commitDraft();
    globalThis.addEventListener('pointerup', onRelease, { capture: true });
    globalThis.addEventListener('pointercancel', onRelease, { capture: true });
    stopWindowDragRef.current = () => {
      globalThis.removeEventListener('pointerup', onRelease, { capture: true });
      globalThis.removeEventListener('pointercancel', onRelease, { capture: true });
    };
  };

  const handleInput = (patch: TPatch): void => {
    if (!onPreview) {
      onCommit(patch);
      return;
    }
    const merged = mergePatch(draftRef.current, patch);
    draftRef.current = merged;
    setSliderDraft(merged);
    onPreview(merged);
    clearCommitTimer();
    if (!isDraggingRef.current) {
      commitTimerRef.current = setTimeout(commitDraft, SLIDER_COMMIT_DEBOUNCE_MS);
    }
  };

  const displayValue = useMemo(
    () => (sliderDraft ? applyDraft(committed, sliderDraft) : committed),
    [committed, sliderDraft, applyDraft],
  );
  return { displayValue, handleInput, onDragStart, commitDraft };
}

const mergeEffectDraftPatch = (
  prev: Partial<ThemeEffectsConfig> | null,
  patch: Partial<ThemeEffectsConfig>,
): Partial<ThemeEffectsConfig> => mergeEffectsPatch(prev ?? {}, patch);

const applyEffectDraft = (
  base: ThemeEffectsConfig,
  draft: Partial<ThemeEffectsConfig>,
): ThemeEffectsConfig => mergeEffectsPatch(base, draft);

const matchesEffectCommit = (
  nextEffects: ThemeEffectsConfig,
  committed: Partial<ThemeEffectsConfig>,
): boolean =>
  (Object.keys(committed) as Array<keyof ThemeEffectsConfig>).every((key) => {
    if (key === 'backdropParams' || key === 'surfaceParams' || key === 'clickParams') {
      return matchesCommittedParams(
        nextEffects[key],
        committed[key],
        getScopedParamSpecs(nextEffects, key),
      );
    }
    return nextEffects[key] === committed[key];
  });

function useEffectSliderDraft(
  effects: ThemeEffectsConfig,
  onPreviewEffects: ((patch: Partial<ThemeEffectsConfig>) => void) | undefined,
  onUpdateEffects: (patch: Partial<ThemeEffectsConfig>, toastLabel?: string) => void,
) {
  const { displayValue, handleInput, onDragStart, commitDraft } = useSliderDraft<
    ThemeEffectsConfig,
    Partial<ThemeEffectsConfig>
  >({
    committed: effects,
    mergePatch: mergeEffectDraftPatch,
    applyDraft: applyEffectDraft,
    matchesOwnCommit: matchesEffectCommit,
    onPreview: onPreviewEffects,
    onCommit: onUpdateEffects,
  });
  return { displayEffects: displayValue, handleInput, onDragStart, commitDraft };
}

export interface LiveThemesCardProps {
  readonly activeLiveTheme: LiveThemeMeta | undefined;
  readonly effectsActive?: boolean;
  readonly effectsMode?: EffectsMode;
  readonly hoverPreviewEnabled?: boolean;
  readonly onApplyLiveTheme: (liveTheme: LiveTheme) => void;
  readonly onPreviewLiveTheme?: (liveTheme: LiveTheme | null) => void;
  readonly onEffectsModeChange?: (mode: EffectsMode) => void;
  readonly onResetEffects?: () => void;
}

export function LiveThemesCard({
  activeLiveTheme,
  effectsActive = false,
  effectsMode = DEFAULT_EFFECTS_MODE,
  hoverPreviewEnabled = false,
  onApplyLiveTheme,
  onPreviewLiveTheme,
  onEffectsModeChange,
  onResetEffects,
}: LiveThemesCardProps) {
  let headerAction: ReactNode;
  if (activeLiveTheme || (effectsActive && onResetEffects)) {
    headerAction = (
      <span className="theme-live-head-actions">
        {effectsActive && onResetEffects && (
          <button type="button" className="theme-inline-reset" onClick={onResetEffects}>
            FX off
          </button>
        )}
        {activeLiveTheme && <Badge tone="accent">{activeLiveTheme.name}</Badge>}
      </span>
    );
  }
  return (
    <SettingCard title="Live Themes" action={headerAction}>
      <div className="theme-studio-pad">
        <p className="theme-studio-intro">
          Full-scene looks pairing curated palettes with live backgrounds, surface finishes, and
          click effects.{hoverPreviewEnabled ? ' Hover any card to preview live.' : ''}
        </p>
        <div
          className="theme-vibe-grid"
          role="group"
          aria-label="Live themes"
          {...previewLeaveProps(() => onPreviewLiveTheme?.(null))}
        >
          {LIVE_THEMES.map((liveTheme) => {
            const backdropName = liveTheme.effects.backdrop
              ? getBackdropDisplayName(liveTheme.effects.backdrop)
              : undefined;
            return (
              <button
                key={liveTheme.id}
                type="button"
                className="theme-vibe-card"
                data-fs-jump-id={`live-theme:${liveTheme.id}`}
                aria-pressed={activeLiveTheme?.id === liveTheme.id}
                onMouseEnter={() => onPreviewLiveTheme?.(liveTheme)}
                onFocus={() => onPreviewLiveTheme?.(liveTheme)}
                onClick={() => onApplyLiveTheme(liveTheme)}
              >
                <span
                  className="theme-vibe-banner"
                  aria-hidden="true"
                  style={{ background: liveTheme.swatch }}
                >
                  {backdropName && <span className="theme-vibe-tag">{backdropName}</span>}
                </span>
                <span className="theme-vibe-body">
                  <span className="theme-card-name">{liveTheme.name}</span>
                  <span className="theme-card-desc">{liveTheme.tagline}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      {onEffectsModeChange && (
        <SettingRow
          title="Live effects"
          description={getEffectsModeMeta(effectsMode).summary}
          jumpId="live-effects-mode"
        >
          <SegmentedControl
            ariaLabel="Live effects intensity"
            value={effectsMode}
            options={EFFECTS_MODE_OPTIONS}
            onChange={onEffectsModeChange}
          />
        </SettingRow>
      )}
    </SettingCard>
  );
}

export interface EngineThemeParamsProps {
  readonly themeName: string;
  readonly specs: readonly ThemeParamSpec[];
  readonly values: EffectParamValues | undefined;
  readonly onPreview: (patch: EffectParamValues) => void;
  readonly onCommit: (patch: EffectParamValues, toastLabel?: string) => void;
}

const mergeParamDraftPatch = (
  prev: EffectParamValues | null,
  patch: EffectParamValues,
): EffectParamValues => ({ ...prev, ...patch });

const applyParamDraft = (
  base: EffectParamValues | undefined,
  draft: EffectParamValues,
): EffectParamValues | undefined => ({ ...base, ...draft });

function EngineThemeParamsSection({
  themeName,
  specs,
  values,
  onPreview,
  onCommit,
}: EngineThemeParamsProps) {
  const {
    displayValue: displayValues,
    handleInput,
    onDragStart,
    commitDraft,
  } = useSliderDraft<EffectParamValues | undefined, EffectParamValues>({
    committed: values,
    mergePatch: mergeParamDraftPatch,
    applyDraft: applyParamDraft,
    matchesOwnCommit: (actual, committed) => matchesCommittedParams(actual, committed, specs),
    onPreview,
    onCommit,
  });

  const groups = useMemo(() => {
    const byGroup = new Map<string, ThemeParamSpec[]>();
    for (const spec of specs) {
      const label = (typeof spec.group === 'string' ? spec.group.trim() : '') || themeName;
      const list = byGroup.get(label);
      if (list) {
        list.push(spec);
      } else {
        byGroup.set(label, [spec]);
      }
    }
    return [...byGroup.entries()];
  }, [specs, themeName]);

  return (
    <>
      {groups.map(([groupLabel, groupSpecs]) => (
        <PluginParamsBox
          key={groupLabel}
          groupName={groupLabel}
          specs={groupSpecs}
          rawValues={displayValues}
          onUpdateParam={(key, val) => onCommit({ [key]: val })}
          onInputParam={(key, val) => handleInput({ [key]: val })}
          onResetParams={(defaults) => onCommit(defaults, `Reset ${groupLabel} tuners`)}
          onDragStart={onDragStart}
          onCommit={commitDraft}
        />
      ))}
    </>
  );
}

export interface CreativeStudioCardProps {
  readonly effects: ThemeEffectsConfig;
  readonly effectsActive: boolean;
  readonly effectsMode?: EffectsMode;
  readonly activeLiveTheme?: LiveThemeMeta | undefined;
  readonly engineParams?: EngineThemeParamsProps | undefined;
  readonly jumpId?: string;
  readonly onEffectsModeChange?: (mode: EffectsMode) => void;
  readonly onPreviewEffects?: (patch: Partial<ThemeEffectsConfig>) => void;
  readonly onUpdateEffects: (patch: Partial<ThemeEffectsConfig>, toastLabel?: string) => void;
  readonly onResetEffects: () => void;
}

export function CreativeStudioCard({
  effects,
  effectsActive,
  effectsMode = DEFAULT_EFFECTS_MODE,
  activeLiveTheme,
  engineParams,
  jumpId,
  onEffectsModeChange,
  onPreviewEffects,
  onUpdateEffects,
  onResetEffects,
}: CreativeStudioCardProps) {
  const isCalm = effectsMode === 'calm';
  const reactiveId = useId();
  const pauseMotionId = useId();
  const { displayEffects, handleInput, onDragStart, commitDraft } = useEffectSliderDraft(
    effects,
    onPreviewEffects,
    onUpdateEffects,
  );
  const backdropSpecs = getActiveBackdropParamSpecs(effects);
  const activeBackdropName = getBackdropDisplayName(effects.backdrop) ?? effects.backdrop;
  const surfaceSpecs = getSurfaceParamSpecs(effects.surface);
  const activeSurfaceLabel = getSurfaceFinishLabel(effects.surface) ?? effects.surface;
  const clickSpecs = getClickParamSpecs(effects.click);
  const activeClickLabel = getClickEffectLabel(effects.click) ?? effects.click;
  const liveBackdropDefaults =
    activeLiveTheme?.effects.backdrop === effects.backdrop
      ? activeLiveTheme.effects.backdropParams
      : undefined;
  const liveSurfaceDefaults =
    activeLiveTheme?.effects.surface === effects.surface
      ? activeLiveTheme.effects.surfaceParams
      : undefined;
  const liveClickDefaults =
    activeLiveTheme?.effects.click === effects.click
      ? activeLiveTheme.effects.clickParams
      : undefined;

  return (
    <SettingCard
      title="Customize Effects"
      {...(jumpId ? { jumpId } : {})}
      action={
        effectsActive ? (
          <button type="button" className="theme-inline-reset" onClick={onResetEffects}>
            Reset effects
          </button>
        ) : undefined
      }
    >
      <div className="theme-studio-pad">
        {isCalm && (
          <div className="theme-calm-banner" role="status">
            <span>
              <strong>Calm FX is on</strong> — click effects and pointer reactivity are off, and
              background motion runs slower.
            </span>
            {onEffectsModeChange && (
              <button
                type="button"
                className="theme-inline-reset"
                onClick={() => onEffectsModeChange('full')}
              >
                Switch to Full
              </button>
            )}
          </div>
        )}
        <div className="theme-studio-subhead">
          <span className="theme-studio-label">Live background</span>
          <span className="theme-studio-hint">
            Pauses in background tabs and follows your reduced-motion setting.
          </span>
        </div>
        <div className="theme-backdrop-grid" role="group" aria-label="Live background effect">
          {BACKDROP_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className="theme-backdrop-chip"
              aria-pressed={effects.backdrop === opt.id}
              onClick={() =>
                onUpdateEffects(
                  { backdrop: opt.id },
                  opt.id === 'none' ? 'Background effect off' : `Background: ${opt.name}`,
                )
              }
            >
              <span
                className="theme-backdrop-swatch"
                aria-hidden="true"
                style={{ background: opt.preview }}
              />
              <span className="theme-backdrop-text">
                <span className="theme-backdrop-name">{opt.name}</span>
                <span className="theme-backdrop-tag">{opt.tagline}</span>
              </span>
            </button>
          ))}
        </div>

        {effects.backdrop === 'custom-scene' && effects.customScene && (
          <div className="theme-tuner-box" role="status">
            <span className="theme-studio-label">
              Custom Scene active ({effects.customScene.layers.length}{' '}
              {effects.customScene.layers.length === 1 ? 'layer' : 'layers'})
            </span>
            <span className="theme-studio-hint">
              Pick any built-in background above to replace it, or tune visibility and motion below.
            </span>
          </div>
        )}

        {effects.backdrop === 'custom-shader' && effects.customShader && (
          <div className="theme-tuner-box" role="status">
            <span className="theme-studio-label">Custom GPU Shader active</span>
            <span className="theme-studio-hint">
              Running in the WebGL sandbox with automatic slow-frame safety fallback.
            </span>
          </div>
        )}

        {engineParams && engineParams.specs.length > 0 && (
          <EngineThemeParamsSection {...engineParams} />
        )}

        {backdropSpecs.length > 0 && (
          <PluginParamsBox
            groupName={activeBackdropName}
            specs={backdropSpecs}
            rawValues={displayEffects.backdropParams}
            defaultValues={liveBackdropDefaults}
            onUpdateParam={(key, val) => onUpdateEffects({ backdropParams: { [key]: val } })}
            onInputParam={(key, val) => handleInput({ backdropParams: { [key]: val } })}
            onResetParams={(defaults) =>
              onUpdateEffects({ backdropParams: defaults }, `Reset ${activeBackdropName} tuners`)
            }
            onDragStart={onDragStart}
            onCommit={commitDraft}
          />
        )}

        {effects.backdrop !== 'none' && (
          <div className="theme-tuner-box" role="group" aria-label="Background tuning">
            <div className="theme-slider-grid">
              <EffectSlider
                min={THEME_EFFECT_BOUNDS.intensity.min}
                max={THEME_EFFECT_BOUNDS.intensity.max}
                label="Visibility"
                ariaLabel="Background visibility"
                value={displayEffects.intensity}
                valueText={formatParamNumber(displayEffects.intensity, '%')}
                onInput={(intensity) => handleInput({ intensity })}
                onDragStart={onDragStart}
                onCommit={commitDraft}
              />
              <EffectSlider
                min={THEME_EFFECT_BOUNDS.speed.min}
                max={THEME_EFFECT_BOUNDS.speed.max}
                label="Motion speed"
                ariaLabel="Motion speed"
                value={displayEffects.speed}
                valueText={
                  isCalm
                    ? `${formatParamNumber(displayEffects.speed, '×')} (${formatParamNumber(scaleCalmSpeed(displayEffects.speed), '×')} calm)`
                    : formatParamNumber(displayEffects.speed, '×')
                }
                onInput={(speed) => handleInput({ speed })}
                onDragStart={onDragStart}
                onCommit={commitDraft}
              />
              <EffectSlider
                min={THEME_EFFECT_BOUNDS.glassStrength.min}
                max={THEME_EFFECT_BOUNDS.glassStrength.max}
                label="Card glass"
                ariaLabel="Card glass translucency"
                value={displayEffects.glassStrength}
                valueText={formatParamNumber(
                  displayEffects.glassStrength / THEME_EFFECT_BOUNDS.glassStrength.max,
                  '%',
                )}
                onInput={(glassStrength) => handleInput({ glassStrength })}
                onDragStart={onDragStart}
                onCommit={commitDraft}
              />
            </div>
            <div className="theme-tuner-switches">
              <span
                className={
                  isCalm ? 'theme-inline-toggle theme-inline-toggle-dimmed' : 'theme-inline-toggle'
                }
                title={isCalm ? 'Turned off while Calm FX is active' : undefined}
              >
                <label htmlFor={reactiveId}>Pointer reactive</label>
                <Switch
                  id={reactiveId}
                  checked={effects.interactive}
                  ariaLabel="Pointer reactive background"
                  onChange={(next) => onUpdateEffects({ interactive: next })}
                />
              </span>
              <span className="theme-inline-toggle">
                <label htmlFor={pauseMotionId}>Pause motion</label>
                <Switch
                  id={pauseMotionId}
                  checked={effects.paused}
                  ariaLabel="Pause background motion"
                  onChange={(next) => onUpdateEffects({ paused: next })}
                />
              </span>
            </div>
          </div>
        )}
      </div>

      <SettingRow
        title="Surface finish"
        description="Layer frosted glass, gradient sheen, neon rims, pointer-tracked Prism light, Moonlit underglow, sun-dappled canopy light, Sea Glass caustics, dripping Candy Glaze icing, or a Snowcap of snow and icicles across cards and buttons."
        stacked
      >
        <div className="theme-studio-stack">
          <SegmentedControl
            ariaLabel="Surface finish"
            value={effects.surface}
            options={SURFACE_FINISH_OPTIONS}
            fullWidth
            onChange={(next) =>
              onUpdateEffects(
                { surface: next },
                `Surface finish: ${getSurfaceFinishLabel(next) ?? next}`,
              )
            }
          />
          {surfaceSpecs.length > 0 && (
            <PluginParamsBox
              groupName={`${activeSurfaceLabel} surface`}
              specs={surfaceSpecs}
              rawValues={displayEffects.surfaceParams}
              defaultValues={liveSurfaceDefaults}
              onUpdateParam={(key, val) => onUpdateEffects({ surfaceParams: { [key]: val } })}
              onInputParam={(key, val) => handleInput({ surfaceParams: { [key]: val } })}
              onResetParams={(defaults) =>
                onUpdateEffects(
                  { surfaceParams: defaults },
                  `Reset ${activeSurfaceLabel} surface tuners`,
                )
              }
              onDragStart={onDragStart}
              onCommit={commitDraft}
            />
          )}
        </div>
      </SettingRow>

      <SettingRow
        title="Click effects"
        description={
          isCalm
            ? 'Turned off while Calm FX is active. Switch to Full to enable click effects.'
            : 'A subtle accent touch on buttons, links, and tabs. Selecting text stays quiet.'
        }
        {...(isCalm ? { dimmed: true, hint: 'Off in Calm FX' } : {})}
        stacked
      >
        <div className="theme-studio-stack">
          <SegmentedControl
            ariaLabel="Click effects"
            value={effects.click}
            options={CLICK_EFFECT_OPTIONS}
            fullWidth
            onChange={(next) =>
              onUpdateEffects(
                { click: next },
                next === 'none'
                  ? 'Click effects off'
                  : `Click effect: ${getClickEffectLabel(next) ?? next}`,
              )
            }
          />
          {clickSpecs.length > 0 && (
            <PluginParamsBox
              groupName={`${activeClickLabel} click effect`}
              specs={clickSpecs}
              rawValues={displayEffects.clickParams}
              defaultValues={liveClickDefaults}
              onUpdateParam={(key, val) => onUpdateEffects({ clickParams: { [key]: val } })}
              onInputParam={(key, val) => handleInput({ clickParams: { [key]: val } })}
              onResetParams={(defaults) =>
                onUpdateEffects({ clickParams: defaults }, `Reset ${activeClickLabel} click tuners`)
              }
              onDragStart={onDragStart}
              onCommit={commitDraft}
            />
          )}
        </div>
      </SettingRow>
    </SettingCard>
  );
}
