// Shared lifecycle host for every canvas backdrop renderer.
//
// - Sizes the backing store with a capped device pixel ratio and a pixel budget.
// - Caps the frame rate (ambient scenes default to 30fps) and sleeps entirely
//   for on-demand scenes once the pointer settles.
// - Pauses on `document.hidden`, the Studio "Pause motion" switch, and
//   `prefers-reduced-motion: reduce`, painting one still frame instead.
// - Tracks a damped pointer for parallax and spotlights (mouse and pen only).
// - Walks a WebGL → Canvas 2D → CSS fallback chain, including on context loss.
// - Tears down every listener, observer, frame, and GPU resource on destroy.

import type { ScenePalette } from './palette';
import type { BackdropContext, BackdropInstance } from './types';
import { clamp, easeFactor } from '../digital-rain/math';
import { isFullscreenSuspended, watchFullscreenSuspension } from '../fullscreen';
import { MAX_SHADER_CLICKS } from '../scene-schema';
import { releaseCanvas } from './canvas';
import { resolveScenePalette } from './palette';

export interface SceneViewport {
  readonly cssWidth: number;
  readonly cssHeight: number;
  /** Backing-store pixels per CSS pixel. */
  readonly pixelRatio: number;
  readonly width: number;
  readonly height: number;
}

export interface ScenePointer {
  /** Smoothed pointer position in CSS pixels. */
  readonly x: number;
  readonly y: number;
  /** Smoothed pointer position normalized to `0..1` (top-left origin). */
  readonly nx: number;
  readonly ny: number;
  /** Smoothed pointer velocity in viewport widths/heights per second (top-left origin). */
  readonly vx: number;
  readonly vy: number;
  /** Damped presence `0..1`: fades in on movement and out when the pointer leaves. */
  readonly presence: number;
}

export interface SceneClickSlot {
  /** Normalized X (`0..1`) of this click burst. */
  readonly x: number;
  /** Normalized Y (`0..1`, top-left origin) of this click burst. */
  readonly y: number;
  /** Seconds elapsed since this click (`999` while slot is unused). */
  readonly age: number;
  /** `1` once populated, `0` before first use. */
  readonly active: number;
}

export interface SceneClickState {
  /** Normalized X (`0..1`) of the most recent burst click. */
  readonly x: number;
  /** Normalized Y (`0..1`, top-left origin) of the most recent burst click. */
  readonly y: number;
  /** Seconds elapsed since the most recent burst click (`999` before first click). */
  readonly age: number;
  /** Total burst clicks received during this scene lifecycle. */
  readonly count: number;
}

export interface SceneKeyState {
  /** Characters typed into the page during this scene lifecycle. What was typed is never read. */
  readonly count: number;
  /** Seconds since the most recent one (`999` before the first). */
  readonly age: number;
}

export interface SceneScrollState {
  /** Normalized viewport scroll ratio (`0..1`). */
  readonly y: number;
  /** Clamped vertical scroll velocity (`-1..1`). */
  readonly velocity: number;
}

export interface SceneFrame {
  readonly ctx: BackdropContext;
  /** Resolved theme colors; the same object every frame until the theme changes. */
  readonly palette: ScenePalette;
  readonly view: SceneViewport;
  readonly pointer: ScenePointer;
  /** Most recent click burst state for interactive scenes & shaders. */
  readonly click: SceneClickState;
  /** Ring buffer of the last `MAX_SHADER_CLICKS` click bursts for overlapping ripples. */
  readonly clicks: readonly SceneClickSlot[];
  /** Viewport scroll parallax state (populated when `trackScroll` is enabled). */
  readonly scroll: SceneScrollState;
  /** Typing cadence (populated when `trackTyping` is enabled). */
  readonly keys: SceneKeyState;
  /** Monotonic painted frame counter. */
  readonly frameIndex: number;
  /** Scene clock in seconds, already scaled by the motion speed. */
  readonly time: number;
  /** Speed-scaled seconds since the previous frame (`0` for still frames). */
  readonly dt: number;
  /** True while painting a single still frame (paused, reduced motion, or idle). */
  readonly still: boolean;
  /**
   * False while the view's size or the theme's colours are still changing (a window being
   * dragged, a colour being picked) and true once they have held still for `SETTLE_MS`. A
   * scene whose artwork is slow to paint can keep what it has until then: the host paints
   * one more frame when things settle, even with motion paused.
   */
  readonly settled: boolean;
}

export interface BackingSizeOptions {
  /** Multiplies the device pixel ratio (soft shaders render below native resolution). */
  readonly renderScale?: number;
  readonly maxPixelRatio?: number;
  readonly maxPixels?: number;
}

export interface Scene extends BackingSizeOptions {
  readonly kind: 'webgl' | 'canvas2d';
  resize?: (view: SceneViewport) => void;
  render: (frame: SceneFrame) => void;
  burst?: (normX: number, normY: number) => void;
  /** The backdrop is being crossfaded away: fade anything the scene keeps outside its canvas. */
  retire?: () => void;
  dispose?: () => void;
}

export interface SceneFallbackOptions {
  /** True when the failure came from a transient GPU/canvas context loss that may recover on tab return. */
  readonly recoverable?: boolean;
}

export interface SceneHooks {
  /** Replaces this scene with the next fallback (for example after WebGL context loss). */
  readonly fallback: (options?: SceneFallbackOptions) => void;
  /** See `BackdropContext.foregroundParent`. */
  readonly foregroundParent?: HTMLElement | undefined;
}

export type SceneFactory = (canvas: HTMLCanvasElement, hooks: SceneHooks) => Scene | null;

export interface SceneWatchdogSpec {
  /** Milliseconds per frame above which a frame counts as slow. */
  readonly slowFrameMs: number;
  /** Consecutive slow frames before degrading resolution, then falling back. */
  readonly consecutiveLimit: number;
}

/**
 * Adaptive slow-frame safeguard for rich built-in WebGL scenes: fast GPUs never
 * trip it, while slow integrated laptops halve render scale (4× fewer pixels)
 * before stepping down to Canvas 2D.
 */
export const BUILTIN_SHADER_WATCHDOG: SceneWatchdogSpec = {
  slowFrameMs: 28,
  consecutiveLimit: 12,
};

export interface SceneSpec {
  /** Tried in order until one returns a scene. */
  readonly factories: readonly SceneFactory[];
  /** Static CSS `background` shown when no canvas context is available at all. */
  readonly cssFallback: (palette: ScenePalette) => string;
  /** Frame cap while animating (default 20). */
  readonly fps?: number;
  /**
   * A higher frame cap while the pointer is moving the scene, and for a moment after it
   * comes to rest (default `fps`). Motion that answers the hand is where a low cap shows:
   * the eye follows it, and a frame the page makes late is a visible hitch at 30 a second.
   */
  readonly pointerFps?: number;
  /** Render only while the pointer is moving or settling instead of continuously. */
  readonly onDemand?: boolean;
  /** Initial scene clock so the very first and reduced-motion frames look composed. */
  readonly startTime?: number;
  /** Pointer follow rate per second (default 5). */
  readonly pointerRate?: number;
  /** Attach a passive scroll listener to populate `frame.scroll`. */
  readonly trackScroll?: boolean;
  /** Attach a passive text-entry listener to populate `frame.keys`, so a scene can answer typing. */
  readonly trackTyping?: boolean;
  /** Expose `BackdropInstance.burst` so primary clicks feed into `frame.click` & `scene.burst`. */
  readonly acceptsBursts?: boolean;
  /** Optional slow-frame watchdog for untrusted / custom GPU shaders. */
  readonly watchdog?: SceneWatchdogSpec;
}

const DEFAULT_MAX_PIXEL_RATIO = 1.25;
const DEFAULT_MAX_PIXELS = 1_200_000;
const PRESENCE_RATE = 3.2;
const SETTLE_EPSILON_PX = 0.35;
/** Low-pass rate for pointer velocity, and its cap in viewport spans per second. */
const VELOCITY_RATE = 12;
const MAX_POINTER_SPEED = 4;
const VELOCITY_EPSILON = 0.001;
/** How long a scene keeps its `pointerFps` after the pointer has come to rest. */
export const POINTER_FPS_HOLD_MS = 600;
const IDLE_CLICK_AGE = 999;
/** Longest built-in or custom click burst ripple duration before an `onDemand` scene can sleep. */
const CLICK_SETTLE_SECONDS = 4;
/** Shader clocks wrap so float precision never degrades over long sessions. */
export const CLOCK_WRAP_SECONDS = 3600;
/**
 * Radians per second of a motion that turns once per clock wrap. A sway whose rate is a
 * whole multiple of this sits in the same place on both sides of the wrap, so nothing jumps.
 */
export const CLOCK_TURN = (Math.PI * 2) / CLOCK_WRAP_SECONDS;
/** How long a scene's size and colours have to hold still before a frame reads as settled. */
export const SETTLE_MS = 220;
/** How long after the last typed character an `onDemand` scene keeps painting. */
const KEY_SETTLE_SECONDS = 1.5;
/** Pending rAF older than this while visible indicates a dropped/frozen browser callback. */
const STALE_RAF_MS = 2000;
/** Gaps larger than this are browser throttling/background freezes, not GPU shader stalls. */
const WATCHDOG_MAX_GAP_MS = 250;
/** Cap automatic context-loss recoveries to avoid thrashing on permanently unstable GPUs. */
const RECOVERY_WINDOW_MS = 60_000;
export const RECOVERY_COOLDOWN_MS = 2000;
const MAX_RECOVERIES_PER_WINDOW = 3;
/**
 * Grace window (ms) after a tab returns to visibility or focus before recreating a
 * background-released or lost WebGL context, letting Windows DWM / DirectComposition
 * finish screensaver and display-wake transitions cleanly.
 */
export const WAKE_RECOVERY_SETTLE_MS = 300;
/** Proactively release WebGL contexts after a tab stays hidden this long to preserve browser GPU slots. */
export const BACKGROUND_WEBGL_RELEASE_MS = 60_000;

/**
 * Resolves a crisp but bounded backing-store size: the device pixel ratio is
 * capped (default 1.25), multiplied by the scene's render scale, then reduced
 * further when the result would exceed the pixel budget.
 */
export function resolveBackingSize(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
  options: BackingSizeOptions = {},
): { readonly width: number; readonly height: number; readonly pixelRatio: number } {
  const w = Number.isFinite(cssWidth) ? Math.max(1, cssWidth) : 1;
  const h = Number.isFinite(cssHeight) ? Math.max(1, cssHeight) : 1;
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const maxRatio = options.maxPixelRatio ?? DEFAULT_MAX_PIXEL_RATIO;
  let ratio = Math.min(maxRatio, Math.max(0.5, dpr)) * (options.renderScale ?? 1);
  const budget = options.maxPixels ?? DEFAULT_MAX_PIXELS;
  if (w * h * ratio * ratio > budget) {
    ratio = Math.sqrt(budget / (w * h));
  }
  return {
    width: Math.max(1, Math.floor(w * ratio)),
    height: Math.max(1, Math.floor(h * ratio)),
    pixelRatio: ratio,
  };
}

/** A full-viewport, non-interactive canvas for backdrop rendering. */
export function createSceneCanvas(doc: Document): HTMLCanvasElement {
  const canvas = doc.createElement('canvas');
  canvas.style.cssText =
    'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;';
  return canvas;
}

export function mountScene(initial: BackdropContext, spec: SceneSpec): BackdropInstance {
  let ctx = initial;
  let palette = resolveScenePalette(initial);
  const { doc, container, foregroundParent } = initial;
  const win = doc.defaultView ?? globalThis;
  const abort = new AbortController();
  const { signal } = abort;
  const fps = spec.fps ?? 20;
  const frameInterval = 1000 / fps;
  const pointerFrameInterval = 1000 / Math.max(fps, spec.pointerFps ?? fps);
  /** Frame time until which the scene is drawn at its `pointerFps`. */
  let pointerFpsUntil = 0;
  const pointerRate = spec.pointerRate ?? 5;
  const reducedMotion = win.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;

  let canvas: HTMLCanvasElement | null = null;
  let scene: Scene | null = null;
  let cssLayer: HTMLDivElement | null = null;
  let generation = 0;
  let nextFactory = 0;
  let view: SceneViewport = { cssWidth: 0, cssHeight: 0, pixelRatio: 1, width: 0, height: 0 };
  let raf = 0;
  let rafScheduledAt = 0;
  let lastFrame = 0;
  let clock = spec.startTime ?? 0;
  let frameIndex = 0;
  let slowStreak = 0;
  let scaleMultiplier = 1;
  let destroyed = false;
  let needsMeasure = false;
  let needsPrimaryRecovery = false;
  let releasedForBackground = false;
  let bgReleaseTimer: ReturnType<typeof setTimeout> | undefined;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let recoveryRaf = 0;
  let recoveryWindowStart = 0;
  let recoveryAttempts = 0;
  let recoveryEarliestAt = 0;
  let sceneHooks: SceneHooks | null = null;
  let sceneAbort: AbortController | null = null;
  let cachedCtx2d: (CanvasRenderingContext2D & { isContextLost?: () => boolean }) | null = null;

  const clearBgReleaseTimer = (): void => {
    if (bgReleaseTimer !== undefined) {
      clearTimeout(bgReleaseTimer);
      bgReleaseTimer = undefined;
    }
  };

  const scheduleBgWebglRelease = (): void => {
    if (destroyed || !doc.hidden || scene?.kind !== 'webgl' || bgReleaseTimer !== undefined) {
      return;
    }
    bgReleaseTimer = setTimeout(() => {
      bgReleaseTimer = undefined;
      if (destroyed || !doc.hidden || scene?.kind !== 'webgl') {
        return;
      }
      disposeScene();
      releasedForBackground = true;
      needsPrimaryRecovery = true;
    }, BACKGROUND_WEBGL_RELEASE_MS);
  };

  const scheduleRaf = (cb: FrameRequestCallback): number => {
    rafScheduledAt = performance.now();
    return typeof win.requestAnimationFrame === 'function'
      ? win.requestAnimationFrame(cb)
      : requestAnimationFrame(cb);
  };

  const cancelRaf = (id: number): void => {
    if (typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(id);
    } else {
      cancelAnimationFrame(id);
    }
  };

  const target = { x: 0, y: 0, presence: 0, seeded: false };
  const pointer = { x: 0, y: 0, nx: 0.5, ny: 0.5, vx: 0, vy: 0, presence: 0 };
  const click = { x: 0.5, y: 0.5, age: IDLE_CLICK_AGE, count: 0 };
  const clicks = Array.from({ length: MAX_SHADER_CLICKS }, () => ({
    x: 0.5,
    y: 0.5,
    age: IDLE_CLICK_AGE,
    active: 0,
  }));
  let nextClickSlot = 0;
  const scroll = { y: 0, velocity: 0, lastPx: 0, maxPx: 1, boundsAt: 0, dirty: false };
  const keys = { count: 0, age: IDLE_CLICK_AGE };
  /** When the view's size or the theme's colours last changed, and the paint owed once they settle. */
  let changedAt = Number.NEGATIVE_INFINITY;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;

  const animating = (): boolean =>
    !ctx.effects.paused &&
    !doc.hidden &&
    !isFullscreenSuspended(doc) &&
    !(reducedMotion?.matches ?? false);

  const readScrollPx = (): number => {
    const el = doc.scrollingElement ?? doc.documentElement;
    return win.scrollY ?? el?.scrollTop ?? 0;
  };

  const syncScrollMax = (now: number): boolean => {
    const el = doc.scrollingElement ?? doc.documentElement;
    if (!el) {
      return false;
    }
    scroll.maxPx = Math.max(1, el.scrollHeight - (win.innerHeight || el.clientHeight || 1));
    scroll.boundsAt = now;
    return true;
  };

  const refreshScrollBounds = (seedOnly = false, now = performance.now()): void => {
    if (!syncScrollMax(now)) {
      return;
    }
    const currentPx = readScrollPx();
    if (seedOnly) {
      scroll.lastPx = currentPx;
      scroll.velocity = 0;
    }
    scroll.y = clamp(currentPx / scroll.maxPx, 0, 1);
  };

  const sampleScroll = (now: number): void => {
    if (!scroll.dirty) {
      return;
    }
    scroll.dirty = false;
    const currentPx = readScrollPx();
    if (currentPx > scroll.maxPx || now - scroll.boundsAt >= 1500) {
      syncScrollMax(now);
    }
    const delta = currentPx - scroll.lastPx;
    scroll.lastPx = currentPx;
    scroll.velocity = clamp(delta / 120, -1, 1);
    scroll.y = clamp(currentPx / scroll.maxPx, 0, 1);
  };

  const pointerSettled = (): boolean =>
    Math.abs(target.x - pointer.x) < SETTLE_EPSILON_PX &&
    Math.abs(target.y - pointer.y) < SETTLE_EPSILON_PX &&
    Math.abs(target.presence - pointer.presence) < 0.004;

  const demandSettled = (): boolean =>
    pointerSettled() && click.age >= CLICK_SETTLE_SECONDS && keys.age >= KEY_SETTLE_SECONDS;

  const normalizePointer = (): void => {
    pointer.nx = view.cssWidth > 0 ? pointer.x / view.cssWidth : 0.5;
    pointer.ny = view.cssHeight > 0 ? pointer.y / view.cssHeight : 0.5;
  };

  // Speed is only measured while frames run, so it is stale once the loop stops:
  // a paused still frame or the first frame back would otherwise show an old wake.
  const restPointer = (): void => {
    pointer.vx = 0;
    pointer.vy = 0;
  };

  const advancePointer = (dt: number, now: number): void => {
    const follow = easeFactor(pointerRate, dt);
    pointer.x += (target.x - pointer.x) * follow;
    pointer.y += (target.y - pointer.y) * follow;
    pointer.presence += (target.presence - pointer.presence) * easeFactor(PRESENCE_RATE, dt);
    const settled = pointerSettled();
    if (settled) {
      pointer.x = target.x;
      pointer.y = target.y;
      pointer.presence = target.presence;
    }
    const prevNx = pointer.nx;
    const prevNy = pointer.ny;
    normalizePointer();
    if (dt > 0) {
      const blend = easeFactor(VELOCITY_RATE, dt);
      const rawVx = clamp((pointer.nx - prevNx) / dt, -MAX_POINTER_SPEED, MAX_POINTER_SPEED);
      const rawVy = clamp((pointer.ny - prevNy) / dt, -MAX_POINTER_SPEED, MAX_POINTER_SPEED);
      pointer.vx += (rawVx - pointer.vx) * blend;
      pointer.vy += (rawVy - pointer.vy) * blend;
      if (Math.abs(pointer.vx) < VELOCITY_EPSILON && Math.abs(pointer.vy) < VELOCITY_EPSILON) {
        restPointer();
      }
    }
    if (!settled || pointer.vx !== 0 || pointer.vy !== 0) {
      pointerFpsUntil = now + POINTER_FPS_HOLD_MS;
    }
    if (click.count > 0 && click.age < IDLE_CLICK_AGE) {
      click.age = Math.min(IDLE_CLICK_AGE, click.age + dt);
      for (const slot of clicks) {
        if (slot.active > 0 && slot.age < IDLE_CLICK_AGE) {
          slot.age = Math.min(IDLE_CLICK_AGE, slot.age + dt);
        }
      }
    }
    if (keys.count > 0 && keys.age < IDLE_CLICK_AGE) {
      keys.age = Math.min(IDLE_CLICK_AGE, keys.age + dt);
    }
    if (spec.trackScroll && !ctx.calm) {
      sampleScroll(now);
      scroll.velocity *= Math.max(0, 1 - dt * 6);
      if (Math.abs(scroll.velocity) < 0.002) {
        scroll.velocity = 0;
      }
    }
  };

  const checkWatchdog = (started: number, frameOverrunMs: number): void => {
    if (!spec.watchdog || doc.hidden) {
      return;
    }
    const drawMs = performance.now() - started;
    // Allow generous vsync/compositor headroom on rAF overrun so normal host-page
    // ticks or 15Hz occluded-window throttling never falsely kill a healthy shader.
    const overrunThreshold = Math.max(spec.watchdog.slowFrameMs * 2, 60);
    const isSlow = drawMs > spec.watchdog.slowFrameMs || frameOverrunMs > overrunThreshold;
    if (!isSlow) {
      slowStreak = 0;
      return;
    }
    slowStreak += 1;
    if (slowStreak < spec.watchdog.consecutiveLimit) {
      return;
    }
    slowStreak = 0;
    if (scaleMultiplier > 0.5) {
      scaleMultiplier = 0.5;
      measure(view.cssWidth, view.cssHeight);
      return;
    }
    stop();
    sceneHooks?.fallback();
  };

  const frameObj: { -readonly [K in keyof SceneFrame]: SceneFrame[K] } = {
    ctx,
    palette,
    view,
    pointer,
    click,
    clicks,
    scroll,
    keys,
    frameIndex: 0,
    time: 0,
    dt: 0,
    still: false,
    settled: true,
  };

  const paint = (dt: number, still: boolean, frameOverrunMs = 0): void => {
    if (!scene || view.width <= 0 || view.height <= 0) {
      return;
    }
    const started = spec.watchdog && !still ? performance.now() : 0;
    try {
      frameObj.ctx = ctx;
      frameObj.palette = palette;
      frameObj.view = view;
      frameObj.frameIndex = frameIndex;
      frameObj.time = clock % CLOCK_WRAP_SECONDS;
      frameObj.dt = dt;
      frameObj.still = still;
      frameObj.settled = performance.now() - changedAt >= SETTLE_MS;
      scene.render(frameObj);
      frameIndex += 1;
    } catch {
      // A renderer that throws (driver quirk, exotic browser) steps down the
      // fallback chain instead of breaking the host page every frame.
      stop();
      sceneHooks?.fallback();
      return;
    }
    if (!still) {
      checkWatchdog(started, frameOverrunMs);
    }
  };

  // Marks the size or colours as on the move. A running loop sees them settle on a later
  // frame by itself; a stopped one (paused, reduced motion, asleep) is painted once more.
  const unsettle = (): void => {
    changedAt = performance.now();
    if (settleTimer !== undefined) {
      clearTimeout(settleTimer);
    }
    settleTimer = setTimeout(() => {
      settleTimer = undefined;
      changedAt = Number.NEGATIVE_INFINITY;
      if (!destroyed && raf === 0 && !doc.hidden && !isFullscreenSuspended(doc)) {
        paint(0, !animating());
      }
    }, SETTLE_MS);
  };

  const tick = (now: number): void => {
    raf = 0;
    rafScheduledAt = 0;
    if (destroyed || !scene || !animating()) {
      return;
    }
    const interval = now < pointerFpsUntil ? pointerFrameInterval : frameInterval;
    // 0.88x tolerance prevents 60 Hz vsync jitter from skipping every other 30 FPS tick.
    if (lastFrame !== 0 && now - lastFrame < interval * 0.88) {
      raf = scheduleRaf(tick);
      return;
    }
    const elapsedMs = lastFrame === 0 ? 0 : now - lastFrame;
    // Large gaps (>250ms) come from tab throttling, OS sleep, or backgrounding — not GPU stalls.
    const frameOverrunMs =
      lastFrame === 0 || elapsedMs > WATCHDOG_MAX_GAP_MS
        ? 0
        : Math.max(0, elapsedMs - frameInterval);
    const elapsed = lastFrame === 0 ? 1 / fps : Math.min(0.1, elapsedMs / 1000);
    lastFrame = now;
    const dt = elapsed * ctx.effects.speed;
    clock += dt;
    advancePointer(elapsed, now);
    paint(dt, false, frameOverrunMs);
    if (destroyed || !scene || !animating()) {
      return;
    }
    if (spec.onDemand && demandSettled()) {
      return;
    }
    raf = scheduleRaf(tick);
  };

  const stop = (): void => {
    if (raf !== 0) {
      cancelRaf(raf);
      raf = 0;
    }
    rafScheduledAt = 0;
    slowStreak = 0;
    restPointer();
  };

  const start = (): void => {
    if (raf === 0 && !destroyed && scene) {
      lastFrame = 0;
      slowStreak = 0;
      restPointer();
      raf = scheduleRaf(tick);
    }
  };

  const canRecoverPrimary = (): boolean =>
    !destroyed &&
    !doc.hidden &&
    !isFullscreenSuspended(doc) &&
    needsPrimaryRecovery &&
    spec.factories.length > 0;

  const recoveryPending = (): boolean => recoveryTimer !== undefined || recoveryRaf !== 0;

  const clearRecoverySchedule = (): void => {
    if (recoveryTimer !== undefined) {
      clearTimeout(recoveryTimer);
      recoveryTimer = undefined;
    }
    if (recoveryRaf !== 0) {
      cancelRaf(recoveryRaf);
      recoveryRaf = 0;
    }
  };

  const armRecoverableLoss = (): void => {
    clearRecoverySchedule();
    needsPrimaryRecovery = true;
    recoveryEarliestAt = performance.now() + RECOVERY_COOLDOWN_MS;
  };

  const tryRecoverPrimary = (): boolean => {
    if (!canRecoverPrimary()) {
      return false;
    }
    const now = performance.now();
    const fromBackground = releasedForBackground;
    if (!fromBackground) {
      if (recoveryWindowStart === 0 || now - recoveryWindowStart > RECOVERY_WINDOW_MS) {
        recoveryWindowStart = now;
        recoveryAttempts = 0;
      }
      if (recoveryAttempts >= MAX_RECOVERIES_PER_WINDOW) {
        needsPrimaryRecovery = false;
        if (!scene && !cssLayer) {
          mountCssFallback();
        }
        return false;
      }
      recoveryAttempts += 1;
    }
    releasedForBackground = false;
    needsPrimaryRecovery = false;
    nextFactory = 0;
    cssLayer?.remove();
    cssLayer = null;
    mountNext();
    // If the GPU process is still restarting on wake and factory 0 failed to mount,
    // keep recovery armed for a cooled-down retry within the remaining budget.
    if (
      (!scene || nextFactory > 1) &&
      (fromBackground || recoveryAttempts < MAX_RECOVERIES_PER_WINDOW)
    ) {
      needsPrimaryRecovery = true;
      recoveryEarliestAt = now + RECOVERY_COOLDOWN_MS;
    }
    return true;
  };

  const schedulePrimaryRecovery = (): void => {
    if (!canRecoverPrimary() || recoveryPending()) {
      return;
    }
    const now = performance.now();
    const targetAt = releasedForBackground
      ? now + WAKE_RECOVERY_SETTLE_MS
      : Math.max(now + WAKE_RECOVERY_SETTLE_MS, recoveryEarliestAt);
    const delayMs = Math.max(0, Math.ceil(targetAt - now));
    recoveryTimer = setTimeout(() => {
      recoveryTimer = undefined;
      if (!canRecoverPrimary()) {
        return;
      }
      const run = (): void => {
        recoveryRaf = 0;
        if (!canRecoverPrimary()) {
          return;
        }
        const beforeFrame = frameIndex;
        if (tryRecoverPrimary()) {
          sync(frameIndex > beforeFrame);
        }
      };
      if (typeof win.requestAnimationFrame === 'function') {
        recoveryRaf = win.requestAnimationFrame(run);
      } else {
        run();
      }
    }, delayMs);
  };

  const isRafStale = (): boolean =>
    raf !== 0 && rafScheduledAt > 0 && performance.now() - rafScheduledAt > STALE_RAF_MS;

  const clearStaleRaf = (): void => {
    if (isRafStale()) {
      // Browser dropped or froze the queued animation frame; reset so `start()` re-arms cleanly.
      stop();
    }
  };

  const wakeIfNeeded = (): void => {
    const stale = isRafStale();
    if (raf !== 0 && (!needsPrimaryRecovery || recoveryPending()) && !stale) {
      return;
    }
    if (destroyed || !animating()) {
      return;
    }
    if (needsPrimaryRecovery) {
      schedulePrimaryRecovery();
    }
    if (!scene || cachedCtx2d?.isContextLost?.() === true || (spec.onDemand && demandSettled())) {
      return;
    }
    if (stale) {
      stop();
    }
    start();
  };

  const sync = (alreadyPainted = false): void => {
    if (destroyed) {
      return;
    }
    const fullscreenSuspended = isFullscreenSuspended(doc);
    if (doc.hidden || fullscreenSuspended) {
      clearRecoverySchedule();
    } else if (releasedForBackground) {
      schedulePrimaryRecovery();
    }
    if (cssLayer) {
      cssLayer.style.background = spec.cssFallback(palette);
    }
    if (!scene || doc.hidden || fullscreenSuspended || cachedCtx2d?.isContextLost?.() === true) {
      stop();
      if (doc.hidden && scene?.kind === 'webgl') {
        scheduleBgWebglRelease();
      }
      return;
    }
    clearBgReleaseTimer();
    if (animating()) {
      if (!alreadyPainted) {
        paint(0, false);
      }
      if (!spec.onDemand || !demandSettled()) {
        start();
      }
      return;
    }
    stop();
    if (!alreadyPainted) {
      paint(0, true);
    }
  };

  const measure = (hintWidth?: number, hintHeight?: number): void => {
    if (!canvas || !scene) {
      return;
    }
    if (isFullscreenSuspended(doc)) {
      needsMeasure = true;
      return;
    }
    let cssWidth = hintWidth ?? 0;
    let cssHeight = hintHeight ?? 0;
    if (cssWidth <= 0 || cssHeight <= 0) {
      const rect = canvas.getBoundingClientRect();
      cssWidth = rect.width || win.innerWidth || 0;
      cssHeight = rect.height || win.innerHeight || 0;
    }
    if (cssWidth <= 0 || cssHeight <= 0) {
      return;
    }
    needsMeasure = false;
    const size = resolveBackingSize(cssWidth, cssHeight, win.devicePixelRatio || 1, {
      ...scene,
      renderScale: (scene.renderScale ?? 1) * scaleMultiplier,
      maxPixels: Math.max(
        40_000,
        Math.floor((scene.maxPixels ?? DEFAULT_MAX_PIXELS) * scaleMultiplier * scaleMultiplier),
      ),
    });
    if (
      size.width === view.width &&
      size.height === view.height &&
      cssWidth === view.cssWidth &&
      cssHeight === view.cssHeight
    ) {
      return;
    }
    canvas.width = size.width;
    canvas.height = size.height;
    // The first size a scene is given is where it starts, not a change to it.
    if (view.width > 0) {
      unsettle();
    }
    view = { cssWidth, cssHeight, ...size };
    if (!target.seeded) {
      target.x = cssWidth / 2;
      target.y = cssHeight / 2;
      pointer.x = target.x;
      pointer.y = target.y;
    }
    // Normalize against the new size now so a resize never reads as pointer speed.
    normalizePointer();
    scene.resize?.(view);
    if (spec.trackScroll && !ctx.calm) {
      refreshScrollBounds();
    }
    // Repaint immediately: resizing clears the canvas, and waiting for the next
    // capped frame would flash an empty backdrop.
    paint(0, !animating());
  };

  const disposeScene = (): void => {
    clearBgReleaseTimer();
    stop();
    sceneAbort?.abort();
    sceneAbort = null;
    cachedCtx2d = null;
    const oldCanvas = canvas;
    const oldScene = scene;
    canvas = null;
    scene = null;
    // Detach the canvas before tearing down its WebGL/2D context so Chromium drops its
    // DirectComposition surface before releasing the GPU backing store.
    oldCanvas?.remove();
    oldScene?.dispose?.();
    releaseCanvas(oldCanvas);
    view = { cssWidth: 0, cssHeight: 0, pixelRatio: 1, width: 0, height: 0 };
  };

  const mountCssFallback = (): void => {
    if (cssLayer) {
      return;
    }
    cssLayer = doc.createElement('div');
    cssLayer.dataset.fsRenderer = 'css';
    cssLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
    cssLayer.style.background = spec.cssFallback(palette);
    container.append(cssLayer);
  };

  const mountNext = (): void => {
    disposeScene();
    scaleMultiplier = 1;
    slowStreak = 0;
    lastFrame = 0;
    generation += 1;
    const current = generation;
    const hooks: SceneHooks = {
      foregroundParent,
      fallback: (options) => {
        if (destroyed || current !== generation) {
          return;
        }
        if (options?.recoverable) {
          armRecoverableLoss();
        }
        // Defer so a scene never disposes itself in the middle of a render.
        queueMicrotask(() => {
          if (destroyed || current !== generation) {
            return;
          }
          // When a background or fullscreen tab loses its GPU context, wait until the tab
          // returns before remounting instead of burning through fallbacks.
          if (options?.recoverable && (doc.hidden || isFullscreenSuspended(doc))) {
            disposeScene();
            return;
          }
          mountNext();
          sync();
        });
      },
    };
    sceneHooks = hooks;
    while (nextFactory < spec.factories.length) {
      const factory = spec.factories[nextFactory];
      nextFactory += 1;
      const candidate = createSceneCanvas(doc);
      container.append(candidate);
      let created: Scene | null = null;
      try {
        created = factory?.(candidate, hooks) ?? null;
      } catch {
        created = null;
      }
      if (created) {
        candidate.dataset.fsRenderer = created.kind;
        canvas = candidate;
        scene = created;
        if (created.kind === 'canvas2d') {
          cachedCtx2d = candidate.getContext('2d') as
            | (CanvasRenderingContext2D & { isContextLost?: () => boolean })
            | null;
          sceneAbort = new AbortController();
          candidate.addEventListener(
            'contextlost',
            (event) => {
              event.preventDefault();
              armRecoverableLoss();
              stop();
            },
            { signal: sceneAbort.signal },
          );
          candidate.addEventListener(
            'contextrestored',
            () => {
              if (!destroyed && current === generation) {
                clearRecoverySchedule();
                needsPrimaryRecovery = true;
                if (!doc.hidden && !isFullscreenSuspended(doc)) {
                  tryRecoverPrimary();
                  sync();
                }
              }
            },
            { signal: sceneAbort.signal },
          );
        }
        measure();
        return;
      }
      candidate.remove();
    }
    mountCssFallback();
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === 'touch' || !ctx.effects.interactive || isFullscreenSuspended(doc)) {
      return;
    }
    target.x = event.clientX;
    target.y = event.clientY;
    target.presence = 1;
    if (!target.seeded) {
      target.seeded = true;
      pointer.x = target.x;
      pointer.y = target.y;
      // Normalize now so the jump to the first real position never reads as speed.
      normalizePointer();
    }
    wakeIfNeeded();
  };

  const onPointerOut = (event: PointerEvent): void => {
    if (event.relatedTarget) {
      return;
    }
    target.presence = 0;
    if (spec.onDemand && animating() && !pointerSettled()) {
      start();
    }
  };

  // Counts text going into an editable field and nothing else. `beforeinput` fires only for
  // real text entry, so shortcuts and keys that scroll or move focus never register, and the
  // event is never looked at, so what was typed stays unknown here.
  const onTextEntry = (): void => {
    if (!ctx.effects.interactive || isFullscreenSuspended(doc)) {
      return;
    }
    keys.count += 1;
    keys.age = 0;
    wakeIfNeeded();
  };

  const resume = (remeasure = false): void => {
    if (destroyed) {
      return;
    }
    if (doc.hidden || isFullscreenSuspended(doc)) {
      if (remeasure) {
        needsMeasure = true;
      }
      sync();
      return;
    }
    clearBgReleaseTimer();
    const beforeFrame = frameIndex;
    if (cachedCtx2d?.isContextLost?.() === true) {
      needsPrimaryRecovery = true;
    }
    if (needsPrimaryRecovery) {
      schedulePrimaryRecovery();
    }
    if (remeasure || needsMeasure) {
      measure();
    }
    clearStaleRaf();
    sync(frameIndex > beforeFrame || raf !== 0);
  };

  const onWake = (): void => resume();

  const stopFullscreenWatch = watchFullscreenSuspension(doc, (suspended) => {
    if (destroyed) {
      return;
    }
    if (suspended) {
      clearRecoverySchedule();
      stop();
      return;
    }
    resume(true);
  });

  mountNext();

  // Observe the stable container (not the canvas) so fallbacks keep resizing.
  let resizeObserver: ResizeObserver | undefined;
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      measure(box?.width, box?.height);
    });
    resizeObserver.observe(container);
  } else {
    win.addEventListener('resize', () => measure(), { signal, passive: true });
  }
  doc.addEventListener('visibilitychange', onWake, { signal });
  doc.addEventListener('resume', onWake, { signal });
  win.addEventListener('pageshow', onWake, { signal });
  win.addEventListener('focus', onWake, { signal });
  reducedMotion?.addEventListener?.('change', () => sync(), { signal });
  doc.addEventListener('pointermove', onPointerMove, { signal, passive: true, capture: true });
  doc.addEventListener('pointerout', onPointerOut, { signal, passive: true, capture: true });
  if (spec.trackTyping) {
    doc.addEventListener('beforeinput', onTextEntry, { signal, passive: true, capture: true });
  }
  if (spec.trackScroll) {
    if (!ctx.calm) {
      refreshScrollBounds(true);
    }
    win.addEventListener(
      'scroll',
      () => {
        if (!ctx.calm) {
          scroll.dirty = true;
        }
      },
      { signal, passive: true },
    );
  }
  sync();

  return {
    update(next) {
      const wasCalm = Boolean(ctx.calm);
      ctx = next;
      const nextPalette = resolveScenePalette(next);
      // Keep the same object while colors are unchanged so derived caches stay warm.
      if (nextPalette.key !== palette.key) {
        palette = nextPalette;
        unsettle();
      }
      if (!ctx.effects.interactive) {
        target.presence = 0;
      }
      if (ctx.calm) {
        scroll.dirty = false;
        scroll.velocity = 0;
      } else if (wasCalm && spec.trackScroll) {
        refreshScrollBounds(true);
      }
      sync();
    },
    ...(spec.acceptsBursts
      ? {
          burst(normX: number, normY: number) {
            if (destroyed || !ctx.effects.interactive || isFullscreenSuspended(doc)) {
              return;
            }
            click.x = clamp(normX, 0, 1);
            click.y = clamp(normY, 0, 1);
            click.age = 0;
            click.count += 1;
            const slot = clicks[nextClickSlot];
            if (slot) {
              slot.x = click.x;
              slot.y = click.y;
              slot.age = 0;
              slot.active = 1;
            }
            nextClickSlot = (nextClickSlot + 1) % clicks.length;
            wakeIfNeeded();
            scene?.burst?.(click.x, click.y);
          },
        }
      : {}),
    retire() {
      scene?.retire?.();
    },
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      stopFullscreenWatch();
      clearBgReleaseTimer();
      clearRecoverySchedule();
      clearTimeout(settleTimer);
      abort.abort();
      resizeObserver?.disconnect();
      disposeScene();
      cssLayer?.remove();
      cssLayer = null;
    },
  };
}
