// Declarative WAAPI Interaction Emitter Compiler & ShadowRoot Runtime.
//
// Replaces hardcoded click-effect branches with one data-driven burst engine:
// - Pre-evaluates expressions & colors once on theme load; caches deterministic `Keyframe[]`
//   and supports lightweight seeded per-click randomization for `randomize: true` groups
// - Runs inside an isolated ShadowRoot (zero host MutationObserver / style churn)
// - Strictly Trusted Types safe (DOM APIs + inline cssText only, zero innerHTML)
// - Respects `prefers-reduced-motion`, caps active nodes (`<= 24`), and supports
//   `click` (interactive targets), `marginClick` (non-selection), and `keyPulse`.

import type { RandomSource } from '../theme-effects/digital-rain/math';
import type { ThemeColorScheme, ThemePalette } from '../theming/types';
import type { EvalContext } from './expr';
import type {
  EmitterGroupSpec,
  EmitterLayout,
  EmitterMotion,
  EmitterShape,
  InteractionSpec,
} from './types';
import { OWN_ATTR } from '../surface';
import { clamp, createRandom, GOLDEN_ANGLE, randomSeed } from '../theme-effects/digital-rain/math';
import { isFullscreenSuspended, watchFullscreenSuspension } from '../theme-effects/fullscreen';
import { getClickParamSpecs, resolveEffectParams } from '../theme-effects/param-specs';
import { CANDY_COLORS } from '../theming/color';
import { THEME_FONT_STACKS } from '../theming/types';
import { evaluateColorCss, evaluateScalar, evaluateWhenGuard } from './expr';
import { MAX_EMITTER_GROUPS } from './types';

export const CLICK_FX_OWN_VALUE = 'theme-click-fx';
/** Click effects draw over everything the page and the theme put on screen. */
export const CLICK_FX_Z_INDEX = 2_147_483_645;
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

/** Sprinkles come in every colour whatever the theme: the accent first, then the other five sweets. */
const SPRINKLE_COLORS: readonly string[] = ['accent', ...CANDY_COLORS.slice(1)];
/** Snow is white on a dark page and a cold tint of the text on a light one, where white would vanish. */
const SNOW_LIGHT_COLOR = 'mix(text, accent, 0.45)';
const SNOW_COLOR = `scheme(alpha(white, 0.96), ${SNOW_LIGHT_COLOR})`;
/** Softer puff tint so the breath of snow below the pointer never flashes harshly over the page. */
const SNOW_PUFF_COLOR = `scheme(alpha(white, 0.62), alpha(${SNOW_LIGHT_COLOR}, 0.55))`;
/** Gravity keeps pulling, so a thrown particle is timed evenly rather than eased to a stop. */
const LINEAR = 'linear';
const DEFAULT_EMITTER_SEED = 1;
const SEED_STEP = 0x9e_37_79_b1;
const MIN_EMITTER_DURATION_MS = 120;
const MAX_EMITTER_DURATION_MS = 1600;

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
  sprinkles: {
    click: [
      {
        when: 'style!=sprinkles',
        shape: 'swirl',
        layout: 'center',
        motion: 'twirl',
        count: 1,
        size: '26 * $param.scale',
        duration: 520,
        colors: ['accent'],
      },
      {
        when: 'style!=swirl',
        shape: 'sprinkle',
        layout: 'radial',
        motion: 'pop-fall',
        count: 11,
        size: 'max(7, 9 * $param.scale)',
        sizeVariance: '3 * $param.scale',
        spread: '40 * $param.scale',
        duration: 880,
        stagger: 12,
        colors: SPRINKLE_COLORS,
      },
    ],
  },
  snowflakes: {
    click: [
      {
        when: 'style!=flakes',
        shape: 'orb',
        layout: 'center',
        motion: 'expand',
        randomize: true,
        count: 1,
        size: '26 * $param.scale',
        offsetY: '14 * $param.scale',
        duration: 380,
        colors: [SNOW_PUFF_COLOR],
      },
      {
        when: 'style!=puff',
        shape: 'flake',
        layout: 'golden-spiral',
        motion: 'drift-fall',
        randomize: true,
        count: 7,
        size: 'max(7, 9 * $param.scale)',
        sizeVariance: '5 * $param.scale',
        spread: '38 * $param.scale',
        offsetY: '10 * $param.scale',
        duration: 1200,
        stagger: 32,
        colors: [SNOW_COLOR, SNOW_COLOR, 'scheme(mix(white, sun, 0.4), mix(accent, sun, 0.5))'],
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
  /** Overrides the shared ease-out for motions that must keep their own timing. */
  readonly easing?: string;
}

/** A six-armed snowflake: three hairlines crossing at the centre, cut to a circle. */
function flakeCss(color: string): string {
  const arm = (degrees: number): string =>
    `linear-gradient(${degrees}deg, transparent calc(50% - 0.8px), ${color} calc(50% - 0.8px), ${color} calc(50% + 0.8px), transparent calc(50% + 0.8px))`;
  return `border-radius:50%;background:${arm(0)}, ${arm(60)}, ${arm(120)};opacity:0;`;
}

/** A peppermint pinwheel: eight wedges alternating the colour with white. */
function swirlCss(color: string): string {
  const wedges: string[] = [];
  for (let i = 0; i < 8; i++) {
    wedges.push(`${i % 2 === 0 ? color : '#ffffff'} ${i * 45}deg ${(i + 1) * 45}deg`);
  }
  return `border-radius:50%;background:conic-gradient(${wedges.join(', ')});box-shadow:0 0 0 1.5px #ffffff, 0 2px 6px rgb(0 0 0 / 18%);opacity:0;`;
}

interface ResolvedEmitterGroup {
  readonly shape: EmitterShape;
  readonly layout: EmitterLayout;
  readonly motion: EmitterMotion;
  readonly count: number;
  readonly baseSize: number;
  readonly sizeVariance: number;
  readonly aspectRatio: number;
  readonly ovalAspect: number;
  readonly spread: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly randomize: boolean;
  readonly duration: number;
  readonly baseDelay: number;
  readonly stagger: number;
  readonly colors: readonly string[];
  /** Pre-computed shape CSS per resolved color (empty only for `'glyph'`, whose font size varies per particle). */
  readonly colorCss: readonly string[];
  readonly glyphPool: readonly string[];
}

interface EmitterChannel {
  readonly groups: readonly ResolvedEmitterGroup[];
  /** Pre-compiled static burst, or `null` when any group re-randomizes per burst. */
  readonly cached: readonly CompiledParticle[] | null;
  readonly cascade: boolean;
}

const EMPTY_CHANNEL: EmitterChannel = { groups: [], cached: [], cascade: false };

interface DriftBurst {
  readonly breeze: number;
  readonly lanes: readonly number[];
}

function createDriftBurst(
  count: number,
  spread: number,
  rand: RandomSource,
  shuffle: boolean,
): DriftBurst {
  const breeze = (rand() - 0.5) * spread * 0.55;
  const lanes: number[] = [];
  for (let k = 0; k < count; k++) {
    const u = (k + 0.15 + rand() * 0.7) / Math.max(1, count);
    lanes.push(u * 2 - 1);
  }
  if (shuffle) {
    for (let k = lanes.length - 1; k > 0; k--) {
      const j = Math.floor(rand() * (k + 1));
      const tmp = lanes[k]!;
      lanes[k] = lanes[j]!;
      lanes[j] = tmp;
    }
  }
  return { breeze, lanes };
}

function buildDriftFallKeyframes(
  spread: number,
  index: number,
  rand: RandomSource,
  burst: DriftBurst,
): {
  readonly dx: number;
  readonly dy: number;
  readonly frames: Keyframe[];
  readonly easing: string;
} {
  // Tossed outward and mostly downward from below the pointer, with a gentle sinusoidal flutter
  // as air drag catches each particle. Outer-wing particles can loft slightly higher off to the sides.
  const lane = burst.lanes[index] ?? 0;
  const absLane = Math.abs(lane);
  const dx = lane * spread * (0.16 + rand() * 0.14);
  const dy = spread * (0.04 + rand() * 0.14);
  const reachX = lane * spread * (0.85 + rand() * 0.6);
  const fall = spread * (1.05 + rand() * 0.8);
  const vy0 = absLane > 0.55 ? -spread * (0.65 + rand() * 1.45) : -spread * (0.12 + rand() * 0.52);
  const swayAmp = spread * (0.14 + rand() * 0.18);
  const swayDir = rand() < 0.5 ? 1 : -1;
  const swayCycles = 1.2 + rand() * 0.8;
  const startDeg = Math.round(rand() * 60);
  const spinDeg = (rand() < 0.5 ? 1 : -1) * (75 + rand() * 145);
  const peakAlpha = 0.74 + rand() * 0.22;
  const alphaAt = (factor: number): number => Math.round(peakAlpha * factor * 100) / 100;
  const at = (t: number, scale: number): string => {
    const out = 1 - (1 - t) ** 2.15;
    const sway = Math.sin(t * Math.PI * swayCycles) * swayDir * swayAmp * t ** 0.85;
    const x = reachX * out + burst.breeze * t + sway;
    const y = vy0 * t * (1 - t) + fall * t ** 1.45;
    return `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${Math.round(startDeg + spinDeg * t)}deg) scale(${scale})`;
  };
  return {
    dx,
    dy,
    easing: LINEAR,
    frames: [
      { transform: at(0, 0.35), opacity: 0 },
      { transform: at(0.14, 0.94), opacity: alphaAt(0.92), offset: 0.14 },
      { transform: at(0.32, 1), opacity: alphaAt(1), offset: 0.32 },
      { transform: at(0.56, 0.96), opacity: alphaAt(0.82), offset: 0.56 },
      { transform: at(0.8, 0.84), opacity: alphaAt(0.45), offset: 0.8 },
      { transform: at(1, 0.62), opacity: 0 },
    ],
  };
}

function buildParticleKeyframes(
  group: ResolvedEmitterGroup,
  index: number,
  rand: RandomSource,
): {
  readonly dx: number;
  readonly dy: number;
  readonly frames: Keyframe[];
  readonly easing?: string;
} {
  const { count, spread, aspectRatio: aspect } = group;

  if (group.motion === 'expand') {
    const jitterX = group.randomize ? (rand() - 0.5) * 8 : 0;
    const jitterY = group.randomize ? (rand() - 0.5) * 4 : 0;
    const scaleBias = group.randomize ? 0.9 + rand() * 0.2 : 1;
    return {
      dx: jitterX,
      dy: jitterY,
      frames: [
        { transform: `scale(${(0.22 * scaleBias).toFixed(2)})`, opacity: 0 },
        { transform: `scale(${(0.55 * scaleBias).toFixed(2)})`, opacity: 0.78, offset: 0.18 },
        { transform: `scale(${(1.12 * scaleBias).toFixed(2)})`, opacity: 0 },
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

  if (group.motion === 'pop-fall') {
    // Thrown up and outward, then pulled down. Every frame sits on one parabola, so
    // the piece hangs at the top of its arc and gathers speed as it drops.
    const angle = index * GOLDEN_ANGLE;
    const reach = Math.cos(angle) * spread * (0.9 + (index % 3) * 0.35);
    const launch = spread * (1.5 + (index % 4) * 0.28);
    const gravity = spread * 3.3;
    const spin = (index % 2 === 0 ? 1 : -1) * (260 + (index % 5) * 70);
    const tilt = (index * 47) % 180;
    const at = (t: number): string => {
      const x = reach * t;
      const y = -launch * t + gravity * t * t;
      const grown = Math.min(1, 0.4 + t * 4);
      return `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${Math.round(tilt + spin * t)}deg) scale(${grown.toFixed(2)})`;
    };
    return {
      dx: 0,
      dy: 0,
      easing: LINEAR,
      frames: [
        { transform: at(0), opacity: 0 },
        { transform: at(0.08), opacity: 1, offset: 0.08 },
        { transform: at(0.3), opacity: 1, offset: 0.3 },
        { transform: at(0.55), opacity: 1, offset: 0.55 },
        { transform: at(0.8), opacity: 0.9, offset: 0.8 },
        { transform: at(1), opacity: 0 },
      ],
    };
  }

  if (group.motion === 'twirl') {
    return {
      dx: 0,
      dy: 0,
      frames: [
        { transform: 'rotate(0deg) scale(0.2)', opacity: 0 },
        { transform: 'rotate(150deg) scale(1)', opacity: 1, offset: 0.32 },
        { transform: 'rotate(250deg) scale(1.05)', opacity: 0.9, offset: 0.7 },
        { transform: 'rotate(320deg) scale(1.2)', opacity: 0 },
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

function buildShapeCss(
  shape: EmitterShape,
  color: string,
  borderWidth: number,
  glow: number,
): string {
  switch (shape) {
    case 'ring':
    case 'oval':
      return `border-radius:50%;border:${borderWidth}px solid ${color};box-shadow:0 0 ${glow}px ${color};opacity:0;`;
    case 'orb':
      return `border-radius:50%;background:radial-gradient(circle, ${color} 0%, ${color} 45%, transparent 75%);opacity:0;`;
    case 'spark':
      return `border-radius:1px;transform-origin:0 50%;background:linear-gradient(90deg, transparent, ${color} 55%);opacity:0;`;
    case 'petal':
      return `border-radius:0 100% 0 100%;background:linear-gradient(135deg, ${color} 0%, transparent 100%);opacity:0;`;
    case 'bubble':
      return `border-radius:50%;border:1px solid ${color};background:radial-gradient(circle at 32% 28%, rgb(255 255 255 / 90%) 0%, rgb(255 255 255 / 20%) 45%, transparent 100%);opacity:0;`;
    case 'sprinkle':
      return `border-radius:999px;background:${color};box-shadow:inset 0 -1px 0 rgb(0 0 0 / 16%);opacity:0;`;
    case 'swirl':
      return swirlCss(color);
    case 'flake':
      return flakeCss(color);
    case 'glyph':
      return '';
  }
}

/** Pre-evaluates emitter group expressions and colors once per theme sync. */
function resolveEmitterGroups(
  groups: readonly EmitterGroupSpec[] | undefined,
  ctx: EvalContext,
): readonly ResolvedEmitterGroup[] {
  if (!Array.isArray(groups) || groups.length === 0) {
    return [];
  }
  const out: ResolvedEmitterGroup[] = [];
  for (const group of groups.slice(0, MAX_EMITTER_GROUPS)) {
    if (!group || typeof group !== 'object' || !evaluateWhenGuard(group.when, ctx)) {
      continue;
    }
    const rawColors: readonly unknown[] = Array.isArray(group.colors) ? group.colors : [];
    const colors =
      rawColors.length > 0
        ? rawColors.map((c: unknown) => evaluateColorCss(typeof c === 'string' ? c : 'accent', ctx))
        : [evaluateColorCss('accent', ctx)];
    const borderWidth = Number(finiteClamped(group.borderWidth, 0.5, 6, 1.25).toFixed(2));
    const glow = Math.round(finiteClamped(group.glow, 0, 32, 6));
    const colorCss =
      group.shape === 'glyph'
        ? []
        : colors.map((color) => buildShapeCss(group.shape, color, borderWidth, glow));
    out.push({
      shape: group.shape,
      layout: group.layout,
      motion: group.motion,
      count: Math.round(clamp(evaluateScalar(group.count, ctx, 1), 1, 12)),
      baseSize: clamp(evaluateScalar(group.size, ctx, 12), 2, 160),
      sizeVariance: clamp(evaluateScalar(group.sizeVariance, ctx, 0), -24, 24),
      aspectRatio: group.aspectRatio ?? 1,
      ovalAspect: finiteClamped(group.aspectRatio, 0.2, 3, 0.62),
      spread: clamp(evaluateScalar(group.spread, ctx, 24), 4, 140),
      offsetX: clamp(evaluateScalar(group.offsetX, ctx, 0), -80, 80),
      offsetY: clamp(evaluateScalar(group.offsetY, ctx, 0), -80, 80),
      randomize: Boolean(group.randomize),
      duration: Math.round(
        finiteClamped(group.duration, MIN_EMITTER_DURATION_MS, MAX_EMITTER_DURATION_MS, 360),
      ),
      baseDelay: Math.round(finiteClamped(group.delay, 0, 400, 0)),
      stagger: Math.round(finiteClamped(group.stagger, 0, 120, 0)),
      colors,
      colorCss,
      glyphPool: group.shape === 'glyph' ? resolveGlyphPool(group.glyphs, ctx) : [],
    });
  }
  return out;
}

/** Materializes pre-evaluated emitter groups into ready-to-spawn particle descriptors. */
function instantiateEmitterGroups(
  groups: readonly ResolvedEmitterGroup[],
  seed: number,
): readonly CompiledParticle[] {
  if (groups.length === 0) {
    return [];
  }
  const out: CompiledParticle[] = [];
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
    const group = groups[groupIndex]!;
    const baseSeed = group.randomize ? seed : DEFAULT_EMITTER_SEED;
    const groupSeed = (baseSeed + Math.imul(groupIndex + 1, SEED_STEP)) >>> 0;
    const rand = createRandom(groupSeed);
    const driftBurst =
      group.motion === 'drift-fall'
        ? createDriftBurst(group.count, group.spread, rand, group.randomize)
        : null;

    for (let i = 0; i < group.count; i++) {
      const colorIndex =
        group.randomize && group.colors.length > 1
          ? Math.floor(rand() * group.colors.length)
          : i % group.colors.length;
      let delta = 0;
      if (group.sizeVariance !== 0) {
        if (group.randomize) {
          delta = (-0.35 + rand() * 1.2) * group.sizeVariance;
        } else if (group.shape === 'bubble') {
          delta = (i % 3) * group.sizeVariance;
        } else if (i % 3 === 0) {
          delta = group.sizeVariance;
        }
      }
      const sz = Math.max(2, Math.round(group.baseSize + delta));
      const aspect = group.shape === 'oval' ? group.ovalAspect : 1;
      const width = sz;
      let height = Math.max(2, Math.round(sz * aspect));
      if (group.shape === 'spark') {
        height = 1.5;
      } else if (group.shape === 'sprinkle') {
        height = Math.max(3, Math.round(sz * 0.36));
      }
      const { dx, dy, frames, easing } =
        driftBurst === null
          ? buildParticleKeyframes(group, i, rand)
          : buildDriftFallKeyframes(group.spread, i, rand, driftBurst);

      let css: string;
      let text: string | undefined;
      if (group.shape === 'glyph') {
        const color = group.colors[colorIndex]!;
        css = `font:600 ${sz}px/1 ${THEME_FONT_STACKS.mono};color:${color};text-shadow:0 0 6px ${color};opacity:0;`;
        text = group.glyphPool[(i * 3) % group.glyphPool.length] ?? '1';
      } else {
        css = group.colorCss[colorIndex] ?? '';
      }

      const duration = group.randomize
        ? Math.round(
            clamp(
              group.duration * (0.84 + rand() * 0.32),
              MIN_EMITTER_DURATION_MS,
              MAX_EMITTER_DURATION_MS,
            ),
          )
        : group.duration;
      const delay = group.randomize
        ? group.baseDelay + Math.round(i * group.stagger * (0.55 + rand() * 0.9))
        : group.baseDelay + i * group.stagger;

      out.push({
        dx: dx + group.offsetX,
        dy: dy + group.offsetY,
        width,
        height,
        css,
        ...(text === undefined ? {} : { text }),
        frames,
        duration,
        delay,
        ...(easing === undefined ? {} : { easing }),
      });
    }
  }
  return out;
}

function resolveChannel(
  specs: readonly EmitterGroupSpec[] | undefined,
  ctx: EvalContext,
  cascade: boolean,
): EmitterChannel {
  const groups = resolveEmitterGroups(specs, ctx);
  const cached = groups.some((g) => g.randomize)
    ? null
    : instantiateEmitterGroups(groups, DEFAULT_EMITTER_SEED);
  return { groups, cached, cascade };
}

/** Pre-compiles emitter groups into ready-to-spawn particle descriptors (deterministic for a given seed). */
export function compileEmitterGroups(
  groups: readonly EmitterGroupSpec[] | undefined,
  ctx: EvalContext,
  seed: number = DEFAULT_EMITTER_SEED,
): readonly CompiledParticle[] {
  return instantiateEmitterGroups(resolveEmitterGroups(groups, ctx), seed);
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

  let clickChannel: EmitterChannel = EMPTY_CHANNEL;
  let marginChannel: EmitterChannel = EMPTY_CHANNEL;
  let burstSeq = 0;
  let overlay: HTMLDivElement | null = null;
  let particleRoot: ParentNode | null = null;
  let pointerAttached = false;
  let clickAttached = false;
  let disposed = false;
  let marginDown: MarginDownState | null = null;
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  const nextBurstSeed = (): number => {
    burstSeq = (burstSeq + 1) >>> 0;
    return (randomSeed() ^ Math.imul(burstSeq, SEED_STEP)) >>> 0;
  };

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
    overlay.style.cssText = `position:fixed;inset:0;z-index:${CLICK_FX_Z_INDEX};pointer-events:none;overflow:hidden;contain:strict;`;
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

  const unmountOverlayIfEmpty = (): void => {
    if (overlay && particleRoot && particleRoot.childElementCount === 0) {
      overlay.remove();
      overlay = null;
      particleRoot = null;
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
          easing: p.easing ?? EASE_OUT,
          fill: 'forwards',
        });
        const cleanup = (): void => {
          el.remove();
          unmountOverlayIfEmpty();
        };
        anim.onfinish = cleanup;
        anim.oncancel = cleanup;
      } else {
        const timer = setTimeout(() => {
          pendingTimers.delete(timer);
          el.remove();
          unmountOverlayIfEmpty();
        }, p.duration + p.delay);
        pendingTimers.add(timer);
      }
    }
  };

  const emit = (channel: EmitterChannel, x: number, y: number): void => {
    if (prefersReduced() || isFullscreenSuspended(doc)) {
      return;
    }
    if (channel.cascade) {
      cascade(x, y);
    }
    if (channel.groups.length === 0) {
      return;
    }
    const particles = channel.cached ?? instantiateEmitterGroups(channel.groups, nextBurstSeed());
    spawnBatch(particles, x, y);
  };

  const clearMarginGesture = (): void => {
    marginDown = null;
  };

  const onPointerDown = (event: Event): void => {
    const pe = event as PointerEvent;
    if (pe.button !== 0 || prefersReduced() || isFullscreenSuspended(doc)) {
      return;
    }
    if (!isInteractiveClickTarget(pe)) {
      if (clickAttached) {
        marginDown = captureMarginDown(doc, pe.clientX, pe.clientY);
      }
      return;
    }
    marginDown = null;
    emit(clickChannel, pe.clientX, pe.clientY);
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
      isFullscreenSuspended(doc) ||
      isInteractiveClickTarget(me)
    ) {
      return;
    }
    if (shouldSuppressMarginClick(doc.getSelection?.(), down, me.clientX, me.clientY)) {
      return;
    }
    emit(marginChannel, me.clientX, me.clientY);
  };

  let stopFullscreenWatch: (() => void) | undefined;

  const clearOverlayHost = (): void => {
    for (const timer of pendingTimers) {
      clearTimeout(timer);
    }
    pendingTimers.clear();
    overlay?.remove();
    overlay = null;
    particleRoot = null;
  };

  const syncListeners = (): void => {
    const needClick = !disposed && (marginChannel.groups.length > 0 || marginChannel.cascade);
    // Keep `pointerdown` attached whenever `click` is active to track `marginDown` drag/selection state.
    const needPointer =
      !disposed && (clickChannel.groups.length > 0 || clickChannel.cascade || needClick);
    if (needPointer !== pointerAttached) {
      pointerAttached = needPointer;
      if (needPointer) {
        doc.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
        stopFullscreenWatch = watchFullscreenSuspension(doc, (suspended) => {
          if (suspended) {
            clearMarginGesture();
            clearOverlayHost();
          }
        });
      } else {
        doc.removeEventListener('pointerdown', onPointerDown, { capture: true });
        stopFullscreenWatch?.();
        stopFullscreenWatch = undefined;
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
      clearOverlayHost();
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
      const interactive = config.interactive !== false;
      const canCascade = config.canCascade !== false;
      clickChannel = resolveChannel(
        spec?.click,
        ctx,
        interactive && Boolean(config.alwaysCascade || (canCascade && spec?.cascadeBackdrop)),
      );
      marginChannel = resolveChannel(
        spec?.marginClick?.emitters,
        ctx,
        interactive &&
          Boolean(config.alwaysCascade || (canCascade && spec?.marginClick?.cascadeBackdrop)),
      );
      syncListeners();
    },
    triggerAt(clientX, clientY): void {
      emit(clickChannel, clientX, clientY);
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      clickChannel = EMPTY_CHANNEL;
      marginChannel = EMPTY_CHANNEL;
      syncListeners();
    },
  };
}
