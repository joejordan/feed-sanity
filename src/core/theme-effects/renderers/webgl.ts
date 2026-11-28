// Minimal zero-dependency WebGL 2 (with automatic WebGL 1 fallback) full-screen
// shader runner for backdrops. Returns `null` (so the scene host falls back to
// Canvas 2D) whenever WebGL is missing, software-rendered, fails to compile, or throws.

import type { EffectParamValues } from '../model';
import type { ScenePalette } from './palette';
import type { Scene, SceneFactory, SceneFrame } from './scene-host';
import { sameEffectParams } from '../model';
import { createLayer, releaseLayer } from './canvas';

/** Uniforms every shader scene receives from the runner. */
const BUILTIN_UNIFORMS = ['uResolution', 'uTime', 'uPointer'] as const;
type BuiltinUniform = (typeof BUILTIN_UNIFORMS)[number];

export type UniformMap<U extends string> = Readonly<Record<U, WebGLUniformLocation | null>>;

export interface ShaderSceneSpec<U extends string> {
  /** Fragment source; may use `uResolution`, `uTime`, and `uPointer` (x, y, presence). */
  readonly fragment: string;
  /** Scene-specific uniform names (built-ins are added automatically). */
  readonly uniforms: readonly U[];
  /**
   * Uploads palette-derived uniforms. Uniforms persist in the program, so this
   * runs only when the theme palette changes, not every frame.
   */
  readonly bindPalette: (
    gl: WebGLRenderingContext,
    uniforms: UniformMap<U>,
    palette: ScenePalette,
  ) => void;
  /** Optional parameter uniform uploader invoked on mount and whenever `backdropParams` change. */
  readonly bindParams?: (
    gl: WebGLRenderingContext,
    uniforms: UniformMap<U>,
    params: EffectParamValues | undefined,
  ) => void;
  /** Fraction of the device pixel ratio to render at (soft shaders look identical at half). */
  readonly renderScale?: number;
  readonly maxPixels?: number;
}

export const VERTEX_SOURCE_100 = `
attribute vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

export const VERTEX_SOURCE_300 = `#version 300 es
in vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

/** Oversized fullscreen triangle geometry shared by WebGL 2/1 runners (no diagonal seam). */
export const FULLSCREEN_TRIANGLE = new Float32Array([-1, -1, 3, -1, -1, 3]);

/** Prefer high precision so slow clocks stay smooth; fall back gracefully on mobile GPUs. */
export const GLSL_PRECISION = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif`;

/** Builds the GLSL ES 3.00 fragment header (optionally shimming ES 1.00 `texture2D`/`gl_FragColor`). */
export function buildWebgl2FragmentHeader(shimEs100: boolean): readonly string[] {
  const lines = ['#version 300 es', GLSL_PRECISION.trim(), 'out vec4 fs_fragColor;'];
  if (shimEs100) {
    lines.push('#define texture2D texture', '#define gl_FragColor fs_fragColor');
  }
  return lines;
}

/** Shims a built-in GLSL ES 1.00 fragment shader onto GLSL ES 3.00 for WebGL 2 contexts. */
function shimFragmentForWebgl2(fragment: string): string {
  const withoutPrecision = fragment.replace(
    /#ifdef\s+GL_FRAGMENT_PRECISION_HIGH[\s\S]*?#endif/,
    '',
  );
  return `${buildWebgl2FragmentHeader(true).join('\n')}\n${withoutPrecision}`;
}

export const WEBGL_CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: true,
  premultipliedAlpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
  powerPreference: 'low-power',
  // Software rasterizers burn CPU and battery; Canvas 2D is the better fallback there.
  failIfMajorPerformanceCaveat: true,
};

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
  onError?: (stage: 'compile' | 'link', info: string) => void,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) {
    return null;
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader)?.trim();
    if (info && onError) {
      onError('compile', info);
    }
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/** Compiles and links a fullscreen-triangle WebGL 2 (or WebGL 1 fallback) program for `fragment`. */
export function linkFullscreenProgram(
  gl: WebGLRenderingContext,
  fragment: string,
  onError?: (stage: 'compile' | 'link', info: string) => void,
  isWebgl2 = false,
): WebGLProgram | null {
  const vsSource = isWebgl2 ? VERTEX_SOURCE_300 : VERTEX_SOURCE_100;
  const fsSource = isWebgl2 ? shimFragmentForWebgl2(fragment) : fragment;
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource, onError);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource, onError);
  const program = vs && fs ? gl.createProgram() : null;
  if (!program || !vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  // Shaders are no longer needed once linked; releasing them early keeps GPU memory lean.
  gl.detachShader(program, vs);
  gl.detachShader(program, fs);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program)?.trim();
    if (info && onError) {
      onError('link', info);
    }
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

/** Allocates and binds one oversized fullscreen triangle for `program`. */
export function setupFullscreenTriangle(
  gl: WebGLRenderingContext,
  program: WebGLProgram,
): WebGLBuffer | null {
  const buffer = gl.createBuffer();
  if (!buffer) {
    return null;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, FULLSCREEN_TRIANGLE, gl.STATIC_DRAW);
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL API method, not a React hook
  gl.useProgram(program);
  const position = gl.getAttribLocation(program, 'aPosition');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);
  return buffer;
}

/** Acquires a WebGL 2 context when available, falling back cleanly to WebGL 1. */
export function acquireWebglContext(canvas: HTMLCanvasElement): {
  readonly gl: WebGL2RenderingContext | WebGLRenderingContext;
  readonly isWebgl2: boolean;
} | null {
  try {
    const gl2 = canvas.getContext('webgl2', WEBGL_CONTEXT_ATTRIBUTES);
    if (gl2) {
      return { gl: gl2, isWebgl2: true };
    }
    const gl1 = canvas.getContext('webgl', WEBGL_CONTEXT_ATTRIBUTES);
    return gl1 ? { gl: gl1, isWebgl2: false } : null;
  } catch {
    return null;
  }
}

export function releaseWebglContext(gl: WebGLRenderingContext): void {
  gl.getExtension('WEBGL_lose_context')?.loseContext();
}

/**
 * Paints a square offscreen RGB data atlas via `paint` and uploads it as a
 * mipmapped WebGL texture on unit 0 (falling back to a 1×1 black texture when
 * no 2D context is available). Releases the staging canvas immediately.
 */
export function uploadAtlasTexture(
  gl: WebGLRenderingContext,
  doc: Document,
  size: number,
  paint: (g: CanvasRenderingContext2D, size: number) => void,
): WebGLTexture | null {
  const texture = gl.createTexture();
  if (!texture) {
    return null;
  }
  try {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const frame = createLayer(doc, size, size);
    if (frame) {
      try {
        paint(frame.g, size);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, frame.canvas);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      } finally {
        releaseLayer(frame);
      }
    } else {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGB,
        1,
        1,
        0,
        gl.RGB,
        gl.UNSIGNED_BYTE,
        new Uint8Array([0, 0, 0]),
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    return texture;
  } catch (err) {
    gl.deleteTexture(texture);
    throw err;
  }
}

const DEFAULT_WEBGL_RENDER_SCALE = 0.45;
const DEFAULT_WEBGL_MAX_PIXELS = 640_000;

export interface FullscreenWebglSpec<TState> {
  readonly fragment: string;
  readonly renderScale?: number | undefined;
  readonly maxPixels?: number | undefined;
  readonly onError?: (stage: 'compile' | 'link', info: string) => void;
  readonly init: (gl: WebGLRenderingContext, program: WebGLProgram) => TState;
  readonly onResize?: (
    gl: WebGLRenderingContext,
    state: TState,
    width: number,
    height: number,
  ) => void;
  readonly onPalette?: (gl: WebGLRenderingContext, state: TState, palette: ScenePalette) => void;
  readonly onParams?: (
    gl: WebGLRenderingContext,
    state: TState,
    params: EffectParamValues | undefined,
  ) => void;
  readonly onRender: (gl: WebGLRenderingContext, state: TState, frame: SceneFrame) => void;
  /** Releases extra GPU resources (textures) the scene allocated in `init`. */
  readonly onDispose?: (gl: WebGLRenderingContext, state: TState) => void;
}

/**
 * Shared WebGL 2 (with WebGL 1 fallback) fullscreen-triangle scene factory
 * encapsulating context setup, error teardown, context-loss recovery,
 * resolution/palette/param dirty-checks, fullscreen draw, and GPU disposal.
 */
export function createFullscreenWebglScene<TState>(
  spec: FullscreenWebglSpec<TState>,
): SceneFactory {
  return (canvas, hooks) => {
    const acquired = acquireWebglContext(canvas);
    if (!acquired) {
      return null;
    }
    const { gl, isWebgl2 } = acquired;
    let program: WebGLProgram | null = null;
    let buffer: WebGLBuffer | null = null;
    let state: TState;
    try {
      program = linkFullscreenProgram(gl, spec.fragment, spec.onError, isWebgl2);
      buffer = program ? setupFullscreenTriangle(gl, program) : null;
      if (!program || !buffer) {
        throw new Error('WebGL program setup failed');
      }
      state = spec.init(gl, program);
    } catch {
      if (buffer) gl.deleteBuffer(buffer);
      if (program) gl.deleteProgram(program);
      releaseWebglContext(gl);
      return null;
    }

    const linked = program;
    const vertexBuffer = buffer;
    let boundPalette: ScenePalette | null = null;
    let boundParams: EffectParamValues | undefined | null = null;
    let boundWidth = 0;
    let boundHeight = 0;
    let lost = false;

    const onContextLost = (event: Event): void => {
      event.preventDefault();
      lost = true;
      hooks.fallback({ recoverable: true });
    };
    canvas.addEventListener('webglcontextlost', onContextLost);

    const syncResolution = (width: number, height: number): void => {
      if (width !== boundWidth || height !== boundHeight) {
        boundWidth = width;
        boundHeight = height;
        spec.onResize?.(gl, state, width, height);
      }
    };

    const scene: Scene = {
      kind: 'webgl',
      renderScale: spec.renderScale ?? DEFAULT_WEBGL_RENDER_SCALE,
      maxPixels: spec.maxPixels ?? DEFAULT_WEBGL_MAX_PIXELS,
      resize(view) {
        if (!lost) {
          gl.viewport(0, 0, view.width, view.height);
          syncResolution(view.width, view.height);
        }
      },
      render(frame) {
        if (lost) {
          return;
        }
        if (gl.isContextLost()) {
          lost = true;
          hooks.fallback({ recoverable: true });
          return;
        }
        if (spec.onPalette && frame.palette !== boundPalette) {
          boundPalette = frame.palette;
          spec.onPalette(gl, state, frame.palette);
        }
        if (
          spec.onParams &&
          (boundParams === null || !sameEffectParams(boundParams, frame.ctx.effects.backdropParams))
        ) {
          boundParams = frame.ctx.effects.backdropParams;
          spec.onParams(gl, state, boundParams);
        }
        syncResolution(frame.view.width, frame.view.height);
        spec.onRender(gl, state, frame);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
      dispose() {
        canvas.removeEventListener('webglcontextlost', onContextLost);
        if (!lost && !gl.isContextLost()) {
          gl.bindBuffer(gl.ARRAY_BUFFER, null);
          // biome-ignore lint/correctness/useHookAtTopLevel: WebGL API method, not a React hook
          gl.useProgram(null);
          spec.onDispose?.(gl, state);
          gl.deleteBuffer(vertexBuffer);
          gl.deleteProgram(linked);
        }
        releaseWebglContext(gl);
        lost = true;
      },
    };
    return scene;
  };
}

export function createShaderScene<const U extends string>(spec: ShaderSceneSpec<U>): SceneFactory {
  return createFullscreenWebglScene({
    fragment: spec.fragment,
    renderScale: spec.renderScale,
    maxPixels: spec.maxPixels,
    init(gl, program) {
      const names: ReadonlyArray<U | BuiltinUniform> = [...BUILTIN_UNIFORMS, ...spec.uniforms];
      return Object.fromEntries(
        names.map((name) => [name, gl.getUniformLocation(program, name)]),
      ) as UniformMap<U | BuiltinUniform>;
    },
    onResize(gl, uniforms, width, height) {
      gl.uniform2f(uniforms.uResolution, width, height);
    },
    onPalette: spec.bindPalette,
    ...(spec.bindParams ? { onParams: spec.bindParams } : {}),
    onRender(gl, uniforms, frame) {
      gl.uniform1f(uniforms.uTime, frame.time);
      gl.uniform3f(
        uniforms.uPointer,
        frame.pointer.nx,
        1 - frame.pointer.ny,
        frame.pointer.presence,
      );
    },
  });
}

/** Shared GLSL helpers: Ashima/Gustavson 2D simplex noise (MIT) and a sine-free hash. */
export const GLSL_NOISE = `
vec3 permute(vec3 x) {
  return mod(((x * 34.0) + 1.0) * x, 289.0);
}

float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec4 premultiply(vec3 color, float alpha) {
  vec3 c = clamp(color, 0.0, 1.0);
  float a = clamp(max(alpha, max(c.r, max(c.g, c.b))), 0.0, 1.0);
  return vec4(c, a);
}`;

/**
 * Extra pure GLSL ES 1.00 helpers injected into Tier 3 custom shader preambles
 * (`rot2`, `gauss`, `fbm`, `hsv2rgb`) so theme authors avoid driver UB and stay
 * lean under the 16 KB source budget.
 */
export const GLSL_SHADER_HELPERS = `
mat2 rot2(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

float gauss(float x) {
  return exp(-x * x);
}

float fbm(vec2 p) {
  float total = 0.0;
  float amp = 0.52;
  mat2 m = mat2(1.62, 1.18, -1.18, 1.62);
  for (int i = 0; i < 4; i++) {
    total += amp * snoise(p);
    p = m * p;
    amp *= 0.5;
  }
  return total;
}

vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}`;
