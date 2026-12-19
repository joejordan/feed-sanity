// Coordinates live backdrop mounting, updates, click effects, and zero-residue
// teardown for one host `Document`.

import type { CompiledTheme } from '../theme-engine/types';
import type { CompiledGlslError } from '../theme-engine/webgl2';
import type { ThemeColorScheme, ThemePalette } from '../theming';
import type { BackdropContext, BackdropInstance } from './backdrops';
import type { BackdropEffectId, EffectsMode, ThemeEffectsConfig } from './model';
import { OWN_ATTR } from '../surface';
import { mountBackdropGraph } from '../theme-engine/backdrop-graph';
import { mountInteractionEmitters } from '../theme-engine/emitters';
import { MATERIAL_PRESETS, PRISM_DEFAULT_SIGNALS } from '../theme-engine/materials';
import { createSignalCssBridge } from '../theme-engine/signals';
import {
  canAnimateThemeTransition,
  THEME_TRANSITION_EASING,
  THEME_TRANSITION_MS,
} from '../theming/transition';
import { BACKDROP_REGISTRY } from './backdrops';
import { isFullscreenSuspended, watchFullscreenSuspension } from './fullscreen';
import {
  applyEffectsMode,
  DEFAULT_EFFECTS_MODE,
  DEFAULT_THEME_EFFECTS,
  getSurfaceParamSpecs,
  resolveEffectParams,
  sameEffectParams,
  scaleCalmSpeed,
} from './model';
import { BACKDROP_OWN_VALUE } from './surfaces';

const BACKDROP_FADE_MS = THEME_TRANSITION_MS + 50;
const BACKDROP_FADE_CLEANUP_MS = BACKDROP_FADE_MS + 60;
const BACKDROP_FADE_TRANSITION = `opacity ${BACKDROP_FADE_MS}ms ${THEME_TRANSITION_EASING}`;
const BACKDROP_EXITING_OWN_VALUE = 'theme-backdrop-exiting';
const PRISM_REACTIVE_VARS = MATERIAL_PRESETS.prism?.reactiveVars ?? {};

export interface EffectsSyncOptions {
  /** Smoothly crossfades live backdrop switches (~0.9s) when motion is allowed. */
  readonly transition?: boolean;
  /** Optional compiled unified `ThemeSpec` v2 runtime (multi-pass shaders, resources, signals, emitters). */
  readonly engineTheme?: CompiledTheme;
  /** Runtime intensity mode (`'full'` default, or `'calm'` for no click FX and gentler motion). */
  readonly effectsMode?: EffectsMode;
}

export interface EffectsDiagnosticsSnapshot {
  readonly key: string | null;
  readonly connected: boolean;
  readonly renderer: 'webgl2' | 'canvas2d' | 'css' | 'none';
}

export interface EffectsLayerController {
  sync: (
    effects: ThemeEffectsConfig | undefined,
    palette: ThemePalette | null,
    hostScheme: ThemeColorScheme,
    options?: EffectsSyncOptions,
  ) => void;
  /** Subscribes to runtime WebGL shader compile/link errors for live Workbench diagnostics. */
  setGlslErrorListener: (listener: ((err: CompiledGlslError) => void) | undefined) => void;
  /** True when the live backdrop container is currently connected to the host document. */
  isBackdropConnected: () => boolean;
  /** Returns lightweight runtime backdrop/renderer diagnostics. */
  diagnostics: () => EffectsDiagnosticsSnapshot;
  dispose: () => void;
}

export function createEffectsLayerController(doc: Document): EffectsLayerController {
  const win = doc.defaultView ?? globalThis;
  let backdropHost: HTMLDivElement | null = null;
  let activeBackdropKey = 'none';
  let activeBackdrop: BackdropInstance | null = null;
  let exitingHost: HTMLDivElement | null = null;
  let exitingBackdrop: BackdropInstance | null = null;
  let exitingTimer: ReturnType<typeof setTimeout> | undefined;
  let fadeRafId = 0;
  let targetHostOpacity = 1;
  let disposed = false;

  const signalBridge = createSignalCssBridge(doc);
  const emitters = mountInteractionEmitters(doc, (normX, normY) => {
    if (!isFullscreenSuspended(doc)) {
      activeBackdrop?.burst?.(normX, normY);
    }
  });

  const cancelFadeRaf = (): void => {
    if (fadeRafId !== 0) {
      win.cancelAnimationFrame?.(fadeRafId);
      fadeRafId = 0;
    }
  };

  const clearActiveFadeStyle = (): void => {
    if (backdropHost) {
      backdropHost.style.transition = '';
      backdropHost.style.willChange = '';
    }
  };

  const flushExiting = (): void => {
    if (exitingTimer !== undefined) {
      clearTimeout(exitingTimer);
      exitingTimer = undefined;
    }
    if (fadeRafId !== 0) {
      cancelFadeRaf();
      if (backdropHost) {
        backdropHost.style.opacity = String(targetHostOpacity);
      }
    }
    clearActiveFadeStyle();
    exitingBackdrop?.destroy();
    exitingBackdrop = null;
    exitingHost?.remove();
    exitingHost = null;
  };

  const stopFullscreenWatch = watchFullscreenSuspension(doc, (suspended) => {
    if (disposed) {
      return;
    }
    if (suspended) {
      flushExiting();
      if (backdropHost) {
        backdropHost.style.display = 'none';
      }
    } else if (backdropHost) {
      backdropHost.style.display = '';
    }
  });

  const stripRendererAttrs = (el: HTMLElement): void => {
    el.removeAttribute('data-fs-backdrop');
    el.removeAttribute('data-fs-renderer');
    for (const child of el.querySelectorAll('[data-fs-renderer], [data-fs-backdrop]')) {
      child.removeAttribute('data-fs-renderer');
      child.removeAttribute('data-fs-backdrop');
    }
  };

  const createBackdropHost = (
    opacity: number,
    insertAfter?: HTMLDivElement | null,
  ): HTMLDivElement | null => {
    if (disposed) {
      return null;
    }
    const target = doc.body ?? doc.documentElement;
    if (!target) {
      return null;
    }
    const host = doc.createElement('div');
    host.setAttribute(OWN_ATTR, BACKDROP_OWN_VALUE);
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = `position:fixed;inset:0;z-index:-1;pointer-events:none;overflow:hidden;contain:strict;opacity:${opacity};${isFullscreenSuspended(doc) ? 'display:none;' : ''}`;
    if (insertAfter?.isConnected) {
      insertAfter.after(host);
    } else {
      target.prepend(host);
    }
    return host;
  };

  const promoteActiveToExiting = (): HTMLDivElement | null => {
    if (!activeBackdrop || !backdropHost?.isConnected) {
      return null;
    }
    const host = backdropHost;
    const instance = activeBackdrop;
    backdropHost = null;
    activeBackdrop = null;
    activeBackdropKey = 'none';
    host.setAttribute(OWN_ATTR, BACKDROP_EXITING_OWN_VALUE);
    host.setAttribute('data-fs-exiting', 'true');
    host.style.willChange = 'opacity';
    stripRendererAttrs(host);
    exitingHost = host;
    exitingBackdrop = instance;
    instance.retire?.();
    return host;
  };

  const teardownBackdrop = (animate = false): void => {
    flushExiting();
    if (animate && !isFullscreenSuspended(doc)) {
      const outgoing = promoteActiveToExiting();
      if (outgoing) {
        if (typeof win.requestAnimationFrame === 'function') {
          fadeRafId = win.requestAnimationFrame(() => {
            fadeRafId = 0;
            if (!disposed && exitingHost === outgoing) {
              outgoing.style.transition = BACKDROP_FADE_TRANSITION;
              outgoing.style.opacity = '0';
            }
          });
        } else {
          outgoing.style.transition = BACKDROP_FADE_TRANSITION;
          outgoing.style.opacity = '0';
        }
        exitingTimer = setTimeout(flushExiting, BACKDROP_FADE_CLEANUP_MS);
        return;
      }
    }
    activeBackdrop?.destroy();
    activeBackdrop = null;
    activeBackdropKey = 'none';
    backdropHost?.remove();
    backdropHost = null;
  };

  let lastSignalKey = '';
  let lastEmitterKey = '';
  let activeEngineParamsBox: { current: Readonly<Record<string, string | number | boolean>> } = {
    current: {},
  };
  let glslErrorListener: ((err: CompiledGlslError) => void) | undefined;

  const resolveActivePresetBackdrop = (
    effects: ThemeEffectsConfig,
    engineTheme?: CompiledTheme,
  ): { readonly id: BackdropEffectId; readonly fromEngine: boolean } => {
    if (effects.backdrop !== 'none') {
      return { id: effects.backdrop, fromEngine: false };
    }
    const enginePresetUse = engineTheme?.backdrop?.use;
    if (
      enginePresetUse &&
      enginePresetUse !== 'none' &&
      Object.hasOwn(BACKDROP_REGISTRY, enginePresetUse)
    ) {
      return { id: enginePresetUse as BackdropEffectId, fromEngine: true };
    }
    return { id: 'none', fromEngine: false };
  };

  const syncBackdrop = (
    effects: ThemeEffectsConfig,
    palette: ThemePalette | null,
    hostScheme: ThemeColorScheme,
    ctxOpts: {
      readonly animate: boolean;
      readonly engineTheme: CompiledTheme | undefined;
      readonly presetBackdropId: BackdropEffectId;
      readonly presetFromEngine: boolean;
      readonly hasEngineLayers: boolean;
      readonly calm: boolean;
    },
  ): void => {
    const { animate, engineTheme, presetBackdropId, presetFromEngine, hasEngineLayers, calm } =
      ctxOpts;
    const engineBackdrop =
      hasEngineLayers && engineTheme?.backdrop
        ? { spec: engineTheme.backdrop, theme: engineTheme }
        : undefined;
    const nextKey = engineBackdrop
      ? `engine:${engineBackdrop.theme.capabilities.backdropFingerprint}`
      : presetBackdropId;

    if (nextKey === 'none') {
      teardownBackdrop(animate);
      return;
    }

    const engineSpecBackdrop =
      engineBackdrop?.spec ?? (presetFromEngine ? engineTheme?.backdrop : null);
    const effectiveOpacity = engineSpecBackdrop?.intensity ?? effects.intensity;
    let effectiveSpeed = effects.speed;
    if (engineSpecBackdrop?.speed !== undefined) {
      effectiveSpeed = calm ? scaleCalmSpeed(engineSpecBackdrop.speed) : engineSpecBackdrop.speed;
    }
    const effectiveInteractive = calm
      ? false
      : (engineSpecBackdrop?.interactive ?? effects.interactive);
    const enginePresetParams =
      presetFromEngine && engineTheme && Object.keys(engineTheme.resolvedParams).length > 0
        ? { ...engineTheme.resolvedParams, ...(effects.backdropParams ?? {}) }
        : effects.backdropParams;
    const effectiveEffects: ThemeEffectsConfig =
      !engineBackdrop && !presetFromEngine
        ? effects
        : {
            ...effects,
            ...(engineBackdrop ? {} : { backdrop: presetBackdropId }),
            intensity: effectiveOpacity,
            speed: effectiveSpeed,
            paused: engineSpecBackdrop?.paused ?? effects.paused,
            interactive: effectiveInteractive,
            ...(!engineBackdrop && enginePresetParams
              ? { backdropParams: enginePresetParams }
              : {}),
          };

    const buildContext = (container: HTMLDivElement): BackdropContext => ({
      doc,
      container,
      palette,
      hostScheme,
      effects: effectiveEffects,
      ...(calm ? { calm: true } : {}),
    });

    // The page detached our host: the live backdrop went with it, so remount fresh.
    if (backdropHost && !backdropHost.isConnected) {
      teardownBackdrop(false);
    }

    if (activeBackdrop && backdropHost?.isConnected && activeBackdropKey === nextKey) {
      if (engineBackdrop) {
        activeEngineParamsBox.current = engineBackdrop.theme.resolvedParams;
      }
      targetHostOpacity = effectiveOpacity;
      if (fadeRafId === 0) {
        backdropHost.style.opacity = String(effectiveOpacity);
      }
      activeBackdrop.update(buildContext(backdropHost));
      return;
    }

    flushExiting();

    const shouldCrossfade =
      animate && !isFullscreenSuspended(doc) && typeof win.requestAnimationFrame === 'function';
    let outgoing: HTMLDivElement | null = null;
    if (shouldCrossfade) {
      outgoing = promoteActiveToExiting();
    } else {
      activeBackdrop?.destroy();
      activeBackdrop = null;
      backdropHost?.remove();
      backdropHost = null;
    }

    targetHostOpacity = effectiveOpacity;
    const incomingHost = createBackdropHost(shouldCrossfade ? 0 : effectiveOpacity, outgoing);
    if (!incomingHost) {
      flushExiting();
      return;
    }
    incomingHost.dataset.fsBackdrop = engineBackdrop ? 'theme-engine' : presetBackdropId;
    backdropHost = incomingHost;
    const mountCtx = buildContext(incomingHost);
    if (engineBackdrop) {
      const mountParamsBox = { current: engineBackdrop.theme.resolvedParams };
      activeEngineParamsBox = mountParamsBox;
      activeBackdrop = mountBackdropGraph(mountCtx, {
        spec: engineBackdrop.spec,
        params: engineBackdrop.theme.params,
        paramValues: mountParamsBox.current,
        getParamValues: () => mountParamsBox.current,
        signals: engineBackdrop.theme.signals,
        resources: engineBackdrop.theme.resources,
        onGlslError: (err) => glslErrorListener?.(err),
      });
    } else if (presetBackdropId !== 'none') {
      activeBackdrop = BACKDROP_REGISTRY[presetBackdropId].mount(mountCtx);
    }
    activeBackdropKey = nextKey;

    if (shouldCrossfade) {
      incomingHost.style.willChange = 'opacity';
      fadeRafId = win.requestAnimationFrame(() => {
        fadeRafId = 0;
        if (disposed || backdropHost !== incomingHost) {
          return;
        }
        incomingHost.style.transition = BACKDROP_FADE_TRANSITION;
        incomingHost.style.opacity = String(targetHostOpacity);
        if (outgoing && exitingHost === outgoing) {
          outgoing.style.transition = BACKDROP_FADE_TRANSITION;
          outgoing.style.opacity = '0';
        }
      });
      exitingTimer = setTimeout(flushExiting, BACKDROP_FADE_CLEANUP_MS);
    }
  };

  let lastSignalPalette: ThemePalette | null = null;
  let lastSurfaceParams: ThemeEffectsConfig['surfaceParams'];
  let lastEmitterPalette: ThemePalette | null = null;
  let lastClickParams: ThemeEffectsConfig['clickParams'];

  return {
    sync(rawEffects, palette, hostScheme, options) {
      if (disposed) {
        return;
      }
      const animate = Boolean(options?.transition) && canAnimateThemeTransition(doc);
      const effectsMode = options?.effectsMode ?? DEFAULT_EFFECTS_MODE;
      const calm = effectsMode === 'calm';
      const effects = applyEffectsMode(rawEffects ?? DEFAULT_THEME_EFFECTS, effectsMode);
      const engineTheme = options?.engineTheme;
      const engineFp = engineTheme?.capabilities.fingerprint ?? '';
      const scheme = palette?.colorScheme ?? hostScheme;
      const hasEngineLayers = Boolean((engineTheme?.backdrop?.layers?.length ?? 0) > 0);
      const { id: activePresetBackdropId, fromEngine: presetFromEngine } =
        resolveActivePresetBackdrop(effects, engineTheme);
      syncBackdrop(effects, palette, hostScheme, {
        animate,
        engineTheme,
        presetBackdropId: activePresetBackdropId,
        presetFromEngine,
        hasEngineLayers,
        calm,
      });

      const hasEngineReactive = Boolean(engineTheme?.capabilities.usesReactiveCss);
      const prismReactive = effects.surface === 'prism' && effects.interactive && !effects.paused;
      let signalKey = 'none';
      if (hasEngineReactive) {
        signalKey = `engine:${engineFp}:${effects.interactive ? 1 : 0}:${effects.paused ? 1 : 0}:${scheme}`;
      } else if (prismReactive) {
        signalKey = `prism:${scheme}`;
      }
      const signalParamsChanged =
        !hasEngineReactive &&
        signalKey !== 'none' &&
        !sameEffectParams(lastSurfaceParams, effects.surfaceParams);
      if (signalKey !== lastSignalKey || palette !== lastSignalPalette || signalParamsChanged) {
        lastSignalKey = signalKey;
        lastSignalPalette = palette;
        lastSurfaceParams = effects.surfaceParams;
        if (hasEngineReactive && engineTheme?.material?.reactiveVars) {
          signalBridge.sync({
            enabled: true,
            interactive: effects.interactive,
            paused: effects.paused,
            palette,
            scheme,
            params: engineTheme.resolvedParams,
            signals: engineTheme.signals,
            reactiveVars: engineTheme.material.reactiveVars,
          });
        } else if (prismReactive) {
          const prismParams = resolveEffectParams(
            getSurfaceParamSpecs('prism'),
            effects.surfaceParams,
          );
          const sweep = typeof prismParams.sweep === 'number' ? prismParams.sweep : 0;
          const baseAngle = typeof prismParams.baseAngle === 'number' ? prismParams.baseAngle : 132;
          signalBridge.sync(
            sweep > 0
              ? {
                  enabled: true,
                  interactive: effects.interactive,
                  paused: effects.paused,
                  palette,
                  scheme,
                  params: { baseAngle, sweep },
                  signals: PRISM_DEFAULT_SIGNALS,
                  reactiveVars: PRISM_REACTIVE_VARS,
                }
              : null,
          );
        } else {
          signalBridge.sync(null);
        }
      }

      const canCascade = effects.interactive && Boolean(activeBackdrop?.burst);
      const useEngineEmitters = Boolean(
        !calm && engineTheme?.interactions && effects.click === 'none',
      );
      const engineAcceptsBursts = Boolean(
        hasEngineLayers &&
          engineTheme?.backdrop?.layers?.some(
            (layer) =>
              layer.kind === 'shader' || (layer.kind === 'particles' && Boolean(layer.clickBurst)),
          ),
      );
      const reactsToClicks =
        activePresetBackdropId !== 'none' &&
        Boolean(BACKDROP_REGISTRY[activePresetBackdropId].reactsToClicks);
      const alwaysCascade = effects.interactive && (engineAcceptsBursts || reactsToClicks);
      const emitterKey = useEngineEmitters
        ? `engine:${engineFp}:${scheme}:${effects.interactive ? 1 : 0}:${canCascade ? 1 : 0}:${alwaysCascade ? 1 : 0}`
        : `click:${effects.click}:${scheme}:${canCascade ? 1 : 0}:${alwaysCascade ? 1 : 0}`;
      const clickParamsChanged =
        !useEngineEmitters && !sameEffectParams(lastClickParams, effects.clickParams);
      if (emitterKey !== lastEmitterKey || palette !== lastEmitterPalette || clickParamsChanged) {
        lastEmitterKey = emitterKey;
        lastEmitterPalette = palette;
        lastClickParams = effects.clickParams;
        if (useEngineEmitters && engineTheme?.interactions) {
          emitters.sync({
            spec: engineTheme.interactions,
            palette,
            scheme,
            params: engineTheme.resolvedParams,
            interactive: effects.interactive,
            canCascade,
            alwaysCascade,
          });
        } else {
          emitters.sync({
            spec: effects.click,
            palette,
            scheme,
            ...(effects.clickParams ? { params: effects.clickParams } : {}),
            interactive: true,
            canCascade,
            alwaysCascade,
          });
        }
      }
    },
    setGlslErrorListener(listener) {
      glslErrorListener = listener;
    },
    isBackdropConnected: () => Boolean(backdropHost?.isConnected),
    diagnostics(): EffectsDiagnosticsSnapshot {
      const connected = Boolean(backdropHost?.isConnected);
      let renderer: EffectsDiagnosticsSnapshot['renderer'] = 'none';
      if (backdropHost) {
        for (const el of backdropHost.querySelectorAll('[data-fs-renderer]')) {
          const kind = el.getAttribute('data-fs-renderer');
          if (kind === 'webgl' || kind === 'webgl2') {
            renderer = 'webgl2';
            break;
          }
          if (kind === 'canvas2d') {
            renderer = 'canvas2d';
          } else if (kind === 'css' && renderer === 'none') {
            renderer = 'css';
          }
        }
      }
      if (renderer === 'none' && connected && activeBackdropKey !== 'none') {
        renderer = 'css';
      }
      return {
        key: activeBackdropKey === 'none' ? null : activeBackdropKey,
        connected,
        renderer,
      };
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      glslErrorListener = undefined;
      activeEngineParamsBox = { current: {} };
      lastSignalKey = '';
      lastEmitterKey = '';
      lastSignalPalette = null;
      lastEmitterPalette = null;
      lastSurfaceParams = undefined;
      lastClickParams = undefined;
      stopFullscreenWatch();
      signalBridge.dispose();
      teardownBackdrop(false);
      emitters.dispose();
    },
  };
}
