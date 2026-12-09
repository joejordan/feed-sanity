// Runs a filter list against one item. A site describes the item through
// `FilterFields` (its parts by name) and, optionally, the item's element and
// a hook for the conditions it handles itself. The result is a
// `FilterOutcome`: whether to hide or keep the item, plus the classes, inline
// styles, text replacements and read state that matching filters asked for.

import type { ContentSignals } from './content-signals';
import type {
  Action,
  AgeCondition,
  Condition,
  ElementCondition,
  Filter,
  HideAction,
  NumberCondition,
  TextCondition,
} from './filter-types';
import { queryDeepFirst } from './dom';
import { isRunnable } from './filter-types';
import { OWN_ATTR } from './page-watcher';
import { sanitizeCustomCss } from './theming/css-sanitizer';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** A part's value: text, a list of texts, or null when the item has no such part. */
export type FilterFieldValue = string | readonly string[] | null;

/** An item's parts, read by name (see the shared part vocabulary). */
export interface FilterFields {
  readonly get: (name: string) => FilterFieldValue;
  /** Lets a replace action's result feed later filters. */
  readonly set?: (name: string, value: FilterFieldValue) => void;
  /** Parts a replace action rewrites (default: `['text']`). */
  readonly textParts?: readonly string[];
}

/** A list part's value: its distinct non-empty texts, or null when there are none. */
export function listPart(values: Iterable<string>): readonly string[] | null {
  const distinct = new Set<string>();
  for (const value of values) {
    if (value.length > 0) {
      distinct.add(value);
    }
  }
  return distinct.size > 0 ? [...distinct] : null;
}

/**
 * Builds a memoized `FilterFields` view from a map of lazy per-part readers.
 * Each reader runs at most once per item evaluation (preserving `null` results).
 */
export function createLazyFields(
  readers: Readonly<Record<string, () => FilterFieldValue>>,
  textParts?: readonly string[],
): FilterFields {
  const cache = new Map<string, FilterFieldValue>();
  return {
    ...(textParts ? { textParts } : {}),
    get(name) {
      if (cache.has(name)) {
        return cache.get(name) ?? null;
      }
      const read = Object.hasOwn(readers, name) ? readers[name] : undefined;
      if (!read) {
        return null;
      }
      const value = read();
      cache.set(name, value);
      return value;
    },
  };
}

/** Canonical `FilterFields` part names populated lazily by `withContentSignalFields`. */
export const CONTENT_SIGNAL_FIELD_NAMES: ReadonlySet<string> = new Set([
  'word_count',
  'emoji_count',
  'mention_count',
  'hashtag_count',
  'has_media',
  'media_only',
  'has_external_link',
]);

/**
 * Wraps `fields` to expose standard `ContentSignals` parts (`word_count`,
 * `emoji_count`, `mention_count`, `hashtag_count`, `has_media`, `media_only`,
 * `has_external_link`) lazily to custom `Filter` rules when not already
 * provided by the site's own field reader.
 */
export function withContentSignalFields(
  fields: FilterFields,
  readSignals: () => ContentSignals,
): FilterFields {
  let cachedSignals: ContentSignals | undefined;
  const signals = (): ContentSignals => {
    cachedSignals ??= readSignals();
    return cachedSignals;
  };
  return {
    ...(fields.textParts ? { textParts: fields.textParts } : {}),
    ...(fields.set ? { set: fields.set } : {}),
    get(name) {
      const direct = fields.get(name);
      if (direct !== null) {
        return direct;
      }
      switch (name) {
        case 'word_count':
          return String(signals().wordCount);
        case 'emoji_count':
          return String(signals().emojiCount);
        case 'mention_count':
          return String(signals().mentionCount);
        case 'hashtag_count':
          return String(signals().hashtagCount);
        case 'has_media':
          return signals().hasMedia ? 'media' : null;
        case 'media_only':
          return signals().isMediaOnly ? 'media_only' : null;
        case 'has_external_link':
          return signals().hasExternalLink ? 'external_link' : null;
        default:
          return null;
      }
    },
  };
}

export interface ConditionResult {
  readonly matched: boolean;
  /** The text that matched, for `{match}` in notes. */
  readonly caught?: string;
}

export interface FilterContext {
  readonly fields: FilterFields;
  /** Root for element conditions; searched through open shadow roots when `pierceShadow` is true. */
  readonly element?: Element;
  /** Whether element conditions descend into open `ShadowRoot`s (default `true`). */
  readonly pierceShadow?: boolean;
  /** Clock for weekday and age conditions (default: `new Date()`). */
  readonly now?: () => Date;
  /** What an item is called in default note text (`'post'`, `'thread'`, ...). */
  readonly itemNoun?: string;
  /** Site hook for conditions it handles itself. Return `undefined` to leave one to the core. */
  readonly testCondition?: (
    condition: Condition,
    context: FilterContext,
  ) => ConditionResult | undefined;
  /** Called once for each filter that matched, before its actions run. */
  readonly onFilterMatch?: (filter: Filter) => void;
  /** Debug log for conditions that could not be tested (bad regex, bad selector). */
  readonly report?: (message: string, error?: unknown) => void;
}

export interface FilterHiding {
  /** Note text while the item is hidden. */
  readonly label: string;
  /** False when the hide action turned the note off. Combine with the site's note setting. */
  readonly showNote: boolean;
  /** True when the hide action asked for a note even if the site's note setting is off. */
  readonly forceNote: boolean;
}

export interface FilterClass {
  readonly name: string;
  readonly selector?: string;
}

export interface FilterStyle {
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
  readonly selector?: string;
}

export interface FilterReplacement {
  /** Global, case-insensitive pattern. */
  readonly find: RegExp;
  readonly replaceWith: string;
}

export interface FilterOutcome {
  readonly hiding: FilterHiding | null;
  /** A keep action ran last: the item stays visible, whatever the site's quick switches say. */
  readonly kept: boolean;
  readonly classes: readonly FilterClass[];
  readonly styles: readonly FilterStyle[];
  readonly replacements: readonly FilterReplacement[];
  readonly read?: 'read' | 'unread';
}

/** The outcome when no filter matched. */
export const EMPTY_OUTCOME: FilterOutcome = Object.freeze({
  hiding: null,
  kept: false,
  classes: Object.freeze([]),
  styles: Object.freeze([]),
  replacements: Object.freeze([]),
});

// ---------------------------------------------------------------------------
// Text conditions
// ---------------------------------------------------------------------------

// Syntax characters only: Unicode mode rejects escapes of anything else (such as `-`).
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\/]/g;
/** Regex flags a user may add. `i` comes from `matchCase`; `g` and `y` make `test` stateful. */
export const USER_REGEX_FLAGS = 'dmsuv';
const WORD_CHAR = String.raw`[\p{L}\p{N}_]`;

/** `text` with every regex syntax character escaped; valid with or without the `u` flag. */
export function escapeRegex(text: string): string {
  return text.replace(REGEX_SPECIALS, String.raw`\$&`);
}

/** Longest regex value a filter may use. Filters run on every item of every page load. */
export const MAX_REGEX_LENGTH = 500;
// `*`, `+`, `{n}`, `{n,}` or `{n,m}`. Group 1 is set for the ranged forms.
const QUANTIFIER = /[*+]|\{\d+(,\d*)?\}/y;
const NO_QUANTIFIER = { length: 0, varies: false } as const;

/**
 * The quantifier at `index` in `source`: its length (0 when there is none) and
 * whether it lets what it follows match a varying number of times (all but `{n}`).
 */
function quantifierAt(source: string, index: number): { length: number; varies: boolean } {
  QUANTIFIER.lastIndex = index;
  const match = QUANTIFIER.exec(source);
  if (!match) {
    return NO_QUANTIFIER;
  }
  return { length: match[0].length, varies: match[0][0] !== '{' || match[1] !== undefined };
}

/** Index just past the character class that opens at `start`. With the `v` flag, classes nest. */
function endOfClass(source: string, start: number, nested: boolean): number {
  let depth = 0;
  let i = start;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '[' && (nested || i === start)) {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
    }
    i++;
  }
  return source.length;
}

/**
 * True when a quantified group holds a quantifier at any depth, such as `(a+)+`,
 * `(.*a){20}` or `(?:(\w+)\s?)+`: the shape behind catastrophic backtracking,
 * which would freeze the tab on each load. Character classes are skipped, so
 * `([+-]?\d)+` passes.
 */
function hasNestedQuantifier(source: string, flags: string): boolean {
  const nestedClasses = flags.includes('v');
  // One entry per open group: whether it holds a varying quantifier so far.
  const open: boolean[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\') {
      i += 2;
    } else if (ch === '[') {
      i = endOfClass(source, i, nestedClasses);
    } else if (ch === '(') {
      open.push(false);
      i++;
    } else if (ch === ')') {
      const inner = open.pop() === true;
      i++;
      const quantifier = quantifierAt(source, i);
      if (inner && quantifier.length > 0) {
        return true;
      }
      if (open.length > 0 && (inner || quantifier.varies)) {
        open[open.length - 1] = true;
      }
      i += quantifier.length;
    } else {
      const quantifier = quantifierAt(source, i);
      if (quantifier.varies && open.length > 0) {
        open[open.length - 1] = true;
      }
      i += Math.max(quantifier.length, 1);
    }
  }
  return false;
}

/**
 * Compiles a regex a user typed or imported. Throws when it does not compile, or
 * when it is long or nested enough to risk catastrophic backtracking.
 */
function compileUserRegex(source: string, flags: string): RegExp {
  if (source.length > MAX_REGEX_LENGTH) {
    throw new Error(`Filter regex is longer than ${MAX_REGEX_LENGTH} characters.`);
  }
  if (hasNestedQuantifier(source, flags)) {
    throw new Error(
      'Filter regex repeats a group that itself repeats, such as (a+)+, which can freeze the page.',
    );
  }
  return new RegExp(source, flags);
}

/**
 * The pattern a replace action's `find` compiles to: global, ignoring case.
 * Throws when it is invalid or unsafe to run.
 */
export function compileReplacePattern(find: string): RegExp {
  return compileUserRegex(find, 'gi');
}

/**
 * Drops empty top-level alternatives (`|a`, `a|`, `a||b`) that would make a
 * pattern match everywhere. Escaped pipes, pipes in character classes and
 * alternatives inside groups are left alone.
 */
export function dropEmptyAlternatives(pattern: string): string {
  const alternatives: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') {
      i++;
    } else if (ch === '[') {
      // The loop's `i++` steps past the class's closing `]`.
      i = endOfClass(pattern, i, false) - 1;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (ch === '|' && depth === 0) {
      alternatives.push(pattern.slice(start, i));
      start = i + 1;
    }
  }
  alternatives.push(pattern.slice(start));
  return alternatives.filter((alternative) => alternative.length > 0).join('|');
}

function regexFlagsOf(condition: TextCondition, literal: boolean): string {
  const flags = new Set<string>();
  if (!condition.matchCase) {
    flags.add('i');
  }
  if (literal) {
    // Unicode mode for the `\p{...}` word-boundary classes.
    flags.add('u');
  } else {
    for (const flag of condition.regexFlags ?? '') {
      if (USER_REGEX_FLAGS.includes(flag)) {
        flags.add(flag);
      }
    }
  }
  return [...flags].join('');
}

/**
 * Builds the pattern a text condition tests with. Returns `null` when there
 * is nothing to look for (no non-empty value), and throws when a regex value
 * or the flags do not compile, or when a regex value is unsafe to run.
 */
export function compileTextCondition(condition: TextCondition): RegExp | null {
  const literal = condition.test !== 'regex';
  const sources: string[] = [];
  for (const value of condition.values) {
    if (value.trim().length === 0) {
      continue;
    }
    const source = literal ? escapeRegex(value) : dropEmptyAlternatives(value);
    if (source.length > 0) {
      sources.push(source);
    }
  }
  if (sources.length === 0) {
    return null;
  }
  const flags = regexFlagsOf(condition, literal);
  // Compile each regex value alone first: a value such as `a)(b` must fail
  // rather than turn valid once wrapped in a group.
  const checked = literal
    ? sources
    : sources.map((source) => compileUserRegex(source, flags).source);
  const body = checked.map((source) => `(?:${source})`).join('|');
  switch (condition.test) {
    case 'is':
      return new RegExp(String.raw`^\s*(?:${body})\s*$`, flags);
    case 'starts':
      return new RegExp(String.raw`^\s*(?:${body})`, flags);
    case 'ends':
      return new RegExp(String.raw`(?:${body})\s*$`, flags);
    case 'contains':
      return condition.wholeWords
        ? new RegExp(`(?<!${WORD_CHAR})(?:${body})(?!${WORD_CHAR})`, flags)
        : new RegExp(body, flags);
    default:
      return new RegExp(body, flags);
  }
}

type Compiled = { readonly pattern: RegExp | null } | { readonly error: unknown };
const compiledTexts = new WeakMap<TextCondition, Compiled>();

function compiledText(condition: TextCondition, context: FilterContext): RegExp | null {
  let compiled = compiledTexts.get(condition);
  if (!compiled) {
    try {
      compiled = { pattern: compileTextCondition(condition) };
    } catch (error) {
      compiled = { error };
      // Reported once per condition object, not once per item.
      context.report?.(
        `Filter regex does not compile or is unsafe to run: ${condition.values.join(' | ')}`,
        error,
      );
    }
    compiledTexts.set(condition, compiled);
  }
  return 'pattern' in compiled ? compiled.pattern : null;
}

const NO_MATCH: ConditionResult = Object.freeze({ matched: false });
const MATCH: ConditionResult = Object.freeze({ matched: true });

const HOUR_MS = 60 * 60 * 1000;
const AGE_UNIT_MS = { hours: HOUR_MS, days: 24 * HOUR_MS } as const;

/** Compares an item's timestamp against an `AgeCondition`. Returns `NO_MATCH` when `time` is missing. */
export function testAgeCondition(
  condition: AgeCondition,
  time: Date | null | undefined,
  now?: () => Date,
): ConditionResult {
  if (!time || !Number.isFinite(time.getTime()) || !Number.isFinite(condition.amount)) {
    return NO_MATCH;
  }
  const nowMs = now ? now().getTime() : Date.now();
  const age = nowMs - time.getTime();
  const limit = condition.amount * AGE_UNIT_MS[condition.unit];
  const matched = condition.olderThan ? age > limit : age < limit;
  return matched ? MATCH : NO_MATCH;
}

function testNumber(condition: NumberCondition, context: FilterContext): ConditionResult {
  if (!Number.isFinite(condition.value)) {
    return NO_MATCH;
  }
  const raw = context.fields.get(condition.part);
  if (typeof raw !== 'string') {
    return NO_MATCH;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return NO_MATCH;
  }
  const actual = Number(trimmed);
  if (!Number.isFinite(actual)) {
    return NO_MATCH;
  }
  let matched = false;
  switch (condition.test) {
    case 'gt':
      matched = actual > condition.value;
      break;
    case 'gte':
      matched = actual >= condition.value;
      break;
    case 'lt':
      matched = actual < condition.value;
      break;
    case 'lte':
      matched = actual <= condition.value;
      break;
    case 'eq':
      matched = actual === condition.value;
      break;
    case 'neq':
      matched = actual !== condition.value;
      break;
  }
  return matched ? { matched: true, caught: String(actual) } : NO_MATCH;
}

function testText(condition: TextCondition, context: FilterContext): ConditionResult {
  const pattern = compiledText(condition, context);
  if (!pattern) {
    return NO_MATCH;
  }
  const value = context.fields.get(condition.part);
  if (value === null || value === undefined) {
    return NO_MATCH;
  }
  const items: readonly string[] = typeof value === 'string' ? [value] : value;
  for (const item of items) {
    const found = pattern.exec(item);
    if (found) {
      return condition.negate ? NO_MATCH : { matched: true, caught: found[0] };
    }
  }
  return condition.negate ? MATCH : NO_MATCH;
}

// ---------------------------------------------------------------------------
// Other conditions
// ---------------------------------------------------------------------------

const selectorValidity = new WeakMap<ElementCondition, boolean>();

function testElement(condition: ElementCondition, context: FilterContext): ConditionResult {
  const selector = condition.selector.trim();
  if (!selector || !context.element) {
    return NO_MATCH;
  }
  const knownValid = selectorValidity.get(condition);
  if (knownValid === false) {
    return NO_MATCH;
  }
  let found: boolean;
  try {
    if (knownValid === undefined) {
      // Validate selector syntax once per condition even when the first tested element is empty.
      context.element.ownerDocument.createElement('div').querySelectorAll(selector);
      selectorValidity.set(condition, true);
    }
    found =
      queryDeepFirst(context.element, selector, OWN_ATTR, context.pierceShadow ?? true) !== null;
  } catch (error) {
    selectorValidity.set(condition, false);
    context.report?.(`Filter selector does not parse: ${selector}`, error);
    return NO_MATCH;
  }
  return found === (condition.negate === true) ? NO_MATCH : MATCH;
}

/** Tests one condition with the core rules only, skipping the site hook. */
function testCoreCondition(condition: Condition, context: FilterContext): ConditionResult {
  switch (condition.kind) {
    case 'text':
      return testText(condition, context);
    case 'number':
      return testNumber(condition, context);
    case 'element':
      return testElement(condition, context);
    case 'weekday': {
      const day = (context.now?.() ?? new Date()).getDay();
      return condition.days.includes(day) ? MATCH : NO_MATCH;
    }
    default:
      // `age` needs the item's time, which only a site hook knows; unknown kinds are inert.
      return NO_MATCH;
  }
}

/** Tests one condition: the site hook first, then the core rules. */
export function testCondition(condition: Condition, context: FilterContext): ConditionResult {
  return context.testCondition?.(condition, context) ?? testCoreCondition(condition, context);
}

/** Whether `filter`'s conditions hold, and the text that decided it. */
function testFilter(filter: Filter, context: FilterContext): ConditionResult {
  if (filter.join === 'any') {
    for (const condition of filter.conditions) {
      const result = testCondition(condition, context);
      if (result.matched) {
        return result;
      }
    }
    return NO_MATCH;
  }
  let caught: string | undefined;
  for (const condition of filter.conditions) {
    const result = testCondition(condition, context);
    if (!result.matched) {
      return NO_MATCH;
    }
    caught ??= result.caught;
  }
  return caught === undefined ? MATCH : { matched: true, caught };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function hidingFor(
  action: HideAction,
  filter: Filter,
  caught: string | undefined,
  itemNoun: string | undefined,
): FilterHiding {
  let label: string;
  if (action.noteText?.trim()) {
    label = action.noteText
      .replaceAll('{match}', caught ?? '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  } else {
    const subject = itemNoun ? `${capitalize(itemNoun)} hidden` : 'Hidden';
    const name = filter.name.trim();
    label = name ? `${subject} by your “${name}” filter` : `${subject} by one of your filters`;
  }
  return { label, showNote: action.note !== false, forceNote: action.note === true };
}

const PROPERTY_NAME = /^(?:--[\w-]+|-?[a-z][a-z0-9-]*)$/i;
const IMPORTANT = /\s*!\s*important\s*$/i;

/** Splits `css` on top-level `;` (not inside quotes or parentheses). */
function splitDeclarations(css: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '\\') {
      i++;
    } else if (quote) {
      if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (ch === ';' && depth === 0) {
      parts.push(css.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(css.slice(start));
  return parts;
}

/**
 * Parses inline CSS declarations. The property ends at the first `:`. A
 * trailing `!important` sets `important`. Empty or malformed declarations are
 * skipped, and so is any declaration that could load something from the
 * network (`url()`, `image-set()` and the rest that `sanitizeCustomCss`
 * strips): filters come in with shared backups, and a style that fetches an
 * address for each matching item would tell its author which items you have.
 */
export function parseStyleDeclarations(css: string, selector?: string): FilterStyle[] {
  const styles: FilterStyle[] = [];
  for (const declaration of splitDeclarations(css)) {
    const colon = declaration.indexOf(':');
    if (colon === -1) {
      continue;
    }
    const property = declaration.slice(0, colon).trim();
    let value = declaration.slice(colon + 1).trim();
    const important = IMPORTANT.test(value);
    if (important) {
      value = value.replace(IMPORTANT, '').trim();
    }
    if (
      !PROPERTY_NAME.test(property) ||
      !value ||
      sanitizeCustomCss(`${property}:${value}`).strippedCount > 0
    ) {
      continue;
    }
    styles.push(
      selector ? { property, value, important, selector } : { property, value, important },
    );
  }
  return styles;
}

const parsedStyles = new WeakMap<Action, readonly FilterStyle[]>();
const compiledReplacements = new WeakMap<Action, FilterReplacement | null>();

function replacementFor(
  action: Extract<Action, { kind: 'replace' }>,
  context: FilterContext,
): FilterReplacement | null {
  let replacement = compiledReplacements.get(action);
  if (replacement === undefined) {
    replacement = null;
    if (action.find) {
      try {
        replacement = { find: compileReplacePattern(action.find), replaceWith: action.replaceWith };
      } catch (error) {
        context.report?.(
          `Filter replace pattern does not compile or is unsafe to run: ${action.find}`,
          error,
        );
      }
    }
    compiledReplacements.set(action, replacement);
  }
  return replacement;
}

function replaceIn(value: FilterFieldValue, replacement: FilterReplacement): FilterFieldValue {
  if (value === null) {
    return null;
  }
  const { find, replaceWith } = replacement;
  return typeof value === 'string'
    ? value.replace(find, replaceWith)
    : value.map((item) => item.replace(find, replaceWith));
}

/**
 * Fields as later filters see them after replace actions. Sites with `set`
 * receive the rewritten parts; others get an overlay so the rewrite is still
 * visible to later conditions.
 */
class RewritableFields implements FilterFields {
  readonly #base: FilterFields;
  readonly #parts: ReadonlySet<string>;
  readonly #overlay = new Map<string, FilterFieldValue>();
  readonly textParts: readonly string[];

  constructor(base: FilterFields) {
    this.#base = base;
    this.textParts = base.textParts ?? ['text'];
    this.#parts = new Set(this.textParts);
  }

  get(name: string): FilterFieldValue {
    return this.#overlay.has(name)
      ? (this.#overlay.get(name) ?? null)
      : (this.#base.get(name) ?? null);
  }

  set(name: string, value: FilterFieldValue): void {
    if (this.#base.set) {
      this.#base.set(name, value);
    } else {
      this.#overlay.set(name, value);
    }
  }

  apply(replacement: FilterReplacement): void {
    for (const part of this.#parts) {
      const before = this.get(part);
      const after = replaceIn(before, replacement);
      if (after !== before) {
        this.set(part, after);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Running a list
// ---------------------------------------------------------------------------

/**
 * Runs `filters` in order against one item. Filters that are not runnable
 * are skipped; a matching filter with `stopAfter` ends the run.
 */
export function runFilters(filters: readonly Filter[], context: FilterContext): FilterOutcome {
  let hiding: FilterHiding | null = null;
  let kept = false;
  let read: 'read' | 'unread' | undefined;
  let classes: FilterClass[] | undefined;
  let styles: FilterStyle[] | undefined;
  let replacements: FilterReplacement[] | undefined;
  let rewritable: RewritableFields | undefined;
  let ctx = context;

  for (const filter of filters) {
    if (!isRunnable(filter)) {
      continue;
    }
    const result = testFilter(filter, ctx);
    if (!result.matched) {
      continue;
    }
    ctx.onFilterMatch?.(filter);
    for (const action of filter.actions) {
      switch (action.kind) {
        case 'hide':
          hiding ??= hidingFor(action, filter, result.caught, ctx.itemNoun);
          kept = false;
          break;
        case 'keep':
          hiding = null;
          kept = true;
          break;
        case 'add_class': {
          const name = action.className.trim();
          if (name) {
            classes ??= [];
            classes.push(action.selector ? { name, selector: action.selector } : { name });
          }
          break;
        }
        case 'style': {
          let parsed = parsedStyles.get(action);
          if (!parsed) {
            parsed = parseStyleDeclarations(action.css, action.selector);
            parsedStyles.set(action, parsed);
          }
          if (parsed.length > 0) {
            styles ??= [];
            styles.push(...parsed);
          }
          break;
        }
        case 'replace': {
          const replacement = replacementFor(action, ctx);
          if (replacement) {
            replacements ??= [];
            replacements.push(replacement);
            if (!rewritable) {
              rewritable = new RewritableFields(context.fields);
              ctx = { ...context, fields: rewritable };
            }
            rewritable.apply(replacement);
          }
          break;
        }
        case 'set_read':
          read = 'read';
          break;
        case 'set_unread':
          read = 'unread';
          break;
        default:
          break;
      }
    }
    if (filter.stopAfter) {
      break;
    }
  }

  if (!hiding && !kept && !classes && !styles && !replacements && !read) {
    return EMPTY_OUTCOME;
  }
  const outcome: FilterOutcome = {
    hiding,
    kept,
    classes: classes ?? EMPTY_OUTCOME.classes,
    styles: styles ?? EMPTY_OUTCOME.styles,
    replacements: replacements ?? EMPTY_OUTCOME.replacements,
  };
  return read ? { ...outcome, read } : outcome;
}
