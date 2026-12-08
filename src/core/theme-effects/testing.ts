// Test helpers for canvas backdrop scenes: a 2D context that records what was
// drawn instead of drawing it, animation frames stepped by hand, and a mount
// harness that cleans up after each test.

import { vi } from 'vitest';
import type { ThemePalette } from '../theming';
import type { BackdropContext, BackdropInstance } from './backdrops';
import type { BackdropEffectId, ThemeEffectsConfig } from './model';
import type { Rgb, ScenePalette } from './renderers/palette';
import type { SceneSpec } from './renderers/scene-host';
import { DEFAULT_THEME_EFFECTS } from './model';
import { resolveScenePalette } from './renderers/palette';
import { mountScene } from './renderers/scene-host';

export interface CanvasRecorder {
  /** Every call made on any 2D context, in order. */
  readonly calls: string[];
  /** Calls made on the visible scene canvas (offscreen sprites are left out). */
  readonly main: string[];
  /** Calls made on a canvas inside a shadow root, which is where foreground decorations draw. */
  readonly shadow: string[];
  /** Composite modes active for each `drawImage` on the scene canvas. */
  readonly blits: string[];
}

/**
 * A 2D context that paints nothing and reports each call to `onCall`. Gradients and
 * image data come back as stand-ins, so a renderer can run against it unchanged.
 */
export function recordingContext(
  onCall: (name: string, args: readonly unknown[], state: Record<string | symbol, unknown>) => void,
  canvas?: HTMLCanvasElement,
): CanvasRenderingContext2D {
  const gradient = { addColorStop: () => undefined };
  const state: Record<string | symbol, unknown> = canvas ? { canvas } : {};
  return new Proxy(state, {
    get(target, prop) {
      if (typeof prop !== 'string' || prop in target) {
        return target[prop];
      }
      return (...args: unknown[]) => {
        onCall(prop, args, target);
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return gradient;
        }
        if (prop === 'createImageData') {
          const [w, h] = args as [number, number];
          return { data: new Uint8ClampedArray(w * h * 4) };
        }
        if (prop === 'measureText') {
          return { width: 12 };
        }
      };
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

/**
 * Replaces every canvas's 2D context with one that records its calls and paints nothing.
 * `onMain` is told of each call on the scene canvas, with its arguments and the drawing
 * state in force (`fillStyle`, `globalCompositeOperation`, …), for a test that needs more
 * than a count.
 */
export function installCanvasRecorder(
  onMain?: (
    name: string,
    args: readonly unknown[],
    state: Readonly<Record<string | symbol, unknown>>,
  ) => void,
): CanvasRecorder {
  const recorder: CanvasRecorder = { calls: [], main: [], shadow: [], blits: [] };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext(
    this: HTMLCanvasElement,
    type: string,
  ) {
    if (type !== '2d') {
      return null;
    }
    return recordingContext((name, args, state) => {
      recorder.calls.push(name);
      if (!this.isConnected) {
        return;
      }
      if (this.getRootNode() !== this.ownerDocument) {
        recorder.shadow.push(name);
        return;
      }
      recorder.main.push(name);
      if (name === 'drawImage') {
        recorder.blits.push(String(state.globalCompositeOperation ?? 'source-over'));
      }
      onMain?.(name, args, state);
    }, this);
  } as typeof HTMLCanvasElement.prototype.getContext);
  return recorder;
}

export interface FrameStepper {
  /** Animation frames waiting to run. */
  readonly pending: number;
  /** Runs `count` frames, one step apart. */
  run: (count: number) => void;
}

/** Milliseconds between two frames of the stepper unless a test asks for another pace. */
export const FRAME_STEP_MS = 34;

export interface FrameStepperOptions {
  /** Milliseconds between frames (`FRAME_STEP_MS` by default, just over a 30fps scene's own pace). */
  readonly stepMs?: number;
  /**
   * Makes the page clock follow the frames too, ticking 1ms on every read, so
   * time-sliced work moves on without real waiting.
   */
  readonly ownClock?: boolean;
}

/** Takes over `requestAnimationFrame` so a test decides when each frame runs. */
export function installFrameStepper(options: FrameStepperOptions = {}): FrameStepper {
  const stepMs = options.stepMs ?? FRAME_STEP_MS;
  const pending = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  let time = 0;
  let clock = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextId++;
    pending.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => pending.delete(id));
  if (options.ownClock) {
    vi.spyOn(performance, 'now').mockImplementation(() => {
      clock += 1;
      return clock;
    });
  }
  return {
    get pending() {
      return pending.size;
    },
    run(count) {
      for (let i = 0; i < count; i++) {
        time += stepMs;
        clock += stepMs;
        const callbacks = [...pending.values()];
        pending.clear();
        for (const cb of callbacks) {
          cb(time);
        }
      }
    },
  };
}

/** Splits one CSS declaration's value into its comma-separated layers, minding nested brackets. */
function splitLayers(declaration: string): string[] {
  const value = declaration.slice(declaration.indexOf(':') + 1).replace('!important;', '');
  const layers: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      layers.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  layers.push(value.slice(start).trim());
  return layers;
}

/** The comma-separated layers of one declaration in a compiled CSS rule, or none if it is not set. */
export function layersOf(block: string, property: string): string[] {
  const declaration = block.split('\n').find((row) => row.trim().startsWith(`${property}:`));
  return declaration === undefined ? [] : splitLayers(declaration);
}

/** How many times `name` appears in a list of recorded calls. */
export function countCalls(calls: readonly string[], name: string): number {
  let total = 0;
  for (const call of calls) {
    if (call === name) {
      total += 1;
    }
  }
  return total;
}

/** The scene colours a renderer would be handed for `palette`, or for the site's own colours when `null`. */
export function scenePalette(
  palette: ThemePalette | null,
  hostScheme: 'dark' | 'light' = 'dark',
): ScenePalette {
  return resolveScenePalette({
    doc: document,
    container: document.body,
    palette,
    hostScheme,
    effects: DEFAULT_THEME_EFFECTS,
  });
}

/** Perceived brightness of a colour, `0..255`. */
export function luminance(color: Rgb | readonly number[]): number {
  return 0.299 * (color[0] ?? 0) + 0.587 * (color[1] ?? 0) + 0.114 * (color[2] ?? 0);
}

export interface SceneHarness {
  /** The container the scene's canvas is mounted in, once something has been mounted. */
  readonly container: HTMLDivElement | null;
  /** A backdrop context for this scene with `effects` laid over the defaults. */
  context: (
    effects?: Partial<ThemeEffectsConfig>,
    palette?: ThemePalette | null,
  ) => BackdropContext;
  mount: (effects?: Partial<ThemeEffectsConfig>, palette?: ThemePalette | null) => BackdropInstance;
  /** Destroys everything mounted and undoes the canvas and frame stubs. Call it from `afterEach`. */
  cleanup: () => void;
}

/** Mounts one scene straight on the scene host, the way the effects controller would. */
export function sceneHarness(
  spec: SceneSpec,
  backdrop: BackdropEffectId,
  hostScheme: 'dark' | 'light',
): SceneHarness {
  const mounted: BackdropInstance[] = [];
  let container: HTMLDivElement | null = null;
  const context: SceneHarness['context'] = (effects = {}, palette = null) => {
    container ??= document.body.appendChild(document.createElement('div'));
    return {
      doc: document,
      container,
      palette,
      hostScheme,
      effects: { ...DEFAULT_THEME_EFFECTS, backdrop, ...effects },
    };
  };
  return {
    get container() {
      return container;
    },
    context,
    mount(effects, palette) {
      const instance = mountScene(context(effects, palette), spec);
      mounted.push(instance);
      return instance;
    },
    cleanup() {
      for (const instance of mounted.splice(0)) {
        instance.destroy();
      }
      container?.remove();
      container = null;
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    },
  };
}
