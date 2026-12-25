import type { ThemingDiagnosticsSnapshot } from '../../diagnostics/schema';
import type { DomEnvironment } from '../dom-env';
import type { Scope } from '../scope';
import type { EffectsMode, ThemeEffectsConfig } from '../theme-effects/model';
import type { CompiledTheme, LayoutTokens } from '../theme-engine/types';
import type { CompiledGlslError } from '../theme-engine/webgl2';
import type { AdaptiveCompileStats, RootCssomSnapshot } from './adaptive-compiler';
import type { ThemeAuditReport } from './audit';
import type { ThemeHealer } from './healer';
import type { ConfirmedHostSchemeResult, HostSchemeProbeSource } from './host-scheme';
import type { ThemeTransitionMode } from './transition';
import type {
  ResolvedTheme,
  SiteThemeMapping,
  ThemeAmbientGlowSpec,
  ThemeChromeConfig,
  ThemeColorScheme,
  ThemePalette,
  ThemeRibbonSpec,
} from './types';
import { notifyManagedStyleChange } from '../dom';
import { Listeners } from '../listeners';
import { createLogger, recordDiagnosticEvent } from '../log';
import { isOwnUiElement } from '../surface';
import { createEffectsLayerController } from '../theme-effects/controller';
import { DEFAULT_EFFECTS_MODE, sameEffectParams } from '../theme-effects/model';
import {
  captureCssomSnapshot,
  compileAdaptiveRootCss,
  isIgnoredStyleElement,
  sameCssomSnapshot,
} from './adaptive-compiler';
import { auditThemeCoverage, captureLayoutSnapshot } from './audit';
import { createBackdropShellManager } from './backdrop-shells';
import { samePalette } from './color';
import {
  compileHostThemeCss,
  compileShadowThemeCss,
  compileUiThemeCss,
  hasActiveBackdrop,
} from './compile';
import { createCssomWatcher, isConnectedRoot } from './cssom-watcher';
import {
  DARKREADER_STYLE_SELECTOR,
  ensureDarkReaderLockMeta,
  ensureLayerOrderStyle,
  LAYER_ORDER_STYLE_ID,
  removeDarkReaderLockMeta,
  THEME_STYLE_ID,
} from './early-cache';
import { createThemeHealer, HEALER_STYLE_ID } from './healer';
import { detectConfirmedHostColorSchemeWithSource, HOST_SCHEME_ATTRS } from './host-scheme';
import { createThemeTransitionDriver, THEME_TRANSITION_STYLE_ID } from './transition';
import { extractDynamicPreserveAttrs, watchDynamicPreserveAttrs } from './types';

const ADAPTIVE_STYLE_ID = 'feed_sanity_adaptive_theme';
const SCHEME_RECHECK_DEBOUNCE_MS = 80;
const SCHEME_ATTR_FILTER = ['class', 'style', ...HOST_SCHEME_ATTRS];

const isOwnShadowRoot = (shadow: ShadowRoot): boolean => isOwnUiElement(shadow.host);

const hasAdaptiveTarget = (theme: ResolvedTheme | null): boolean =>
  Boolean(theme?.palette || theme?.fontFamily || hasActiveBackdrop(theme));

function sameLayoutTokens(a: LayoutTokens | undefined, b: LayoutTokens | undefined): boolean {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.density === b.density &&
      a.cardRadius === b.cardRadius &&
      a.avatarShape === b.avatarShape &&
      a.feedWidth === b.feedWidth &&
      a.headerStyle === b.headerStyle &&
      a.borderWidth === b.borderWidth)
  );
}

function sameRibbon(a: ThemeRibbonSpec | undefined, b: ThemeRibbonSpec | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (
    !a ||
    !b ||
    a.enabled !== b.enabled ||
    a.angle !== b.angle ||
    a.height !== b.height ||
    a.position !== b.position ||
    a.stops.length !== b.stops.length
  ) {
    return false;
  }
  return a.stops.every((stop, idx) => stop === b.stops[idx]);
}

function sameAmbientGlow(
  a: ThemeAmbientGlowSpec | undefined,
  b: ThemeAmbientGlowSpec | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b || a.enabled !== b.enabled || a.spots.length !== b.spots.length) {
    return false;
  }
  return a.spots.every((s1, idx) => {
    const s2 = b.spots[idx];
    return (
      s2 !== undefined &&
      s1.color === s2.color &&
      s1.alpha === s2.alpha &&
      s1.x === s2.x &&
      s1.y === s2.y &&
      s1.radiusX === s2.radiusX &&
      s1.radiusY === s2.radiusY
    );
  });
}

function sameChrome(a: ThemeChromeConfig | undefined, b: ThemeChromeConfig | undefined): boolean {
  return (
    a === b || (sameRibbon(a?.ribbon, b?.ribbon) && sameAmbientGlow(a?.ambientGlow, b?.ambientGlow))
  );
}

function sameShadowRelevantTheme(prev: ResolvedTheme | null, next: ResolvedTheme | null): boolean {
  return (
    prev === next ||
    (samePalette(prev?.palette ?? null, next?.palette ?? null) &&
      hasActiveBackdrop(prev) === hasActiveBackdrop(next) &&
      (prev?.fontFamily ?? '') === (next?.fontFamily ?? '') &&
      (prev?.customCss ?? '') === (next?.customCss ?? '') &&
      (prev?.engineTheme?.css?.global ?? '') === (next?.engineTheme?.css?.global ?? '') &&
      sameJsonStruct(prev?.engineTheme?.css?.sites, next?.engineTheme?.css?.sites))
  );
}

function sameCssRelevantTheme(prev: ResolvedTheme | null, next: ResolvedTheme | null): boolean {
  if (
    !sameShadowRelevantTheme(prev, next) ||
    !sameChrome(prev?.chrome, next?.chrome) ||
    !sameLayoutTokens(prev?.layout, next?.layout)
  ) {
    return false;
  }
  const prevBackdrop = hasActiveBackdrop(prev);
  const nextBackdrop = hasActiveBackdrop(next);
  const prevHasV1Backdrop = Boolean(prev?.effects && prev.effects.backdrop !== 'none');
  const nextHasV1Backdrop = Boolean(next?.effects && next.effects.backdrop !== 'none');
  if (
    prevBackdrop !== nextBackdrop ||
    (Boolean(prev?.engineTheme || next?.engineTheme) && prevHasV1Backdrop !== nextHasV1Backdrop)
  ) {
    return false;
  }
  const prevSurface = prev?.effects?.surface ?? 'default';
  const nextSurface = next?.effects?.surface ?? 'default';
  if (prevSurface !== nextSurface) {
    return false;
  }
  if (
    nextSurface !== 'default' &&
    !sameEffectParams(prev?.effects?.surfaceParams, next?.effects?.surfaceParams)
  ) {
    return false;
  }
  if (
    (nextBackdrop || nextSurface === 'glass') &&
    (prev?.effects?.glassStrength ?? 0) !== (next?.effects?.glassStrength ?? 0)
  ) {
    return false;
  }
  if (
    prev?.engineTheme?.capabilities.cssFingerprint !==
    next?.engineTheme?.capabilities.cssFingerprint
  ) {
    return false;
  }
  return true;
}

function sameJsonStruct<T>(a: T | undefined, b: T | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameEffectsConfig(
  a: ThemeEffectsConfig | undefined,
  b: ThemeEffectsConfig | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return (
    a.backdrop === b.backdrop &&
    a.intensity === b.intensity &&
    a.speed === b.speed &&
    a.glassStrength === b.glassStrength &&
    a.paused === b.paused &&
    a.interactive === b.interactive &&
    sameEffectParams(a.backdropParams, b.backdropParams) &&
    sameJsonStruct(a.customScene, b.customScene) &&
    sameJsonStruct(a.customShader, b.customShader) &&
    a.surface === b.surface &&
    sameEffectParams(a.surfaceParams, b.surfaceParams) &&
    a.click === b.click &&
    sameEffectParams(a.clickParams, b.clickParams)
  );
}

function readInlineSchemeStyle(el: Element | null): string {
  if (!el || !('style' in el)) {
    return '';
  }
  const s = (el as HTMLElement).style;
  return `${s.backgroundColor}|${s.colorScheme}`;
}

export interface ThemeController {
  /** Applies the persisted user theme (or clears it when `null`). Pass `{ clearPreview: true }` to clear any active preview atomically in one render. */
  apply: (theme: ResolvedTheme | null, options?: { readonly clearPreview?: boolean }) => void;
  /** Temporarily previews a theme (including `null` to preview Site Default). */
  preview: (theme: ResolvedTheme | null) => void;
  /** Ends any active preview and restores the persisted user theme. */
  clearPreview: () => void;
  /** Sets the runtime live-effects intensity (`'full'` or `'calm'`), updating active effects in place. */
  setEffectsMode?: (mode: EffectsMode) => void;
  /** Currently active effective theme (preview if active, else saved). */
  current: () => ResolvedTheme | null;
  /** Returns the most recently compiled host-document theme CSS (for early-cache sync). */
  compiledHostCss?: () => string;
  /** Runs the Theme Coverage & Layout-Integrity Auditor against the live page. */
  audit?: () => ThemeAuditReport | null;
  /** Triggers an immediate self-healing pass across visible light DOM + open Shadow Roots. */
  healNow?: () => number;
  /** Subscribes to runtime WebGL shader compile/link errors (for Workbench live diagnostics). */
  onGlslError?: (listener: (err: CompiledGlslError) => void) => () => void;
  /** Returns a PII-free runtime snapshot of theming, adaptive CSSOM, healer, and effects state. */
  diagnostics?: (options?: {
    readonly includeAudit?: boolean;
    readonly mode?: ThemingDiagnosticsSnapshot['mode'];
    readonly themeId?: string | null;
    readonly hasExternalCssUrl?: boolean;
  }) => ThemingDiagnosticsSnapshot;
  /**
   * Subscribes to the effective theme's polarity (`palette.colorScheme`, or `null` for
   * Site Default / no palette), called whenever it changes, including previews.
   */
  onPaletteSchemeChange?: (listener: (scheme: ThemeColorScheme | null) => void) => () => void;
  dispose: () => void;
}

/**
 * Manages live host + host Shadow DOM + same-origin iframe + Feed Sanity UI
 * theming for one `DomEnvironment`. Attaches styles directly to `documentElement`
 * when `<head>` is not yet parsed so themes apply before first paint at
 * `document_start`.
 */
export function createThemeController(
  env: DomEnvironment,
  mapping: SiteThemeMapping,
  setUiThemeCss: (css: string, options?: { readonly animate?: boolean }) => void,
): ThemeController {
  let savedTheme: ResolvedTheme | null = null;
  let previewTheme: ResolvedTheme | null | undefined;
  let hostCss = '';
  let shadowCss: string | undefined;
  let disposed = false;

  const adaptiveConfig = mapping.adaptive?.enabled === true ? mapping.adaptive : undefined;
  const mediaOpt = adaptiveConfig?.mediaPreserveSelectors
    ? { mediaPreserveSelectors: adaptiveConfig.mediaPreserveSelectors }
    : {};
  const neutralMaxChromaOpt =
    adaptiveConfig?.neutralMaxChroma === undefined
      ? {}
      : { neutralMaxChroma: adaptiveConfig.neutralMaxChroma };
  const sharedAdaptiveOpts = {
    ...mediaOpt,
    ...(adaptiveConfig?.brandColors ? { brandColors: adaptiveConfig.brandColors } : {}),
    ...neutralMaxChromaOpt,
  };
  const dynamicPreserveAttrs = extractDynamicPreserveAttrs(adaptiveConfig?.mediaPreserveSelectors);
  let detectedHostScheme: ThemeColorScheme | undefined;
  let detectedHostSchemeSource: HostSchemeProbeSource = 'fallback';
  let lastSchemeAttrKey = '';
  let lastSchemeCssom: RootCssomSnapshot | undefined;
  let healerDeferred = false;
  const dirtyRoots = new Set<Document | ShadowRoot>();
  let recompileTimer: ReturnType<typeof setTimeout> | undefined;
  let schemeRecheckTimer: ReturnType<typeof setTimeout> | undefined;
  let backdropHealQueued = false;
  let stopBackdropWatch: (() => void) | undefined;
  let stopAdaptiveStyleWatch: (() => void) | undefined;
  let schemeObserverActive = false;
  const linkLoadAbort = new AbortController();

  const styles = new Map<Document | ShadowRoot, HTMLStyleElement>();
  const adaptiveStyles = new Map<Document | ShadowRoot, HTMLStyleElement>();
  const layerOrderStyles = new Map<Document | ShadowRoot, HTMLStyleElement>();
  // `null` = verified absent in DOM (avoids repeated querySelector scans when inactive).
  const darkReaderLockMetas = new Map<Document, HTMLMetaElement | null>();
  const iframeDocs = new Set<Document>();
  const iframeCleanups = new Set<() => void>();
  const cleanups: Array<() => void> = [];
  const healer: ThemeHealer | undefined = adaptiveConfig
    ? createThemeHealer(env, env.scope, {
        ...sharedAdaptiveOpts,
        ...(mapping.surfaces?.transparentShell
          ? { transparentShellSelectors: mapping.surfaces.transparentShell }
          : {}),
      })
    : undefined;
  if (healer) {
    cleanups.push(() => healer.dispose());
  }
  const effectsLayer = createEffectsLayerController(env.doc);
  cleanups.push(() => effectsLayer.dispose());
  const themeTransition = createThemeTransitionDriver(env.doc);
  cleanups.push(() => themeTransition.cancel());

  const effectiveTheme = (): ResolvedTheme | null =>
    previewTheme === undefined ? savedTheme : previewTheme;

  const disableThemeSheetsForMeasure = (
    includeShadowRoots: boolean,
    includeDarkReader = false,
  ): (() => void) => {
    const toggled: CSSStyleSheet[] = [];
    const disableEl = (el: HTMLStyleElement | Element | null | undefined): void => {
      const sheet = el && el.localName === 'style' ? (el as HTMLStyleElement).sheet : null;
      if (sheet && !sheet.disabled) {
        sheet.disabled = true;
        toggled.push(sheet);
      }
    };
    const toggleRoot = (root: Document | ShadowRoot): void => {
      const trackedUser = styles.get(root);
      disableEl(trackedUser?.isConnected ? trackedUser : root.querySelector(`#${THEME_STYLE_ID}`));
      const trackedAdaptive = adaptiveStyles.get(root);
      disableEl(
        trackedAdaptive?.isConnected
          ? trackedAdaptive
          : root.querySelector(`#${ADAPTIVE_STYLE_ID}`),
      );
      disableEl(root.querySelector(`#${HEALER_STYLE_ID}`));
      disableEl(root.querySelector(`#${THEME_TRANSITION_STYLE_ID}`));
      if (includeDarkReader) {
        for (const drStyle of root.querySelectorAll(DARKREADER_STYLE_SELECTOR)) {
          disableEl(drStyle);
        }
      }
    };
    toggleRoot(env.doc);
    if (includeShadowRoots) {
      for (const shadow of env.shadowRoots) {
        if (!isOwnShadowRoot(shadow)) {
          toggleRoot(shadow);
        }
      }
    }
    return () => {
      for (const sheet of toggled) {
        sheet.disabled = false;
      }
    };
  };

  const detectNativeHostScheme = (): ConfirmedHostSchemeResult | null => {
    const restore = disableThemeSheetsForMeasure(false, true);
    try {
      return detectConfirmedHostColorSchemeWithSource(env.doc, mapping.rootSelectors);
    } finally {
      restore();
    }
  };

  const colorSchemeMedia = (env.doc.defaultView ?? globalThis).matchMedia?.(
    '(prefers-color-scheme: dark)',
  );

  const readHostSchemeAttrKey = (): string => {
    const parts: string[] = [colorSchemeMedia?.matches ? '1' : '0'];
    for (const el of [env.doc.documentElement, env.doc.body]) {
      if (!el) {
        parts.push('');
        continue;
      }
      parts.push(
        typeof el.className === 'string' ? el.className : '',
        readInlineSchemeStyle(el),
        ...HOST_SCHEME_ATTRS.map((attr) => el.getAttribute(attr) ?? ''),
      );
    }
    return parts.join('\0');
  };

  const hasHostSchemeInputChanged = (): boolean => {
    if (readHostSchemeAttrKey() !== lastSchemeAttrKey) {
      return true;
    }
    if (!lastSchemeCssom) {
      return true;
    }
    return !sameCssomSnapshot(captureCssomSnapshot(env.doc), lastSchemeCssom);
  };

  /** Probes native host polarity and caches it only when `<body>` exists and an explicit signal is found. */
  const refreshHostScheme = (): ThemeColorScheme | null => {
    const confirmed = detectNativeHostScheme();
    if (env.doc.body && confirmed !== null) {
      detectedHostScheme = confirmed.scheme;
      detectedHostSchemeSource = confirmed.source;
      lastSchemeAttrKey = readHostSchemeAttrKey();
      lastSchemeCssom = captureCssomSnapshot(env.doc);
    }
    return confirmed?.scheme ?? null;
  };

  const getHostScheme = (): ThemeColorScheme =>
    detectedHostScheme ?? refreshHostScheme() ?? 'light';

  const forEachHostRoot = (fn: (root: Document | ShadowRoot) => void): void => {
    fn(env.doc);
    for (const shadow of env.shadowRoots) {
      if (!isOwnShadowRoot(shadow)) {
        fn(shadow);
      }
    }
    for (const iframeDoc of iframeDocs) {
      fn(iframeDoc);
    }
  };

  const getShadowCss = (): string => {
    if (shadowCss === undefined) {
      const effective = effectiveTheme();
      shadowCss = effective ? compileShadowThemeCss(effective, mapping, getHostScheme()) : '';
    }
    return shadowCss;
  };

  const findExistingStyle = (
    root: Document | ShadowRoot,
    styleId: string,
    store: Map<Document | ShadowRoot, HTMLStyleElement>,
  ): HTMLStyleElement | undefined => {
    const tracked = store.get(root);
    if (tracked?.isConnected) {
      return tracked;
    }
    const found = root.querySelector(`#${styleId}`);
    // Use `localName` rather than `instanceof HTMLStyleElement` so cross-realm
    // `<style>` elements inside same-origin iframes are matched reliably.
    if (found && found.localName === 'style') {
      const style = found as HTMLStyleElement;
      store.set(root, style);
      return style;
    }
    return undefined;
  };

  const syncLayerOrder = (root: Document | ShadowRoot): void => {
    const layerAnchor = ensureLayerOrderStyle(root, layerOrderStyles.get(root));
    if (layerAnchor) {
      layerOrderStyles.set(root, layerAnchor);
    } else {
      layerOrderStyles.delete(root);
    }
  };

  const syncDarkReaderLock = (doc: Document, active: boolean): void => {
    const tracked = darkReaderLockMetas.get(doc);
    if (!active) {
      if (tracked === null) {
        return;
      }
      removeDarkReaderLockMeta(doc, tracked);
      darkReaderLockMetas.set(doc, null);
      return;
    }
    const meta = ensureDarkReaderLockMeta(doc, tracked ?? undefined);
    darkReaderLockMetas.set(doc, meta);
  };

  const hasHostStylesheetAfter = (el: Element): boolean => {
    for (let sib = el.nextElementSibling; sib; sib = sib.nextElementSibling) {
      if ((sib.localName === 'style' || sib.localName === 'link') && !isIgnoredStyleElement(sib)) {
        return true;
      }
    }
    return false;
  };

  const needsDocumentOrderTail = (styleId: string, cssText: string): boolean =>
    styleId === ADAPTIVE_STYLE_ID &&
    (cssText.includes('@property ') || cssText.includes('--tw-ring-offset-color:'));

  const syncNamedRoot = (
    root: Document | ShadowRoot,
    styleId: string,
    store: Map<Document | ShadowRoot, HTMLStyleElement>,
    cssText: string,
    beforeStyle?: HTMLStyleElement,
  ): void => {
    const isDoc = root.nodeType === Node.DOCUMENT_NODE;
    const owner = isDoc ? (root as Document) : (root.ownerDocument ?? env.doc);
    if (isDoc) {
      syncDarkReaderLock(root as Document, Boolean(effectiveTheme()?.palette));
    }
    const existing = findExistingStyle(root, styleId, store);
    if (!cssText) {
      const hadExisting = Boolean(existing);
      existing?.remove();
      store.delete(root);
      if (!styles.has(root) && !adaptiveStyles.has(root)) {
        const layerAnchor = isDoc
          ? findExistingStyle(root, LAYER_ORDER_STYLE_ID, layerOrderStyles)
          : layerOrderStyles.get(root);
        layerAnchor?.remove();
        layerOrderStyles.delete(root);
      } else {
        syncLayerOrder(root);
      }
      if (hadExisting && styleId === THEME_STYLE_ID) {
        notifyManagedStyleChange(owner, styleId);
      }
      return;
    }
    syncLayerOrder(root);
    if (existing) {
      let changed = false;
      if (existing.textContent !== cssText) {
        existing.textContent = cssText;
        changed = true;
      }
      // Promote an early `document_start` style appended to `<html>` into `<head>`
      // once parsed, and keep adaptive `@property` / unlayered ring-offset defaults after
      // any late-loaded host stylesheets so document-order rules win.
      if (isDoc) {
        const head = (root as Document).head;
        const promotePastHost =
          needsDocumentOrderTail(styleId, cssText) && hasHostStylesheetAfter(existing);
        if (head && (existing.parentElement !== head || promotePastHost)) {
          if (beforeStyle && beforeStyle.parentElement === head) {
            if (promotePastHost && hasHostStylesheetAfter(beforeStyle)) {
              head.append(existing, beforeStyle);
            } else {
              beforeStyle.before(existing);
            }
          } else {
            head.append(existing);
          }
        }
      }
      if (changed && styleId === THEME_STYLE_ID) {
        notifyManagedStyleChange(owner, styleId);
      }
      return;
    }
    const style = owner.createElement('style');
    style.id = styleId;
    style.textContent = cssText;
    const target = isDoc ? ((root as Document).head ?? (root as Document).documentElement) : root;
    if (!target) {
      return;
    }
    if (beforeStyle && beforeStyle.parentNode === target) {
      if (
        isDoc &&
        needsDocumentOrderTail(styleId, cssText) &&
        hasHostStylesheetAfter(beforeStyle)
      ) {
        target.append(style, beforeStyle);
      } else {
        beforeStyle.before(style);
      }
    } else {
      target.append(style);
    }
    store.set(root, style);
    if (styleId === THEME_STYLE_ID) {
      notifyManagedStyleChange(owner, styleId);
    }
  };

  let hasRenderedCss = false;
  let lastCssTheme: ResolvedTheme | null = null;
  let lastCssScheme: ThemeColorScheme | undefined;
  let lastAdaptiveScheme: ThemeColorScheme | undefined;
  let lastHealerHostScheme: ThemeColorScheme | undefined;
  let hasSyncedEffects = false;
  let lastEffectsConfig: ThemeEffectsConfig | undefined;
  let lastEffectsPalette: ThemePalette | null = null;
  let lastEffectsScheme: ThemeColorScheme | undefined;
  let lastEffectsMode: EffectsMode = DEFAULT_EFFECTS_MODE;
  let controllerEffectsMode: EffectsMode = DEFAULT_EFFECTS_MODE;
  let lastEngineFingerprint: string | undefined;
  let lastEngineBackdropFingerprint: string | undefined;
  const glslErrorListeners = new Set<(err: CompiledGlslError) => void>();
  const paletteSchemeListeners = new Listeners<[ThemeColorScheme | null]>(
    createLogger('theme-controller'),
  );
  let lastPaletteScheme: ThemeColorScheme | null = null;
  let lastGlslError: string | null = null;
  let glslErrorCount = 0;
  const adaptiveStatsByRoot = new Map<Document | ShadowRoot, AdaptiveCompileStats>();
  effectsLayer.setGlslErrorListener((err) => {
    glslErrorCount++;
    lastGlslError = `${err.stage}: ${err.message}`;
    recordDiagnosticEvent('webgl', 'theme-effects', lastGlslError);
    for (const listener of glslErrorListeners) {
      listener(err);
    }
  });

  const needsHealerSchemeSync = (
    effective: ResolvedTheme | null,
    confirmedScheme: ThemeColorScheme | undefined,
  ): boolean =>
    Boolean(
      !healerDeferred && healer && effective?.palette && confirmedScheme !== lastHealerHostScheme,
    );

  const hasPendingSchemeSync = (effective: ResolvedTheme | null): boolean =>
    detectedHostScheme !== undefined &&
    (detectedHostScheme !== lastCssScheme ||
      (hasAdaptiveTarget(effective) && detectedHostScheme !== lastAdaptiveScheme) ||
      needsHealerSchemeSync(effective, detectedHostScheme));

  const syncHealerPalette = (palette: ThemePalette | null, hostScheme?: ThemeColorScheme): void => {
    lastHealerHostScheme = palette ? hostScheme : undefined;
    healer?.setPalette(palette, hostScheme);
  };

  const compileAdaptiveForRoot = (
    root: Document | ShadowRoot,
    effective: ResolvedTheme | null,
    resolvedHostScheme: ThemeColorScheme,
  ): string => {
    if (!adaptiveConfig) {
      return '';
    }
    dirtyRoots.delete(root);
    cssomWatcher?.clearPending(root);
    if (!hasAdaptiveTarget(effective)) {
      cssomWatcher?.deleteSnapshot(root);
      adaptiveStatsByRoot.delete(root);
      return '';
    }
    const palette = effective?.palette ?? null;
    const fontFamily = effective?.fontFamily;
    const backdropActive = hasActiveBackdrop(effective);
    return compileAdaptiveRootCss(root, palette, {
      hostScheme: resolvedHostScheme,
      rootSelectors: mapping.rootSelectors,
      backdropActive,
      ...(fontFamily ? { fontFamily } : {}),
      onCssomSnapshot: (snapshot) => {
        cssomWatcher?.recordSnapshot(root, snapshot);
      },
      onStats: (stats) => {
        adaptiveStatsByRoot.set(root, stats);
      },
      ...sharedAdaptiveOpts,
    });
  };

  const applyAdaptiveForRoot = (root: Document | ShadowRoot, css: string): void => {
    if (!adaptiveConfig) {
      return;
    }
    const userStyle = findExistingStyle(root, THEME_STYLE_ID, styles);
    syncNamedRoot(root, ADAPTIVE_STYLE_ID, adaptiveStyles, css, userStyle);
  };

  const syncAdaptiveForRoot = (
    root: Document | ShadowRoot,
    resolvedHostScheme?: ThemeColorScheme,
  ): void => {
    if (!adaptiveConfig) {
      return;
    }
    const css = compileAdaptiveForRoot(
      root,
      effectiveTheme(),
      resolvedHostScheme ?? getHostScheme(),
    );
    applyAdaptiveForRoot(root, css);
  };

  const cancelAdaptiveRecompile = (): void => {
    if (recompileTimer !== undefined) {
      clearTimeout(recompileTimer);
      recompileTimer = undefined;
    }
    dirtyRoots.clear();
  };

  const scheduleAdaptiveRecompile = (root: Document | ShadowRoot): void => {
    const effective = effectiveTheme();
    if (!adaptiveConfig || disposed || !hasAdaptiveTarget(effective)) {
      return;
    }
    dirtyRoots.add(root);
    if (recompileTimer !== undefined) {
      return;
    }
    // Debounce bursts of lazy-loaded stylesheet chunks during scroll/navigation.
    recompileTimer = setTimeout(() => {
      recompileTimer = undefined;
      if (disposed || !hasAdaptiveTarget(effectiveTheme())) {
        dirtyRoots.clear();
        return;
      }
      const batch = [...dirtyRoots];
      dirtyRoots.clear();
      // Re-probe polarity once when a stylesheet loads while host polarity was still unconfirmed
      // (e.g. X dark stylesheet arriving after `document_start` boot), and also re-render if an
      // earlier side-effecting probe confirmed a scheme that CSS/healer has not synced to yet.
      if (detectedHostScheme === undefined && env.doc.body) {
        refreshHostScheme();
      }
      if (hasPendingSchemeSync(effectiveTheme())) {
        render();
        return;
      }
      const scheme = getHostScheme();
      for (const dirty of batch) {
        if (isConnectedRoot(dirty)) {
          syncAdaptiveForRoot(dirty, scheme);
        }
      }
    }, 100);
  };

  const cssomWatcher = adaptiveConfig
    ? createCssomWatcher(env, {
        isActiveTarget: () => !disposed && hasAdaptiveTarget(effectiveTheme()),
        isDirty: (root) => dirtyRoots.has(root),
        onChanged: scheduleAdaptiveRecompile,
      })
    : undefined;
  cleanups.push(() => cssomWatcher?.setActive(false));

  const syncRoot = (
    root: Document | ShadowRoot,
    cssText: string,
    includeAdaptive = true,
    resolvedHostScheme?: ThemeColorScheme,
  ): void => {
    syncNamedRoot(root, THEME_STYLE_ID, styles, cssText);
    if (includeAdaptive) {
      syncAdaptiveForRoot(root, resolvedHostScheme);
    }
  };

  const buildEffectsSyncOptions = (
    engineTheme: CompiledTheme | undefined,
    effectsMode: EffectsMode,
    transition = false,
  ) =>
    transition || engineTheme || effectsMode === 'calm'
      ? {
          ...(transition ? { transition: true } : {}),
          ...(engineTheme ? { engineTheme } : {}),
          ...(effectsMode === 'calm' ? { effectsMode } : {}),
        }
      : undefined;

  const recordEffectsState = (
    effects: ThemeEffectsConfig | undefined,
    palette: ThemePalette | null,
    scheme: ThemeColorScheme,
    effectsMode: EffectsMode,
    engineTheme?: CompiledTheme,
  ): void => {
    hasSyncedEffects = true;
    lastEffectsConfig = effects;
    lastEffectsPalette = palette;
    lastEffectsScheme = scheme;
    lastEffectsMode = effectsMode;
    lastEngineFingerprint = engineTheme?.capabilities.fingerprint;
    lastEngineBackdropFingerprint = engineTheme?.capabilities.backdropFingerprint;
  };

  const syncEffectsNow = (
    effects: ThemeEffectsConfig | undefined,
    palette: ThemePalette | null,
    scheme: ThemeColorScheme,
    effectsMode: EffectsMode,
    engineTheme?: CompiledTheme,
  ): void => {
    recordEffectsState(effects, palette, scheme, effectsMode, engineTheme);
    effectsLayer.sync(effects, palette, scheme, buildEffectsSyncOptions(engineTheme, effectsMode));
  };

  const backdropShells = createBackdropShellManager(
    env.doc,
    mapping.surfaces,
    adaptiveConfig?.mediaPreserveSelectors,
    healer ? (added) => healer.clearBgHeals(added) : undefined,
  );
  const isBackdropActive = (): boolean => !disposed && hasActiveBackdrop(effectiveTheme());

  // Self-heal if the host SPA (e.g. React/Shreddit re-hydration) detaches our live backdrop host,
  // and keep `data-fs-shell` ancestors synced across SPA route changes.
  // Subscribed ONLY while a live backdrop is active so Site Default / static themes pay zero cost.
  const setBackdropWatcherActive = (active: boolean, clearShellsNow = true): void => {
    if (!active) {
      stopBackdropWatch?.();
      stopBackdropWatch = undefined;
      if (clearShellsNow) {
        backdropShells.clear();
      }
      return;
    }
    if (stopBackdropWatch || disposed) {
      return;
    }
    const stopTree = env.watcher.watchTree({
      added: (el) => {
        if (
          !backdropShells.isSyncScheduled() &&
          (el.childElementCount > 0 || backdropShells.matchesAnchor(el)) &&
          !backdropShells.isInsideContainedSurface(el)
        ) {
          backdropShells.scheduleSync(isBackdropActive);
        }
      },
      removed: (el) => {
        // Drop detached marked shells in O(1); only rescan the document when a
        // structural landmark/column/card leaves (avoiding 60ms sync storms during
        // virtualized feed scrolling).
        backdropShells.pruneRemoved(el);
        if (!backdropShells.isSyncScheduled() && backdropShells.hasStructuralAnchor(el)) {
          backdropShells.scheduleSync(isBackdropActive);
        }
        if (
          disposed ||
          backdropHealQueued ||
          themeTransition.hasPendingApply() ||
          effectsLayer.isBackdropConnected()
        ) {
          return;
        }
        if (!hasActiveBackdrop(effectiveTheme())) {
          return;
        }
        backdropHealQueued = true;
        queueMicrotask(() => {
          backdropHealQueued = false;
          if (disposed || themeTransition.hasPendingApply() || effectsLayer.isBackdropConnected()) {
            return;
          }
          const latest = effectiveTheme();
          if (!hasActiveBackdrop(latest)) {
            return;
          }
          syncEffectsNow(
            latest?.effects,
            latest?.palette ?? null,
            getHostScheme(),
            controllerEffectsMode,
            latest?.engineTheme,
          );
        });
      },
    });
    const scheduleShellSync = (): void => backdropShells.scheduleSync(isBackdropActive);
    const stopUrl = env.watcher.onUrlChange(scheduleShellSync);
    const stopPreserve = watchDynamicPreserveAttrs(env.watcher, dynamicPreserveAttrs, {
      added: scheduleShellSync,
      changed: scheduleShellSync,
      removed: scheduleShellSync,
    });
    stopBackdropWatch = () => {
      stopTree();
      stopUrl();
      stopPreserve?.();
    };
  };
  cleanups.push(() => setBackdropWatcherActive(false));

  // Re-detect native host Dark/Light polarity when the OS color scheme or root theme
  // attributes flip, ignoring noisy non-color inline style writes (e.g. modal `overflow: hidden`).
  // Connected ONLY while a theme is active so Site Default stays zero-overhead.
  const lastInlineSchemeStyles = new WeakMap<Element, string>();

  const cancelSchemeRecheck = (): void => {
    if (schemeRecheckTimer !== undefined) {
      clearTimeout(schemeRecheckTimer);
      schemeRecheckTimer = undefined;
    }
  };

  const scheduleSchemeRecheck = (): void => {
    if (disposed || !effectiveTheme() || !env.doc.body || schemeRecheckTimer !== undefined) {
      return;
    }
    schemeRecheckTimer = setTimeout(() => {
      schemeRecheckTimer = undefined;
      if (disposed || !effectiveTheme() || !env.doc.body) {
        return;
      }
      const prev = detectedHostScheme;
      const measured = refreshHostScheme();
      if (
        measured !== null &&
        (measured !== prev ||
          measured !== lastCssScheme ||
          needsHealerSchemeSync(effectiveTheme(), measured))
      ) {
        render();
      }
    }, SCHEME_RECHECK_DEBOUNCE_MS);
  };

  const schemeObserver =
    typeof MutationObserver === 'function'
      ? new MutationObserver((records) => {
          for (const rec of records) {
            if (rec.attributeName === 'style') {
              const target = rec.target as Element;
              const next = readInlineSchemeStyle(target);
              if (next === lastInlineSchemeStyles.get(target)) {
                continue;
              }
              lastInlineSchemeStyles.set(target, next);
            }
            scheduleSchemeRecheck();
            return;
          }
        })
      : undefined;

  const observeRootForScheme = (rootEl: Element | null): void => {
    if (!schemeObserver || !rootEl) {
      return;
    }
    lastInlineSchemeStyles.set(rootEl, readInlineSchemeStyle(rootEl));
    schemeObserver.observe(rootEl, { attributes: true, attributeFilter: SCHEME_ATTR_FILTER });
  };

  const setSchemeObserverActive = (active: boolean): void => {
    if (!schemeObserver) {
      return;
    }
    if (!active) {
      if (schemeObserverActive) {
        schemeObserverActive = false;
        schemeObserver.disconnect();
        cancelSchemeRecheck();
      }
      return;
    }
    if (!schemeObserverActive && !disposed) {
      schemeObserverActive = true;
      observeRootForScheme(env.doc.documentElement);
      observeRootForScheme(env.doc.body);
    }
  };
  cleanups.push(() => {
    setSchemeObserverActive(false);
    cancelSchemeRecheck();
  });

  colorSchemeMedia?.addEventListener?.('change', scheduleSchemeRecheck, {
    signal: linkLoadAbort.signal,
  });

  // Re-compile Layer 1 automatically whenever the host lazy-loads a new `<style>` or
  // `<link rel="stylesheet">` in light DOM or any discovered open Shadow Root. Subscribed
  // ONLY while an adaptive theme or font is active so Site Default pays zero watcher cost.
  const setAdaptiveStyleWatcherActive = (active: boolean): void => {
    if (!adaptiveConfig) {
      return;
    }
    if (!active) {
      stopAdaptiveStyleWatch?.();
      stopAdaptiveStyleWatch = undefined;
      return;
    }
    if (stopAdaptiveStyleWatch || disposed) {
      return;
    }
    let initializing = true;
    stopAdaptiveStyleWatch = env.watch('style, link[rel="stylesheet"]', {
      added: (el) => {
        if (isIgnoredStyleElement(el)) {
          return;
        }
        const root = el.getRootNode();
        const isShadow = root.nodeType === Node.DOCUMENT_FRAGMENT_NODE && 'host' in root;
        if (isShadow && isOwnShadowRoot(root as ShadowRoot)) {
          return;
        }
        const targetRoot =
          root.nodeType === Node.DOCUMENT_NODE || isShadow
            ? (root as Document | ShadowRoot)
            : env.doc;
        if (!initializing && (styles.has(targetRoot) || adaptiveStyles.has(targetRoot))) {
          syncLayerOrder(targetRoot);
        }
        if (el.localName === 'link') {
          if ((el as HTMLLinkElement).sheet) {
            if (!initializing) {
              scheduleAdaptiveRecompile(targetRoot);
            }
          } else {
            el.addEventListener('load', () => scheduleAdaptiveRecompile(targetRoot), {
              once: true,
              signal: linkLoadAbort.signal,
            });
          }
          return;
        }
        if (!initializing) {
          scheduleAdaptiveRecompile(targetRoot);
        }
      },
    });
    initializing = false;
  };
  cleanups.push(() => setAdaptiveStyleWatcherActive(false));

  const render = (): void => {
    if (disposed) {
      return;
    }
    const effective = effectiveTheme();
    const nextPalette = effective?.palette ?? null;
    const nextFont = effective?.fontFamily;
    const paletteScheme = nextPalette?.colorScheme ?? null;
    if (paletteScheme !== lastPaletteScheme) {
      lastPaletteScheme = paletteScheme;
      paletteSchemeListeners.emit(paletteScheme);
    }
    const backdropActive = hasActiveBackdrop(effective);
    const adaptiveTarget = hasAdaptiveTarget(effective);
    if (!effective) {
      detectedHostScheme = undefined;
      detectedHostSchemeSource = 'fallback';
      lastSchemeAttrKey = '';
      lastSchemeCssom = undefined;
      lastHealerHostScheme = undefined;
    }
    setSchemeObserverActive(Boolean(effective));
    if (!backdropActive) {
      setBackdropWatcherActive(false, false);
    }
    setAdaptiveStyleWatcherActive(adaptiveTarget);
    cssomWatcher?.setActive(adaptiveTarget);

    const paletteChanged = !samePalette(nextPalette, lastCssTheme?.palette ?? null);

    // Re-verify native host polarity on palette transitions ONLY when root attributes or
    // CSSOM stylesheet signatures actually changed (zero forced style recalc on normal clicks).
    if (
      effective &&
      env.doc.body &&
      detectedHostScheme !== undefined &&
      paletteChanged &&
      hasHostSchemeInputChanged()
    ) {
      refreshHostScheme();
    }

    const currentScheme: ThemeColorScheme = effective ? getHostScheme() : 'dark';
    const backdropStateChanged = backdropActive !== hasActiveBackdrop(lastCssTheme);
    const adaptiveChanged =
      !hasRenderedCss ||
      paletteChanged ||
      nextFont !== lastCssTheme?.fontFamily ||
      backdropStateChanged ||
      (adaptiveTarget && currentScheme !== lastAdaptiveScheme);
    const healerSchemeChanged = needsHealerSchemeSync(effective, detectedHostScheme);
    const shadowChanged =
      adaptiveChanged ||
      currentScheme !== lastCssScheme ||
      !sameShadowRelevantTheme(lastCssTheme, effective);
    const cssChanged =
      adaptiveChanged ||
      currentScheme !== lastCssScheme ||
      !sameCssRelevantTheme(lastCssTheme, effective);

    const nextEngineTheme = effective?.engineTheme;
    const nextEngineFingerprint = nextEngineTheme?.capabilities.fingerprint;
    const nextEffectsMode = controllerEffectsMode;
    const effectsUnchanged =
      hasSyncedEffects &&
      sameEffectsConfig(lastEffectsConfig, effective?.effects) &&
      samePalette(lastEffectsPalette, nextPalette) &&
      lastEffectsScheme === currentScheme &&
      lastEffectsMode === nextEffectsMode &&
      lastEngineFingerprint === nextEngineFingerprint &&
      (!backdropActive || effectsLayer.isBackdropConnected() || themeTransition.hasPendingApply());

    if (!cssChanged && !healerSchemeChanged && effectsUnchanged) {
      return;
    }

    // If an earlier View Transition's `applyDom` hasn't executed yet and this follow-up render
    // only diffs a subset (e.g., backdrop-only change after a palette change), flush the queued
    // DOM swap first so we never drop pending stylesheet updates.
    if (
      themeTransition.hasPendingApply() &&
      (!cssChanged || !adaptiveChanged || effectsUnchanged)
    ) {
      themeTransition.flush();
    }

    const prevBackdropId = hasSyncedEffects ? (lastEffectsConfig?.backdrop ?? 'none') : 'none';
    const nextBackdropId = effective?.effects?.backdrop ?? 'none';
    const nextEngineBackdropFingerprint = nextEngineTheme?.capabilities.backdropFingerprint;
    const shouldAnimate =
      hasRenderedCss &&
      (paletteChanged ||
        backdropStateChanged ||
        prevBackdropId !== nextBackdropId ||
        lastEngineBackdropFingerprint !== nextEngineBackdropFingerprint);

    if (adaptiveChanged) {
      cancelAdaptiveRecompile();
      cssomWatcher?.cancel();
      lastAdaptiveScheme = adaptiveTarget ? currentScheme : undefined;
    }

    // Pre-compile all CSS synchronously BEFORE starting any View Transition so
    // `compiledHostCss()` is always fresh and the transition DOM swap itself is < 2ms.
    let nextUiCss = '';
    const hostRoots: Array<Document | ShadowRoot> = [];
    let hasNonDocRoot = false;
    const precompiledAdaptive = new Map<Document | ShadowRoot, string>();
    if (cssChanged) {
      hasRenderedCss = true;
      lastCssTheme = effective;
      lastCssScheme = currentScheme;
      hostCss = effective ? compileHostThemeCss(effective, mapping, currentScheme) : '';
      if (shadowChanged) {
        shadowCss = undefined;
      }
      nextUiCss = effective ? compileUiThemeCss(effective) : '';
      forEachHostRoot((root) => {
        const isDoc = root.nodeType === Node.DOCUMENT_NODE;
        if (isDoc || shadowChanged) {
          hostRoots.push(root);
          if (!isDoc) {
            hasNonDocRoot = true;
          }
          if (adaptiveChanged && adaptiveConfig) {
            precompiledAdaptive.set(root, compileAdaptiveForRoot(root, effective, currentScheme));
          }
        }
      });
    }

    const nextHostCss = hostCss;
    const nextShadowCss = shadowChanged && hasNonDocRoot ? getShadowCss() : '';
    const nextEffects = effective?.effects;
    if (!effectsUnchanged) {
      recordEffectsState(nextEffects, nextPalette, currentScheme, nextEffectsMode, nextEngineTheme);
    }

    const isLiveHostRoot = (root: Document | ShadowRoot): boolean =>
      root === env.doc ||
      (root.nodeType === Node.DOCUMENT_NODE
        ? iframeDocs.has(root as Document)
        : (root as ShadowRoot).host.isConnected);

    const applyDom = (mode: ThemeTransitionMode): void => {
      if (disposed) {
        return;
      }
      if (backdropActive) {
        if (!backdropShells.isSyncedForBody()) {
          backdropShells.sync();
        }
      } else {
        backdropShells.clear();
      }
      if (cssChanged) {
        for (const root of hostRoots) {
          if (!isLiveHostRoot(root)) {
            continue;
          }
          const cssForRoot = root.nodeType === Node.DOCUMENT_NODE ? nextHostCss : nextShadowCss;
          syncNamedRoot(root, THEME_STYLE_ID, styles, cssForRoot);
          if (adaptiveChanged && adaptiveConfig) {
            applyAdaptiveForRoot(root, precompiledAdaptive.get(root) ?? '');
          }
        }
        setUiThemeCss(nextUiCss, { animate: mode === 'css' });
      }
      if (adaptiveChanged || healerSchemeChanged) {
        if (mode === 'none') {
          healerDeferred = false;
          healer?.setBackdropActive(backdropActive);
          syncHealerPalette(nextPalette, detectedHostScheme);
        } else {
          // Clear stale heal attributes immediately; fresh healing runs in `onSettled`
          // once the GPU crossfade / CSS morph completes so healer never competes with the fade.
          healerDeferred = true;
          syncHealerPalette(null);
          healer?.setBackdropActive(backdropActive);
        }
      }
      if (!effectsUnchanged) {
        effectsLayer.sync(
          nextEffects,
          nextPalette,
          currentScheme,
          buildEffectsSyncOptions(nextEngineTheme, nextEffectsMode, mode === 'css'),
        );
      }
      if (backdropActive) {
        setBackdropWatcherActive(true, false);
      }
    };

    const runDeferredHealer = (): void => {
      if (disposed || !healerDeferred) {
        return;
      }
      healerDeferred = false;
      const latest = effectiveTheme();
      healer?.setBackdropActive(hasActiveBackdrop(latest));
      if (latest?.palette && detectedHostScheme === undefined) {
        refreshHostScheme();
      }
      if (
        latest &&
        detectedHostScheme !== undefined &&
        (detectedHostScheme !== lastCssScheme ||
          (hasAdaptiveTarget(latest) && detectedHostScheme !== lastAdaptiveScheme))
      ) {
        render();
        return;
      }
      syncHealerPalette(latest?.palette ?? null, detectedHostScheme);
    };

    if (shouldAnimate) {
      themeTransition.run(applyDom, {
        animate: true,
        fallbackRoots: hostRoots,
        onSettled: runDeferredHealer,
      });
    } else {
      if (themeTransition.hasPendingApply()) {
        themeTransition.flush();
      }
      applyDom('none');
    }
  };

  const watchHead = (targetEnv: DomEnvironment): (() => void) | undefined => {
    if (targetEnv.doc.head) {
      return undefined;
    }
    const stopHead = targetEnv.watcher.watch('head', {
      added: (head) => {
        stopHead();
        if (disposed) {
          return;
        }
        const existing = findExistingStyle(targetEnv.doc, THEME_STYLE_ID, styles);
        if (existing) {
          syncLayerOrder(targetEnv.doc);
          const lockActive = hasRenderedCss
            ? Boolean(effectiveTheme()?.palette)
            : Boolean(existing.textContent?.includes('color-scheme:'));
          syncDarkReaderLock(targetEnv.doc, lockActive);
          if (existing.parentElement !== head) {
            head.append(existing);
          }
          if (hasRenderedCss) {
            syncAdaptiveForRoot(targetEnv.doc);
          }
        } else if (hostCss) {
          syncRoot(targetEnv.doc, hostCss);
        }
      },
    });
    return stopHead;
  };

  const cleanupRootStyles = (root: Document | ShadowRoot): void => {
    dirtyRoots.delete(root);
    adaptiveStatsByRoot.delete(root);
    for (const store of [styles, adaptiveStyles, layerOrderStyles]) {
      store.get(root)?.remove();
      store.delete(root);
    }
    if (root.nodeType === Node.DOCUMENT_NODE) {
      const doc = root as Document;
      darkReaderLockMetas.get(doc)?.remove();
      darkReaderLockMetas.delete(doc);
    }
  };

  cleanups.push(
    env.onShadowRoot((shadow, rootScope) => {
      if (isOwnShadowRoot(shadow)) {
        return;
      }
      if (effectiveTheme()) {
        syncRoot(shadow, getShadowCss());
      }
      cssomWatcher?.watchShadow(shadow);
      rootScope.add(() => {
        cssomWatcher?.unwatchShadow(shadow);
        cleanupRootStyles(shadow);
      });
    }),
  );

  cleanups.push(
    env.onIframe((childEnv) => {
      iframeDocs.add(childEnv.doc);
      if (effectiveTheme()) {
        syncRoot(childEnv.doc, hostCss);
      }
      const stopChildHead = watchHead(childEnv);
      if (stopChildHead) {
        iframeCleanups.add(stopChildHead);
        childEnv.scope.add(() => {
          iframeCleanups.delete(stopChildHead);
          stopChildHead();
        });
      }
      childEnv.scope.add(() => {
        iframeDocs.delete(childEnv.doc);
        cssomWatcher?.deleteSnapshot(childEnv.doc);
        cleanupRootStyles(childEnv.doc);
      });
    }),
  );

  // Attach or move `<style>` into `<head>` once parsed (handles both early
  // `documentElement` attachment and `document_start` before `<html>` exists).
  const stopMainHead = watchHead(env);
  if (stopMainHead) {
    cleanups.push(stopMainHead);
  }
  if (!env.doc.body) {
    const stopBody = env.watcher.watch('body', {
      added: (bodyEl) => {
        stopBody();
        if (disposed) {
          return;
        }
        if (schemeObserverActive) {
          observeRootForScheme(env.doc.documentElement);
          observeRootForScheme(bodyEl);
        }
        const effective = effectiveTheme();
        if (effective) {
          const scheme = getHostScheme();
          if (
            scheme !== lastCssScheme ||
            (hasAdaptiveTarget(effective) &&
              (scheme !== lastAdaptiveScheme ||
                needsHealerSchemeSync(effective, detectedHostScheme)))
          ) {
            render();
          } else if (effective.effects || effective.engineTheme) {
            if (hasActiveBackdrop(effective) && !backdropShells.isSyncedForBody()) {
              backdropShells.sync();
            }
            syncEffectsNow(
              effective.effects,
              effective.palette,
              scheme,
              controllerEffectsMode,
              effective.engineTheme,
            );
          }
        }
      },
    });
    cleanups.push(stopBody);
  }

  const runAudit = (): ThemeAuditReport | null => {
    if (disposed) {
      return null;
    }
    const effective = effectiveTheme();
    if (!effective?.palette) {
      return null;
    }
    // Cancel any active transition (and flush pending DOM/healer updates) before measuring
    // so A/B style toggling never measures stale styles or triggers a mid-audit transition.
    themeTransition.flush();
    // Perform a synchronous zero-flicker A/B snapshot on the exact current DOM:
    // disable Feed Sanity's theme stylesheets within one JS turn (before any paint),
    // measure true host geometry & opacity, re-enable them, then run the full audit.
    const restore = disableThemeSheetsForMeasure(true);
    let beforeSnapshot: ReturnType<typeof captureLayoutSnapshot>;
    try {
      beforeSnapshot = captureLayoutSnapshot(env.doc, mediaOpt);
    } finally {
      restore();
    }
    if (detectedHostScheme === undefined && env.doc.body) {
      refreshHostScheme();
    }
    return auditThemeCoverage(env.doc, effective.palette, {
      beforeSnapshot,
      ignoreLayoutShift: Boolean(effective.fontFamily),
      ...(detectedHostScheme ? { hostScheme: detectedHostScheme } : {}),
      ...mediaOpt,
      ...neutralMaxChromaOpt,
    });
  };

  return {
    apply(theme, options) {
      savedTheme = theme;
      if (options?.clearPreview) {
        previewTheme = undefined;
      }
      if (previewTheme === undefined) {
        render();
      }
    },
    preview(theme) {
      previewTheme = theme;
      render();
    },
    clearPreview() {
      if (previewTheme === undefined) {
        return;
      }
      previewTheme = undefined;
      render();
    },
    setEffectsMode(mode) {
      if (mode === controllerEffectsMode) {
        return;
      }
      controllerEffectsMode = mode;
      const effective = effectiveTheme();
      if (hasRenderedCss && effective && (effective.effects || effective.engineTheme)) {
        render();
      }
    },
    current: effectiveTheme,
    compiledHostCss: () => {
      if (previewTheme === undefined) {
        return hostCss;
      }
      return savedTheme ? compileHostThemeCss(savedTheme, mapping, getHostScheme()) : '';
    },
    audit() {
      return runAudit();
    },
    ...(adaptiveConfig
      ? {
          healNow() {
            if (disposed) {
              return 0;
            }
            themeTransition.flush();
            if (env.doc.body && (detectedHostScheme === undefined || hasHostSchemeInputChanged())) {
              refreshHostScheme();
            }
            if (hasPendingSchemeSync(effectiveTheme())) {
              render();
            } else {
              const scheme = getHostScheme();
              forEachHostRoot((root) => syncAdaptiveForRoot(root, scheme));
            }
            return healer ? healer.healNow() : 0;
          },
        }
      : {}),
    onGlslError(listener) {
      glslErrorListeners.add(listener);
      return () => {
        glslErrorListeners.delete(listener);
      };
    },
    diagnostics(diagOpts) {
      const effective = effectiveTheme();
      const palette = effective?.palette ?? null;
      const fx = effectsLayer.diagnostics();
      let readableSheets = 0;
      let crossOriginSkippedSheets = 0;
      let adaptiveRulesGenerated = 0;
      let ruleCapHit = false;
      for (const s of adaptiveStatsByRoot.values()) {
        readableSheets += s.readableSheets;
        crossOriginSkippedSheets += s.crossOriginSkippedSheets;
        adaptiveRulesGenerated += s.adaptiveRulesGenerated;
        if (s.ruleCapHit) {
          ruleCapHit = true;
        }
      }
      const healerStats = healer?.stats() ?? {
        active: false,
        healedElements: 0,
        pendingQueue: 0,
        dynamicRings: 0,
      };
      const auditReport = diagOpts?.includeAudit && palette ? runAudit() : null;
      let resolvedMode: ThemingDiagnosticsSnapshot['mode'] = diagOpts?.mode ?? 'site-default';
      if (!diagOpts?.mode) {
        if (effective?.engineTheme) {
          resolvedMode = 'v2';
        } else if (palette) {
          resolvedMode = 'custom';
        }
      }
      const surfaceFinish =
        effective?.effects?.surface && effective.effects.surface !== 'default'
          ? effective.effects.surface
          : null;
      return {
        mode: resolvedMode,
        themeId: diagOpts?.themeId ?? null,
        palette: palette
          ? {
              colorScheme: palette.colorScheme,
              background: palette.background,
              surface: palette.surface,
              surfaceAlt: palette.surfaceAlt,
              text: palette.text,
              accent: palette.accent,
            }
          : null,
        hostScheme: {
          detected: detectedHostScheme ?? 'unknown',
          confirmed: detectedHostScheme !== undefined,
          source: detectedHostScheme === undefined ? 'fallback' : detectedHostSchemeSource,
        },
        effectsMode: controllerEffectsMode,
        backdrop: {
          key: fx.key,
          surfaceFinish,
          connected: fx.connected,
          renderer: fx.renderer,
          glslErrorCount,
          lastGlslError,
        },
        cssom: {
          readableSheets,
          crossOriginSkippedSheets,
          adaptiveRulesGenerated,
          ruleCapHit,
        },
        healer: {
          active: healerStats.active,
          deferred: healerDeferred,
          healedElements: healerStats.healedElements,
          pendingQueue: healerStats.pendingQueue,
          dynamicRings: healerStats.dynamicRings,
        },
        customCssBytes: effective?.customCss ? effective.customCss.length : 0,
        hasExternalCssUrl: diagOpts?.hasExternalCssUrl === true,
        ...(auditReport
          ? {
              audit: {
                score: auditReport.score,
                totalChecked: auditReport.totalChecked,
                summary: auditReport.summary,
                topViolations: auditReport.violations.slice(0, 8),
              },
            }
          : {}),
      };
    },
    onPaletteSchemeChange: (listener) => paletteSchemeListeners.add(listener),
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      glslErrorListeners.clear();
      paletteSchemeListeners.clear();
      adaptiveStatsByRoot.clear();
      healerDeferred = false;
      hostCss = '';
      shadowCss = undefined;
      hasRenderedCss = false;
      hasSyncedEffects = false;
      lastCssTheme = null;
      lastCssScheme = undefined;
      lastAdaptiveScheme = undefined;
      lastHealerHostScheme = undefined;
      lastEffectsConfig = undefined;
      lastEffectsPalette = null;
      lastEffectsScheme = undefined;
      lastEffectsMode = DEFAULT_EFFECTS_MODE;
      controllerEffectsMode = DEFAULT_EFFECTS_MODE;
      lastEngineFingerprint = undefined;
      lastEngineBackdropFingerprint = undefined;
      cancelAdaptiveRecompile();
      linkLoadAbort.abort();
      for (const stop of iframeCleanups) {
        stop();
      }
      iframeCleanups.clear();
      for (const stop of cleanups.splice(0)) {
        stop();
      }
      for (const store of [styles, adaptiveStyles, layerOrderStyles]) {
        for (const style of store.values()) {
          style.remove();
        }
        store.clear();
      }
      for (const meta of darkReaderLockMetas.values()) {
        meta?.remove();
      }
      darkReaderLockMetas.clear();
      iframeDocs.clear();
      setUiThemeCss('', { animate: false });
    },
  };
}

/** Helper to wire `ThemeController` cleanup into a `Scope`. */
export function attachThemeScope(scope: Scope, controller: ThemeController): ThemeController {
  scope.add(() => controller.dispose());
  return controller;
}
