// Declarative WAAPI Interaction Emitter Compiler & ShadowRoot Runtime.
//
// Replaces 8 hardcoded click-effect branches with one data-driven burst engine:
// - Pre-compiles deterministic `Keyframe[]` on theme load (zero per-click randomness)
// - Runs inside an isolated ShadowRoot (zero host MutationObserver / style churn)
// - Strictly Trusted Types safe (DOM APIs + inline cssText only, zero innerHTML)
// - Respects `prefers-reduced-motion`, caps active nodes (`<= 24`), and supports
//   `click` (interactive targets), `marginClick` (non-selection), and `keyPulse`.

import type { ThemeColorScheme, ThemePalette } from '../theming/types';
import type { EvalContext } from './expr';
import type { EmitterGroupSpec, InteractionSpec } from './types';
import { OWN_ATTR } from '../surface';
import { clamp, GOLDEN_ANGLE } from '../theme-effects/digital-rain/math';
import { getClickParamSpecs, resolveEffectParams } from '../theme-effects/param-specs';
import { THEME_FONT_STACKS } from '../theming/types';
import { evaluateColorCss, evaluateScalar, evaluateWhenGuard } from './expr';
import { MAX_EMITTER_GROUPS } from './types';

export const CLICK_FX_OWN_VALUE = 'theme-click-fx';
export const MAX_ACTIVE_NODES = 24;
export const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const SELECTION_DRAG_THRESHOLD_PX = 6;
const GESTURE_DRAG_THRESHOLD_PX = 24;
const SELECTION_HIT_PADDING_PX = 16;

interface MarginDownState {
  readonly x: number;
  readonly y: number;
  readonly hasSelection: boolean;
  readonly anchorNode: Node | null | undefined;
  readonly anchorOffset: number;
  readonly focusNode: Node | null | undefined;
  readonly focusOffset: number;
  readonly selectedText: string | undefined;
}

function captureMarginDown(doc: Document, x: number, y: number): MarginDownState {
  const selection = doc.getSelection?.();
  if (!selection || selection.isCollapsed) {
    return {
      x,
      y,
      hasSelection: false,
      anchorNode: undefined,
      anchorOffset: 0,
      focusNode: undefined,
      focusOffset: 0,
      selectedText: undefined,
    };
  }
  // Prefer O(1) endpoint snapshot to avoid forcing layout via Selection.toString() on pointerdown;
  // fall back to text comparison only when endpoint properties are absent (minimal test mocks).
  if (selection.anchorNode !== undefined) {
    return {
      x,
      y,
      hasSelection: true,
      anchorNode: selection.anchorNode,
      anchorOffset: selection.anchorOffset,
      focusNode: selection.focusNode,
      focusOffset: selection.focusOffset,
      selectedText: undefined,
    };
  }
  return {
    x,
    y,
    hasSelection: true,
    anchorNode: undefined,
    anchorOffset: 0,
    focusNode: undefined,
    focusOffset: 0,
    selectedText: selection.toString(),
  };
}

function isPointNearSelection(selection: Selection, clientX: number, clientY: number): boolean {
  if (selection.rangeCount <= 0) {
    return false;
  }
  const rect = selection.getRangeAt(0).getBoundingClientRect?.();
  // Unmeasured/synthetic ranges (e.g. JSDOM/Happy-DOM) have zero rects; conservatively suppress.
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return true;
  }
  return (
    clientX >= rect.left - SELECTION_HIT_PADDING_PX &&
    clientX <= rect.right + SELECTION_HIT_PADDING_PX &&
    clientY >= rect.top - SELECTION_HIT_PADDING_PX &&
    clientY <= rect.bottom + SELECTION_HIT_PADDING_PX
  );
}

function shouldSuppressMarginClick(
  selection: Selection | null | undefined,
  down: MarginDownState | null,
  clientX: number,
  clientY: number,
): boolean {
  const dragDist = down === null ? 0 : Math.hypot(clientX - down.x, clientY - down.y);
  if (dragDist > GESTURE_DRAG_THRESHOLD_PX) {
    return true;
  }
  if (!selection || selection.isCollapsed) {
    return false;
  }
  if (dragDist > SELECTION_DRAG_THRESHOLD_PX) {
    return true;
  }
  if (
    down?.hasSelection &&
    selection.anchorNode !== undefined &&
    down.anchorNode !== undefined &&
    selection.anchorNode === down.anchorNode &&
    selection.anchorOffset === down.anchorOffset &&
    selection.focusNode === down.focusNode &&
    selection.focusOffset === down.focusOffset
  ) {
    return false;
  }
  const rawText = selection.toString();
  if (rawText.trim().length === 0) {
    return false;
  }
  if (down !== null && down.selectedText !== undefined && rawText === down.selectedText) {
    return false;
  }
  return isPointNearSelection(selection, clientX, clientY);
}

const INTERACTIVE_TAGS = new Set([
  'button',
  'a',
  'input',
  'textarea',
  'select',
  'summary',
  'label',
]);

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'tab',
  'menuitem',
  'menuitemradio',
  'menuitemcheckbox',
  'option',
  'checkbox',
  'radio',
  'switch',
  'combobox',
  'textbox',
]);

/** True when the event's composed path (including shadow roots) hits an interactive element. */
export function isInteractiveClickTarget(event: Event): boolean {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  const nodes = path.length > 0 ? path : [event.target];
  for (const entry of nodes) {
    const node = entry as Partial<Element> | null;
    if (!node || typeof node.getAttribute !== 'function' || typeof node.localName !== 'string') {
      continue;
    }
    if (node.localName === 'body') {
      return false;
    }
    if (INTERACTIVE_TAGS.has(node.localName)) {
      return true;
    }
    const role = node.getAttribute('role');
    if (role !== null && INTERACTIVE_ROLES.has(role)) {
      return true;
    }
    if (node.getAttribute('contenteditable') === 'true') {
      return true;
    }
  }
  return false;
}

const DEFAULT_GLYPHS = 'ｱｳｶｷﾈ017Ξλ';

/* -------------------------------------------------------------------------- */
/* Declarative Built-In Emitter Presets (Replacing 8 Hardcoded Branches)      */
/* -------------------------------------------------------------------------- */

export const EMITTER_PRESETS: Readonly<Record<string, InteractionSpec>> = {
  none: {},
  ripple: {
    click: [
      {
        shape: 'ring',
        layout: 'center',
        motion: 'expand',
        count: 1,
        size: '64 * $param.scale',
        duration: 320,
        borderWidth: 1.25,
        glow: 6,
        colors: ['alpha(accent, 0.9)'],
      },
    ],
  },
  'glow-pulse': {
    click: [
      {
        shape: 'orb',
        layout: 'center',
        motion: 'expand',
        count: 1,
        size: '48 * $param.scale',
        duration: 360,
        colors: ['accent'],
      },
    ],
  },
  spark: {
    click: [
      {
        shape: 'spark',
        layout: 'radial',
        motion: 'radiate',
        count: '$param.count',
        size: 5,
        spread: '24 * $param.scale',
        duration: 300,
        colors: ['accent', 'accent', 'accent', 'alpha(text, 0.85)'],
      },
    ],
  },
  'matrix-burst': {
    cascadeBackdrop: true,
    marginClick: { cascadeBackdrop: true },
    click: [
      {
        shape: 'glyph',
        layout: 'fan',
        motion: 'drift-up',
        count: 5,
        size: 11,
        spread: 22,
        duration: 380,
        glyphs: '$param.glyphs',
        colors: ['accent', 'alpha(text, 0.85)'],
      },
    ],
  },
  supernova: {
    click: [
      {
        when: 'style!=embers',
        shape: 'ring',
        layout: 'center',
        motion: 'expand',
        count: 1,
        size: '54 * $param.scale',
        duration: 360,
        borderWidth: 1.5,
        glow: 6,
        colors: ['alpha(accent, 0.95)'],
      },
      {
        when: 'style!=embers',
        shape: 'ring',
        layout: 'center',
        motion: 'expand',
        count: 1,
        size: '84 * $param.scale',
        duration: 430,
        borderWidth: 1,
        glow: 8,
        colors: ['alpha(accent2, 0.8)'],
      },
      {
        when: 'style!=rings',
        shape: 'orb',
        layout: 'radial',
        motion: 'orbit',
        count: 6,
        size: 'max(3, 4 * $param.scale)',
        spread: '28 * $param.scale',
        duration: 410,
        colors: ['accent', 'accent2', 'alpha(text, 0.9)'],
      },
    ],
  },
  tide: {
    click: [
      {
        when: 'style!=sparkle',
        shape: 'oval',
        layout: 'center',
        motion: 'expand',
        count: 1,
        size: '46 * $param.scale',
        aspectRatio: 0.62,
        duration: 520,
        borderWidth: 1.25,
        glow: 8,
        colors: ['alpha(accent, 0.85)'],
      },
      {
        when: 'style!=sparkle',
        shape: 'oval',
        layout: 'center',
        motion: 'expand',
        count: 1,
        size: '78 * $param.scale',
        aspectRatio: 0.62,
        duration: 700,
        delay: 80,
        borderWidth: 1,
        glow: 10,
        colors: ['alpha(accent2, 0.7)'],
      },
      {
        when: 'style!=ripples',
        shape: 'orb',
        layout: 'golden-spiral',
        motion: 'drift-up',
        count: 7,
        size: 'max(2, 3 * $param.scale)',
        sizeVariance: 1,
        aspectRatio: 0.62,
        spread: '28 * $param.scale',
        duration: 620,
        delay: 40,
        stagger: 45,
        colors: ['accent', 'accent2', 'alpha(text, 0.95)'],
      },
    ],
  },
  petals: {
    click: [
      {
        when: 'style!=petals',
        shape: 'ring',
        layout: 'center',
        motion: 'expand',
        count: 1,
        size: '44 * $param.scale',
        duration: 460,
        borderWidth: 1.25,
        glow: 6,
        colors: ['alpha(accent, 0.8)'],
      },
      {
        when: 'style!=petals',
        shape: 'orb',
        layout: 'center',
        motion: 'expand',
        count: 1,
        size: 'max(6, 9 * $param.scale)',
        duration: 380,
        colors: ['alpha(text, 0.95)'],
      },
      {
        when: 'style!=dew',
        shape: 'petal',
        layout: 'golden-spiral',
        motion: 'flutter-fall',
        count: 6,
        size: 'max(5, 8 * $param.scale)',
        sizeVariance: '2 * $param.scale',
        spread: '32 * $param.scale',
        duration: 980,
        stagger: 28,
        colors: ['sun', 'danger', 'accent'],
      },
    ],
  },
  seafoam: {
    click: [
      {
        when: 'style!=bubbles',
        shape: 'ring',
        layout: 'center',
        motion: 'expand',
        count: 1,
        size: '48 * $param.scale',
        duration: 460,
        borderWidth: 1.5,
        glow: 8,
        colors: ['alpha(accent, 0.85)'],
      },
      {
        when: 'style!=bubbles',
        shape: 'ring',
        layout: 'center',
        motion: 'expand',
        count: 1,
        size: '74 * $param.scale',
        duration: 600,
        delay: 60,
        borderWidth: 1,
        glow: 6,
        colors: ['alpha(sun, 0.65)'],
      },
      {
        when: 'style!=spray',
        shape: 'bubble',
        layout: 'golden-spiral',
        motion: 'rise-wobble',
        count: 7,
        size: 'max(5, 5 * $param.scale)',
        sizeVariance: '2.5 * $param.scale',
        aspectRatio: 0.72,
        spread: '24 * $param.scale',
        duration: 760,
        delay: 25,
        stagger: 32,
        colors: ['sun', 'accent', 'accent'],
      },
    ],
  },
  stardust: {
    click: [
      {
        when: 'style!=dust',
        shape: 'spark',
        layout: 'radial',
        motion: 'radiate',
        count: 8,
        size: 6,
        spread: '26 * $param.scale',
        duration: 380,
        colors: ['alpha(text, 0.95)', 'accent', 'alpha(text, 0.95)', 'accent2'],
      },
      {
        when: 'style!=dust',
        shape: 'orb',
        layout: 'center',
        motion: 'expand',
        count: 1,
        size: '22 * $param.scale',
        duration: 300,
        colors: ['alpha(text, 0.92)'],
      },
      {
        when: 'style!=flare',
        shape: 'orb',
        layout: 'golden-spiral',
        motion: 'drift-up',
        count: 6,
        size: 'max(2, 3 * $param.scale)',
        sizeVariance: 1,
        spread: '30 * $param.scale',
        duration: 760,
        delay: 60,
        stagger: 46,
        colors: ['accent', 'accent2', 'alpha(text, 0.95)'],
      },
    ],
  },
};

/** Resolves `InteractionSpec` preset references and `extends`. */
export function resolveInteractionSpec(
  raw: string | InteractionSpec | null | undefined,
): InteractionSpec | null {
  if (!raw) {
    return null;
  }
  if (typeof raw === 'string') {
    const preset = Object.hasOwn(EMITTER_PRESETS, raw) ? EMITTER_PRESETS[raw] : undefined;
    return preset ? { ...preset } : null;
  }
  if (!raw.extends) {
    return raw;
  }
  const base = Object.hasOwn(EMITTER_PRESETS, raw.extends)
    ? EMITTER_PRESETS[raw.extends]
    : undefined;
  return base ? { ...base, ...raw } : raw;
}

/* -------------------------------------------------------------------------- */
/* Deterministic Keyframe Compiler (Pre-Computed Once Per Theme Sync)         */
/* -------------------------------------------------------------------------- */

interface CompiledParticle {
  readonly dx: number;
  readonly dy: number;
  readonly width: number;
  readonly height: number;
  readonly css: string;
  readonly text?: string;
  readonly frames: Keyframe[];
  readonly duration: number;
  readonly delay: number;
}

function buildParticleKeyframes(
  group: EmitterGroupSpec,
  index: number,
  count: number,
  spread: number,
): { readonly dx: number; readonly dy: number; readonly frames: Keyframe[] } {
  const aspect = group.aspectRatio ?? 1;

  if (group.motion === 'expand') {
    return {
      dx: 0,
      dy: 0,
      frames: [
        { transform: 'scale(0.22)', opacity: 0 },
        { transform: 'scale(0.55)', opacity: 0.78, offset: 0.18 },
        { transform: 'scale(1.12)', opacity: 0 },
      ],
    };
  }

  if (group.motion === 'radiate') {
    const angle = (Math.PI * 2 * index) / Math.max(1, count) + Math.PI / Math.max(1, count);
    const start = Math.max(4, spread * 0.2);
    const dist = spread * (0.75 + (index % 2) * 0.35);
    const mid = start + (dist - start) * 0.45;
    return {
      dx: 0,
      dy: 0,
      frames: [
        {
          transform: `rotate(${angle.toFixed(3)}rad) translateX(${start.toFixed(1)}px) scaleX(1)`,
          opacity: 0.95,
        },
        {
          transform: `rotate(${angle.toFixed(3)}rad) translateX(${mid.toFixed(1)}px) scaleX(0.8)`,
          opacity: 0.85,
          offset: 0.4,
        },
        {
          transform: `rotate(${angle.toFixed(3)}rad) translateX(${dist.toFixed(1)}px) scaleX(0.25)`,
          opacity: 0,
        },
      ],
    };
  }

  if (group.motion === 'orbit') {
    const baseAngle = (Math.PI * 2 * index) / Math.max(1, count);
    const midAngle = baseAngle + 0.32;
    const endAngle = baseAngle + 0.68;
    const dist = spread * (0.85 + (index % 2) * 0.3);
    return {
      dx: 0,
      dy: 0,
      frames: [
        { transform: 'translate(0px, 0px) scale(0.5)', opacity: 0.95 },
        {
          transform: `translate(${(Math.cos(midAngle) * dist * 0.55).toFixed(2)}px, ${(Math.sin(midAngle) * dist * 0.55).toFixed(2)}px) scale(1.05)`,
          opacity: 0.85,
          offset: 0.42,
        },
        {
          transform: `translate(${(Math.cos(endAngle) * dist).toFixed(2)}px, ${(Math.sin(endAngle) * dist).toFixed(2)}px) scale(0.2)`,
          opacity: 0,
        },
      ],
    };
  }

  if (group.motion === 'flutter-fall') {
    const angle = index * GOLDEN_ANGLE - 0.9;
    const dx = Math.cos(angle) * (spread * 0.8 + (index % 3) * 8);
    const lift = -(spread * 0.38 + Math.abs(Math.sin(angle)) * 10);
    const fall = spread * 0.95 + (index % 2) * 12;
    const spin = (index % 2 === 0 ? 1 : -1) * (150 + index * 24);
    const at = (x: number, y: number, turn: number, s: number): string =>
      `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${Math.round(turn)}deg) scale(${s})`;
    return {
      dx: 0,
      dy: 0,
      frames: [
        { transform: at(0, 0, 0, 0.3), opacity: 0 },
        { transform: at(dx * 0.6, lift, spin * 0.3, 1), opacity: 1, offset: 0.45 },
        {
          transform: at(dx * 0.9, lift * 0.3 + fall * 0.3, spin * 0.65, 1),
          opacity: 0.95,
          offset: 0.8,
        },
        { transform: at(dx, fall, spin, 0.75), opacity: 0 },
      ],
    };
  }

  if (group.motion === 'rise-wobble') {
    const angle = index * GOLDEN_ANGLE + 0.35;
    const radius = 8 + spread * 0.75 * Math.sqrt((index + 0.4) / Math.max(1, count));
    const rise = 16 + (index % 3) * 8;
    const wobble = index % 2 === 0 ? 6 : -6;
    return {
      dx: Math.cos(angle) * radius,
      dy: Math.sin(angle) * radius * aspect,
      frames: [
        { transform: 'translate(0px, 0px) scale(0.35)', opacity: 0 },
        {
          transform: `translate(${(wobble * 0.55).toFixed(2)}px, ${(-rise * 0.35).toFixed(2)}px) scale(1.05)`,
          opacity: 0.92,
          offset: 0.28,
        },
        {
          transform: `translate(${(-wobble * 0.45).toFixed(2)}px, ${(-rise * 0.78).toFixed(2)}px) scale(1)`,
          opacity: 0.72,
          offset: 0.72,
        },
        {
          transform: `translate(${(wobble * 0.2).toFixed(2)}px, ${(-rise).toFixed(2)}px) scale(1.25)`,
          opacity: 0,
        },
      ],
    };
  }

  // 'drift-up' (fan or golden-spiral).
  if (group.layout === 'fan') {
    const angle = -Math.PI / 2 + ((index - (count - 1) / 2) * Math.PI) / Math.max(1, count);
    const tx = Math.cos(angle) * spread;
    const ty = Math.sin(angle) * spread + 6;
    return {
      dx: 0,
      dy: 0,
      frames: [
        { transform: 'translate(0px, 0px) scale(0.85)', opacity: 0 },
        {
          transform: `translate(${(tx * 0.35).toFixed(2)}px, ${(ty * 0.35).toFixed(2)}px) scale(1)`,
          opacity: 0.75,
          offset: 0.25,
        },
        { transform: `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) scale(0.95)`, opacity: 0 },
      ],
    };
  }

  const angle = index * GOLDEN_ANGLE + 0.6;
  const radius = 8 + spread * 0.8 * Math.sqrt((index + 0.5) / Math.max(1, count));
  const rise = 9 + (index % 3) * 4;
  const drift = index % 2 === 0 ? 3 : -3;
  return {
    dx: Math.cos(angle) * radius,
    dy: Math.sin(angle) * radius * aspect,
    frames: [
      { transform: 'translate(0px, 0px) scale(0.3)', opacity: 0 },
      {
        transform: `translate(${(drift * 0.3).toFixed(2)}px, ${(-rise * 0.25).toFixed(2)}px) scale(1.15)`,
        opacity: 1,
        offset: 0.22,
      },
      {
        transform: `translate(${drift.toFixed(2)}px, ${(-rise).toFixed(2)}px) scale(0.4)`,
        opacity: 0,
      },
    ],
  };
}

function resolveGlyphPool(raw: string | undefined, ctx: EvalContext): readonly string[] {
  let text = typeof raw === 'string' ? raw : '';
  if (text.startsWith('$param.')) {
    const key = text.slice(7);
    const paramVal = Object.hasOwn(ctx.params, key) ? ctx.params[key] : undefined;
    text = typeof paramVal === 'string' ? paramVal : '';
  }
  const chars = Array.from(text.replace(/\s+/g, '')).slice(0, 24);
  return chars.length > 0 ? chars : Array.from(DEFAULT_GLYPHS);
}

function finiteClamped(raw: unknown, min: number, max: number, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? clamp(raw, min, max) : fallback;
}

/** Pre-compiles emitter groups into ready-to-spawn particle descriptors (zero per-click math). */
export function compileEmitterGroups(
  groups: readonly EmitterGroupSpec[] | undefined,
  ctx: EvalContext,
): readonly CompiledParticle[] {
  if (!Array.isArray(groups) || groups.length === 0) {
    return [];
  }
  const out: CompiledParticle[] = [];
  for (const group of groups.slice(0, MAX_EMITTER_GROUPS)) {
    if (!group || typeof group !== 'object' || !evaluateWhenGuard(group.when, ctx)) {
      continue;
    }
    const count = Math.round(clamp(evaluateScalar(group.count, ctx, 1), 1, 12));
    const baseSize = clamp(evaluateScalar(group.size, ctx, 12), 2, 160);
    const spread = clamp(evaluateScalar(group.spread, ctx, 24), 4, 140);
    const duration = Math.round(finiteClamped(group.duration, 120, 1600, 360));
    const baseDelay = Math.round(finiteClamped(group.delay, 0, 400, 0));
    const stagger = Math.round(finiteClamped(group.stagger, 0, 120, 0));
    const sizeVariance = clamp(evaluateScalar(group.sizeVariance, ctx, 0), -24, 24);
    const rawColors: readonly unknown[] = Array.isArray(group.colors) ? group.colors : [];
    const resolvedColors =
      rawColors.length > 0
        ? rawColors.map((c: unknown) => evaluateColorCss(typeof c === 'string' ? c : 'accent', ctx))
        : [evaluateColorCss('accent', ctx)];
    const glyphPool = group.shape === 'glyph' ? resolveGlyphPool(group.glyphs, ctx) : [];

    for (let i = 0; i < count; i++) {
      const color = resolvedColors[i % resolvedColors.length]!;
      let delta = 0;
      if (sizeVariance !== 0) {
        if (group.shape === 'bubble') {
          delta = (i % 3) * sizeVariance;
        } else if (i % 3 === 0) {
          delta = sizeVariance;
        }
      }
      const sz = Math.max(2, Math.round(baseSize + delta));
      const aspect = group.shape === 'oval' ? finiteClamped(group.aspectRatio, 0.2, 3, 0.62) : 1;
      const width = sz;
      const height = group.shape === 'spark' ? 1.5 : Math.max(2, Math.round(sz * aspect));
      const { dx, dy, frames } = buildParticleKeyframes(group, i, count, spread);

      let css = '';
      let text: string | undefined;
      switch (group.shape) {
        case 'ring':
        case 'oval': {
          const bw =
            typeof group.borderWidth === 'number' && Number.isFinite(group.borderWidth)
              ? Number(clamp(group.borderWidth, 0.5, 6).toFixed(2))
              : 1.25;
          const glow =
            typeof group.glow === 'number' && Number.isFinite(group.glow)
              ? Math.round(clamp(group.glow, 0, 32))
              : 6;
          css = `border-radius:50%;border:${bw}px solid ${color};box-shadow:0 0 ${glow}px ${color};opacity:0;`;
          break;
        }
        case 'orb':
          css = `border-radius:50%;background:radial-gradient(circle, ${color} 0%, ${color} 45%, transparent 75%);opacity:0;`;
          break;
        case 'spark':
          css = `border-radius:1px;transform-origin:0 50%;background:linear-gradient(90deg, transparent, ${color} 55%);opacity:0;`;
          break;
        case 'petal':
          css = `border-radius:0 100% 0 100%;background:linear-gradient(135deg, ${color} 0%, transparent 100%);opacity:0;`;
          break;
        case 'bubble':
          css = `border-radius:50%;border:1px solid ${color};background:radial-gradient(circle at 32% 28%, rgb(255 255 255 / 90%) 0%, rgb(255 255 255 / 20%) 45%, transparent 100%);opacity:0;`;
          break;
        case 'glyph':
          css = `font:600 ${sz}px/1 ${THEME_FONT_STACKS.mono};color:${color};text-shadow:0 0 6px ${color};opacity:0;`;
          text = glyphPool[(i * 3) % glyphPool.length] ?? '1';
          break;
      }

      out.push({
        dx,
        dy,
        width,
        height,
        css,
        ...(text === undefined ? {} : { text }),
        frames,
        duration,
        delay: baseDelay + i * stagger,
      });
    }
  }
  return out;
}

export interface InteractionSyncConfig {
  readonly spec: string | InteractionSpec | null | undefined;
  readonly palette: ThemePalette | null;
  readonly scheme: ThemeColorScheme;
  readonly params?: Readonly<Record<string, string | number | boolean>>;
  readonly signals?: Readonly<Record<string, number | string>>;
  readonly interactive?: boolean;
  /** True when the active backdrop supports bursts (allows `cascadeBackdrop` emitters to cascade). */
  readonly canCascade?: boolean;
  readonly alwaysCascade?: boolean;
}

export interface InteractionController {
  sync: (config: InteractionSyncConfig) => void;
  triggerAt: (clientX: number, clientY: number) => void;
  dispose: () => void;
}

export function presetDefaultEmitterParams(
  raw: string | InteractionSpec | null | undefined,
): Record<string, string | number | boolean> {
  const presetId = typeof raw === 'string' ? raw : raw?.extends;
  if (!presetId || presetId === 'none' || !Object.hasOwn(EMITTER_PRESETS, presetId)) {
    return {};
  }
  const specs = getClickParamSpecs(presetId as Parameters<typeof getClickParamSpecs>[0]);
  return specs.length > 0 ? resolveEffectParams(specs, undefined) : {};
}

/** Mounts the declarative WAAPI interaction emitter controller in an isolated ShadowRoot. */
export function mountInteractionEmitters(
  doc: Document,
  onBurst?: (normX: number, normY: number) => void,
): InteractionController {
  const win = doc.defaultView ?? globalThis;
  const reducedMotion = doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)');
  const prefersReduced = (): boolean => reducedMotion?.matches ?? false;

  let clickParticles: readonly CompiledParticle[] = [];
  let marginParticles: readonly CompiledParticle[] = [];
  let cascadeOnClick = false;
  let cascadeOnMargin = false;
  let overlay: HTMLDivElement | null = null;
  let particleRoot: ParentNode | null = null;
  let pointerAttached = false;
  let clickAttached = false;
  let disposed = false;
  let marginDown: MarginDownState | null = null;
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  const ensureOverlay = (): ParentNode | null => {
    if (disposed) {
      return null;
    }
    if (overlay?.isConnected && particleRoot) {
      return particleRoot;
    }
    const target = doc.documentElement ?? doc.body;
    if (!target) {
      return null;
    }
    overlay = doc.createElement('div');
    overlay.setAttribute(OWN_ATTR, CLICK_FX_OWN_VALUE);
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:2147483645;pointer-events:none;overflow:hidden;contain:strict;';
    particleRoot =
      typeof overlay.attachShadow === 'function' ? overlay.attachShadow({ mode: 'open' }) : overlay;
    target.append(overlay);
    return particleRoot;
  };

  const cascade = (x: number, y: number): void => {
    if (!disposed && onBurst && win.innerWidth > 0 && win.innerHeight > 0) {
      onBurst(x / win.innerWidth, y / win.innerHeight);
    }
  };

  const spawnBatch = (particles: readonly CompiledParticle[], x: number, y: number): void => {
    if (disposed || particles.length === 0 || prefersReduced()) {
      return;
    }
    const host = ensureOverlay();
    if (!host) {
      return;
    }
    while (host.childElementCount > MAX_ACTIVE_NODES) {
      host.firstElementChild?.remove();
    }
    const frag = doc.createDocumentFragment();
    const anims: Array<readonly [HTMLSpanElement, CompiledParticle]> = [];
    for (const p of particles) {
      const el = doc.createElement('span');
      el.style.cssText = `position:absolute;pointer-events:none;left:${(x + p.dx).toFixed(1)}px;top:${(y + p.dy).toFixed(1)}px;width:${p.width}px;height:${p.height}px;margin:${(-p.height / 2).toFixed(1)}px 0 0 ${(-p.width / 2).toFixed(1)}px;${p.css}`;
      if (p.text !== undefined) {
        el.textContent = p.text;
      }
      frag.append(el);
      anims.push([el, p]);
    }
    host.append(frag);
    for (const [el, p] of anims) {
      if (typeof el.animate === 'function') {
        const anim = el.animate(p.frames, {
          duration: p.duration,
          delay: p.delay,
          easing: EASE_OUT,
          fill: 'forwards',
        });
        anim.onfinish = () => el.remove();
        anim.oncancel = () => el.remove();
      } else {
        const timer = setTimeout(() => {
          pendingTimers.delete(timer);
          el.remove();
        }, p.duration + p.delay);
        pendingTimers.add(timer);
      }
    }
  };

  const emit = (
    particles: readonly CompiledParticle[],
    shouldCascade: boolean,
    x: number,
    y: number,
  ): void => {
    if (prefersReduced()) {
      return;
    }
    if (shouldCascade) {
      cascade(x, y);
    }
    spawnBatch(particles, x, y);
  };

  const clearMarginGesture = (): void => {
    marginDown = null;
  };

  const onPointerDown = (event: Event): void => {
    const pe = event as PointerEvent;
    if (pe.button !== 0 || prefersReduced()) {
      return;
    }
    if (!isInteractiveClickTarget(pe)) {
      if (clickAttached) {
        marginDown = captureMarginDown(doc, pe.clientX, pe.clientY);
      }
      return;
    }
    marginDown = null;
    emit(clickParticles, cascadeOnClick, pe.clientX, pe.clientY);
  };

  const onClick = (event: Event): void => {
    const me = event as MouseEvent;
    const down = marginDown;
    marginDown = null;
    if (
      disposed ||
      me.button !== 0 ||
      me.detail === 0 ||
      prefersReduced() ||
      isInteractiveClickTarget(me)
    ) {
      return;
    }
    if (shouldSuppressMarginClick(doc.getSelection?.(), down, me.clientX, me.clientY)) {
      return;
    }
    emit(marginParticles, cascadeOnMargin, me.clientX, me.clientY);
  };

  const syncListeners = (): void => {
    const needClick = !disposed && (marginParticles.length > 0 || cascadeOnMargin);
    // Keep `pointerdown` attached whenever `click` is active to track `marginDown` drag/selection state.
    const needPointer = !disposed && (clickParticles.length > 0 || cascadeOnClick || needClick);
    if (needPointer !== pointerAttached) {
      pointerAttached = needPointer;
      if (needPointer) {
        doc.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
      } else {
        doc.removeEventListener('pointerdown', onPointerDown, { capture: true });
      }
    }
    if (needClick !== clickAttached) {
      clickAttached = needClick;
      if (needClick) {
        doc.addEventListener('click', onClick, { capture: true, passive: true });
        doc.addEventListener('pointercancel', clearMarginGesture, { capture: true, passive: true });
        win.addEventListener('blur', clearMarginGesture);
      } else {
        clearMarginGesture();
        doc.removeEventListener('click', onClick, { capture: true });
        doc.removeEventListener('pointercancel', clearMarginGesture, { capture: true });
        win.removeEventListener('blur', clearMarginGesture);
      }
    }
    if (!needPointer) {
      overlay?.remove();
      overlay = null;
      particleRoot = null;
    }
  };

  return {
    sync(config): void {
      if (disposed) {
        return;
      }
      const spec = resolveInteractionSpec(config.spec);
      const mergedParams = { ...presetDefaultEmitterParams(config.spec), ...(config.params ?? {}) };
      const ctx: EvalContext = {
        palette: config.palette,
        scheme: config.scheme,
        params: mergedParams,
        signals: config.signals ?? {},
      };
      clickParticles = compileEmitterGroups(spec?.click, ctx);
      marginParticles = compileEmitterGroups(spec?.marginClick?.emitters, ctx);
      const interactive = config.interactive !== false;
      const canCascade = config.canCascade !== false;
      cascadeOnClick =
        interactive && Boolean(config.alwaysCascade || (canCascade && spec?.cascadeBackdrop));
      cascadeOnMargin =
        interactive &&
        Boolean(config.alwaysCascade || (canCascade && spec?.marginClick?.cascadeBackdrop));
      syncListeners();
    },
    triggerAt(clientX, clientY): void {
      emit(clickParticles, cascadeOnClick, clientX, clientY);
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const timer of pendingTimers) {
        clearTimeout(timer);
      }
      pendingTimers.clear();
      clickParticles = [];
      marginParticles = [];
      cascadeOnClick = false;
      cascadeOnMargin = false;
      syncListeners();
    },
  };
}
