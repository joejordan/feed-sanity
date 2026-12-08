// Unified Host Signal Bus & throttled Signal -> CSS Variable Bridge.
//
// Lazily subscribes ONLY to the DOM listeners required by the active theme,
// performs zero `getBoundingClientRect()` or DOM queries in hot event paths,
// pauses CSS flushes during scroll, respects `prefers-reduced-motion`, and
// cleans up every listener and CSS custom property on dispose.

import type { ThemeColorScheme, ThemePalette } from '../theming/types';
import type { SignalSpec } from './types';
import { dayPhaseAt, moonPhaseAt } from '../theme-effects/celestial';
import { clamp } from '../theme-effects/digital-rain/math';
import { isFullscreenSuspended, watchFullscreenSuspension } from '../theme-effects/fullscreen';
import { evaluateAllSignals } from './expr';

export const SKY_CLOCK_REFRESH_MS = 30_000;
const CSS_BRIDGE_MIN_FLUSH_MS = 66; // ~15 Hz cap for CSS variable repaints
const CSS_BRIDGE_SCROLL_PAUSE_MS = 150;
const TYPING_DECAY_MS = 900;

/** Computes normalized pointer angle around viewport center in degrees (`0..360`). */
export function pointerAngleDeg(nx: number, ny: number): number {
  return ((Math.atan2(ny - 0.5, nx - 0.5) * 180) / Math.PI + 360) % 360;
}

export interface SignalSnapshot {
  readonly time: number;
  readonly dayPhase: number;
  readonly moonPhase: number;
  readonly lunarTide: number;
  readonly pointerX: number;
  readonly pointerY: number;
  readonly pointerVx: number;
  readonly pointerVy: number;
  readonly pointerPresence: number;
  readonly pointerAngle: number;
  readonly scrollY: number;
  readonly scrollVel: number;
  readonly typing: number;
  readonly isDark: number;
}

/** Populates a reusable builtin signal record from a frame/sky snapshot with zero allocations. */
export function fillBuiltinSignals(
  out: Record<string, number>,
  snap: SignalSnapshot,
): Record<string, number> {
  out.time = snap.time;
  out.dayPhase = snap.dayPhase;
  out.moonPhase = snap.moonPhase;
  out.lunarTide = snap.lunarTide;
  out['pointer.x'] = snap.pointerX;
  out['pointer.y'] = snap.pointerY;
  out['pointer.vx'] = snap.pointerVx;
  out['pointer.vy'] = snap.pointerVy;
  out['pointer.presence'] = snap.pointerPresence;
  out['pointer.angle'] = snap.pointerAngle;
  out['scroll.y'] = snap.scrollY;
  out['scroll.vel'] = snap.scrollVel;
  out.typing = snap.typing;
  out.isDark = snap.isDark;
  return out;
}

/** Converts a `SignalSnapshot` into the flat builtin signal map consumed by `expr.ts`. */
export function snapshotToBuiltinRecord(snap: SignalSnapshot): Record<string, number> {
  return fillBuiltinSignals({}, snap);
}

/** Spring-tide factor (`0` at neap tide, `1` at full/new spring tide). */
export function lunarTideAt(timeMs: number): number {
  return Math.abs(Math.cos(moonPhaseAt(timeMs) * Math.PI * 2));
}

export interface SignalCssBridgeConfig {
  readonly enabled: boolean;
  readonly interactive: boolean;
  readonly paused: boolean;
  readonly palette: ThemePalette | null;
  readonly scheme: ThemeColorScheme;
  readonly params: Readonly<Record<string, string | number | boolean>>;
  readonly signals: Readonly<Record<string, SignalSpec>>;
  /** Map of CSS variable name (`--fs-sig-*` or `--fs-ptr-angle`) -> signal key. */
  readonly reactiveVars: Readonly<Record<string, string>>;
}

export interface SignalCssBridge {
  sync: (config: SignalCssBridgeConfig | null) => void;
  dispose: () => void;
}

function specReferencesToken(spec: SignalSpec, needle: string): boolean {
  if (spec.kind === 'expr') {
    return spec.expr.includes(`$signal.${needle}`);
  }
  return spec.from === needle || spec.from.startsWith(`${needle}.`);
}

function specsNeed(
  specs: Readonly<Record<string, SignalSpec>>,
  tokens: readonly string[],
): boolean {
  for (const spec of Object.values(specs)) {
    for (const token of tokens) {
      if (specReferencesToken(spec, token)) {
        return true;
      }
    }
  }
  return false;
}

const SAFE_REACTIVE_CSS_VAR_RE = /^--fs-(?:sig-[a-zA-Z0-9_-]{1,32}|ptr-angle)$/;
const ALLOWED_SIGNAL_UNITS: ReadonlySet<string> = new Set(['', 'deg', 'px', '%']);

function formatCssSignalValue(value: number | string, spec: SignalSpec | undefined): string {
  if (typeof value === 'string') {
    return value;
  }
  const rawUnit = spec?.kind === 'expr' ? (spec.unit ?? '') : '';
  const unit = ALLOWED_SIGNAL_UNITS.has(rawUnit) ? rawUnit : '';
  return `${value}${unit}`;
}

/**
 * Throttled, quantized, scroll-paused Signal -> CSS custom property driver.
 * Generalizes `createPrismLightDriver` so any declarative material can bind
 * CSS variables to pointer position/angle, scroll, day/moon phase, or typing cadence.
 */
export function createSignalCssBridge(doc: Document): SignalCssBridge {
  const win = doc.defaultView ?? globalThis;
  const reducedMotion = doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)');

  let config: SignalCssBridgeConfig | null = null;
  let active = false;
  let needsPointer = false;
  let needsScroll = false;
  let needsClock = false;
  let needsTyping = false;
  let rafId = 0;
  let rafUsesTimeout = false;
  let clockTimer: ReturnType<typeof setInterval> | undefined;
  let lastFlushAt = 0;
  let scrollPausedUntil = 0;
  let lastPointerX = 0.5;
  let lastPointerY = 0.5;
  let pointerPresence = 0;
  let lastScrollY = 0;
  let lastScrollVel = 0;
  let scrollMaxPx = 1;
  let scrollBoundsAt = 0;
  let lastSkyAt = 0;
  let cachedDayPhase = 0;
  let cachedMoonPhase = 0;
  let cachedLunarTide = 0.5;
  let lastTypingAt = 0;
  let activeVarEntries: Array<readonly [string, string]> = [];
  const writtenVars = new Map<string, string>();
  const builtinsBuf: Record<string, number> = {
    time: 0,
    dayPhase: 0,
    moonPhase: 0,
    lunarTide: 0.5,
    'pointer.x': 0.5,
    'pointer.y': 0.5,
    'pointer.vx': 0,
    'pointer.vy': 0,
    'pointer.presence': 0,
    'pointer.angle': 0,
    'scroll.y': 0,
    'scroll.vel': 0,
    typing: 0,
    isDark: 1,
  };

  const cancelPendingFlush = (): void => {
    if (rafId !== 0) {
      if (rafUsesTimeout) {
        win.clearTimeout(rafId);
      } else {
        win.cancelAnimationFrame(rafId);
      }
      rafId = 0;
    }
  };

  const clearAllVars = (): void => {
    const root = doc.documentElement;
    if (root) {
      for (const name of writtenVars.keys()) {
        root.style.removeProperty(name);
      }
    }
    writtenVars.clear();
  };

  const fillBuiltins = (nowMs: number): Record<string, number> => {
    if (needsClock && (lastSkyAt === 0 || nowMs - lastSkyAt >= SKY_CLOCK_REFRESH_MS)) {
      lastSkyAt = nowMs;
      cachedDayPhase = dayPhaseAt(new Date(nowMs));
      cachedMoonPhase = moonPhaseAt(nowMs);
      cachedLunarTide = lunarTideAt(nowMs);
    }
    const typingAge = lastTypingAt > 0 ? nowMs - lastTypingAt : TYPING_DECAY_MS;
    builtinsBuf.time = nowMs / 1000;
    builtinsBuf.dayPhase = cachedDayPhase;
    builtinsBuf.moonPhase = cachedMoonPhase;
    builtinsBuf.lunarTide = cachedLunarTide;
    builtinsBuf['pointer.x'] = lastPointerX;
    builtinsBuf['pointer.y'] = lastPointerY;
    builtinsBuf['pointer.presence'] = pointerPresence;
    builtinsBuf['pointer.angle'] = pointerAngleDeg(lastPointerX, lastPointerY);
    builtinsBuf['scroll.y'] = lastScrollY;
    builtinsBuf['scroll.vel'] = lastScrollVel;
    builtinsBuf.typing = clamp(1 - typingAge / TYPING_DECAY_MS, 0, 1);
    builtinsBuf.isDark = (config?.scheme ?? 'dark') === 'dark' ? 1 : 0;
    return builtinsBuf;
  };

  const flush = (): void => {
    rafId = 0;
    if (!active || !config || doc.hidden || isFullscreenSuspended(doc)) {
      return;
    }
    const nowPerf = performance.now();
    const throttleWait = lastFlushAt === 0 ? 0 : CSS_BRIDGE_MIN_FLUSH_MS - (nowPerf - lastFlushAt);
    const waitMs = Math.max(scrollPausedUntil - nowPerf, throttleWait);
    if (waitMs > 0) {
      rafUsesTimeout = true;
      rafId = Number(win.setTimeout(flush, Math.ceil(waitMs)));
      return;
    }

    lastFlushAt = nowPerf;
    const builtins = fillBuiltins(Date.now());
    const evaluated = evaluateAllSignals(config.signals, builtins, {
      palette: config.palette,
      scheme: config.scheme,
      params: config.params,
    });
    const root = doc.documentElement;
    if (!root) {
      return;
    }
    for (const [cssVar, signalKey] of activeVarEntries) {
      if (!Object.hasOwn(evaluated, signalKey)) {
        continue;
      }
      const value = evaluated[signalKey];
      if (value === undefined) {
        continue;
      }
      const spec = Object.hasOwn(config.signals, signalKey) ? config.signals[signalKey] : undefined;
      const formatted = formatCssSignalValue(value, spec);
      if (writtenVars.get(cssVar) !== formatted) {
        writtenVars.set(cssVar, formatted);
        root.style.setProperty(cssVar, formatted);
      }
    }
  };

  const scheduleFlush = (): void => {
    if (!active || rafId !== 0 || doc.hidden || isFullscreenSuspended(doc)) {
      return;
    }
    if (typeof win.requestAnimationFrame === 'function') {
      rafUsesTimeout = false;
      rafId = win.requestAnimationFrame(flush);
    } else {
      rafUsesTimeout = true;
      rafId = Number(win.setTimeout(flush, 16));
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === 'touch' || doc.hidden || isFullscreenSuspended(doc)) {
      return;
    }
    if (win.innerWidth <= 0 || win.innerHeight <= 0) {
      return;
    }
    lastPointerX = clamp(event.clientX / win.innerWidth, 0, 1);
    lastPointerY = clamp(event.clientY / win.innerHeight, 0, 1);
    pointerPresence = 1;
    scheduleFlush();
  };

  const onScroll = (): void => {
    if (doc.hidden || isFullscreenSuspended(doc)) {
      return;
    }
    const nowPerf = performance.now();
    scrollPausedUntil = nowPerf + CSS_BRIDGE_SCROLL_PAUSE_MS;
    if (needsScroll) {
      const el = doc.scrollingElement ?? doc.documentElement;
      const currentPx = win.scrollY ?? el?.scrollTop ?? 0;
      if (scrollBoundsAt === 0 || currentPx > scrollMaxPx || nowPerf - scrollBoundsAt >= 1500) {
        scrollMaxPx = Math.max(1, (el?.scrollHeight ?? 1) - (win.innerHeight || 1));
        scrollBoundsAt = nowPerf;
      }
      const nextY = clamp(currentPx / scrollMaxPx, 0, 1);
      lastScrollVel = clamp((nextY - lastScrollY) * 10, -1, 1);
      lastScrollY = nextY;
      scheduleFlush();
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (
      doc.hidden ||
      isFullscreenSuspended(doc) ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return;
    }
    lastTypingAt = Date.now();
    scheduleFlush();
  };

  let stopFullscreenWatch: (() => void) | undefined;

  const detachAll = (): void => {
    if (!active) {
      return;
    }
    active = false;
    stopFullscreenWatch?.();
    stopFullscreenWatch = undefined;
    doc.removeEventListener('pointermove', onPointerMove);
    win.removeEventListener('scroll', onScroll);
    doc.removeEventListener('keydown', onKeyDown);
    if (clockTimer !== undefined) {
      win.clearInterval(clockTimer);
      clockTimer = undefined;
    }
    cancelPendingFlush();
    lastFlushAt = 0;
    scrollPausedUntil = 0;
    scrollBoundsAt = 0;
    activeVarEntries = [];
    clearAllVars();
  };

  const reconcile = (paramsChanged: boolean): void => {
    const varEntries = config
      ? Object.entries(config.reactiveVars).filter(([cssVar]) =>
          SAFE_REACTIVE_CSS_VAR_RE.test(cssVar),
        )
      : [];
    const shouldRun =
      Boolean(config?.enabled) &&
      !config?.paused &&
      !(reducedMotion?.matches ?? false) &&
      varEntries.length > 0;
    if (!shouldRun || !config) {
      detachAll();
      return;
    }

    const reactiveValues = varEntries.map(([, key]) => key);
    const nextPointer =
      config.interactive &&
      (specsNeed(config.signals, ['pointer']) ||
        reactiveValues.some((key) => key.startsWith('pointer.')));
    const nextScroll =
      specsNeed(config.signals, ['scroll']) ||
      reactiveValues.some((key) => key.startsWith('scroll.'));
    const nextClock =
      specsNeed(config.signals, ['dayPhase', 'moonPhase', 'lunarTide']) ||
      reactiveValues.some(
        (key) => key === 'dayPhase' || key === 'moonPhase' || key === 'lunarTide',
      );
    const nextTyping =
      config.interactive &&
      (specsNeed(config.signals, ['typing']) || reactiveValues.includes('typing'));

    const listenersMatch =
      active &&
      nextPointer === needsPointer &&
      nextScroll === needsScroll &&
      nextClock === needsClock &&
      nextTyping === needsTyping;

    if (listenersMatch) {
      activeVarEntries = varEntries;
      const root = doc.documentElement;
      if (root && writtenVars.size > 0) {
        const activeNames = new Set(varEntries.map(([name]) => name));
        for (const prevName of writtenVars.keys()) {
          if (!activeNames.has(prevName)) {
            root.style.removeProperty(prevName);
            writtenVars.delete(prevName);
          }
        }
      }
      if (paramsChanged && nextPointer && !nextClock && !nextScroll) {
        cancelPendingFlush();
        clearAllVars();
        return;
      }
      scheduleFlush();
      return;
    }

    detachAll();
    active = true;
    activeVarEntries = varEntries;
    needsPointer = nextPointer;
    needsScroll = nextScroll;
    needsClock = nextClock;
    needsTyping = nextTyping;

    if (needsPointer) {
      doc.addEventListener('pointermove', onPointerMove, { passive: true });
    }
    if (needsPointer || needsScroll) {
      win.addEventListener('scroll', onScroll, { passive: true });
    }
    if (needsTyping) {
      doc.addEventListener('keydown', onKeyDown, { passive: true });
    }
    if (needsClock) {
      clockTimer = win.setInterval(scheduleFlush, SKY_CLOCK_REFRESH_MS);
    }
    stopFullscreenWatch = watchFullscreenSuspension(doc, (suspended) => {
      if (suspended) {
        cancelPendingFlush();
      } else if (active && (!needsPointer || needsClock || needsScroll)) {
        scheduleFlush();
      }
    });
    if (!needsPointer || needsClock || needsScroll) {
      flush();
    }
  };

  const onReducedMotionChange = (): void => {
    reconcile(false);
  };

  reducedMotion?.addEventListener?.('change', onReducedMotionChange);

  return {
    sync(next): void {
      const prevParams = config?.params;
      const nextParams = next?.params;
      const paramsChanged =
        prevParams !== nextParams &&
        JSON.stringify(prevParams ?? {}) !== JSON.stringify(nextParams ?? {});
      config = next;
      reconcile(paramsChanged);
    },
    dispose(): void {
      config = null;
      reducedMotion?.removeEventListener?.('change', onReducedMotionChange);
      detachAll();
    },
  };
}
