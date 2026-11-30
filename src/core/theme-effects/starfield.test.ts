import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ThemePalette } from '../theming';
import type { BackdropInstance, ThemeEffectsConfig } from './index';
import type { Rgb } from './renderers/palette';
import {
  BUILTIN_THEMES,
  clearThemeEffects,
  contrastRatio,
  describeThemeDocument,
  documentEffectsToConfig,
  findActiveLiveTheme,
  findThemePreset,
  liveThemeToDocument,
  parseThemeDocument,
  readThemeDocument,
  resolveTheme,
  serializeThemeDocument,
  updateThemeEffects,
} from '../theming';
import {
  BACKDROP_OPTIONS,
  BACKDROP_PARAM_SPECS,
  BACKDROP_REGISTRY,
  CLICK_EFFECT_IDS,
  CLICK_EFFECT_OPTIONS,
  CLICK_FX_OWN_VALUE,
  DEFAULT_THEME_EFFECTS,
  getClickParamSpecs,
  LIVE_THEMES,
  mountClickEffects,
  readThemeEffectsConfig,
  resolveEffectParams,
} from './index';
import { resolveScenePalette } from './renderers/palette';
import { mountScene } from './renderers/scene-host';
import { STARFIELD_SCENE } from './renderers/starfield';
import { gasTone, resolveStarfieldLook } from './renderers/starfield-look';
import {
  BAND_OFFSET,
  BAND_SLOPE,
  CORE_U,
  createSkyBuilder,
  paintSky,
  SKY_CHANNELS,
  SKY_HEIGHT,
  SKY_MAPS,
  SKY_WIDTH,
} from './renderers/starfield-nebula';

const deepSpace = LIVE_THEMES.find((vibe) => vibe.id === 'deep-space')!;
const deepSpacePreset = findThemePreset('deep-space')!;
const midnight = findThemePreset('midnight')!.palette;
const crimson = findThemePreset('crimson-velvet')!.palette;
const emerald = findThemePreset('emerald-obsidian')!.palette;
const cobalt = findThemePreset('royal-cobalt')!.palette;

function scenePalette(palette: ThemePalette | null, hostScheme: 'dark' | 'light' = 'dark') {
  return resolveScenePalette({
    doc: document,
    container: document.body,
    palette,
    hostScheme,
    effects: DEFAULT_THEME_EFFECTS,
  });
}

const lookOf = (palette: ThemePalette | null, hostScheme: 'dark' | 'light' = 'dark') =>
  resolveStarfieldLook(scenePalette(palette, hostScheme));

const buildSky = (seed?: number): Uint8Array =>
  createSkyBuilder(seed).step(Number.POSITIVE_INFINITY)!;

/** The sky takes a moment to build, so every test shares one copy. */
let sharedSky: Uint8Array | null = null;
function sky(): Uint8Array {
  sharedSky ??= buildSky();
  return sharedSky;
}

const COOL = SKY_MAPS.indexOf('cool');
const WARM = SKY_MAPS.indexOf('warm');
const VEIL = SKY_MAPS.indexOf('veil');
const BAND = SKY_MAPS.indexOf('band');
/** The galactic core, on the band's centre line. */
const CORE_V = BAND_OFFSET + BAND_SLOPE * CORE_U;
/** Centre of the bright knot in the cool cloud (`COOL_KNOT` in starfield-nebula.ts). */
const COOL_KNOT_U = 0.118;
const COOL_KNOT_V = 0.238;

/** Mean of one density map over a box given in sky space (`0..1`). */
function meanDensity(channel: number, u0: number, v0: number, u1: number, v1: number): number {
  const data = sky();
  let sum = 0;
  let count = 0;
  for (let py = Math.floor(v0 * SKY_HEIGHT); py < Math.floor(v1 * SKY_HEIGHT); py++) {
    for (let px = Math.floor(u0 * SKY_WIDTH); px < Math.floor(u1 * SKY_WIDTH); px++) {
      sum += data[(py * SKY_WIDTH + px) * SKY_CHANNELS + channel]!;
      count += 1;
    }
  }
  return sum / count;
}

// Each full build takes about a second alone, and several times that when the whole suite runs.
describe('Nebula sky builder', { timeout: 20_000 }, () => {
  it('builds four deterministic density maps that fill their range', () => {
    const data = sky();
    expect(SKY_MAPS).toEqual(['cool', 'warm', 'veil', 'band']);
    expect(data).toHaveLength(SKY_WIDTH * SKY_HEIGHT * SKY_CHANNELS);
    const again = buildSky();
    expect(again).not.toBe(data);
    expect(again.every((value, i) => value === data[i])).toBe(true);
    expect(buildSky(7).some((value, i) => value !== data[i])).toBe(true);

    for (const channel of [COOL, WARM, VEIL, BAND]) {
      let max = 0;
      for (let i = channel; i < data.length; i += SKY_CHANNELS) {
        max = Math.max(max, data[i]!);
      }
      // Each layer has bright knots, and none of them is a flat wash.
      expect(max).toBeGreaterThan(150);
      expect(meanDensity(channel, 0, 0, 1, 1)).toBeLessThan(70);
    }
  });

  it('places each cloud deliberately and leaves real darkness between them', () => {
    // Cool gas owns the upper left, warm gas the lower right around the core.
    expect(meanDensity(COOL, 0.02, 0.08, 0.3, 0.5)).toBeGreaterThan(
      meanDensity(COOL, 0.7, 0.5, 0.98, 0.92) * 3,
    );
    expect(meanDensity(WARM, 0.7, 0.5, 0.98, 0.92)).toBeGreaterThan(
      meanDensity(WARM, 0.02, 0.08, 0.3, 0.5) * 3,
    );
    // The band is brightest at the galactic core and fades to nothing in the far corner.
    const core = meanDensity(BAND, CORE_U - 0.05, CORE_V - 0.06, CORE_U + 0.05, CORE_V + 0.06);
    expect(core).toBeGreaterThan(70);
    expect(core).toBeGreaterThan(meanDensity(BAND, 0.05, 0.1, 0.2, 0.3) * 2);
    expect(meanDensity(BAND, 0.8, 0.02, 0.98, 0.2)).toBeLessThan(4);
    // The top-middle void stays almost empty in every layer.
    for (const channel of [COOL, BAND]) {
      expect(meanDensity(channel, 0.44, 0.02, 0.56, 0.14)).toBeLessThan(12);
    }
  });

  it('builds in time slices and returns the same sky once every row is done', () => {
    // Each clock read moves 3ms on, so an 8ms slice ends after a few batches of rows.
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      now += 3;
      return now;
    });
    try {
      const builder = createSkyBuilder();
      let slices = 0;
      let data: Uint8Array | null = null;
      while (!data && slices < 500) {
        data = builder.step(8);
        slices += 1;
      }
      expect(data).not.toBeNull();
      expect(slices).toBeGreaterThan(5);
      expect(slices).toBeLessThan(60);
      expect(data!.every((value, i) => value === sky()[i])).toBe(true);
      // A finished builder keeps handing back the same maps without doing more work.
      const reads = clock.mock.calls.length;
      expect(builder.step(8)).toBe(data);
      expect(clock.mock.calls.length).toBe(reads);

      // The noise tile is a slice of its own when it uses the whole budget up.
      const slow = createSkyBuilder();
      expect(slow.step(1)).toBeNull();
      expect(slow.step(Number.POSITIVE_INFINITY)!.every((value, i) => value === sky()[i])).toBe(
        true,
      );
    } finally {
      clock.mockRestore();
    }
  });

  it('colours the maps into an opaque sky that follows the palette and the glow tuner', () => {
    const texels = SKY_WIDTH * SKY_HEIGHT;
    const paint = (
      palette: ThemePalette | null,
      gain: number,
      scheme: 'dark' | 'light' = 'dark',
    ) => {
      const pixels = new Uint8ClampedArray(texels * 4);
      paintSky(sky(), lookOf(palette, scheme).sky, gain, pixels);
      return pixels;
    };
    const luma = (pixels: Uint8ClampedArray): number => {
      let sum = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        sum += pixels[i]! * 0.299 + pixels[i + 1]! * 0.587 + pixels[i + 2]! * 0.114;
      }
      return sum / texels;
    };
    const texel = (pixels: Uint8ClampedArray, u: number, v: number): Rgb => {
      const i = (Math.floor(v * SKY_HEIGHT) * SKY_WIDTH + Math.floor(u * SKY_WIDTH)) * 4;
      return [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
    };

    const dark = paint(deepSpacePreset.palette, 1);
    for (let i = 3; i < dark.length; i += 4) {
      if (dark[i] !== 255) {
        throw new Error(`texel ${i >> 2} is not opaque`);
      }
    }
    // Mostly dark space: the mean stays low, and the void is the base sky colour.
    expect(luma(dark)).toBeGreaterThan(8);
    expect(luma(dark)).toBeLessThan(60);
    const base = lookOf(deepSpacePreset.palette).sky.base;
    const empty = texel(dark, 0.5, 0.06);
    for (let ch = 0; ch < 3; ch++) {
      expect(Math.abs(empty[ch]! - base[ch]!)).toBeLessThan(14);
    }
    // The cool cloud is blue, and the core is warm.
    const cloud = texel(dark, COOL_KNOT_U, COOL_KNOT_V);
    expect(cloud[2]).toBeGreaterThan(cloud[0]! + 30);
    let warmest = 0;
    for (let du = -0.04; du <= 0.04; du += 0.01) {
      const [r, , b] = texel(dark, CORE_U + du, CORE_V);
      warmest = Math.max(warmest, r! - b!);
    }
    expect(warmest).toBeGreaterThan(40);

    // Nebula glow scales the gas; at zero only a faint band is left.
    expect(luma(paint(deepSpacePreset.palette, 0))).toBeLessThan(luma(dark) * 0.7);
    expect(luma(paint(deepSpacePreset.palette, 1.6))).toBeGreaterThan(luma(dark) * 1.15);
    // A different accent recolours the same sky.
    const red = texel(paint(crimson, 1), COOL_KNOT_U, COOL_KNOT_V);
    expect(red[0]).toBeGreaterThan(red[2]! + 30);

    // A light palette is a pale wash on paper: nothing goes dark.
    const light = paint(cobalt, 1, 'light');
    let darkest = 255;
    for (let i = 0; i < light.length; i += 4) {
      darkest = Math.min(darkest, light[i]!, light[i + 1]!, light[i + 2]!);
    }
    expect(darkest).toBeGreaterThan(120);
    expect(luma(light)).toBeGreaterThan(215);
  });
});

describe('Nebula colours', () => {
  const chroma = (c: Rgb): number => Math.max(...c) - Math.min(...c);
  /** The main colour of a gas ramp: its third stop. */
  const rich = (palette: ThemePalette | null, map: 'cool' | 'warm'): Rgb =>
    lookOf(palette).sky.ramps[map][2]![1];

  it('gives pastel accents glowing gas without changing their hue', () => {
    const pastel: Rgb = [139, 157, 255];
    const toned = gasTone(pastel, 0.6);
    expect(chroma(toned)).toBeGreaterThan(chroma(pastel) + 40);
    expect(toned[2]).toBeGreaterThan(toned[1]!);
    expect(toned[1]).toBeGreaterThan(toned[0]!);
    expect((Math.max(...toned) + Math.min(...toned)) / 510).toBeCloseTo(0.6, 2);
    // An already vivid colour keeps its own saturation, and grey stays grey.
    const vividRed = gasTone([225, 29, 72], 0.5);
    expect(vividRed[0]).toBeGreaterThan(200);
    expect(vividRed[1]).toBeLessThan(60);
    expect(gasTone([128, 128, 128], 0.4)).toEqual([102, 102, 102]);
  });

  it('uses the palette accents, and picks a clean neighbour hue when there is only one', () => {
    const duo = lookOf(deepSpacePreset.palette);
    expect(duo.light).toBe(false);
    expect(duo.sky.glow).toBe(true);
    // Blue-violet cloud from the accent, rose cloud from the secondary accent.
    const cool = rich(deepSpacePreset.palette, 'cool');
    const warm = rich(deepSpacePreset.palette, 'warm');
    expect(cool[2]).toBeGreaterThan(cool[0]! + 80);
    expect(warm[0]).toBeGreaterThan(warm[1]! + 80);
    expect(warm[2]).toBeGreaterThan(warm[1]!);

    // One accent only: the second cloud is a neighbour hue, never the danger red or a muddy olive.
    const greenLean = (c: Rgb): number => c[1] - (c[0] + c[2]) / 2;
    for (const palette of [midnight, crimson, emerald]) {
      const second = rich(palette, 'warm');
      expect(chroma(second)).toBeGreaterThan(100);
      expect(greenLean(second)).toBeLessThan(20);
    }
    // Crimson's neighbour is purple; emerald's is blue.
    const purple = rich(crimson, 'warm');
    expect(purple[2]).toBeGreaterThan(purple[1]! + 60);
    const blue = rich(emerald, 'warm');
    expect(blue[2]).toBeGreaterThan(blue[0]! + 60);
  });

  it('falls back to its own colours on a native palette and inks the sky on light themes', () => {
    const native = lookOf(null);
    const themed = lookOf(midnight);
    expect(native.key).not.toBe(themed.key);
    // Native dark matches the Deep Space signature accents.
    expect(native.sky.ramps.cool).toEqual(lookOf(deepSpacePreset.palette).sky.ramps.cool);
    expect(native.sky.ramps.warm).toEqual(lookOf(deepSpacePreset.palette).sky.ramps.warm);

    const paper = lookOf(cobalt, 'light');
    expect(paper.light).toBe(true);
    expect(paper.sky.glow).toBe(false);
    expect(paper.sky.base).toEqual(scenePalette(cobalt, 'light').background);
    // Stars are ink in the text colour, not white.
    expect(Math.max(...paper.tones[1])).toBeLessThan(80);
    expect(Math.min(...themed.tones[1])).toBeGreaterThan(200);
    // The same palette always resolves to the same key.
    expect(lookOf(cobalt, 'light').key).toBe(paper.key);
    // Colours the sky never reads leave the key alone, so cached layers stay warm.
    expect(lookOf({ ...midnight, border: '#ff00ff', danger: '#00ff00' }).key).toBe(themed.key);
  });

  it('provides a pure-CSS static sky with no external assets', () => {
    const css = STARFIELD_SCENE.cssFallback(scenePalette(deepSpacePreset.palette));
    expect(css.match(/radial-gradient\(/g)).toHaveLength(10);
    expect(css).not.toContain('url(');
    expect(css.trim().endsWith(')')).toBe(true);
    expect(STARFIELD_SCENE.cssFallback(scenePalette(cobalt, 'light'))).not.toBe(css);
  });
});

/* -------------------------------------------------------------------------- */
/* Scene rendering on a recording Canvas 2D context                           */
/* -------------------------------------------------------------------------- */

interface Recorder {
  /** Calls made on the visible scene canvas (offscreen sprites are left out). */
  readonly main: string[];
  /** Calls made on any 2D context. */
  readonly all: string[];
  /** Composite modes active for each `drawImage` on the scene canvas. */
  readonly blits: string[];
}

function installCanvasRecorder(): Recorder {
  const recorder: Recorder = { main: [], all: [], blits: [] };
  const gradient = { addColorStop: () => undefined };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext(
    this: HTMLCanvasElement,
    type: string,
  ) {
    if (type !== '2d') {
      return null;
    }
    const canvas = this;
    const state: Record<string | symbol, unknown> = { canvas };
    return new Proxy(state, {
      get(target, prop) {
        if (typeof prop !== 'string' || prop in target) {
          return target[prop];
        }
        return (...args: unknown[]) => {
          recorder.all.push(prop);
          if (canvas.isConnected) {
            recorder.main.push(prop);
            if (prop === 'drawImage') {
              recorder.blits.push(String(target.globalCompositeOperation ?? 'source-over'));
            }
          }
          if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
            return gradient;
          }
          if (prop === 'createImageData') {
            const [w, h] = args as [number, number];
            return { data: new Uint8ClampedArray(w * h * 4) };
          }
        };
      },
      set(target, prop, value) {
        target[prop] = value;
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
  } as typeof HTMLCanvasElement.prototype.getContext);
  return recorder;
}

interface Frames {
  /** Animation frames waiting to run. */
  readonly pending: number;
  /** Runs `count` frames 50ms apart (the scene's own 20fps pace). */
  run: (count: number) => void;
}

/**
 * Drives animation frames by hand. With `ownClock` the page clock follows the frames
 * too, ticking 1ms on every read, so time-sliced work moves on without real waiting.
 */
function installFrames(ownClock = false): Frames {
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
  if (ownClock) {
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
        time += 50;
        clock += 50;
        const callbacks = [...pending.values()];
        pending.clear();
        for (const cb of callbacks) {
          cb(time);
        }
      }
    },
  };
}

const count = (calls: readonly string[], name: string): number =>
  calls.filter((call) => call === name).length;

describe('Nebula scene', () => {
  const mounted: BackdropInstance[] = [];
  let container: HTMLDivElement | null = null;

  const context = (effects: Partial<ThemeEffectsConfig>, palette: ThemePalette | null = null) => {
    container ??= document.body.appendChild(document.createElement('div'));
    return {
      doc: document,
      container,
      palette,
      hostScheme: 'dark' as const,
      effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'starfield' as const, ...effects },
    };
  };
  const mount = (effects: Partial<ThemeEffectsConfig>, palette: ThemePalette | null = null) => {
    const instance = mountScene(context(effects, palette), STARFIELD_SCENE);
    mounted.push(instance);
    return instance;
  };

  afterEach(() => {
    for (const instance of mounted.splice(0)) {
      instance.destroy();
    }
    container?.remove();
    container = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('paints the whole sky on a single still frame and repaints it only when it changes', () => {
    const recorder = installCanvasRecorder();
    const frames = installFrames();
    const scene = mount({ paused: true });
    // Paused: one still frame with the finished sky, and no animation loop.
    expect(frames.pending).toBe(0);
    expect(count(recorder.all, 'putImageData')).toBe(1);
    expect(recorder.blits[0]).toBe('copy');
    expect(recorder.main).not.toContain('clearRect');
    expect(count(recorder.main, 'fillRect')).toBeGreaterThan(300);

    // The same look again costs no repaint of the sky.
    scene.update(context({ paused: true }));
    expect(count(recorder.all, 'putImageData')).toBe(1);
    // The glow tuner and a new palette each repaint it once.
    scene.update(context({ paused: true, backdropParams: { nebula: 0.5 } }));
    expect(count(recorder.all, 'putImageData')).toBe(2);
    scene.update(context({ paused: true, backdropParams: { nebula: 0.5 } }, crimson));
    expect(count(recorder.all, 'putImageData')).toBe(3);
    scene.update(context({ paused: true, backdropParams: { nebula: 0.5 } }, crimson));
    expect(count(recorder.all, 'putImageData')).toBe(3);
    // A colour the sky does not use repaints nothing, sprites included.
    const drawn = recorder.all.length - recorder.main.length;
    scene.update(
      context({ paused: true, backdropParams: { nebula: 0.5 } }, { ...crimson, border: '#123456' }),
    );
    expect(count(recorder.all, 'putImageData')).toBe(3);
    expect(recorder.all.length - recorder.main.length).toBe(drawn);
  });

  it('honours the density and planet tuners', () => {
    const recorder = installCanvasRecorder();
    installFrames();
    const frameCalls = (params: Record<string, number | boolean>): string[] => {
      recorder.main.length = 0;
      scene.update(context({ paused: true, backdropParams: params }));
      return [...recorder.main];
    };
    const scene = mount({ paused: true });

    const sparse = frameCalls({ density: 0.4 });
    const dense = frameCalls({ density: 1.8 });
    expect(count(dense, 'fillRect')).toBeGreaterThan(count(sparse, 'fillRect') * 3);
    // Going back down draws the same stars as before, not a different handful.
    expect(count(frameCalls({ density: 0.4 }), 'fillRect')).toBe(count(sparse, 'fillRect'));

    // The planet is one sprite plus its rim; switching it off removes both.
    const withPlanet = frameCalls({ planet: true });
    const withoutPlanet = frameCalls({ planet: false });
    expect(count(withPlanet, 'arc')).toBe(1);
    expect(count(withoutPlanet, 'arc')).toBe(0);
    expect(count(withPlanet, 'drawImage')).toBe(count(withoutPlanet, 'drawImage') + 1);
  });

  it('builds the sky over several frames while animating, then links stars near the pointer', () => {
    const recorder = installCanvasRecorder();
    const frames = installFrames(true);
    const params = { planet: false, shootingStars: false };
    const scene = mount({ backdropParams: params });
    expect(frames.pending).toBe(1);
    // The mount never waits for the sky: stars go straight onto a cleared canvas.
    expect(recorder.main).toContain('clearRect');
    expect(count(recorder.main, 'fillRect')).toBeGreaterThan(300);

    let waited = 0;
    while (count(recorder.all, 'putImageData') === 0 && waited < 100) {
      frames.run(1);
      waited += 1;
    }
    expect(count(recorder.all, 'putImageData')).toBe(1);
    // One slice per frame, so the build is spread out and still done within a second.
    expect(waited).toBeGreaterThan(2);
    expect(waited).toBeLessThan(20);
    // It fades in over the cleared canvas, then replaces it outright.
    frames.run(40);
    recorder.blits.length = 0;
    frames.run(1);
    expect(recorder.blits[0]).toBe('copy');

    document.dispatchEvent(new PointerEvent('pointermove', { clientX: 300, clientY: 200 }));
    recorder.main.length = 0;
    frames.run(30);
    expect(count(recorder.main, 'lineTo')).toBeGreaterThan(0);
    expect(count(recorder.main, 'clearRect')).toBe(0);

    // The tuner turns the lines off while the pointer is still on the page.
    scene.update(context({ backdropParams: { ...params, constellations: false } }));
    recorder.main.length = 0;
    frames.run(5);
    expect(count(recorder.main, 'lineTo')).toBe(0);
  });

  it('spaces sky work out when theme updates arrive faster than frames', () => {
    const recorder = installCanvasRecorder();
    const frames = installFrames(true);
    const scene = mount({});
    frames.run(30);
    expect(count(recorder.all, 'putImageData')).toBe(1);

    // A colour picker being dragged: three updates within a few milliseconds.
    scene.update(context({}, crimson));
    scene.update(context({}, emerald));
    scene.update(context({}, midnight));
    expect(count(recorder.all, 'putImageData')).toBe(2);
    // The next frame catches up with the colour the drag ended on.
    frames.run(1);
    expect(count(recorder.all, 'putImageData')).toBe(3);
    frames.run(5);
    expect(count(recorder.all, 'putImageData')).toBe(3);
  });

  it('leaves the sky unbuilt while the tab is hidden and builds it on return', () => {
    const recorder = installCanvasRecorder();
    installFrames();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    mount({ paused: true });
    expect(count(recorder.all, 'putImageData')).toBe(0);

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(count(recorder.all, 'putImageData')).toBe(1);
    expect(recorder.blits.includes('copy')).toBe(true);
  });

  it('answers a click with a ring of starlight, then settles', () => {
    const recorder = installCanvasRecorder();
    const frames = installFrames();
    const scene = mount({ backdropParams: { planet: false, shootingStars: false } });
    expect(scene.burst).toBeTypeOf('function');
    const arcs = (frameCount: number): number => {
      recorder.main.length = 0;
      frames.run(frameCount);
      return count(recorder.main, 'arc');
    };
    expect(arcs(4)).toBe(0);
    scene.burst?.(0.3, 0.4);
    expect(arcs(4)).toBe(4);
    // The ring is gone once it has faded.
    frames.run(40);
    expect(arcs(4)).toBe(0);
  });
});

describe('Deep Space live theme', () => {
  const clickFxHost = (): Element | null =>
    document.querySelector(`[data-feed-sanity="${CLICK_FX_OWN_VALUE}"]`);

  afterEach(() => {
    clickFxHost()?.remove();
  });

  it('registers the Nebula backdrop, its tuners, and the Stardust click effect', () => {
    expect(BACKDROP_OPTIONS.find((opt) => opt.id === 'starfield')?.name).toBe('Nebula');
    expect(BACKDROP_REGISTRY.starfield).toMatchObject({ id: 'starfield', reactsToClicks: true });
    expect(STARFIELD_SCENE.acceptsBursts).toBe(true);
    expect(STARFIELD_SCENE.factories).toHaveLength(1);
    // The scene keeps the old 20fps cadence and never asks for a WebGL context.
    expect(STARFIELD_SCENE.fps).toBe(20);
    expect(STARFIELD_SCENE.watchdog).toBeUndefined();

    expect(BACKDROP_PARAM_SPECS.starfield.map((spec) => spec.key)).toEqual([
      'density',
      'nebula',
      'planet',
      'constellations',
      'shootingStars',
    ]);
    expect(resolveEffectParams(BACKDROP_PARAM_SPECS.starfield, undefined)).toEqual({
      density: 1,
      nebula: 1,
      planet: true,
      constellations: true,
      shootingStars: true,
    });
    expect(CLICK_EFFECT_IDS).toContain('stardust');
    expect(CLICK_EFFECT_OPTIONS.find((opt) => opt.value === 'stardust')?.label).toBe('Stardust');
    expect(getClickParamSpecs('stardust').map((spec) => spec.key)).toEqual(['style', 'scale']);

    const parsed = readThemeEffectsConfig({
      backdrop: 'starfield',
      backdropParams: { density: 9, nebula: -2, planet: 'yes', constellations: false, moons: 3 },
      click: 'stardust',
      clickParams: { style: 'comet', scale: 5 },
    });
    expect(parsed.backdropParams).toEqual({ density: 1.8, nebula: 0, constellations: false });
    expect(parsed.click).toBe('stardust');
    expect(parsed.clickParams).toEqual({ scale: 1.6 });
  });

  it('ships a WCAG-verified Deep Space palette and leaves Midnight Slate untouched', () => {
    const p = deepSpacePreset.palette;
    expect(p.colorScheme).toBe('dark');
    expect(contrastRatio(p.text, p.background)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(p.text, p.surface)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(p.text, p.surfaceAlt)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(p.textMuted, p.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.textMuted, p.surfaceAlt)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.accent, p.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.accentText, p.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.danger, p.surface)).toBeGreaterThanOrEqual(4.5);
    expect(p.accentSecondary).toBeDefined();
    expect(deepSpacePreset.chrome?.ribbon?.stops.at(0)).toBe('transparent');
    expect(deepSpacePreset.chrome?.ribbon?.stops.at(-1)).toBe('transparent');
    expect(deepSpacePreset.chrome?.ambientGlow?.spots).toHaveLength(3);
    expect(deepSpacePreset.swatches).toHaveLength(6);

    // Midnight Slate is still the first Color Theme, with the palette saved themes point at.
    expect(BUILTIN_THEMES[0]?.id).toBe('midnight');
    expect(midnight).toMatchObject({ background: '#0b0f17', accent: '#3b82f6' });
    expect(midnight.accentSecondary).toBeUndefined();
  });

  it('round-trips Deep Space through .fstheme.json as pure data and restores cleanly', () => {
    expect(deepSpace).toMatchObject({
      name: 'Deep Space',
      preset: 'deep-space',
      effects: { backdrop: 'starfield', surface: 'glass', click: 'stardust' },
    });
    expect(deepSpace.effects.customShader).toBeUndefined();

    const doc = liveThemeToDocument(deepSpace);
    const parsed = parseThemeDocument(JSON.parse(serializeThemeDocument(doc)));
    expect(parsed.ok).toBe(true);
    expect(parsed.errors).toEqual([]);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.document).toEqual(doc);
    expect(parsed.capabilities).toMatchObject({
      trust: 'data-only',
      backdropEngine: 'starfield',
      surfaceFinish: 'glass',
      clickEffect: 'stardust',
      hasChrome: true,
      hasCustomShader: false,
    });
    expect(doc.palette).toEqual(deepSpacePreset.palette);
    expect(describeThemeDocument(doc)).toEqual({ overriding: true, label: 'Deep Space' });
    expect(findActiveLiveTheme(doc)?.id).toBe('deep-space');

    const tuned = updateThemeEffects(doc, { backdropParams: { planet: false, nebula: 1.3 } });
    expect(tuned.effects?.backdrop?.params).toEqual({ planet: false, nebula: 1.3 });
    expect(findActiveLiveTheme(tuned)?.id).toBe('deep-space');

    const cleared = clearThemeEffects(doc);
    expect(cleared.id).toBe('deep-space');
    expect(cleared.effects).toBeUndefined();
    expect(cleared.palette).toEqual(deepSpacePreset.palette);
  });

  it('keeps a Deep Space theme saved before the redesign working as it was', () => {
    // What an earlier version stored: Midnight Slate colours and the Glow click effect.
    const saved = readThemeDocument({
      ...liveThemeToDocument(deepSpace),
      palette: midnight,
      effects: {
        backdrop: { id: 'starfield', intensity: 0.9, speed: 0.85 },
        surface: { finish: 'glass', glassStrength: 0.26 },
        click: { id: 'glow-pulse' },
      },
    });
    expect(saved.id).toBe('deep-space');
    expect(saved.palette).toEqual(midnight);
    expect(documentEffectsToConfig(saved.effects)).toMatchObject({
      backdrop: 'starfield',
      surface: 'glass',
      click: 'glow-pulse',
    });
    expect(resolveTheme(saved)?.effects?.backdrop).toBe('starfield');
    expect(describeThemeDocument(saved)).toEqual({ overriding: true, label: 'Deep Space' });
  });

  it('spawns a Stardust flare and drifting motes inside its shadow root', () => {
    const fx = mountClickEffects(document);
    const particles = (): HTMLElement[] => {
      const host = clickFxHost();
      return [...((host?.shadowRoot ?? host)?.children ?? [])] as HTMLElement[];
    };
    const reset = (): void => {
      clickFxHost()?.shadowRoot?.replaceChildren();
    };

    fx.setEffect('stardust', deepSpacePreset.palette);
    fx.triggerAt(140, 90);
    // 8 rays + 1 core flash + 6 motes, inside the cap on live particles.
    expect(particles()).toHaveLength(15);
    const rays = particles().slice(0, 8);
    for (const ray of rays) {
      expect(ray.style.height).toBe('1.5px');
    }
    expect(particles()[8]!.style.width).toBe('22px');

    reset();
    fx.setEffect('stardust', deepSpacePreset.palette, { params: { style: 'flare' } });
    fx.triggerAt(140, 90);
    expect(particles()).toHaveLength(9);

    reset();
    fx.setEffect('stardust', deepSpacePreset.palette, { params: { style: 'dust', scale: 1.4 } });
    fx.triggerAt(140, 90);
    expect(particles()).toHaveLength(6);

    fx.setEffect('none', null);
    expect(clickFxHost()).toBeNull();
    fx.destroy();
  });
});
