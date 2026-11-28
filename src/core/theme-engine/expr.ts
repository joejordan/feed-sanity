// Pure, zero-eval Color, Arithmetic, Guard, and Mood-Curve evaluator for `ThemeSpec`.
//
// Evaluates:
// - Arithmetic expressions (`+`, `-`, `*`, `/`, unary `-`, parens, `clamp`, `min`, `max`, `mod`)
//   over numbers, `$param.<key>`, and `$signal.<key>`
// - Color expressions: hex literals (`#rrggbb`), semantic palette tokens, `$param.*`,
//   `$signal.*`, and pure helpers `alpha(c, a)`, `mix(a, b, t)`, `rotate(c, deg)`, `scheme(dark, light)`
// - Cyclic and discrete mood curves (`kind: 'curve'`) and signal expressions (`kind: 'expr'`)

import type { ThemeColorScheme, ThemePalette } from '../theming/types';
import type {
  ColorExpr,
  ScalarExpr,
  SignalCurveSpec,
  SignalExprSpec,
  SignalSource,
  SignalSpec,
} from './types';
import { clamp } from '../theme-effects/digital-rain/math';
import { wrap } from '../theme-effects/renderers/canvas';
import { hexRgb, mixRgb, rgbCss, rotateHue } from '../theme-effects/renderers/palette';
import {
  hexWithAlpha,
  mixHex,
  normalizeHex,
  parseCssColor,
  rgbToHex,
  SUNLIGHT,
} from '../theming/color';

export interface EvalContext {
  readonly palette: ThemePalette | null;
  readonly scheme: ThemeColorScheme;
  readonly params: Readonly<Record<string, string | number | boolean>>;
  readonly signals: Readonly<Record<string, number | string>>;
}

interface ResolvedColor {
  readonly hex: string;
  readonly alpha: number;
}

const FALLBACK_PALETTE: Readonly<Record<ThemeColorScheme, ThemePalette>> = {
  dark: {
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
  },
  light: {
    colorScheme: 'light',
    background: '#f8fafc',
    surface: '#ffffff',
    surfaceAlt: '#f1f5f9',
    text: '#0f172a',
    textMuted: '#475569',
    border: '#cbd5e1',
    accent: '#2563eb',
    accentSecondary: '#ec4899',
    accentText: '#ffffff',
    danger: '#dc2626',
  },
};

function activePalette(ctx: EvalContext): ThemePalette {
  return ctx.palette ?? FALLBACK_PALETTE[ctx.scheme];
}

function splitTopLevelArgs(input: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (ch === ',' && depth === 0) {
      args.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail.length > 0) {
    args.push(tail);
  }
  return args;
}

/* -------------------------------------------------------------------------- */
/* Safe Recursive-Descent Arithmetic Evaluator (Zero Eval, Single Pass)       */
/* -------------------------------------------------------------------------- */

type MathToken =
  | { readonly kind: 'num'; readonly value: number }
  | { readonly kind: 'ref'; readonly name: string }
  | { readonly kind: 'ident'; readonly name: string }
  | { readonly kind: 'op'; readonly ch: '+' | '-' | '*' | '/' | '(' | ')' | ',' };

function tokenizeMath(input: string): MathToken[] | null {
  const tokens: MathToken[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (!ch || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (
      ch === '+' ||
      ch === '-' ||
      ch === '*' ||
      ch === '/' ||
      ch === '(' ||
      ch === ')' ||
      ch === ','
    ) {
      tokens.push({ kind: 'op', ch });
      i += 1;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let end = i + 1;
      while (end < input.length) {
        const c = input[end]!;
        if ((c >= '0' && c <= '9') || c === '.') {
          end += 1;
        } else {
          break;
        }
      }
      const val = Number.parseFloat(input.slice(i, end));
      if (!Number.isFinite(val)) {
        return null;
      }
      tokens.push({ kind: 'num', value: val });
      i = end;
      continue;
    }
    if (ch === '$') {
      let end = i + 1;
      while (end < input.length) {
        const c = input[end]!;
        if (
          (c >= 'a' && c <= 'z') ||
          (c >= 'A' && c <= 'Z') ||
          (c >= '0' && c <= '9') ||
          c === '_' ||
          c === '.'
        ) {
          end += 1;
        } else {
          break;
        }
      }
      tokens.push({ kind: 'ref', name: input.slice(i + 1, end) });
      i = end;
      continue;
    }
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      let end = i + 1;
      while (end < input.length) {
        const c = input[end]!;
        if (
          (c >= 'a' && c <= 'z') ||
          (c >= 'A' && c <= 'Z') ||
          (c >= '0' && c <= '9') ||
          c === '_'
        ) {
          end += 1;
        } else {
          break;
        }
      }
      tokens.push({ kind: 'ident', name: input.slice(i, end).toLowerCase() });
      i = end;
      continue;
    }
    return null;
  }
  return tokens;
}

function resolveRefNumber(name: string, ctx: EvalContext): number {
  if (name.startsWith('param.')) {
    const key = name.slice(6);
    const val = Object.hasOwn(ctx.params, key) ? ctx.params[key] : undefined;
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
    return val === true ? 1 : 0;
  }
  if (name.startsWith('signal.')) {
    const key = name.slice(7);
    const val = Object.hasOwn(ctx.signals, key) ? ctx.signals[key] : undefined;
    return typeof val === 'number' && Number.isFinite(val) ? val : 0;
  }
  return 0;
}

const MAX_SCALAR_EXPR_LENGTH = 256;
const MAX_MATH_DEPTH = 16;

function parseMathTokens(tokens: readonly MathToken[], ctx: EvalContext): number | null {
  let pos = 0;

  const peek = (): MathToken | undefined => tokens[pos];
  const isOp = (ch: string): boolean => {
    const tok = peek();
    return tok?.kind === 'op' && tok.ch === ch;
  };

  const parseAddSub = (depth: number): number | null => {
    if (depth > MAX_MATH_DEPTH) {
      return null;
    }
    let left = parseMulDiv(depth);
    if (left === null) {
      return null;
    }
    while (isOp('+') || isOp('-')) {
      const op = (tokens[pos] as Extract<MathToken, { kind: 'op' }>).ch;
      pos += 1;
      const right = parseMulDiv(depth);
      if (right === null) {
        return null;
      }
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseMulDiv = (depth: number): number | null => {
    let left = parseUnary(depth);
    if (left === null) {
      return null;
    }
    while (isOp('*') || isOp('/')) {
      const op = (tokens[pos] as Extract<MathToken, { kind: 'op' }>).ch;
      pos += 1;
      const right = parseUnary(depth);
      if (right === null) {
        return null;
      }
      if (op === '/') {
        left = Math.abs(right) < 1e-9 ? 0 : left / right;
      } else {
        left *= right;
      }
    }
    return left;
  };

  const parseUnary = (depth: number): number | null => {
    if (depth > MAX_MATH_DEPTH) {
      return null;
    }
    if (isOp('-')) {
      pos += 1;
      const inner = parseUnary(depth + 1);
      return inner === null ? null : -inner;
    }
    if (isOp('+')) {
      pos += 1;
      return parseUnary(depth + 1);
    }
    return parsePrimary(depth);
  };

  const parsePrimary = (depth: number): number | null => {
    if (depth > MAX_MATH_DEPTH) {
      return null;
    }
    const tok = peek();
    if (!tok) {
      return null;
    }
    if (tok.kind === 'num') {
      pos += 1;
      return tok.value;
    }
    if (tok.kind === 'ref') {
      pos += 1;
      return resolveRefNumber(tok.name, ctx);
    }
    if (tok.kind === 'ident') {
      pos += 1;
      if (!isOp('(')) {
        return null;
      }
      pos += 1;
      const args: number[] = [];
      if (!isOp(')')) {
        while (pos < tokens.length) {
          const arg = parseAddSub(depth + 1);
          if (arg === null) {
            return null;
          }
          args.push(arg);
          if (isOp(',')) {
            pos += 1;
          } else {
            break;
          }
        }
      }
      if (!isOp(')')) {
        return null;
      }
      pos += 1;
      switch (tok.name) {
        case 'clamp':
          return clamp(args[0] ?? 0, args[1] ?? 0, args[2] ?? 1);
        case 'min':
          return Math.min(args[0] ?? 0, args[1] ?? 0);
        case 'max':
          return Math.max(args[0] ?? 0, args[1] ?? 0);
        case 'abs':
          return Math.abs(args[0] ?? 0);
        case 'mod': {
          const m = args[1] ?? 1;
          return Math.abs(m) < 1e-9 ? 0 : wrap(args[0] ?? 0, m);
        }
        default:
          return null;
      }
    }
    if (tok.kind === 'op' && tok.ch === '(') {
      pos += 1;
      const inner = parseAddSub(depth + 1);
      if (inner === null || !isOp(')')) {
        return null;
      }
      pos += 1;
      return inner;
    }
    return null;
  };

  const result = parseAddSub(0);
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) {
    return null;
  }
  return result;
}

const MAX_MATH_CACHE = 512;
const MATH_TOKEN_CACHE = new Map<string, readonly MathToken[] | null>();
const SORTED_CURVE_STOPS = new WeakMap<
  SignalCurveSpec,
  readonly { readonly at: number; readonly value: number | ColorExpr }[]
>();

function getCachedMathTokens(input: string): readonly MathToken[] | null {
  const cached = MATH_TOKEN_CACHE.get(input);
  if (cached !== undefined) {
    return cached;
  }
  const tokens = tokenizeMath(input);
  if (MATH_TOKEN_CACHE.size >= MAX_MATH_CACHE) {
    MATH_TOKEN_CACHE.clear();
  }
  MATH_TOKEN_CACHE.set(input, tokens);
  return tokens;
}

/** Evaluates a numeric literal, `$param.*` / `$signal.*` ref, or safe arithmetic expression. */
export function evaluateScalar(
  expr: ScalarExpr | undefined,
  ctx: EvalContext,
  fallback = 0,
): number {
  if (typeof expr === 'number') {
    return Number.isFinite(expr) ? expr : fallback;
  }
  if (typeof expr !== 'string') {
    return fallback;
  }
  const trimmed = expr.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SCALAR_EXPR_LENGTH) {
    return fallback;
  }
  const tokens = getCachedMathTokens(trimmed);
  if (!tokens || tokens.length === 0) {
    return fallback;
  }
  return parseMathTokens(tokens, ctx) ?? fallback;
}

/* -------------------------------------------------------------------------- */
/* Color Expressions                                                          */
/* -------------------------------------------------------------------------- */

function lookupPaletteToken(token: string, ctx: EvalContext): ResolvedColor | null {
  const p = activePalette(ctx);
  switch (token) {
    case 'background':
    case 'bg':
      return { hex: p.background, alpha: 1 };
    case 'surface':
      return { hex: p.surface, alpha: 1 };
    case 'surfaceAlt':
    case 'surface-alt':
      return { hex: p.surfaceAlt, alpha: 1 };
    case 'text':
      return { hex: p.text, alpha: 1 };
    case 'textMuted':
    case 'text-muted':
      return { hex: p.textMuted, alpha: 1 };
    case 'border':
      return { hex: p.border, alpha: 1 };
    case 'accent':
      return { hex: p.accent, alpha: 1 };
    case 'accent2':
    case 'alt':
    case 'secondary':
      return { hex: p.accentSecondary ?? p.danger, alpha: 1 };
    case 'sun':
      return { hex: ctx.palette?.accentSecondary ?? SUNLIGHT[ctx.scheme], alpha: 1 };
    case 'accentText':
    case 'accent-text':
      return { hex: p.accentText, alpha: 1 };
    case 'danger':
      return { hex: p.danger, alpha: 1 };
    case 'white':
      return { hex: '#ffffff', alpha: 1 };
    case 'black':
      return { hex: '#000000', alpha: 1 };
    case 'transparent':
      return { hex: '#000000', alpha: 0 };
    default:
      return null;
  }
}

function parseColorAst(raw: string, ctx: EvalContext, depth: number): ResolvedColor {
  if (typeof raw !== 'string') {
    return { hex: activePalette(ctx).accent, alpha: 0 };
  }
  if (depth > 8) {
    return { hex: activePalette(ctx).accent, alpha: 1 };
  }
  const expr = raw.trim();
  if (expr.startsWith('$param.')) {
    const key = expr.slice(7);
    const val = Object.hasOwn(ctx.params, key) ? ctx.params[key] : undefined;
    if (typeof val === 'string') {
      return parseColorAst(val, ctx, depth + 1);
    }
  }
  if (expr.startsWith('$signal.')) {
    const key = expr.slice(8);
    const val = Object.hasOwn(ctx.signals, key) ? ctx.signals[key] : undefined;
    if (typeof val === 'string') {
      return parseColorAst(val, ctx, depth + 1);
    }
  }
  const token = lookupPaletteToken(expr, ctx);
  if (token) {
    return token;
  }
  const hex = normalizeHex(expr);
  if (hex) {
    return { hex, alpha: 1 };
  }
  const cssColor = parseCssColor(expr);
  if (cssColor) {
    return {
      hex: rgbToHex(cssColor.r, cssColor.g, cssColor.b),
      alpha: Number(clamp(cssColor.a, 0, 1).toFixed(3)),
    };
  }

  const open = expr.indexOf('(');
  if (open > 0 && expr.endsWith(')')) {
    const fn = expr.slice(0, open).trim().toLowerCase();
    const args = splitTopLevelArgs(expr.slice(open + 1, -1));

    if (fn === 'alpha' && args.length >= 2) {
      const base = parseColorAst(args[0] ?? 'accent', ctx, depth + 1);
      const a = clamp(evaluateScalar(args[1], ctx, 1), 0, 1);
      return { hex: base.hex, alpha: Number((base.alpha * a).toFixed(3)) };
    }
    if (fn === 'mix' && args.length >= 3) {
      const a = parseColorAst(args[0] ?? 'accent', ctx, depth + 1);
      const b = parseColorAst(args[1] ?? 'surface', ctx, depth + 1);
      const weight = clamp(evaluateScalar(args[2], ctx, 0.5), 0, 1);
      const mixed = mixHex(a.hex, b.hex, weight);
      const alpha = Number((a.alpha + (b.alpha - a.alpha) * weight).toFixed(3));
      return { hex: mixed, alpha };
    }
    if (fn === 'rotate' && args.length >= 2) {
      const base = parseColorAst(args[0] ?? 'accent', ctx, depth + 1);
      const deg = evaluateScalar(args[1], ctx, 0);
      const [r, g, b] = rotateHue(hexRgb(base.hex), deg);
      return { hex: rgbToHex(r, g, b), alpha: base.alpha };
    }
    if (fn === 'scheme' && args.length >= 2) {
      const chosen = ctx.scheme === 'light' ? (args[1] ?? 'accent') : (args[0] ?? 'accent');
      return parseColorAst(chosen, ctx, depth + 1);
    }
  }

  return { hex: activePalette(ctx).accent, alpha: 1 };
}

/** Evaluates any `ColorExpr` into a CSS color string (`#rrggbb`, `rgb(...)`, or `transparent`). */
export function evaluateColorCss(expr: ColorExpr, ctx: EvalContext): string {
  const resolved = parseColorAst(expr, ctx, 0);
  if (resolved.alpha <= 0) {
    return 'transparent';
  }
  if (resolved.alpha >= 0.999) {
    return resolved.hex;
  }
  return hexWithAlpha(resolved.hex, resolved.alpha);
}

/** Evaluates a `ColorExpr` into `[r, g, b, alpha]` (channels `0..255`, alpha `0..1`). */
export function evaluateColorRgba(
  expr: ColorExpr,
  ctx: EvalContext,
): readonly [number, number, number, number] {
  const resolved = parseColorAst(expr, ctx, 0);
  const [r, g, b] = hexRgb(resolved.hex);
  return [r, g, b, resolved.alpha];
}

/** Evaluates a `when` guard (`'dark'`, `'light'`, `'paramKey'`, `'!paramKey'`, `'key=val'`, `'key!=val'`). */
export function evaluateWhenGuard(when: string | undefined, ctx: EvalContext): boolean {
  if (!when) {
    return true;
  }
  const trimmed = when.trim();
  if (trimmed === 'dark') {
    return ctx.scheme === 'dark';
  }
  if (trimmed === 'light') {
    return ctx.scheme === 'light';
  }
  const neqIdx = trimmed.indexOf('!=');
  if (neqIdx > 0) {
    const key = trimmed.slice(0, neqIdx).trim();
    const expected = trimmed.slice(neqIdx + 2).trim();
    const val = Object.hasOwn(ctx.params, key) ? ctx.params[key] : undefined;
    return String(val ?? '') !== expected;
  }
  const eqIdx = trimmed.indexOf('=');
  if (eqIdx > 0) {
    const key = trimmed.slice(0, eqIdx).trim();
    const expected = trimmed.slice(eqIdx + 1).trim();
    const val = Object.hasOwn(ctx.params, key) ? ctx.params[key] : undefined;
    return String(val ?? '') === expected;
  }
  if (trimmed.startsWith('!')) {
    const key = trimmed.slice(1).trim();
    return !(Object.hasOwn(ctx.params, key) ? ctx.params[key] : undefined);
  }
  return Boolean(Object.hasOwn(ctx.params, trimmed) ? ctx.params[trimmed] : undefined);
}

/* -------------------------------------------------------------------------- */
/* Signal Evaluators (`kind: 'expr'` & `kind: 'curve'`)                       */
/* -------------------------------------------------------------------------- */

function readSignalSourceValue(
  source: SignalSource,
  builtins: Readonly<Record<string, number>>,
  params: Readonly<Record<string, string | number | boolean>>,
): number | string {
  if (source.startsWith('param.')) {
    const key = source.slice(6);
    const raw = Object.hasOwn(params, key) ? params[key] : undefined;
    if (typeof raw === 'boolean') {
      return raw ? 1 : 0;
    }
    return raw ?? 0;
  }
  return Object.hasOwn(builtins, source) ? (builtins[source] ?? 0) : 0;
}

/** Evaluates an arithmetic signal (`kind: 'expr'`) with optional modulo, clamp, and quantization. */
export function evaluateSignalExpr(spec: SignalExprSpec, ctx: EvalContext): number {
  let value = evaluateScalar(spec.expr, ctx, 0);
  if (spec.mod !== undefined && spec.mod > 0) {
    value = wrap(value, spec.mod);
  }
  if (spec.clamp) {
    value = clamp(value, spec.clamp[0], spec.clamp[1]);
  }
  if (spec.quantize !== undefined && spec.quantize > 0) {
    value = Math.round(value / spec.quantize) * spec.quantize;
  }
  return Number(value.toFixed(4));
}

/** Evaluates a keyframed scalar or color mood curve (`kind: 'curve'`). */
export function evaluateSignalCurve(
  spec: SignalCurveSpec,
  builtins: Readonly<Record<string, number>>,
  ctx: EvalContext,
): number | string {
  const emptyFallback = spec.output === 'color' ? activePalette(ctx).accent : 0;
  const stops = Array.isArray(spec.stops)
    ? spec.stops.filter((stop) => stop !== null && typeof stop === 'object')
    : [];
  if (stops.length === 0) {
    return emptyFallback;
  }
  const sourceVal = readSignalSourceValue(spec.from, builtins, ctx.params);

  if (typeof sourceVal === 'string') {
    const exact = stops.find((stop) => stop.at === sourceVal) ?? stops[0]!;
    return spec.output === 'color'
      ? evaluateColorCss(String(exact.value), ctx)
      : evaluateScalar(exact.value, ctx, 0);
  }

  let numericStops = SORTED_CURVE_STOPS.get(spec);
  if (!numericStops) {
    numericStops = stops
      .filter((stop): stop is { readonly at: number; readonly value: number | ColorExpr } => {
        return typeof stop.at === 'number' && Number.isFinite(stop.at);
      })
      .sort((a, b) => a.at - b.at);
    SORTED_CURVE_STOPS.set(spec, numericStops);
  }

  if (numericStops.length === 0) {
    return emptyFallback;
  }
  const first = numericStops[0]!;
  const last = numericStops.at(-1)!;
  const pos = spec.wrap ? wrap(sourceVal, 1) : clamp(sourceVal, first.at, last.at);

  let lo = first;
  let hi = last;
  let frac = 0;

  if (pos <= first.at || pos >= last.at) {
    if (spec.wrap && numericStops.length > 1) {
      lo = last;
      hi = first;
      const span = 1 - last.at + first.at;
      const offset = pos <= first.at ? pos + (1 - last.at) : pos - last.at;
      frac = span > 0 ? offset / span : 0;
    } else {
      lo = pos <= first.at ? first : last;
      hi = lo;
    }
  } else {
    for (let i = 0; i < numericStops.length - 1; i++) {
      const a = numericStops[i]!;
      const b = numericStops[i + 1]!;
      if (pos >= a.at && pos <= b.at) {
        lo = a;
        hi = b;
        const span = b.at - a.at;
        frac = span > 0 ? (pos - a.at) / span : 0;
        break;
      }
    }
  }

  if (spec.output === 'color') {
    const a = evaluateColorRgba(String(lo.value), ctx);
    const b = evaluateColorRgba(String(hi.value), ctx);
    const rgb = mixRgb([a[0], a[1], a[2]], [b[0], b[1], b[2]], frac);
    const alpha = a[3] + (b[3] - a[3]) * frac;
    return alpha >= 0.999 ? rgbToHex(rgb[0], rgb[1], rgb[2]) : rgbCss(rgb, alpha);
  }

  const aVal = evaluateScalar(lo.value, ctx, 0);
  const bVal = evaluateScalar(hi.value, ctx, 0);
  return Number((aVal + (bVal - aVal) * frac).toFixed(4));
}

/** Resolves all declared theme `signals` (plus builtins) into a flat value record. */
export function evaluateAllSignals(
  specs: Readonly<Record<string, SignalSpec>>,
  builtins: Readonly<Record<string, number>>,
  baseCtx: Omit<EvalContext, 'signals'>,
): Record<string, number | string> {
  const resolved: Record<string, number | string> = { ...builtins };
  const ctx: EvalContext = { ...baseCtx, signals: resolved };
  for (const [key, spec] of Object.entries(specs)) {
    resolved[key] =
      spec.kind === 'expr'
        ? evaluateSignalExpr(spec, ctx)
        : evaluateSignalCurve(spec, builtins, ctx);
  }
  return resolved;
}
