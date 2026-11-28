// Uncompromising WebGL 2 (with automatic WebGL 1 fallback) Multi-Pass & Ping-Pong
// FBO Runner for `ThemeSpec`.
//
// Runs directly inside `scene-host.ts` (reusing its DPR cap, pixel budget,
// background WebGL release, context-loss recovery, and slow-frame watchdog):
// - Prefers WebGL 2 (`#version 300 es`, native NPOT textures, `RGBA16F` FBOs when
//   `EXT_color_buffer_float` is present), gracefully falling back to WebGL 1.
// - Automatically shims GLSL ES 1.00 / Shadertoy `mainImage` onto WebGL 2.
// - Supports up to `MAX_BUFFER_PASSES` named offscreen buffers (with optional
//   `pingPong: true` double-buffering bound as `u_prev` and `u_<bufferId>`).
// - Uploads baked `resources`, `ALL_ENGINE_STANDARD_UNIFORMS`, `params`, and `signals`.

import type { Scene, SceneFactory, SceneFrame } from '../theme-effects/renderers/scene-host';
import type { EngineStandardUniformName } from './glsl';
import type { BakedResource } from './resources';
import type {
  BufferPassSpec,
  GlslVersion,
  ShaderLayerSpec,
  SignalSpec,
  TextureFilterMode,
  TextureWrapMode,
  ThemeParamSpec,
} from './types';
import { createLogger } from '../log';
import { dayPhaseAt, moonPhaseAt } from '../theme-effects/celestial';
import { clamp } from '../theme-effects/digital-rain/math';
import { hexRgb } from '../theme-effects/renderers/palette';
import {
  acquireWebglContext,
  FULLSCREEN_TRIANGLE,
  releaseWebglContext,
  VERTEX_SOURCE_100,
  VERTEX_SOURCE_300,
} from '../theme-effects/renderers/webgl';
import { parseCssColor } from '../theming/color';
import { evaluateAllSignals } from './expr';
import {
  ALL_ENGINE_STANDARD_UNIFORMS,
  buildEngineFragmentProgram,
  ENGINE_MAX_CLICKS,
  rewriteGlslErrorLog,
} from './glsl';
import { fillBuiltinSignals, lunarTideAt, pointerAngleDeg, SKY_CLOCK_REFRESH_MS } from './signals';
import { MAX_BUFFER_PASSES } from './types';

const log = createLogger('theme-engine-gl');

type GlContext = WebGL2RenderingContext | WebGLRenderingContext;

export interface CompiledGlslError {
  readonly passId: string;
  readonly stage: 'compile' | 'link';
  readonly message: string;
  readonly line?: number;
}

export interface MultiPassShaderRunnerOptions {
  readonly buffers?: readonly BufferPassSpec[];
  readonly shader: ShaderLayerSpec;
  readonly params: readonly ThemeParamSpec[];
  readonly signals: Readonly<Record<string, SignalSpec>>;
  readonly resources: ReadonlyMap<string, BakedResource>;
  readonly getParams: () => Readonly<Record<string, string | number | boolean>>;
  readonly getTyping?: () => number;
  readonly onError?: (err: CompiledGlslError) => void;
}

interface PassRuntime {
  readonly id: string;
  readonly program: WebGLProgram;
  readonly positionLoc: number;
  readonly std: Readonly<Record<EngineStandardUniformName, WebGLUniformLocation | null>>;
  readonly paramLocs: ReadonlyMap<string, WebGLUniformLocation | null>;
  readonly signalLocs: ReadonlyMap<string, WebGLUniformLocation | null>;
  readonly textureLocs: ReadonlyArray<
    readonly [uniformName: string, sourceId: string, loc: WebGLUniformLocation | null]
  >;
  readonly prevLoc: WebGLUniformLocation | null;
}

interface BuildPassOptions {
  readonly targetVersion: GlslVersion;
  readonly passId: string;
  readonly fragment: string;
  readonly glslVersion?: GlslVersion;
  readonly params: readonly ThemeParamSpec[];
  readonly signals: Readonly<Record<string, SignalSpec>>;
  readonly textures?: Readonly<Record<string, string>>;
  readonly hasPrevFrame: boolean;
  readonly onError?: (err: CompiledGlslError) => void;
}

interface FrameUploadState {
  readonly frame: SceneFrame;
  readonly params: readonly ThemeParamSpec[];
  readonly paramValues: Readonly<Record<string, string | number | boolean>>;
  readonly signalEntries: ReadonlyArray<readonly [string, SignalSpec]>;
  readonly signalValues: Readonly<Record<string, number | string>>;
  readonly clicksBuf: Float32Array;
  readonly dayPhase: number;
  readonly moonPhase: number;
  readonly lunarTide: number;
  readonly typing: number;
  readonly resourceTextures: ReadonlyMap<string, WebGLTexture>;
  readonly bufferTextures: ReadonlyMap<string, WebGLTexture>;
}

interface FboTarget {
  readonly fbo: WebGLFramebuffer;
  readonly tex: WebGLTexture;
}

interface BufferRuntime {
  readonly spec: BufferPassSpec;
  readonly pass: PassRuntime;
  readonly scale: number;
  width: number;
  height: number;
  targets: FboTarget[];
  readIdx: number;
}

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

function bindShaderProgram(gl: GlContext, program: WebGLProgram): void {
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL API method, not a React hook
  gl.useProgram(program);
}

function compileStage(
  gl: GlContext,
  type: number,
  source: string,
  passId: string,
  preambleLines: number,
  onError?: (err: CompiledGlslError) => void,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) {
    return null;
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const raw = gl.getShaderInfoLog(shader)?.trim() ?? 'Unknown shader compile error';
    const rewritten = rewriteGlslErrorLog(raw, preambleLines);
    onError?.({ passId, stage: 'compile', ...rewritten });
    log.error(`pass "${passId}" compile failed: ${rewritten.message.slice(0, 240)}`);
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function linkProgram(
  gl: GlContext,
  targetVersion: GlslVersion,
  fragmentSource: string,
  preambleLines: number,
  passId: string,
  onError?: (err: CompiledGlslError) => void,
): WebGLProgram | null {
  const vsSource = targetVersion === 300 ? VERTEX_SOURCE_300 : VERTEX_SOURCE_100;
  const vs = compileStage(gl, gl.VERTEX_SHADER, vsSource, passId, 0, onError);
  const fs = compileStage(gl, gl.FRAGMENT_SHADER, fragmentSource, passId, preambleLines, onError);
  const program = vs && fs ? gl.createProgram() : null;
  if (!program || !vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.detachShader(program, vs);
  gl.detachShader(program, fs);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program)?.trim() ?? 'Unknown shader link error';
    onError?.({ passId, stage: 'link', message: info });
    log.error(`pass "${passId}" link failed: ${info.slice(0, 240)}`);
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

function signalUniformType(spec: SignalSpec): 'float' | 'vec3' {
  return spec.kind === 'curve' && spec.output === 'color' ? 'vec3' : 'float';
}

function buildPassRuntime(gl: GlContext, opts: BuildPassOptions): PassRuntime | null {
  const signalUniforms = Object.entries(opts.signals).map(
    ([name, spec]): readonly [string, 'float' | 'vec3'] => [name, signalUniformType(spec)],
  );
  const built = buildEngineFragmentProgram({
    fragment: opts.fragment,
    ...(opts.glslVersion ? { glslVersion: opts.glslVersion } : {}),
    targetVersion: opts.targetVersion,
    params: opts.params,
    signalUniforms,
    textureUniforms: Object.keys(opts.textures ?? {}),
    hasPrevFrame: opts.hasPrevFrame,
  });
  if (!built) {
    opts.onError?.({
      passId: opts.passId,
      stage: 'compile',
      message:
        opts.glslVersion === 300 && opts.targetVersion === 100
          ? 'GLSL ES 3.00 shader requires WebGL 2, which is unavailable on this device.'
          : 'Shader failed static safety validation.',
    });
    return null;
  }
  const program = linkProgram(
    gl,
    opts.targetVersion,
    built.source,
    built.preambleLines,
    opts.passId,
    opts.onError,
  );
  if (!program) {
    return null;
  }
  const std = Object.fromEntries(
    ALL_ENGINE_STANDARD_UNIFORMS.map(([name, type]) => [
      name,
      gl.getUniformLocation(program, type.includes('[') ? `u_${name}[0]` : `u_${name}`),
    ]),
  ) as Readonly<Record<EngineStandardUniformName, WebGLUniformLocation | null>>;

  const paramLocs = new Map<string, WebGLUniformLocation | null>(
    opts.params
      .filter((p) => p.kind !== 'string')
      .map((p) => [p.key, gl.getUniformLocation(program, `u_${p.key}`)]),
  );
  const signalLocs = new Map<string, WebGLUniformLocation | null>(
    Object.keys(opts.signals).map((key) => [key, gl.getUniformLocation(program, `u_sig_${key}`)]),
  );
  const textureLocs = Object.entries(opts.textures ?? {}).map(
    ([uniformName, sourceId]) =>
      [uniformName, sourceId, gl.getUniformLocation(program, `u_${uniformName}`)] as const,
  );
  const prevLoc = opts.hasPrevFrame ? gl.getUniformLocation(program, 'u_prev') : null;

  return {
    id: opts.passId,
    program,
    positionLoc: gl.getAttribLocation(program, 'aPosition'),
    std,
    paramLocs,
    signalLocs,
    textureLocs,
    prevLoc,
  };
}

function configureTextureParams(
  gl: GlContext,
  isGl2: boolean,
  width: number,
  height: number,
  wrap: TextureWrapMode,
  filter: TextureFilterMode,
): void {
  const canRepeat = isGl2 || (isPowerOfTwo(width) && isPowerOfTwo(height));
  const glWrap = wrap === 'repeat' && canRepeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
  const glFilter = filter === 'nearest' ? gl.NEAREST : gl.LINEAR;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, glWrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, glWrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, glFilter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, glFilter);
}

function uploadResourceTexture(
  gl: GlContext,
  isGl2: boolean,
  res: BakedResource,
): WebGLTexture | null {
  const tex = gl.createTexture();
  if (!tex) {
    return null;
  }
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, res.canvas);
  configureTextureParams(gl, isGl2, res.width, res.height, res.wrap, res.filter);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

function createFboTarget(
  gl: GlContext,
  isGl2: boolean,
  useHalfFloat: boolean,
  width: number,
  height: number,
  wrap: TextureWrapMode,
  filter: TextureFilterMode,
): FboTarget | null {
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  if (!tex || !fbo) {
    if (tex) gl.deleteTexture(tex);
    if (fbo) gl.deleteFramebuffer(fbo);
    return null;
  }
  gl.bindTexture(gl.TEXTURE_2D, tex);
  if (isGl2 && useHalfFloat) {
    const gl2 = gl as WebGL2RenderingContext;
    gl2.texImage2D(
      gl2.TEXTURE_2D,
      0,
      gl2.RGBA16F,
      width,
      height,
      0,
      gl2.RGBA,
      gl2.HALF_FLOAT,
      null,
    );
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }
  configureTextureParams(gl, isGl2, width, height, wrap, filter);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  if (!complete) {
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
    return null;
  }
  return { fbo, tex };
}

function destroyFboTargets(gl: GlContext, targets: readonly FboTarget[]): void {
  for (const t of targets) {
    gl.deleteFramebuffer(t.fbo);
    gl.deleteTexture(t.tex);
  }
}

function uploadRgbUniform(
  gl: GlContext,
  loc: WebGLUniformLocation | null,
  rgb: readonly [number, number, number],
): void {
  if (loc) {
    gl.uniform3f(loc, rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
  }
}

/**
 * Encodes a typed shader parameter value for WebGL uniform upload:
 * `'color'` -> normalized RGB `[r, g, b]` in `0..1`, `'boolean'` -> `0 | 1`,
 * `'enum'` -> option index, `'number'` -> numeric scalar.
 */
export function encodeShaderParam(
  spec: ThemeParamSpec,
  raw: string | number | boolean | undefined,
): number | readonly [number, number, number] {
  if (spec.kind === 'color') {
    const [r, g, b] = hexRgb(typeof raw === 'string' ? raw : spec.defaultValue);
    return [r / 255, g / 255, b / 255];
  }
  if (spec.kind === 'boolean') {
    return raw === true ? 1 : 0;
  }
  if (spec.kind === 'enum') {
    const idx = typeof raw === 'string' ? spec.options.indexOf(raw) : -1;
    return Math.max(idx, 0);
  }
  if (spec.kind === 'number') {
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : spec.defaultValue;
  }
  return 0;
}

function uploadPassUniforms(
  gl: GlContext,
  pass: PassRuntime,
  width: number,
  height: number,
  state: FrameUploadState,
  prevTex: WebGLTexture | null,
): number {
  const { frame, params, paramValues, signalEntries, signalValues } = state;
  const { palette } = frame;
  const { std } = pass;

  if (std.resolution) gl.uniform2f(std.resolution, width, height);
  if (std.time) gl.uniform1f(std.time, frame.time);
  if (std.delta) gl.uniform1f(std.delta, frame.dt);
  if (std.frame) gl.uniform1f(std.frame, frame.frameIndex);
  if (std.pointer) {
    gl.uniform4f(
      std.pointer,
      frame.pointer.nx,
      1 - frame.pointer.ny,
      frame.pointer.presence,
      frame.ctx.effects.interactive ? 1 : 0,
    );
  }
  if (std.pointerVel) {
    gl.uniform2f(
      std.pointerVel,
      frame.ctx.effects.interactive ? frame.pointer.vx : 0,
      frame.ctx.effects.interactive ? -frame.pointer.vy : 0,
    );
  }
  if (std.click) {
    gl.uniform4f(std.click, frame.click.x, 1 - frame.click.y, frame.click.age, frame.click.count);
  }
  if (std.clicks) gl.uniform4fv(std.clicks, state.clicksBuf);
  if (std.scroll) gl.uniform2f(std.scroll, frame.scroll.y, frame.scroll.velocity);
  if (std.dayPhase) gl.uniform1f(std.dayPhase, state.dayPhase);
  if (std.moonPhase) gl.uniform1f(std.moonPhase, state.moonPhase);
  if (std.lunarTide) gl.uniform1f(std.lunarTide, state.lunarTide);
  if (std.typing) gl.uniform1f(std.typing, state.typing);

  uploadRgbUniform(gl, std.bg, palette.background);
  uploadRgbUniform(gl, std.surface, palette.surface);
  uploadRgbUniform(gl, std.text, palette.text);
  uploadRgbUniform(gl, std.border, palette.border);
  uploadRgbUniform(gl, std.accent, palette.accent);
  uploadRgbUniform(gl, std.accent2, palette.alt);
  uploadRgbUniform(gl, std.danger, palette.danger);
  if (std.isDark) gl.uniform1f(std.isDark, palette.scheme === 'dark' ? 1 : 0);

  for (const param of params) {
    const loc = pass.paramLocs.get(param.key);
    if (!loc) {
      continue;
    }
    const encoded = encodeShaderParam(param, paramValues[param.key]);
    if (Array.isArray(encoded)) {
      gl.uniform3f(loc, encoded[0], encoded[1], encoded[2]);
    } else {
      gl.uniform1f(loc, encoded as number);
    }
  }

  for (const [key, spec] of signalEntries) {
    const loc = pass.signalLocs.get(key);
    if (!loc) {
      continue;
    }
    const val = signalValues[key];
    if (spec.kind === 'curve' && spec.output === 'color' && typeof val === 'string') {
      const parsed = parseCssColor(val);
      if (parsed) {
        gl.uniform3f(loc, parsed.r / 255, parsed.g / 255, parsed.b / 255);
      }
    } else if (typeof val === 'number') {
      gl.uniform1f(loc, val);
    }
  }

  let unit = 0;
  for (const [, sourceId, loc] of pass.textureLocs) {
    if (!loc) {
      continue;
    }
    const tex = state.bufferTextures.get(sourceId) ?? state.resourceTextures.get(sourceId);
    if (!tex) {
      continue;
    }
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc, unit);
    unit += 1;
  }
  if (pass.prevLoc && prevTex) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);
    gl.uniform1i(pass.prevLoc, unit);
    unit += 1;
  }
  return unit;
}

function unbindTextureUnits(gl: GlContext, count: number): void {
  for (let u = 0; u < count; u++) {
    gl.activeTexture(gl.TEXTURE0 + u);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
}

/** Creates a `SceneFactory` that mounts a WebGL 2 (or WebGL 1 fallback) multi-pass shader pipeline. */
export function createMultiPassWebglFactory(options: MultiPassShaderRunnerOptions): SceneFactory {
  return (canvas, hooks): Scene | null => {
    const acquired = acquireWebglContext(canvas);
    if (!acquired) {
      return null;
    }
    const { gl: ctx, isWebgl2: isGl2 } = acquired;
    const targetVersion: GlslVersion = isGl2 ? 300 : 100;
    const useHalfFloat = isGl2 && Boolean(ctx.getExtension('EXT_color_buffer_float'));

    const vertexBuffer = ctx.createBuffer();
    if (!vertexBuffer) {
      return null;
    }
    ctx.bindBuffer(ctx.ARRAY_BUFFER, vertexBuffer);
    ctx.bufferData(ctx.ARRAY_BUFFER, FULLSCREEN_TRIANGLE, ctx.STATIC_DRAW);

    const resourceTextures = new Map<string, WebGLTexture>();
    for (const [id, baked] of options.resources.entries()) {
      const tex = uploadResourceTexture(ctx, isGl2, baked);
      if (tex) {
        resourceTextures.set(id, tex);
      }
    }

    const bufferRuntimes: BufferRuntime[] = [];
    const cleanupAll = (): void => {
      for (const buf of bufferRuntimes) {
        destroyFboTargets(ctx, buf.targets);
        ctx.deleteProgram(buf.pass.program);
      }
      for (const tex of resourceTextures.values()) {
        ctx.deleteTexture(tex);
      }
      ctx.deleteBuffer(vertexBuffer);
    };

    const abortInit = (): null => {
      cleanupAll();
      if (!ctx.isContextLost()) {
        releaseWebglContext(ctx);
      }
      return null;
    };

    for (const bufSpec of (options.buffers ?? []).slice(0, MAX_BUFFER_PASSES)) {
      const pass = buildPassRuntime(ctx, {
        targetVersion,
        passId: bufSpec.id,
        fragment: bufSpec.fragment,
        ...(bufSpec.glslVersion ? { glslVersion: bufSpec.glslVersion } : {}),
        params: options.params,
        signals: options.signals,
        ...(bufSpec.textures ? { textures: bufSpec.textures } : {}),
        hasPrevFrame: Boolean(bufSpec.pingPong),
        ...(options.onError ? { onError: options.onError } : {}),
      });
      if (!pass) {
        return abortInit();
      }
      bufferRuntimes.push({
        spec: bufSpec,
        pass,
        scale: clamp(bufSpec.scale ?? 0.35, 0.15, 0.5),
        width: 0,
        height: 0,
        targets: [],
        readIdx: 0,
      });
    }

    const mainPass = buildPassRuntime(ctx, {
      targetVersion,
      passId: options.shader.id ?? 'main',
      fragment: options.shader.fragment,
      ...(options.shader.glslVersion ? { glslVersion: options.shader.glslVersion } : {}),
      params: options.params,
      signals: options.signals,
      ...(options.shader.textures ? { textures: options.shader.textures } : {}),
      hasPrevFrame: false,
      ...(options.onError ? { onError: options.onError } : {}),
    });
    if (!mainPass) {
      return abortInit();
    }

    let lost = false;
    const onLost = (event: Event): void => {
      event.preventDefault();
      lost = true;
      hooks.fallback({ recoverable: true });
    };
    canvas.addEventListener('webglcontextlost', onLost);

    const clicksBuf = new Float32Array(ENGINE_MAX_CLICKS * 4);
    const builtinsBuf: Record<string, number> = {};
    const signalEntries = Object.entries(options.signals);
    const emptySignals: Readonly<Record<string, number | string>> = {};
    const bufferTextures = new Map<string, WebGLTexture>();
    let lastSkyAt = 0;
    let cachedDayPhase = 0;
    let cachedMoonPhase = 0;
    let cachedLunarTide = 0.5;

    const ensureBufferSize = (buf: BufferRuntime, viewW: number, viewH: number): boolean => {
      const targetW = Math.max(16, Math.floor(viewW * buf.scale));
      const targetH = Math.max(16, Math.floor(viewH * buf.scale));
      if (buf.targets.length > 0 && buf.width === targetW && buf.height === targetH) {
        return true;
      }
      destroyFboTargets(ctx, buf.targets);
      const count = buf.spec.pingPong ? 2 : 1;
      const created: FboTarget[] = [];
      for (let i = 0; i < count; i++) {
        const t = createFboTarget(
          ctx,
          isGl2,
          useHalfFloat,
          targetW,
          targetH,
          buf.spec.wrap ?? 'clamp',
          buf.spec.filter ?? 'linear',
        );
        if (!t) {
          destroyFboTargets(ctx, created);
          buf.targets = [];
          return false;
        }
        created.push(t);
      }
      buf.targets = created;
      buf.width = targetW;
      buf.height = targetH;
      buf.readIdx = 0;
      return true;
    };

    const drawFullscreenTriangle = (pass: PassRuntime): void => {
      ctx.bindBuffer(ctx.ARRAY_BUFFER, vertexBuffer);
      if (pass.positionLoc >= 0) {
        ctx.enableVertexAttribArray(pass.positionLoc);
        ctx.vertexAttribPointer(pass.positionLoc, 2, ctx.FLOAT, false, 0, 0);
      }
      ctx.drawArrays(ctx.TRIANGLES, 0, 3);
    };

    return {
      kind: 'webgl',
      renderScale: clamp(options.shader.renderScale ?? 0.5, 0.25, 1),
      maxPixels: 560_000,
      render(frame): void {
        if (lost) {
          return;
        }
        if (ctx.isContextLost()) {
          lost = true;
          hooks.fallback({ recoverable: true });
          return;
        }
        const nowMs = Date.now();
        if (lastSkyAt === 0 || nowMs - lastSkyAt > SKY_CLOCK_REFRESH_MS) {
          lastSkyAt = nowMs;
          cachedDayPhase = dayPhaseAt(new Date(nowMs));
          cachedMoonPhase = moonPhaseAt(nowMs);
          cachedLunarTide = lunarTideAt(nowMs);
        }
        for (let i = 0; i < ENGINE_MAX_CLICKS; i++) {
          const slot = frame.clicks[i];
          const off = i * 4;
          clicksBuf[off] = slot ? slot.x : 0.5;
          clicksBuf[off + 1] = slot ? 1 - slot.y : 0.5;
          clicksBuf[off + 2] = slot ? slot.age : 999;
          clicksBuf[off + 3] = slot ? slot.active : 0;
        }
        const paramValues = options.getParams();
        const typing = options.getTyping?.() ?? 0;
        let signalValues: Readonly<Record<string, number | string>> = emptySignals;
        if (signalEntries.length > 0) {
          fillBuiltinSignals(builtinsBuf, {
            time: frame.time,
            dayPhase: cachedDayPhase,
            moonPhase: cachedMoonPhase,
            lunarTide: cachedLunarTide,
            pointerX: frame.pointer.nx,
            pointerY: frame.pointer.ny,
            pointerVx: frame.pointer.vx,
            pointerVy: frame.pointer.vy,
            pointerPresence: frame.pointer.presence,
            pointerAngle: pointerAngleDeg(frame.pointer.nx, frame.pointer.ny),
            scrollY: frame.scroll.y,
            scrollVel: frame.scroll.velocity,
            typing,
            isDark: frame.palette.scheme === 'dark' ? 1 : 0,
          });
          signalValues = evaluateAllSignals(options.signals, builtinsBuf, {
            palette: frame.ctx.palette,
            scheme: frame.palette.scheme,
            params: paramValues,
          });
        }

        bufferTextures.clear();
        const uploadState: FrameUploadState = {
          frame,
          params: options.params,
          paramValues,
          signalEntries,
          signalValues,
          clicksBuf,
          dayPhase: cachedDayPhase,
          moonPhase: cachedMoonPhase,
          lunarTide: cachedLunarTide,
          typing,
          resourceTextures,
          bufferTextures,
        };

        for (const buf of bufferRuntimes) {
          if (!ensureBufferSize(buf, frame.view.width, frame.view.height)) {
            continue;
          }
          const writeIdx = buf.spec.pingPong ? 1 - buf.readIdx : 0;
          const readTarget = buf.targets[buf.readIdx]!;
          const writeTarget = buf.targets[writeIdx]!;
          ctx.bindFramebuffer(ctx.FRAMEBUFFER, writeTarget.fbo);
          ctx.viewport(0, 0, buf.width, buf.height);
          bindShaderProgram(ctx, buf.pass.program);
          const units = uploadPassUniforms(
            ctx,
            buf.pass,
            buf.width,
            buf.height,
            uploadState,
            buf.spec.pingPong ? readTarget.tex : null,
          );
          drawFullscreenTriangle(buf.pass);
          unbindTextureUnits(ctx, units);
          buf.readIdx = writeIdx;
          bufferTextures.set(buf.spec.id, writeTarget.tex);
        }

        if (bufferRuntimes.length > 0) {
          ctx.bindFramebuffer(ctx.FRAMEBUFFER, null);
        }
        ctx.viewport(0, 0, frame.view.width, frame.view.height);
        bindShaderProgram(ctx, mainPass.program);
        const mainUnits = uploadPassUniforms(
          ctx,
          mainPass,
          frame.view.width,
          frame.view.height,
          uploadState,
          null,
        );
        drawFullscreenTriangle(mainPass);
        unbindTextureUnits(ctx, mainUnits);
      },
      dispose(): void {
        canvas.removeEventListener('webglcontextlost', onLost);
        if (!ctx.isContextLost()) {
          ctx.deleteProgram(mainPass.program);
          cleanupAll();
          releaseWebglContext(ctx);
        }
      },
    };
  };
}
