import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { BackdropEffectId, EffectParamSpec } from './index';
import { facebookThemeMapping } from '../../sites/facebook/theme-mapping';
import { gmailThemeMapping } from '../../sites/gmail/theme-mapping';
import { hackernewsThemeMapping } from '../../sites/hackernews/theme-mapping';
import { instagramThemeMapping } from '../../sites/instagram/theme-mapping';
import { redditThemeMapping } from '../../sites/reddit/theme-mapping';
import { truthSocialThemeMapping } from '../../sites/truthsocial/theme-mapping';
import { xThemeMapping } from '../../sites/x/theme-mapping';
import { youtubeThemeMapping } from '../../sites/youtube/theme-mapping';
import { createDomEnvironment } from '../dom-env';
import { compileThemeSpec } from '../theme-engine/compiler';
import { resolvePopups } from '../theme-engine/materials';
import { WORKBENCH_TEMPLATES } from '../theme-engine/workbench-templates';
import {
  applyLiveTheme,
  BUILTIN_THEMES,
  compileHostThemeCss,
  compileUiThemeCss,
  createThemeController,
  DEFAULT_THEME_DOCUMENT,
  readThemeDocument,
  resolveTheme,
  updateThemeEffects,
} from '../theming';
import { createRandom } from './digital-rain/math';
import { mountDigitalRain } from './digital-rain/mount';
import { RainLayer } from './digital-rain/rain-layer';
import { RAIN_INTROS } from './digital-rain/settings';
import {
  applyEffectsMode,
  BACKDROP_EFFECT_IDS,
  BACKDROP_OPTIONS,
  BACKDROP_OWN_VALUE,
  BACKDROP_PARAM_SPECS,
  BACKDROP_REGISTRY,
  CLICK_EFFECT_IDS,
  CLICK_FX_OWN_VALUE,
  compileBackdropRevealCss,
  compileSurfaceFinishCss,
  createEffectsLayerController,
  DEFAULT_THEME_EFFECTS,
  deriveEffectParams,
  getClickEffectLabel,
  getSurfaceFinishLabel,
  hasActiveEffects,
  LIVE_THEME_METAS,
  LIVE_THEMES,
  mergeEffectsPatch,
  mountClickEffects,
  parseCustomShader,
  RAIN_CHARSET_NAMES,
  RAIN_CHARSETS,
  RAIN_INTRO_NAMES,
  RAIN_LOOK_NAMES,
  RAIN_PRESETS,
  readThemeEffectsConfig,
  resolveEffectParams,
  resolveGlassMetrics,
  SURFACE_FINISH_IDS,
  sameEffectParams,
  scaleCalmSpeed,
  validateEffectParams,
} from './index';
import { mountScene, resolveBackingSize } from './renderers/scene-host';

/* -------------------------------------------------------------------------- */
/* Canvas, WebGL, and animation-frame test doubles                            */
/* -------------------------------------------------------------------------- */

type GlMode = 'none' | 'ok' | 'fail-compile';

interface CanvasStubs {
  readonly calls2d: string[];
  readonly fillTexts: string[];
  readonly glCalls: string[];
  readonly glUniform1f: Record<string, number>;
  readonly glUniform4f: Record<string, readonly [number, number, number, number]>;
  readonly glUniform4fv: Record<string, number[]>;
  readonly loseContext: Mock<() => void>;
}

/** A permissive 2D context: every method is a recorded no-op. */
function fake2dContext(
  calls: string[],
  fillTexts: string[],
  canvas: HTMLCanvasElement,
): CanvasRenderingContext2D {
  const store: Record<string | symbol, unknown> = { canvas };
  const gradient = { addColorStop: () => undefined };
  const handler: ProxyHandler<Record<string | symbol, unknown>> = {
    get(target, prop) {
      if (prop in target) {
        return target[prop];
      }
      if (typeof prop !== 'string') {
        return;
      }
      return (...args: unknown[]) => {
        calls.push(prop);
        if (prop === 'fillText' && typeof args[0] === 'string') {
          fillTexts.push(args[0]);
        }
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return gradient;
        }
        if (prop === 'createPattern') {
          return {};
        }
        if (prop === 'createImageData') {
          const [w, h] = args as [number, number];
          return { data: new Uint8ClampedArray(w * h * 4) };
        }
        if (prop === 'measureText') {
          return { width: 0 };
        }
      };
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  };
  return new Proxy(store, handler) as unknown as CanvasRenderingContext2D;
}

function fakeWebGlContext(
  calls: string[],
  uniform1f: Record<string, number>,
  uniform4f: Record<string, readonly [number, number, number, number]>,
  uniform4fv: Record<string, number[]>,
  loseContext: () => void,
  compileOk: boolean,
): WebGLRenderingContext {
  let lost = false;
  const handler: ProxyHandler<object> = {
    get(_target, prop) {
      if (typeof prop !== 'string') {
        return;
      }
      if (/^[A-Z_0-9]+$/.test(prop)) {
        return 1;
      }
      return (...args: unknown[]) => {
        calls.push(prop);
        switch (prop) {
          case 'getExtension':
            return args[0] === 'WEBGL_lose_context'
              ? {
                  loseContext: () => {
                    lost = true;
                    loseContext();
                  },
                }
              : null;
          case 'getShaderParameter':
            return compileOk;
          case 'getProgramParameter':
            return true;
          case 'isContextLost':
            return lost;
          case 'getAttribLocation':
            return 0;
          case 'getUniformLocation':
            return { name: String(args[1] ?? '') };
          case 'uniform1f': {
            const loc = args[0] as { name?: string } | null;
            if (loc?.name && typeof args[1] === 'number') {
              uniform1f[loc.name] = args[1];
            }
            return;
          }
          case 'uniform4f': {
            const loc = args[0] as { name?: string } | null;
            if (loc?.name) {
              uniform4f[loc.name] = [
                Number(args[1]),
                Number(args[2]),
                Number(args[3]),
                Number(args[4]),
              ];
            }
            return;
          }
          case 'uniform4fv': {
            const loc = args[0] as { name?: string } | null;
            if (loc?.name && args[1] && typeof (args[1] as ArrayLike<number>).length === 'number') {
              uniform4fv[loc.name] = Array.from(args[1] as ArrayLike<number>);
            }
            return;
          }
          case 'createShader':
          case 'createProgram':
          case 'createBuffer':
          case 'createTexture':
            return {};
          default:
            return;
        }
      };
    },
  };
  return new Proxy({}, handler) as unknown as WebGLRenderingContext;
}

function installCanvasStubs(options: { webgl: GlMode; twoD: boolean }): CanvasStubs {
  const stubs: CanvasStubs = {
    calls2d: [],
    fillTexts: [],
    glCalls: [],
    glUniform1f: {},
    glUniform4f: {},
    glUniform4fv: {},
    loseContext: vi.fn<() => void>(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext(
    this: HTMLCanvasElement,
    type: string,
  ) {
    if (type === 'webgl') {
      return options.webgl === 'none'
        ? null
        : fakeWebGlContext(
            stubs.glCalls,
            stubs.glUniform1f,
            stubs.glUniform4f,
            stubs.glUniform4fv,
            stubs.loseContext,
            options.webgl === 'ok',
          );
    }
    if (type === '2d' && options.twoD) {
      return fake2dContext(stubs.calls2d, stubs.fillTexts, this);
    }
    return null;
  } as typeof HTMLCanvasElement.prototype.getContext);
  return stubs;
}

interface FrameDriver {
  readonly pending: Map<number, FrameRequestCallback>;
  /** Runs every queued frame callback once at `time` ms. */
  flush: (time: number) => void;
}

function installFrameDriver(): FrameDriver {
  const pending = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((cb: FrameRequestCallback) => {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    }),
  );
  vi.stubGlobal('cancelAnimationFrame', (id: number) => pending.delete(id));
  return {
    pending,
    flush(time) {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const cb of callbacks) {
        cb(time);
      }
    },
  };
}

function stubReducedMotion(): void {
  vi.spyOn(globalThis, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  );
}

const backdropHost = (): Element | null =>
  document.querySelector(`[data-feed-sanity="${BACKDROP_OWN_VALUE}"]`);

const clickOverlay = (): Element | null =>
  document.querySelector(`[data-feed-sanity="${CLICK_FX_OWN_VALUE}"]`);

const clickParticles = (): number => {
  const host = clickOverlay();
  return (host?.shadowRoot ?? host)?.childElementCount ?? 0;
};

/** Dispatches a primary-button pointer or mouse event that crosses shadow roots. */
function fire(el: Element, type: 'pointerdown' | 'click', clientX = 50, clientY = 40): void {
  const init = { button: 0, detail: 1, clientX, clientY, bubbles: true, composed: true };
  el.dispatchEvent(type === 'click' ? new MouseEvent(type, init) : new PointerEvent(type, init));
}

const rendererKind = (): string | null =>
  backdropHost()?.querySelector('[data-fs-renderer]')?.getAttribute('data-fs-renderer') ?? null;

const SCENE_BACKDROPS = (
  Object.keys(BACKDROP_REGISTRY) as Array<Exclude<BackdropEffectId, 'none'>>
).filter((id) => id !== 'digital-rain' && id !== 'custom-scene' && id !== 'custom-shader');

describe('Creative Theme & Effects Studio engine', () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '<div id="react-root"><main></main></div>';
  });

  afterEach(() => {
    for (const stop of cleanups.splice(0).reverse()) {
      stop();
    }
    vi.unstubAllGlobals();
  });

  it('validates, clamps, and safely defaults ThemeEffectsConfig and plugin backdropParams', () => {
    expect(readThemeEffectsConfig(null)).toEqual(DEFAULT_THEME_EFFECTS);
    expect(hasActiveEffects(DEFAULT_THEME_EFFECTS)).toBe(false);

    const parsed = readThemeEffectsConfig({
      backdrop: 'digital-rain',
      intensity: 99,
      speed: 0.01,
      glassStrength: 5,
      backdropParams: {
        look: 'phosphor',
        charset: 'binary',
        density: -3,
        intro: 'rain-in',
        customGlyphs: '❄\u0007❅❆*·',
      },
      surface: 'neon',
      click: 'spark',
      paused: true,
      interactive: false,
    });
    expect(parsed).toEqual({
      backdrop: 'digital-rain',
      intensity: 1,
      speed: 0.25,
      glassStrength: 0.65,
      paused: true,
      interactive: false,
      backdropParams: {
        look: 'phosphor',
        charset: 'binary',
        density: 0.15,
        intro: 'rain-in',
        customGlyphs: '❄❅❆*·',
      },
      surface: 'neon',
      click: 'spark',
    });
    expect(hasActiveEffects(parsed)).toBe(true);

    // Invalid enum values fall back cleanly without crashing, and non-param backdrops strip stale params.
    const invalid = readThemeEffectsConfig({
      backdrop: 'invalid',
      surface: 'bogus',
      click: 'nope',
      backdropParams: { look: 'unknown', charset: 'emoji-bomb' },
    });
    expect(invalid).toEqual(DEFAULT_THEME_EFFECTS);
  });

  it('registers the Silk backdrop everywhere and ships a Velvet Silk vibe', () => {
    expect(BACKDROP_EFFECT_IDS).toContain('silk');
    expect(BACKDROP_OPTIONS.some((opt) => opt.id === 'silk')).toBe(true);
    expect(BACKDROP_REGISTRY.silk.id).toBe('silk');
    expect(readThemeEffectsConfig({ backdrop: 'silk' }).backdrop).toBe('silk');

    // Every option has a registered renderer, and every vibe points at real ids.
    for (const opt of BACKDROP_OPTIONS) {
      if (opt.id !== 'none') {
        expect(BACKDROP_REGISTRY[opt.id]).toBeDefined();
      }
    }
    for (const id of SURFACE_FINISH_IDS) {
      expect(getSurfaceFinishLabel(id)?.length).toBeGreaterThan(0);
    }
    for (const id of CLICK_EFFECT_IDS) {
      expect(getClickEffectLabel(id)?.length).toBeGreaterThan(0);
    }
    expect(RAIN_CHARSET_NAMES).toEqual(Object.keys(RAIN_CHARSETS));
    expect(RAIN_INTRO_NAMES).toEqual(RAIN_INTROS);
    expect(RAIN_LOOK_NAMES).toEqual(['theme', ...Object.keys(RAIN_PRESETS)]);

    expect(LIVE_THEMES.map((vibe) => vibe.id)).toEqual(LIVE_THEME_METAS.map((meta) => meta.id));
    for (const meta of LIVE_THEME_METAS) {
      expect('customShader' in meta.effects).toBe(false);
    }
    for (const vibe of LIVE_THEMES) {
      expect(BUILTIN_THEMES.some((theme) => theme.id === vibe.preset)).toBe(true);
      expect(BACKDROP_EFFECT_IDS).toContain(vibe.effects.backdrop ?? 'none');
      if (vibe.effects.backdrop === 'custom-shader') {
        expect(vibe.effects.customShader).toBeDefined();
        expect(parseCustomShader(vibe.effects.customShader).errors).toEqual([]);
      } else {
        expect(vibe.effects.customShader).toBeUndefined();
      }
      // Calibrated so reading columns always stay comfortably opaque.
      const metrics = resolveGlassMetrics(vibe.effects.glassStrength ?? 0);
      expect(metrics.columnAlpha).toBeGreaterThanOrEqual(0.8);
    }

    const velvet = LIVE_THEMES.find((v) => v.id === 'velvet-silk');
    expect(velvet).toMatchObject({
      preset: 'crimson-velvet',
      effects: { backdrop: 'silk', surface: 'glass', click: 'ripple' },
    });
    const resolved = resolveTheme(applyLiveTheme(DEFAULT_THEME_DOCUMENT, velvet!));
    expect(resolved?.effects?.backdrop).toBe('silk');
    expect(compileHostThemeCss(resolved!, xThemeMapping, 'dark')).toContain(
      `[data-feed-sanity="${BACKDROP_OWN_VALUE}"]`,
    );
  });

  it('resolves Studio Vibes (Phosphor Rain & Miami Coast) and compiles backdrop reveal + surface finishes', () => {
    const phosphorVibe = LIVE_THEMES.find((v) => v.id === 'phosphor-rain')!;
    const miamiVibe = LIVE_THEMES.find((v) => v.id === 'miami-coast')!;
    expect(phosphorVibe).toBeDefined();
    expect(miamiVibe).toBeDefined();

    const phosphorDoc = applyLiveTheme(DEFAULT_THEME_DOCUMENT, phosphorVibe);
    expect(readThemeDocument(phosphorDoc).effects?.backdrop?.id).toBe('digital-rain');
    expect(readThemeDocument(phosphorDoc).effects?.click?.id).toBe('matrix-burst');

    const resolvedPhosphor = resolveTheme(phosphorDoc)!;
    const hostCss = compileHostThemeCss(resolvedPhosphor, xThemeMapping, 'dark');
    expect(hostCss).toContain('[data-feed-sanity="theme-backdrop"]');
    expect(hostCss).toContain('#react-root');
    expect(hostCss).toContain('[data-fs-shell]');
    expect(hostCss).toContain('backdrop-filter: blur(');

    const miamiDoc = applyLiveTheme(DEFAULT_THEME_DOCUMENT, miamiVibe);
    const resolvedMiami = resolveTheme(miamiDoc)!;
    const miamiCss = compileHostThemeCss(resolvedMiami, xThemeMapping, 'dark');
    expect(miamiCss).toContain('linear-gradient(145deg');
    expect(compileUiThemeCss(resolvedMiami)).toContain('linear-gradient(160deg');

    // Effects alone on Site Default still resolve cleanly without forcing a custom color palette.
    const effectsOnly = resolveTheme(
      updateThemeEffects(DEFAULT_THEME_DOCUMENT, { backdrop: 'aurora' }),
    );
    expect(effectsOnly?.palette).toBeNull();
    expect(effectsOnly?.effects?.backdrop).toBe('aurora');

    // Glass metrics stay bounded to readable contrast alphas.
    const maxGlass = resolveGlassMetrics(10);
    expect(maxGlass.columnAlpha).toBeGreaterThanOrEqual(0.65);
    expect(maxGlass.cardAlpha).toBeGreaterThanOrEqual(0.7);

    expect(compileBackdropRevealCss(null, 'dark', DEFAULT_THEME_EFFECTS)).toBe('');
    expect(
      compileSurfaceFinishCss(null, 'dark', { ...DEFAULT_THEME_EFFECTS, surface: 'neon' }),
    ).toContain('box-shadow:');
  });

  it('caps backing-store resolution by device pixel ratio and pixel budget', () => {
    const capped = resolveBackingSize(1280, 720, 3, { maxPixelRatio: 1.5, maxPixels: 2_400_000 });
    expect(capped.pixelRatio).toBe(1.5);
    expect(capped.width).toBe(1920);
    expect(capped.height).toBe(1080);

    const budget = resolveBackingSize(3840, 2160, 2, { maxPixelRatio: 2, maxPixels: 2_400_000 });
    expect(budget.width * budget.height).toBeLessThanOrEqual(2_400_000);
    expect(budget.pixelRatio).toBeLessThan(1);

    const soft = resolveBackingSize(1600, 900, 2, { renderScale: 0.5 });
    expect(soft.pixelRatio).toBe(0.625);

    const degenerate = resolveBackingSize(0, Number.NaN, Number.NaN);
    expect(degenerate.width).toBeGreaterThanOrEqual(1);
    expect(degenerate.height).toBeGreaterThanOrEqual(1);
  });

  it('mounts, switches, and tears down every registered backdrop plugin cleanly with zero DOM residue', () => {
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());

    for (const id of Object.keys(BACKDROP_REGISTRY) as Array<keyof typeof BACKDROP_REGISTRY>) {
      layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: id, intensity: 0.75 }, null, 'dark');
      const host = backdropHost();
      expect(host).not.toBeNull();
      expect(host?.getAttribute('data-fs-backdrop')).toBe(id);
      expect(host?.childElementCount).toBeGreaterThan(0);
    }

    // Turning backdrop off removes the backdrop host cleanly.
    layer.sync(DEFAULT_THEME_EFFECTS, null, 'dark');
    expect(backdropHost()).toBeNull();
  });

  it('falls back to a static CSS wash when no canvas context exists (Happy-DOM, locked-down GPUs)', () => {
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());
    for (const id of SCENE_BACKDROPS) {
      layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: id }, null, 'dark');
      expect(rendererKind()).toBe('css');
      expect(backdropHost()?.querySelector('canvas')).toBeNull();
    }
  });

  it('renders every scene on Canvas 2D without throwing when WebGL is unavailable', async () => {
    const stubs = installCanvasStubs({ webgl: 'none', twoD: true });
    const frames = installFrameDriver();
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());
    const palette = BUILTIN_THEMES.find((t) => t.id === 'crimson-velvet')!.palette;
    const light = BUILTIN_THEMES.find((t) => t.id === 'royal-cobalt')!.palette;

    for (const id of SCENE_BACKDROPS) {
      for (const [p, scheme] of [
        [null, 'dark'],
        [palette, 'dark'],
        [light, 'light'],
      ] as const) {
        stubs.calls2d.length = 0;
        layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: id }, p, scheme);
        document.dispatchEvent(new PointerEvent('pointermove', { clientX: 300, clientY: 200 }));
        frames.flush(16);
        frames.flush(60);
        frames.flush(120);
        // Let any deferred fallback run: a throwing renderer steps down to CSS.
        await Promise.resolve();
        await Promise.resolve();
        expect(rendererKind()).toBe('canvas2d');
        expect(stubs.calls2d.length).toBeGreaterThan(0);
      }
    }
  });

  it('prefers WebGL for shader scenes and releases every GPU resource on destroy', async () => {
    const stubs = installCanvasStubs({ webgl: 'ok', twoD: true });
    const frames = installFrameDriver();
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());

    for (const id of ['aurora', 'silk', 'prism-beams'] as const) {
      stubs.glCalls.length = 0;
      stubs.loseContext.mockClear();
      layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: id }, null, 'dark');
      expect(rendererKind()).toBe('webgl');
      frames.flush(16);
      frames.flush(60);
      await Promise.resolve();
      expect(rendererKind()).toBe('webgl');
      expect(stubs.glCalls).toContain('drawArrays');
      // Shaders are released right after linking.
      expect(stubs.glCalls).toContain('deleteShader');

      layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'none' }, null, 'dark');
      expect(stubs.glCalls).toContain('deleteProgram');
      expect(stubs.glCalls).toContain('deleteBuffer');
      expect(stubs.loseContext).toHaveBeenCalledTimes(1);
      expect(backdropHost()).toBeNull();
      expect(frames.pending.size).toBe(0);
    }
  });

  it('runs Jungle Canopy on WebGL from a painted foliage texture and frees it on destroy', async () => {
    const stubs = installCanvasStubs({ webgl: 'ok', twoD: true });
    const frames = installFrameDriver();
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());

    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'jungle-canopy' }, null, 'dark');
    expect(rendererKind()).toBe('webgl');
    // The leaves are painted once with Canvas 2D paths and uploaded as a mipmapped data texture.
    expect(stubs.calls2d).toContain('fill');
    expect(stubs.calls2d).toContain('stroke');
    expect(stubs.glCalls.filter((call) => call === 'texImage2D')).toHaveLength(1);
    expect(stubs.glCalls).toContain('generateMipmap');
    frames.flush(16);
    frames.flush(80);
    await Promise.resolve();
    expect(rendererKind()).toBe('webgl');
    expect(stubs.glCalls).toContain('drawArrays');
    expect(stubs.glUniform1f.uBreeze).toBe(1);

    // Tuning a parameter reaches the shader on the next frame without repainting the leaves.
    layer.sync(
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'jungle-canopy', backdropParams: { breeze: 0.5 } },
      null,
      'dark',
    );
    frames.flush(160);
    expect(stubs.glUniform1f.uBreeze).toBe(0.5);
    expect(stubs.glCalls.filter((call) => call === 'texImage2D')).toHaveLength(1);

    layer.sync(DEFAULT_THEME_EFFECTS, null, 'dark');
    expect(stubs.glCalls).toContain('deleteTexture');
    expect(stubs.glCalls).toContain('deleteProgram');
    expect(stubs.loseContext).toHaveBeenCalledTimes(1);
    expect(backdropHost()).toBeNull();
    expect(frames.pending.size).toBe(0);
  });

  it('feeds every plain click to Jungle Canopy, whatever click effect is active', () => {
    const stubs = installCanvasStubs({ webgl: 'none', twoD: true });
    const frames = installFrameDriver();
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());
    const main = document.querySelector('main')!;
    let clock = 0;
    const spritesDrawn = (): number => {
      stubs.calls2d.length = 0;
      clock += 1000;
      frames.flush(clock);
      return stubs.calls2d.filter((call) => call === 'drawImage').length;
    };

    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'jungle-canopy' }, null, 'dark');
    expect(rendererKind()).toBe('canvas2d');
    const quiet = spritesDrawn();
    // A click on the page margin shakes a ring of pollen loose in the scene, with no click effect set.
    fire(main, 'click', 200, 150);
    expect(clickParticles()).toBe(0);
    expect(spritesDrawn()).toBe(quiet + 14);

    // With motion paused a click's age cannot advance, so a still repaint draws no frozen ring.
    const paused = { ...DEFAULT_THEME_EFFECTS, backdrop: 'jungle-canopy', paused: true } as const;
    layer.sync(paused, null, 'dark');
    fire(main, 'click', 200, 150);
    stubs.calls2d.length = 0;
    layer.sync(paused, null, 'dark');
    expect(stubs.calls2d.filter((call) => call === 'drawImage')).toHaveLength(quiet);

    // With pointer reactions off, a freshly mounted scene ignores clicks.
    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'none' }, null, 'dark');
    layer.sync(
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'jungle-canopy', interactive: false },
      null,
      'dark',
    );
    const still = spritesDrawn();
    fire(main, 'click', 200, 150);
    expect(spritesDrawn()).toBe(still);
  });

  it('runs Coral Shoreline on WebGL from a painted coastal atlas, updates tuners live, and frees GPU resources', async () => {
    const stubs = installCanvasStubs({ webgl: 'ok', twoD: true });
    const frames = installFrameDriver();
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());
    const main = document.querySelector('main')!;

    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'coral-shoreline' }, null, 'light');
    expect(rendererKind()).toBe('webgl');
    expect(stubs.glCalls.filter((call) => call === 'texImage2D')).toHaveLength(1);
    expect(stubs.glCalls).toContain('generateMipmap');
    frames.flush(16);
    frames.flush(80);
    await Promise.resolve();
    expect(rendererKind()).toBe('webgl');
    expect(stubs.glUniform4f.uTune).toEqual([1, 1, 1, 1]);
    expect(stubs.glUniform4f.uFlags?.slice(0, 3)).toEqual([1, 1, 1]);

    // Tuning params updates uniforms without re-uploading the atlas texture.
    layer.sync(
      {
        ...DEFAULT_THEME_EFFECTS,
        backdrop: 'coral-shoreline',
        backdropParams: { time: 'clock', caustics: 0.4, surf: 0, palms: false, marineLife: false },
      },
      null,
      'light',
    );
    frames.flush(160);
    expect(stubs.glUniform4f.uTune).toEqual([0.4, 1, 0, 1]);
    expect(stubs.glUniform4f.uFlags?.slice(0, 2)).toEqual([0, 0]);
    expect(stubs.glCalls.filter((call) => call === 'texImage2D')).toHaveLength(1);

    // Plain clicks feed uClicks[0] via reactsToClicks even with click: 'none'.
    fire(main, 'click', 240, 180);
    frames.flush(240);
    expect(stubs.glUniform4fv['uClicks[0]']?.[3]).toBe(1);

    // Paused still frames suppress frozen click rings in the shader uniform.
    layer.sync(
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'coral-shoreline', paused: true },
      null,
      'light',
    );
    expect(stubs.glUniform4fv['uClicks[0]']?.[3]).toBe(0);

    layer.sync(DEFAULT_THEME_EFFECTS, null, 'light');
    expect(stubs.glCalls).toContain('deleteTexture');
    expect(stubs.glCalls).toContain('deleteProgram');
    expect(stubs.loseContext).toHaveBeenCalledTimes(1);
    expect(backdropHost()).toBeNull();
    expect(frames.pending.size).toBe(0);
  });

  it('draws Coral Shoreline Canvas 2D click rings only while active and interactive', () => {
    const stubs = installCanvasStubs({ webgl: 'none', twoD: true });
    const frames = installFrameDriver();
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());
    const main = document.querySelector('main')!;
    let clock = 0;
    const arcsDrawn = (): number => {
      stubs.calls2d.length = 0;
      clock += 1000;
      frames.flush(clock);
      return stubs.calls2d.filter((call) => call === 'arc').length;
    };

    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'coral-shoreline' }, null, 'light');
    expect(rendererKind()).toBe('canvas2d');
    const quiet = arcsDrawn();
    fire(main, 'click', 300, 220);
    expect(clickParticles()).toBe(0);
    expect(arcsDrawn()).toBe(quiet + 1);

    // Paused still frames draw no frozen splash rings.
    const paused = { ...DEFAULT_THEME_EFFECTS, backdrop: 'coral-shoreline', paused: true } as const;
    layer.sync(paused, null, 'light');
    stubs.calls2d.length = 0;
    layer.sync(paused, null, 'light');
    expect(stubs.calls2d.filter((call) => call === 'arc')).toHaveLength(quiet);

    // Turning off interactive ignores clicks on a freshly mounted shoreline.
    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'none' }, null, 'light');
    layer.sync(
      {
        ...DEFAULT_THEME_EFFECTS,
        backdrop: 'coral-shoreline',
        interactive: false,
        backdropParams: { palms: false, marineLife: false, caustics: 0, surf: 0 },
      },
      null,
      'light',
    );
    const still = arcsDrawn();
    fire(main, 'click', 300, 220);
    expect(arcsDrawn()).toBe(still);
  });

  it('steps down from WebGL to Canvas 2D on compile failure and on context loss', async () => {
    const failing = installCanvasStubs({ webgl: 'fail-compile', twoD: true });
    installFrameDriver();
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());

    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' }, null, 'dark');
    expect(rendererKind()).toBe('canvas2d');
    expect(failing.loseContext).toHaveBeenCalled();
    layer.sync(DEFAULT_THEME_EFFECTS, null, 'dark');
    vi.restoreAllMocks();

    const stubs = installCanvasStubs({ webgl: 'ok', twoD: true });
    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'silk' }, null, 'dark');
    expect(rendererKind()).toBe('webgl');
    const glCanvas = backdropHost()?.querySelector('canvas');
    glCanvas?.dispatchEvent(new Event('webglcontextlost'));
    await Promise.resolve();
    expect(rendererKind()).toBe('canvas2d');
    expect(glCanvas?.isConnected).toBe(false);
    expect(stubs.loseContext).toHaveBeenCalled();
    expect(backdropHost()?.querySelectorAll('canvas').length).toBe(1);
  });

  it('paints a single still frame for reduced motion and pause, and never animates hidden tabs', () => {
    stubReducedMotion();
    const stubs = installCanvasStubs({ webgl: 'none', twoD: true });
    const frames = installFrameDriver();
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());

    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'sunset-horizon' }, null, 'dark');
    expect(stubs.calls2d.length).toBeGreaterThan(0);
    expect(frames.pending.size).toBe(0);
    vi.mocked(globalThis.matchMedia).mockRestore();

    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'nebula', paused: true }, null, 'dark');
    expect(frames.pending.size).toBe(0);

    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'nebula', paused: false }, null, 'dark');
    expect(frames.pending.size).toBe(1);

    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(frames.pending.size).toBe(0);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(frames.pending.size).toBe(1);
  });

  it('renders Dot Spotlight on demand only, sleeping once the pointer settles', () => {
    installCanvasStubs({ webgl: 'none', twoD: true });
    const frames = installFrameDriver();
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());

    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'dot-spotlight' }, null, 'dark');
    expect(frames.pending.size).toBe(0);

    document.dispatchEvent(new PointerEvent('pointermove', { clientX: 200, clientY: 150 }));
    expect(frames.pending.size).toBe(1);
    let time = 0;
    for (let i = 0; i < 400 && frames.pending.size > 0; i++) {
      time += 17;
      frames.flush(time);
    }
    expect(frames.pending.size).toBe(0);
  });

  it('leaves zero frames, listeners, or canvases behind after dispose', () => {
    installCanvasStubs({ webgl: 'ok', twoD: true });
    const frames = installFrameDriver();
    const layer = createEffectsLayerController(document);
    for (const id of SCENE_BACKDROPS) {
      layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: id }, null, 'dark');
    }
    layer.dispose();
    expect(backdropHost()).toBeNull();
    expect(document.querySelectorAll('canvas').length).toBe(0);
    expect(frames.pending.size).toBe(0);

    // Pointer and visibility events after dispose must not wake any renderer.
    document.dispatchEvent(new PointerEvent('pointermove', { clientX: 10, clientY: 10 }));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(frames.pending.size).toBe(0);
  });

  it('spawns subtle click effects inside a pointer-events-none overlay and removes them on disable', () => {
    const bursts: Array<[number, number]> = [];
    const fx = mountClickEffects(document, (x, y) => bursts.push([x, y]));
    cleanups.push(() => fx.destroy());
    const overlayHost = (): Element | null =>
      document.querySelector(`[data-feed-sanity="${CLICK_FX_OWN_VALUE}"]`);
    const overlay = (): ParentNode | null => {
      const host = overlayHost();
      return host ? (host.shadowRoot ?? host) : null;
    };

    fx.setEffect('spark', null);
    fx.triggerAt(120, 80);
    expect(overlayHost()).not.toBeNull();
    expect(overlay()?.childElementCount).toBe(8);
    const spark = overlay()?.firstElementChild as HTMLElement;
    expect(spark.style.width).toBe('5px');
    expect(spark.style.height).toBe('1.5px');
    expect(spark.style.pointerEvents).toBe('none');

    fx.setEffect('none', null);
    fx.setEffect('ripple', null);
    fx.triggerAt(10, 10);
    const ring = overlay()?.firstElementChild as HTMLElement;
    expect(overlay()?.childElementCount).toBe(1);
    expect(ring.style.width).toBe('64px');
    expect(ring.style.border).toContain('1.25px');

    fx.setEffect('none', null);
    fx.setEffect('glow-pulse', null);
    fx.triggerAt(10, 10);
    expect((overlay()?.firstElementChild as HTMLElement).style.width).toBe('48px');

    fx.setEffect('none', null);
    fx.setEffect('matrix-burst', null);
    fx.triggerAt(200, 100);
    expect(overlay()?.childElementCount).toBe(5);
    // No cascade unless the backdrop accepts bursts.
    expect(bursts.length).toBe(0);
    fx.setEffect('matrix-burst', null, { cascade: true });
    fx.triggerAt(200, 100);
    expect(bursts.length).toBe(1);

    fx.setEffect('none', null);
    expect(overlayHost()).toBeNull();
  });

  it('gates click particles to interactive targets, attaches listeners lazily, and guards disposed triggerAt', () => {
    document.body.innerHTML = `
      <div id="react-root">
        <p id="post-text">Selectable post text</p>
        <a id="link" href="#"><span id="link-label">Open</span></a>
        <div id="tab" role="tab">Following</div>
        <div id="composer" contenteditable="true"><span id="composer-child">Hi</span></div>
        <div id="readonly-box" contenteditable="false"><span id="readonly-child">Nope</span></div>
        <div id="shadow-host"></div>
      </div>`;
    const shadow = document.querySelector('#shadow-host')!.attachShadow({ mode: 'open' });
    const shadowButton = document.createElement('button');
    shadow.append(shadowButton);

    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const bursts: Array<[number, number]> = [];
    const fx = mountClickEffects(document, (x, y) => bursts.push([x, y]));
    cleanups.push(() => fx.destroy());
    // Zero document listeners attached while effect is 'none'.
    expect(addSpy).not.toHaveBeenCalled();

    const postText = document.querySelector('#post-text')!;
    const tab = document.querySelector('#tab')!;

    fx.setEffect('ripple', null);
    // Non-cascading effect attaches pointerdown only, never click.
    expect(addSpy).toHaveBeenCalledWith('pointerdown', expect.any(Function), expect.any(Object));
    expect(addSpy).not.toHaveBeenCalledWith('click', expect.any(Function), expect.any(Object));

    fire(postText, 'pointerdown');
    fire(document.body, 'pointerdown');
    fire(document.querySelector('#readonly-child')!, 'pointerdown');
    expect(clickParticles()).toBe(0);

    fire(document.querySelector('#link-label')!, 'pointerdown');
    expect(clickParticles()).toBe(1);
    fire(tab, 'pointerdown');
    fire(shadowButton, 'pointerdown');
    fire(document.querySelector('#composer-child')!, 'pointerdown');
    expect(clickParticles()).toBe(4);

    // Turning off detaches pointerdown cleanly; toggling back on re-attaches without duplicates.
    fx.setEffect('none', null);
    expect(removeSpy).toHaveBeenCalledWith('pointerdown', expect.any(Function), { capture: true });

    // Glyphs alongside Digital Rain: margins cascade the rain without spraying particles.
    fx.setEffect('matrix-burst', null, { cascade: true });
    fire(postText, 'click');
    expect(bursts.length).toBe(1);
    expect(clickParticles()).toBe(0);

    // Interactive targets get glyphs + one cascade (pointerdown), never a double cascade on click.
    fire(tab, 'pointerdown');
    fire(tab, 'click');
    expect(bursts.length).toBe(2);
    expect(clickParticles()).toBe(5);

    // Without a burst-capable backdrop, clicks never cascade.
    fx.setEffect('matrix-burst', null, { cascade: false });
    fire(postText, 'click');
    fire(tab, 'pointerdown');
    expect(bursts.length).toBe(2);

    // Destroyed controller never invokes onBurst via triggerAt.
    fx.setEffect('matrix-burst', null, { cascade: true });
    fx.destroy();
    fx.triggerAt(100, 100);
    expect(bursts.length).toBe(2);
  });

  it('keeps margin clicks working across stale or snapped selections while still blocking text-selection drags and on-text double-clicks', () => {
    document.body.innerHTML = '<div id="margin"></div><p id="post-text">Hello world</p>';
    const margin = document.querySelector('#margin')!;
    const postText = document.querySelector('#post-text')!;
    const textNode = postText.firstChild!;
    const bursts: Array<[number, number]> = [];
    const fx = mountClickEffects(document, (x, y) => bursts.push([x, y]));
    cleanups.push(() => fx.destroy());
    fx.setEffect('matrix-burst', null, { cascade: true });

    let mockSel: {
      isCollapsed: boolean;
      text: string;
      anchorNode: Node | null;
      anchorOffset: number;
      focusNode: Node | null;
      focusOffset: number;
      rect: {
        left: number;
        right: number;
        top: number;
        bottom: number;
        width: number;
        height: number;
      };
    } = {
      isCollapsed: false,
      text: 'Hello',
      anchorNode: textNode,
      anchorOffset: 0,
      focusNode: textNode,
      focusOffset: 5,
      rect: { left: 400, right: 480, top: 200, bottom: 220, width: 80, height: 20 },
    };
    const toStringSpy = vi.fn(() => mockSel.text);
    const fakeSelection = {
      get isCollapsed() {
        return mockSel.isCollapsed;
      },
      get rangeCount() {
        return mockSel.isCollapsed ? 0 : 1;
      },
      get anchorNode() {
        return mockSel.anchorNode;
      },
      get anchorOffset() {
        return mockSel.anchorOffset;
      },
      get focusNode() {
        return mockSel.focusNode;
      },
      get focusOffset() {
        return mockSel.focusOffset;
      },
      toString: toStringSpy,
      getRangeAt: () => ({ getBoundingClientRect: () => mockSel.rect }),
    } as unknown as Selection;
    vi.spyOn(document, 'getSelection').mockReturnValue(fakeSelection);

    // 1. Stale selection elsewhere on the page does NOT block clicking in the empty margin,
    //    and uses the O(1) endpoint snapshot without calling Selection.toString().
    fire(margin, 'pointerdown', 40, 210);
    fire(margin, 'click', 40, 210);
    expect(bursts.length).toBe(1);
    expect(toStringSpy).not.toHaveBeenCalled();

    // 2. Rapid margin click that snaps selection to a distant column still fires.
    mockSel = {
      ...mockSel,
      isCollapsed: true,
      text: '',
      anchorOffset: 0,
      focusOffset: 0,
    };
    fire(margin, 'pointerdown', 40, 210);
    mockSel = {
      ...mockSel,
      isCollapsed: false,
      text: 'Hello',
      anchorOffset: 0,
      focusOffset: 5,
      rect: { left: 400, right: 480, top: 200, bottom: 220, width: 80, height: 20 },
    };
    fire(margin, 'click', 40, 210);
    expect(bursts.length).toBe(2);

    // Whitespace-only selection near cursor also does not block margin clicks.
    mockSel = {
      ...mockSel,
      isCollapsed: true,
      text: '',
      anchorOffset: 0,
      focusOffset: 0,
    };
    fire(margin, 'pointerdown', 40, 210);
    mockSel = {
      ...mockSel,
      isCollapsed: false,
      text: '   \n',
      anchorOffset: 0,
      focusOffset: 3,
      rect: { left: 30, right: 60, top: 200, bottom: 220, width: 30, height: 20 },
    };
    fire(margin, 'click', 40, 210);
    expect(bursts.length).toBe(3);

    // 3. Double-clicking directly ON text to select a word IS suppressed.
    mockSel = {
      ...mockSel,
      isCollapsed: true,
      text: '',
      anchorOffset: 0,
      focusOffset: 0,
    };
    fire(postText, 'pointerdown', 420, 210);
    mockSel = {
      ...mockSel,
      isCollapsed: false,
      text: 'Hello',
      anchorOffset: 0,
      focusOffset: 5,
      rect: { left: 400, right: 480, top: 200, bottom: 220, width: 80, height: 20 },
    };
    fire(postText, 'click', 420, 210);
    expect(bursts.length).toBe(3);

    // 4. Dragging >6px to select text IS suppressed.
    mockSel = {
      ...mockSel,
      isCollapsed: true,
      text: '',
      anchorOffset: 0,
      focusOffset: 0,
    };
    fire(postText, 'pointerdown', 400, 210);
    mockSel = {
      ...mockSel,
      isCollapsed: false,
      text: 'Hello world',
      anchorOffset: 0,
      focusOffset: 11,
      rect: { left: 400, right: 500, top: 200, bottom: 220, width: 100, height: 20 },
    };
    fire(postText, 'click', 460, 210);
    expect(bursts.length).toBe(3);

    // 5. Slight mouse jitter (<=24px) on empty background still fires, while long drags (>24px) suppress.
    mockSel = {
      ...mockSel,
      isCollapsed: true,
      text: '',
      anchorOffset: 0,
      focusOffset: 0,
      rect: { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 },
    };
    fire(margin, 'pointerdown', 40, 210);
    fire(margin, 'click', 55, 212);
    expect(bursts.length).toBe(4);
    fire(margin, 'pointerdown', 40, 210);
    fire(margin, 'click', 100, 210);
    expect(bursts.length).toBe(4);

    // 6. A cancelled pointer gesture clears marginDown so a subsequent click never inherits stale drag coords.
    fire(margin, 'pointerdown', 40, 210);
    margin.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }));
    fire(margin, 'click', 200, 210);
    expect(bursts.length).toBe(5);
  });

  it('routes every rain cascade through the click layer: Glyphs only, pointer reactions on', () => {
    const burst = vi.fn();
    vi.spyOn(BACKDROP_REGISTRY['digital-rain'], 'mount').mockImplementation(() => ({
      update: () => undefined,
      burst,
      destroy: () => undefined,
    }));
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());
    const marginClick = (): void => fire(document.body, 'click', 512, 384);

    layer.sync(
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'digital-rain', click: 'matrix-burst' },
      null,
      'dark',
    );
    marginClick();
    expect(burst).toHaveBeenCalledTimes(1);
    expect(burst.mock.calls[0]?.[0]).toBeCloseTo(0.5, 1);
    // No particles for margin clicks; only the rain reacts.
    expect(clickParticles()).toBe(0);

    // Sparks over Digital Rain stay gated: margins never cascade.
    layer.sync(
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'digital-rain', click: 'spark' },
      null,
      'dark',
    );
    marginClick();
    expect(burst).toHaveBeenCalledTimes(1);

    // Turning pointer reactions off silences cascades too.
    layer.sync(
      {
        ...DEFAULT_THEME_EFFECTS,
        backdrop: 'digital-rain',
        click: 'matrix-burst',
        interactive: false,
      },
      null,
      'dark',
    );
    marginClick();
    expect(burst).toHaveBeenCalledTimes(1);
  });

  it('integrates EffectsLayerController lifecycle inside createThemeController', () => {
    const env = createDomEnvironment({ doc: document });
    cleanups.push(() => env.dispose());
    const controller = createThemeController(env, xThemeMapping, () => undefined);
    cleanups.push(() => controller.dispose());

    const miamiVibe = LIVE_THEMES.find((v) => v.id === 'miami-coast')!;
    const resolved = resolveTheme(applyLiveTheme(DEFAULT_THEME_DOCUMENT, miamiVibe));
    controller.apply(resolved);

    expect(backdropHost()).not.toBeNull();

    controller.apply(null);
    expect(backdropHost()).toBeNull();
  });

  it('layers backdrop at z-index -1 without body stacking traps and keeps popups opaque without ancestor backdrop-filter', () => {
    const phosphorVibe = LIVE_THEMES.find((v) => v.id === 'phosphor-rain')!;
    const resolved = resolveTheme(applyLiveTheme(DEFAULT_THEME_DOCUMENT, phosphorVibe))!;

    const xCss = compileHostThemeCss(resolved, xThemeMapping, 'dark');
    expect(xCss).toContain('z-index: -1;');
    expect(xCss).not.toContain('body > :not(');
    expect(xCss).toContain('#layers');
    expect(xCss).toContain('form[role="search"]');
    expect(xCss).toContain('[role="listbox"]');
    expect(xCss).toContain('[id^="typeaheadDropdown"]');
    // Primary column must NOT carry backdrop-filter (which traps sticky/fixed headers & dropdowns).
    expect(xCss).not.toMatch(/\[data-testid="primaryColumn"\][^}]*backdrop-filter/s);

    const glassCss = compileSurfaceFinishCss(resolved.palette, 'dark', {
      ...DEFAULT_THEME_EFFECTS,
      surface: 'glass',
    });
    // Popups stay high-opacity without backdrop-filter creating a stacking trap.
    expect(glassCss).not.toMatch(/\[role="dialog"\][^}]*backdrop-filter/s);
    expect(glassCss).toContain('[role="listbox"]');

    const fbCss = compileHostThemeCss(resolved, facebookThemeMapping, 'dark');
    expect(fbCss).not.toContain('body > :not(');
    expect(fbCss).toContain('--popover-background:');
    expect(fbCss).toContain('--card-background-wash: transparent !important;');
    expect(fbCss).toContain('--progress-ring-neutral-foreground:');
    expect(fbCss).toContain('--glimmer-spinner-icon:');
    expect(fbCss).toContain('[role="progressbar"]');
    expect(fbCss).toContain('--base-blue:');
    expect(fbCss).toContain('svg[aria-label*="Loading" i]');
    // Class-styled Comet progress rings omit an HTML `stroke` attribute on `<circle>`.
    expect(fbCss).toContain('circle:last-of-type,');
    expect(fbCss).not.toContain('circle:last-of-type, path)[stroke]');
    expect(fbCss).toContain('stop-color:');
    expect(fbCss).toContain('[data-fs-shell]');
    expect(fbCss).not.toContain('div:has([role="main"])');
    expect(fbCss).not.toMatch(/\[role="banner"\][^}]*backdrop-filter/s);

    // Intermediate root wrappers on X (Dim/Lights Out/Light), What's happening trend rows,
    // and dialog toggle switches stay clean via universal `[data-fs-shell]` in
    // `@layer fs-reveal-shell` + `--fs-reveal-canvas` (zero brittle `> div > div` chains,
    // zero unbounded `:has()`, and zero 5x attr hacks).
    expect(xCss).toContain('@layer fs-reveal-shell');
    expect(xCss).toContain('[data-fs-shell]');
    expect(xCss).toContain('--fs-reveal-canvas: transparent;');
    expect(xCss).not.toContain('#react-root > div > div');
    expect(xCss).not.toContain('#react-root div:has(');
    expect(xCss).not.toContain('[data-testid="sidebarColumn"] > div > div');
    expect(xCss).not.toContain('[data-fs-heal-bg]');
    expect(xCss).not.toContain(':where(button, [role="button"]):hover');
    expect(xCss).toContain('[data-testid="sidebarColumn"] section [data-testid="trend"]');
    expect(xCss).toContain('[role="dialog"] input:not([type="checkbox"]');
    expect(xCss).not.toContain('[role="dialog"] input,');

    // `backdrop-filter: blur()` is reserved strictly for `surface: 'glass'` and capped <= 10px.
    const defaultSurfaceReveal = compileBackdropRevealCss(
      resolved.palette,
      'dark',
      { ...DEFAULT_THEME_EFFECTS, ...resolved.effects, surface: 'default' },
      xThemeMapping,
    );
    expect(defaultSurfaceReveal).not.toContain('backdrop-filter');
    expect(resolveGlassMetrics(1).blurPx).toBeLessThanOrEqual(10);

    // Fallback reveal (no `mapping.surfaces`) also binds `--fs-reveal-canvas: transparent` cleanly
    // on `:root` without `!important` and re-binds opaque surface on `[data-fs-overlay]`.
    const fallbackReveal = compileBackdropRevealCss(resolved.palette, 'dark', {
      ...DEFAULT_THEME_EFFECTS,
      backdrop: 'aurora',
    });
    expect(fallbackReveal).toContain(':root {\n  --fs-reveal-canvas: transparent;\n}');
    expect(fallbackReveal).not.toMatch(/--fs-reveal-canvas:\s*transparent\s*!important/);
    expect(fallbackReveal).toContain('[data-fs-overlay]');

    // Site-agnostic surface finish slots handle comma-separated `feedCards` (each selector
    // receives `:hover`), `primaryCtas`, `searchContainers`, and `glass` without `leafCards`.
    const neonWithSurfaces = compileSurfaceFinishCss(
      resolved.palette,
      'dark',
      { ...DEFAULT_THEME_EFFECTS, surface: 'neon' },
      {
        feedCards: ['article, [role="article"]'],
        primaryCtas: ['button.compose'],
        searchContainers: ['form[role="search"] > div'],
        columns: ['main > .col'],
      },
    );
    expect(neonWithSurfaces).toContain('article:hover,\n[role="article"]:hover');
    expect(neonWithSurfaces).toContain('button.compose');
    expect(neonWithSurfaces).toContain('form[role="search"] > div');
    expect(neonWithSurfaces).toContain('form[role="search"] > div:focus-within');
    expect(neonWithSurfaces).toContain('box-shadow: none !important;\n  outline: none !important;');
    expect(neonWithSurfaces).toContain('main > .col');

    // Popups stay 100% opaque under live backdrops so bright page content never bleeds through.
    expect(xCss).toContain(`background-color: ${resolved.palette?.surface} !important;`);
    expect(xCss).not.toMatch(/\[role="dialog"\],\n\[data-testid="sheetDialog"\]/);
    expect(xCss).toContain('[role="dialog"]:is(.r-kemksi, .r-yfoy6g, .r-14lw9ot)');
    expect(xCss).toContain('[data-testid="gifSearchSearchInput"]');

    // Site Default (`palette: null`) on a light host uses light surface fallbacks, not dark hexes.
    const fbLightDefault = compileBackdropRevealCss(
      null,
      'light',
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
      facebookThemeMapping,
    );
    expect(fbLightDefault).toContain('--popover-background: rgb(255 255 255 / 100%) !important;');
    expect(fbLightDefault).not.toContain('#18191a');
    const xLightDefault = compileBackdropRevealCss(
      null,
      'light',
      { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' },
      xThemeMapping,
    );
    expect(xLightDefault).toContain('--fs-reveal-canvas: rgb(255 255 255 / 100%);');
    expect(xLightDefault).not.toContain('#111622');

    const glassNoLeaves = compileSurfaceFinishCss(
      resolved.palette,
      'dark',
      { ...DEFAULT_THEME_EFFECTS, surface: 'glass' },
      { popups: ['[role="dialog"]'] },
    );
    expect(glassNoLeaves).not.toContain('backdrop-filter');
    expect(glassNoLeaves).toContain('[role="dialog"]');

    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());
    layer.sync(resolved.effects, resolved.palette, 'dark');
    expect((backdropHost() as HTMLElement | null)?.style.zIndex).toBe('-1');
  });

  it('enforces stacking and popup opacity invariants across every site mapping and every Studio Vibe', () => {
    const allSites = [
      ['facebook', facebookThemeMapping],
      ['x', xThemeMapping],
      ['instagram', instagramThemeMapping],
      ['reddit', redditThemeMapping],
      ['gmail', gmailThemeMapping],
      ['hackernews', hackernewsThemeMapping],
      ['truthsocial', truthSocialThemeMapping],
      ['youtube', youtubeThemeMapping],
    ] as const;

    const forbiddenBackdropTargets = [
      '[data-testid="primaryColumn"]',
      '[role="banner"]',
      '[role="dialog"]',
      '[role="menu"]',
      '[role="listbox"]',
      '[data-testid="Dropdown"]',
      '[data-testid="HoverCard"]',
    ];

    // Parse top-level CSS rule blocks (`selector { body }`) to inspect every declaration cleanly.
    const parseRules = (css: string): Array<{ selector: string; body: string }> => {
      const rules: Array<{ selector: string; body: string }> = [];
      for (const match of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
        const selector = (match[1] ?? '').trim();
        const body = (match[2] ?? '').trim();
        if (selector && body) {
          rules.push({ selector, body });
        }
      }
      return rules;
    };

    for (const [siteName, mapping] of allSites) {
      expect(mapping.surfaces, `${siteName} should declare centralized surfaces`).toBeDefined();
      expect(
        mapping.surfaces?.feedCards?.length ?? 0,
        `${siteName} should declare feedCards for Studio hover finishes`,
      ).toBeGreaterThan(0);

      for (const surface of SURFACE_FINISH_IDS) {
        if (surface === 'default') {
          continue;
        }
        const finishCss = compileSurfaceFinishCss(
          BUILTIN_THEMES[0]!.palette,
          'dark',
          { ...DEFAULT_THEME_EFFECTS, surface },
          mapping.surfaces,
        );
        const firstLeaf = mapping.surfaces?.leafCards?.[0];
        const firstSoft = mapping.surfaces?.softSurfaces?.[0];
        const firstFeed = mapping.surfaces?.feedCards?.[0];
        if (surface === 'glass') {
          if (firstLeaf) {
            expect(finishCss, `${siteName}/glass should style leafCards with blur`).toContain(
              firstLeaf,
            );
            expect(finishCss, `${siteName}/glass should emit backdrop-filter`).toContain(
              'backdrop-filter: blur(',
            );
          } else {
            expect(finishCss, `${siteName}/glass without leafCards must avoid blur`).not.toContain(
              'backdrop-filter:',
            );
          }
          if (firstSoft) {
            expect(finishCss, `${siteName}/glass should style softSurfaces`).toContain(firstSoft);
          }
        } else {
          expect(finishCss, `${siteName}/${surface} must not emit backdrop-filter`).not.toContain(
            'backdrop-filter:',
          );
          let firstHoverTarget = firstFeed;
          if (mapping.surfaces?.feedHoverStyle === 'link') {
            firstHoverTarget =
              mapping.surfaces.feedHoverLinks?.[0] ?? (firstFeed ? `${firstFeed} a` : undefined);
          }
          if (surface !== 'gradient' && firstHoverTarget) {
            expect(finishCss, `${siteName}/${surface} should style feedCard hover`).toContain(
              `${firstHoverTarget}:hover`,
            );
          }
        }
      }

      for (const vibe of LIVE_THEMES) {
        const resolved = resolveTheme(applyLiveTheme(DEFAULT_THEME_DOCUMENT, vibe))!;
        const css = compileHostThemeCss(resolved, mapping, 'dark');

        // Invariant 1: Never inject a body-child stacking/position trap.
        expect(css, `${siteName}/${vibe.id}`).not.toContain('body > :not(');

        // Invariant 1b: `--fs-reveal-canvas: transparent` is bound cleanly on `:root` without
        // `!important` (never on mode mirrors) and re-bound to opaque surface on `[data-fs-overlay]`.
        expect(css, `${siteName}/${vibe.id}`).toContain(
          ':root {\n  --fs-reveal-canvas: transparent;\n}',
        );
        expect(css, `${siteName}/${vibe.id}`).not.toMatch(
          /--fs-reveal-canvas:\s*transparent\s*!important/,
        );
        expect(css, `${siteName}/${vibe.id}`).toContain('[data-fs-overlay]');

        const rules = parseRules(css);

        // Invariant 2: Never apply `backdrop-filter` to landmarks, columns, banners, or popups.
        for (const rule of rules) {
          if (!/backdrop-filter\s*:/i.test(rule.body)) {
            continue;
          }
          for (const forbidden of forbiddenBackdropTargets) {
            expect(
              rule.selector.includes(forbidden),
              `${siteName}/${vibe.id}: forbidden backdrop-filter on ${forbidden} in "${rule.selector}"`,
            ).toBe(false);
          }
        }

        // Invariant 3: Every resolved popup selector receives a high-opacity (>= 0.95) background fill.
        const declaredPopups = new Set(resolvePopups(mapping.surfaces));
        const popupRules = rules.filter((r) =>
          r.selector.split(/,\s*(?![^(]*\))/).some((sel) => declaredPopups.has(sel.trim())),
        );
        expect(
          popupRules.length,
          `${siteName}/${vibe.id}: missing opaque popup background rule`,
        ).toBeGreaterThan(0);
        for (const rule of popupRules) {
          const alphaMatch = /background-color:\s*rgb\([^/]+\/\s*([0-9.]+)(%?)\)/i.exec(rule.body);
          if (alphaMatch?.[1]) {
            const raw = Number.parseFloat(alphaMatch[1]);
            const alpha = alphaMatch[2] === '%' ? raw / 100 : raw;
            expect(
              alpha,
              `${siteName}/${vibe.id}: popup alpha too low in "${rule.selector}"`,
            ).toBeGreaterThanOrEqual(0.95);
          }
        }
      }
    }
  });

  it('supports matrix-component rain-in intro, disc-burst cascades, spot capping, and drag-following cascades', () => {
    const layer = new RainLayer(createRandom(42), true);
    layer.setGlyphCount(16);
    layer.setDynamics({
      density: 0.7,
      trailLength: 10,
      fallRate: 12,
      speedVariance: 0.3,
      mutationRate: 0.2,
    });
    layer.resize(40, 30, 12, 16);

    // Rain-in starts empty until streams fall in from the top.
    let initialLit = 0;
    layer.visit(() => {
      initialLit++;
    });
    expect(initialLit).toBe(0);

    // Disc-burst cascade releases multiple sparks within a ring and caps overlap per spot.
    const started = layer.cascade(20, 15, 1);
    expect(started).toBeGreaterThan(1);
    let capped = 0;
    for (let i = 0; i < 8; i++) {
      capped = layer.cascade(20, 15, 0);
    }
    expect(capped).toBe(0);

    // Once existing cascade heads move past the tight 3-row spot gap (~0.3s), the same spot
    // immediately accepts new clicks again instead of waiting for the full trail length.
    layer.step(0.35);
    expect(layer.cascade(20, 15, 0)).toBe(1);

    // Rapid clicks past MAX_CASCADE_STREAMS (600) recycle oldest cascades instead of dropping clicks.
    let spawnedTotal = 0;
    for (let i = 0; i < 120; i++) {
      const col = (i * 7) % 40;
      const row = 4 + ((i * 5) % 20);
      if (i > 0 && i % 20 === 0) {
        layer.step(0.15);
      }
      spawnedTotal += layer.cascade(col, row, 1);
    }
    expect(spawnedTotal).toBeGreaterThan(600);
    // Advance past max ring delay (~0.35s) so every live cascade is visited and counted,
    // and verify a fresh click still spawns while at the 600-stream cap.
    layer.step(0.36);
    expect(layer.cascade(10, 10, 1)).toBeGreaterThan(0);
    layer.step(0.36);
    let totalCascades = 0;
    layer.visit((_col, _head, _trail, firstRow) => {
      if (firstRow > 0) {
        totalCascades += 1;
      }
    });
    expect(totalCascades).toBeGreaterThan(120);
    expect(totalCascades).toBeLessThanOrEqual(600);

    // Partial compaction during step() marks column indices dirty and re-indexes on next cascade().
    layer.step(1.2);
    expect(layer.cascade(20, 10, 0)).toBe(1);

    // Stepping advances streams and compacts finished cascades cleanly.
    for (let i = 0; i < 60; i++) {
      layer.step(0.1);
    }
    let afterRainIn = 0;
    layer.visit(() => {
      afterRainIn++;
    });
    expect(afterRainIn).toBeGreaterThan(0);

    // Drag-following cascades fire while primary button is held and stop on release/blur.
    const stubs = installCanvasStubs({ webgl: 'none', twoD: true });
    const frames = installFrameDriver();
    const cascadeSpy = vi.spyOn(RainLayer.prototype, 'cascade');
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      toJSON: () => ({}),
    });
    const rain = mountDigitalRain(canvas, {
      intro: 'rain-in',
      density: 0,
      clickCascade: true,
      interactive: true,
      seed: 7,
    });
    cleanups.push(() => rain.destroy());

    canvas.dispatchEvent(
      new PointerEvent('pointerdown', {
        button: 0,
        buttons: 1,
        clientX: 100,
        clientY: 200,
        isPrimary: true,
        bubbles: true,
      }),
    );
    const afterPress = cascadeSpy.mock.calls.length;
    expect(afterPress).toBe(1);

    canvas.dispatchEvent(
      new PointerEvent('pointermove', {
        buttons: 1,
        clientX: 500,
        clientY: 200,
        isPrimary: true,
        bubbles: true,
      }),
    );
    frames.flush(0);
    frames.flush(60);
    frames.flush(120);
    const afterDrag = cascadeSpy.mock.calls.length;
    expect(afterDrag).toBeGreaterThan(afterPress);
    expect(stubs.calls2d).toContain('drawImage');

    // Releasing the primary button stops drag-following cascades.
    canvas.dispatchEvent(
      new PointerEvent('pointerup', {
        pointerType: 'mouse',
        button: 0,
        buttons: 0,
        clientX: 500,
        clientY: 200,
        isPrimary: true,
        bubbles: true,
      }),
    );
    canvas.dispatchEvent(
      new PointerEvent('pointermove', {
        buttons: 0,
        clientX: 150,
        clientY: 250,
        isPrimary: true,
        bubbles: true,
      }),
    );
    frames.flush(180);
    frames.flush(240);
    expect(cascadeSpy.mock.calls.length).toBe(afterDrag);

    // Losing window focus mid-drag also cancels drag cascades cleanly.
    canvas.dispatchEvent(
      new PointerEvent('pointerdown', {
        button: 0,
        buttons: 1,
        clientX: 150,
        clientY: 250,
        isPrimary: true,
        bubbles: true,
      }),
    );
    const afterSecondPress = cascadeSpy.mock.calls.length;
    globalThis.dispatchEvent(new Event('blur'));
    frames.flush(700);
    frames.flush(1200);
    expect(cascadeSpy.mock.calls.length).toBe(afterSecondPress);

    // Stale pending rAF (>2s old) is cancelled and re-armed on cascade() and focus.
    const staleNow = performance.now() + 5000;
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(staleNow);
    try {
      const pendingBeforeCascade = [...frames.pending.keys()][0];
      rain.cascade(0.5, 0.5);
      const pendingAfterCascade = [...frames.pending.keys()][0];
      expect(pendingAfterCascade).not.toBe(pendingBeforeCascade);
      nowSpy.mockReturnValue(staleNow + 5000);
      globalThis.dispatchEvent(new Event('focus'));
      const pendingAfterFocus = [...frames.pending.keys()][0];
      expect(pendingAfterFocus).not.toBe(pendingAfterCascade);
    } finally {
      nowSpy.mockRestore();
    }

    // Mounting with `intro: 'rain-in'` while already `paused: true` opens filled (never blank).
    stubs.calls2d.length = 0;
    const pausedCanvas = document.createElement('canvas');
    document.body.append(pausedCanvas);
    vi.spyOn(pausedCanvas, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      toJSON: () => ({}),
    });
    const pausedRain = mountDigitalRain(pausedCanvas, {
      intro: 'rain-in',
      paused: true,
      density: 0.7,
      seed: 9,
    });
    cleanups.push(() => pausedRain.destroy());
    frames.flush(1300);
    expect(stubs.calls2d).toContain('drawImage');
  });

  it('routes digital-rain backdropParams.customGlyphs to Canvas 2D fillText and updates live', () => {
    const stubs = installCanvasStubs({ webgl: 'none', twoD: true });
    const frames = installFrameDriver();
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());

    layer.sync(
      {
        ...DEFAULT_THEME_EFFECTS,
        backdrop: 'digital-rain',
        backdropParams: { look: 'glacier', customGlyphs: '❄❅' },
      },
      null,
      'dark',
    );
    frames.flush(16);
    expect(stubs.fillTexts).toContain('❄');
    expect(stubs.fillTexts).toContain('❅');

    stubs.fillTexts.length = 0;
    layer.sync(
      {
        ...DEFAULT_THEME_EFFECTS,
        backdrop: 'digital-rain',
        backdropParams: { look: 'glacier', customGlyphs: '⚡★' },
      },
      null,
      'dark',
    );
    frames.flush(48);
    expect(stubs.fillTexts).toContain('⚡');
    expect(stubs.fillTexts).toContain('★');
  });

  it('validates, resolves, compares, and merges declarative EffectParamSpec values safely', () => {
    const specs: readonly EffectParamSpec[] = [
      { key: 'enabled', label: 'Enabled', kind: 'boolean', defaultValue: false },
      { key: 'tint', label: 'Tint', kind: 'color', defaultValue: '#38bdf8' },
      { key: 'glyphs', label: 'Glyphs', kind: 'string', maxLength: 3, defaultValue: '' },
    ];

    // Surrogate-safe truncation keeps whole astral glyphs instead of splitting UTF-16 code units.
    const validated = validateEffectParams(
      { enabled: true, tint: '#abc', glyphs: 'A🌸⚡❄', extra: 1 },
      specs,
    );
    expect(validated).toEqual({
      enabled: true,
      tint: '#aabbcc',
      glyphs: 'A🌸⚡',
    });

    // Resolved params fill defaults for missing/invalid entries.
    expect(resolveEffectParams(specs, { tint: 'not-a-color' })).toEqual({
      enabled: false,
      tint: '#38bdf8',
      glyphs: '',
    });

    // Empty-spec backdrops still emit forward-compat warnings for unknown parameter keys.
    const warnings: string[] = [];
    expect(validateEffectParams({ futureKey: 42 }, [], warnings)).toBeUndefined();
    expect(warnings).toEqual(['Ignored unrecognized effect parameter(s): futureKey.']);

    // Equality & merge helpers preserve params on same backdrop and reset on backdrop switch.
    expect(sameEffectParams({ a: 1, b: 'x' }, { b: 'x', a: 1 })).toBe(true);
    expect(sameEffectParams({ a: 1 }, { a: 2 })).toBe(false);

    const base = {
      ...DEFAULT_THEME_EFFECTS,
      backdrop: 'digital-rain' as const,
      backdropParams: { look: 'classic', density: 1 },
    };
    const mergedSame = mergeEffectsPatch(base, { backdropParams: { density: 1.5 } });
    expect(mergedSame.backdropParams).toEqual({ look: 'classic', density: 1.5 });
    const switched = mergeEffectsPatch(mergedSame, { backdrop: 'aurora' });
    expect(switched.backdrop).toBe('aurora');
    expect(switched.backdropParams).toBeUndefined();
  });

  it('exposes declarative param specs for every backdrop, memoizes deriveEffectParams, and applies live params in WebGL & Canvas 2D', async () => {
    for (const id of BACKDROP_EFFECT_IDS) {
      if (id === 'none' || id === 'custom-scene' || id === 'custom-shader') {
        continue;
      }
      expect(BACKDROP_PARAM_SPECS[id].length).toBeGreaterThan(0);
    }

    // deriveEffectParams memoizes identical params and invalidates on value changes.
    let projectCalls = 0;
    const readSilk = deriveEffectParams(BACKDROP_PARAM_SPECS.silk, (p) => {
      projectCalls++;
      return { scale: p.scale as number };
    });
    const first = readSilk(undefined);
    expect(readSilk(undefined)).toBe(first);
    expect(readSilk({ scale: 1 })).not.toBe(first);
    expect(readSilk({ scale: 1 })).toEqual({ scale: 1 });
    expect(projectCalls).toBe(2);

    const customByBackdrop = {
      'sunset-horizon': { sunScale: 1.25, palms: false, sunSlices: false, clouds: false },
      aurora: { height: 1.25, shimmer: 1.3 },
      silk: { scale: 1.4, sheen: 1.3, angle: 25 },
      nebula: { density: 1.5, constellations: false, shootingStars: false },
      'cyber-grid': { gridDensity: 1.4, mountains: false, scanPulse: false },
      'prism-beams': { spread: 0.55, dust: false },
      'dot-spotlight': { spacing: 30, spotRadius: 320 },
    } as const;

    // WebGL shader scenes upload initial and live-updated param uniforms without falling back.
    const glStubs = installCanvasStubs({ webgl: 'ok', twoD: true });
    const frames = installFrameDriver();
    const layer = createEffectsLayerController(document);
    cleanups.push(() => layer.dispose());
    for (const [id, params] of Object.entries(customByBackdrop)) {
      glStubs.calls2d.length = 0;
      glStubs.glCalls.length = 0;
      for (const k of Object.keys(glStubs.glUniform1f)) {
        delete glStubs.glUniform1f[k];
      }
      layer.sync(
        {
          ...DEFAULT_THEME_EFFECTS,
          backdrop: id as keyof typeof customByBackdrop,
          backdropParams: params,
        },
        null,
        'dark',
      );
      frames.flush(16);
      await Promise.resolve();
      if (id === 'aurora') {
        expect(rendererKind()).toBe('webgl');
        expect(glStubs.glUniform1f.uReach).toBe(1.25);
        expect(glStubs.glUniform1f.uShimmer).toBe(1.3);
        layer.sync(
          { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora', backdropParams: { height: 0.7 } },
          null,
          'dark',
        );
        frames.flush(64);
        expect(glStubs.glUniform1f.uReach).toBe(0.7);
      } else if (id === 'silk') {
        expect(rendererKind()).toBe('webgl');
        expect(glStubs.glUniform1f.uScale).toBe(1.4);
        expect(glStubs.glUniform1f.uSheenGain).toBe(1.3);
      } else if (id === 'prism-beams') {
        expect(rendererKind()).toBe('webgl');
        expect(glStubs.glUniform1f.uSpread).toBe(0.55);
        expect(glStubs.glUniform1f.uDust).toBe(0);
      } else {
        expect(rendererKind()).toBe('canvas2d');
        expect(glStubs.calls2d.length).toBeGreaterThan(0);
      }
    }

    // Dual-backend shader scenes also apply non-default params cleanly on their Canvas 2D fallback.
    const twoDStubs = installCanvasStubs({ webgl: 'none', twoD: true });
    const twoDLayer = createEffectsLayerController(document);
    cleanups.push(() => twoDLayer.dispose());
    for (const id of ['aurora', 'silk', 'prism-beams'] as const) {
      twoDStubs.calls2d.length = 0;
      twoDLayer.sync(
        { ...DEFAULT_THEME_EFFECTS, backdrop: id, backdropParams: customByBackdrop[id] },
        null,
        'dark',
      );
      frames.flush(112);
      await Promise.resolve();
      expect(rendererKind()).toBe('canvas2d');
      expect(twoDStubs.calls2d.length).toBeGreaterThan(0);
    }
  });

  it('crossfades live backdrops smoothly when transition is enabled and tears down exiting layers cleanly', () => {
    vi.useFakeTimers();
    try {
      const frames = installFrameDriver();
      const layer = createEffectsLayerController(document);
      cleanups.push(() => layer.dispose());

      layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' }, null, 'dark');
      const firstHost = backdropHost() as HTMLElement | null;
      expect(firstHost).not.toBeNull();
      expect(firstHost?.getAttribute('data-fs-backdrop')).toBe('aurora');

      // Switching backdrop with transition promotes the outgoing host to exiting and mounts a fresh incoming host.
      layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'silk', intensity: 0.7 }, null, 'dark', {
        transition: true,
      });
      const secondHost = backdropHost() as HTMLElement | null;
      expect(secondHost).not.toBeNull();
      expect(secondHost).not.toBe(firstHost);
      expect(secondHost?.getAttribute('data-fs-backdrop')).toBe('silk');
      expect(firstHost?.isConnected).toBe(true);
      expect(firstHost?.getAttribute('data-fs-exiting')).toBe('true');
      expect(firstHost?.getAttribute('data-fs-backdrop')).toBeNull();
      expect(firstHost?.querySelector('[data-fs-renderer]')).toBeNull();
      expect(secondHost?.style.opacity).toBe('0');

      // On the next animation frame, incoming fades up to target intensity and outgoing fades to 0.
      frames.flush(16);
      expect(secondHost?.style.opacity).toBe('0.7');
      expect(firstHost?.style.opacity).toBe('0');

      // After the crossfade duration, the outgoing host is removed and inline transition is cleared.
      vi.advanceTimersByTime(1000);
      expect(firstHost?.isConnected).toBe(false);
      expect(backdropHost()).toBe(secondHost);
      expect(secondHost?.style.transition).toBe('');

      // Turning backdrop off with transition marks the host exiting immediately so backdropHost() is null.
      layer.sync(DEFAULT_THEME_EFFECTS, null, 'dark', { transition: true });
      expect(backdropHost()).toBeNull();
      expect(secondHost?.isConnected).toBe(true);
      expect(secondHost?.getAttribute('data-fs-exiting')).toBe('true');
      frames.flush(32);
      expect(secondHost?.style.opacity).toBe('0');

      // Calling dispose() mid-crossfade removes exiting hosts immediately.
      layer.dispose();
      expect(secondHost?.isConnected).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps on-demand scene bursts animating until settled and wakes stale rAF loops on burst', () => {
    const frames = installFrameDriver();
    const container = document.createElement('div');
    document.body.append(container);
    const renderedAges: number[] = [];
    const instance = mountScene(
      {
        doc: document,
        container,
        palette: null,
        hostScheme: 'dark',
        effects: { ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora', interactive: true },
      },
      {
        factories: [
          () => ({
            kind: 'canvas2d',
            render(frame) {
              renderedAges.push(frame.click.age);
            },
          }),
        ],
        cssFallback: () => '#000',
        fps: 20,
        onDemand: true,
        acceptsBursts: true,
      },
    );
    cleanups.push(() => {
      instance.destroy();
      container.remove();
    });

    // Settled on-demand scene is idle until a burst arrives.
    expect(frames.pending.size).toBe(0);
    const beforeBurst = renderedAges.length;
    instance.burst?.(0.5, 0.5);
    expect(frames.pending.size).toBe(1);

    // Burst keeps frames running beyond the first tick while click.age < 4s.
    frames.flush(60);
    expect(frames.pending.size).toBe(1);
    frames.flush(120);
    expect(frames.pending.size).toBe(1);
    expect(renderedAges.length).toBe(beforeBurst + 2);
    expect(renderedAges.at(-1)).toBeGreaterThan(0);
    expect(renderedAges.at(-1)).toBeLessThan(4);

    // A stale pending rAF (>2s old) is cleared and re-armed cleanly on the next burst.
    const staleNow = performance.now() + 5000;
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(staleNow);
    try {
      const pendingBefore = [...frames.pending.keys()][0];
      instance.burst?.(0.25, 0.75);
      const pendingAfter = [...frames.pending.keys()][0];
      expect(pendingAfter).not.toBe(pendingBefore);
      expect(frames.pending.size).toBe(1);
    } finally {
      nowSpy.mockRestore();
    }

    // Once click.age advances past CLICK_SETTLE_SECONDS (4s), the on-demand scene sleeps again.
    let t = 200;
    for (let i = 0; i < 60 && frames.pending.size > 0; i++) {
      t += 100;
      frames.flush(t);
    }
    expect(frames.pending.size).toBe(0);
    expect(renderedAges.at(-1)).toBeGreaterThanOrEqual(4);
  });

  it('applies Calm FX mode cleanly: disables click effects, lowers motion speed, and turns off pointer reactivity across built-in and v2 themes', () => {
    expect(scaleCalmSpeed(1)).toBe(0.45);
    expect(scaleCalmSpeed(0.25)).toBe(0.25);
    expect(scaleCalmSpeed(2)).toBe(0.9);

    const fullConfig = {
      ...DEFAULT_THEME_EFFECTS,
      backdrop: 'aurora' as const,
      speed: 1,
      interactive: true,
      surface: 'prism' as const,
      click: 'spark' as const,
      clickParams: { count: 10 },
    };
    expect(applyEffectsMode(fullConfig, 'full')).toBe(fullConfig);
    const calmConfig = applyEffectsMode(fullConfig, 'calm');
    expect(calmConfig.backdrop).toBe('aurora');
    expect(calmConfig.surface).toBe('prism');
    expect(calmConfig.speed).toBe(0.45);
    expect(calmConfig.interactive).toBe(false);
    expect(calmConfig.click).toBe('none');
    expect(calmConfig.clickParams).toBeUndefined();

    // Runtime EffectsLayerController: Calm suppresses click overlays and backdrop bursts, Full restores them.
    const burst = vi.fn();
    const update = vi.fn();
    const mountSpy = vi
      .spyOn(BACKDROP_REGISTRY.aurora, 'mount')
      .mockReturnValue({ update, burst, destroy: vi.fn() });
    cleanups.push(() => mountSpy.mockRestore());

    const controller = createEffectsLayerController(document);
    cleanups.push(() => controller.dispose());
    const button = document.createElement('button');
    document.body.append(button);
    cleanups.push(() => button.remove());

    controller.sync(fullConfig, null, 'dark', { effectsMode: 'calm' });
    expect(mountSpy).toHaveBeenCalledOnce();
    expect(mountSpy.mock.calls[0]?.[0]?.effects.speed).toBe(0.45);
    expect(mountSpy.mock.calls[0]?.[0]?.effects.interactive).toBe(false);
    expect(mountSpy.mock.calls[0]?.[0]?.effects.click).toBe('none');

    fire(button, 'pointerdown', 80, 80);
    expect(clickOverlay()).toBeNull();
    expect(burst).not.toHaveBeenCalled();

    // Switching back to Full restores speed, pointer reactivity, and click particles without remounting backdrop.
    controller.sync(fullConfig, null, 'dark', { effectsMode: 'full' });
    expect(mountSpy).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledOnce();
    expect(update.mock.calls[0]?.[0]?.effects.speed).toBe(1);
    expect(update.mock.calls[0]?.[0]?.effects.interactive).toBe(true);
    fire(button, 'pointerdown', 80, 80);
    expect(clickOverlay()).not.toBeNull();

    // Switching back to Calm removes the click overlay cleanly.
    controller.sync(fullConfig, null, 'dark', { effectsMode: 'calm' });
    expect(clickOverlay()).toBeNull();

    // ThemeSpec v2 interactions and backdrop speed/interactivity obey Calm mode too.
    const starlightSpec = WORKBENCH_TEMPLATES.find((tmpl) => tmpl.id === 'starlight-rain')!.spec;
    const compiled = compileThemeSpec({
      ...starlightSpec,
      backdrop: { use: 'aurora', speed: 1.5, interactive: true },
    }).compiled!;
    mountSpy.mockClear();
    update.mockClear();
    controller.sync(undefined, compiled.palette, 'dark', {
      engineTheme: compiled,
      effectsMode: 'calm',
    });
    expect(update).toHaveBeenCalledOnce();
    expect(update.mock.calls[0]?.[0]?.effects.speed).toBe(scaleCalmSpeed(1.5));
    expect(update.mock.calls[0]?.[0]?.effects.interactive).toBe(false);
    fire(button, 'pointerdown', 100, 100);
    expect(clickOverlay()).toBeNull();

    update.mockClear();
    controller.sync(undefined, compiled.palette, 'dark', {
      engineTheme: compiled,
      effectsMode: 'full',
    });
    expect(update).toHaveBeenCalledOnce();
    expect(update.mock.calls[0]?.[0]?.effects.speed).toBe(1.5);
    expect(update.mock.calls[0]?.[0]?.effects.interactive).toBe(true);
    fire(button, 'pointerdown', 100, 100);
    expect(clickOverlay()).not.toBeNull();
  });

  it('toggles Calm FX mode in-place via createThemeController.setEffectsMode without tearing down the backdrop or rendering prematurely at boot', () => {
    const env = createDomEnvironment({ doc: document });
    cleanups.push(() => env.dispose());
    const setUiCss = vi.fn();
    const controller = createThemeController(env, xThemeMapping, setUiCss);
    cleanups.push(() => controller.dispose());

    const button = document.createElement('button');
    document.body.append(button);
    cleanups.push(() => button.remove());

    // Cold-boot order: setting Calm mode before initial apply() must not trigger a premature render.
    controller.setEffectsMode?.('calm');
    expect(setUiCss).not.toHaveBeenCalled();
    expect(backdropHost()).toBeNull();

    const miami = LIVE_THEMES.find((v) => v.id === 'miami-coast')!;
    controller.apply(resolveTheme(applyLiveTheme(DEFAULT_THEME_DOCUMENT, miami)));
    const initialHost = backdropHost();
    expect(initialHost).not.toBeNull();

    // First paint obeys pre-set Calm mode: click FX stays silent.
    fire(button, 'pointerdown', 60, 60);
    expect(clickOverlay()).toBeNull();

    // Switching to Full and back to Calm updates in-place without recompiling stylesheets or remounting backdrop.
    setUiCss.mockClear();
    controller.setEffectsMode?.('full');
    expect(backdropHost()).toBe(initialHost);
    expect(setUiCss).not.toHaveBeenCalled();

    fire(button, 'pointerdown', 60, 60);
    expect(clickOverlay()).not.toBeNull();

    controller.setEffectsMode?.('calm');
    expect(backdropHost()).toBe(initialHost);
    expect(setUiCss).not.toHaveBeenCalled();
    expect(clickOverlay()).toBeNull();
  });

  it('preserves Calm mode (calm flag, 0.45x speed, non-interactive, zero click FX) when switching from Luminous Tide to Christmas Eve', () => {
    const mountSpy = vi
      .spyOn(BACKDROP_REGISTRY['snowy-lane'], 'mount')
      .mockReturnValue({ update: vi.fn(), burst: vi.fn(), destroy: vi.fn() });
    cleanups.push(() => mountSpy.mockRestore());

    const env = createDomEnvironment({ doc: document });
    cleanups.push(() => env.dispose());
    const controller = createThemeController(env, xThemeMapping, vi.fn());
    cleanups.push(() => controller.dispose());

    const button = document.createElement('button');
    document.body.append(button);
    cleanups.push(() => button.remove());

    const luminous = LIVE_THEMES.find((v) => v.id === 'luminous-tide')!;
    const christmas = LIVE_THEMES.find((v) => v.id === 'christmas-eve')!;

    controller.apply(resolveTheme(applyLiveTheme(DEFAULT_THEME_DOCUMENT, luminous)));
    controller.setEffectsMode?.('calm');
    controller.apply(resolveTheme(applyLiveTheme(DEFAULT_THEME_DOCUMENT, christmas)));

    expect(mountSpy).toHaveBeenCalledOnce();
    const mountCtx = mountSpy.mock.calls[0]?.[0];
    expect(mountCtx?.calm).toBe(true);
    expect(mountCtx?.effects.speed).toBe(scaleCalmSpeed(1));
    expect(mountCtx?.effects.interactive).toBe(false);
    expect(mountCtx?.effects.click).toBe('none');

    fire(button, 'pointerdown', 60, 60);
    expect(clickOverlay()).toBeNull();
  });

  it('suppresses scroll and typing reactivity in Calm mode and re-seeds scroll without a velocity spike on Full', () => {
    const frames = installFrameDriver();
    const container = document.createElement('div');
    document.body.append(container);
    cleanups.push(() => container.remove());

    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    const origScrollY = Object.getOwnPropertyDescriptor(globalThis, 'scrollY');
    let scrollY = 0;
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => 2600,
    });
    Object.defineProperty(globalThis, 'scrollY', {
      configurable: true,
      get: () => scrollY,
    });
    cleanups.push(() => {
      if (origScrollHeight) {
        Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
      }
      if (origScrollY) {
        Object.defineProperty(globalThis, 'scrollY', origScrollY);
      }
    });

    const recorded: Array<{
      readonly scrollY: number;
      readonly scrollVelocity: number;
      readonly keysCount: number;
    }> = [];
    const makeCtx = (calm: boolean) => ({
      doc: document,
      container,
      palette: null,
      hostScheme: 'dark' as const,
      effects: {
        ...DEFAULT_THEME_EFFECTS,
        backdrop: 'aurora' as const,
        interactive: !calm,
      },
      ...(calm ? { calm: true } : {}),
    });

    const instance = mountScene(makeCtx(true), {
      fps: 60,
      trackScroll: true,
      trackTyping: true,
      factories: [
        () => ({
          kind: 'canvas2d',
          render(frame) {
            recorded.push({
              scrollY: frame.scroll.y,
              scrollVelocity: frame.scroll.velocity,
              keysCount: frame.keys.count,
            });
          },
          dispose: vi.fn(),
        }),
      ],
      cssFallback: () => 'none',
    });
    cleanups.push(() => instance.destroy());

    // Scrolling and typing while Calm must not wake scroll metrics or typing counters.
    scrollY = 500;
    globalThis.dispatchEvent(new Event('scroll'));
    document.dispatchEvent(new Event('beforeinput', { bubbles: true }));
    frames.flush(40);
    expect(recorded.at(-1)).toEqual({ scrollY: 0, scrollVelocity: 0, keysCount: 0 });

    // Exiting Calm after scrolling re-seeds scroll.y with zero velocity spike.
    instance.update(makeCtx(false));
    frames.flush(80);
    expect(recorded.at(-1)?.scrollY).toBeGreaterThan(0);
    expect(recorded.at(-1)?.scrollVelocity).toBe(0);

    // Full mode tracks both scrolling and typing again.
    scrollY = 900;
    globalThis.dispatchEvent(new Event('scroll'));
    document.dispatchEvent(new Event('beforeinput', { bubbles: true }));
    frames.flush(120);
    expect(recorded.at(-1)?.scrollVelocity).toBeGreaterThan(0);
    expect(recorded.at(-1)?.keysCount).toBe(1);

    // Re-entering Calm zeros scroll velocity immediately and freezes further scroll/typing updates.
    instance.update(makeCtx(true));
    const settledScrollY = recorded.at(-1)?.scrollY ?? 0;
    scrollY = 1400;
    globalThis.dispatchEvent(new Event('scroll'));
    document.dispatchEvent(new Event('beforeinput', { bubbles: true }));
    frames.flush(160);
    expect(recorded.at(-1)?.scrollY).toBe(settledScrollY);
    expect(recorded.at(-1)?.scrollVelocity).toBe(0);
    expect(recorded.at(-1)?.keysCount).toBe(1);
  });
});
