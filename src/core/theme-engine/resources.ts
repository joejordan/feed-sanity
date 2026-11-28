// Trusted-Types-safe, bake-once Procedural Resource Baker (`resources`).
//
// Generates deterministic offscreen textures & canvases with zero external URLs:
// - `noise-atlas`: tileable Simplex / FBM / Voronoi / Worley / White RGBA noise
// - `glyph-atlas`: crisp character atlas built from any Unicode charset
// - `pattern-tile`: seamless repeating dots, hex, grid, scanlines, or film grain
// - `vector-atlas`: seeded 2D botanical fronds, recursive branches, SVG `Path2D`
//   stamps, ellipses, and golden-spiral scatters packed into RGBA channels

import type { EvalContext } from './expr';
import type {
  AtlasChannel,
  GlyphAtlasResource,
  NoiseAtlasResource,
  NoiseChannelSpec,
  PatternTileResource,
  ResourceSpec,
  TextureFilterMode,
  TextureWrapMode,
  VectorAtlasResource,
  VectorOp,
} from './types';
import { isRecord } from '../storage';
import { clamp, createRandom, GOLDEN_ANGLE } from '../theme-effects/digital-rain/math';
import { createLayer, wrap } from '../theme-effects/renderers/canvas';
import { sanitizeFontStack } from '../theming/css-sanitizer';
import { THEME_FONT_STACKS } from '../theming/types';
import { evaluateColorCss, evaluateColorRgba } from './expr';

const TAU = Math.PI * 2;
const NOISE_ATLAS_SIZES: ReadonlySet<number> = new Set([128, 256, 512]);
const VECTOR_ATLAS_SIZES: ReadonlySet<number> = new Set([256, 512, 1024]);
const MAX_VECTOR_OPS = 64;
const MAX_PATH_D_LENGTH = 4096;

export interface BakedResource {
  readonly id: string;
  readonly kind: ResourceSpec['kind'];
  readonly canvas: HTMLCanvasElement;
  readonly width: number;
  readonly height: number;
  readonly wrap: TextureWrapMode;
  readonly filter: TextureFilterMode;
}

/* -------------------------------------------------------------------------- */
/* Tileable Procedural Noise Baker (`noise-atlas`)                            */
/* -------------------------------------------------------------------------- */

function hash2d(ix: number, iy: number, seed: number): number {
  let h = (ix * 374_761_393 + iy * 668_265_263 + seed * 1_442_695_041) | 0;
  h = ((h ^ (h >>> 13)) * 1_274_126_177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4_294_967_295;
}

function tileValueNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const ix0 = wrap(x0, period);
  const iy0 = wrap(y0, period);
  const ix1 = (ix0 + 1) % period;
  const iy1 = (iy0 + 1) % period;

  const a = hash2d(ix0, iy0, seed);
  const b = hash2d(ix1, iy0, seed);
  const c = hash2d(ix0, iy1, seed);
  const d = hash2d(ix1, iy1, seed);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

function tileVoronoi(u: number, v: number, period: number, seed: number, invert: boolean): number {
  const x = u * period;
  const y = v * period;
  const gx = Math.floor(x);
  const gy = Math.floor(y);
  const fx = x - gx;
  const fy = y - gy;
  let minDistSq = 4;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = wrap(gx + dx, period);
      const cy = wrap(gy + dy, period);
      const ox = dx + hash2d(cx, cy, seed) - fx;
      const oy = dy + hash2d(cx, cy, seed + 17) - fy;
      const dSq = ox * ox + oy * oy;
      if (dSq < minDistSq) {
        minDistSq = dSq;
      }
    }
  }
  const dist = clamp(Math.sqrt(minDistSq), 0, 1);
  return invert ? 1 - dist : dist;
}

function sampleNoiseChannel(u: number, v: number, spec: NoiseChannelSpec): number {
  const period = Math.round(clamp(spec.scale ?? 6, 2, 32));
  const seed = spec.seed ?? 1337;
  switch (spec.kind) {
    case 'white':
      return hash2d(Math.floor(u * 1024), Math.floor(v * 1024), seed);
    case 'simplex':
      return tileValueNoise(u, v, period, seed);
    case 'fbm': {
      const octaves = Math.round(clamp(spec.octaves ?? 3, 1, 4));
      let sum = 0;
      let amp = 0.55;
      let norm = 0;
      let freq = period;
      for (let o = 0; o < octaves; o++) {
        sum += tileValueNoise(u, v, freq, seed + o * 97) * amp;
        norm += amp;
        amp *= 0.5;
        freq *= 2;
      }
      return norm > 0 ? sum / norm : 0;
    }
    case 'voronoi':
      return tileVoronoi(u, v, period, seed, false);
    case 'worley':
      return tileVoronoi(u, v, period, seed, true);
  }
}

function bakeNoiseAtlas(doc: Document, id: string, spec: NoiseAtlasResource): BakedResource | null {
  if (!isRecord(spec.channels) || !isRecord(spec.channels.r)) {
    return null;
  }
  const size = NOISE_ATLAS_SIZES.has(spec.size) ? spec.size : 256;
  const layer = createLayer(doc, size, size);
  if (!layer) {
    return null;
  }
  const img = layer.g.createImageData(size, size);
  const data = img.data;
  const { r, g, b, a } = spec.channels;
  const chG = isRecord(g) ? g : undefined;
  const chB = isRecord(b) ? b : undefined;
  const chA = isRecord(a) ? a : undefined;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = (y * size + x) * 4;
      data[idx] = Math.round(sampleNoiseChannel(u, v, r) * 255);
      data[idx + 1] = chG ? Math.round(sampleNoiseChannel(u, v, chG) * 255) : data[idx]!;
      data[idx + 2] = chB ? Math.round(sampleNoiseChannel(u, v, chB) * 255) : data[idx]!;
      data[idx + 3] = chA ? Math.round(sampleNoiseChannel(u, v, chA) * 255) : 255;
    }
  }
  layer.g.putImageData(img, 0, 0);
  return {
    id,
    kind: spec.kind,
    canvas: layer.canvas,
    width: size,
    height: size,
    wrap: spec.wrap ?? 'repeat',
    filter: spec.filter ?? 'linear',
  };
}

/* -------------------------------------------------------------------------- */
/* Glyph Atlas Baker (`glyph-atlas`)                                          */
/* -------------------------------------------------------------------------- */

function bakeGlyphAtlas(doc: Document, id: string, spec: GlyphAtlasResource): BakedResource | null {
  const rawCharset = typeof spec.charset === 'string' ? spec.charset : '';
  const chars = Array.from(rawCharset.replace(/\s+/g, '')).slice(0, 64);
  const glyphs = chars.length > 0 ? chars : ['0', '1'];
  const cell = Math.round(clamp(spec.cellSize ?? 32, 16, 64));
  const cols = Math.min(8, glyphs.length);
  const rows = Math.ceil(glyphs.length / cols);
  const width = cols * cell;
  const height = rows * cell;
  const layer = createLayer(doc, width, height);
  if (!layer) {
    return null;
  }
  const { g } = layer;
  const weight = spec.weight === 'bold' ? '700' : '500';
  const fontFamily =
    (spec.font ? sanitizeFontStack(spec.font) : undefined) ?? THEME_FONT_STACKS.mono;
  g.font = `${weight} ${Math.round(cell * 0.72)}px ${fontFamily}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#ffffff';
  for (let i = 0; i < glyphs.length; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    g.fillText(glyphs[i]!, col * cell + cell / 2, row * cell + cell / 2);
  }
  return {
    id,
    kind: spec.kind,
    canvas: layer.canvas,
    width,
    height,
    wrap: spec.wrap ?? 'clamp',
    filter: spec.filter ?? 'linear',
  };
}

/* -------------------------------------------------------------------------- */
/* Pattern Tile Baker (`pattern-tile`)                                        */
/* -------------------------------------------------------------------------- */

function bakePatternTile(
  doc: Document,
  id: string,
  spec: PatternTileResource,
  ctx: EvalContext,
): BakedResource | null {
  const rawSize = typeof spec.size === 'number' && Number.isFinite(spec.size) ? spec.size : 16;
  const size = Math.max(8, Math.min(128, Math.round(rawSize)));
  const layer = createLayer(doc, size, size);
  if (!layer) {
    return null;
  }
  const { g } = layer;
  const primary = evaluateColorCss(spec.color, ctx);
  const secondary = spec.secondaryColor ? evaluateColorCss(spec.secondaryColor, ctx) : primary;
  const stroke = Math.max(0.5, spec.strokeWidth ?? 1);

  if (spec.style === 'dots') {
    g.fillStyle = primary;
    g.beginPath();
    g.arc(size / 2, size / 2, Math.max(0.75, spec.dotRadius ?? 1.4), 0, TAU);
    g.fill();
  } else if (spec.style === 'grid') {
    g.strokeStyle = primary;
    g.lineWidth = stroke;
    g.beginPath();
    g.moveTo(0.5, 0);
    g.lineTo(0.5, size);
    g.moveTo(0, 0.5);
    g.lineTo(size, 0.5);
    g.stroke();
  } else if (spec.style === 'scanlines') {
    g.fillStyle = primary;
    g.fillRect(0, 0, size, Math.max(1, Math.round(stroke)));
  } else if (spec.style === 'hex') {
    const r = size * 0.42;
    g.strokeStyle = primary;
    g.lineWidth = stroke;
    g.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i * TAU) / 6;
      const px = size / 2 + Math.cos(a) * r;
      const py = size / 2 + Math.sin(a) * r;
      if (i === 0) {
        g.moveTo(px, py);
      } else {
        g.lineTo(px, py);
      }
    }
    g.closePath();
    g.stroke();
  } else {
    // 'grain'
    const rand = createRandom(0x47_52_41_49);
    for (let i = 0; i < size * 4; i++) {
      g.fillStyle = i % 2 === 0 ? primary : secondary;
      g.fillRect(Math.floor(rand() * size), Math.floor(rand() * size), 1, 1);
    }
  }

  return {
    id,
    kind: spec.kind,
    canvas: layer.canvas,
    width: size,
    height: size,
    wrap: spec.wrap ?? 'repeat',
    filter: spec.filter ?? 'linear',
  };
}

/* -------------------------------------------------------------------------- */
/* Seeded 2D Vector Atlas Baker (`vector-atlas` + Shared `paintVectorOps`)    */
/* -------------------------------------------------------------------------- */

function channelPaintCss(op: VectorOp, ctx: EvalContext): string {
  const alpha = clamp(op.alpha ?? 1, 0, 1);
  const channel: AtlasChannel = op.channel ?? 'rgba';
  if (channel === 'r') {
    return `rgba(255, 0, 0, ${alpha.toFixed(3)})`;
  }
  if (channel === 'g') {
    return `rgba(0, 255, 0, ${alpha.toFixed(3)})`;
  }
  if (channel === 'b') {
    return `rgba(0, 0, 255, ${alpha.toFixed(3)})`;
  }
  if (channel === 'a') {
    return `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
  }
  if (op.color) {
    const [r, g, b, a] = evaluateColorRgba(op.color, ctx);
    return `rgba(${r}, ${g}, ${b}, ${(a * alpha).toFixed(3)})`;
  }
  return `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
}

function drawBranch(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  length: number,
  depth: number,
  spread: number,
  thickness: number,
): void {
  if (depth <= 0 || length < 2) {
    return;
  }
  const ex = x + Math.cos(angle) * length;
  const ey = y + Math.sin(angle) * length;
  g.lineWidth = Math.max(1, thickness);
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(ex, ey);
  g.stroke();
  drawBranch(g, ex, ey, angle - spread, length * 0.72, depth - 1, spread * 0.92, thickness * 0.72);
  drawBranch(g, ex, ey, angle + spread, length * 0.72, depth - 1, spread * 0.92, thickness * 0.72);
}

function safeFinite(raw: unknown, min: number, max: number, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? clamp(raw, min, max) : fallback;
}

/** Paints `VectorOp[]` onto any Canvas 2D context (shared by `vector-atlas` and `silhouette: vector`). */
export function paintVectorOps(
  g: CanvasRenderingContext2D,
  width: number,
  height: number,
  ops: readonly VectorOp[],
  ctx: EvalContext,
  baseSeed = 0x5c_0a_57_a1,
): void {
  if (!Array.isArray(ops)) {
    return;
  }
  const minDim = Math.max(1, Math.min(width, height));
  const bounded = ops.slice(0, MAX_VECTOR_OPS);
  for (let opIdx = 0; opIdx < bounded.length; opIdx++) {
    const op = bounded[opIdx];
    if (!op || typeof op !== 'object') {
      continue;
    }
    const paint = channelPaintCss(op, ctx);
    g.save();
    try {
      if (op.channel && op.channel !== 'rgba') {
        g.globalCompositeOperation = 'lighter';
      }
      g.fillStyle = paint;
      g.strokeStyle = paint;
      g.lineCap = 'round';
      g.lineJoin = 'round';

      if (
        op.op === 'path' &&
        typeof Path2D === 'function' &&
        typeof op.d === 'string' &&
        op.d.length <= MAX_PATH_D_LENGTH
      ) {
        const path = new Path2D(op.d);
        g.translate(safeFinite(op.x, -2, 2, 0) * width, safeFinite(op.y, -2, 2, 0) * height);
        const rot = safeFinite(op.rotation, -TAU * 4, TAU * 4, 0);
        if (rot !== 0) {
          g.rotate(rot);
        }
        const s = safeFinite(op.scale, 0.05, 8, 1);
        if (s !== 1) {
          g.scale(s, s);
        }
        if (op.fill !== false) {
          g.fill(path);
        }
        if (op.strokeWidth && op.strokeWidth > 0) {
          g.lineWidth = safeFinite(op.strokeWidth, 0.5, 32, 1);
          g.stroke(path);
        }
      } else if (op.op === 'ellipse') {
        g.beginPath();
        g.ellipse(
          safeFinite(op.x, -2, 2, 0.5) * width,
          safeFinite(op.y, -2, 2, 0.5) * height,
          safeFinite(op.rx, 0.001, 2, 0.1) * minDim,
          safeFinite(op.ry, 0.001, 2, 0.1) * minDim,
          safeFinite(op.rotation, -TAU * 4, TAU * 4, 0),
          0,
          TAU,
        );
        if (op.strokeWidth && op.strokeWidth > 0) {
          g.lineWidth = safeFinite(op.strokeWidth, 0.5, 32, 1);
          g.stroke();
        } else {
          g.fill();
        }
      } else if (op.op === 'frond') {
        const ox = safeFinite(op.x, -1, 2, 0) * width;
        const oy = safeFinite(op.y, -1, 2, 0) * height;
        const len = safeFinite(op.length, 0.02, 2, 0.4) * minDim;
        const bow = safeFinite(op.bow, -1, 1, 0.14);
        const droop = safeFinite(op.droop, -1, 1, 0.25);
        const count = Math.round(safeFinite(op.leaflets, 4, 48, 12));
        const angle = safeFinite(op.angle, -TAU * 4, TAU * 4, 0);
        const leafletScale = safeFinite(op.leafletLength, 0.005, 1, 0.1);
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);

        g.lineWidth = Math.max(1.5, minDim * 0.004);
        g.beginPath();
        for (let i = 0; i <= 16; i++) {
          const s = i / 16;
          const lx = len * s;
          const ly = 4 * bow * len * s * (1 - s);
          const px = ox + lx * cos - ly * sin;
          const py = oy + lx * sin + ly * cos;
          if (i === 0) {
            g.moveTo(px, py);
          } else {
            g.lineTo(px, py);
          }
        }
        g.stroke();

        for (let i = 1; i < count; i++) {
          const s = i / count;
          const lx = len * s;
          const ly = 4 * bow * len * s * (1 - s);
          const px = ox + lx * cos - ly * sin;
          const py = oy + lx * sin + ly * cos;
          const taper = Math.sin(s * Math.PI) ** 0.7;
          const leafLen = Math.max(1, leafletScale * minDim * taper);
          const leafW = Math.max(1.5, leafLen * 0.16);
          for (const side of [-1, 1] as const) {
            const leafAngle = angle + side * (1.05 - droop * s);
            g.save();
            g.translate(px, py);
            g.rotate(leafAngle);
            g.beginPath();
            g.ellipse(leafLen * 0.5, 0, leafLen * 0.5, leafW, 0, 0, TAU);
            g.fill();
            g.restore();
          }
        }
      } else if (op.op === 'branch') {
        drawBranch(
          g,
          safeFinite(op.x, -1, 2, 0.5) * width,
          safeFinite(op.y, -1, 2, 0.5) * height,
          safeFinite(op.angle, -TAU * 4, TAU * 4, -Math.PI / 2),
          safeFinite(op.length, 0.02, 2, 0.25) * minDim,
          Math.round(safeFinite(op.depth, 1, 6, 3)),
          safeFinite(op.spread, 0.05, 1.5, 0.45),
          safeFinite(op.thickness, 0.002, 0.1, 0.01) * minDim,
        );
      } else if (op.op === 'scatter') {
        const rand = createRandom((op.seed ?? baseSeed) + opIdx * 7919);
        const [bx0, by0, bx1, by1] = Array.isArray(op.bounds) ? op.bounds : [0, 0, 1, 1];
        const count = Math.round(safeFinite(op.count, 1, 120, 12));
        const sizeMin = safeFinite(op.sizeMin, 0.001, 0.5, 0.01);
        const sizeMax = safeFinite(op.sizeMax, sizeMin, 0.5, Math.max(sizeMin, 0.03));
        for (let i = 0; i < count; i++) {
          const px = (bx0 + rand() * (bx1 - bx0)) * width;
          const py = (by0 + rand() * (by1 - by0)) * height;
          const r = Math.max(0.5, (sizeMin + rand() * (sizeMax - sizeMin)) * minDim);
          const rot = i * GOLDEN_ANGLE;
          g.save();
          g.translate(px, py);
          g.rotate(rot);
          if (op.shape === 'circle') {
            g.beginPath();
            g.arc(0, 0, r, 0, TAU);
            g.fill();
          } else if (op.shape === 'ring') {
            g.lineWidth = Math.max(1, r * 0.25);
            g.beginPath();
            g.arc(0, 0, r, 0, TAU);
            g.stroke();
          } else if (op.shape === 'petal') {
            g.beginPath();
            g.ellipse(0, 0, r * 1.2, r * 0.55, 0, 0, TAU);
            g.fill();
          } else if (op.shape === 'star') {
            g.beginPath();
            for (let k = 0; k < 10; k++) {
              const rad = k % 2 === 0 ? r : r * 0.42;
              const a = (k * Math.PI) / 5;
              if (k === 0) {
                g.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
              } else {
                g.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
              }
            }
            g.closePath();
            g.fill();
          } else {
            // 'shell' — ribbed scallop fan.
            g.beginPath();
            g.moveTo(0, r * 0.6);
            g.arc(0, r * 0.6, r * 1.15, -Math.PI * 0.82, -Math.PI * 0.18);
            g.closePath();
            g.fill();
          }
          g.restore();
        }
      }
    } finally {
      g.restore();
    }
  }
}

function bakeVectorAtlas(
  doc: Document,
  id: string,
  spec: VectorAtlasResource,
  ctx: EvalContext,
): BakedResource | null {
  const size = VECTOR_ATLAS_SIZES.has(spec.size) ? spec.size : 256;
  const layer = createLayer(doc, size, size);
  if (!layer) {
    return null;
  }
  paintVectorOps(layer.g, size, size, spec.ops, ctx, spec.seed ?? 0x5c_0a_57_a1);
  return {
    id,
    kind: spec.kind,
    canvas: layer.canvas,
    width: size,
    height: size,
    wrap: spec.wrap ?? 'clamp',
    filter: spec.filter ?? 'linear',
  };
}

/** Bakes a single declarative `ResourceSpec` into an offscreen canvas. */
export function bakeResource(
  doc: Document,
  id: string,
  spec: ResourceSpec,
  ctx: EvalContext,
): BakedResource | null {
  if (!spec || typeof spec !== 'object') {
    return null;
  }
  switch (spec.kind) {
    case 'noise-atlas':
      return bakeNoiseAtlas(doc, id, spec);
    case 'glyph-atlas':
      return bakeGlyphAtlas(doc, id, spec);
    case 'pattern-tile':
      return bakePatternTile(doc, id, spec, ctx);
    case 'vector-atlas':
      return bakeVectorAtlas(doc, id, spec, ctx);
    default:
      return null;
  }
}

/** Bakes all theme `resources` into a map keyed by resource ID. */
export function bakeResourceSet(
  doc: Document,
  specs: Readonly<Record<string, ResourceSpec>>,
  ctx: EvalContext,
): Map<string, BakedResource> {
  const out = new Map<string, BakedResource>();
  for (const [id, spec] of Object.entries(specs)) {
    const baked = bakeResource(doc, id, spec, ctx);
    if (baked) {
      out.set(id, baked);
    }
  }
  return out;
}

/** Releases backing stores of all baked resources cleanly. */
export function releaseResourceSet(resources: ReadonlyMap<string, BakedResource>): void {
  for (const res of resources.values()) {
    res.canvas.width = 0;
    res.canvas.height = 0;
  }
}
