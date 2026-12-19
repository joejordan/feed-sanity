// Local maintainer triage engine for `fs-diag-v2` bug reports:
// - Parses raw `.json` files or pasted GitHub issue / Markdown reports.
// - Runs an automated root-cause anomaly checklist covering our multi-site bug corpus.
// - Scaffolds a clean Happy DOM unit-test fixture directly from `inspectedElement`.
//
// Uses explicit `.ts` imports of zero-DOM modules so Node's native TypeScript
// runner can import this directly from `scripts/diag-inspect.mjs` with zero build step.

import type { DiagnosticsReportV2, ElementForensicCard, SanitizedNode } from './schema.ts';
import { MIN_INSET_SURFACE_DELTA_L, WCAG_AA_TEXT_CONTRAST } from '../core/theming/color.ts';
import { DIAG_SCHEMA_VERSION, DOM_AD_DISCLOSURE_KEYWORDS, sanitizeSiteId } from './schema.ts';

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
        'src/features/shared/scope-filter/instrument.ts & placement.ts',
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
      if (domAdSignals.length > 0) {
        const uniqueSignals = [...new Set(domAdSignals)].slice(0, 6);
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
  const keyword = extractKeywordSummary(node.textSummary);
  if (keyword && SAFE_KEYWORD_TEXT.test(keyword)) {
    lines.push(`  ${varName}.textContent = '${escapeSingleQuoted(keyword)}';`);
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
