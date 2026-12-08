// Comprehensive tests for the unified Theme Engine (`src/core/theme-engine/`):
// - Pure expression, arithmetic, color, guard, and mood-curve evaluation
// - GLSL ES 1.00 / ES 3.00 static validation, WebGL 2 auto-shimming, and line mapping
// - Unified Signal -> CSS Variable Bridge (quantized, throttled, scroll-paused)
// - Declarative Surface Materials (`MATERIAL_PRESETS`), Layout Tokens, and `@fs-*` CSS
// - Declarative WAAPI Interaction Emitters (`EMITTER_PRESETS`, ShadowRoot isolation)
// - Procedural Resource Baker (`noise-atlas`, `glyph-atlas`, `pattern-tile`, `vector-atlas`)
// - WebGL 2 (default) + WebGL 1 (fallback) multi-pass & ping-pong FBO runner
// - Coalesced Backdrop Graph (0-canvas CSS, 1-canvas 2D + `glyph-rain`, GPU + fallback)
// - Full flagship `ThemeSpec` compilation stress-tests (Classic FB, Matrix, Canopy, Lagoon, Event Horizon)

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackdropContext } from '../theme-effects/renderers/types';
import type { ThemePalette } from '../theming/types';
import { facebookThemeMapping } from '../../sites/facebook/theme-mapping';
import { xThemeMapping } from '../../sites/x/theme-mapping';
import { createDomEnvironment } from '../dom-env';
import { OWN_ATTR } from '../surface';
import { DEFAULT_THEME_EFFECTS } from '../theme-effects/model';
import { CLICK_FX_OWN_VALUE } from '../theme-effects/surfaces';
import {
  analyzeThemeDocument,
  applyThemeDocument,
  applyThemePreset,
  autoFixDocumentContrast,
  clearThemeEffects,
  DEFAULT_THEME_DOCUMENT,
  parseThemeDocument,
  resolveTheme,
  updateThemeChrome,
  updateThemeCustomCss,
  updateThemeEffects,
  updateThemeEngineParams,
  updateThemeLayout,
  updateThemePalette,
  updateThemeTypography,
} from '../theming';
import { compileHostThemeCss } from '../theming/compile';
import { createThemeController } from '../theming/controller';
import {
  BUILTIN_THEME_SPECS,
  bakeResource,
  bakeResourceSet,
  buildEngineFragmentProgram,
  compileEmitterGroups,
  compileLayoutCss,
  compileMaterialCss,
  compileStaticGradientCss,
  compileThemeSpec,
  createMultiPassWebglFactory,
  createSignalCssBridge,
  defineTheme,
  EMITTER_PRESETS,
  evaluateAllSignals,
  evaluateColorCss,
  evaluateScalar,
  evaluateWhenGuard,
  expandSemanticCss,
  LIVE_THEME_SPECS,
  MATERIAL_PRESETS,
  MAX_BACKDROP_LAYERS,
  MAX_BUFFER_PASSES,
  MAX_EMITTER_GROUPS,
  MAX_THEME_PARAMS,
  MAX_THEME_RESOURCES,
  MAX_THEME_SIGNALS,
  mountBackdropGraph,
  mountInteractionEmitters,
  parseThemeSpec,
  planBackdropGraph,
  releaseResourceSet,
  rewriteGlslErrorLog,
  SITE_IDS,
  serializeThemeSpec,
  THEME_SPEC_FORMAT,
  THEME_SPEC_VERSION,
  themeDocumentToSpec,
  validateGlslFragment,
} from './index';
import { AVATAR_SHAPES, HEADER_STYLES, LAYOUT_DENSITIES, LAYOUT_TOKEN_BOUNDS } from './types';
import { WORKBENCH_TEMPLATES } from './workbench-templates';

const DARK_PALETTE: ThemePalette = {
  colorScheme: 'dark',
  background: '#0b0f17',
  surface: '#131926',
  surfaceAlt: '#1c2436',
  text: '#e6edf7',
  textMuted: '#8d9cb5',
  border: '#253147',
  accent: '#3b82f6',
  accentSecondary: '#a855f7',
  accentText: '#ffffff',
  danger: '#f87171',
};

const LIGHT_PALETTE: ThemePalette = {
  colorScheme: 'light',
  background: '#f4efe6',
  surface: '#fdfaf4',
  surfaceAlt: '#ebe4d6',
  text: '#2b241c',
  textMuted: '#6f6253',
  border: '#dcd2c2',
  accent: '#b45309',
  accentSecondary: '#0284c7',
  accentText: '#ffffff',
  danger: '#c81e1e',
};

describe('Theme Engine: expressions, mood curves & guards', () => {
  it('evaluates safe arithmetic, palette tokens, color transforms, and guards', () => {
    const ctx = {
      palette: DARK_PALETTE,
      scheme: 'dark' as const,
      params: { baseAngle: 132, sweep: 56, strength: 1.2, style: 'both', palms: true },
      signals: { 'pointer.x': 0.75, 'pointer.y': 0.5 },
    };

    expect(
      evaluateScalar(
        '$param.baseAngle + ($signal.pointer.x - 0.5) * $param.sweep + ($signal.pointer.y - 0.5) * $param.sweep * 0.4',
        ctx,
      ),
    ).toBeCloseTo(146, 4);
    expect(evaluateScalar('clamp(2.5, 0, 1)', ctx)).toBe(1);
    expect(evaluateScalar('mod(-10, 360)', ctx)).toBe(350);

    expect(evaluateColorCss('accent', ctx)).toBe('#3b82f6');
    expect(evaluateColorCss('alpha(accent, 0.5)', ctx)).toBe('rgb(59 130 246 / 50%)');
    expect(evaluateColorCss('scheme(#111111, #eeeeee)', ctx)).toBe('#111111');
    expect(evaluateColorCss('scheme(#111111, #eeeeee)', { ...ctx, scheme: 'light' })).toBe(
      '#eeeeee',
    );
    expect(evaluateColorCss('mix(#000000, #ffffff, 0.5)', ctx)).toMatch(/^#[78][0-9a-f]{5}$/);

    expect(evaluateWhenGuard('dark', ctx)).toBe(true);
    expect(evaluateWhenGuard('light', ctx)).toBe(false);
    expect(evaluateWhenGuard('palms', ctx)).toBe(true);
    expect(evaluateWhenGuard('!palms', ctx)).toBe(false);
    expect(evaluateWhenGuard('style!=embers', ctx)).toBe(true);
    expect(evaluateWhenGuard('style=both', ctx)).toBe(true);
  });

  it('evaluates cyclic dayPhase color curves and discrete enum curves', () => {
    const res = evaluateAllSignals(
      {
        sky: {
          kind: 'curve',
          from: 'dayPhase',
          output: 'color',
          wrap: true,
          stops: [
            { at: 0, value: '#000000' },
            { at: 0.5, value: '#ffffff' },
          ],
        },
        mood: {
          kind: 'curve',
          from: 'param.timeOfDay',
          output: 'number',
          stops: [
            { at: 'morning', value: 1 },
            { at: 'night', value: 0.2 },
          ],
        },
        angle: {
          kind: 'expr',
          expr: '132 + ($signal.pointer.x - 0.5) * 60',
          mod: 360,
          quantize: 4,
          unit: 'deg',
        },
      },
      { dayPhase: 0.25, 'pointer.x': 0.75 },
      { palette: DARK_PALETTE, scheme: 'dark', params: { timeOfDay: 'night' } },
    );
    expect(String(res.sky)).toMatch(/^#[78][0-9a-f]{5}$/);
    expect(res.mood).toBe(0.2);
    expect(res.angle).toBe(148);
  });
});

describe('Theme Engine: GLSL ES 1.00 / ES 3.00 validator & WebGL 2 shimming', () => {
  it('auto-shims Shadertoy ES 1.00 shaders to #version 300 es for WebGL 2 and rewrites error lines', () => {
    const fragment = `
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / u_resolution;
  vec4 tex = texture2D(u_atlas, uv);
  fragColor = vec4(u_accent * tex.rgb, 1.0);
}`;
    const valid = validateGlslFragment(fragment, 100);
    expect(valid.ok).toBe(true);
    expect(valid.entrypoint).toBe('mainImage');

    const gl2Prog = buildEngineFragmentProgram({
      fragment,
      glslVersion: 100,
      targetVersion: 300,
      textureUniforms: ['atlas'],
      hasPrevFrame: true,
    });
    expect(gl2Prog).not.toBeNull();
    expect(gl2Prog?.source.startsWith('#version 300 es')).toBe(true);
    expect(gl2Prog?.source).toContain('#define texture2D texture');
    expect(gl2Prog?.source).toContain('uniform sampler2D u_atlas;');
    expect(gl2Prog?.source).toContain('uniform sampler2D u_prev;');
    expect(gl2Prog?.source).toContain('uniform float u_lunarTide;');

    const rawErr = `ERROR: 0:${(gl2Prog?.preambleLines ?? 0) + 4}: 'foo' : undeclared identifier`;
    const rewritten = rewriteGlslErrorLog(rawErr, gl2Prog?.preambleLines ?? 0);
    expect(rewritten.line).toBe(4);
    expect(rewritten.message).toContain('0:4');
  });

  it('rejects ES 3.00 shaders on WebGL 1 target and rejects unsafe loops/directives', () => {
    const es300 = 'void mainImage(out vec4 c, in vec2 p) { c = vec4(1.0); }';
    expect(
      buildEngineFragmentProgram({ fragment: es300, glslVersion: 300, targetVersion: 100 }),
    ).toBeNull();
    expect(
      buildEngineFragmentProgram({ fragment: es300, glslVersion: 300, targetVersion: 300 }),
    ).not.toBeNull();

    expect(validateGlslFragment('#version 300 es\nvoid main() {}').ok).toBe(false);
    expect(validateGlslFragment('void main() { while (true) {} }').ok).toBe(false);
    expect(validateGlslFragment('void main() { for (int i = 0; i < 999; i++) {} }').ok).toBe(false);
  });
});

describe('Theme Engine: Signal CSS Bridge', () => {
  afterEach(() => {
    document.documentElement.style.cssText = '';
    vi.restoreAllMocks();
  });

  it('publishes quantized signal CSS variables on pointermove, clears on param update, transitions listeners, and blocks unsafe keys', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    Object.defineProperty(globalThis, 'innerWidth', { value: 1000, configurable: true });
    Object.defineProperty(globalThis, 'innerHeight', { value: 800, configurable: true });

    const bridge = createSignalCssBridge(document);
    bridge.sync({
      enabled: true,
      interactive: true,
      paused: false,
      palette: DARK_PALETTE,
      scheme: 'dark',
      params: { baseAngle: 132, sweep: 56 },
      signals: {
        sunAngle: {
          kind: 'expr',
          expr: '$param.baseAngle + ($signal.pointer.x - 0.5) * $param.sweep',
          mod: 360,
          quantize: 4,
          unit: 'deg',
        },
        badUnit: {
          kind: 'expr',
          expr: '10',
          unit: 'deg; background:red' as 'deg',
        },
      },
      reactiveVars: {
        '--fs-sig-sun': 'sunAngle',
        '--fs-sig-unit': 'badUnit',
        '--fs-sig-proto': 'toString',
        '--evil-var': 'sunAngle',
      },
    });

    // Pointer-only signals stay unset until the first pointermove (preserving CSS fallback angle).
    expect(document.documentElement.style.getPropertyValue('--fs-sig-sun')).toBe('');

    const moveEvt = new Event('pointermove') as PointerEvent;
    Object.defineProperty(moveEvt, 'clientX', { value: 750 });
    Object.defineProperty(moveEvt, 'clientY', { value: 400 });
    Object.defineProperty(moveEvt, 'pointerType', { value: 'mouse' });
    document.dispatchEvent(moveEvt);
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()?.(100);
    }

    expect(document.documentElement.style.getPropertyValue('--fs-sig-sun')).toBe('148deg');
    // Invalid unit stripped, prototype key ignored, non-allowlisted CSS var ignored.
    expect(document.documentElement.style.getPropertyValue('--fs-sig-unit')).toBe('10');
    expect(document.documentElement.style.getPropertyValue('--fs-sig-proto')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--evil-var')).toBe('');

    // Updating baseAngle clears stale inline pointer var immediately.
    bridge.sync({
      enabled: true,
      interactive: true,
      paused: false,
      palette: DARK_PALETTE,
      scheme: 'dark',
      params: { baseAngle: 220, sweep: 56 },
      signals: {
        sunAngle: {
          kind: 'expr',
          expr: '$param.baseAngle + ($signal.pointer.x - 0.5) * $param.sweep',
          mod: 360,
          quantize: 4,
          unit: 'deg',
        },
      },
      reactiveVars: { '--fs-sig-sun': 'sunAngle' },
    });
    expect(document.documentElement.style.getPropertyValue('--fs-sig-sun')).toBe('');

    // Transitioning listener set (pointer -> clock) retains activeVarEntries and flushes immediately.
    bridge.sync({
      enabled: true,
      interactive: true,
      paused: false,
      palette: DARK_PALETTE,
      scheme: 'dark',
      params: {},
      signals: {
        sky: {
          kind: 'curve',
          from: 'dayPhase',
          output: 'color',
          stops: [{ at: 0, value: '#112233' }],
        },
      },
      reactiveVars: { '--fs-sig-sky': 'sky' },
    });
    expect(document.documentElement.style.getPropertyValue('--fs-sig-sky')).toBe('#112233');

    bridge.dispose();
    expect(document.documentElement.style.getPropertyValue('--fs-sig-sky')).toBe('');
  });
});

describe('Theme Engine: Declarative Materials, Layout Tokens & @fs-* Semantic CSS', () => {
  it('compiles all 8 built-in MATERIAL_PRESETS safely with glass blur <= 10px on leafCards only', () => {
    for (const presetId of Object.keys(MATERIAL_PRESETS)) {
      const css = compileMaterialCss(presetId, DARK_PALETTE, 'dark', xThemeMapping.surfaces, {
        saturation: 1.25,
        angle: 145,
        strength: 1,
        glow: 1,
        sheen: 1,
        light: 1,
        caustics: 1,
        rim: 1,
      });
      if (presetId === 'solid') {
        expect(css).toBe('');
      } else {
        expect(css.length).toBeGreaterThan(20);
      }
      if (presetId === 'glass') {
        expect(css).toContain('backdrop-filter: blur(');
      } else {
        expect(css).not.toContain('backdrop-filter');
      }
    }

    // Clamp excessive custom blur strictly to 10px and enforce inset-only feedHover.
    const customCss = compileMaterialCss(
      {
        glass: { strength: 0.5, blur: 40 },
        feedHover: {
          shadows: [{ x: 3, y: 0, blur: 10, color: 'accent' }],
        },
      },
      DARK_PALETTE,
      'dark',
      xThemeMapping.surfaces,
    );
    expect(customCss).toContain('blur(10px)');
    expect(customCss).toContain('box-shadow: inset 3px 0 10px #3b82f6 !important;');
  });

  it('compiles cross-site LayoutTokens and expands @fs-* semantic CSS targets', () => {
    const layoutCss = compileLayoutCss(
      {
        density: 'compact',
        cardRadius: 4,
        avatarShape: 'square',
        feedWidth: 560,
        headerStyle: 'accent',
        borderWidth: 1,
      },
      LIGHT_PALETTE,
      facebookThemeMapping.surfaces,
    );
    expect(layoutCss).toContain('--fs-layout-pad: 8px;');
    expect(layoutCss).toContain('border-radius: 4px !important;');
    expect(layoutCss).toContain('max-width: 560px !important;');
    expect(layoutCss).toContain('background-color: #b45309 !important;');

    const expanded = expandSemanticCss(
      '@fs-feed-card { border-radius: 4px; } @fs-header:hover { box-shadow: none; content: "@fs-header"; /* @fs-card */ }',
      facebookThemeMapping,
    );
    expect(expanded).toContain('[data-pagelet^="FeedUnit_"]');
    expect(expanded).toContain(':is(header[role="banner"], [role="banner"]):hover');
    expect(expanded).toContain('content: "@fs-header"');
    expect(expanded).toContain('/* @fs-card */');

    // Integration: compileHostThemeCss emits layout rules and expands @fs-* custom CSS.
    const hostCss = compileHostThemeCss(
      {
        palette: DARK_PALETTE,
        layout: { cardRadius: 6, feedWidth: 600 },
        customCss: '@fs-feed-card { outline: 1px solid red; }',
      },
      facebookThemeMapping,
    );
    expect(hostCss).toContain('border-radius: 6px !important;');
    expect(hostCss).toContain('max-width: 600px !important;');
    expect(hostCss).toContain('[data-pagelet^="FeedUnit_"]');
    expect(hostCss).not.toContain('@fs-feed-card');

    // ThemeController recompiles host CSS when `theme.layout` changes.
    const env = createDomEnvironment({ doc: document });
    const ctrl = createThemeController(env, facebookThemeMapping, vi.fn());
    ctrl.apply({
      palette: DARK_PALETTE,
      layout: { cardRadius: 4 },
    });
    expect(ctrl.compiledHostCss?.()).toContain('border-radius: 4px !important;');
    ctrl.apply({
      palette: DARK_PALETTE,
      layout: { cardRadius: 16 },
    });
    expect(ctrl.compiledHostCss?.()).toContain('border-radius: 16px !important;');
    ctrl.dispose();
    env.dispose();
  });
});

describe('Theme Engine: Declarative WAAPI Interaction Emitters', () => {
  it('pre-compiles all 8 EMITTER_PRESETS and spawns isolated ShadowRoot particles', () => {
    for (const presetId of Object.keys(EMITTER_PRESETS)) {
      const particles = compileEmitterGroups(EMITTER_PRESETS[presetId]?.click, {
        palette: DARK_PALETTE,
        scheme: 'dark',
        params: { scale: 1, count: 8, style: 'both', glyphs: '' },
        signals: {},
      });
      if (presetId === 'none') {
        expect(particles.length).toBe(0);
      } else {
        expect(particles.length).toBeGreaterThan(0);
      }
    }

    const onBurst = vi.fn();
    const ctrl = mountInteractionEmitters(document, onBurst);
    ctrl.sync({
      spec: 'petals',
      palette: DARK_PALETTE,
      scheme: 'dark',
      params: { scale: 1, style: 'both' },
      interactive: true,
      alwaysCascade: true,
    });
    ctrl.triggerAt(120, 240);
    const host = document.querySelector(`[${OWN_ATTR}="${CLICK_FX_OWN_VALUE}"]`);
    expect(host).not.toBeNull();
    expect(host?.shadowRoot?.childElementCount).toBeGreaterThan(0);
    ctrl.dispose();
    expect(document.querySelector(`[${OWN_ATTR}="${CLICK_FX_OWN_VALUE}"]`)).toBeNull();
  });

  it('clamps origin offsets and re-randomizes randomized click emitters on every burst', () => {
    const shifted = compileEmitterGroups(
      [
        {
          shape: 'orb',
          layout: 'center',
          motion: 'expand',
          count: 1,
          size: 16,
          offsetX: 999,
          offsetY: -999,
          duration: 300,
          colors: ['accent'],
        },
      ],
      { palette: DARK_PALETTE, scheme: 'dark', params: {}, signals: {} },
    );
    expect(shifted[0]?.dx).toBe(80);
    expect(shifted[0]?.dy).toBe(-80);

    const ctrl = mountInteractionEmitters(document);
    ctrl.sync({
      spec: 'snowflakes',
      palette: DARK_PALETTE,
      scheme: 'dark',
      params: { scale: 1, style: 'flakes' },
      interactive: true,
    });
    const snapshot = (): string => {
      const root = document.querySelector(`[${OWN_ATTR}="${CLICK_FX_OWN_VALUE}"]`)?.shadowRoot;
      const children = Array.from(root?.children ?? []) as HTMLElement[];
      const sig = children
        .map((el) => `${el.style.left},${el.style.top},${el.style.width}`)
        .join('|');
      for (const child of children) {
        child.remove();
      }
      return sig;
    };

    ctrl.triggerAt(200, 200);
    const first = snapshot();
    ctrl.triggerAt(200, 200);
    const second = snapshot();
    expect(first.length).toBeGreaterThan(0);
    expect(second).not.toBe(first);
    ctrl.dispose();
  });

  it('unmounts the click-FX overlay host once its last particle finishes', () => {
    vi.useFakeTimers();
    const ctrl = mountInteractionEmitters(document);
    try {
      ctrl.sync({
        spec: 'ripple',
        palette: DARK_PALETTE,
        scheme: 'dark',
        params: { scale: 1 },
        interactive: true,
      });
      ctrl.triggerAt(150, 150);
      expect(document.querySelector(`[${OWN_ATTR}="${CLICK_FX_OWN_VALUE}"]`)).not.toBeNull();

      vi.advanceTimersByTime(400);
      expect(document.querySelector(`[${OWN_ATTR}="${CLICK_FX_OWN_VALUE}"]`)).toBeNull();
    } finally {
      ctrl.dispose();
      vi.useRealTimers();
    }
  });
});

describe('Theme Engine: Procedural Resource Baker & Multi-Pass WebGL 2 Runner', () => {
  function mockCanvas2d(): () => void {
    const orig = HTMLCanvasElement.prototype.getContext;
    const stub2d = {
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: vi.fn(),
      fillRect: vi.fn(),
      clearRect: vi.fn(),
      fillText: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      setTransform: vi.fn(),
      drawImage: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
      createPattern: () => ({}),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((kind: string) => {
      if (kind === '2d') {
        return stub2d as unknown as CanvasRenderingContext2D;
      }
      return null;
    });
    return () => {
      HTMLCanvasElement.prototype.getContext = orig;
    };
  }

  it('bakes noise-atlas, glyph-atlas, pattern-tile, and vector-atlas resources cleanly', () => {
    const restore = mockCanvas2d();
    try {
      const ctx = { palette: DARK_PALETTE, scheme: 'dark' as const, params: {}, signals: {} };
      const set = bakeResourceSet(
        document,
        {
          noise: {
            kind: 'noise-atlas',
            size: 128,
            channels: {
              r: { kind: 'fbm', scale: 4, octaves: 2 },
              g: { kind: 'voronoi', scale: 6 },
              b: { kind: 'worley', scale: 6 },
            },
          },
          glyphs: { kind: 'glyph-atlas', charset: '01λΞ', cellSize: 24 },
          dots: { kind: 'pattern-tile', style: 'dots', size: 16, color: 'accent' },
          botanical: {
            kind: 'vector-atlas',
            size: 256,
            ops: [
              {
                op: 'frond',
                channel: 'r',
                x: 0.1,
                y: 0.1,
                angle: 0.6,
                length: 0.5,
                leaflets: 10,
                leafletLength: 0.12,
              },
              { op: 'branch', channel: 'b', x: 0.8, y: 0.8, angle: -1.5, length: 0.2, depth: 3 },
              {
                op: 'scatter',
                channel: 'g',
                shape: 'shell',
                count: 8,
                sizeMin: 0.01,
                sizeMax: 0.03,
              },
            ],
          },
        },
        ctx,
      );
      expect(set.size).toBe(4);
      expect(set.get('noise')?.wrap).toBe('repeat');
      expect(set.get('botanical')?.wrap).toBe('clamp');
      expect(
        bakeResource(
          document,
          'single',
          { kind: 'pattern-tile', style: 'hex', size: 24, color: 'accent' },
          ctx,
        ),
      ).not.toBeNull();
      releaseResourceSet(set);
      expect(set.get('noise')?.canvas.width).toBe(0);
    } finally {
      restore();
    }
  });

  it('prefers WebGL 2, allocates RGBA16F ping-pong FBOs, and compiles multi-pass shaders', () => {
    const calls: string[] = [];
    const gl2Stub = {
      RGBA16F: 0x88_1a,
      HALF_FLOAT: 0x14_0b,
      RGBA: 0x19_08,
      UNSIGNED_BYTE: 0x14_01,
      TEXTURE_2D: 0x0d_e1,
      TEXTURE0: 0x84_c0,
      TEXTURE_WRAP_S: 0x28_02,
      TEXTURE_WRAP_T: 0x28_03,
      TEXTURE_MIN_FILTER: 0x28_01,
      TEXTURE_MAG_FILTER: 0x28_00,
      CLAMP_TO_EDGE: 0x81_2f,
      REPEAT: 0x29_01,
      LINEAR: 0x26_01,
      NEAREST: 0x26_00,
      UNPACK_FLIP_Y_WEBGL: 0x92_40,
      ARRAY_BUFFER: 0x88_92,
      STATIC_DRAW: 0x88_e4,
      FLOAT: 0x14_06,
      TRIANGLES: 0x00_04,
      VERTEX_SHADER: 0x8b_31,
      FRAGMENT_SHADER: 0x8b_30,
      COMPILE_STATUS: 0x8b_81,
      LINK_STATUS: 0x8b_82,
      FRAMEBUFFER: 0x8d_40,
      COLOR_ATTACHMENT0: 0x8c_e0,
      FRAMEBUFFER_COMPLETE: 0x8c_d5,
      getExtension: (name: string) => (name === 'EXT_color_buffer_float' ? {} : null),
      createBuffer: () => ({}),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      createShader: () => ({}),
      shaderSource: (_s: unknown, src: string) => calls.push(src.slice(0, 15)),
      compileShader: vi.fn(),
      getShaderParameter: () => true,
      deleteShader: vi.fn(),
      createProgram: () => ({}),
      attachShader: vi.fn(),
      detachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: () => true,
      deleteProgram: vi.fn(),
      getUniformLocation: (_p: unknown, name: string) => ({ name }),
      getAttribLocation: () => 0,
      createTexture: () => ({}),
      bindTexture: vi.fn(),
      pixelStorei: vi.fn(),
      texImage2D: (...args: unknown[]) => calls.push(`texImage2D:${String(args[2])}`),
      texParameteri: vi.fn(),
      deleteTexture: vi.fn(),
      createFramebuffer: () => ({}),
      bindFramebuffer: vi.fn(),
      framebufferTexture2D: vi.fn(),
      checkFramebufferStatus: () => 0x8c_d5,
      deleteFramebuffer: vi.fn(),
      viewport: vi.fn(),
      useProgram: vi.fn(),
      activeTexture: vi.fn(),
      uniform1f: vi.fn(),
      uniform1i: vi.fn(),
      uniform2f: vi.fn(),
      uniform3f: vi.fn(),
      uniform4f: vi.fn(),
      uniform4fv: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      drawArrays: () => calls.push('drawArrays'),
      isContextLost: () => false,
    };

    const canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getContext').mockImplementation((kind: string) =>
      kind === 'webgl2' ? (gl2Stub as unknown as WebGL2RenderingContext) : null,
    );

    const factory = createMultiPassWebglFactory({
      buffers: [
        {
          id: 'sim',
          pingPong: true,
          scale: 0.25,
          fragment:
            'void mainImage(out vec4 c, in vec2 p) { c = texture2D(u_prev, p / u_resolution); }',
        },
      ],
      shader: {
        kind: 'shader',
        textures: { sim: 'sim' },
        fragment:
          'void mainImage(out vec4 c, in vec2 p) { c = texture2D(u_sim, p / u_resolution); }',
      },
      params: [],
      signals: {},
      resources: new Map(),
      getParams: () => ({}),
    });

    const scene = factory(canvas, { fallback: vi.fn() });
    expect(scene).not.toBeNull();
    expect(calls.some((c) => c.startsWith('#version 300 es'))).toBe(true);

    scene?.render({
      ctx: {
        doc: document,
        container: document.createElement('div'),
        palette: DARK_PALETTE,
        hostScheme: 'dark',
        effects: DEFAULT_THEME_EFFECTS,
      },
      palette: {
        scheme: 'dark',
        native: false,
        hasSecondary: true,
        key: 'dark-test',
        background: [11, 15, 23],
        surface: [19, 25, 38],
        text: [230, 237, 247],
        border: [37, 49, 71],
        accent: [59, 130, 246],
        alt: [168, 85, 247],
        danger: [248, 113, 113],
      },
      view: { cssWidth: 800, cssHeight: 600, pixelRatio: 1, width: 800, height: 600 },
      pointer: { x: 400, y: 300, nx: 0.5, ny: 0.5, vx: 0, vy: 0, presence: 0 },
      click: { x: 0.5, y: 0.5, age: 999, count: 0 },
      clicks: [],
      scroll: { y: 0, velocity: 0 },
      keys: { count: 0, age: 999 },
      frameIndex: 0,
      time: 1,
      dt: 0.04,
      still: false,
      settled: true,
    });

    // Two RGBA16F ping-pong textures allocated and two fullscreen passes drawn (buffer + main).
    expect(calls.filter((c) => c === `texImage2D:${0x88_1a}`).length).toBe(2);
    expect(calls.filter((c) => c === 'drawArrays').length).toBe(2);
    scene?.dispose?.();
  });
});

describe('Theme Engine: Coalesced Backdrop Graph & Full Flagship ThemeSpec Compilation', () => {
  it('plans 0-canvas static CSS batches and coalesces contiguous 2D layers', () => {
    const staticPlan = planBackdropGraph({
      layers: [
        {
          kind: 'gradient',
          style: 'spots',
          spots: [{ color: 'accent', alpha: 0.14, x: 20, y: 0 }],
        },
      ],
    });
    expect(staticPlan.isStaticOnly).toBe(true);
    expect(staticPlan.batches).toHaveLength(1);
    expect(staticPlan.batches[0]?.kind).toBe('css');

    const css = compileStaticGradientCss(
      staticPlan.batches[0]?.kind === 'css' ? staticPlan.batches[0].layers : [],
      { palette: DARK_PALETTE, scheme: 'dark', params: {}, signals: {} },
    );
    expect(css).toContain('radial-gradient(ellipse 60% 42% at 20% 0%');

    const container = document.createElement('div');
    const ctx: BackdropContext = {
      doc: document,
      container,
      palette: DARK_PALETTE,
      hostScheme: 'dark',
      effects: DEFAULT_THEME_EFFECTS,
    };
    const mounted = mountBackdropGraph(ctx, {
      spec: {
        layers: [
          {
            kind: 'gradient',
            style: 'linear',
            colors: ['background', 'surface'],
          },
        ],
      },
      params: [],
      paramValues: {},
      signals: {},
      resources: {},
    });
    expect(container.querySelectorAll('canvas')).toHaveLength(0);
    expect(container.querySelectorAll('[data-fs-renderer="css"]')).toHaveLength(1);
    mounted.destroy();
  });

  it('compiles all 5 flagship archetypes (Classic FB, Matrix, Canopy, Lagoon, Event Horizon) cleanly', () => {
    const classicFb = defineTheme({
      format: THEME_SPEC_FORMAT,
      schemaVersion: THEME_SPEC_VERSION,
      id: 'classic-2014-fb',
      meta: { name: 'Classic 2014' },
      palette: {
        extends: 'warm-paper',
        accent: '#3b5998',
        background: '#e9ebee',
        surface: '#ffffff',
        text: '#1d2129',
      },
      layout: {
        density: 'compact',
        cardRadius: 3,
        avatarShape: 'square',
        feedWidth: 540,
        headerStyle: 'accent',
      },
      css: {
        global: '@fs-feed-card { border-width: 1px; }',
        sites: { facebook: '[role="banner"] { height: 42px; }' },
      },
    });
    const rClassic = compileThemeSpec(classicFb);
    expect(rClassic.ok).toBe(true);
    expect(rClassic.compiled?.capabilities.trust).toBe('css');
    expect(rClassic.compiled?.capabilities.hasLayout).toBe(true);
    expect(rClassic.compiled?.capabilities.hasSiteCss).toBe(true);

    const matrix = defineTheme({
      format: THEME_SPEC_FORMAT,
      schemaVersion: THEME_SPEC_VERSION,
      id: 'phosphor-rain',
      meta: { name: 'Phosphor Rain' },
      palette: 'midnight-slate',
      typography: { preset: 'mono' },
      params: [
        {
          key: 'density',
          kind: 'number',
          label: 'Density',
          min: 0.15,
          max: 0.9,
          step: 0.05,
          defaultValue: 0.45,
        },
      ],
      backdrop: {
        layers: [
          {
            kind: 'glyph-rain',
            charset: 'matrix',
            density: '$param.density',
            trailColor: '#1fdf64',
            headColor: '#e4ffe9',
          },
        ],
      },
      material: 'glass',
      interactions: 'matrix-burst',
    });
    const rMatrix = compileThemeSpec(matrix);
    expect(rMatrix.ok).toBe(true);
    expect(rMatrix.compiled?.capabilities.trust).toBe('data-only');

    const eventHorizon = defineTheme({
      format: THEME_SPEC_FORMAT,
      schemaVersion: THEME_SPEC_VERSION,
      id: 'event-horizon-v2',
      meta: { name: 'Event Horizon' },
      palette: 'midnight-slate',
      params: [
        {
          key: 'lensing',
          kind: 'number',
          label: 'Lensing',
          min: 0.2,
          max: 2,
          step: 0.1,
          defaultValue: 1,
        },
        {
          key: 'baseAngle',
          kind: 'number',
          label: 'Light angle',
          min: 0,
          max: 360,
          step: 4,
          defaultValue: 132,
        },
        {
          key: 'sweep',
          kind: 'number',
          label: 'Sweep',
          min: 0,
          max: 120,
          step: 4,
          defaultValue: 56,
        },
      ],
      resources: {
        noise: {
          kind: 'noise-atlas',
          size: 256,
          channels: { r: { kind: 'fbm' }, g: { kind: 'voronoi' } },
        },
      },
      backdrop: {
        buffers: [
          {
            id: 'trail',
            pingPong: true,
            scale: 0.35,
            fragment:
              'void mainImage(out vec4 c, in vec2 p) { c = texture2D(u_prev, p / u_resolution) * 0.95; }',
          },
        ],
        layers: [
          {
            kind: 'shader',
            textures: { noise: 'noise', trail: 'trail' },
            fragment:
              'void mainImage(out vec4 c, in vec2 p) { c = vec4(u_accent * u_lensing, 1.0); }',
            fallback: [
              { kind: 'gradient', style: 'radial', colors: ['accent', 'background'] },
              {
                kind: 'particles',
                shape: 'star',
                count: 60,
                sizeMin: 1,
                sizeMax: 2.5,
                speed: 0.4,
                angle: 90,
                spread: 180,
                color: 'text',
              },
            ],
          },
        ],
      },
      material: 'prism',
      interactions: 'supernova',
    });
    const json = serializeThemeSpec(eventHorizon);
    const parsed = parseThemeSpec(json);
    expect(parsed.ok).toBe(true);
    expect(parsed.compiled?.capabilities.trust).toBe('gpu');
    expect(parsed.compiled?.capabilities.usesWebgl).toBe(true);
    expect(parsed.compiled?.capabilities.usesMultiPass).toBe(true);
    expect(parsed.compiled?.capabilities.usesResources).toBe(true);
    expect(parsed.compiled?.capabilities.usesReactiveCss).toBe(true);
    expect(parsed.compiled?.signals.ptrAngle).toBeDefined();
    // Built-in material/interaction preset default params are merged cleanly.
    expect(parsed.compiled?.resolvedParams.baseAngle).toBe(132);
  });

  it('hardens untrusted inputs against CSS breakout, GLSL sandbox bypasses, DoS, and prototype keys', () => {
    // 1. Expression DoS & prototype pollution guards.
    const ctx = { palette: DARK_PALETTE, scheme: 'dark' as const, params: {}, signals: {} };
    expect(evaluateScalar(`${'('.repeat(2000)}1${')'.repeat(2000)}`, ctx, 42)).toBe(42);
    expect(evaluateScalar('$param.constructor + $signal.toString', ctx, 99)).toBe(0);
    expect(evaluateWhenGuard('toString', ctx)).toBe(false);

    // 2. GLSL ES 3.00 backslash bypass, loop-counter mutation, deep nesting, huge bounds.
    expect(validateGlslFragment('void main() { wh\\\nile (true) {} }', 300).ok).toBe(false);
    expect(
      validateGlslFragment('void main() { for (int i = 0; i < 4; i++) { i--; } }', 300).ok,
    ).toBe(false);
    expect(
      validateGlslFragment(
        'void main() { for (int i=0;i<2;i++) { for (int j=0;j<2;j++) { for (int k=0;k<2;k++) {} } } }',
        300,
      ).ok,
    ).toBe(false);
    expect(
      validateGlslFragment('void main() { for (int i = -2147483640; i < 0; i++) {} }', 300).ok,
    ).toBe(false);

    // 3. CSS breakout attempts in declarative material gradients & shadows.
    const hostileMaterialCss = compileMaterialCss(
      {
        cards: {
          gradients: [
            {
              kind: 'linear',
              angle: 'var(--x); } body { background: url(https://evil.example); } /*',
              stops: [{ color: 'accent', at: '0%); } body { color: red' }],
            },
            {
              kind: 'radial',
              shape: 'circle); } body { display:none',
              at: '0% 0%); } body { display:none',
              stops: [{ color: 'accent', at: '0%' }],
            },
          ],
          shadows: [{ x: Number.NaN, y: Number.POSITIVE_INFINITY, blur: 999, color: 'accent' }],
        },
      },
      DARK_PALETTE,
      'dark',
      xThemeMapping.surfaces,
    );
    expect(hostileMaterialCss).not.toContain('evil.example');
    expect(hostileMaterialCss).not.toContain('display:none');
    expect(hostileMaterialCss).not.toContain('NaN');
    expect(hostileMaterialCss).not.toContain('Infinity');

    // 4. Malformed JSON & GLSL preamble injection keys rejected cleanly without throwing.
    const badSpec = parseThemeSpec(
      JSON.stringify({
        format: THEME_SPEC_FORMAT,
        schemaVersion: THEME_SPEC_VERSION,
        id: 'hostile',
        meta: { name: 'Hostile' },
        palette: 'midnight-slate',
        params: [
          {
            key: 'x; void hack(){}//',
            kind: 'number',
            label: 'X',
            min: 0,
            max: 1,
            defaultValue: 0,
          },
        ],
        signals: {
          bad: { kind: 'expr', expr: '1', unit: 'deg;color:red' },
        },
        chrome: {
          ribbon: { enabled: true, stops: ['#112233', 'red); } body{display:none}'] },
        },
      }),
    );
    expect(badSpec.ok).toBe(false);
    expect(badSpec.diagnostics.some((d) => d.path.startsWith('params.'))).toBe(true);
    expect(badSpec.diagnostics.some((d) => d.path === 'signals.bad.unit')).toBe(true);

    // Malformed emitter groups do not throw.
    expect(
      compileEmitterGroups(
        [
          {
            shape: 'ring',
            layout: 'center',
            motion: 'expand',
            count: 1,
            size: 20,
            duration: Number.NaN,
            borderWidth: Number.POSITIVE_INFINITY,
            glow: Number.NaN,
            colors: null as unknown as string[],
          },
        ],
        ctx,
      ),
    ).toHaveLength(1);
  });

  it('supports WebGL 1 fallback, ES 3.00 rejection, shader error reporting, context loss, and glyph-rain/2D fallbacks', () => {
    const errors: Array<{ readonly message: string; readonly line?: number }> = [];
    const loseContext = vi.fn();
    const makeGl1Stub = (compileOk: boolean) => ({
      RGBA: 0x19_08,
      UNSIGNED_BYTE: 0x14_01,
      TEXTURE_2D: 0x0d_e1,
      TEXTURE0: 0x84_c0,
      TEXTURE_WRAP_S: 0x28_02,
      TEXTURE_WRAP_T: 0x28_03,
      TEXTURE_MIN_FILTER: 0x28_01,
      TEXTURE_MAG_FILTER: 0x28_00,
      CLAMP_TO_EDGE: 0x81_2f,
      REPEAT: 0x29_01,
      LINEAR: 0x26_01,
      NEAREST: 0x26_00,
      UNPACK_FLIP_Y_WEBGL: 0x92_40,
      ARRAY_BUFFER: 0x88_92,
      STATIC_DRAW: 0x88_e4,
      FLOAT: 0x14_06,
      TRIANGLES: 0x00_04,
      VERTEX_SHADER: 0x8b_31,
      FRAGMENT_SHADER: 0x8b_30,
      COMPILE_STATUS: 0x8b_81,
      LINK_STATUS: 0x8b_82,
      FRAMEBUFFER: 0x8d_40,
      COLOR_ATTACHMENT0: 0x8c_e0,
      FRAMEBUFFER_COMPLETE: 0x8c_d5,
      getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext } : null),
      createBuffer: () => ({}),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      createShader: () => ({}),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: () => compileOk,
      getShaderInfoLog: () => 'ERROR: 0:120: undeclared identifier',
      deleteShader: vi.fn(),
      createProgram: () => ({}),
      attachShader: vi.fn(),
      detachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: () => true,
      deleteProgram: vi.fn(),
      getUniformLocation: () => ({}),
      getAttribLocation: () => 0,
      createTexture: () => ({}),
      bindTexture: vi.fn(),
      pixelStorei: vi.fn(),
      texImage2D: vi.fn(),
      texParameteri: vi.fn(),
      deleteTexture: vi.fn(),
      createFramebuffer: () => ({}),
      bindFramebuffer: vi.fn(),
      framebufferTexture2D: vi.fn(),
      checkFramebufferStatus: () => 0x8c_d5,
      deleteFramebuffer: vi.fn(),
      viewport: vi.fn(),
      useProgram: vi.fn(),
      activeTexture: vi.fn(),
      uniform1f: vi.fn(),
      uniform1i: vi.fn(),
      uniform2f: vi.fn(),
      uniform3f: vi.fn(),
      uniform4f: vi.fn(),
      uniform4fv: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      drawArrays: vi.fn(),
      isContextLost: () => false,
    });

    // 1. WebGL 1 fallback works for ES 1.00 shaders & triggers hooks.fallback on webglcontextlost.
    const canvas1 = document.createElement('canvas');
    vi.spyOn(canvas1, 'getContext').mockImplementation((kind: string) =>
      kind === 'webgl' ? (makeGl1Stub(true) as unknown as WebGLRenderingContext) : null,
    );
    const fallbackSpy = vi.fn();
    const gl1Factory = createMultiPassWebglFactory({
      buffers: [],
      shader: {
        kind: 'shader',
        fragment: 'void mainImage(out vec4 c, in vec2 p) { c = vec4(1.0); }',
      },
      params: [],
      signals: {},
      resources: new Map(),
      getParams: () => ({}),
    });
    const scene1 = gl1Factory(canvas1, { fallback: fallbackSpy });
    expect(scene1).not.toBeNull();
    canvas1.dispatchEvent(new Event('webglcontextlost'));
    expect(fallbackSpy).toHaveBeenCalledWith({ recoverable: true });
    scene1?.dispose?.();

    // 2. ES 3.00 shader rejected on WebGL 1 context with onError + context release.
    const canvas2 = document.createElement('canvas');
    vi.spyOn(canvas2, 'getContext').mockImplementation((kind: string) =>
      kind === 'webgl' ? (makeGl1Stub(true) as unknown as WebGLRenderingContext) : null,
    );
    const es3Factory = createMultiPassWebglFactory({
      buffers: [],
      shader: {
        kind: 'shader',
        glslVersion: 300,
        fragment: 'void mainImage(out vec4 c, in vec2 p) { c = vec4(1.0); }',
      },
      params: [],
      signals: {},
      resources: new Map(),
      getParams: () => ({}),
      onError: (e) => errors.push(e),
    });
    expect(es3Factory(canvas2, { fallback: vi.fn() })).toBeNull();
    expect(errors.some((e) => e.message.includes('WebGL 2'))).toBe(true);
    expect(loseContext).toHaveBeenCalled();

    // 3. Shader compile failure reports rewritten error and returns null.
    const canvas3 = document.createElement('canvas');
    vi.spyOn(canvas3, 'getContext').mockImplementation((kind: string) =>
      kind === 'webgl' ? (makeGl1Stub(false) as unknown as WebGLRenderingContext) : null,
    );
    const badCompileErrors: Array<{ readonly message: string; readonly line?: number }> = [];
    const badFactory = createMultiPassWebglFactory({
      buffers: [],
      shader: {
        kind: 'shader',
        fragment: 'void mainImage(out vec4 c, in vec2 p) { c = vec4(1.0); }',
      },
      params: [],
      signals: {},
      resources: new Map(),
      getParams: () => ({}),
      onError: (e) => badCompileErrors.push(e),
    });
    expect(badFactory(canvas3, { fallback: vi.fn() })).toBeNull();
    expect(badCompileErrors.length).toBeGreaterThan(0);

    // 4. Static gradient painter's order is reversed for CSS background-image stacking.
    const stackedCss = compileStaticGradientCss(
      [
        { kind: 'gradient', style: 'linear', colors: ['#111111', '#222222'] },
        { kind: 'gradient', style: 'radial', colors: ['#333333', '#444444'] },
      ],
      { palette: DARK_PALETTE, scheme: 'dark', params: {}, signals: {} },
    );
    expect(stackedCss.indexOf('radial-gradient')).toBeLessThan(
      stackedCss.indexOf('linear-gradient'),
    );

    // 5. mountBackdropGraph steps down shader.fallback -> Canvas 2D when WebGL is unavailable,
    //    and initializes glyph-rain + particles with string count expressions cleanly.
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const drawImageSpy = vi.fn();
    const fillRectSpy = vi.fn();
    const stub2d = {
      canvas: { width: 256, height: 256 },
      globalAlpha: 1,
      fillRect: fillRectSpy,
      clearRect: vi.fn(),
      fillText: vi.fn(),
      measureText: () => ({ width: 10 }),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      setTransform: vi.fn(),
      drawImage: drawImageSpy,
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
      createPattern: () => ({}),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((kind: string) =>
      kind === '2d' ? (stub2d as unknown as CanvasRenderingContext2D) : null,
    );
    try {
      const container = document.createElement('div');
      const mounted = mountBackdropGraph(
        {
          doc: document,
          container,
          palette: DARK_PALETTE,
          hostScheme: 'dark',
          effects: DEFAULT_THEME_EFFECTS,
        },
        {
          spec: {
            fps: 0,
            layers: [
              {
                kind: 'shader',
                fragment: 'void mainImage(out vec4 c, in vec2 p) { c = vec4(1.0); }',
                fallback: [
                  {
                    kind: 'gradient',
                    style: 'spots',
                    drift: 0.2,
                    spots: [{ color: 'accent', alpha: 0.2, x: 50, y: 50 }],
                  },
                  {
                    kind: 'particles',
                    shape: 'circle',
                    count: '10 * $param.mul',
                    sizeMin: 1,
                    sizeMax: 3,
                    speed: 0.5,
                    angle: 90,
                    spread: 30,
                    color: 'accent',
                    clickBurst: true,
                  },
                  {
                    kind: 'glyph-rain',
                    charset: 'matrix',
                    density: 0.5,
                  },
                ],
              },
            ],
          },
          params: [],
          paramValues: { mul: 2 },
          signals: {},
          resources: {},
        },
      );
      expect(container.querySelectorAll('canvas')).toHaveLength(1);
      expect(fillRectSpy).toHaveBeenCalled();
      expect(drawImageSpy).toHaveBeenCalled();
      mounted.burst?.(0.5, 0.5);
      mounted.destroy();
      expect(container.childElementCount).toBe(0);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });
});

describe('Theme Engine: Milestone 2 Catalog, v2 Document Bridge, Layout Tokens & End-to-End Runtime', () => {
  it('compiles every built-in preset, Studio Vibe, and Workbench template with zero errors', () => {
    expect(BUILTIN_THEME_SPECS.length).toBeGreaterThanOrEqual(8);
    expect(LIVE_THEME_SPECS.length).toBeGreaterThanOrEqual(5);
    expect(WORKBENCH_TEMPLATES.length).toBeGreaterThanOrEqual(3);

    for (const spec of [
      ...BUILTIN_THEME_SPECS,
      ...LIVE_THEME_SPECS,
      ...WORKBENCH_TEMPLATES.map((t) => t.spec),
    ]) {
      const result = compileThemeSpec(spec);
      expect(result.ok, `Expected ${spec.id} to compile cleanly`).toBe(true);
      expect(result.compiled?.capabilities.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    }
  });

  it('round-trips ThemeDocumentV1 -> ThemeSpec v2 -> parseThemeDocument and updates layout tokens cleanly', () => {
    let doc = applyThemePreset(DEFAULT_THEME_DOCUMENT, 'midnight-slate');
    doc = updateThemeLayout(doc, {
      density: 'compact',
      cardRadius: 4,
      avatarShape: 'square',
      feedWidth: 560,
      headerStyle: 'accent',
      borderWidth: 2,
    });
    expect(doc.layout).toEqual({
      density: 'compact',
      cardRadius: 4,
      avatarShape: 'square',
      feedWidth: 560,
      headerStyle: 'accent',
      borderWidth: 2,
    });

    const clearedDensity = updateThemeLayout(doc, { density: null });
    expect(clearedDensity.layout?.density).toBeUndefined();
    expect(clearedDensity.layout?.cardRadius).toBe(4);
    expect(updateThemeLayout(doc, null).layout).toBeUndefined();

    const spec = themeDocumentToSpec(doc);
    expect(spec.schemaVersion).toBe(THEME_SPEC_VERSION);
    expect(spec.layout).toEqual(doc.layout);

    const parsed = parseThemeDocument(serializeThemeSpec(spec));
    expect(parsed.ok).toBe(true);
    expect(parsed.document?.layout).toEqual(doc.layout);
    expect(parsed.document?.engineSpec?.id).toBe(spec.id);
  });

  it('parses v2 ThemeSpec with WebGL 2 shader + scoped CSS and enforces trust opt-in stripping in applyThemeDocument', () => {
    const plasmaTemplate = WORKBENCH_TEMPLATES.find((t) => t.id === 'plasma-vortex')!;
    const specWithCss = defineTheme({
      ...plasmaTemplate.spec,
      css: { global: '@fs-feed-card { letter-spacing: 0.01em; }' },
    });

    const parsed = parseThemeDocument(serializeThemeSpec(specWithCss));
    expect(parsed.ok).toBe(true);
    expect(parsed.hadCustomCss).toBe(true);
    expect(parsed.hadCustomShader).toBe(true);
    expect(parsed.capabilities?.hasCustomCss).toBe(true);
    expect(parsed.capabilities?.hasCustomShader).toBe(true);

    // Stripping both custom CSS and GPU shader removes them from the embedded v2 engineSpec.
    const stripped = applyThemeDocument(parsed.document!, {
      includeCustomCss: false,
      includeCustomShader: false,
    });
    expect(stripped.customCss).toBeUndefined();
    expect(stripped.engineSpec?.css).toBeUndefined();
    const strippedBackdrop = stripped.engineSpec?.backdrop;
    if (strippedBackdrop && typeof strippedBackdrop !== 'string') {
      expect(strippedBackdrop.buffers).toBeUndefined();
      expect((strippedBackdrop.layers ?? []).some((l) => l.kind === 'shader')).toBe(false);
    }

    // Opting in keeps both v2 CSS and GPU shader layers intact.
    const kept = applyThemeDocument(parsed.document!, {
      includeCustomCss: true,
      includeCustomShader: true,
    });
    expect(kept.engineSpec?.css?.global).toContain('@fs-feed-card');
    const keptBackdrop = kept.engineSpec?.backdrop;
    expect(keptBackdrop && typeof keptBackdrop !== 'string').toBe(true);
    if (keptBackdrop && typeof keptBackdrop !== 'string') {
      expect((keptBackdrop.layers ?? []).some((l) => l.kind === 'shader')).toBe(true);
    }
  });

  it('applies a v2 ThemeSpec end-to-end through createThemeController (layout, material, backdrop, emitters) and cleans up on dispose', () => {
    const starlight = WORKBENCH_TEMPLATES.find((t) => t.id === 'starlight-rain')!;
    const specWithLayout = defineTheme({
      ...starlight.spec,
      layout: { density: 'compact', cardRadius: 6 },
    });
    const parsed = parseThemeDocument(serializeThemeSpec(specWithLayout));
    expect(parsed.ok).toBe(true);

    const resolved = resolveTheme(parsed.document!);
    expect(resolved?.engineTheme).toBeDefined();

    const env = createDomEnvironment();
    const controller = createThemeController(env, facebookThemeMapping, vi.fn());
    try {
      controller.apply(resolved);
      const styleText = document.querySelector('#feed_sanity_user_theme')?.textContent ?? '';
      expect(styleText).toContain('--web-wash: #0b0f17');
      expect(styleText).toContain('--fs-layout-pad: 8px;');
      expect(styleText).toContain('border-radius: 6px !important;');
      expect(styleText).toContain('backdrop-filter:');

      // Backdrop host is mounted at z-index -1 and tears down cleanly on apply(null).
      const backdropHost = document.querySelector(`[${OWN_ATTR}="theme-backdrop"]`);
      expect(backdropHost).not.toBeNull();

      controller.apply(null);
      expect(document.querySelector('#feed_sanity_user_theme')).toBeNull();
      expect(document.querySelector(`[${OWN_ATTR}="theme-backdrop"]`)).toBeNull();
    } finally {
      controller.dispose();
      env.dispose();
    }
  });

  it('hardens GLSL braceless loop bypasses, malformed v2 sub-objects, stripped CSS persistence, per-site CSS, and effects/layout coexistence', () => {
    // 1. Braceless compound for-loop body trying to hide counter mutation or deep nesting is rejected.
    const bracelessBypass = validateGlslFragment(
      `void mainImage(out vec4 c, in vec2 p) {
        for (int i = 0; i < 10; i++)
          if (i >= 0) { float a = 1.0; i = 0; }
        c = vec4(1.0);
      }`,
      300,
    );
    expect(bracelessBypass.ok).toBe(false);

    // 2. Malformed params / resources / signals / backdrop arrays never throw uncaught TypeErrors.
    const badParams = parseThemeSpec({
      format: THEME_SPEC_FORMAT,
      schemaVersion: THEME_SPEC_VERSION,
      id: 'bad-params',
      meta: { name: 'Bad Params' },
      palette: 'midnight-slate',
      params: [{ key: 'mode', kind: 'enum', label: 'Mode', defaultValue: 'a' }],
      paramValues: { mode: 'a' },
    });
    expect(badParams.ok).toBe(false);

    const badResources = parseThemeSpec({
      format: THEME_SPEC_FORMAT,
      schemaVersion: THEME_SPEC_VERSION,
      id: 'bad-res',
      meta: { name: 'Bad Res' },
      palette: 'midnight-slate',
      resources: { broken: null },
    });
    expect(badResources.ok).toBe(false);

    const badSignals = parseThemeSpec({
      format: THEME_SPEC_FORMAT,
      schemaVersion: THEME_SPEC_VERSION,
      id: 'bad-sig',
      meta: { name: 'Bad Sig' },
      palette: 'midnight-slate',
      signals: { s: { kind: 'curve', from: 'dayPhase', output: 'number', stops: [null] } },
    });
    expect(badSignals.ok).toBe(false);

    const noneBackdrop = parseThemeSpec({
      format: THEME_SPEC_FORMAT,
      schemaVersion: THEME_SPEC_VERSION,
      id: 'none-bd',
      meta: { name: 'None Backdrop' },
      palette: 'midnight-slate',
      backdrop: 'none',
    });
    expect(noneBackdrop.ok).toBe(true);
    expect(noneBackdrop.compiled?.capabilities.hasBackdrop).toBe(false);

    // 3. Stripped @import/url() directives are removed from compiled.spec and reported as warnings,
    //    and per-site css.sites compiles ONLY for the matching site.
    const siteCssParsed = parseThemeDocument({
      format: THEME_SPEC_FORMAT,
      schemaVersion: THEME_SPEC_VERSION,
      id: 'site-css-theme',
      meta: { name: 'Site Scoped' },
      palette: 'midnight-slate',
      css: {
        sites: {
          facebook: '@import url("https://evil.example/x.css"); [role="banner"] { opacity: 0.9; }',
        },
      },
    });
    expect(siteCssParsed.ok).toBe(true);
    expect(siteCssParsed.hadCustomCss).toBe(true);
    expect(siteCssParsed.strippedCssRules).toBeGreaterThan(0);
    expect(siteCssParsed.warnings.some((w) => /Stripped/.test(w))).toBe(true);
    expect(siteCssParsed.document?.engineSpec?.css?.sites?.facebook).not.toContain('@import');

    const siteResolved = resolveTheme(siteCssParsed.document!);
    expect(compileHostThemeCss(siteResolved!, facebookThemeMapping)).toContain('opacity: 0.9');
    expect(compileHostThemeCss(siteResolved!, xThemeMapping)).not.toContain('opacity: 0.9');

    // 4. Coexistence: adding a v1 Click FX keeps v2 backdrop reveal + material,
    //    and resetting layout on a v2 ThemeSpec clears engineSpec.layout cleanly (no resurrection).
    const starlight = WORKBENCH_TEMPLATES.find((t) => t.id === 'starlight-rain')!;
    const v2WithLayout = parseThemeDocument(
      serializeThemeSpec(
        defineTheme({
          ...starlight.spec,
          layout: { density: 'compact', cardRadius: 6 },
        }),
      ),
    ).document!;
    const withClick = updateThemeEffects(v2WithLayout, { click: 'ripple' });
    const withClickCss = compileHostThemeCss(resolveTheme(withClick)!, facebookThemeMapping);
    expect(withClickCss).toContain('@layer fs-reveal');
    expect(withClickCss).toContain('backdrop-filter:');

    const resetLayoutDoc = updateThemeLayout(v2WithLayout, null);
    expect(resetLayoutDoc.layout).toBeUndefined();
    expect(resetLayoutDoc.engineSpec?.layout).toBeUndefined();
    const resetLayoutCss = compileHostThemeCss(resolveTheme(resetLayoutDoc)!, facebookThemeMapping);
    expect(resetLayoutCss).not.toContain('--fs-layout-pad:');

    // 5. Light hostScheme is honored by compileLayoutCss when palette is null, and LIVE_THEME_SPECS
    //    preserves preset paramValues (e.g. phosphor-rain).
    const lightHeaderCss = compileLayoutCss(
      { headerStyle: 'solid' },
      null,
      facebookThemeMapping.surfaces,
      'light',
    );
    expect(lightHeaderCss).toContain('#ffffff');
    const phosphorSpec = LIVE_THEME_SPECS.find((s) => s.id === 'phosphor-rain')!;
    const phosphorCompiled = compileThemeSpec(phosphorSpec).compiled!;
    expect(phosphorCompiled.resolvedParams.intro).toBe('rain-in');
    expect(phosphorCompiled.resolvedParams.look).toBe('phosphor');
  });

  it('keeps backdropFingerprint stable across live v2 param edits (zero-recompile) and matches docs/schemas/fstheme.schema.json to types.ts', () => {
    const plasmaSpec = WORKBENCH_TEMPLATES.find((t) => t.id === 'plasma-vortex')!.spec;
    const baseDoc = parseThemeDocument(serializeThemeSpec(plasmaSpec)).document!;
    const tunedDoc = updateThemeEngineParams(baseDoc, { swirl: 2.1 });
    const baseCompiled = resolveTheme(baseDoc)?.engineTheme;
    const tunedCompiled = resolveTheme(tunedDoc)?.engineTheme;

    expect(baseCompiled).toBeDefined();
    expect(tunedCompiled).toBeDefined();
    expect(tunedCompiled?.resolvedParams.swirl).toBe(2.1);
    expect(tunedCompiled?.capabilities.backdropFingerprint).toBe(
      baseCompiled?.capabilities.backdropFingerprint,
    );

    // Changing backdrop structure MUST change the structural fingerprint.
    const alteredCompiled = compileThemeSpec(
      defineTheme({
        ...plasmaSpec,
        backdrop: {
          ...(typeof plasmaSpec.backdrop === 'object' && plasmaSpec.backdrop
            ? plasmaSpec.backdrop
            : {}),
          fps: 15,
        },
      }),
    ).compiled!;
    expect(alteredCompiled.capabilities.backdropFingerprint).not.toBe(
      baseCompiled?.capabilities.backdropFingerprint,
    );

    // Automated JSON Schema drift guard: docs/schemas/fstheme.schema.json must stay in lockstep with types.ts.
    const schemaPath = resolve(process.cwd(), 'docs/schemas/fstheme.schema.json');
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
      properties: Record<string, Record<string, unknown>>;
    };
    expect(schema.properties.format?.const).toBe(THEME_SPEC_FORMAT);
    expect(schema.properties.schemaVersion?.const).toBe(THEME_SPEC_VERSION);
    expect(schema.properties.params?.maxItems).toBe(MAX_THEME_PARAMS);
    expect(schema.properties.signals?.maxProperties).toBe(MAX_THEME_SIGNALS);
    expect(schema.properties.resources?.maxProperties).toBe(MAX_THEME_RESOURCES);

    const layoutProps = schema.properties.layout?.properties as Record<
      string,
      { enum?: string[]; minimum?: number; maximum?: number }
    >;
    expect(layoutProps.density?.enum).toEqual([...LAYOUT_DENSITIES]);
    expect(layoutProps.avatarShape?.enum).toEqual([...AVATAR_SHAPES]);
    expect(layoutProps.headerStyle?.enum).toEqual([...HEADER_STYLES]);
    expect([layoutProps.cardRadius?.minimum, layoutProps.cardRadius?.maximum]).toEqual([
      ...LAYOUT_TOKEN_BOUNDS.cardRadius,
    ]);
    expect([layoutProps.feedWidth?.minimum, layoutProps.feedWidth?.maximum]).toEqual([
      ...LAYOUT_TOKEN_BOUNDS.feedWidth,
    ]);
    expect([layoutProps.borderWidth?.minimum, layoutProps.borderWidth?.maximum]).toEqual([
      ...LAYOUT_TOKEN_BOUNDS.borderWidth,
    ]);

    const backdropOneOf = schema.properties.backdrop?.oneOf as Array<{
      properties?: {
        buffers?: { maxItems?: number };
        layers?: { maxItems?: number };
      };
    }>;
    const backdropObj = backdropOneOf.find((entry) => entry.properties);
    expect(backdropObj?.properties?.buffers?.maxItems).toBe(MAX_BUFFER_PASSES);
    expect(backdropObj?.properties?.layers?.maxItems).toBe(MAX_BACKDROP_LAYERS);

    const interactionsOneOf = schema.properties.interactions?.oneOf as Array<{
      properties?: { click?: { maxItems?: number } };
    }>;
    const interactionsObj = interactionsOneOf.find((entry) => entry.properties);
    expect(interactionsObj?.properties?.click?.maxItems).toBe(MAX_EMITTER_GROUPS);

    const cssSites = (
      schema.properties.css?.properties as { sites?: { properties?: Record<string, unknown> } }
    )?.sites?.properties;
    expect(Object.keys(cssSites ?? {})).toEqual([...SITE_IDS]);
  });

  it('keeps active v2 engineSpec in lockstep across palette, typography, customCss, and effects overrides', () => {
    const starlightSpec = WORKBENCH_TEMPLATES.find((t) => t.id === 'starlight-rain')!.spec;
    const baseDoc = parseThemeDocument(
      serializeThemeSpec({
        ...starlightSpec,
        css: {
          global: 'body { letter-spacing: 0.01em; }',
          sites: { facebook: '[role="banner"] { opacity: 0.95; }' },
        },
      }),
    ).document!;

    // Palette edit syncs engineSpec.palette immediately.
    const recolored = updateThemePalette(baseDoc, { accent: '#ff4488' });
    expect(resolveTheme(recolored)?.engineTheme?.palette?.accent).toBe('#ff4488');

    // Typography edit syncs engineSpec.typography.
    const retintedTypo = updateThemeTypography(recolored, 'serif');
    expect(retintedTypo.engineSpec?.typography?.preset).toBe('serif');

    // Clearing global customCss clears engineSpec.css.global while preserving engineSpec.css.sites.
    const clearedGlobalCss = updateThemeCustomCss(retintedTypo, '');
    expect(clearedGlobalCss.customCss).toBeUndefined();
    expect(clearedGlobalCss.engineSpec?.css?.global).toBeUndefined();
    expect(clearedGlobalCss.engineSpec?.css?.sites?.facebook).toContain('opacity: 0.95');

    // Switching Live background explicitly to a built-in backdrop strips engineSpec.backdrop while keeping material.
    const switchedBackdrop = updateThemeEffects(clearedGlobalCss, { backdrop: 'aurora' });
    expect(switchedBackdrop.effects?.backdrop?.id).toBe('aurora');
    expect(switchedBackdrop.engineSpec?.backdrop).toBeUndefined();
    expect(switchedBackdrop.engineSpec?.material).toBe('glass');

    // themeDocumentToSpec preserves v2 typography scale/lineHeight, chrome ribbon, and active effects overrides.
    const editorialWithScale = parseThemeDocument(
      serializeThemeSpec({
        ...WORKBENCH_TEMPLATES.find((t) => t.id === 'classic-editorial')!.spec,
        typography: { preset: 'system', scale: 0.96, lineHeight: 1.4 },
        css: { sites: { facebook: '[role="banner"] { opacity: 0.92; }' } },
      }),
    ).document!;
    const withOverrides = updateThemeChrome(
      updateThemeEffects(editorialWithScale, { backdrop: 'aurora', surface: 'glass' }),
      { ribbon: true },
    );
    const roundTripped = themeDocumentToSpec(withOverrides);
    expect(roundTripped.typography?.scale).toBe(0.96);
    expect(roundTripped.typography?.lineHeight).toBe(1.4);
    expect(roundTripped.chrome?.ribbon?.enabled).toBe(true);
    expect(typeof roundTripped.backdrop === 'object' && roundTripped.backdrop?.use).toBe('aurora');
    expect(roundTripped.material).toBe('glass');

    // clearThemeEffects preserves non-effect v2 features (css.sites + typography scale/lineHeight).
    const clearedFx = clearThemeEffects(withOverrides);
    expect(clearedFx.effects).toBeUndefined();
    expect(clearedFx.engineSpec?.backdrop).toBeUndefined();
    expect(clearedFx.engineSpec?.css?.sites?.facebook).toContain('opacity: 0.92');
    expect(clearedFx.engineSpec?.typography?.scale).toBe(0.96);

    // analyzeThemeDocument surfaces v2 preset backdrop/material/interactions cleanly.
    const reimportedV2 = parseThemeDocument(serializeThemeSpec(roundTripped)).document!;
    const caps = analyzeThemeDocument(reimportedV2);
    expect(caps.backdropEngine).toBe('aurora');
    expect(caps.surfaceFinish).toBe('glass');

    // autoFixDocumentContrast keeps engineSpec.palette synced.
    const lowContrastV2 = parseThemeDocument(
      serializeThemeSpec(
        defineTheme({
          format: THEME_SPEC_FORMAT,
          schemaVersion: THEME_SPEC_VERSION,
          id: 'low-contrast-v2',
          meta: { name: 'Low Contrast' },
          palette: {
            colorScheme: 'dark',
            background: '#111111',
            surface: '#1a1a1a',
            text: '#222222',
            accent: '#3b82f6',
          },
        }),
      ),
    ).document!;
    const fixedV2 = autoFixDocumentContrast(lowContrastV2);
    expect(resolveTheme(fixedV2)?.engineTheme?.palette?.text).toBe(fixedV2.palette?.text);
  });

  it('hardens untrusted v2 specs, keeps cssFingerprint stable on shader param drags, validates docs/themes.md, and passes all LIVE_THEME_SPECS with zero diagnostics', () => {
    // 1. Every LIVE_THEME_SPECS entry compiles with zero errors or warnings.
    for (const spec of LIVE_THEME_SPECS) {
      const res = compileThemeSpec(spec);
      expect(res.ok, `${spec.id} should compile`).toBe(true);
      expect(res.diagnostics, `${spec.id} should have zero diagnostics`).toEqual([]);
    }

    // 2. cssFingerprint stays invariant on pure backdrop/shader param drags even when material is active.
    const plasmaSpec = WORKBENCH_TEMPLATES.find((t) => t.id === 'plasma-vortex')!.spec;
    const basePlasma = parseThemeDocument(serializeThemeSpec(plasmaSpec)).document!;
    const tunedPlasma = updateThemeEngineParams(basePlasma, { swirl: 2.2 });
    expect(resolveTheme(tunedPlasma)?.engineTheme?.capabilities.cssFingerprint).toBe(
      resolveTheme(basePlasma)?.engineTheme?.capabilities.cssFingerprint,
    );

    // 3. Untrusted malformed interactions, material slots, and param group types fail gracefully without throwing.
    expect(
      parseThemeSpec({
        format: THEME_SPEC_FORMAT,
        schemaVersion: THEME_SPEC_VERSION,
        id: 'bad-int',
        meta: { name: 'Bad Int' },
        palette: 'midnight-slate',
        interactions: { click: 123 },
      }).ok,
    ).toBe(false);
    expect(
      parseThemeSpec({
        format: THEME_SPEC_FORMAT,
        schemaVersion: THEME_SPEC_VERSION,
        id: 'bad-mat',
        meta: { name: 'Bad Mat' },
        palette: 'midnight-slate',
        material: { cards: 'glass' },
      }).ok,
    ).toBe(false);
    expect(
      parseThemeSpec({
        format: THEME_SPEC_FORMAT,
        schemaVersion: THEME_SPEC_VERSION,
        id: 'bad-param-group',
        meta: { name: 'Bad Param' },
        palette: 'midnight-slate',
        params: [
          {
            key: 'x',
            kind: 'number',
            label: 'X',
            group: 123,
            min: 0,
            max: 1,
            step: 0.1,
            defaultValue: 0.5,
          },
        ],
      }).ok,
    ).toBe(false);

    // 4. GLSL stdlib voronoi stays self-contained when user defines hash22, and ES 3.00 main() with custom out vec4 avoids duplicate output declarations.
    const withCustomHash22 = buildEngineFragmentProgram({
      fragment: `vec2 hash22(vec2 p) { return fract(p * 0.123); }
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  float v = voronoi(fragCoord / u_resolution);
  fragColor = vec4(vec3(v), 1.0);
}`,
      targetVersion: 300,
    });
    expect(withCustomHash22).not.toBeNull();
    expect(withCustomHash22?.source).not.toContain('vec2 o = hash22(');

    const nativeEs300Main = buildEngineFragmentProgram({
      glslVersion: 300,
      targetVersion: 300,
      fragment: `out vec4 outColor;
void main() { outColor = vec4(u_accent, 1.0); }`,
    });
    expect(nativeEs300Main).not.toBeNull();
    expect(nativeEs300Main?.source).not.toContain('out vec4 fs_fragColor;');

    // 5. All JSON examples in docs/themes.md parse cleanly via parseThemeSpec.
    const cookbook = readFileSync(resolve(process.cwd(), 'docs/themes.md'), 'utf8');
    const jsonBlocks = [...cookbook.matchAll(/```json\r?\n([\s\S]*?)```/g)];
    expect(jsonBlocks.length).toBeGreaterThanOrEqual(3);
    for (const block of jsonBlocks) {
      const parsed = parseThemeSpec(block[1] ?? '');
      expect(
        parsed.ok,
        `docs/themes.md JSON example failed: ${JSON.stringify(parsed.diagnostics)}`,
      ).toBe(true);
    }
  });
});
