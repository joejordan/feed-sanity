import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SceneSpec } from './renderers/scene-host';
import { SHADOW_ATTACHED_EVENT } from '../../engines/shadow';
import { OWN_ATTR } from '../surface';
import { CLICK_FX_OWN_VALUE } from '../theme-engine/emitters';
import { createSignalCssBridge } from '../theme-engine/signals';
import { canAnimateThemeTransition } from '../theming/transition';
import { createEffectsLayerController } from './controller';
import { mountDigitalRain } from './digital-rain/mount';
import {
  FULLSCREEN_EXIT_SETTLE_MS,
  isDocumentFullscreen,
  isFullscreenSuspended,
  watchFullscreenSuspension,
} from './fullscreen';
import { DEFAULT_THEME_EFFECTS } from './model';
import { createForegroundLayer, FOREGROUND_OWN_VALUE } from './renderers/foreground';
import { mountScene } from './renderers/scene-host';
import { BACKDROP_OWN_VALUE } from './surfaces';
import { installCanvasRecorder } from './testing';

function setViewportSize(width: number, height: number): void {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('innerHeight', height);
}

function setFullscreenElement(
  el: Element | null,
  prop: 'fullscreenElement' | 'webkitFullscreenElement' = 'fullscreenElement',
): void {
  Object.defineProperty(document, prop, {
    configurable: true,
    value: el,
  });
  document.dispatchEvent(
    new Event(prop === 'webkitFullscreenElement' ? 'webkitfullscreenchange' : 'fullscreenchange'),
  );
}

function setDocumentHidden(hidden: boolean, notify = true): void {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
  if (notify) {
    document.dispatchEvent(new Event('visibilitychange'));
  }
}

function stubHostAnimations(host: HTMLElement, anims: readonly MockAnimation[]): void {
  Object.defineProperty(host.shadowRoot ?? host, 'getAnimations', {
    configurable: true,
    value: () => [...anims],
  });
}

function clearDocumentOverrides(): void {
  Reflect.deleteProperty(document, 'fullscreenElement');
  Reflect.deleteProperty(document, 'webkitFullscreenElement');
  Reflect.deleteProperty(document, 'hidden');
}

interface MockAnimation {
  playState: AnimationPlayState;
  readonly effect: { readonly target: Element } | null;
  readonly pause: ReturnType<typeof vi.fn<() => void>>;
  readonly play: ReturnType<typeof vi.fn<() => void>>;
}

function createMockAnimation(
  playState: AnimationPlayState,
  target: Element | null = null,
): MockAnimation {
  const anim: MockAnimation = {
    playState,
    effect: target ? { target } : null,
    pause: vi.fn(() => {
      anim.playState = 'paused';
    }),
    play: vi.fn(() => {
      anim.playState = 'running';
    }),
  };
  return anim;
}

describe('Fullscreen suspension lifecycle', () => {
  const cleanups: Array<() => void> = [];
  const track = (fn: () => void): (() => void) => {
    cleanups.push(fn);
    return fn;
  };

  afterEach(() => {
    for (const fn of cleanups.splice(0).reverse()) {
      fn();
    }
    clearDocumentOverrides();
    document.documentElement.style.removeProperty('--fs-ptr-angle');
    document.body.textContent = '';
    for (const el of document.documentElement.querySelectorAll(`[${OWN_ATTR}]`)) {
      el.remove();
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('suspends immediately on fullscreen enter, holds across exit settle + rAF, cancels mid-settle and mid-rAF on re-enter, and ref-counts listeners', () => {
    vi.useFakeTimers();
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    const cancelRafSpy = vi.fn((id: number) => {
      rafQueue.delete(id);
    });
    vi.stubGlobal('cancelAnimationFrame', cancelRafSpy);
    const flushRaf = (): void => {
      const cbs = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of cbs) {
        cb(performance.now());
      }
    };

    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const events: boolean[] = [];
    const secondEvents: boolean[] = [];

    const unsub1 = track(watchFullscreenSuspension(document, (s) => events.push(s)));
    const unsub2 = track(watchFullscreenSuspension(document, (s) => secondEvents.push(s)));

    const fsAdds = addSpy.mock.calls.filter(([type]) => type === 'fullscreenchange').length;
    expect(fsAdds).toBe(1);
    expect(isDocumentFullscreen(document)).toBe(false);
    expect(isFullscreenSuspended(document)).toBe(false);
    expect(canAnimateThemeTransition(document)).toBe(true);

    const player = document.createElement('div');
    setFullscreenElement(player);
    expect(isDocumentFullscreen(document)).toBe(true);
    expect(isFullscreenSuspended(document)).toBe(true);
    expect(canAnimateThemeTransition(document)).toBe(false);
    expect(events).toEqual([true]);
    expect(secondEvents).toEqual([true]);

    // Exiting fullscreen keeps suspension active throughout the settle timer.
    setFullscreenElement(null);
    expect(isDocumentFullscreen(document)).toBe(false);
    expect(isFullscreenSuspended(document)).toBe(true);
    expect(events).toEqual([true]);

    // Re-entering fullscreen mid-settle timer cancels pending resume.
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS - 50);
    setFullscreenElement(player);
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS + 50);
    expect(isFullscreenSuspended(document)).toBe(true);
    expect(events).toEqual([true]);

    // Exiting fullscreen again: right after FULLSCREEN_EXIT_SETTLE_MS (before rAF fires),
    // suspension is STILL held waiting for the next animation frame.
    setFullscreenElement(null);
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS);
    expect(rafQueue.size).toBe(1);
    expect(isFullscreenSuspended(document)).toBe(true);

    // Re-entering fullscreen while settleRaf is pending cancels the rAF cleanly.
    setFullscreenElement(player);
    expect(cancelRafSpy).toHaveBeenCalledTimes(1);
    expect(rafQueue.size).toBe(0);
    expect(isFullscreenSuspended(document)).toBe(true);

    // Final exit resumes only once both FULLSCREEN_EXIT_SETTLE_MS and rAF complete.
    setFullscreenElement(null);
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS);
    expect(isFullscreenSuspended(document)).toBe(true);
    flushRaf();
    expect(isFullscreenSuspended(document)).toBe(false);
    expect(canAnimateThemeTransition(document)).toBe(true);
    expect(events).toEqual([true, false]);
    expect(secondEvents).toEqual([true, false]);

    // Webkit fullscreen prefix also suspends cleanly.
    setFullscreenElement(player, 'webkitFullscreenElement');
    expect(isFullscreenSuspended(document)).toBe(true);
    setFullscreenElement(null, 'webkitFullscreenElement');
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS);
    flushRaf();
    expect(isFullscreenSuspended(document)).toBe(false);

    unsub1();
    expect(removeSpy.mock.calls.filter(([type]) => type === 'fullscreenchange')).toHaveLength(0);
    unsub2();
    expect(removeSpy.mock.calls.filter(([type]) => type === 'fullscreenchange')).toHaveLength(1);
  });

  it('suspends scene rAF, ResizeObserver allocations, and foreground overlays across fullscreen transitions', () => {
    vi.useFakeTimers();
    setViewportSize(1280, 720);
    installCanvasRecorder();

    const resizeCallbacks: Array<(entries: readonly ResizeObserverEntry[]) => void> = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: (entries: readonly ResizeObserverEntry[]) => void) {
          resizeCallbacks.push(cb);
        }
        observe(): void {
          // Test stub.
        }
        disconnect(): void {
          // Test stub.
        }
      },
    );

    const container = document.createElement('div');
    document.body.append(container);

    let renderCount = 0;
    let resizeCount = 0;
    const spec: SceneSpec = {
      factories: [
        () => ({
          kind: 'canvas2d',
          resize() {
            resizeCount += 1;
          },
          render() {
            renderCount += 1;
          },
        }),
      ],
      cssFallback: () => '#000',
      fps: 30,
    };

    const foreground = createForegroundLayer(document);
    track(() => foreground.destroy());
    const flake = document.createElement('span');
    foreground.add(flake);
    const fgHost = document.documentElement.querySelector<HTMLElement>(
      `[${OWN_ATTR}="${FOREGROUND_OWN_VALUE}"]`,
    );
    expect(fgHost).not.toBeNull();
    expect(fgHost?.style.display).toBe('');

    const instance = mountScene(
      {
        doc: document,
        container,
        palette: null,
        hostScheme: 'dark',
        effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
      },
      spec,
    );
    track(() => instance.destroy());

    const initialRenders = renderCount;
    const initialResizes = resizeCount;
    expect(initialRenders).toBeGreaterThan(0);
    expect(initialResizes).toBe(1);

    const fireResize = (width: number, height: number): void => {
      for (const cb of resizeCallbacks) {
        cb([{ contentRect: { width, height } } as unknown as ResizeObserverEntry]);
      }
    };

    // Enter fullscreen: foreground hides, rAF stops, and fullscreen-sized ResizeObserver events are ignored.
    const player = document.createElement('div');
    setFullscreenElement(player);
    expect(fgHost?.style.display).toBe('none');

    const rendersAtEnter = renderCount;
    fireResize(2560, 1440);
    vi.advanceTimersByTime(500);
    expect(resizeCount).toBe(initialResizes);
    expect(renderCount).toBe(rendersAtEnter);

    // Exit fullscreen back to original windowed size: ResizeObserver and window focus during the
    // exit settle window trigger zero GPU resizes or draws.
    setFullscreenElement(null);
    fireResize(1280, 720);
    globalThis.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS - 40);
    expect(fgHost?.style.display).toBe('none');
    expect(resizeCount).toBe(initialResizes);
    expect(renderCount).toBe(rendersAtEnter);

    // Once the settle window + rAF completes, foreground restores and animation resumes cleanly
    // without reallocating the canvas backing store when returning to the same 1280x720 size.
    vi.advanceTimersByTime(80);
    expect(fgHost?.style.display).toBe('');
    expect(resizeCount).toBe(initialResizes);
    expect(renderCount).toBeGreaterThan(rendersAtEnter);

    // If the window size actually changed while fullscreen, resuming resizes once on the settled window.
    setFullscreenElement(player);
    setViewportSize(1024, 640);
    setFullscreenElement(null);
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS + 40);
    expect(resizeCount).toBe(initialResizes + 1);
  });

  it('hides backdropHost and suppresses click-fx bursts during fullscreen and exit settle in EffectsLayerController', () => {
    vi.useFakeTimers();
    setViewportSize(1280, 720);
    installCanvasRecorder();

    const controller = createEffectsLayerController(document);
    track(() => controller.dispose());
    controller.sync(
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'snowy-lane', click: 'snowflakes', interactive: true },
      null,
      'dark',
    );

    const backdropHost = document.body.querySelector<HTMLElement>(
      `[${OWN_ATTR}="${BACKDROP_OWN_VALUE}"]`,
    );
    expect(backdropHost).not.toBeNull();
    expect(backdropHost?.style.display).toBe('');
    expect(controller.isBackdropConnected()).toBe(true);

    const player = document.createElement('div');
    const exitBtn = document.createElement('button');
    player.append(exitBtn);
    document.body.append(player);

    const clickExitBtn = (): void => {
      exitBtn.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 640, clientY: 360 }),
      );
    };

    // Positive control: clicking before fullscreen mounts the click-fx overlay.
    clickExitBtn();
    expect(document.querySelector(`[${OWN_ATTR}="${CLICK_FX_OWN_VALUE}"]`)).not.toBeNull();

    // Enter fullscreen: backdropHost hides (stays connected), existing click-fx overlay clears,
    // and clicking the Exit Fullscreen button does NOT mount click-fx.
    setFullscreenElement(player);
    expect(backdropHost?.style.display).toBe('none');
    expect(controller.isBackdropConnected()).toBe(true);
    expect(document.querySelector(`[${OWN_ATTR}="${CLICK_FX_OWN_VALUE}"]`)).toBeNull();
    clickExitBtn();
    expect(document.querySelector(`[${OWN_ATTR}="${CLICK_FX_OWN_VALUE}"]`)).toBeNull();

    // During the exit settle window, backdropHost stays hidden and clicks stay suppressed.
    setFullscreenElement(null);
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS - 40);
    expect(backdropHost?.style.display).toBe('none');
    clickExitBtn();
    expect(document.querySelector(`[${OWN_ATTR}="${CLICK_FX_OWN_VALUE}"]`)).toBeNull();

    // After settle completes, backdropHost restores and click-fx works normally again.
    vi.advanceTimersByTime(80);
    expect(backdropHost?.style.display).toBe('');
    clickExitBtn();
    expect(document.querySelector(`[${OWN_ATTR}="${CLICK_FX_OWN_VALUE}"]`)).not.toBeNull();
  });

  it('pauses digital rain and reactive signal CSS writes while fullscreen is suspended', () => {
    vi.useFakeTimers();
    setViewportSize(1280, 720);
    const recorder = installCanvasRecorder();

    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const rain = mountDigitalRain(canvas);
    track(() => rain.destroy());
    vi.advanceTimersByTime(60);
    const drawsBeforeFullscreen = recorder.main.length;
    expect(drawsBeforeFullscreen).toBeGreaterThan(0);

    const bridge = createSignalCssBridge(document);
    track(() => bridge.dispose());
    bridge.sync({
      enabled: true,
      interactive: true,
      paused: false,
      palette: null,
      scheme: 'dark',
      params: {},
      signals: {
        angle: { kind: 'expr', expr: '$signal.pointer.angle', unit: 'deg' },
      },
      reactiveVars: { '--fs-ptr-angle': 'angle' },
    });

    const player = document.createElement('div');
    setFullscreenElement(player);
    const drawsAtFullscreen = recorder.main.length;

    // Digital rain draws and reactive CSS variable writes both stay paused while fullscreen.
    document.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        pointerType: 'mouse',
        clientX: 100,
        clientY: 100,
      }),
    );
    vi.advanceTimersByTime(200);
    expect(recorder.main.length).toBe(drawsAtFullscreen);
    expect(document.documentElement.style.getPropertyValue('--fs-ptr-angle')).toBe('');

    // After exiting fullscreen + settle, both digital rain and reactive CSS variables resume cleanly.
    setFullscreenElement(null);
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS + 80);
    expect(recorder.main.length).toBeGreaterThan(drawsAtFullscreen);
    document.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        pointerType: 'mouse',
        clientX: 900,
        clientY: 200,
      }),
    );
    vi.advanceTimersByTime(100);
    expect(document.documentElement.style.getPropertyValue('--fs-ptr-angle')).not.toBe('');
  });

  it('handles mid-dispatch unsubscribe, mid-crossfade opacity snap, shadow-tree WAAPI ordering, and hidden fullscreen exit', () => {
    vi.useFakeTimers();
    setViewportSize(1280, 720);
    installCanvasRecorder();

    // 1. Mid-dispatch unsubscribe is not invoked during the same fullscreen notification.
    let unsubSibling: (() => void) | undefined;
    const siblingSpy = vi.fn();
    const unsubFirst = track(
      watchFullscreenSuspension(document, () => {
        unsubSibling?.();
      }),
    );
    unsubSibling = track(watchFullscreenSuspension(document, siblingSpy));
    const player = document.createElement('div');
    setFullscreenElement(player);
    expect(siblingSpy).not.toHaveBeenCalled();
    setFullscreenElement(null);
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS + 40);
    unsubFirst();

    // 2. Entering fullscreen mid-crossfade snaps incoming backdropHost opacity instead of leaving it at 0.
    const controller = createEffectsLayerController(document);
    track(() => controller.dispose());
    controller.sync(
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora', intensity: 0.85 },
      null,
      'dark',
    );
    controller.sync(
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'snowy-lane', intensity: 0.72 },
      null,
      'dark',
      { transition: true },
    );
    const incomingHost = document.body.querySelector<HTMLElement>(
      `[${OWN_ATTR}="${BACKDROP_OWN_VALUE}"]`,
    );
    expect(incomingHost?.style.opacity).toBe('0');
    setFullscreenElement(player);
    expect(incomingHost?.style.display).toBe('none');
    expect(incomingHost?.style.opacity).toBe('0.72');
    setFullscreenElement(null);
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS + 40);
    expect(incomingHost?.style.display).toBe('');
    expect(incomingHost?.style.opacity).toBe('0.72');
    controller.dispose();

    // 3. Foreground shadow-tree WAAPI animations pause on fullscreen enter, skip removed/hidden
    // elements on resume, and reconcile via `tend()` before a scene re-pauses them on exit.
    const foreground = createForegroundLayer(document);
    track(() => foreground.destroy());
    const activeFlake = document.createElement('span');
    const pausedFlake = document.createElement('span');
    const removedFlake = document.createElement('span');
    const hiddenFlake = document.createElement('span');
    foreground.add(activeFlake);
    foreground.add(pausedFlake);
    foreground.add(removedFlake);
    foreground.add(hiddenFlake);
    const fgHost = document.documentElement.querySelector<HTMLElement>(
      `[${OWN_ATTR}="${FOREGROUND_OWN_VALUE}"]`,
    )!;
    const activeAnim = createMockAnimation('running', activeFlake);
    const alreadyPausedAnim = createMockAnimation('paused', pausedFlake);
    const removedAnim = createMockAnimation('running', removedFlake);
    const hiddenAnim = createMockAnimation('running', hiddenFlake);
    stubHostAnimations(fgHost, [activeAnim, alreadyPausedAnim, removedAnim, hiddenAnim]);
    setFullscreenElement(player);
    expect(activeAnim.pause).toHaveBeenCalledTimes(1);
    expect(alreadyPausedAnim.pause).not.toHaveBeenCalled();
    expect(removedAnim.pause).toHaveBeenCalledTimes(1);
    expect(hiddenAnim.pause).toHaveBeenCalledTimes(1);

    // Simulate a scene removing one flake and hiding+pausing another before foreground's own listener runs.
    foreground.remove(removedFlake);
    hiddenFlake.style.visibility = 'hidden';

    setFullscreenElement(null);
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS + 40);
    expect(activeAnim.play).toHaveBeenCalledTimes(1);
    expect(alreadyPausedAnim.play).not.toHaveBeenCalled();
    expect(removedAnim.play).not.toHaveBeenCalled();
    expect(hiddenAnim.play).not.toHaveBeenCalled();
    foreground.destroy();

    // 4. Mounting during fullscreen, exiting while tab is hidden (exact settle timeout bypasses rAF),
    // then returning via visibilitychange measures & paints cleanly.
    setFullscreenElement(player);
    const container = document.createElement('div');
    document.body.append(container);
    let hiddenResizes = 0;
    let hiddenRenders = 0;
    const scene = mountScene(
      {
        doc: document,
        container,
        palette: null,
        hostScheme: 'dark',
        effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
      },
      {
        factories: [
          () => ({
            kind: 'canvas2d',
            resize() {
              hiddenResizes += 1;
            },
            render() {
              hiddenRenders += 1;
            },
          }),
        ],
        cssFallback: () => '#000',
        fps: 30,
      },
    );
    track(() => scene.destroy());
    expect(hiddenResizes).toBe(0);
    expect(hiddenRenders).toBe(0);

    setDocumentHidden(true, false);
    setFullscreenElement(null);
    // Exact FULLSCREEN_EXIT_SETTLE_MS (without advancing into rAF) clears suspension while doc.hidden is true.
    vi.advanceTimersByTime(FULLSCREEN_EXIT_SETTLE_MS);
    expect(isFullscreenSuspended(document)).toBe(false);
    expect(hiddenResizes).toBe(0);
    expect(hiddenRenders).toBe(0);

    setDocumentHidden(false);
    expect(hiddenResizes).toBe(1);
    expect(hiddenRenders).toBeGreaterThan(0);
  });

  it('suspends foreground animations when hidden or while an in-page video plays, and detaches scene canvases before dispose', () => {
    installCanvasRecorder();
    setViewportSize(1280, 720);

    // 1. Foreground pauses & hides host on `document.hidden`, and hides only moving non-canvas
    // overlays while an in-page `<video>` is playing (leaving static corner frost visible).
    const foreground = createForegroundLayer(document);
    track(() => foreground.destroy());
    const frost = foreground.addCanvas('bottom:0;left:0')!;
    const flake = document.createElement('span');
    foreground.add(flake);
    const fgHost = document.documentElement.querySelector<HTMLElement>(
      `[${OWN_ATTR}="${FOREGROUND_OWN_VALUE}"]`,
    )!;
    const frostAnim = createMockAnimation('running', frost.canvas);
    const flakeAnim = createMockAnimation('running', flake);
    stubHostAnimations(fgHost, [frostAnim, flakeAnim]);

    // Tab hidden suspends the entire foreground host and pauses every animation.
    setDocumentHidden(true);
    expect(fgHost.style.display).toBe('none');
    expect(frostAnim.pause).toHaveBeenCalledTimes(1);
    expect(flakeAnim.pause).toHaveBeenCalledTimes(1);

    setDocumentHidden(false);
    expect(fgHost.style.display).toBe('');
    expect(frostAnim.play).toHaveBeenCalledTimes(1);
    expect(flakeAnim.play).toHaveBeenCalledTimes(1);

    // In-page playing `<video>` pauses & hides moving flakes while keeping static corner frost up.
    const video = document.createElement('video');
    Object.defineProperty(video, 'paused', { configurable: true, get: () => false });
    Object.defineProperty(video, 'ended', { configurable: true, get: () => false });
    document.body.append(video);
    video.dispatchEvent(new Event('playing'));
    expect(fgHost.style.display).toBe('');
    expect(frost.canvas.style.display).not.toBe('none');
    expect(frostAnim.pause).toHaveBeenCalledTimes(1);
    expect(flake.style.display).toBe('none');
    expect(flakeAnim.pause).toHaveBeenCalledTimes(2);

    // Pausing the video restores the flake cleanly.
    video.dispatchEvent(new Event('pause'));
    expect(flake.style.display).toBe('');
    expect(flakeAnim.play).toHaveBeenCalledTimes(2);

    // Detaching a playing video without a `pause` event self-heals on `tend()`.
    video.dispatchEvent(new Event('playing'));
    expect(flake.style.display).toBe('none');
    // Calling `.play()` while a video is playing is re-paused when `tend(true)` resweeps.
    flakeAnim.play();
    expect(flakeAnim.playState).toBe('running');
    foreground.tend(true);
    expect(flakeAnim.playState).toBe('paused');

    video.remove();
    foreground.tend();
    expect(flake.style.display).toBe('');
    expect(flakeAnim.playState).toBe('running');

    // Late-attached open ShadowRoot `<video>` (e.g. Reddit Shreddit) also pauses moving flakes.
    const shadowHost = document.createElement('div');
    document.body.append(shadowHost);
    const shadow = shadowHost.attachShadow({ mode: 'open' });
    const shadowVideo = document.createElement('video');
    Object.defineProperty(shadowVideo, 'paused', { configurable: true, get: () => false });
    Object.defineProperty(shadowVideo, 'ended', { configurable: true, get: () => false });
    shadow.append(shadowVideo);
    shadowHost.dispatchEvent(new Event(SHADOW_ATTACHED_EVENT, { bubbles: true, composed: true }));
    shadowVideo.dispatchEvent(new Event('playing'));
    expect(flake.style.display).toBe('none');
    expect(flakeAnim.playState).toBe('paused');
    shadowVideo.dispatchEvent(new Event('pause'));
    expect(flake.style.display).toBe('');
    expect(flakeAnim.playState).toBe('running');
    foreground.destroy();

    // 2. Scene canvas omits forced `will-change`/`translateZ` and detaches from DOM before
    // `scene.dispose()` tears down its GPU context, then releases its pixel backing store.
    const container = document.createElement('div');
    document.body.append(container);
    let mountedCanvas: HTMLCanvasElement | null = null;
    let connectedDuringDispose: boolean | null = null;
    const instance = mountScene(
      {
        doc: document,
        container,
        palette: null,
        hostScheme: 'dark',
        effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
      },
      {
        factories: [
          (canvas) => {
            mountedCanvas = canvas;
            return {
              kind: 'canvas2d',
              render() {
                // No-op test scene.
              },
              dispose() {
                connectedDuringDispose = canvas.isConnected;
              },
            };
          },
        ],
        cssFallback: () => '#000',
        fps: 30,
      },
    );
    track(() => instance.destroy());
    expect(mountedCanvas).not.toBeNull();
    expect(mountedCanvas!.style.willChange).toBe('');
    expect(mountedCanvas!.style.transform).toBe('');
    expect(mountedCanvas!.width).toBeGreaterThan(0);

    instance.destroy();
    expect(connectedDuringDispose).toBe(false);
    expect(mountedCanvas!.width).toBe(0);
    expect(mountedCanvas!.height).toBe(0);
  });
});
