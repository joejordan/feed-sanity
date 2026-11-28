// Unified GLSL ES 1.00 / ES 3.00 static validator, WebGL 2 preamble builder,
// expanded shader stdlib, and exact user-line error rewriting.

import type { GlslVersion, ThemeParamSpec } from './types';
import {
  buildWebgl2FragmentHeader,
  GLSL_NOISE,
  GLSL_PRECISION,
  GLSL_SHADER_HELPERS,
} from '../theme-effects/renderers/webgl';
import {
  MAX_CUSTOM_SHADER_BYTES,
  MAX_SHADER_CLICKS,
  MAX_SHADER_LOOP_ITERATIONS,
  STANDARD_SHADER_UNIFORMS,
} from '../theme-effects/scene-schema';

const ENGINE_STDLIB_HELPERS: ReadonlyArray<{
  readonly name: string;
  readonly defRe: RegExp;
  readonly code: string;
}> = [
  {
    name: 'fbm2',
    defRe: /\bfloat\s+fbm2\s*\(/,
    code: `float fbm2(vec2 p) {
  float a = snoise(p) * 0.65;
  p = mat2(1.62, 1.18, -1.18, 1.62) * p;
  return a + snoise(p) * 0.35;
}`,
  },
  {
    name: 'hash22',
    defRe: /\bvec2\s+hash22\s*\(/,
    code: `vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}`,
  },
  {
    name: 'voronoi',
    defRe: /\bfloat\s+voronoi\s*\(/,
    code: `float voronoi(vec2 x) {
  vec2 n = floor(x);
  vec2 f = fract(x);
  float md = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 p = n + g;
      vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
      p3 += dot(p3, p3.yzx + 33.33);
      vec2 o = fract((p3.xx + p3.yz) * p3.zy);
      vec2 r = g + o - f;
      md = min(md, dot(r, r));
    }
  }
  return sqrt(md);
}`,
  },
  {
    name: 'iqPalette',
    defRe: /\bvec3\s+iqPalette\s*\(/,
    code: `vec3 iqPalette(float t, vec3 a, vec3 b, vec3 c, vec3 d) {
  return a + b * cos(6.2831853 * (c * t + d));
}`,
  },
  {
    name: 'sdCircle',
    defRe: /\bfloat\s+sdCircle\s*\(/,
    code: `float sdCircle(vec2 p, float r) {
  return length(p) - r;
}`,
  },
  {
    name: 'sdBox',
    defRe: /\bfloat\s+sdBox\s*\(/,
    code: `float sdBox(vec2 p, vec2 b) {
  vec2 d = abs(p) - b;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}`,
  },
  {
    name: 'sdSegment',
    defRe: /\bfloat\s+sdSegment\s*\(/,
    code: `float sdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);
  return length(pa - ba * h);
}`,
  },
];

/**
 * Extra pure GLSL ES 1.00/3.00 helpers injected into unified Theme Engine shaders:
 * 2-octave FBM, 2D Voronoi, IQ cosine palette, and common 2D SDFs.
 */
export const GLSL_ENGINE_STDLIB = ENGINE_STDLIB_HELPERS.map((h) => h.code).join('\n');

/** Extended standard uniforms beyond `STANDARD_SHADER_UNIFORMS` (`u_lunarTide`, `u_typing`). */
export const EXTRA_ENGINE_UNIFORMS = [
  ['lunarTide', 'float'],
  ['typing', 'float'],
] as const;

export const ALL_ENGINE_STANDARD_UNIFORMS = [
  ...STANDARD_SHADER_UNIFORMS,
  ...EXTRA_ENGINE_UNIFORMS,
] as const;

export type EngineStandardUniformName = (typeof ALL_ENGINE_STANDARD_UNIFORMS)[number][0];

export interface GlslValidationResult {
  readonly ok: boolean;
  readonly source: string;
  readonly entrypoint: 'main' | 'mainImage' | null;
  readonly glslVersion: GlslVersion;
  readonly errors: readonly string[];
}

export interface BuiltFragmentProgram {
  readonly source: string;
  readonly preambleLines: number;
  readonly targetVersion: GlslVersion;
}

const TEXT_ENCODER = new TextEncoder();
const FOR_INIT_RE = /^(?:int\s+)?([a-zA-Z_]\w*)\s*=\s*(-?\d+)$/;
const FOR_COND_RE = /^([a-zA-Z_]\w*)\s*(<=|<|>=|>)\s*(-?\d+)$/;
const FOR_STEP_RE = /^([a-zA-Z_]\w*)\s*(\+\+|--|\+=\s*(\d+)|-=\s*(\d+))$/;

function stripComments(source: string): string {
  const chunks: string[] = [];
  let start = 0;
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      if (i > start) {
        chunks.push(source.slice(start, i));
      }
      const eol = source.indexOf('\n', i + 2);
      if (eol === -1) {
        start = source.length;
        break;
      }
      chunks.push('\n');
      i = eol + 1;
      start = i;
      continue;
    }
    if (ch === '/' && next === '*') {
      if (i > start) {
        chunks.push(source.slice(start, i));
      }
      const close = source.indexOf('*/', i + 2);
      if (close === -1) {
        start = source.length;
        break;
      }
      // Preserve newline count so line-number diagnostics remain accurate.
      const commentSlice = source.slice(i, close + 2);
      chunks.push(commentSlice.replace(/[^\n]/g, ' '));
      i = close + 2;
      start = i;
      continue;
    }
    i += 1;
  }
  if (start < source.length) {
    chunks.push(source.slice(start));
  }
  return chunks.join('');
}

const MAX_LOOP_BOUND_ABS = 10_000;
const MAX_LOOP_NESTING_DEPTH = 2;
const MAX_NESTED_LOOP_PRODUCT = 4096;

function findBalancedHeader(
  code: string,
  openParen: number,
): { readonly header: string; readonly closeParen: number } | null {
  let depth = 1;
  let i = openParen + 1;
  while (i < code.length && depth > 0) {
    const ch = code[i];
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return { header: code.slice(openParen + 1, i), closeParen: i };
      }
    }
    i += 1;
  }
  return null;
}

function findLoopBodyRange(
  code: string,
  afterHeader: number,
): { readonly start: number; readonly end: number } | null {
  let i = afterHeader;
  while (i < code.length && /\s/.test(code[i]!)) {
    i += 1;
  }
  if (i >= code.length) {
    return null;
  }
  if (code[i] === '{') {
    let depth = 1;
    const start = i + 1;
    i += 1;
    while (i < code.length && depth > 0) {
      if (code[i] === '{') {
        depth += 1;
      } else if (code[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          return { start, end: i };
        }
      }
      i += 1;
    }
    return null;
  }
  const semi = code.indexOf(';', i);
  if (semi === -1) {
    return null;
  }
  const stmt = code.slice(i, semi);
  // Reject braceless compound bodies (e.g. `for (...) if (c) { a = 1; i = 0; }` or `for (...) for (...)`)
  // so nested loops and loop-counter mutations can never hide past the first semicolon.
  if (stmt.includes('{') || /\b(?:if|else|for|while|do|switch)\b/.test(stmt)) {
    return null;
  }
  return { start: i, end: semi };
}

function bodyMutatesIdent(body: string, ident: string): boolean {
  const escaped = ident.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const assignOrPost = new RegExp(`\\b${escaped}\\s*(?:[+\\-*/%&|^]?=(?!=)|\\+\\+|--)`);
  const preIncDec = new RegExp(`(?:\\+\\+|--)\\s*${escaped}\\b`);
  return assignOrPost.test(body) || preIncDec.test(body);
}

function checkBoundedLoops(code: string, errors: string[]): void {
  const forStartRe = /\bfor\s*\(/g;
  const activeStack: Array<{ readonly bodyEnd: number; readonly iterations: number }> = [];
  let match = forStartRe.exec(code);
  while (match !== null) {
    while (activeStack.length > 0 && activeStack.at(-1)!.bodyEnd <= match.index) {
      activeStack.pop();
    }
    const openParen = match.index + match[0].length - 1;
    const parsedHeader = findBalancedHeader(code, openParen);
    const clauses = parsedHeader?.header.split(';').map((part) => part.trim());
    if (!parsedHeader || !clauses || clauses.length !== 3) {
      errors.push(
        'Shader for-loop must use a bounded literal integer header (for (int i = 0; i < N; i++)).',
      );
      return;
    }
    const initMatch = clauses[0]?.match(FOR_INIT_RE);
    const condMatch = clauses[1]?.match(FOR_COND_RE);
    const stepMatch = clauses[2]?.match(FOR_STEP_RE);
    if (!initMatch || !condMatch || !stepMatch) {
      errors.push(
        'Shader for-loop must use a bounded literal integer header (for (int i = 0; i < N; i++)).',
      );
      return;
    }
    const ident = initMatch[1]!;
    if (condMatch[1] !== ident || stepMatch[1] !== ident) {
      errors.push('Shader for-loop counter variable must match across init, condition, and step.');
      return;
    }
    const start = Number.parseInt(initMatch[2] ?? '0', 10);
    const op = condMatch[2] ?? '<';
    const end = Number.parseInt(condMatch[3] ?? '0', 10);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      Math.abs(start) > MAX_LOOP_BOUND_ABS ||
      Math.abs(end) > MAX_LOOP_BOUND_ABS
    ) {
      errors.push(`Shader for-loop bounds must be within ±${MAX_LOOP_BOUND_ABS}.`);
      return;
    }
    const stepToken = stepMatch[2] ?? '++';
    const isInc = stepToken === '++' || stepToken.startsWith('+=');
    const stepMag =
      stepToken === '++' || stepToken === '--'
        ? 1
        : Number.parseInt(stepMatch[3] ?? stepMatch[4] ?? '0', 10);
    const validDir =
      (isInc && (op === '<' || op === '<=')) || (!isInc && (op === '>' || op === '>='));
    if (!validDir || stepMag <= 0) {
      errors.push('Shader for-loop must step monotonically toward its bound.');
      return;
    }
    const delta = isInc ? end - start : start - end;
    const inclusive = op === '<=' || op === '>=';
    const iterations =
      delta < 0 || (delta === 0 && !inclusive)
        ? 0
        : Math.floor((delta - (inclusive ? 0 : 1)) / stepMag) + 1;
    if (iterations > MAX_SHADER_LOOP_ITERATIONS) {
      errors.push(
        `Shader for-loop (${iterations} iterations) exceeds the ${MAX_SHADER_LOOP_ITERATIONS} iteration safety cap.`,
      );
      return;
    }

    const bodyRange = findLoopBodyRange(code, parsedHeader.closeParen + 1);
    if (!bodyRange) {
      errors.push('Shader for-loop body must be a simple statement or enclosed in braces { ... }.');
      return;
    }
    const bodyText = code.slice(bodyRange.start, bodyRange.end);
    if (bodyMutatesIdent(bodyText, ident)) {
      errors.push(`Shader for-loop cannot mutate loop counter "${ident}" inside its body.`);
      return;
    }
    activeStack.push({ bodyEnd: bodyRange.end, iterations: Math.max(1, iterations) });
    if (activeStack.length > MAX_LOOP_NESTING_DEPTH) {
      errors.push(
        `Shader for-loop nesting exceeds the maximum depth of ${MAX_LOOP_NESTING_DEPTH}.`,
      );
      return;
    }
    const product = activeStack.reduce((acc, entry) => acc * entry.iterations, 1);
    if (product > MAX_NESTED_LOOP_PRODUCT) {
      errors.push(
        `Nested shader for-loops (${product} combined iterations) exceed the ${MAX_NESTED_LOOP_PRODUCT} iteration safety cap.`,
      );
      return;
    }
    match = forStartRe.exec(code);
  }
}

/** Statically validates a GLSL ES 1.00 or ES 3.00 fragment shader before GPU compilation. */
export function validateGlslFragment(
  raw: unknown,
  glslVersion: GlslVersion = 100,
): GlslValidationResult {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      source: '',
      entrypoint: null,
      glslVersion,
      errors: ['fragment must be a GLSL source string.'],
    };
  }
  const source = raw
    .replace(/\r\n?|\f/g, '\n')
    .replace(/\0/g, '')
    .trim();
  const errors: string[] = [];

  if (source.length === 0) {
    return {
      ok: false,
      source: '',
      entrypoint: null,
      glslVersion,
      errors: ['fragment cannot be empty.'],
    };
  }
  if (TEXT_ENCODER.encode(source).byteLength > MAX_CUSTOM_SHADER_BYTES) {
    return {
      ok: false,
      source: '',
      entrypoint: null,
      glslVersion,
      errors: [`fragment exceeds the ${MAX_CUSTOM_SHADER_BYTES / 1024} KB limit.`],
    };
  }

  const stripped = stripComments(source);
  if (stripped.includes('\\')) {
    errors.push('fragment cannot contain backslash line continuations.');
  }
  if (/^\s*#/m.test(stripped)) {
    errors.push(
      'fragment cannot use preprocessor directives (#version, #extension, #define, etc.).',
    );
  }
  if (/\bwhile\s*\(/.test(stripped) || /\bdo\s*\{/.test(stripped)) {
    errors.push('fragment cannot use while/do loops (use bounded for loops instead).');
  }
  if (/\bgl_FragDepth(?:EXT)?\b|\bgl_FragData\b/.test(stripped)) {
    errors.push('fragment cannot write to gl_FragDepth or gl_FragData.');
  }
  checkBoundedLoops(stripped, errors);

  const hasMain = /\bvoid\s+main\s*\(\s*(?:void\s*)?\)/.test(stripped);
  const hasMainImage = /\bvoid\s+mainImage\s*\(/.test(stripped);
  let entrypoint: 'main' | 'mainImage' | null = null;
  if (hasMain) {
    entrypoint = 'main';
  } else if (hasMainImage) {
    entrypoint = 'mainImage';
  } else {
    errors.push(
      'fragment must define void mainImage(out vec4 fragColor, in vec2 fragCoord) or void main().',
    );
  }

  return { ok: errors.length === 0, source, entrypoint, glslVersion, errors };
}

function formatUniformDecl(name: string, type: string): string {
  const arrayStart = type.indexOf('[');
  if (arrayStart !== -1) {
    return `uniform ${type.slice(0, arrayStart)} u_${name}${type.slice(arrayStart)};`;
  }
  return `uniform ${type} u_${name};`;
}

export interface BuildFragmentOptions {
  readonly fragment: string;
  readonly glslVersion?: GlslVersion;
  /** Target WebGL context capability (`300` for WebGL 2, `100` for WebGL 1 fallback). */
  readonly targetVersion: GlslVersion;
  readonly params?: readonly ThemeParamSpec[];
  readonly signalUniforms?: ReadonlyArray<readonly [string, 'float' | 'vec3']>;
  readonly textureUniforms?: readonly string[];
  readonly hasPrevFrame?: boolean;
}

export const SAFE_GLSL_IDENT_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,23}$/;
const RESERVED_ENGINE_UNIFORMS: ReadonlySet<string> = new Set([
  ...ALL_ENGINE_STANDARD_UNIFORMS.map(([name]) => name),
  'prev',
]);

/** Returns true when `name` is a safe, non-reserved GLSL uniform identifier. */
export function isSafeGlslUniformKey(name: string): boolean {
  return SAFE_GLSL_IDENT_RE.test(name) && !RESERVED_ENGINE_UNIFORMS.has(name);
}

/**
 * Compiles a validated user fragment shader into a complete WebGL 2 (ES 3.00)
 * or WebGL 1 (ES 1.00) program source, automatically shimming ES 1.00 / Shadertoy
 * syntax when targeting WebGL 2 and returning exact `preambleLines` for diagnostics.
 */
export function buildEngineFragmentProgram(
  options: BuildFragmentOptions,
): BuiltFragmentProgram | null {
  const sourceVersion = options.glslVersion ?? 100;
  // An explicit ES 3.00 shader cannot run on a WebGL 1 context.
  if (sourceVersion === 300 && options.targetVersion === 100) {
    return null;
  }
  const checked = validateGlslFragment(options.fragment, sourceVersion);
  if (!checked.ok || !checked.entrypoint) {
    return null;
  }

  const isWebgl2 = options.targetVersion === 300;
  const stdDecls = ALL_ENGINE_STANDARD_UNIFORMS.map(([name, type]) =>
    formatUniformDecl(name, type),
  );
  const paramDecls = (options.params ?? [])
    .filter((param) => param.kind !== 'string' && isSafeGlslUniformKey(param.key))
    .map((param) =>
      param.kind === 'color' ? `uniform vec3 u_${param.key};` : `uniform float u_${param.key};`,
    );
  const signalDecls = (options.signalUniforms ?? [])
    .filter(([name]) => SAFE_GLSL_IDENT_RE.test(name))
    .map(([name, type]) => `uniform ${type} u_sig_${name};`);
  const texNames = new Set(
    (options.textureUniforms ?? []).filter((name) => isSafeGlslUniformKey(name)),
  );
  if (options.hasPrevFrame) {
    texNames.add('prev');
  }
  const texDecls = Array.from(texNames).map((name) => `uniform sampler2D u_${name};`);

  const strippedSource = stripComments(checked.source);
  const userDeclaresFragOut =
    isWebgl2 &&
    sourceVersion === 300 &&
    checked.entrypoint === 'main' &&
    /\bout\b[^;]*\bvec4\b/.test(strippedSource);
  let headerLines: string[];
  if (isWebgl2) {
    headerLines = [...buildWebgl2FragmentHeader(sourceVersion === 100)];
    if (userDeclaresFragOut) {
      headerLines = headerLines.filter((line) => line !== 'out vec4 fs_fragColor;');
    }
  } else {
    headerLines = [GLSL_PRECISION.trim()];
  }

  const stdlibChunks = ENGINE_STDLIB_HELPERS.filter((h) => !h.defRe.test(strippedSource)).map(
    (h) => h.code,
  );
  const preamble = [
    ...headerLines,
    ...stdDecls,
    ...paramDecls,
    ...signalDecls,
    ...texDecls,
    GLSL_NOISE.trim(),
    GLSL_SHADER_HELPERS.trim(),
    ...stdlibChunks,
  ].join('\n');

  const preambleLines = preamble.split('\n').length;
  const outVar = isWebgl2 ? 'fs_fragColor' : 'gl_FragColor';
  const epilogue =
    checked.entrypoint === 'mainImage'
      ? `\nvoid main() {\n  vec4 fragColor = vec4(0.0);\n  mainImage(fragColor, gl_FragCoord.xy);\n  ${outVar} = fragColor;\n}\n`
      : '';

  return {
    source: `${preamble}\n${checked.source}${epilogue}`,
    preambleLines,
    targetVersion: options.targetVersion,
  };
}

/** Rewrites WebGL shader compiler error log line numbers back to the author's source lines. */
export function rewriteGlslErrorLog(
  rawLog: string,
  preambleLines: number,
): {
  readonly message: string;
  readonly line?: number;
} {
  let firstUserLine: number | undefined;
  const rewritten = rawLog.replace(/\b(\d+):(\d+)\b/g, (full, fileIdx, lineStr) => {
    const rawLine = Number.parseInt(lineStr, 10);
    if (!Number.isFinite(rawLine) || rawLine <= preambleLines) {
      return full;
    }
    const userLine = rawLine - preambleLines;
    if (firstUserLine === undefined) {
      firstUserLine = userLine;
    }
    return `${fileIdx}:${userLine}`;
  });
  return {
    message: rewritten.trim(),
    ...(firstUserLine === undefined ? {} : { line: firstUserLine }),
  };
}

export const ENGINE_MAX_CLICKS = MAX_SHADER_CLICKS;
