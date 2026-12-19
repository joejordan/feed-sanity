// Strict-allowlist forensic element extractor (`ElementForensicCard`) for
// Diagnostics Phase 2 ("Pinpoint broken element"). Captures DOM skeleton across
// Shadow/iframe boundaries, OKLCH ΔL & WCAG contrast, computed `--fs-*`/`--tw-*`/
// site CSS vars, reverse-cascade `@layer` CSS rule provenance, matching Feed
// Sanity locators, tracked item verdict, and optional keys-only page-world trace.
//
// Privacy invariant: NEVER extracts raw user/post text, href/src URLs, emails,
// usernames, numeric IDs, inline CSS var values, or unvalidated attribute values.

import type { LocatorStats } from '../core/locator';
import type { SiteThemeMapping } from '../core/theming';
import type { RgbaColor } from '../core/theming/color';
import type { DiagnosticsHub } from './hub';
import type { ElementForensicCard, SanitizedNode } from './schema';
import { isPlainObject } from '../core/bridge-protocol';
import { closestAcrossShadows, isShadowRoot, parentAcrossShadows } from '../core/dom';
import { readSafeDiagnosticAttr, sanitizeDiagnosticAttrToken, scrubCommonPii } from '../core/pii';
import { parseCssColor, rgbaContrastRatio, rgbToOklch } from '../core/theming/color';
import { resolveEffectiveBackground } from '../core/theming/healer';
import {
  AD_SCHEMA_KEY_ALLOWLIST,
  MAX_TRACE_AD_KEYS,
  MAX_TRACE_COMPONENTS,
  MAX_TRACE_DEPTH,
  SAFE_COMPONENT_NAME,
} from '../engines/react';
import { toCompactRect } from './schema';

const MAX_ANCESTORS = 12;
const MAX_SUBTREE_DEPTH = 3;
const MAX_SUBTREE_NODES = 24;
const MAX_SAFE_CLASSES = 6;
const MAX_INLINE_VAR_NAMES = 12;
const MAX_CSS_VARS = 20;
const MAX_WINNING_RULES = 18;
const MAX_RULES_WALKED = 2000;

const TRACKED_CSS_PROPERTIES = [
  'background-color',
  'color',
  'box-shadow',
  'backdrop-filter',
  'display',
  'height',
] as const;

/** Fixed static allowlist of generic UI / ad-disclosure labels safe to emit verbatim. */
const SAFE_UI_KEYWORDS = new Set<string>([
  'ad',
  'ads',
  'advertisement',
  'sponsored',
  'promoted',
  'suggested',
  'suggested for you',
  'paid partnership',
  'boosted',
  'close',
  'dismiss',
  'hide',
  'new message',
  'messages',
  'chat',
  'send',
  'like',
  'reply',
  'repost',
  'retweet',
  'share',
  'comment',
  'comments',
  'more',
  'menu',
  'options',
  'search',
  'settings',
  'home',
  'notifications',
  'follow',
  'following',
  'subscribe',
  'play',
  'pause',
  'mute',
  'unmute',
  'fullscreen',
  'show more',
  'show less',
  'see more',
  'loading',
  'why this ad',
]);

const ARIA_STATE_ATTRS = [
  'aria-hidden',
  'aria-expanded',
  'aria-selected',
  'aria-checked',
  'aria-pressed',
  'aria-disabled',
  'aria-current',
  'aria-modal',
  'aria-live',
] as const;

const SAFE_CLASS_TOKEN = /^[a-zA-Z_-][a-zA-Z0-9_:-]{0,39}$/;
const CORE_FS_VARS = [
  '--fs-bg',
  '--fs-surface',
  '--fs-surface-alt',
  '--fs-text',
  '--fs-text-muted',
  '--fs-accent',
  '--fs-border',
  '--fs-reveal-canvas',
  '--tw-bg-opacity',
  '--tw-ring-color',
  '--tw-ring-offset-color',
] as const;

function summarizeText(el: Element): string | undefined {
  let raw = '';
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      raw += node.textContent ?? '';
    }
  }
  const trimmed = raw.replaceAll(/\s+/g, ' ').trim();
  if (!trimmed) {
    return undefined;
  }
  const lower = trimmed.toLowerCase();
  if (SAFE_UI_KEYWORDS.has(lower)) {
    return `keyword:"${lower}"`;
  }
  const words = trimmed.split(' ').length;
  return `[text: ${trimmed.length} chars, ${words}w]`;
}

function extractSafeClasses(el: Element): readonly string[] | undefined {
  if (el.classList.length === 0) {
    return undefined;
  }
  const safe: string[] = [];
  for (const token of el.classList) {
    if (safe.length >= MAX_SAFE_CLASSES) {
      break;
    }
    if (SAFE_CLASS_TOKEN.test(token) && sanitizeDiagnosticAttrToken(token, 40) === token) {
      safe.push(token);
    }
  }
  return safe.length > 0 ? safe : undefined;
}

function extractInlineCssVarNames(el: Element): readonly string[] | undefined {
  const inlineStyle = (el as Partial<HTMLElement>).style;
  if (!inlineStyle || inlineStyle.length === 0) {
    return undefined;
  }
  const names: string[] = [];
  for (let i = 0; i < inlineStyle.length && names.length < MAX_INLINE_VAR_NAMES; i++) {
    const prop = inlineStyle.item(i);
    if (prop.startsWith('--') && sanitizeDiagnosticAttrToken(prop, 60) === prop) {
      names.push(prop);
    }
  }
  return names.length > 0 ? names : undefined;
}

/** Builds a strictly allowlisted, PII-free `SanitizedNode` for a single DOM element. */
export function sanitizeNode(
  el: Element,
  options: {
    readonly shadowBoundary?: 'open' | 'iframe';
    readonly includeRect?: boolean;
    readonly scrubMessage?: (message: string) => string;
  } = {},
): SanitizedNode {
  const scrubAttr = options.scrubMessage ?? scrubCommonPii;
  const role = readSafeDiagnosticAttr(el, 'role', 40);
  const testId = readSafeDiagnosticAttr(el, 'data-testid');
  const pagelet = readSafeDiagnosticAttr(el, 'data-pagelet');
  const dataIndexRaw = el.getAttribute('data-index');
  const dataIndex = dataIndexRaw && /^\d{1,6}$/.test(dataIndexRaw) ? dataIndexRaw : undefined;
  const dataType = readSafeDiagnosticAttr(el, 'data-type', 40);

  let fsAttrs: Record<string, string> | undefined;
  for (const attr of el.attributes) {
    if (attr.name.startsWith('data-fs-') || attr.name.startsWith('data-feed-sanity')) {
      fsAttrs ??= {};
      if (attr.name === 'data-feed-sanity-post-id') {
        fsAttrs[attr.name] = attr.value === 'none' || !attr.value ? 'none' : '<present>';
        continue;
      }
      const safeVal = sanitizeDiagnosticAttrToken(scrubAttr(attr.value), 60);
      fsAttrs[attr.name] = safeVal ?? (attr.value ? '<redacted>' : '');
    }
  }

  let ariaStates: Record<string, string> | undefined;
  for (const attr of ARIA_STATE_ATTRS) {
    const safe = readSafeDiagnosticAttr(el, attr, 24);
    if (safe) {
      ariaStates ??= {};
      ariaStates[attr] = safe;
    }
  }

  let safeAriaLabel: string | undefined;
  const ariaLabelRaw = el.getAttribute('aria-label');
  if (ariaLabelRaw) {
    const norm = ariaLabelRaw.replaceAll(/\s+/g, ' ').trim();
    const lower = norm.toLowerCase();
    if (SAFE_UI_KEYWORDS.has(lower)) {
      safeAriaLabel = lower;
    } else if (norm.length > 0) {
      safeAriaLabel = `[redacted: ${norm.length} chars]`;
    }
  }

  const inlineCssVarNames = extractInlineCssVarNames(el);
  const safeClasses = extractSafeClasses(el);
  const textSummary = summarizeText(el);
  const rect = options.includeRect ? toCompactRect(el.getBoundingClientRect()) : undefined;

  return {
    tag: el.localName,
    ...(options.shadowBoundary ? { shadowBoundary: options.shadowBoundary } : {}),
    ...(role ? { role } : {}),
    ...(testId ? { testId } : {}),
    ...(pagelet ? { pagelet } : {}),
    ...(dataIndex ? { dataIndex } : {}),
    ...(dataType ? { dataType } : {}),
    ...(fsAttrs ? { fsAttrs } : {}),
    ...(ariaStates ? { ariaStates } : {}),
    ...(safeAriaLabel ? { safeAriaLabel } : {}),
    ...(inlineCssVarNames ? { inlineCssVarNames } : {}),
    ...(safeClasses ? { safeClasses } : {}),
    ...(textSummary ? { textSummary } : {}),
    ...(rect ? { rect } : {}),
  };
}

function frameElementOf(doc: Document | null): Element | null {
  if (!doc) {
    return null;
  }
  try {
    const frame = doc.defaultView?.frameElement;
    if (frame && frame.nodeType === Node.ELEMENT_NODE) {
      return frame;
    }
  } catch {
    // Cross-origin frame access throws SecurityError; stop climbing cleanly.
  }
  return null;
}

function stepParentAcrossBoundaries(el: Element): {
  readonly parent: Element | null;
  readonly boundary?: 'open' | 'iframe';
} {
  const doc = el.ownerDocument;
  if (el.parentElement) {
    if (el.parentElement === doc?.documentElement) {
      const frame = frameElementOf(doc);
      return frame ? { parent: frame, boundary: 'iframe' } : { parent: null };
    }
    return { parent: el.parentElement };
  }
  const root = el.getRootNode();
  if (isShadowRoot(root)) {
    return { parent: root.host, boundary: 'open' };
  }
  const frame = frameElementOf(doc);
  return frame ? { parent: frame, boundary: 'iframe' } : { parent: null };
}

function collectAncestors(el: Element, scrubMessage: (message: string) => string): SanitizedNode[] {
  const ancestors: SanitizedNode[] = [];
  let cur: Element = el;
  for (let i = 0; i < MAX_ANCESTORS; i++) {
    const { parent, boundary } = stepParentAcrossBoundaries(cur);
    if (!parent) {
      break;
    }
    ancestors.push(
      sanitizeNode(parent, {
        ...(boundary ? { shadowBoundary: boundary } : {}),
        includeRect: i < 4,
        scrubMessage,
      }),
    );
    cur = parent;
  }
  return ancestors;
}

function collectLocalSubtree(
  root: Element,
  scrubMessage: (message: string) => string,
): SanitizedNode[] {
  const nodes: SanitizedNode[] = [];
  const queue: Array<{ readonly el: Element; readonly depth: number; readonly inShadow: boolean }> =
    [];

  const enqueueChildren = (parent: Element, depth: number, inheritedShadow: boolean): void => {
    for (
      let child = parent.firstElementChild;
      child && queue.length < MAX_SUBTREE_NODES;
      child = child.nextElementSibling
    ) {
      queue.push({ el: child, depth, inShadow: inheritedShadow });
    }
    if (parent.shadowRoot) {
      for (
        let child = parent.shadowRoot.firstElementChild;
        child && queue.length < MAX_SUBTREE_NODES;
        child = child.nextElementSibling
      ) {
        queue.push({ el: child, depth, inShadow: true });
      }
    }
  };

  enqueueChildren(root, 1, false);

  let head = 0;
  while (head < queue.length && nodes.length < MAX_SUBTREE_NODES) {
    const next = queue[head++];
    if (!next) {
      break;
    }
    nodes.push(
      sanitizeNode(next.el, {
        ...(next.inShadow ? { shadowBoundary: 'open' } : {}),
        scrubMessage,
      }),
    );
    if (next.depth < MAX_SUBTREE_DEPTH && queue.length < MAX_SUBTREE_NODES) {
      enqueueChildren(next.el, next.depth + 1, next.inShadow);
    }
  }
  return nodes;
}

function collectComputedCssVars(
  style: CSSStyleDeclaration,
  scrubMessage: (message: string) => string,
  themeMapping?: SiteThemeMapping,
): Readonly<Record<string, string>> {
  // Strictly allowlist core `--fs-*`/`--tw-*` and site-mapped theme vars only (NEVER read
  // arbitrary inline custom property values from the host element).
  const candidates = new Set<string>(CORE_FS_VARS);
  if (themeMapping?.colorVars) {
    for (const varName of Object.keys(themeMapping.colorVars)) {
      if (varName.startsWith('--')) {
        candidates.add(varName);
      }
    }
  }
  const out: Record<string, string> = {};
  let count = 0;
  for (const name of candidates) {
    if (count >= MAX_CSS_VARS) {
      break;
    }
    const raw = style.getPropertyValue(name).trim();
    if (raw) {
      out[name] = scrubCommonPii(scrubMessage(raw)).slice(0, 80);
      count++;
    }
  }
  return out;
}

function collectStyleSheetsForElement(
  el: Element,
): readonly { readonly sheet: CSSStyleSheet; readonly source: string }[] {
  const root = el.getRootNode();
  const inShadow = isShadowRoot(root);
  const scope: (Document | ShadowRoot) | null = inShadow ? root : el.ownerDocument;
  if (!scope) {
    return [];
  }

  let ownerIds: Map<CSSStyleSheet, string> | undefined;
  const resolveOwnerId = (sheet: CSSStyleSheet, index: number, isAdopted: boolean): string => {
    const owner = sheet.ownerNode;
    if (owner && owner.nodeType === Node.ELEMENT_NODE && (owner as Element).id) {
      const safeId = sanitizeDiagnosticAttrToken((owner as Element).id, 60);
      if (safeId) {
        return safeId;
      }
    }
    if (!isAdopted && !owner) {
      if (!ownerIds) {
        ownerIds = new Map();
        for (const styleEl of scope.querySelectorAll('style[id]')) {
          const s = (styleEl as HTMLStyleElement).sheet;
          const safeId = sanitizeDiagnosticAttrToken(styleEl.id, 60);
          if (s && safeId) {
            ownerIds.set(s, safeId);
          }
        }
      }
      const mapped = ownerIds.get(sheet);
      if (mapped) {
        return mapped;
      }
    }
    return `host-sheet#${index}`;
  };

  const seen = new Set<CSSStyleSheet>();
  const out: { readonly sheet: CSSStyleSheet; readonly source: string }[] = [];
  const push = (sheet: CSSStyleSheet | null | undefined, isAdopted: boolean): void => {
    if (!sheet || seen.has(sheet)) {
      return;
    }
    seen.add(sheet);
    out.push({ sheet, source: resolveOwnerId(sheet, out.length, isAdopted) });
  };

  if (scope.styleSheets) {
    for (const sheet of scope.styleSheets) {
      push(sheet, false);
    }
  }
  if (inShadow) {
    for (const styleEl of scope.querySelectorAll('style')) {
      push(styleEl.sheet, false);
    }
  }
  if (Array.isArray(scope.adoptedStyleSheets)) {
    for (const sheet of scope.adoptedStyleSheets) {
      push(sheet, true);
    }
  }
  return out;
}

function extractMatchingTrackedProps(
  el: Element,
  selectorText: string,
  styleDecl: CSSStyleDeclaration,
  source: string,
  layer: string | null,
  scrubMessage: (msg: string) => string,
  out: ElementForensicCard['winningRules'][number][],
): void {
  if (typeof styleDecl.length === 'number' && styleDecl.length === 0) {
    return;
  }
  // Check tracked visual properties BEFORE running expensive `el.matches(selectorText)`.
  let foundProps:
    | Array<{
        readonly prop: (typeof TRACKED_CSS_PROPERTIES)[number];
        readonly value: string;
        readonly important: boolean;
      }>
    | undefined;
  for (const prop of TRACKED_CSS_PROPERTIES) {
    let val = styleDecl.getPropertyValue(prop).trim();
    let important = styleDecl.getPropertyPriority(prop) === 'important';
    // Pending-substitution `background: var(--token)` shorthands leave `background-color` empty.
    if (!val && prop === 'background-color') {
      const bgShorthand = styleDecl.getPropertyValue('background').trim();
      if (bgShorthand) {
        val = bgShorthand;
        important = styleDecl.getPropertyPriority('background') === 'important';
      }
    }
    if (val) {
      foundProps ??= [];
      foundProps.push({ prop, value: val, important });
    }
  }
  if (!foundProps) {
    return;
  }
  try {
    if (!el.matches(selectorText)) {
      return;
    }
  } catch {
    return;
  }
  const safeSelector = scrubCommonPii(scrubMessage(selectorText)).slice(0, 140);
  for (const { prop, value, important } of foundProps) {
    if (out.length >= MAX_WINNING_RULES) {
      return;
    }
    out.push({
      property: prop,
      source,
      layer,
      selector: safeSelector,
      value: scrubCommonPii(value).slice(0, 100),
      important,
    });
  }
}

function collectWinningRules(
  el: Element,
  view: Window & typeof globalThis,
  scrubMessage: (msg: string) => string,
): ElementForensicCard['winningRules'] {
  const matches: ElementForensicCard['winningRules'][number][] = [];
  const sheets = collectStyleSheetsForElement(el);
  const mediaCache = new Map<string, boolean>();
  const supportsCache = new Map<string, boolean>();
  let walked = 0;

  const matchesMedia = (mediaText: string): boolean => {
    if (!mediaText || typeof view.matchMedia !== 'function') {
      return true;
    }
    const cached = mediaCache.get(mediaText);
    if (cached !== undefined) {
      return cached;
    }
    let result = true;
    try {
      result = view.matchMedia(mediaText).matches;
    } catch {
      result = true;
    }
    mediaCache.set(mediaText, result);
    return result;
  };

  const matchesSupports = (conditionText: string): boolean => {
    const cssApi = (view as { readonly CSS?: { readonly supports?: (q: string) => boolean } }).CSS;
    if (!conditionText || typeof cssApi?.supports !== 'function') {
      return true;
    }
    const cached = supportsCache.get(conditionText);
    if (cached !== undefined) {
      return cached;
    }
    let result = true;
    try {
      result = cssApi.supports(conditionText);
    } catch {
      result = true;
    }
    supportsCache.set(conditionText, result);
    return result;
  };

  // Walk in reverse cascade order (newest / Feed Sanity sheets first) so heavy host
  // stylesheets never starve late-injected theme rules, then reverse back to cascade order.
  const walkRulesReverse = (
    rules: CSSRuleList,
    source: string,
    activeLayer: string | null,
  ): void => {
    for (
      let i = rules.length - 1;
      i >= 0 && walked < MAX_RULES_WALKED && matches.length < MAX_WINNING_RULES;
      i--
    ) {
      const rule = rules[i];
      if (!rule) {
        continue;
      }
      walked++;
      const ruleObj = rule as unknown as Record<string, unknown>;
      if (typeof ruleObj.selectorText === 'string' && 'style' in ruleObj) {
        extractMatchingTrackedProps(
          el,
          ruleObj.selectorText,
          ruleObj.style as CSSStyleDeclaration,
          source,
          activeLayer,
          scrubMessage,
          matches,
        );
      } else if ('cssRules' in ruleObj && ruleObj.cssRules) {
        // Skip @keyframes (type === 7) so animation stops never burn rule budget or look like @layer.
        if (ruleObj.type === 7) {
          continue;
        }
        const nested = ruleObj.cssRules as CSSRuleList;
        if (typeof ruleObj.name === 'string') {
          const nextLayer = activeLayer ? `${activeLayer}.${ruleObj.name}` : ruleObj.name || null;
          walkRulesReverse(nested, source, nextLayer);
        } else if (typeof ruleObj.media === 'object' && ruleObj.media !== null) {
          const mediaText = (ruleObj.media as MediaList).mediaText ?? '';
          if (matchesMedia(mediaText)) {
            walkRulesReverse(nested, source, activeLayer);
          }
        } else if (
          typeof ruleObj.conditionText === 'string' &&
          (ruleObj.type === 12 || ruleObj.constructor?.name === 'CSSSupportsRule')
        ) {
          if (matchesSupports(ruleObj.conditionText)) {
            walkRulesReverse(nested, source, activeLayer);
          }
        } else {
          walkRulesReverse(nested, source, activeLayer);
        }
      }
    }
  };

  for (
    let i = sheets.length - 1;
    i >= 0 && walked < MAX_RULES_WALKED && matches.length < MAX_WINNING_RULES;
    i--
  ) {
    const entry = sheets[i];
    if (!entry || entry.sheet.disabled) {
      continue;
    }
    const sheetMedia = entry.sheet.media?.mediaText ?? '';
    if (sheetMedia && !matchesMedia(sheetMedia)) {
      continue;
    }
    let rules: CSSRuleList | null = null;
    try {
      rules = entry.sheet.cssRules;
    } catch {
      continue;
    }
    if (rules) {
      walkRulesReverse(rules, entry.source, null);
    }
  }

  return matches.reverse();
}

function findMatchingLocators(el: Element, locators: readonly LocatorStats[]): readonly string[] {
  if (locators.length === 0) {
    return [];
  }
  const matched: string[] = [];
  for (const loc of locators) {
    for (const strat of loc.strategies) {
      if (!strat.selector || strat.state === 'invalid') {
        continue;
      }
      try {
        if (closestAcrossShadows(el, strat.selector) !== null) {
          matched.push(loc.name);
          break;
        }
      } catch {
        // Skip pseudo/custom selectors not accepted by `closest`.
      }
    }
  }
  return matched;
}

/** Strictly validates a keys-only page-world `inspect-element` response. */
export function parsePageWorldTrace(raw: unknown): ElementForensicCard['pageWorldTrace'] {
  if (!isPlainObject(raw)) {
    return undefined;
  }
  const chain: { readonly depth: number; readonly name: string }[] = [];
  if (Array.isArray(raw.componentChain)) {
    for (const item of raw.componentChain.slice(0, MAX_TRACE_COMPONENTS)) {
      if (!isPlainObject(item)) {
        continue;
      }
      if (
        typeof item.depth === 'number' &&
        Number.isFinite(item.depth) &&
        typeof item.name === 'string' &&
        SAFE_COMPONENT_NAME.test(item.name)
      ) {
        const clampedDepth = Math.min(MAX_TRACE_DEPTH, Math.max(0, Math.round(item.depth)));
        chain.push({ depth: clampedDepth, name: item.name });
      }
    }
  }
  const keySet = new Set<string>();
  if (Array.isArray(raw.adSchemaKeysPresent)) {
    for (const key of raw.adSchemaKeysPresent) {
      if (keySet.size >= MAX_TRACE_AD_KEYS) {
        break;
      }
      if (typeof key === 'string' && AD_SCHEMA_KEY_ALLOWLIST.has(key)) {
        keySet.add(key);
      }
    }
  }
  if (chain.length === 0 && keySet.size === 0) {
    return undefined;
  }
  return { componentChain: chain, adSchemaKeysPresent: [...keySet].sort() };
}

export interface ExtractElementForensicsOptions {
  readonly point: { readonly x: number; readonly y: number };
  readonly hub?: DiagnosticsHub;
  readonly locators?: readonly LocatorStats[];
  readonly themeMapping?: SiteThemeMapping;
  readonly scrubMessage?: (message: string) => string;
  readonly pageWorldTrace?: ElementForensicCard['pageWorldTrace'];
}

/**
 * Extracts a complete, strictly PII-free `ElementForensicCard` for `element`.
 * Designed to complete synchronously in < 30ms with bounded CSSOM/DOM walks.
 */
export function extractElementForensics(
  element: Element,
  {
    point,
    hub,
    locators = [],
    themeMapping,
    scrubMessage = scrubCommonPii,
    pageWorldTrace,
  }: ExtractElementForensicsOptions,
): ElementForensicCard {
  const doc = element.ownerDocument;
  const view = (doc?.defaultView ?? globalThis) as Window & typeof globalThis;
  const style = view.getComputedStyle(element);
  const bgCache = new Map<Element, RgbaColor>();
  const fallbackBg: RgbaColor = { r: 255, g: 255, b: 255, a: 1 };

  const targetBgParsed = parseCssColor(style.backgroundColor);
  const effectiveTargetBg = resolveEffectiveBackground(element, view, fallbackBg, bgCache);
  const parentEl = parentAcrossShadows(element);
  const effectiveParentBg = parentEl
    ? resolveEffectiveBackground(parentEl, view, fallbackBg, bgCache)
    : null;

  const parentBackgroundColor = effectiveParentBg
    ? `rgb(${effectiveParentBg.r}, ${effectiveParentBg.g}, ${effectiveParentBg.b})`
    : null;

  let bgDeltaL: number | null = null;
  if (effectiveParentBg) {
    if (!targetBgParsed || targetBgParsed.a <= 0.01) {
      bgDeltaL = 0;
    } else {
      const targetL = rgbToOklch(effectiveTargetBg).L;
      const parentL = rgbToOklch(effectiveParentBg).L;
      bgDeltaL = Math.round(Math.abs(targetL - parentL) * 10_000) / 10_000;
    }
  }

  const fgParsed = parseCssColor(style.color);
  const textContrastRatio = fgParsed
    ? Math.round(rgbaContrastRatio(fgParsed, effectiveTargetBg) * 100) / 100
    : null;

  const target = sanitizeNode(element, { includeRect: true, scrubMessage });
  const trackedItemVerdict = hub?.inspectElementItem(element);

  return {
    pickedAtViewport: { x: Math.round(point.x), y: Math.round(point.y) },
    target,
    ancestors: collectAncestors(element, scrubMessage),
    localSubtree: collectLocalSubtree(element, scrubMessage),
    styles: {
      rect: target.rect ?? toCompactRect(element.getBoundingClientRect()),
      display: style.display || 'block',
      visibility: style.visibility || 'visible',
      opacity: style.opacity || '1',
      position: style.position || 'static',
      zIndex: style.zIndex || 'auto',
      overflow: style.overflow || 'visible',
      backdropFilter:
        (style as CSSStyleDeclaration & { readonly backdropFilter?: string }).backdropFilter ||
        'none',
      transform: style.transform || 'none',
      isolation: style.isolation || 'auto',
      pointerEvents: style.pointerEvents || 'auto',
      color: style.color || '',
      backgroundColor: style.backgroundColor || '',
      parentBackgroundColor,
      bgDeltaL,
      textContrastRatio,
      boxShadow: scrubCommonPii(style.boxShadow || 'none').slice(0, 120),
      cssVars: collectComputedCssVars(style, scrubMessage, themeMapping),
    },
    winningRules: collectWinningRules(element, view, scrubMessage),
    matchingLocators: findMatchingLocators(element, locators),
    ...(trackedItemVerdict ? { trackedItemVerdict } : {}),
    ...(pageWorldTrace ? { pageWorldTrace } : {}),
  };
}
