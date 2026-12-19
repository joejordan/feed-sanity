// Local maintainer triage engine for `fs-diag-v2` bug reports:
// - Parses raw `.json` files or pasted GitHub issue / Markdown reports.
// - Runs an automated root-cause anomaly checklist covering our multi-site bug corpus.
// - Scaffolds a clean Happy DOM unit-test fixture directly from `inspectedElement`.
//
// Uses explicit `.ts` imports of zero-DOM modules so Node's native TypeScript
// runner can import this directly from `scripts/diag-inspect.mjs` with zero build step.

import type { DiagnosticsReportV2, ElementForensicCard, SanitizedNode } from './schema.ts';
import { MIN_INSET_SURFACE_DELTA_L, WCAG_AA_TEXT_CONTRAST } from '../core/theming/color.ts';
import { DIAG_SCHEMA_VERSION, sanitizeSiteId } from './schema.ts';

export const MAX_DIAG_INPUT_CHARS = 2 * 1024 * 1024;
const MUTATION_STORM_THRESHOLD = 200;
const LOW_AUDIT_SCORE_THRESHOLD = 95;
const MAX_FIXTURE_ANCESTORS = 12;
const MAX_FIXTURE_SUBTREE_NODES = 8;
const MAX_FIXTURE_CLASSES = 12;
const MAX_FIXTURE_ARIA_ATTRS = 16;

const FORBIDDEN_FIXTURE_TAGS = new Set([
  'applet',
  'base',
  'embed',
  'frame',
  'frameset',
  'iframe',
  'link',
  'meta',
  'noscript',
  'object',
  'script',
  'style',
  'template',
]);

const SAFE_ARIA_STATE_KEY = /^aria-[a-z-]+$/;
const SAFE_ARIA_STATE_VALUE = /^[a-z0-9 _:-]{1,40}$/i;
const SAFE_KEYWORD_TEXT = /^[a-z0-9 ]{1,40}$/i;
const FENCE_OPEN = /^(`{3,})\s*([^\s`]*)(?:\s[^`]*)?$/;

export type TriageSeverity = 'critical' | 'warning' | 'info';

export interface TriageAnomaly {
  readonly severity: TriageSeverity;
  readonly code: string;
  readonly summary: string;
  readonly ownerHint: string;
}

export interface TriagePayload {
  readonly site: DiagnosticsReportV2['site'];
  readonly anomalies: readonly TriageAnomaly[];
  readonly fixture?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isRecordArray(value: unknown): value is readonly Record<string, unknown>[] {
  return Array.isArray(value) && value.every(isRecord);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isValidOptionalTheming(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  if (
    !isRecord(value.backdrop) ||
    !isRecord(value.cssom) ||
    !isRecord(value.healer) ||
    !isRecord(value.hostScheme)
  ) {
    return false;
  }
  if (value.palette !== undefined && value.palette !== null && !isRecord(value.palette)) {
    return false;
  }
  if (value.audit !== undefined && (!isRecord(value.audit) || !isRecord(value.audit.summary))) {
    return false;
  }
  return true;
}

function isValidOptionalNetworkTap(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  if (value.lastError !== undefined && !isRecord(value.lastError)) {
    return false;
  }
  return true;
}

function isValidOptionalInspectedElement(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  if (
    !isRecord(value.target) ||
    !isRecord(value.styles) ||
    !isRecord(value.styles.rect) ||
    !isRecordArray(value.ancestors) ||
    !isRecordArray(value.localSubtree) ||
    !isStringArray(value.matchingLocators) ||
    !isRecordArray(value.winningRules)
  ) {
    return false;
  }
  if (
    value.trackedItemVerdict !== undefined &&
    value.trackedItemVerdict !== null &&
    !isRecord(value.trackedItemVerdict)
  ) {
    return false;
  }
  if (
    value.pageWorldTrace !== undefined &&
    value.pageWorldTrace !== null &&
    (!isRecord(value.pageWorldTrace) || !isStringArray(value.pageWorldTrace.adSchemaKeysPresent))
  ) {
    return false;
  }
  return true;
}

function isValidV2Bundle(value: unknown): value is DiagnosticsReportV2 {
  if (
    !isRecord(value) ||
    value.schemaVersion !== DIAG_SCHEMA_VERSION ||
    typeof value.capturedAtUtc !== 'string' ||
    !isRecord(value.env) ||
    !isRecord(value.env.viewport) ||
    !isStringArray(value.env.conflictingExtensions) ||
    !isRecord(value.site) ||
    typeof value.site.id !== 'string' ||
    !isRecord(value.config) ||
    !isRecord(value.health) ||
    !isRecordArray(value.health.features) ||
    !isRecord(value.health.bridge) ||
    !isRecord(value.health.bridge.failures) ||
    !isRecord(value.health.domEnv) ||
    !isRecordArray(value.filters) ||
    !isRecordArray(value.docks) ||
    !isRecordArray(value.locators) ||
    !isRecordArray(value.recentEvents)
  ) {
    return false;
  }
  for (const dock of value.docks) {
    if (!isRecord(dock.placement)) {
      return false;
    }
  }
  return (
    isValidOptionalTheming(value.theming) &&
    isValidOptionalNetworkTap(value.networkTap) &&
    isValidOptionalInspectedElement(value.inspectedElement)
  );
}

/**
 * Strips ANSI CSI/OSC escape sequences and C0/C1 control characters from
 * untrusted text before printing to a terminal or embedding into JS literals.
 */
function stripUnsafeChars(input: string): string {
  let out = '';
  let i = 0;
  const len = input.length;
  while (i < len) {
    const code = input.charCodeAt(i);
    // ESC (0x1B): skip CSI (ESC [ ... 0x40-0x7E) or OSC (ESC ] ... BEL or ST) sequences.
    if (code === 0x1b) {
      const next = i + 1 < len ? input.charCodeAt(i + 1) : -1;
      if (next === 0x5b) {
        i += 2;
        while (i < len) {
          const c = input.charCodeAt(i);
          i++;
          if (c >= 0x40 && c <= 0x7e) {
            break;
          }
        }
        continue;
      }
      if (next === 0x5d) {
        i += 2;
        while (i < len) {
          const c = input.charCodeAt(i);
          if (c === 0x07) {
            i++;
            break;
          }
          if (c === 0x1b && i + 1 < len && input.charCodeAt(i + 1) === 0x5c) {
            i += 2;
            break;
          }
          i++;
        }
        continue;
      }
      i += next === -1 ? 1 : 2;
      continue;
    }
    // Line terminators (\r, \n, U+2028, U+2029) -> single space.
    if (code === 0x0a || code === 0x0d || code === 0x20_28 || code === 0x20_29) {
      if (!out.endsWith(' ')) {
        out += ' ';
      }
      i++;
      continue;
    }
    // Skip remaining C0/DEL/C1 control characters (keep tab as a space).
    if (code === 0x09) {
      if (!out.endsWith(' ')) {
        out += ' ';
      }
      i++;
      continue;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      i++;
      continue;
    }
    out += input[i];
    i++;
  }
  return out;
}

function safeText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? stripUnsafeChars(value) : fallback;
}

function tryParseJsonV2(raw: string): DiagnosticsReportV2 | null {
  if (!raw.startsWith('{') || !raw.endsWith('}') || !raw.includes('"schemaVersion"')) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isValidV2Bundle(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Extracts a `DiagnosticsReportV2` payload from either a raw `.json` file or
 * pasted Markdown / GitHub issue body containing a fenced JSON block.
 */
export function parseDiagnosticsBundle(input: string): DiagnosticsReportV2 | null {
  if (!input || input.length > MAX_DIAG_INPUT_CHARS) {
    return null;
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }
  const direct = tryParseJsonV2(trimmed);
  if (direct) {
    return direct;
  }
  if (!trimmed.includes('```')) {
    return null;
  }

  let pos = 0;
  const len = trimmed.length;
  let openFenceLen = 0;
  let acceptFence = false;
  let bodyStart = -1;

  while (pos < len) {
    const nl = trimmed.indexOf('\n', pos);
    const lineEnd = nl === -1 ? len : nl;
    const rawLine = trimmed.slice(pos, lineEnd);
    const stripped = rawLine.trim();

    if (openFenceLen === 0) {
      const m = FENCE_OPEN.exec(stripped);
      if (m) {
        openFenceLen = m[1]!.length;
        const lang = (m[2] ?? '').toLowerCase();
        acceptFence = lang === '' || lang === 'json';
        bodyStart = lineEnd + 1;
      }
    } else if (
      stripped.length >= openFenceLen &&
      stripped.startsWith('`'.repeat(openFenceLen)) &&
      /^`+$/.test(stripped)
    ) {
      if (acceptFence && bodyStart <= pos) {
        const candidate = trimmed.slice(bodyStart, pos).trim();
        const parsed = tryParseJsonV2(candidate);
        if (parsed) {
          return parsed;
        }
      }
      openFenceLen = 0;
      acceptFence = false;
      bodyStart = -1;
    }

    if (nl === -1) {
      break;
    }
    pos = nl + 1;
  }

  // Per CommonMark 4.5, an unclosed fenced block runs to EOF; recover if the JSON body is complete.
  if (openFenceLen > 0 && acceptFence && bodyStart >= 0 && bodyStart < len) {
    return tryParseJsonV2(trimmed.slice(bodyStart).trim());
  }

  return null;
}

/** Runs automated root-cause anomaly checks against a `DiagnosticsReportV2` bundle. */
export function analyzeDiagnosticsBundle(report: DiagnosticsReportV2): readonly TriageAnomaly[] {
  const anomalies: TriageAnomaly[] = [];
  const siteId = sanitizeSiteId(report.site.id);
  const selectorsPath =
    siteId === 'facebook' ? 'src/facebook/selectors.ts' : `src/sites/${siteId}/selectors.ts`;
  const bridgeOwner = `src/sites/${siteId}/page-world.ts & src/core/bridge.ts`;
  const themeElementOwner = `src/sites/${siteId}/theme-mapping.ts & src/core/theming/healer.ts`;

  const add = (
    severity: TriageSeverity,
    code: string,
    summary: string,
    ownerHint: string,
  ): void => {
    anomalies.push({ severity, code, summary: stripUnsafeChars(summary), ownerHint });
  };

  if (!report.site.enabled) {
    add(
      'info',
      'site-disabled',
      `Feed Sanity is currently disabled for ${siteId}.`,
      'src/core/site-settings.ts',
    );
  }

  if (report.site.permissionState === 'missing') {
    add(
      'critical',
      'missing-host-permission',
      `Optional site host permission for "${siteId}" is not granted; content scripts cannot attach.`,
      'src/platform/optional-sites.ts',
    );
  }

  for (const f of report.health.features) {
    if (f.state === 'failed') {
      add(
        'critical',
        'feature-failed',
        `Feature "${safeText(f.id, 'unknown')}" failed (${f.errors} errors): ${safeText(f.lastError, 'no error text')}`,
        `src/sites/${siteId}/ or src/features/`,
      );
    }
  }

  if (report.health.bridge.state === 'unavailable') {
    add(
      'critical',
      'bridge-unavailable',
      `Page-world bridge is unavailable: ${safeText(report.health.bridge.problem, 'no reply from page script')}`,
      bridgeOwner,
    );
  } else {
    const { timeout = 0, detached = 0, failed = 0 } = report.health.bridge.failures;
    if (timeout + detached + failed > 0) {
      add(
        'warning',
        'bridge-failures',
        `Page-world bridge recorded failures (timeout=${timeout}, detached=${detached}, failed=${failed}).`,
        bridgeOwner,
      );
    }
  }

  for (const scope of report.filters) {
    if (scope.guardTripped) {
      const burst = isRecord(scope.guardBurst)
        ? ` (${scope.guardBurst.hidden} hidden / ${scope.guardBurst.visible} visible in ${scope.guardBurst.windowMs}ms)`
        : '';
      add(
        'critical',
        'runaway-guard-tripped',
        `Runaway filter guard auto-paused scope "${safeText(scope.scope, 'unknown')}"${burst}; organic filters paused while ads stay blocked.`,
        'src/features/shared/item-filters.ts',
      );
    }
  }

  if (
    report.networkTap &&
    isFiniteNumber(report.networkTap.totalErrors) &&
    report.networkTap.totalErrors > 0
  ) {
    const errDetail = report.networkTap.lastError
      ? ` (${safeText(report.networkTap.lastError.ruleId)}/${safeText(report.networkTap.lastError.phase)}: ${safeText(report.networkTap.lastError.message)})`
      : '';
    add(
      'critical',
      'network-tap-errors',
      `Network tap recorded ${report.networkTap.totalErrors} errors${errDetail}.`,
      `src/sites/${siteId}/page-world.ts & src/engines/network-tap/index.ts`,
    );
  }

  if (report.env.conflictingExtensions.length > 0) {
    add(
      'warning',
      'conflicting-extension',
      `Conflicting styling extension detected: ${report.env.conflictingExtensions.map((ext) => safeText(ext)).join(', ')}.`,
      'User environment (Dark Reader / Stylus)',
    );
  }

  const brokenLocatorNames: string[] = [];
  for (const loc of report.locators) {
    if (loc.neverFound && !loc.optional && typeof loc.name === 'string') {
      brokenLocatorNames.push(safeText(loc.name));
    }
  }
  if (brokenLocatorNames.length > 0) {
    add(
      'warning',
      'locator-drift',
      `Required locators never matched: ${brokenLocatorNames.join(', ')}.`,
      selectorsPath,
    );
  }

  for (const dock of report.docks) {
    if (dock.hitMaxSteps) {
      add(
        'warning',
        'dock-max-steps',
        `Floating dock "${safeText(dock.tagPrefix, 'dock')}" hit MAX_RESOLVE_STEPS (${dock.resolveSteps}) at right=${dock.placement.right}px bottom=${dock.placement.bottom}px.`,
        'src/features/shared/scope-filter/placement.ts',
      );
    }
  }

  if (
    isFiniteNumber(report.health.domEnv.mutationsPerSec10s) &&
    report.health.domEnv.mutationsPerSec10s > MUTATION_STORM_THRESHOLD
  ) {
    add(
      'warning',
      'mutation-storm',
      `High DOM mutation throughput: ${report.health.domEnv.mutationsPerSec10s} mut/s (top tag: <${safeText(report.health.domEnv.topMutatedTag, 'unknown')}>).`,
      'src/core/page-watcher.ts / OWN_ATTR loop check',
    );
  }

  if (report.theming) {
    const t = report.theming;
    if (typeof t.backdrop.lastGlslError === 'string' && t.backdrop.lastGlslError) {
      add(
        'critical',
        'webgl-glsl-error',
        `WebGL shader error (${t.backdrop.glslErrorCount} total): ${safeText(t.backdrop.lastGlslError)}`,
        'src/core/theme-effects/renderers/webgl.ts & src/core/theme-engine/webgl2.ts',
      );
    }
    if (isFiniteNumber(t.cssom.crossOriginSkippedSheets) && t.cssom.crossOriginSkippedSheets > 0) {
      add(
        'info',
        'cross-origin-cssom',
        `${t.cssom.crossOriginSkippedSheets} cross-origin stylesheet(s) skipped by Layer 1 adaptive compiler (relying on Layer 2 ThemeHealer: ${t.healer.healedElements} healed).`,
        'src/core/theming/healer.ts',
      );
    }
    if (t.cssom.ruleCapHit) {
      add(
        'warning',
        'adaptive-rule-cap',
        `Adaptive CSSOM compiler hit MAX_RULES_PER_ROOT (${t.cssom.adaptiveRulesGenerated} rules generated).`,
        'src/core/theming/adaptive-compiler.ts',
      );
    }
    if (t.palette && !t.hostScheme.confirmed) {
      add(
        'warning',
        'unconfirmed-host-scheme',
        `Host polarity is unconfirmed (detected=${safeText(t.hostScheme.detected, 'unknown')}, source=${safeText(t.hostScheme.source, 'unknown')}) while applying ${safeText(t.palette.colorScheme, 'unknown')} theme.`,
        'src/core/theming/controller.ts',
      );
    }
    if (t.audit && isFiniteNumber(t.audit.score) && t.audit.score < LOW_AUDIT_SCORE_THRESHOLD) {
      add(
        'warning',
        'low-theme-audit-score',
        `Theme audit scored ${t.audit.score}/100 (contrast=${t.audit.summary.contrast}, polarity=${t.audit.summary.polarityLeak}, occlusion=${t.audit.summary.headerOcclusion}, shift=${t.audit.summary.layoutShift}).`,
        `src/sites/${siteId}/theme-mapping.ts & src/core/theming/`,
      );
    }
  }

  if (report.inspectedElement) {
    const el = report.inspectedElement;
    const tag = safeText(el.target.tag, 'div');
    if (isFiniteNumber(el.styles.bgDeltaL) && el.styles.bgDeltaL < MIN_INSET_SURFACE_DELTA_L) {
      add(
        'warning',
        'element-invisible-surface',
        `Pinpointed <${tag}> blends into parent background (OKLCH ΔL=${el.styles.bgDeltaL.toFixed(3)} < ${MIN_INSET_SURFACE_DELTA_L}; bg=${safeText(el.styles.backgroundColor, 'none')}, parent=${safeText(el.styles.parentBackgroundColor, 'none')}).`,
        themeElementOwner,
      );
    }
    if (
      isFiniteNumber(el.styles.textContrastRatio) &&
      el.styles.textContrastRatio < WCAG_AA_TEXT_CONTRAST
    ) {
      add(
        'warning',
        'element-low-contrast',
        `Pinpointed <${tag}> fails WCAG AA text contrast (${el.styles.textContrastRatio}:1 < ${WCAG_AA_TEXT_CONTRAST}:1; fg=${safeText(el.styles.color, 'none')}, bg=${safeText(el.styles.backgroundColor, 'none')}).`,
        themeElementOwner,
      );
    }
    if (
      el.pageWorldTrace &&
      el.pageWorldTrace.adSchemaKeysPresent.length > 0 &&
      (!el.trackedItemVerdict || el.trackedItemVerdict.hideReason === null)
    ) {
      add(
        'critical',
        'element-leaked-ad',
        `Pinpointed <${tag}> carries page-world ad schema keys (${el.pageWorldTrace.adSchemaKeysPresent.map((k) => safeText(k)).join(', ')}) but was NOT hidden (tracked=${el.trackedItemVerdict ? 'yes' : 'no'}, locators=[${el.matchingLocators.map((l) => safeText(l)).join(', ')}]).`,
        `${selectorsPath} & src/sites/${siteId}/page-world.ts`,
      );
    }
  }

  return anomalies;
}

function escapeSingleQuoted(text: string): string {
  return stripUnsafeChars(text).replaceAll('\\', '\\\\').replaceAll("'", "\\'");
}

function safeFixtureTag(tag: unknown): string {
  if (typeof tag !== 'string') {
    return 'div';
  }
  const normalized = tag.toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(normalized) || FORBIDDEN_FIXTURE_TAGS.has(normalized)) {
    return 'div';
  }
  return normalized;
}

function emitNodeSetup(
  varName: string,
  node: SanitizedNode,
  lines: string[],
  styles?: { readonly backgroundColor?: unknown; readonly color?: unknown },
): void {
  const safeTag = safeFixtureTag(node.tag);
  lines.push(`  const ${varName} = document.createElement('${safeTag}');`);
  const setAttr = (attr: string, val: unknown): void => {
    if (typeof val === 'string' && val) {
      lines.push(
        `  ${varName}.setAttribute('${escapeSingleQuoted(attr)}', '${escapeSingleQuoted(val)}');`,
      );
    }
  };
  const safeAriaLabel =
    typeof node.safeAriaLabel === 'string' && !node.safeAriaLabel.startsWith('[redacted:')
      ? node.safeAriaLabel
      : undefined;
  const scalarAttrs: readonly (readonly [string, unknown])[] = [
    ['role', node.role],
    ['data-testid', node.testId],
    ['data-pagelet', node.pagelet],
    ['data-index', node.dataIndex],
    ['data-type', node.dataType],
    ['aria-label', safeAriaLabel],
  ];
  for (const [attr, val] of scalarAttrs) {
    setAttr(attr, val);
  }
  if (Array.isArray(node.safeClasses) && node.safeClasses.length > 0) {
    const classes = node.safeClasses
      .filter((cls): cls is string => typeof cls === 'string' && cls.length > 0)
      .slice(0, MAX_FIXTURE_CLASSES)
      .join(' ');
    if (classes) {
      lines.push(`  ${varName}.className = '${escapeSingleQuoted(classes)}';`);
    }
  }
  if (isRecord(node.ariaStates)) {
    for (const [k, v] of Object.entries(node.ariaStates).slice(0, MAX_FIXTURE_ARIA_ATTRS)) {
      if (SAFE_ARIA_STATE_KEY.test(k) && typeof v === 'string' && SAFE_ARIA_STATE_VALUE.test(v)) {
        setAttr(k, v);
      }
    }
  }
  if (
    typeof node.textSummary === 'string' &&
    node.textSummary.startsWith('keyword:"') &&
    node.textSummary.endsWith('"')
  ) {
    const keyword = node.textSummary.slice('keyword:"'.length, -1);
    if (SAFE_KEYWORD_TEXT.test(keyword)) {
      lines.push(`  ${varName}.textContent = '${escapeSingleQuoted(keyword)}';`);
    }
  }
  if (typeof styles?.backgroundColor === 'string' && styles.backgroundColor) {
    lines.push(
      `  ${varName}.style.backgroundColor = '${escapeSingleQuoted(styles.backgroundColor)}';`,
    );
  }
  if (typeof styles?.color === 'string' && styles.color) {
    lines.push(`  ${varName}.style.color = '${escapeSingleQuoted(styles.color)}';`);
  }
}

/**
 * Generates a copy-pasteable Happy DOM / Vitest regression test fixture from a
 * pinpointed `ElementForensicCard`'s sanitized ancestor chain and local subtree.
 */
export function scaffoldHappyDomFixture(card: ElementForensicCard, siteId: string): string {
  const safeSite = sanitizeSiteId(siteId);
  const lines: string[] = [
    `// Auto-scaffolded from fs-diag-v2 inspectedElement (${safeSite})`,
    "import { expect, it } from 'vitest';",
    '',
    `it('reproduces ${safeSite} pinpointed element regression', () => {`,
  ];

  // Walk outermost -> innermost bounded ancestor chain without copying/reversing.
  const ancCount = Math.min(card.ancestors.length, MAX_FIXTURE_ANCESTORS);
  let parentVar = 'document.body';
  for (let outIdx = 0; outIdx < ancCount; outIdx++) {
    const anc = card.ancestors[ancCount - 1 - outIdx];
    if (!anc) {
      continue;
    }
    const isImmediateParent = outIdx === ancCount - 1;
    // Real Phase 2 forensics include `<body>` as the outermost ancestor; reuse
    // `document.body` instead of nesting a synthetic `<body>` element inside it.
    if (
      outIdx === 0 &&
      typeof anc.tag === 'string' &&
      anc.tag.toLowerCase() === 'body' &&
      anc.shadowBoundary !== 'open'
    ) {
      if (
        isImmediateParent &&
        typeof card.styles.parentBackgroundColor === 'string' &&
        card.styles.parentBackgroundColor
      ) {
        lines.push(
          `  document.body.style.backgroundColor = '${escapeSingleQuoted(card.styles.parentBackgroundColor)}';`,
        );
      }
      continue;
    }
    const varName = `anc${outIdx}`;
    emitNodeSetup(
      varName,
      anc,
      lines,
      isImmediateParent && typeof card.styles.parentBackgroundColor === 'string'
        ? { backgroundColor: card.styles.parentBackgroundColor }
        : undefined,
    );
    lines.push(`  ${parentVar}.append(${varName});`);
    if (anc.shadowBoundary === 'open') {
      const srVar = `sr${outIdx}`;
      lines.push(`  const ${srVar} = ${varName}.attachShadow({ mode: 'open' });`);
      parentVar = srVar;
    } else {
      parentVar = varName;
    }
  }

  emitNodeSetup('target', card.target, lines, {
    backgroundColor: card.styles.backgroundColor,
    color: card.styles.color,
  });
  lines.push(`  ${parentVar}.append(target);`);

  let shadowTargetVar: string | undefined;
  for (const [i, child] of card.localSubtree.slice(0, MAX_FIXTURE_SUBTREE_NODES).entries()) {
    const childVar = `child${i}`;
    emitNodeSetup(childVar, child, lines);
    if (child.shadowBoundary === 'open') {
      if (!shadowTargetVar) {
        shadowTargetVar = 'targetShadow';
        lines.push(`  const ${shadowTargetVar} = target.attachShadow({ mode: 'open' });`);
      }
      lines.push(`  ${shadowTargetVar}.append(${childVar});`);
    } else {
      lines.push(`  target.append(${childVar});`);
    }
  }

  lines.push(
    '',
    '  // TODO: run site feature / theming / locator under test against `target`',
    '  expect(target.isConnected).toBe(true);',
    '});',
  );
  return lines.join('\n');
}

/** Builds the structured JSON triage payload shared by `scripts/diag-inspect.mjs --json` and tests. */
export function buildTriagePayload(
  report: DiagnosticsReportV2,
  options: { readonly includeFixture?: boolean } = {},
): TriagePayload {
  const anomalies = analyzeDiagnosticsBundle(report);
  const fixture =
    options.includeFixture && report.inspectedElement
      ? scaffoldHappyDomFixture(report.inspectedElement, report.site.id)
      : undefined;
  return {
    site: report.site,
    anomalies,
    ...(fixture ? { fixture } : {}),
  };
}

/** Formats a concise terminal triage summary (and optional Happy DOM fixture) for maintainers. */
export function formatTriageSummary(
  report: DiagnosticsReportV2,
  options: { readonly includeFixture?: boolean } = {},
): string {
  const { anomalies, fixture } = buildTriagePayload(report, options);
  const lines: string[] = [
    `Feed Sanity Triage Summary (fs-diag-v${report.schemaVersion})`,
    `Site: ${safeText(report.site.displayName, 'Unknown')} (${sanitizeSiteId(report.site.id)}) | Page: ${safeText(report.site.pageType, 'unknown')} | Enabled: ${Boolean(report.site.enabled)} | Attached: ${Boolean(report.site.attached)}`,
    `Env: v${safeText(report.env.version, '?')} (${safeText(report.env.build, '?')}) | ${safeText(report.env.browserFamily, '?')} / ${safeText(report.env.osFamily, '?')} | ${report.env.viewport.width}x${report.env.viewport.height}@${report.env.viewport.dpr}x`,
    `Captured: ${safeText(report.capturedAtUtc)}`,
    '',
  ];

  if (anomalies.length === 0) {
    lines.push('Anomalies: none detected.');
  } else {
    lines.push(`Anomalies (${anomalies.length}):`);
    for (const a of anomalies) {
      lines.push(`  [${a.severity.toUpperCase()}] (${a.code}) ${a.summary}`);
      lines.push(`    -> Likely owner: ${a.ownerHint}`);
    }
  }

  if (report.inspectedElement) {
    const el = report.inspectedElement;
    const deltaText = isFiniteNumber(el.styles.bgDeltaL) ? el.styles.bgDeltaL.toFixed(3) : 'n/a';
    const contrastText = isFiniteNumber(el.styles.textContrastRatio)
      ? String(el.styles.textContrastRatio)
      : 'n/a';
    lines.push(
      '',
      `Pinpointed Element: <${safeText(el.target.tag, 'div')}> (${el.styles.rect.w}x${el.styles.rect.h}px, bg=${safeText(el.styles.backgroundColor, 'none')}, ΔL=${deltaText}, contrast=${contrastText})`,
      `  Matching locators: ${el.matchingLocators.length > 0 ? el.matchingLocators.map((l) => safeText(l)).join(', ') : '(none)'}`,
      `  Winning CSS rules: ${el.winningRules.length}`,
    );
    for (const r of el.winningRules.slice(-5)) {
      const layerPart =
        typeof r.layer === 'string' && r.layer ? ` @layer ${safeText(r.layer)}` : '';
      lines.push(
        `    - [${safeText(r.source, 'unknown')}${layerPart}] ${safeText(r.selector)} { ${safeText(r.property)}: ${safeText(r.value)}${r.important ? ' !important' : ''} }`,
      );
    }
    if (fixture) {
      lines.push('', '--- Happy DOM Fixture Scaffold ---', fixture);
    }
  } else if (options.includeFixture) {
    lines.push('', 'No `inspectedElement` present in this bundle — skipping fixture scaffold.');
  }

  return `${lines.join('\n')}\n`;
}
