// Coalesced Backdrop Render Graph Planner & Runner (`backdrop`).
//
// Plans any `BackdropSpec` (Tier 1 static washes + Tier 2 2D primitives +
// `glyph-rain` + Tier 3 WebGL 2/1 multi-pass shaders) into minimal execution
// batches:
// - Static CSS batch (`0` canvases): static gradients & multi-spot ambient glows
// - Coalesced Canvas 2D batch (`1` canvas via `scene-host.ts`)
// - Coalesced WebGL 2/1 batch (`1` canvas via `scene-host.ts`, with automatic
//   per-shader Tier 2 fallback chain -> static CSS wash)

import type { GlyphAtlas } from '../theme-effects/digital-rain/glyph-atlas';
import type { Layer } from '../theme-effects/renderers/canvas';
import type { Scene, SceneFactory, SceneFrame } from '../theme-effects/renderers/scene-host';
import type { BackdropContext, BackdropInstance } from '../theme-effects/renderers/types';
import type { EvalContext } from './expr';
import type { BakedResource } from './resources';
import type {
  BackdropLayerSpec,
  BackdropSpec,
  BufferPassSpec,
  GlyphRainLayerSpec,
  GradientLayerSpec,
  GridLayerSpec,
  NonShaderBackdropLayerSpec,
  ParticlesLayerSpec,
  PatternLayerSpec,
  RaysLayerSpec,
  ResourceSpec,
  ShaderLayerSpec,
  SignalSpec,
  SilhouetteLayerSpec,
  ThemeParamSpec,
  WavesLayerSpec,
} from './types';
import type { CompiledGlslError } from './webgl2';
import { dayPhaseAt, moonPhaseAt } from '../theme-effects/celestial';
import { RAIN_CHARSETS, splitGlyphs } from '../theme-effects/digital-rain/charsets';
import { buildGlyphAtlas } from '../theme-effects/digital-rain/glyph-atlas';
import { clamp, createRandom, degreesToRadians } from '../theme-effects/digital-rain/math';
import { paintLayer, RainLayer } from '../theme-effects/digital-rain/rain-layer';
import {
  createLayer,
  createRadialSprite,
  releaseLayer,
  wrap,
} from '../theme-effects/renderers/canvas';
import { rgbCss } from '../theme-effects/renderers/palette';
import { BUILTIN_SHADER_WATCHDOG, mountScene } from '../theme-effects/renderers/scene-host';
import { THEME_FONT_STACKS } from '../theming/types';
import {
  evaluateAllSignals,
  evaluateColorCss,
  evaluateColorRgba,
  evaluateScalar,
  evaluateWhenGuard,
} from './expr';
import { bakeResourceSet, paintVectorOps, releaseResourceSet } from './resources';
import {
  fillBuiltinSignals,
  lunarTideAt,
  pointerAngleDeg,
  SKY_CLOCK_REFRESH_MS,
  snapshotToBuiltinRecord,
} from './signals';
import { createMultiPassWebglFactory } from './webgl2';

export type BackdropBatch =
  | { readonly kind: 'css'; readonly layers: readonly GradientLayerSpec[] }
  | { readonly kind: 'canvas2d'; readonly layers: readonly NonShaderBackdropLayerSpec[] }
  | {
      readonly kind: 'webgl';
      readonly shader: ShaderLayerSpec;
      readonly buffers: readonly BufferPassSpec[];
    };

export interface BackdropPlan {
  readonly batches: readonly BackdropBatch[];
  readonly hasParallax: boolean;
  readonly acceptsBursts: boolean;
  readonly isStaticOnly: boolean;
  readonly fps: number;
  readonly onDemand: boolean;
}

type MutableBatch =
  | { readonly kind: 'css'; readonly layers: GradientLayerSpec[] }
  | { readonly kind: 'canvas2d'; readonly layers: NonShaderBackdropLayerSpec[] }
  | {
      readonly kind: 'webgl';
      readonly shader: ShaderLayerSpec;
      readonly buffers: readonly BufferPassSpec[];
    };

function isStaticGradientLayer(layer: BackdropLayerSpec): layer is GradientLayerSpec {
  const fullOpacity =
    layer.opacity === undefined || (typeof layer.opacity === 'number' && layer.opacity >= 0.999);
  return (
    layer.kind === 'gradient' &&
    (layer.drift ?? 0) <= 0 &&
    (layer.parallax ?? 0) <= 0 &&
    fullOpacity &&
    (!layer.blendMode || layer.blendMode === 'source-over')
  );
}

/**
 * Coalesces a logical `BackdropSpec` into minimal execution batches:
 * contiguous static gradients -> 0-canvas CSS batch, contiguous 2D layers -> 1 Canvas 2D,
 * GPU shader layers -> WebGL 2/1 batch (with declared Tier 2 fallback).
 */
export function planBackdropGraph(spec: BackdropSpec | null | undefined): BackdropPlan {
  const layers = spec?.layers ?? [];
  const batches: MutableBatch[] = [];
  const buffers = spec?.buffers ?? [];
  let hasParallax = false;
  let acceptsBursts = false;

  for (const layer of layers) {
    if ((layer.parallax ?? 0) > 0) {
      hasParallax = true;
    }
    if (
      layer.kind === 'shader' ||
      layer.kind === 'glyph-rain' ||
      (layer.kind === 'particles' && layer.clickBurst)
    ) {
      acceptsBursts = true;
    }

    if (layer.kind === 'shader') {
      batches.push({ kind: 'webgl', shader: layer, buffers });
      continue;
    }
    if (isStaticGradientLayer(layer)) {
      const prev = batches.at(-1);
      if (prev?.kind === 'css') {
        prev.layers.push(layer);
      } else {
        batches.push({ kind: 'css', layers: [layer] });
      }
      continue;
    }
    const prev = batches.at(-1);
    if (prev?.kind === 'canvas2d') {
      prev.layers.push(layer);
    } else {
      batches.push({ kind: 'canvas2d', layers: [layer] });
    }
  }

  const isStaticOnly =
    spec?.fps === 0 || (batches.length > 0 && batches.every((batch) => batch.kind === 'css'));

  return {
    batches,
    hasParallax,
    acceptsBursts,
    isStaticOnly,
    fps: isStaticOnly ? 0 : Math.round(clamp(spec?.fps ?? 24, 10, 30)),
    onDemand: Boolean(spec?.onDemand),
  };
}

/** Compiles static CSS `gradient` / `spots` layers into a single CSS `background-image` string. */
export function compileStaticGradientCss(
  layers: readonly GradientLayerSpec[],
  ctx: EvalContext,
): string {
  const images: string[] = [];
  for (const layer of layers) {
    if (!evaluateWhenGuard(layer.when, ctx)) {
      continue;
    }
    if (layer.style === 'spots' && Array.isArray(layer.spots) && layer.spots.length > 0) {
      for (const spot of layer.spots) {
        if (!spot || typeof spot !== 'object') {
          continue;
        }
        const rx = Math.round(clamp(spot.radiusX ?? 60, 15, 95));
        const ry = Math.round(clamp(spot.radiusY ?? 42, 15, 95));
        const x = Math.round(clamp(Number.isFinite(spot.x) ? spot.x : 50, 0, 100));
        const y = Math.round(clamp(Number.isFinite(spot.y) ? spot.y : 50, 0, 100));
        const [r, g, b, a] = evaluateColorRgba(spot.color, ctx);
        const rawAlpha = Number.isFinite(spot.alpha) ? spot.alpha : 0.14;
        const alpha = clamp(a * rawAlpha, 0.01, 0.6).toFixed(3);
        images.push(
          `radial-gradient(ellipse ${rx}% ${ry}% at ${x}% ${y}%, rgb(${r} ${g} ${b} / ${alpha}), transparent 65%)`,
        );
      }
      continue;
    }
    const colors = Array.isArray(layer.colors)
      ? layer.colors.map((c) => evaluateColorCss(c, ctx))
      : [];
    if (colors.length < 2) {
      continue;
    }
    if (layer.style === 'radial') {
      const cx = Math.round(clamp(layer.x ?? 0.5, 0, 1) * 100);
      const cy = Math.round(clamp(layer.y ?? 0.5, 0, 1) * 100);
      images.push(`radial-gradient(circle at ${cx}% ${cy}%, ${colors.join(', ')})`);
    } else if (layer.style === 'conic') {
      const angle = Math.round(evaluateScalar(layer.angle, ctx, 0));
      const cx = Math.round(clamp(layer.x ?? 0.5, 0, 1) * 100);
      const cy = Math.round(clamp(layer.y ?? 0.5, 0, 1) * 100);
      images.push(`conic-gradient(from ${angle}deg at ${cx}% ${cy}%, ${colors.join(', ')})`);
    } else {
      const angle = Math.round(evaluateScalar(layer.angle, ctx, 180));
      images.push(`linear-gradient(${angle}deg, ${colors.join(', ')})`);
    }
  }
  // CSS `background-image` stacks first-on-top, inverse of `layers[]` painter's order.
  return images.reverse().join(', ');
}

/* -------------------------------------------------------------------------- */
/* Coalesced Canvas 2D Batch Renderer                                         */
/* -------------------------------------------------------------------------- */

interface ParticleState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  ivx: number;
  ivy: number;
  size: number;
  font: string;
  phase: number;
  rot: number;
  rotSpeed: number;
  glyphIndex: number;
  useSecondary: boolean;
}

interface ParticleCache {
  readonly particles: ParticleState[];
  readonly glyphs: readonly string[];
  spriteKey: string;
  primarySprite: HTMLCanvasElement | null;
}

interface RainCache {
  readonly layer: RainLayer;
  readonly glyphs: readonly string[];
  atlasKey: string;
  atlas: GlyphAtlas | null;
}

interface PatternCache {
  key: string;
  tile: Layer | null;
  pattern: CanvasPattern | null;
}

interface VectorCache {
  key: string;
  layer: Layer | null;
}

interface SkylineBuilding {
  readonly x: number;
  readonly width: number;
  readonly height: number;
  readonly windows: number;
}

function buildSkylineBuildings(seed: number): readonly SkylineBuilding[] {
  const rand = createRandom(seed);
  const out: SkylineBuilding[] = [];
  let cursor = -0.02;
  while (cursor < 1.04) {
    const width = 0.025 + rand() * 0.055;
    const height = 0.06 + rand() * 0.24;
    out.push({ x: cursor, width, height, windows: Math.floor(2 + rand() * 4) });
    cursor += width * (0.75 + rand() * 0.35);
  }
  return out;
}

interface LayerDrawEnv {
  readonly c: CanvasRenderingContext2D;
  readonly frame: SceneFrame;
  readonly ctx: EvalContext;
  readonly w: number;
  readonly h: number;
  readonly ox: number;
  readonly oy: number;
}

function releaseCanvasSurface(img: CanvasImageSource | null | undefined): void {
  if (img && 'width' in img && 'height' in img && typeof img.width === 'number') {
    (img as HTMLCanvasElement).width = 0;
    (img as HTMLCanvasElement).height = 0;
  }
}

function releaseGlyphAtlas(atlas: GlyphAtlas | null): void {
  if (!atlas) {
    return;
  }
  releaseCanvasSurface(atlas.crisp.image);
  if (atlas.halo) {
    releaseCanvasSurface(atlas.halo.image);
  }
}

function buildParticleStates(
  layer: ParticlesLayerSpec,
  count: number,
  seed: number,
): ParticleCache {
  const rand = createRandom(seed);
  const radCenter = degreesToRadians(layer.angle);
  const radSpread = degreesToRadians(layer.spread);
  const glyphs = layer.glyphs ? Array.from(layer.glyphs) : ['✦', '·', '✧'];
  const sizeMin =
    typeof layer.sizeMin === 'number' && Number.isFinite(layer.sizeMin)
      ? clamp(layer.sizeMin, 0.5, 48)
      : 2;
  const sizeMax =
    typeof layer.sizeMax === 'number' && Number.isFinite(layer.sizeMax)
      ? clamp(layer.sizeMax, sizeMin, 48)
      : Math.max(sizeMin, 4);
  const particles: ParticleState[] = [];
  for (let i = 0; i < count; i++) {
    const dir = radCenter + (rand() * 2 - 1) * radSpread;
    const speedMag = (0.45 + rand() * 0.9) * 58;
    const size = sizeMin + rand() * (sizeMax - sizeMin);
    particles.push({
      x: rand(),
      y: rand(),
      vx: Math.cos(dir) * speedMag,
      vy: Math.sin(dir) * speedMag,
      ivx: 0,
      ivy: 0,
      size,
      font: `${Math.round(size * 2.2)}px ${THEME_FONT_STACKS.mono}`,
      phase: rand() * Math.PI * 2,
      rot: rand() * Math.PI * 2,
      rotSpeed: (rand() - 0.5) * 2.2,
      glyphIndex: Math.floor(rand() * glyphs.length),
      useSecondary: Boolean(layer.secondaryColor) && rand() > 0.55,
    });
  }
  return { particles, glyphs, spriteKey: '', primarySprite: null };
}

function resolveRainGlyphs(raw: string | undefined): readonly string[] {
  if (!raw) {
    return splitGlyphs(RAIN_CHARSETS.matrix);
  }
  const preset = Object.hasOwn(RAIN_CHARSETS, raw)
    ? RAIN_CHARSETS[raw as keyof typeof RAIN_CHARSETS]
    : undefined;
  const chars = splitGlyphs(preset ?? raw);
  return chars.length > 0 ? chars : splitGlyphs(RAIN_CHARSETS.matrix);
}

function drawGlyphRainLayer(layer: GlyphRainLayerSpec, cache: RainCache, env: LayerDrawEnv): void {
  const { c, frame, ctx, w, h } = env;
  const density = clamp(evaluateScalar(layer.density, ctx, 0.45), 0.12, 0.9);
  const cellH = 18;
  const cellW = Math.round(cellH * 0.75);
  const cols = Math.max(4, Math.ceil(w / cellW));
  const rows = Math.max(4, Math.ceil(h / cellH));
  // Set dynamics BEFORE initial resize so `intro: 'filled'` populates streams at `density`.
  cache.layer.setDynamics({
    density,
    trailLength: Math.max(8, Math.round(rows * 0.45)),
    fallRate: 13 * frame.ctx.effects.speed,
    speedVariance: 0.45,
    mutationRate: 0.6,
  });
  cache.layer.resize(cols, rows, cellW, cellH);
  const trailColor = evaluateColorCss(layer.trailColor ?? 'accent', ctx);
  const headColor = evaluateColorCss(layer.headColor ?? 'text', ctx);
  const isInk =
    layer.appearance === 'ink' ||
    (layer.appearance !== 'emissive' && frame.palette.scheme === 'light');
  const atlasKey = `${trailColor}|${headColor}|${isInk ? 'i' : 'e'}`;
  if (cache.atlasKey !== atlasKey) {
    releaseGlyphAtlas(cache.atlas);
    cache.atlasKey = atlasKey;
    cache.atlas = buildGlyphAtlas(
      {
        glyphs: cache.glyphs,
        fontFamily: THEME_FONT_STACKS.mono,
        fontWeight: 600,
        fontPixels: Math.round(cellH * 0.85),
        trailColor,
        headColor,
        mirrored: false,
        halo: !isInk,
      },
      frame.ctx.doc,
    );
  }
  if (!frame.still && frame.dt > 0) {
    const warp =
      frame.ctx.effects.interactive && frame.pointer.presence > 0.01
        ? {
            x: frame.pointer.x,
            y: frame.pointer.y,
            radius: 130,
            strength: frame.pointer.presence * 0.7,
          }
        : null;
    cache.layer.step(Math.min(0.05, frame.dt), warp);
  }
  if (cache.atlas) {
    paintLayer(c, cache.layer, {
      atlas: cache.atlas,
      opacity: c.globalAlpha,
      bloom: layer.bloom ?? (isInk ? 0 : 0.35),
    });
  }
}

function drawGradient2d(layer: GradientLayerSpec, env: LayerDrawEnv): void {
  const { c, frame, ctx, w, h, ox, oy } = env;
  const drift = (layer.drift ?? 0) * frame.time * 0.25;

  if (layer.style === 'spots' && layer.spots && layer.spots.length > 0) {
    for (const spot of layer.spots) {
      const cx = (clamp(spot.x, 0, 100) / 100) * w + Math.sin(drift) * w * 0.04 + ox;
      const cy = (clamp(spot.y, 0, 100) / 100) * h + Math.cos(drift * 0.8) * h * 0.04 + oy;
      const r = Math.max(w * ((spot.radiusX ?? 60) / 100), h * ((spot.radiusY ?? 42) / 100));
      const [cr, cg, cb, ca] = evaluateColorRgba(spot.color, ctx);
      const a = clamp(ca * spot.alpha, 0.01, 0.6);
      const grad = c.createRadialGradient(cx, cy, 0, cx, cy, Math.max(1, r));
      grad.addColorStop(0, `rgb(${cr} ${cg} ${cb} / ${a.toFixed(3)})`);
      grad.addColorStop(0.65, `rgb(${cr} ${cg} ${cb} / 0)`);
      c.fillStyle = grad;
      c.fillRect(0, 0, w, h);
    }
    return;
  }

  const colors = (layer.colors ?? []).map((col) => evaluateColorCss(col, ctx));
  if (colors.length < 2) {
    return;
  }
  let grad: CanvasGradient;
  if (layer.style === 'radial') {
    grad = c.createRadialGradient(
      (layer.x ?? 0.5) * w + Math.sin(drift) * w * 0.06 + ox,
      (layer.y ?? 0.5) * h + Math.cos(drift * 0.8) * h * 0.05 + oy,
      0,
      (layer.x ?? 0.5) * w + ox,
      (layer.y ?? 0.5) * h + oy,
      Math.hypot(w, h) * 0.65,
    );
  } else {
    // Match CSS linear-gradient bearing: 0deg = bottom->top, 90deg = left->right, 180deg = top->bottom.
    const angleRad = degreesToRadians(evaluateScalar(layer.angle, ctx, 180) + Math.sin(drift) * 12);
    const dx = Math.sin(angleRad) * w * 0.6;
    const dy = -Math.cos(angleRad) * h * 0.6;
    grad = c.createLinearGradient(
      w * 0.5 - dx + ox * 0.4,
      h * 0.5 - dy + oy * 0.4,
      w * 0.5 + dx + ox * 0.4,
      h * 0.5 + dy + oy * 0.4,
    );
  }
  const denom = Math.max(1, colors.length - 1);
  for (let s = 0; s < colors.length; s++) {
    grad.addColorStop(s / denom, colors[s]!);
  }
  c.fillStyle = grad;
  c.fillRect(0, 0, w, h);
}

function drawPattern2d(
  layer: PatternLayerSpec,
  cache: PatternCache,
  resources: ReadonlyMap<string, BakedResource>,
  env: LayerDrawEnv,
): void {
  const { c, frame, ctx, w, h } = env;
  const res = layer.resource ? resources.get(layer.resource) : undefined;
  if (res) {
    const key = `res:${res.id}`;
    if (cache.key !== key) {
      releaseLayer(cache.tile);
      cache.tile = null;
      cache.key = key;
      cache.pattern = c.createPattern(res.canvas, 'repeat');
    }
  } else {
    const spacing = Math.max(10, Math.round(evaluateScalar(layer.spacing, ctx, 22)));
    const color = evaluateColorCss(layer.color ?? 'alpha(text, 0.2)', ctx);
    const key = `dot:${spacing}:${color}`;
    if (cache.key !== key) {
      releaseLayer(cache.tile);
      cache.key = key;
      const tile = createLayer(frame.ctx.doc, spacing, spacing);
      cache.tile = tile;
      if (tile) {
        tile.g.fillStyle = color;
        tile.g.beginPath();
        tile.g.arc(spacing / 2, spacing / 2, 1.3, 0, Math.PI * 2);
        tile.g.fill();
        cache.pattern = c.createPattern(tile.canvas, 'repeat');
      } else {
        cache.pattern = null;
      }
    }
  }
  if (cache.pattern) {
    c.fillStyle = cache.pattern;
    c.fillRect(0, 0, w, h);
  }
  if (layer.spotlightColor && frame.pointer.presence > 0.01) {
    const r = clamp(evaluateScalar(layer.spotlightRadius, ctx, 240), 60, 480);
    const spot = c.createRadialGradient(
      frame.pointer.x,
      frame.pointer.y,
      0,
      frame.pointer.x,
      frame.pointer.y,
      r,
    );
    spot.addColorStop(0, evaluateColorCss(layer.spotlightColor, ctx));
    spot.addColorStop(1, 'transparent');
    c.fillStyle = spot;
    c.globalAlpha *= frame.pointer.presence;
    c.fillRect(frame.pointer.x - r, frame.pointer.y - r, r * 2, r * 2);
  }
}

function drawParticles2d(layer: ParticlesLayerSpec, cache: ParticleCache, env: LayerDrawEnv): void {
  const { c, frame, ctx, w, h, ox, oy } = env;
  const primaryCss = evaluateColorCss(layer.color, ctx);
  const secondaryCss = layer.secondaryColor
    ? evaluateColorCss(layer.secondaryColor, ctx)
    : primaryCss;
  const speedMul = clamp(evaluateScalar(layer.speed, ctx, 1), 0.05, 4);
  const swirl = clamp(evaluateScalar(layer.swirl, ctx, 0), 0, 2);
  const dt = frame.still ? 0 : frame.dt;
  const baseAlpha = c.globalAlpha;

  if (layer.shape === 'glow' && cache.spriteKey !== primaryCss) {
    releaseCanvasSurface(cache.primarySprite);
    cache.spriteKey = primaryCss;
    cache.primarySprite = createRadialSprite(frame.ctx.doc, 64, [
      [0, primaryCss],
      [1, 'transparent'],
    ]);
  }

  for (const p of cache.particles) {
    if (dt > 0) {
      const sway = swirl > 0 ? Math.sin(frame.time * 1.4 + p.phase) * swirl * 28 : 0;
      p.x =
        wrap(p.x + ((p.vx * speedMul + p.ivx + sway) * dt) / Math.max(1, w) + 0.06, 1.12) - 0.06;
      p.y = wrap(p.y + ((p.vy * speedMul + p.ivy) * dt) / Math.max(1, h) + 0.06, 1.12) - 0.06;
      if (p.ivx !== 0 || p.ivy !== 0) {
        const decay = Math.exp(-dt * 2.8);
        p.ivx = Math.abs(p.ivx * decay) < 0.25 ? 0 : p.ivx * decay;
        p.ivy = Math.abs(p.ivy * decay) < 0.25 ? 0 : p.ivy * decay;
      }
      p.rot += p.rotSpeed * dt;
    }

    const px = p.x * w + ox;
    const py = p.y * h + oy;
    const col = p.useSecondary ? secondaryCss : primaryCss;
    const twinkle = layer.twinkle
      ? 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(frame.time * 2.4 + p.phase))
      : 1;
    c.globalAlpha = baseAlpha * twinkle;

    if (layer.shape === 'glow' && cache.primarySprite) {
      const rad = p.size * 2.4;
      c.drawImage(cache.primarySprite, px - rad, py - rad, rad * 2, rad * 2);
    } else if (layer.shape === 'glyph') {
      c.fillStyle = col;
      c.font = p.font;
      c.fillText(cache.glyphs[p.glyphIndex % cache.glyphs.length] ?? '✦', px, py);
    } else if (layer.shape === 'ring') {
      c.strokeStyle = col;
      c.lineWidth = Math.max(1, p.size * 0.25);
      c.beginPath();
      c.arc(px, py, p.size, 0, Math.PI * 2);
      c.stroke();
    } else if (
      layer.shape === 'petal' ||
      layer.shape === 'rain' ||
      layer.shape === 'star' ||
      layer.shape === 'snow'
    ) {
      c.save();
      c.translate(px, py);
      if (layer.shape === 'petal') {
        c.rotate(p.rot);
        c.fillStyle = col;
        c.beginPath();
        c.ellipse(0, 0, p.size * 1.1, p.size * 0.55, 0, 0, Math.PI * 2);
        c.fill();
      } else if (layer.shape === 'rain') {
        c.rotate(Math.atan2(p.vy, p.vx));
        c.strokeStyle = col;
        c.lineWidth = Math.max(1, p.size * 0.35);
        c.beginPath();
        c.moveTo(-p.size * 1.8, 0);
        c.lineTo(p.size * 1.8, 0);
        c.stroke();
      } else {
        c.rotate(p.rot);
        c.strokeStyle = col;
        c.lineWidth = Math.max(1, p.size * 0.22);
        const spikes = layer.shape === 'snow' ? 3 : 2;
        c.beginPath();
        for (let s = 0; s < spikes; s++) {
          const a = (s * Math.PI) / spikes;
          c.moveTo(Math.cos(a) * -p.size, Math.sin(a) * -p.size);
          c.lineTo(Math.cos(a) * p.size, Math.sin(a) * p.size);
        }
        c.stroke();
      }
      c.restore();
    } else {
      c.fillStyle = col;
      c.beginPath();
      c.arc(px, py, p.size, 0, Math.PI * 2);
      c.fill();
    }
  }
  c.globalAlpha = baseAlpha;
}

function drawWaves2d(layer: WavesLayerSpec, env: LayerDrawEnv): void {
  const { c, frame, ctx, w, h, oy } = env;
  const amp = clamp(evaluateScalar(layer.amplitude, ctx, 0.08), 0.01, 0.35) * h;
  const count = Math.round(clamp(Number.isFinite(layer.count) ? layer.count : 3, 1, 8));
  const thickness = clamp(Number.isFinite(layer.thickness) ? layer.thickness : 2, 1, 16);
  c.strokeStyle = evaluateColorCss(layer.color, ctx);
  c.lineWidth = thickness;
  for (let b = 0; b < count; b++) {
    const baseY = layer.y * h + (b - (count - 1) / 2) * h * 0.08 + oy;
    c.beginPath();
    for (let s = 0; s <= 48; s++) {
      const t = s / 48;
      const y =
        baseY +
        Math.sin(t * Math.PI * 2 * layer.frequency + frame.time * (0.65 + b * 0.18) + b) * amp;
      if (s === 0) {
        c.moveTo(t * w, y);
      } else {
        c.lineTo(t * w, y);
      }
    }
    c.stroke();
  }
}

function drawGrid2d(layer: GridLayerSpec, env: LayerDrawEnv): void {
  const { c, frame, ctx, w, h, ox, oy } = env;
  const horizonY = clamp(layer.horizon * h + oy * 0.5, h * 0.15, h * 0.9);
  const spacing = Math.max(14, evaluateScalar(layer.spacing, ctx, 44));
  const vanishX = w * 0.5 + ox * 1.4;
  c.strokeStyle = evaluateColorCss(layer.color, ctx);
  c.lineWidth = 1;
  const cols = Math.max(6, Math.min(28, Math.round(w / spacing)));
  c.beginPath();
  for (let i = -cols; i <= cols; i++) {
    c.moveTo(vanishX + i * spacing * 0.18, horizonY);
    c.lineTo(vanishX + i * spacing * 2.2, h + 4);
  }
  const scrollOff = (frame.time * 0.75) % 1;
  for (let r = 0; r < 14; r++) {
    const depth = (r + scrollOff) / 14;
    const y = horizonY + depth * depth * (h - horizonY);
    c.moveTo(0, y);
    c.lineTo(w, y);
  }
  c.stroke();
}

function drawRays2d(layer: RaysLayerSpec, env: LayerDrawEnv): void {
  const { c, frame, ctx, w, h, ox, oy } = env;
  const originX = layer.originX * w + ox * 0.8;
  const originY = layer.originY * h + oy * 0.8;
  const reach = Math.hypot(w, h) * 1.35;
  const count = Math.round(clamp(Number.isFinite(layer.count) ? layer.count : 6, 2, 16));
  const spread = clamp(evaluateScalar(layer.spread, ctx, 0.28), 0.05, 1);
  const halfBeam = (Math.PI / count) * spread;
  c.fillStyle = evaluateColorCss(layer.color, ctx);
  c.beginPath();
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + frame.time * layer.rotationSpeed * 0.45;
    c.moveTo(originX, originY);
    c.lineTo(originX + Math.cos(a - halfBeam) * reach, originY + Math.sin(a - halfBeam) * reach);
    c.lineTo(originX + Math.cos(a + halfBeam) * reach, originY + Math.sin(a + halfBeam) * reach);
    c.closePath();
  }
  c.fill();
}

function drawSilhouette2d(
  layer: SilhouetteLayerSpec,
  vectorCache: VectorCache | undefined,
  buildings: readonly SkylineBuilding[] | undefined,
  env: LayerDrawEnv,
): void {
  const { c, frame, ctx, w, h, ox, oy } = env;
  if (layer.style === 'vector' && vectorCache && layer.ops && layer.ops.length > 0) {
    const key = `${Math.round(w)}x${Math.round(h)}:${frame.palette.key}`;
    if (vectorCache.key !== key) {
      releaseLayer(vectorCache.layer);
      vectorCache.key = key;
      const offscreen = createLayer(
        frame.ctx.doc,
        Math.max(1, Math.round(w)),
        Math.max(1, Math.round(h)),
      );
      if (offscreen) {
        paintVectorOps(offscreen.g, w, h, layer.ops, ctx);
      }
      vectorCache.layer = offscreen;
    }
    if (vectorCache.layer) {
      c.drawImage(vectorCache.layer.canvas, ox, oy, w, h);
    }
    return;
  }
  if (layer.style === 'sun' || layer.style === 'moon') {
    const r = Math.min(w, h) * 0.14 * clamp(evaluateScalar(layer.scale, ctx, 1), 0.2, 2);
    c.fillStyle = evaluateColorCss(layer.color, ctx);
    c.beginPath();
    c.arc(layer.x * w + ox * 0.5, layer.y * h + oy * 0.5, r, 0, Math.PI * 2);
    c.fill();
    return;
  }
  const baseY = layer.y * h + oy;
  const scale = clamp(evaluateScalar(layer.scale, ctx, 1), 0.2, 2);
  if (layer.style === 'skyline' && buildings) {
    c.fillStyle = evaluateColorCss(layer.color, ctx);
    for (const b of buildings) {
      const bx = b.x * w + ox;
      const bw = b.width * w;
      const bh = b.height * h * scale;
      c.fillRect(bx, baseY - bh, bw, h - (baseY - bh) + 8);
    }
    if (layer.secondaryColor) {
      c.fillStyle = evaluateColorCss(layer.secondaryColor, ctx);
      for (const b of buildings) {
        const bx = b.x * w + ox;
        const bw = b.width * w;
        const bh = b.height * h * scale;
        const pad = Math.max(2, bw * 0.18);
        const cols = Math.max(1, b.windows);
        const winW = Math.max(2, (bw - pad * 2) / cols - 2);
        for (let col = 0; col < cols; col++) {
          for (let row = 0; row < 4; row++) {
            if ((col + row) % 2 === 0) {
              c.fillRect(bx + pad + col * (winW + 2), baseY - bh + 8 + row * 12, winW, 5);
            }
          }
        }
      }
    }
    return;
  }
  const amp = h * 0.16 * scale;
  c.fillStyle = evaluateColorCss(layer.color, ctx);
  c.beginPath();
  c.moveTo(-20, h + 10);
  for (let i = 0; i <= 18; i++) {
    const t = i / 18;
    const ridge = Math.abs(Math.sin(t * Math.PI * 3.5 + layer.x * 5)) * amp;
    c.lineTo(t * (w + 40) - 20 + ox, baseY - ridge);
  }
  c.lineTo(w + 20, h + 10);
  c.closePath();
  c.fill();
}

function createCanvas2dBatchFactory(
  layers: readonly NonShaderBackdropLayerSpec[],
  resources: ReadonlyMap<string, BakedResource>,
  initialEvalCtx: EvalContext,
  getEvalContext: (frame: SceneFrame) => EvalContext,
): SceneFactory {
  return (canvas): Scene | null => {
    const c = canvas.getContext('2d');
    if (!c) {
      return null;
    }
    const particleCaches = new Map<number, ParticleCache>();
    const rainCaches = new Map<number, RainCache>();
    const patternCaches = new Map<number, PatternCache>();
    const vectorCaches = new Map<number, VectorCache>();
    const skylineCaches = new Map<number, readonly SkylineBuilding[]>();

    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i]!;
      if (layer.kind === 'particles') {
        const initCount = Math.round(
          clamp(evaluateScalar(layer.count, initialEvalCtx, 48), 4, 160),
        );
        particleCaches.set(i, buildParticleStates(layer, initCount, 0x51_a7_9b_31 + i * 7919));
      } else if (layer.kind === 'glyph-rain') {
        const glyphs = resolveRainGlyphs(layer.charset);
        const rain = new RainLayer(
          createRandom(0x4d_41_54_52 + i * 1013),
          layer.intro === 'rain-in',
        );
        rain.setGlyphCount(glyphs.length);
        rainCaches.set(i, { layer: rain, glyphs, atlasKey: '', atlas: null });
      } else if (layer.kind === 'pattern') {
        patternCaches.set(i, { key: '', tile: null, pattern: null });
      } else if (layer.kind === 'silhouette' && layer.style === 'vector') {
        vectorCaches.set(i, { key: '', layer: null });
      } else if (layer.kind === 'silhouette' && layer.style === 'skyline') {
        skylineCaches.set(i, buildSkylineBuildings(0x51_a7_9b_31 + i * 7919));
      }
    }

    return {
      kind: 'canvas2d',
      renderScale: 1,
      maxPixelRatio: 1.25,
      render(frame): void {
        const ctx = getEvalContext(frame);
        const w = frame.view.cssWidth;
        const h = frame.view.cssHeight;
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.clearRect(0, 0, frame.view.width, frame.view.height);
        c.setTransform(frame.view.pixelRatio, 0, 0, frame.view.pixelRatio, 0, 0);

        for (let idx = 0; idx < layers.length; idx++) {
          const layer = layers[idx]!;
          if (!evaluateWhenGuard(layer.when, ctx)) {
            continue;
          }
          const parallax = layer.parallax ?? 0;
          const ox =
            parallax > 0 ? (frame.pointer.nx - 0.5) * frame.pointer.presence * parallax * 46 : 0;
          const oy =
            parallax > 0
              ? (frame.pointer.ny - 0.5) * frame.pointer.presence * parallax * 32 -
                (frame.scroll.y - 0.5) * parallax * 54
              : 0;

          c.save();
          c.globalAlpha = clamp(evaluateScalar(layer.opacity, ctx, 1), 0.05, 1);
          c.globalCompositeOperation = layer.blendMode ?? 'source-over';
          const env: LayerDrawEnv = { c, frame, ctx, w, h, ox, oy };

          switch (layer.kind) {
            case 'glyph-rain': {
              const cache = rainCaches.get(idx);
              if (cache) drawGlyphRainLayer(layer, cache, env);
              break;
            }
            case 'gradient':
              drawGradient2d(layer, env);
              break;
            case 'pattern': {
              const cache = patternCaches.get(idx);
              if (cache) drawPattern2d(layer, cache, resources, env);
              break;
            }
            case 'particles': {
              const cache = particleCaches.get(idx);
              if (cache) drawParticles2d(layer, cache, env);
              break;
            }
            case 'waves':
              drawWaves2d(layer, env);
              break;
            case 'grid':
              drawGrid2d(layer, env);
              break;
            case 'rays':
              drawRays2d(layer, env);
              break;
            case 'silhouette':
              drawSilhouette2d(layer, vectorCaches.get(idx), skylineCaches.get(idx), env);
              break;
          }

          c.restore();
        }
      },
      burst(normX, normY): void {
        for (let idx = 0; idx < layers.length; idx++) {
          const layer = layers[idx]!;
          if (layer.kind === 'glyph-rain') {
            const cache = rainCaches.get(idx);
            if (cache && cache.layer.columns > 0 && cache.layer.rows > 0) {
              cache.layer.cascade(
                Math.floor(normX * cache.layer.columns),
                Math.floor(normY * cache.layer.rows),
                1.2,
              );
            }
            continue;
          }
          if (layer.kind !== 'particles' || !layer.clickBurst) {
            continue;
          }
          const cache = particleCaches.get(idx);
          if (!cache) {
            continue;
          }
          for (const p of cache.particles) {
            const dx = p.x - normX;
            const dy = p.y - normY;
            const dSq = dx * dx + dy * dy;
            if (dSq < 0.06 && dSq > 0.000_01) {
              const dist = Math.sqrt(dSq);
              const kick = (1 - dist / 0.25) * 110;
              p.ivx = clamp(p.ivx + (dx / dist) * kick, -220, 220);
              p.ivy = clamp(p.ivy + (dy / dist) * kick, -220, 220);
            }
          }
        }
      },
      dispose(): void {
        for (const cache of particleCaches.values()) {
          releaseCanvasSurface(cache.primarySprite);
          cache.primarySprite = null;
        }
        for (const cache of rainCaches.values()) {
          releaseGlyphAtlas(cache.atlas);
          cache.atlas = null;
        }
        for (const cache of patternCaches.values()) {
          releaseLayer(cache.tile);
          cache.tile = null;
          cache.pattern = null;
        }
        for (const cache of vectorCaches.values()) {
          releaseLayer(cache.layer);
          cache.layer = null;
        }
        particleCaches.clear();
        rainCaches.clear();
        patternCaches.clear();
        vectorCaches.clear();
      },
    };
  };
}

export interface MountBackdropGraphOptions {
  readonly spec: BackdropSpec;
  readonly params: readonly ThemeParamSpec[];
  readonly paramValues: Readonly<Record<string, string | number | boolean>>;
  /** Optional dynamic param resolver (reads live updated params without remounting WebGL). */
  readonly getParamValues?: () => Readonly<Record<string, string | number | boolean>>;
  readonly signals: Readonly<Record<string, SignalSpec>>;
  readonly resources: Readonly<Record<string, ResourceSpec>>;
  readonly cssFallback?: (palette: SceneFrame['palette']) => string;
  readonly onGlslError?: (err: CompiledGlslError) => void;
}

function buildStaticEvalContext(
  palette: BackdropContext['palette'],
  hostScheme: BackdropContext['hostScheme'],
  options: MountBackdropGraphOptions,
): EvalContext {
  const scheme = palette?.colorScheme ?? hostScheme;
  const nowMs = Date.now();
  const builtins = snapshotToBuiltinRecord({
    time: 0,
    dayPhase: dayPhaseAt(new Date(nowMs)),
    moonPhase: moonPhaseAt(nowMs),
    lunarTide: lunarTideAt(nowMs),
    pointerX: 0.5,
    pointerY: 0.5,
    pointerVx: 0,
    pointerVy: 0,
    pointerPresence: 0,
    pointerAngle: 0,
    scrollY: 0,
    scrollVel: 0,
    typing: 0,
    isDark: scheme === 'dark' ? 1 : 0,
  });
  const liveParams = options.getParamValues ? options.getParamValues() : options.paramValues;
  const signals = evaluateAllSignals(options.signals, builtins, {
    palette,
    scheme,
    params: liveParams,
  });
  return { palette, scheme, params: liveParams, signals };
}

/**
 * Mounts a unified, coalesced `BackdropSpec` inside `ctx.container`.
 * Static-only backdrops mount zero `<canvas>` elements (pure CSS `div`).
 */
export function mountBackdropGraph(
  initial: BackdropContext,
  options: MountBackdropGraphOptions,
): BackdropInstance {
  const plan = planBackdropGraph(options.spec);
  const baseEvalCtx = buildStaticEvalContext(initial.palette, initial.hostScheme, options);
  const bakedResources = bakeResourceSet(initial.doc, options.resources, baseEvalCtx);

  const mountedHosts: BackdropInstance[] = [];
  const batchContainers: HTMLDivElement[] = [];
  const cssDivs: Array<readonly [HTMLDivElement, readonly GradientLayerSpec[]]> = [];

  if (plan.batches.length === 0 && options.cssFallback) {
    mountedHosts.push(
      mountScene(initial, {
        factories: [],
        cssFallback: options.cssFallback,
        fps: 24,
        onDemand: true,
      }),
    );
  }

  const hasCustomSignals = Object.keys(options.signals).length > 0;
  const builtinsBuf: Record<string, number> = {};
  let lastSkyAt = 0;
  let cachedDayPhase = 0;
  let cachedMoonPhase = 0;
  let cachedLunarTide = 0.5;
  const getEvalCtx = (frame: SceneFrame): EvalContext => {
    const nowMs = Date.now();
    if (lastSkyAt === 0 || nowMs - lastSkyAt >= SKY_CLOCK_REFRESH_MS) {
      lastSkyAt = nowMs;
      cachedDayPhase = dayPhaseAt(new Date(nowMs));
      cachedMoonPhase = moonPhaseAt(nowMs);
      cachedLunarTide = lunarTideAt(nowMs);
    }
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
      typing: 0,
      isDark: frame.palette.scheme === 'dark' ? 1 : 0,
    });
    const liveParams = options.getParamValues ? options.getParamValues() : options.paramValues;
    const signals = hasCustomSignals
      ? evaluateAllSignals(options.signals, builtinsBuf, {
          palette: frame.ctx.palette,
          scheme: frame.palette.scheme,
          params: liveParams,
        })
      : builtinsBuf;
    return {
      palette: frame.ctx.palette,
      scheme: frame.palette.scheme,
      params: liveParams,
      signals,
    };
  };

  for (const batch of plan.batches) {
    if (batch.kind === 'css') {
      const div = initial.doc.createElement('div');
      div.dataset.fsRenderer = 'css';
      div.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
      div.style.backgroundImage = compileStaticGradientCss(batch.layers, baseEvalCtx);
      initial.container.append(div);
      cssDivs.push([div, batch.layers]);
      continue;
    }

    const batchContainer = initial.doc.createElement('div');
    batchContainer.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
    initial.container.append(batchContainer);
    batchContainers.push(batchContainer);
    const batchCtx: BackdropContext = { ...initial, container: batchContainer };

    const isOnDemand = plan.onDemand || plan.fps === 0;
    const effectiveFps = plan.fps === 0 ? 24 : plan.fps;

    if (batch.kind === 'canvas2d') {
      mountedHosts.push(
        mountScene(batchCtx, {
          factories: [
            createCanvas2dBatchFactory(batch.layers, bakedResources, baseEvalCtx, getEvalCtx),
          ],
          cssFallback:
            options.cssFallback ??
            ((pal) =>
              `radial-gradient(ellipse 75% 65% at 50% 35%, ${rgbCss(pal.accent, 0.25)}, ${rgbCss(pal.background, 0.92)})`),
          fps: effectiveFps,
          onDemand: isOnDemand,
          startTime: 4,
          trackScroll: plan.hasParallax,
          acceptsBursts: plan.acceptsBursts,
        }),
      );
      continue;
    }

    // WebGL 2/1 batch with automatic per-shader Tier 2 fallback chain.
    const factories: SceneFactory[] = [
      createMultiPassWebglFactory({
        buffers: batch.buffers,
        shader: batch.shader,
        params: options.params,
        signals: options.signals,
        resources: bakedResources,
        getParams: () => (options.getParamValues ? options.getParamValues() : options.paramValues),
        ...(options.onGlslError ? { onError: options.onGlslError } : {}),
      }),
    ];
    if (batch.shader.fallback && batch.shader.fallback.length > 0) {
      factories.push(
        createCanvas2dBatchFactory(batch.shader.fallback, bakedResources, baseEvalCtx, getEvalCtx),
      );
    }
    mountedHosts.push(
      mountScene(batchCtx, {
        factories,
        cssFallback:
          options.cssFallback ??
          ((pal) =>
            `radial-gradient(ellipse 80% 65% at 50% 35%, ${rgbCss(pal.accent, 0.28)}, ${rgbCss(pal.background, 0.94)})`),
        fps: effectiveFps,
        onDemand: isOnDemand,
        startTime: 2,
        trackScroll: true,
        acceptsBursts: true,
        watchdog: BUILTIN_SHADER_WATCHDOG,
      }),
    );
  }

  return {
    update(next): void {
      if (cssDivs.length > 0) {
        const evalCtx = buildStaticEvalContext(next.palette, next.hostScheme, options);
        for (const [div, layers] of cssDivs) {
          div.style.backgroundImage = compileStaticGradientCss(layers, evalCtx);
        }
      }
      for (const host of mountedHosts) {
        host.update(next);
      }
    },
    burst(normX, normY): void {
      for (const host of mountedHosts) {
        host.burst?.(normX, normY);
      }
    },
    destroy(): void {
      for (const host of mountedHosts) {
        host.destroy();
      }
      for (const div of batchContainers) {
        div.remove();
      }
      for (const [div] of cssDivs) {
        div.remove();
      }
      releaseResourceSet(bakedResources);
    },
  };
}
