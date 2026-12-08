import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EffectsMode } from '../../core/theme-effects/model';
import type { ThemeDocumentV1 } from '../../core/theming/document';
import type { SavedThemeEntry } from '../../core/theming/library';
import type { RecentThemeKey } from '../../core/theming/recent-themes';
import type { ThemePreset } from '../../core/theming/types';
import {
  DEFAULT_EFFECTS_MODE,
  EFFECTS_MODE_OPTIONS,
  findBackdropOption,
  getBackdropDisplayName,
  LIVE_THEME_METAS,
} from '../../core/theme-effects/model';
import {
  describeThemeDocument,
  findActiveLiveTheme,
  findActiveThemePreset,
  hasEngineEffects,
  hasPaletteOverrides,
} from '../../core/theming/config';
import { analyzeThemeDocument, documentEffectsToConfig } from '../../core/theming/document';
import { Badge, SettingCard, UiIcon } from '../primitives';
import { ScrollStrip } from './scroll-strip';
import { orderColorThemes, orderLiveThemes } from './theme-order';

export interface AnalyzedSavedTheme {
  readonly entry: SavedThemeEntry;
  readonly fingerprint: string;
  readonly hasEffects: boolean;
  readonly backdropName?: string;
  readonly dotBackground: string;
}

/** Half light, half dark: the site's own look, whichever it is. */
const SITE_DEFAULT_FILL = 'linear-gradient(135deg, #f3f4f6 50%, #1f2937 50%)';

function getSavedThemeDotStyle(doc: ThemeDocumentV1): string {
  const swatches = doc.meta.swatches;
  if (swatches && swatches.length >= 3) {
    return `linear-gradient(135deg, ${swatches.slice(0, 4).join(', ')})`;
  }
  if (doc.palette) {
    return `linear-gradient(135deg, ${doc.palette.background} 50%, ${doc.palette.accent} 50%)`;
  }
  const backdropId = doc.effects?.backdrop?.id;
  if (backdropId && backdropId !== 'none') {
    const backdrop = findBackdropOption(backdropId);
    if (backdrop) {
      return backdrop.preview;
    }
  }
  return SITE_DEFAULT_FILL;
}

/** Pre-computes fingerprints, badges, and swatch dots for saved library entries. */
export function useAnalyzedSavedThemes(
  savedThemes: readonly SavedThemeEntry[],
): readonly AnalyzedSavedTheme[] {
  return useMemo<readonly AnalyzedSavedTheme[]>(
    () =>
      savedThemes.map((entry) => {
        const caps = analyzeThemeDocument(entry.document);
        const backdropName = caps.backdropEngine
          ? getBackdropDisplayName(caps.backdropEngine)
          : undefined;
        return {
          entry,
          fingerprint: caps.fingerprint,
          hasEffects: Boolean(
            caps.backdropEngine ||
              caps.surfaceFinish ||
              caps.clickEffect ||
              caps.hasCustomScene ||
              caps.hasCustomShader,
          ),
          ...(backdropName ? { backdropName } : {}),
          dotBackground: getSavedThemeDotStyle(entry.document),
        };
      }),
    [savedThemes],
  );
}

export interface SavedThemesStripProps {
  readonly items: readonly AnalyzedSavedTheme[];
  readonly activeFingerprint: string;
  readonly ariaLabel: string;
  readonly onSelect: (entry: SavedThemeEntry) => void;
  readonly onPreview?: (item: AnalyzedSavedTheme) => void;
  readonly onClearPreview?: () => void;
}

/** Horizontal scrollable My Themes pill strip shared by active and unsupported popup tabs. */
export function SavedThemesStrip({
  items,
  activeFingerprint,
  ariaLabel,
  onSelect,
  onPreview,
  onClearPreview,
}: SavedThemesStripProps) {
  return (
    <ScrollStrip
      ariaLabel={ariaLabel}
      className="qp-saved-list"
      {...(onClearPreview ? { onLeave: onClearPreview } : {})}
    >
      {items.map((item) => {
        const name = item.entry.document.meta.name;
        const tooltip = item.backdropName ? `${name} · ${item.backdropName}` : name;
        return (
          <button
            key={item.entry.id}
            type="button"
            className="qp-saved-chip"
            title={tooltip}
            aria-pressed={activeFingerprint !== '' && item.fingerprint === activeFingerprint}
            onMouseEnter={onPreview ? () => onPreview(item) : undefined}
            onFocus={onPreview ? () => onPreview(item) : undefined}
            onClick={() => onSelect(item.entry)}
          >
            <span
              className="qp-saved-dot"
              aria-hidden="true"
              style={{ background: item.dotBackground }}
            />
            <span className="qp-saved-name">{name}</span>
            {item.hasEffects && <UiIcon name="sparkles" size={10} className="qp-saved-fx" />}
          </button>
        );
      })}
    </ScrollStrip>
  );
}

/** How long the pointer or focus rests on a theme before it previews on the page. */
const PREVIEW_DWELL_MS = 150;
/** How long the pointer rests on a Live Theme before its animated scene starts. */
const SCENE_DWELL_MS = 600;

/** How much of a Live Theme a preview shows: its colors, or the whole animated scene. */
export type LiveThemePreviewDepth = 'palette' | 'scene';

type DwellStep = readonly [delayMs: number, run: () => void];

/** Timers that run only if the pointer or focus stays put; any move cancels them. */
function useDwell() {
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const cancel = useCallback((): void => {
    for (const timer of timers.current) {
      clearTimeout(timer);
    }
    timers.current = [];
  }, []);
  const start = useCallback(
    (steps: readonly DwellStep[]): void => {
      cancel();
      timers.current = steps.map(([delayMs, run]) => setTimeout(run, delayMs));
    },
    [cancel],
  );
  useEffect(() => cancel, [cancel]);
  return { start, cancel };
}

export interface PopupThemeCardProps {
  readonly theme: ThemeDocumentV1;
  readonly savedThemes: readonly AnalyzedSavedTheme[];
  readonly activeFingerprint: string;
  readonly recentThemes: readonly RecentThemeKey[];
  /** False while the site's theme and the recents are still loading. */
  readonly ready: boolean;
  /** Whether resting on a theme previews it on the page. */
  readonly previewEnabled: boolean;
  readonly onApplyQuickTheme: (presetId: string) => void;
  readonly onPreviewQuickTheme: (presetId: string) => void;
  readonly onApplyLiveTheme: (liveThemeId: string) => void;
  readonly onPreviewLiveTheme: (liveThemeId: string, depth: LiveThemePreviewDepth) => void;
  /** The pointer or focus reached the Live Themes rail: get ready to apply one. */
  readonly onWarmLiveThemes: () => void;
  readonly onApplySavedTheme: (entry: SavedThemeEntry) => void;
  readonly onPreviewSavedTheme: (item: AnalyzedSavedTheme) => void;
  readonly onClearPreview: () => void;
  readonly onFlipPolarity: () => void;
  readonly onToggleMotion: () => void;
  readonly effectsMode?: EffectsMode;
  readonly onChangeEffectsMode?: (mode: EffectsMode) => void;
  readonly onClearEffects: () => void;
  readonly onOpenThemeStudio: () => void;
}

/** Theme card rendered inside the supported-tab Quick Control Center. */
export function PopupThemeCard({
  theme,
  savedThemes,
  activeFingerprint,
  recentThemes,
  ready,
  previewEnabled,
  onApplyQuickTheme,
  onPreviewQuickTheme,
  onApplyLiveTheme,
  onPreviewLiveTheme,
  onWarmLiveThemes,
  onApplySavedTheme,
  onPreviewSavedTheme,
  onClearPreview,
  onFlipPolarity,
  onToggleMotion,
  effectsMode = DEFAULT_EFFECTS_MODE,
  onChangeEffectsMode,
  onClearEffects,
  onOpenThemeStudio,
}: PopupThemeCardProps) {
  const { activeEffects, effectsActive, activeLiveTheme, activePreset, paletteCustomized, label } =
    useMemo(() => {
      const resolvedEffects = documentEffectsToConfig(theme.effects);
      const hasEffects = Boolean(resolvedEffects) || hasEngineEffects(theme.engineSpec);
      const liveTheme = findActiveLiveTheme(theme);
      const backdropName =
        resolvedEffects && resolvedEffects.backdrop !== 'none'
          ? getBackdropDisplayName(resolvedEffects.backdrop)
          : undefined;
      let summary = describeThemeDocument(theme).label;
      if (hasEffects && !liveTheme) {
        const engineLabel = theme.engineSpec?.backdrop ? 'Live' : undefined;
        const effectLabel = theme.engineSpec ? engineLabel : (backdropName ?? 'FX');
        summary = effectLabel ? `${summary} · ${effectLabel}` : summary;
      }
      if (resolvedEffects?.paused) {
        summary = `${summary} · Paused`;
      }
      return {
        activeEffects: resolvedEffects,
        effectsActive: hasEffects,
        activeLiveTheme: liveTheme,
        activePreset: findActiveThemePreset(theme),
        paletteCustomized: hasPaletteOverrides(theme),
        label: summary,
      };
    }, [theme]);

  // A plain color is "active" only while no effects run on top of it.
  const activeColorId = effectsActive ? undefined : activePreset?.id;
  const activeLiveThemeId = activeLiveTheme?.id;
  const currentOrder = useMemo(
    () => ({
      colors: orderColorThemes(activeColorId, recentThemes),
      live: orderLiveThemes(activeLiveThemeId, recentThemes, new Date()),
    }),
    [activeColorId, activeLiveThemeId, recentThemes],
  );
  // The order locks once everything has loaded, so nothing moves under the pointer
  // while the menu is in use. It is worked out afresh the next time the menu opens. A
  // menu that stays open (popped out, or the userscript's) follows changes while its
  // window is in the background and locks again when the window is back in front.
  const lockedOrder = useRef<typeof currentOrder | null>(null);
  const [windowFocused, setWindowFocused] = useState(true);
  useEffect(() => {
    const onBlur = (): void => setWindowFocused(false);
    const onFocus = (): void => setWindowFocused(true);
    globalThis.addEventListener('blur', onBlur);
    globalThis.addEventListener('focus', onFocus);
    return () => {
      globalThis.removeEventListener('blur', onBlur);
      globalThis.removeEventListener('focus', onFocus);
    };
  }, []);
  if (!windowFocused) {
    lockedOrder.current = null;
  } else if (ready && !lockedOrder.current) {
    lockedOrder.current = currentOrder;
  }
  const order = lockedOrder.current ?? currentOrder;

  const dwell = useDwell();
  const [pointed, setPointed] = useState<{
    readonly name: string;
    /** Whether resting here changes the page; false for the theme already in use. */
    readonly previews: boolean;
  } | null>(null);

  /** The pointer or focus reached an item: name it, and preview it if it stays. */
  const point = (name: string | null, preview?: () => void, scene?: () => void): void => {
    const previews = previewEnabled && Boolean(preview);
    setPointed((prev) => {
      if (name === null) {
        return prev === null ? prev : null;
      }
      return prev?.name === name && prev.previews === previews ? prev : { name, previews };
    });
    if (!previewEnabled) {
      return;
    }
    dwell.start([
      [PREVIEW_DWELL_MS, preview ?? onClearPreview],
      ...(scene ? [[SCENE_DWELL_MS, scene] as const] : []),
    ]);
  };
  const leave = (): void => {
    dwell.cancel();
    setPointed(null);
    onClearPreview();
  };
  const choose = (apply: () => void): void => {
    dwell.cancel();
    // What was pointed at is now being applied, so the badge goes back to the theme in use.
    setPointed(null);
    apply();
  };

  // Resting on the theme already in use has nothing new to show.
  const pointColor = (name: string, presetId: string, pressed: boolean) => () =>
    point(name, pressed ? undefined : () => onPreviewQuickTheme(presetId));
  const colorSwatch = (presetId: string, name: string, pressed: boolean, fill: string) => (
    <button
      key={presetId}
      type="button"
      className="qp-swatch-btn"
      title={name}
      aria-label={`${name} theme`}
      aria-pressed={pressed}
      onMouseEnter={pointColor(name, presetId, pressed)}
      onFocus={pointColor(name, presetId, pressed)}
      onClick={() => choose(() => onApplyQuickTheme(presetId))}
    >
      <span className="qp-swatch-fill" aria-hidden="true" style={{ background: fill }} />
    </button>
  );
  const presetSwatch = (preset: ThemePreset) =>
    colorSwatch(
      preset.id,
      preset.name,
      !paletteCustomized && activeColorId === preset.id,
      preset.swatchGradient ??
        `linear-gradient(135deg, ${preset.palette.background} 38%, ${preset.palette.accent} 38%)`,
    );

  /** Both rows end in a way to Theme Studio, which has every theme. */
  const studioLink = {
    title: 'Open Theme Studio',
    onMouseEnter: () => point(null),
    onFocus: () => point(null),
    onClick: () => choose(onOpenThemeStudio),
  };

  const pointedLabel = pointed?.previews ? `Previewing · ${pointed.name}` : pointed?.name;
  const paused = activeEffects?.paused === true;

  return (
    <SettingCard
      title="Theme"
      action={
        <span className="qp-theme-head">
          <span
            className="qp-theme-badge"
            title={label}
            data-pointed={pointed === null ? undefined : 'true'}
          >
            <Badge tone={pointed === null && effectsActive ? 'accent' : 'neutral'}>
              {pointed === null ? label : pointedLabel}
            </Badge>
          </span>
          {effectsActive && (
            <span className="qp-theme-fx">
              <span className="qp-fx-group" role="group" aria-label="Live effects">
                {EFFECTS_MODE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className="qp-fx-seg"
                    title={option.summary}
                    aria-pressed={effectsMode === option.value}
                    onClick={() => onChangeEffectsMode?.(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </span>
              {activeEffects && activeEffects.backdrop !== 'none' && (
                <button
                  type="button"
                  className="qp-mini-btn"
                  aria-label={paused ? 'Play' : 'Pause'}
                  title={paused ? 'Resume background animation' : 'Pause background animation'}
                  aria-pressed={paused}
                  onClick={onToggleMotion}
                >
                  <UiIcon name={paused ? 'play' : 'pause'} size={10} />
                </button>
              )}
              <button
                type="button"
                className="qp-mini-btn"
                aria-label="Stop"
                title="Stop live effects and keep color palette"
                onClick={onClearEffects}
              >
                <UiIcon name="stop" size={10} />
              </button>
            </span>
          )}
        </span>
      }
    >
      <div
        className="qp-live-rail"
        onMouseEnter={onWarmLiveThemes}
        onFocusCapture={onWarmLiveThemes}
      >
        <ScrollStrip ariaLabel="Live Themes" className="qp-live-track" onLeave={leave}>
          {order.live.map(({ liveTheme, inSeason }) => {
            const active = activeLiveThemeId === liveTheme.id;
            const previewAt = (depth: LiveThemePreviewDepth) =>
              active ? undefined : () => onPreviewLiveTheme(liveTheme.id, depth);
            return (
              <button
                key={liveTheme.id}
                type="button"
                className="qp-live-tile"
                title={liveTheme.tagline}
                aria-label={`${liveTheme.name}, Live Theme${inSeason ? ', in season' : ''}`}
                aria-pressed={active}
                onMouseEnter={() => point(liveTheme.name, previewAt('palette'), previewAt('scene'))}
                // Keyboard focus shows the colors only: arrowing along the rail must not
                // start and stop a run of animated scenes.
                onFocus={() => point(liveTheme.name, previewAt('palette'))}
                onClick={() => choose(() => onApplyLiveTheme(liveTheme.id))}
              >
                <span
                  className="qp-live-art"
                  aria-hidden="true"
                  style={{ background: liveTheme.swatch }}
                />
                {inSeason && <span className="qp-live-season">In season</span>}
                <span className="qp-live-mark" aria-hidden="true">
                  <UiIcon name={active ? 'check' : 'play'} size={8} />
                </span>
                <span className="qp-live-name">{liveTheme.name}</span>
              </button>
            );
          })}
          <button type="button" className="qp-live-tile qp-live-more" {...studioLink}>
            <span className="qp-live-more-count">All {LIVE_THEME_METAS.length}</span>
            <span className="qp-live-more-label">
              Live Themes
              <UiIcon name="chevronRight" size={10} />
            </span>
          </button>
        </ScrollStrip>
      </div>
      <div className="qp-swatches-row">
        <ScrollStrip ariaLabel="Color themes" className="qp-swatches" onLeave={leave}>
          {colorSwatch(
            'default',
            'Site Default',
            !effectsActive && theme.id === 'default',
            SITE_DEFAULT_FILL,
          )}
          {order.colors.picks.map(presetSwatch)}
          {order.colors.rest.length > 0 && (
            <span className="qp-swatch-divider" aria-hidden="true" />
          )}
          {order.colors.rest.map(presetSwatch)}
          <button
            type="button"
            className="qp-swatch-all"
            aria-label="All color themes"
            {...studioLink}
          >
            All
            <UiIcon name="chevronRight" size={10} />
          </button>
        </ScrollStrip>
        {theme.palette && (
          <div className="qp-swatch-actions">
            <button
              type="button"
              className="qp-swatch-action"
              aria-label={
                theme.palette.colorScheme === 'dark'
                  ? 'Switch to light palette'
                  : 'Switch to dark palette'
              }
              title={
                theme.palette.colorScheme === 'dark'
                  ? 'Flip to light palette'
                  : 'Flip to dark palette'
              }
              onClick={onFlipPolarity}
            >
              <UiIcon name={theme.palette.colorScheme === 'dark' ? 'sun' : 'moon'} size={13} />
            </button>
          </div>
        )}
      </div>
      {savedThemes.length > 0 && (
        <div className="qp-saved-section">
          <span className="qp-saved-kicker">My Themes</span>
          <SavedThemesStrip
            items={savedThemes}
            activeFingerprint={activeFingerprint}
            ariaLabel="My Themes"
            onSelect={(entry) => choose(() => onApplySavedTheme(entry))}
            onPreview={(item) =>
              point(
                item.entry.document.meta.name,
                activeFingerprint !== '' && item.fingerprint === activeFingerprint
                  ? undefined
                  : () => onPreviewSavedTheme(item),
              )
            }
            onClearPreview={leave}
          />
        </div>
      )}
    </SettingCard>
  );
}
