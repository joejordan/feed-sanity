// Local maintainer triage engine for `fs-diag-v2` bug reports:
// - Parses raw `.json` files or pasted GitHub issue / Markdown reports.
// - Runs an automated root-cause anomaly checklist covering our multi-site bug corpus.
// - Scaffolds a clean Happy DOM unit-test fixture directly from `inspectedElement`.
//
// Uses explicit `.ts` imports of zero-DOM modules so Node's native TypeScript
// runner can import this directly from `scripts/diag-inspect.mjs` with zero build step.

import type {
  CompactRect,
  DiagnosticsReportV2,
  ElementForensicCard,
  SanitizedNode,
} from './schema.ts';
import { MIN_INSET_SURFACE_DELTA_L, WCAG_AA_TEXT_CONTRAST } from '../core/theming/color.ts';
import { DOM_AD_DISCLOSURE_KEYWORDS, sanitizeSiteId } from './schema.ts';
import { isPlainRecord as isRecord } from './schema-codec.ts';
import { validateDiagnosticsReportV2 } from './schema-validate.ts';

export const MAX_DIAG_INPUT_CHARS = 2 * 1024 * 1024;
const MUTATION_STORM_THRESHOLD = 200;
const LOW_AUDIT_SCORE_THRESHOLD = 95;
// Matches `MAX_ANCESTORS` (12) + 1 trailing semantic landmark appended by deep-DOM climbing.
const MAX_FIXTURE_ANCESTORS = 13;
const MAX_FIXTURE_SUBTREE_NODES = 8;
const MAX_FIXTURE_CLASSES = 12;
const MAX_FIXTURE_ARIA_ATTRS = 16;

// Built-in HTML tags allowed by the DOM spec to host an open ShadowRoot (plus custom elements with `-`).
const SHADOW_HOSTABLE_TAGS = new Set([
  'article',
  'aside',
  'blockquote',
  'body',
  'div',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'main',
  'nav',
  'p',
  'section',
  'span',
]);

function canHostShadowRoot(tag: string): boolean {
  return tag.includes('-') || SHADOW_HOSTABLE_TAGS.has(tag);
}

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
const SAFE_FS_ATTR_KEY = /^data-(?:fs|feed-sanity)-[a-z0-9-]{1,40}$/;
const SAFE_CSS_VAR_KEY = /^--[a-zA-Z0-9_-]{1,60}$/;
const SAFE_KEYWORD_TEXT = /^[a-z0-9 ]{1,40}$/i;
const FENCE_OPEN = /^(`{3,})\s*([^\s`]*)(?:\s[^`]*)?$/;
const NESTED_CARD_SURFACE_SLOTS = new Set(['leafCards', 'softSurfaces', 'feedCards']);
const FEED_PAGE_TYPE_RE =
  /(?:^|[^a-z])(feed|newsfeed|home|timeline|explore|for-you|following)(?:$|[^a-z])/i;

function extractKeywordSummary(textSummary: unknown): string | null {
  if (
    typeof textSummary === 'string' &&
    textSummary.startsWith('keyword:"') &&
    textSummary.endsWith('"')
  ) {
    return textSummary.slice('keyword:"'.length, -1);
  }
  return null;
}

export type TriageSeverity = 'critical' | 'warning' | 'info';

export interface TriageAnomaly {
  readonly severity: TriageSeverity;
  readonly code: string;
  readonly summary: string;
  readonly ownerHint: string;
}

export interface TriageFormatOptions {
  readonly includeFixture?: boolean;
  readonly includeConfig?: boolean;
  readonly includeEvents?: boolean;
  readonly includeAll?: boolean;
}

export interface TriagePayload {
  readonly site: DiagnosticsReportV2['site'];
  readonly anomalies: readonly TriageAnomaly[];
  readonly config?: DiagnosticsReportV2['config'];
  readonly recentEvents?: DiagnosticsReportV2['recentEvents'];
  readonly fixture?: string;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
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
    // Line terminators (\r, \n, U+2028, U+2029) and tabs -> single space.
    if (code === 0x09 || code === 0x0a || code === 0x0d || code === 0x20_28 || code === 0x20_29) {
      if (!out.endsWith(' ')) {
        out += ' ';
      }
      i++;
      continue;
    }
    // Skip remaining C0/DEL/C1 control characters.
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

export type ParseBundleResult =
  | { readonly ok: true; readonly report: DiagnosticsReportV2 }
  | { readonly ok: false; readonly error: string };

export type ParseAllBundlesResult =
  | { readonly ok: true; readonly reports: readonly DiagnosticsReportV2[] }
  | { readonly ok: false; readonly error: string };

function tryParseJsonV2WithError(raw: string): ParseBundleResult | null {
  if (!raw.startsWith('{') || !raw.endsWith('}') || !raw.includes('"schemaVersion"')) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: stripUnsafeChars(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`),
    };
  }
  const validated = validateDiagnosticsReportV2(parsed);
  if (validated.ok) {
    return { ok: true, report: validated.value };
  }
  return {
    ok: false,
    error: stripUnsafeChars(`Invalid fs-diag-v2 at ${validated.path}: ${validated.reason}`),
  };
}

/**
 * Unwraps `gh issue view <n> --json body,comments` JSON envelopes into plain
 * Markdown text so piped GitHub CLI output works without a manual `-q` filter.
 */
function unwrapGhIssueJsonEnvelope(trimmed: string): string | null {
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || Object.hasOwn(parsed, 'schemaVersion')) {
    return null;
  }
  const parts: string[] = [];
  if (typeof parsed.body === 'string' && parsed.body.trim()) {
    parts.push(parsed.body);
  }
  if (Array.isArray(parsed.comments)) {
    for (const comment of parsed.comments) {
      if (isRecord(comment) && typeof comment.body === 'string' && comment.body.trim()) {
        parts.push(comment.body);
      }
    }
  }
  return parts.length > 0 ? parts.join('\n\n') : null;
}

function scanDiagnosticsBundles(
  input: string,
  firstOnly: boolean,
  depth = 0,
): ParseAllBundlesResult {
  if (!input) {
    return { ok: false, error: 'Input is empty.' };
  }
  if (input.length > MAX_DIAG_INPUT_CHARS) {
    return {
      ok: false,
      error: `Input exceeds maximum size (${MAX_DIAG_INPUT_CHARS} bytes).`,
    };
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: 'Input is empty.' };
  }
  const direct = tryParseJsonV2WithError(trimmed);
  if (direct?.ok) {
    return { ok: true, reports: [direct.report] };
  }
  let lastError = direct?.error;
  if (!trimmed.includes('```')) {
    if (depth === 0) {
      const unwrapped = unwrapGhIssueJsonEnvelope(trimmed);
      if (unwrapped) {
        return scanDiagnosticsBundles(unwrapped, firstOnly, 1);
      }
    }
    return {
      ok: false,
      error: lastError ?? 'Could not find a valid fs-diag-v2 JSON bundle in the input.',
    };
  }

  const reports: DiagnosticsReportV2[] = [];
  let pos = 0;
  const len = trimmed.length;
  let openFenceLen = 0;
  let acceptFence = false;
  let bodyStart = -1;

  const inspectCandidate = (candidate: string): boolean => {
    const res = tryParseJsonV2WithError(candidate);
    if (res?.ok) {
      reports.push(res.report);
      return firstOnly;
    }
    if (res) {
      lastError = res.error;
    }
    return false;
  };

  while (pos < len) {
    const nl = trimmed.indexOf('\n', pos);
    const lineEnd = nl === -1 ? len : nl;
    const stripped = trimmed.slice(pos, lineEnd).trim();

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
      if (
        acceptFence &&
        bodyStart <= pos &&
        inspectCandidate(trimmed.slice(bodyStart, pos).trim())
      ) {
        return { ok: true, reports };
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
    inspectCandidate(trimmed.slice(bodyStart).trim());
  }

  if (reports.length > 0) {
    return { ok: true, reports };
  }
  if (depth === 0) {
    const unwrapped = unwrapGhIssueJsonEnvelope(trimmed);
    if (unwrapped) {
      return scanDiagnosticsBundles(unwrapped, firstOnly, 1);
    }
  }
  return {
    ok: false,
    error: lastError ?? 'Could not find a valid fs-diag-v2 JSON bundle in the input.',
  };
}

/**
 * Extracts a `DiagnosticsReportV2` payload from a raw `.json` file or pasted
 * Markdown / GitHub issue body, returning a path-exact validation error if found
 * JSON fails schema validation.
 */
export function parseDiagnosticsBundleWithError(input: string): ParseBundleResult {
  const res = scanDiagnosticsBundles(input, true);
  return res.ok ? { ok: true, report: res.reports[0]! } : res;
}

/**
 * Extracts a `DiagnosticsReportV2` payload from either a raw `.json` file or
 * pasted Markdown / GitHub issue body containing a fenced JSON block.
 */
export function parseDiagnosticsBundle(input: string): DiagnosticsReportV2 | null {
  const res = scanDiagnosticsBundles(input, true);
  return res.ok ? res.reports[0]! : null;
}

/**
 * Extracts all valid `DiagnosticsReportV2` bundles from a raw `.json` payload
 * or a multi-comment Markdown / GitHub issue thread, returning a path-exact
 * validation error when none succeed.
 */
export function parseAllDiagnosticsBundlesWithError(input: string): ParseAllBundlesResult {
  return scanDiagnosticsBundles(input, false);
}

/**
 * Extracts all valid `DiagnosticsReportV2` bundles from a raw `.json` payload
 * or a multi-comment Markdown / GitHub issue thread.
 */
export function parseAllDiagnosticsBundles(input: string): readonly DiagnosticsReportV2[] {
  const res = scanDiagnosticsBundles(input, false);
  return res.ok ? res.reports : [];
}

function collectDomAdSignals(el: ElementForensicCard): readonly string[] {
  const domAdSignals: string[] = [];
  const inspectDomNode = (node: SanitizedNode): void => {
    const lowerAria =
      typeof node.safeAriaLabel === 'string' ? node.safeAriaLabel.toLowerCase() : '';
    if (lowerAria && DOM_AD_DISCLOSURE_KEYWORDS.has(lowerAria)) {
      domAdSignals.push(`aria-label="${lowerAria}"`);
    }
    const lowerTitle = typeof node.safeTitle === 'string' ? node.safeTitle.toLowerCase() : '';
    if (lowerTitle && DOM_AD_DISCLOSURE_KEYWORDS.has(lowerTitle)) {
      domAdSignals.push(`title="${lowerTitle}"`);
    }
    const kw = extractKeywordSummary(node.textSummary)?.toLowerCase();
    if (kw && DOM_AD_DISCLOSURE_KEYWORDS.has(kw)) {
      domAdSignals.push(`text="${kw}"`);
    }
    if (Array.isArray(node.adAttrNames)) {
      for (const attr of node.adAttrNames) {
        if (typeof attr === 'string') {
          const safeAttr = safeText(attr);
          if (safeAttr) {
            domAdSignals.push(safeAttr);
          }
        }
      }
    }
  };
  inspectDomNode(el.target);
  for (const child of el.localSubtree) {
    inspectDomNode(child);
  }
  return [...new Set(domAdSignals)].slice(0, 6);
}

function formatWinningRule(r: ElementForensicCard['winningRules'][number]): string {
  const layerPart = typeof r.layer === 'string' && r.layer ? ` @layer ${safeText(r.layer)}` : '';
  return `[${safeText(r.source, 'unknown')}${layerPart}] ${safeText(r.selector)} { ${safeText(r.property)}: ${safeText(r.value)}${r.important ? ' !important' : ''} }`;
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

  if (!report.site.attached) {
    add(
      'info',
      'detached-report',
      `Captured in standalone/detached mode (${siteId}); live DOM, filter, and theme telemetry are unavailable.`,
      'src/entrypoints/options/main.tsx',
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

  if (
    isRecord(report.health.boot) &&
    report.health.boot.initialReadyState === 'complete' &&
    report.site.attached
  ) {
    const startMs = isFiniteNumber(report.health.boot.featuresStartedMs)
      ? String(report.health.boot.featuresStartedMs)
      : 'n/a';
    add(
      'warning',
      'late-content-script-boot',
      `Content script started after document readyState="complete" (featuresStartedMs=${startMs}, earlyThemeCacheHit=${Boolean(report.health.boot.earlyThemeCacheHit)}); explains first-load ad or theme flashes.`,
      'src/core/site.ts & src/entrypoints/background.ts',
    );
  }

  if (
    isRecord(report.config.customFilters) &&
    isFiniteNumber(report.config.customFilters.invalid) &&
    report.config.customFilters.invalid > 0
  ) {
    add(
      'warning',
      'invalid-custom-filters',
      `${report.config.customFilters.invalid} user custom filter rule(s) failed validation and are skipped.`,
      'src/core/custom-filters.ts',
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

  let maxTrackedItems = 0;
  for (const scope of report.filters) {
    if (isRecord(scope.itemStats)) {
      if (isFiniteNumber(scope.itemStats.tracked) && scope.itemStats.tracked > maxTrackedItems) {
        maxTrackedItems = scope.itemStats.tracked;
      }
      if (isFiniteNumber(scope.itemStats.unrecognised) && scope.itemStats.unrecognised >= 3) {
        const tracked = isFiniteNumber(scope.itemStats.tracked) ? scope.itemStats.tracked : 0;
        add(
          'warning',
          'unrecognised-feed-slots',
          `Scope "${safeText(scope.scope, 'unknown')}" saw ${scope.itemStats.unrecognised} unrecognised feed slots (tracked=${tracked}); likely DOM wrapper or ad-slot drift.`,
          selectorsPath,
        );
      }
    }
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

  if (report.networkTap) {
    const tap = report.networkTap;
    const tapOwner = `src/sites/${siteId}/page-world.ts & src/engines/network-tap/index.ts`;
    if (isFiniteNumber(tap.totalErrors) && tap.totalErrors > 0) {
      const errDetail = tap.lastError
        ? ` (${safeText(tap.lastError.ruleId)}/${safeText(tap.lastError.phase)}: ${safeText(tap.lastError.message)})`
        : '';
      add(
        'critical',
        'network-tap-errors',
        `Network tap recorded ${tap.totalErrors} errors${errDetail}.`,
        tapOwner,
      );
    }
    if (
      tap.active &&
      isFiniteNumber(tap.totalMatched) &&
      tap.totalMatched === 0 &&
      (maxTrackedItems > 0 || FEED_PAGE_TYPE_RE.test(safeText(report.site.pageType)))
    ) {
      add(
        'warning',
        'network-tap-zero-matches',
        `Network tap is active on ${siteId} (${safeText(report.site.pageType)}) but matched 0 API requests; URL pattern may have drifted.`,
        tapOwner,
      );
    }
    if (Array.isArray(tap.rules)) {
      for (const rule of tap.rules) {
        if (!isRecord(rule) || !isFiniteNumber(rule.matched)) {
          continue;
        }
        const kind = rule.kind;
        if (
          kind === 'transform' &&
          rule.matched >= 5 &&
          isFiniteNumber(rule.transformed) &&
          rule.transformed === 0
        ) {
          add(
            'warning',
            'network-tap-zero-effect',
            `Transform rule "${safeText(rule.id, 'rule')}" matched ${rule.matched} responses but transformed 0; API payload schema may have changed.`,
            tapOwner,
          );
        } else if (
          kind === 'observe' &&
          rule.matched >= 3 &&
          (!isFiniteNumber(rule.observed) || rule.observed === 0)
        ) {
          add(
            'warning',
            'network-tap-zero-effect',
            `Observe rule "${safeText(rule.id, 'rule')}" matched ${rule.matched} responses but indexed 0 items; API payload schema may have changed.`,
            tapOwner,
          );
        }
      }
    }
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
  const degradedLocatorNames: string[] = [];
  const invalidLocatorNames: string[] = [];
  const overriddenLocatorNames: string[] = [];
  for (const loc of report.locators) {
    const locName = typeof loc.name === 'string' ? safeText(loc.name) : '';
    if (!locName) {
      continue;
    }
    if (loc.neverFound && !loc.optional) {
      brokenLocatorNames.push(locName);
    }
    if (loc.overridden) {
      overriddenLocatorNames.push(locName);
    }
    if (Array.isArray(loc.strategies)) {
      const primary = loc.strategies[0];
      if (
        loc.strategies.length > 1 &&
        isRecord(primary) &&
        isFiniteNumber(primary.lookups) &&
        primary.lookups >= 10 &&
        primary.found === 0 &&
        isFiniteNumber(loc.found) &&
        loc.found > 0
      ) {
        degradedLocatorNames.push(locName);
      }
      if (
        loc.strategies.some(
          (s) =>
            isRecord(s) && (s.state === 'invalid' || (isFiniteNumber(s.errors) && s.errors > 0)),
        )
      ) {
        invalidLocatorNames.push(locName);
      }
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
  if (degradedLocatorNames.length > 0) {
    add(
      'warning',
      'locator-fallback-degraded',
      `Primary locator strategy failed (falling back to secondary): ${degradedLocatorNames.join(', ')}.`,
      selectorsPath,
    );
  }
  if (invalidLocatorNames.length > 0) {
    add(
      'warning',
      'locator-strategy-invalid',
      `Locator strategy syntax/runtime error recorded on: ${invalidLocatorNames.join(', ')}.`,
      selectorsPath,
    );
  }
  if (overriddenLocatorNames.length > 0) {
    add(
      'info',
      'locator-overridden',
      `User custom locator overrides active for: ${overriddenLocatorNames.join(', ')}.`,
      'User Diagnostics → Locator overrides',
    );
  }

  for (const dock of report.docks) {
    const dockTag = safeText(dock.tagPrefix, 'dock');
    if (dock.hitMaxSteps) {
      add(
        'warning',
        'dock-max-steps',
        `Floating dock "${dockTag}" hit MAX_RESOLVE_STEPS (${dock.resolveSteps}) at right=${dock.placement.right}px bottom=${dock.placement.bottom}px.`,
        'src/features/shared/scope-filter/placement.ts',
      );
    }
    if (
      dock.visible &&
      isRecord(dock.appliedPlacement) &&
      isFiniteNumber(dock.appliedPlacement.right) &&
      isFiniteNumber(dock.appliedPlacement.bottom) &&
      isFiniteNumber(dock.placement.right) &&
      isFiniteNumber(dock.placement.bottom) &&
      (Math.abs(dock.appliedPlacement.right - dock.placement.right) > 4 ||
        Math.abs(dock.appliedPlacement.bottom - dock.placement.bottom) > 4)
    ) {
      add(
        'warning',
        'dock-stale-placement',
        `Floating dock "${dockTag}" applied position (right=${dock.appliedPlacement.right}px, bottom=${dock.appliedPlacement.bottom}px) differs from freshly computed placement (right=${dock.placement.right}px, bottom=${dock.placement.bottom}px); missed obstacle mutation/resize trigger.`,
        'src/features/shared/scope-filter/instrument.ts & src/features/shared/scope-filter/placement.ts',
      );
    }
    if (Array.isArray(dock.cornerStackHits)) {
      const acceptedHit = dock.cornerStackHits.find((h) => isRecord(h) && h.verdict === 'accepted');
      const unmatchedFixedHit =
        Array.isArray(dock.matchedObstacles) && dock.matchedObstacles.length === 0
          ? dock.cornerStackHits.find(
              (h) =>
                isRecord(h) &&
                h.verdict === 'rejected:non-interactive' &&
                (h.position === 'fixed' || h.position === 'sticky'),
            )
          : undefined;
      if (acceptedHit) {
        add(
          'warning',
          'dock-corner-overlap',
          `Floating dock "${dockTag}" overlaps recognized obstacle (${safeText(acceptedHit.desc, 'element')}) at its current corner position.`,
          'src/features/shared/scope-filter/placement.ts',
        );
      } else if (unmatchedFixedHit) {
        add(
          'warning',
          'dock-corner-overlap',
          `Floating dock "${dockTag}" sits over an unmatched ${safeText(unmatchedFixedHit.position)} element (${safeText(unmatchedFixedHit.desc, 'element')}, verdict=${safeText(unmatchedFixedHit.verdict)}); obstacle selector or classifier may be missing it.`,
          'src/features/shared/scope-filter/placement.ts',
        );
      }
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
    if ((isFiniteNumber(t.customCssBytes) && t.customCssBytes > 0) || t.hasExternalCssUrl) {
      const bytes = isFiniteNumber(t.customCssBytes) ? t.customCssBytes : 0;
      add(
        'info',
        'custom-css-active',
        `User custom CSS is active (${bytes} bytes, externalUrl=${Boolean(t.hasExternalCssUrl)}).`,
        'User Appearance → Custom CSS',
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
    if (Array.isArray(el.matchedSurfaceSlots) && Array.isArray(el.ancestorSurfaceSlots)) {
      const nestedCollisions = el.matchedSurfaceSlots.filter(
        (slot) =>
          typeof slot === 'string' &&
          NESTED_CARD_SURFACE_SLOTS.has(slot) &&
          el.ancestorSurfaceSlots?.includes(slot),
      );
      if (nestedCollisions.length > 0) {
        add(
          'warning',
          'nested-surface-slot-collision',
          `Pinpointed <${tag}> AND an ancestor both match surface slot(s) [${nestedCollisions.join(', ')}]; double-applied finishes or hover effects likely.`,
          `src/sites/${siteId}/theme-mapping.ts`,
        );
      }
    }
    const notHidden = !el.trackedItemVerdict || el.trackedItemVerdict.hideReason === null;
    const hasPageWorldAdKeys = Boolean(
      el.pageWorldTrace && el.pageWorldTrace.adSchemaKeysPresent.length > 0,
    );
    if (hasPageWorldAdKeys && notHidden && el.pageWorldTrace) {
      add(
        'critical',
        'element-leaked-ad',
        `Pinpointed <${tag}> carries page-world ad schema keys (${el.pageWorldTrace.adSchemaKeysPresent.map((k) => safeText(k)).join(', ')}) but was NOT hidden (tracked=${el.trackedItemVerdict ? 'yes' : 'no'}, locators=[${el.matchingLocators.map((l) => safeText(l)).join(', ')}]).`,
        `${selectorsPath} & src/sites/${siteId}/page-world.ts`,
      );
    } else if (
      notHidden &&
      el.styles.display !== 'none' &&
      isFiniteNumber(el.styles.rect.h) &&
      el.styles.rect.h > 4
    ) {
      const uniqueSignals = collectDomAdSignals(el);
      if (uniqueSignals.length > 0) {
        add(
          'critical',
          'element-leaked-dom-ad',
          `Visible pinpointed <${tag}> carries DOM ad markers (${uniqueSignals.join(', ')}) but was NOT hidden (tracked=${el.trackedItemVerdict ? 'yes' : 'no'}, locators=[${el.matchingLocators.map((l) => safeText(l)).join(', ')}]).`,
          selectorsPath,
        );
      }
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

interface FixtureNodeStyles {
  readonly backgroundColor?: unknown;
  readonly color?: unknown;
  readonly display?: unknown;
  readonly position?: unknown;
  readonly zIndex?: unknown;
  readonly opacity?: unknown;
  readonly backdropFilter?: unknown;
  readonly boxShadow?: unknown;
  readonly borderColor?: unknown;
  readonly backgroundImage?: unknown;
}

const DEFAULT_STYLE_VALUES: Readonly<Record<keyof FixtureNodeStyles, ReadonlySet<string>>> = {
  backgroundColor: new Set(['']),
  color: new Set(['']),
  display: new Set(['', 'block', 'inline']),
  position: new Set(['', 'static']),
  zIndex: new Set(['', 'auto', '0']),
  opacity: new Set(['', '1']),
  backdropFilter: new Set(['', 'none']),
  boxShadow: new Set(['', 'none']),
  borderColor: new Set(['', 'rgba(0, 0, 0, 0)', 'transparent']),
  backgroundImage: new Set(['', 'none']),
};

function emitNodeSetup(
  varName: string,
  node: SanitizedNode,
  lines: string[],
  styles?: FixtureNodeStyles,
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
  const safeTitle =
    typeof node.safeTitle === 'string' && !node.safeTitle.startsWith('[redacted:')
      ? node.safeTitle
      : undefined;
  const scalarAttrs: readonly (readonly [string, unknown])[] = [
    ['role', node.role],
    ['data-testid', node.testId],
    ['data-pagelet', node.pagelet],
    ['data-index', node.dataIndex],
    ['data-type', node.dataType],
    ['aria-label', safeAriaLabel],
    ['title', safeTitle],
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
  if (isRecord(node.fsAttrs)) {
    for (const [k, v] of Object.entries(node.fsAttrs).slice(0, MAX_FIXTURE_ARIA_ATTRS)) {
      if (
        SAFE_FS_ATTR_KEY.test(k) &&
        typeof v === 'string' &&
        v !== '<redacted>' &&
        v !== '<present>'
      ) {
        lines.push(
          `  ${varName}.setAttribute('${escapeSingleQuoted(k)}', '${escapeSingleQuoted(v)}');`,
        );
      }
    }
  }
  const keyword = extractKeywordSummary(node.textSummary);
  if (keyword && SAFE_KEYWORD_TEXT.test(keyword)) {
    lines.push(`  ${varName}.textContent = '${escapeSingleQuoted(keyword)}';`);
  }
  if (styles) {
    for (const key of Object.keys(DEFAULT_STYLE_VALUES) as Array<keyof FixtureNodeStyles>) {
      const val = styles[key];
      if (typeof val === 'string' && !DEFAULT_STYLE_VALUES[key].has(val)) {
        lines.push(`  ${varName}.style.${key} = '${escapeSingleQuoted(val)}';`);
      }
    }
  }
}

function hasNonZeroRect(rect: unknown): rect is CompactRect {
  return (
    isRecord(rect) &&
    isFiniteNumber(rect.x) &&
    isFiniteNumber(rect.y) &&
    isFiniteNumber(rect.w) &&
    isFiniteNumber(rect.h) &&
    (rect.w > 0 || rect.h > 0)
  );
}

export interface ScaffoldFixtureOptions {
  /** Emit Vitest `import` and `afterEach` preamble (default `true`; `false` for extra cases in a multi-fixture file). */
  readonly includePreamble?: boolean;
  /** Optional suffix appended to the `it(...)` test title so multiple cases have distinct names. */
  readonly titleSuffix?: string;
}

/**
 * Generates a copy-pasteable Happy DOM / Vitest regression test fixture from a
 * pinpointed `ElementForensicCard`'s sanitized ancestor chain, local subtree,
 * CSS variables, non-default styles, and bounding rect.
 */
export function scaffoldHappyDomFixture(
  card: ElementForensicCard,
  siteId: string,
  options: ScaffoldFixtureOptions = {},
): string {
  const safeSite = sanitizeSiteId(siteId);
  const includePreamble = options.includePreamble ?? true;
  const suffix = options.titleSuffix ? ` ${escapeSingleQuoted(options.titleSuffix)}` : '';
  const lines: string[] = [`// Auto-scaffolded from fs-diag-v2 inspectedElement (${safeSite})`];

  // Forensics context header so maintainers have full signal inside the fixture file.
  const deltaText = isFiniteNumber(card.styles.bgDeltaL) ? card.styles.bgDeltaL.toFixed(3) : 'n/a';
  const contrastText = isFiniteNumber(card.styles.textContrastRatio)
    ? `${card.styles.textContrastRatio}:1`
    : 'n/a';
  lines.push(`// Visual: bgDeltaL=${deltaText}, textContrast=${contrastText}`);
  if (card.matchingLocators.length > 0) {
    lines.push(`// Locators: ${card.matchingLocators.map((l) => safeText(l)).join(', ')}`);
  }
  if (card.matchedSurfaceSlots && card.matchedSurfaceSlots.length > 0) {
    lines.push(`// Surface slots: ${card.matchedSurfaceSlots.map((s) => safeText(s)).join(', ')}`);
  }
  if (card.trackedItemVerdict) {
    lines.push(
      `// Filter verdict: scope=${safeText(card.trackedItemVerdict.scope)}, hideReason=${safeText(card.trackedItemVerdict.hideReason, 'none')}, customMatches=${card.trackedItemVerdict.matchedCustomRuleCount}`,
    );
  }
  if (card.pageWorldTrace && card.pageWorldTrace.adSchemaKeysPresent.length > 0) {
    lines.push(
      `// Page-world ad keys: ${card.pageWorldTrace.adSchemaKeysPresent.map((k) => safeText(k)).join(', ')}`,
    );
  }
  for (const r of card.winningRules.slice(-4)) {
    lines.push(`// Winning rule: ${formatWinningRule(r)}`);
  }

  if (includePreamble) {
    lines.push(
      "import { afterEach, expect, it } from 'vitest';",
      '',
      'afterEach(() => {',
      '  document.body.replaceChildren();',
      "  document.documentElement.removeAttribute('style');",
      '});',
      '',
    );
  }
  lines.push(`it('reproduces ${safeSite} pinpointed element regression${suffix}', () => {`);

  // Restore captured CSS custom properties on :root so theme tokens match.
  if (isRecord(card.styles.cssVars)) {
    for (const [key, val] of Object.entries(card.styles.cssVars)) {
      if (SAFE_CSS_VAR_KEY.test(key) && typeof val === 'string' && val) {
        lines.push(
          `  document.documentElement.style.setProperty('${escapeSingleQuoted(key)}', '${escapeSingleQuoted(val)}');`,
        );
      }
    }
  }

  const rectStubs: Array<readonly [string, CompactRect]> = [];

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
    if (hasNonZeroRect(anc.rect)) {
      rectStubs.push([varName, anc.rect]);
    }
    if (anc.shadowBoundary === 'open' && canHostShadowRoot(safeFixtureTag(anc.tag))) {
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
    display: card.styles.display,
    position: card.styles.position,
    zIndex: card.styles.zIndex,
    opacity: card.styles.opacity,
    backdropFilter: card.styles.backdropFilter,
    boxShadow: card.styles.boxShadow,
    borderColor: card.styles.borderColor,
    backgroundImage: card.styles.backgroundImage,
  });
  lines.push(`  ${parentVar}.append(target);`);
  if (hasNonZeroRect(card.styles.rect)) {
    rectStubs.push(['target', card.styles.rect]);
  }

  // Reconstruct localSubtree parent/child nesting via `parentIdx` (-1 = direct child of target).
  const shadowContainers = new Map<string, string>();
  const hostTags = new Map<string, string>([['target', safeFixtureTag(card.target.tag)]]);
  const getAppendParent = (hostVar: string, acrossShadow: boolean): string => {
    if (!acrossShadow || !canHostShadowRoot(hostTags.get(hostVar) ?? 'div')) {
      return hostVar;
    }
    let shadowVar = shadowContainers.get(hostVar);
    if (!shadowVar) {
      shadowVar = `${hostVar}Shadow`;
      shadowContainers.set(hostVar, shadowVar);
      lines.push(`  const ${shadowVar} = ${hostVar}.attachShadow({ mode: 'open' });`);
    }
    return shadowVar;
  };

  for (const [i, child] of card.localSubtree.slice(0, MAX_FIXTURE_SUBTREE_NODES).entries()) {
    const childVar = `child${i}`;
    hostTags.set(childVar, safeFixtureTag(child.tag));
    emitNodeSetup(childVar, child, lines);
    const parentHost =
      typeof child.parentIdx === 'number' &&
      Number.isInteger(child.parentIdx) &&
      child.parentIdx >= 0 &&
      child.parentIdx < i
        ? `child${child.parentIdx}`
        : 'target';
    const appendTarget = getAppendParent(parentHost, child.shadowBoundary === 'open');
    lines.push(`  ${appendTarget}.append(${childVar});`);
  }

  for (const [varName, rect] of rectStubs) {
    lines.push(
      `  Object.defineProperty(${varName}, 'getBoundingClientRect', {`,
      `    value: () => ({ left: ${rect.x}, top: ${rect.y}, right: ${rect.x + rect.w}, bottom: ${rect.y + rect.h}, width: ${rect.w}, height: ${rect.h}, x: ${rect.x}, y: ${rect.y}, toJSON: () => ({}) }),`,
      '  });',
    );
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
  options: TriageFormatOptions = {},
): TriagePayload {
  const anomalies = analyzeDiagnosticsBundle(report);
  const wantFixture = Boolean(options.includeFixture || options.includeAll);
  const wantConfig = Boolean(options.includeConfig || options.includeAll);
  const wantEvents = Boolean(options.includeEvents || options.includeAll);
  const fixture =
    wantFixture && report.inspectedElement
      ? scaffoldHappyDomFixture(report.inspectedElement, report.site.id)
      : undefined;
  return {
    site: report.site,
    anomalies,
    ...(wantConfig ? { config: report.config } : {}),
    ...(wantEvents ? { recentEvents: report.recentEvents } : {}),
    ...(fixture ? { fixture } : {}),
  };
}

/** Formats a concise terminal triage summary (and optional Happy DOM fixture) for maintainers. */
export function formatTriageSummary(
  report: DiagnosticsReportV2,
  options: TriageFormatOptions = {},
): string {
  const wantFixture = Boolean(options.includeFixture || options.includeAll);
  const { anomalies, config, recentEvents, fixture } = buildTriagePayload(report, options);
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

  if (config) {
    const entries = Object.entries(config.modifiedOptions);
    lines.push('', `Config (${entries.length} modified options):`);
    if (entries.length === 0) {
      lines.push('  (all options at defaults)');
    } else {
      for (const [key, val] of entries) {
        let formatted: string;
        if (isRecord(val) && isFiniteNumber(val.redactedChars)) {
          const linePart = isFiniteNumber(val.lines) ? `, ${val.lines} lines` : '';
          formatted = `[redacted: ${val.redactedChars} chars${linePart}]`;
        } else if (typeof val === 'object' && val !== null) {
          formatted = safeText(JSON.stringify(val));
        } else {
          formatted = safeText(String(val));
        }
        lines.push(`  ${safeText(key)}: ${formatted}`);
      }
    }
    const cf = config.customFilters;
    lines.push(
      `  Custom filters: ${cf.total} total (${cf.runnable} runnable, ${cf.invalid} invalid)`,
    );
  }

  if (options.includeAll) {
    if (report.docks.length > 0) {
      lines.push('', `Docks (${report.docks.length}):`);
      for (const dock of report.docks) {
        lines.push(
          `  - ${safeText(dock.tagPrefix)}: visible=${Boolean(dock.visible)}, right=${dock.placement.right}px, bottom=${dock.placement.bottom}px, steps=${dock.resolveSteps}, obstacles=${dock.matchedObstacles.length}`,
        );
      }
    }
    if (report.networkTap) {
      const tap = report.networkTap;
      lines.push(
        '',
        `Network Tap: active=${Boolean(tap.active)}, matched=${tap.totalMatched}, transformed=${tap.totalTransformed}, errors=${tap.totalErrors}`,
      );
    }
    if (report.theming) {
      const t = report.theming;
      lines.push(
        '',
        `Theming: ${safeText(t.themeId ?? t.mode)} (${safeText(t.mode)}), host=${safeText(t.hostScheme.detected)} (${t.hostScheme.confirmed ? 'confirmed' : 'unconfirmed'}), adaptiveRules=${t.cssom.adaptiveRulesGenerated}, healed=${t.healer.healedElements}, renderer=${safeText(t.backdrop.renderer)}`,
      );
    }
  }

  if (recentEvents) {
    lines.push('', `Recent Events (${recentEvents.length}):`);
    if (recentEvents.length === 0) {
      lines.push('  (none)');
    } else {
      for (const ev of recentEvents) {
        lines.push(
          `  ${ev.offsetSec}s [${safeText(ev.kind)}:${safeText(ev.scope)}] ${safeText(ev.message)}`,
        );
      }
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
      lines.push(`    - ${formatWinningRule(r)}`);
    }
    if (fixture) {
      lines.push('', '--- Happy DOM Fixture Scaffold ---', fixture);
    }
  } else if (wantFixture) {
    lines.push('', 'No `inspectedElement` present in this bundle — skipping fixture scaffold.');
  }

  return `${lines.join('\n')}\n`;
}
