// Core `fs-diag-v2` collector, strict allowlist/redaction pipeline, and dual
// Markdown + JSON formatter for human and AI-assisted bug triage.

import type { DomEnvironment } from '../core/dom-env';
import type { Filter } from '../core/filter-types';
import type { Options } from '../core/options';
import type { SavedData } from '../core/saved';
import type { ThemeController } from '../core/theming/controller';
import type { Diagnostics } from './collect';
import type { DiagnosticsHub } from './hub';
import type {
  DiagnosticsEnvInfo,
  DiagnosticsReportV2,
  DomEnvDiagnosticsSnapshot,
  ElementForensicCard,
  ModifiedOptionDiagnosticValue,
} from './schema';
import { NAME } from '../../project';
import { CONTENT_SIGNAL_FIELD_NAMES } from '../core/filter-engine';
import { isRunnable, savedFilters } from '../core/filter-types';
import { readRecentDiagnosticEvents } from '../core/log';
import { scrubCommonPii } from '../core/pii';
import {
  findActiveLiveTheme,
  findActiveThemePreset,
  isCustomImportedDocument,
  isSiteDefaultDocument,
  readThemeDocument,
  THEME_DATA_KEY,
} from '../core/theming';
import { scrub as defaultScrub, neverFound } from './report';
import { DIAG_SCHEMA_VERSION, formatSanitizedNodeLabel } from './schema';

const EMPTY_DOM_ENV: DomEnvDiagnosticsSnapshot = {
  pierceShadow: false,
  includeIframes: false,
  shadowRootCount: 0,
  iframeCount: 0,
  directShadowHookActive: false,
  mutationsPerSec10s: 0,
  topMutatedTag: null,
};

const EMPTY_FAILURES = { timeout: 0, detached: 0, failed: 0 } as const;

export interface CollectDiagnosticsV2Args {
  readonly base: Diagnostics;
  readonly siteId: string;
  readonly displayName: string;
  readonly attached: boolean;
  readonly siteEnabled: boolean;
  readonly options?: Options;
  readonly data?: SavedData;
  readonly env?: DomEnvironment;
  readonly theme?: ThemeController;
  readonly hub?: DiagnosticsHub;
  readonly doc?: Document;
  readonly includeAudit?: boolean;
  readonly detailedDocks?: boolean;
  readonly envInfo?: DiagnosticsEnvInfo;
  readonly inspectedElement?: ElementForensicCard;
  readonly scrubMessage?: (message: string) => string;
  readonly scrubPageType?: (pageType: string) => string;
}

/** Formats a filter ledger bucket record (`{ ad: 3, custom: 1 }`) as `"ad: 3, custom: 1"`. */
export function formatFilterBuckets(buckets: Readonly<Record<string, number>>): string {
  return Object.entries(buckets)
    .map(([label, count]) => `${label}: ${count}`)
    .join(', ');
}

let cachedUa: string | undefined;
let cachedBrowserAndOs: { readonly browserFamily: string; readonly osFamily: string } | undefined;

function parseCoarseBrowserAndOs(): {
  readonly browserFamily: string;
  readonly osFamily: string;
} {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  if (cachedBrowserAndOs && cachedUa === ua) {
    return cachedBrowserAndOs;
  }
  let browserFamily = 'Unknown';
  const edge = /\bEdg\/(\d+)/.exec(ua);
  const firefox = /\bFirefox\/(\d+)/.exec(ua);
  const chrome = /\bChrom(?:e|ium)\/(\d+)/.exec(ua);
  const safari = /\bVersion\/(\d+)[^)]*\bSafari\//.exec(ua);
  if (edge) {
    browserFamily = `Edge ${edge[1]}`;
  } else if (firefox) {
    browserFamily = `Firefox ${firefox[1]}`;
  } else if (chrome) {
    browserFamily = `Chromium ${chrome[1]}`;
  } else if (safari) {
    browserFamily = `Safari ${safari[1]}`;
  }

  let osFamily = 'Other';
  if (/\bWindows\b/i.test(ua)) {
    osFamily = 'Windows';
  } else if (/\b(?:iPhone|iPad|iPod)\b/i.test(ua)) {
    osFamily = 'iOS';
  } else if (/\bAndroid\b/i.test(ua)) {
    osFamily = 'Android';
  } else if (/\bMac OS X\b/i.test(ua)) {
    osFamily = 'macOS';
  } else if (/\bLinux\b/i.test(ua)) {
    osFamily = 'Linux';
  }
  cachedUa = ua;
  cachedBrowserAndOs = { browserFamily, osFamily };
  return cachedBrowserAndOs;
}

function detectConflictingExtensions(
  doc: Document | undefined,
): ('dark-reader' | 'stylus-or-userstyle')[] {
  if (!doc) {
    return [];
  }
  const head = doc.head;
  const rootEl = doc.documentElement;
  const found: ('dark-reader' | 'stylus-or-userstyle')[] = [];
  if (
    rootEl?.hasAttribute('data-darkreader-scheme') ||
    head?.querySelector('style.darkreader, meta[name="darkreader"]') !== null
  ) {
    found.push('dark-reader');
  }
  if (
    head?.querySelector('style.stylus, style[id^="stylus-"], style.userstyle') !== null ||
    rootEl?.querySelector(':scope > style.stylus, :scope > style[id^="stylus-"]') !== null
  ) {
    found.push('stylus-or-userstyle');
  }
  return found;
}

function collectModifiedOptions(
  options: Options | undefined,
): Readonly<Record<string, ModifiedOptionDiagnosticValue>> {
  if (!options) {
    return {};
  }
  const modified: Record<string, ModifiedOptionDiagnosticValue> = {};
  for (const [key, spec] of options.list()) {
    const current = options.get(key);
    if (current === spec.default) {
      continue;
    }
    if (typeof current === 'string') {
      if (spec.sensitive || spec.multiline || spec.noBackup || !spec.choices) {
        if (spec.multiline) {
          const lines = current.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
          modified[key] = { redactedChars: current.length, lines };
        } else {
          modified[key] = { redactedChars: current.length };
        }
      } else {
        modified[key] = current;
      }
    } else {
      modified[key] = current;
    }
  }
  return modified;
}

function summarizeCustomFilters(
  filters: readonly Filter[],
): DiagnosticsReportV2['config']['customFilters'] {
  let runnable = 0;
  let invalid = 0;
  let usesContentSignals = false;
  const conditionKinds = new Set<string>();
  const actionKinds = new Set<string>();
  for (const filter of filters) {
    if (isRunnable(filter)) {
      runnable++;
    } else if (filter.enabled) {
      invalid++;
    }
    for (const cond of filter.conditions) {
      conditionKinds.add(cond.kind);
      if (
        (cond.kind === 'text' || cond.kind === 'number') &&
        CONTENT_SIGNAL_FIELD_NAMES.has(cond.part)
      ) {
        usesContentSignals = true;
      }
    }
    for (const act of filter.actions) {
      actionKinds.add(act.kind);
    }
  }
  return {
    total: filters.length,
    runnable,
    invalid,
    conditionKinds: [...conditionKinds].sort(),
    actionKinds: [...actionKinds].sort(),
    usesContentSignals,
  };
}

function collectMountedStylesAndFlags(doc: Document | undefined): {
  readonly mountedStyles: readonly string[];
  readonly htmlFlags: readonly string[];
} {
  if (!doc) {
    return { mountedStyles: [], htmlFlags: [] };
  }
  const styleIds = new Set<string>();
  const addStyleIds = (nodes: Iterable<Element> | undefined): void => {
    if (!nodes) {
      return;
    }
    for (const el of nodes) {
      if (el.id) {
        styleIds.add(el.id);
      }
    }
  };
  addStyleIds(doc.head?.querySelectorAll('style[id^="feed_sanity_"], style[id^="fs_"]'));
  addStyleIds(
    doc.documentElement?.querySelectorAll(
      ':scope > style[id^="feed_sanity_"], :scope > style[id^="fs_"]',
    ),
  );
  const mountedStyles = [...styleIds].sort();
  const htmlFlags: string[] = [];
  const rootEl = doc.documentElement;
  if (rootEl) {
    for (const attr of rootEl.attributes) {
      if (attr.name.startsWith('data-feed-sanity') || attr.name.startsWith('data-fs-')) {
        htmlFlags.push(attr.value ? `${attr.name}=${scrubCommonPii(attr.value)}` : attr.name);
      }
    }
  }
  htmlFlags.sort();
  return { mountedStyles, htmlFlags };
}

function resolveThemeMetaFromData(
  data: SavedData | undefined,
  options: Options | undefined,
): {
  readonly mode?: 'site-default' | 'preset' | 'live' | 'custom' | 'v2';
  readonly themeId: string | null;
  readonly hasExternalCssUrl: boolean;
} {
  let hasExternalCssUrl = false;
  if (options) {
    for (const [key] of options.list()) {
      if (key === 'css_url' || key === 'custom_css_url' || key === 'custom_stylesheet_url') {
        const val = options.get(key);
        if (typeof val === 'string' && val.trim().length > 0) {
          hasExternalCssUrl = true;
          break;
        }
      }
    }
  }
  if (!data) {
    return { themeId: null, hasExternalCssUrl };
  }
  const doc = data.value(THEME_DATA_KEY, readThemeDocument).get();
  const safeThemeId = !doc.id || isCustomImportedDocument(doc) ? 'custom' : doc.id;
  if (doc.engineSpec) {
    return { mode: 'v2', themeId: safeThemeId, hasExternalCssUrl };
  }
  if (isSiteDefaultDocument(doc)) {
    return { mode: 'site-default', themeId: null, hasExternalCssUrl };
  }
  if (
    findActiveLiveTheme(doc) ||
    (doc.effects?.backdrop?.id && doc.effects.backdrop.id !== 'none')
  ) {
    return { mode: 'live', themeId: safeThemeId, hasExternalCssUrl };
  }
  if (findActiveThemePreset(doc)) {
    return { mode: 'preset', themeId: safeThemeId, hasExternalCssUrl };
  }
  return { mode: 'custom', themeId: 'custom', hasExternalCssUrl };
}

/** Collects a complete, strictly PII-scrubbed `DiagnosticsReportV2` snapshot. */
export function collectDiagnosticsV2({
  base,
  siteId,
  displayName,
  attached,
  siteEnabled,
  options,
  data,
  env,
  theme,
  hub,
  doc = env?.doc ?? (attached && typeof document !== 'undefined' ? document : undefined),
  includeAudit = false,
  detailedDocks = true,
  envInfo,
  inspectedElement,
  scrubMessage = defaultScrub,
  scrubPageType = (type) => type,
}: CollectDiagnosticsV2Args): DiagnosticsReportV2 {
  const safeScrub =
    scrubMessage === defaultScrub
      ? defaultScrub
      : (text: string): string => scrubCommonPii(scrubMessage(text));
  const now = base.at || Date.now();
  const view = doc?.defaultView ?? globalThis;
  const { browserFamily, osFamily } = parseCoarseBrowserAndOs();

  let prefersColorScheme: 'dark' | 'light' | 'no-preference' = 'no-preference';
  let prefersReducedMotion = false;
  if (typeof view.matchMedia === 'function') {
    if (view.matchMedia('(prefers-color-scheme: dark)').matches) {
      prefersColorScheme = 'dark';
    } else if (view.matchMedia('(prefers-color-scheme: light)').matches) {
      prefersColorScheme = 'light';
    }
    prefersReducedMotion = view.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  const trustedTypesRequired = Boolean(
    (view as { readonly trustedTypes?: unknown }).trustedTypes &&
      doc?.head?.querySelector(
        'meta[http-equiv="Content-Security-Policy"][content*="trusted-types"]',
      ),
  );
  const { mountedStyles, htmlFlags } = collectMountedStylesAndFlags(doc);

  const customFilters = data ? savedFilters(data).get() : [];
  const filterScopes = hub ? hub.collectFilters() : [];
  // Ensure primary item-tracker counts are always represented even if no controller registered yet.
  const filters =
    filterScopes.length > 0
      ? filterScopes.map((scope, idx) =>
          idx === 0 && !scope.itemStats ? { ...scope, itemStats: base.posts } : scope,
        )
      : [
          {
            scope: 'primary',
            active: base.posts.started,
            paused: base.badge.paused === true,
            guardTripped: false,
            itemStats: base.posts,
            ledger: { total: base.badge.count, items: 0, aux: 0, shields: 0, buckets: {} },
          },
        ];

  const themeMeta = resolveThemeMetaFromData(data, options);
  const rawTheming = theme?.diagnostics?.({
    includeAudit,
    ...(themeMeta.mode ? { mode: themeMeta.mode } : {}),
    themeId: themeMeta.themeId,
    hasExternalCssUrl: themeMeta.hasExternalCssUrl,
  });
  const theming = rawTheming
    ? {
        ...rawTheming,
        backdrop: {
          ...rawTheming.backdrop,
          lastGlslError: rawTheming.backdrop.lastGlslError
            ? safeScrub(rawTheming.backdrop.lastGlslError)
            : null,
        },
        ...(rawTheming.audit
          ? {
              audit: {
                ...rawTheming.audit,
                topViolations: rawTheming.audit.topViolations.map((v) => ({
                  kind: v.kind,
                  selector: safeScrub(v.selector),
                  detail: safeScrub(v.detail),
                })),
              },
            }
          : {}),
      }
    : undefined;

  const rawNetworkTap = hub?.collectNetworkTap();
  const networkTap = rawNetworkTap
    ? {
        ...rawNetworkTap,
        rules: rawNetworkTap.rules.map((r) => ({
          ...r,
          id: safeScrub(r.id),
        })),
        ...(rawNetworkTap.lastError
          ? {
              lastError: {
                ruleId: safeScrub(rawNetworkTap.lastError.ruleId),
                phase: safeScrub(rawNetworkTap.lastError.phase),
                message: safeScrub(rawNetworkTap.lastError.message),
              },
            }
          : {}),
      }
    : undefined;

  const recentEvents = readRecentDiagnosticEvents().map((ev) => ({
    offsetSec: -Math.max(0, Math.round((now - ev.at) / 1000)),
    kind: ev.kind,
    scope: ev.scope,
    message: safeScrub(ev.message),
  }));

  const extraSections = base.extraSections?.map((section) => ({
    title: section.title,
    lines: section.lines.map(safeScrub),
  }));

  const boot = hub?.getBootInfo();

  return {
    schemaVersion: DIAG_SCHEMA_VERSION,
    capturedAtUtc: new Date(now).toISOString(),
    env: {
      version: base.version,
      build: base.build,
      browserFamily,
      osFamily,
      viewport: {
        width: Math.round(view.innerWidth || 0),
        height: Math.round(view.innerHeight || 0),
        dpr: Math.round((view.devicePixelRatio || 1) * 100) / 100,
      },
      prefersColorScheme,
      prefersReducedMotion,
      trustedTypesRequired,
      documentReadyState: doc?.readyState ?? 'complete',
      conflictingExtensions: detectConflictingExtensions(doc),
    },
    site: {
      id: siteId,
      displayName,
      enabled: envInfo?.siteEnabled ?? siteEnabled,
      attached,
      pageType: safeScrub(scrubPageType(base.pageType)),
      ...(envInfo?.permissionState ? { permissionState: envInfo.permissionState } : {}),
      ...(envInfo?.registeredScripts ? { registeredScripts: envInfo.registeredScripts } : {}),
    },
    config: {
      modifiedOptions: collectModifiedOptions(options),
      customFilters: summarizeCustomFilters(customFilters),
    },
    health: {
      badge: {
        count: base.badge.count,
        failed: base.badge.failed,
        ...(base.badge.paused === undefined ? {} : { paused: base.badge.paused }),
      },
      features: base.features.map((f) => ({
        id: f.id,
        state: f.state,
        errors: f.errors,
        lastError: f.lastError === null ? null : safeScrub(f.lastError),
      })),
      bridge: {
        state: base.bridge.state,
        problem: base.bridge.problem ? safeScrub(base.bridge.problem) : null,
        readers: [...base.bridge.readers],
        toggles: [...base.bridge.toggles],
        actions: [...base.bridge.actions],
        mounts: [...base.bridge.mounts],
        failures: base.bridge.failures ?? EMPTY_FAILURES,
      },
      domEnv: env ? env.diagnostics() : EMPTY_DOM_ENV,
      mountedStyles,
      htmlFlags,
      ...(boot ? { boot } : {}),
    },
    filters,
    ...(theming ? { theming } : {}),
    docks: hub ? hub.collectDocks(detailedDocks) : [],
    ...(networkTap ? { networkTap } : {}),
    locators: base.locators.map((loc) => ({
      name: loc.name,
      mode: loc.mode,
      optional: loc.optional === true,
      overridden: loc.overridden,
      neverFound: neverFound(loc),
      lookups: loc.lookups,
      found: loc.found,
      strategies: loc.strategies.map((strat) => ({
        selector: strat.seen === null ? safeScrub(strat.selector) : strat.selector,
        seen: strat.seen,
        state: strat.state,
        lookups: strat.lookups,
        found: strat.found,
        errors: strat.errors,
        lastFoundAgoSec:
          strat.lastFound === null ? null : Math.max(0, Math.round((now - strat.lastFound) / 1000)),
      })),
    })),
    ...(extraSections && extraSections.length > 0 ? { extraSections } : {}),
    recentEvents,
    ...(inspectedElement ? { inspectedElement } : {}),
  };
}

/** Soft target for GitHub's 65,536-char issue body limit (leaves room for user description). */
export const GITHUB_MARKDOWN_SOFT_BUDGET = 55_000;
/** Hard threshold above which users should upload the `.json` file instead of pasting. */
export const GITHUB_MARKDOWN_LIMIT_WARNING = 60_000;

/** Pretty-prints a `DiagnosticsReportV2` bundle as JSON for `.json` downloads. */
export function formatDiagnosticsJsonV2(report: DiagnosticsReportV2): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

function trimReportForBudget(report: DiagnosticsReportV2, level: 1 | 2): DiagnosticsReportV2 {
  const maxEvents = level === 1 ? 20 : 10;
  const maxSubtree = level === 1 ? 12 : 6;
  return {
    ...report,
    recentEvents: report.recentEvents.slice(-maxEvents),
    locators:
      level === 2
        ? report.locators.filter((l) => l.lookups > 0 || l.overridden || l.neverFound)
        : report.locators,
    ...(report.inspectedElement
      ? {
          inspectedElement: {
            ...report.inspectedElement,
            localSubtree: report.inspectedElement.localSubtree.slice(0, maxSubtree),
          },
        }
      : {}),
  };
}

/**
 * Formats a `DiagnosticsReportV2` bundle for GitHub issues: concise human-readable
 * summary bullets at top + collapsible compact versioned JSON block underneath.
 */
export function formatDiagnosticsMarkdownV2(report: DiagnosticsReportV2): string {
  const alerts: string[] = [];
  const failedFeatures = report.health.features.filter((f) => f.state === 'failed');
  if (failedFeatures.length > 0) {
    alerts.push(`failed features: ${failedFeatures.map((f) => f.id).join(', ')}`);
  }
  if (report.health.bridge.state === 'unavailable') {
    alerts.push(`bridge unavailable (${report.health.bridge.problem ?? 'no answer'})`);
  }
  for (const scope of report.filters) {
    if (scope.guardTripped) {
      alerts.push(`guardTripped=true on \`${scope.scope}\``);
    }
  }
  if (report.env.conflictingExtensions.length > 0) {
    alerts.push(`conflicting extensions: ${report.env.conflictingExtensions.join(', ')}`);
  }
  const neverFoundLocators = report.locators.filter((l) => l.neverFound);
  if (neverFoundLocators.length > 0) {
    alerts.push(`locators never found: ${neverFoundLocators.map((l) => l.name).join(', ')}`);
  }
  if (report.site.permissionState === 'missing') {
    alerts.push('optional host permission missing');
  }

  const lines: string[] = [
    `### ${NAME} Diagnostics (\`fs-diag-v${report.schemaVersion}\`)`,
    `- **Build:** v${report.env.version} · ${report.env.build} · ${report.env.browserFamily} / ${report.env.osFamily} (${report.env.viewport.width}x${report.env.viewport.height} @${report.env.viewport.dpr}x)`,
    `- **Site:** ${report.site.displayName} (\`${report.site.id}\`) · Page: \`${report.site.pageType}\` · Enabled: ${report.site.enabled ? 'yes' : 'no'} · Attached: ${report.site.attached ? 'yes' : 'no'}${report.site.permissionState ? ` · Permissions: ${report.site.permissionState}` : ''}`,
  ];

  if (alerts.length > 0) {
    lines.push(`- **Alerts:** ${alerts.join(' · ')}`);
  }

  if (report.theming) {
    const t = report.theming;
    const scheme = t.palette ? t.palette.colorScheme : 'native';
    const hostInfo = `${t.hostScheme.detected}${t.hostScheme.confirmed ? '' : ' (unconfirmed)'}`;
    const auditPart = t.audit ? ` · Audit: ${t.audit.score}/100` : '';
    lines.push(
      `- **Theme:** ${t.themeId ?? t.mode} (${t.mode}, ${scheme}) · Host: ${hostInfo} · Effects: ${t.effectsMode} (${t.backdrop.renderer})${auditPart}`,
    );
  }

  const filterSummary = report.filters
    .map((f) => {
      let state = f.active ? 'active' : 'idle';
      if (f.guardTripped) {
        state = 'paused (guard)';
      } else if (f.paused) {
        state = 'paused';
      }
      const buckets = formatFilterBuckets(f.ledger.buckets);
      return `\`${f.scope}\`: ${state}, hidden ${f.ledger.total}${buckets ? ` (${buckets})` : ''}`;
    })
    .join(' · ');
  lines.push(
    `- **Filters:** ${filterSummary} · Custom rules: ${report.config.customFilters.total} (${report.config.customFilters.runnable} runnable)`,
  );

  if (report.networkTap) {
    const tap = report.networkTap;
    const obsPart =
      typeof tap.totalObserved === 'number' && tap.totalObserved > 0
        ? `, observed ${tap.totalObserved}`
        : '';
    lines.push(
      `- **Network tap:** ${tap.active ? 'active' : 'inactive'} · matched ${tap.totalMatched}, transformed ${tap.totalTransformed}${obsPart}, errors ${tap.totalErrors}`,
    );
  }

  if (report.inspectedElement) {
    const el = report.inspectedElement;
    const label = formatSanitizedNodeLabel(el.target);
    lines.push(
      `- **Pinpointed element:** \`${label}\` (${el.styles.rect.w}x${el.styles.rect.h}, bg=${el.styles.backgroundColor}${el.styles.bgDeltaL === null ? '' : `, ΔL=${el.styles.bgDeltaL.toFixed(3)}`})`,
    );
  }

  const prefix = `${[
    ...lines,
    '',
    '<details>',
    `<summary>Full diagnostic bundle (fs-diag-v${report.schemaVersion} JSON — scrubbed of personal data)</summary>`,
    '',
    '```json',
  ].join('\n')}\n`;
  const suffix = '\n```\n</details>\n';
  const maxJsonLen = GITHUB_MARKDOWN_SOFT_BUDGET - prefix.length - suffix.length;

  let json = JSON.stringify(report);
  if (
    json.length > maxJsonLen &&
    (report.recentEvents.length > 20 || (report.inspectedElement?.localSubtree.length ?? 0) > 12)
  ) {
    json = JSON.stringify(trimReportForBudget(report, 1));
  }
  if (
    json.length > maxJsonLen &&
    (report.recentEvents.length > 10 ||
      (report.inspectedElement?.localSubtree.length ?? 0) > 6 ||
      report.locators.some((l) => l.lookups === 0 && !l.overridden && !l.neverFound))
  ) {
    json = JSON.stringify(trimReportForBudget(report, 2));
  }
  return `${prefix}${json}${suffix}`;
}
