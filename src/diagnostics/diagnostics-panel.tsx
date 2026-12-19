import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LocatorOverrides } from '../core/locator';
import type { SavedData, SavedValue } from '../core/saved';
import type { GetTabDiagnosticsOptions } from '../platform/diagnostics-ipc';
import type { OptionsPanel, PanelProps } from '../ui/options-dialog/panel';
import type { Diagnostics } from './collect';
import type { CollectDiagnosticsV2Options } from './hub';
import type { CheckedOverrides } from './overrides';
import type { CheckOverrides } from './panel/locators';
import type { DiagnosticsEnvInfo, DiagnosticsReportV2, ElementForensicCard } from './schema';
import { ISSUES_URL } from '../../project';
import { scrubCommonPii } from '../core/pii';
import { definePanel } from '../ui/options-dialog/panel';
import { Badge, Disclosure, downloadJsonFile, SettingCard } from '../ui/primitives';
import css from './diagnostics-panel.css?inline';
import { getDiagnosticsHub } from './hub';
import { checkOverrides, overridesText } from './overrides';
import { Locators, OverridesEditor } from './panel/locators';
import { HealthOverview, summarizeSnapshotAlerts } from './panel/overview';
import { PinpointedElementCard } from './panel/pinpoint-card';
import { ExtraSections, Facts, Features, Posts, RuntimeSummaryCards } from './panel/sections';
import { diagnosticsReport, neverFound } from './report';
import { sanitizeSiteId } from './schema';
import {
  collectDiagnosticsV2,
  formatDiagnosticsJsonV2,
  formatDiagnosticsMarkdownV2,
  GITHUB_MARKDOWN_LIMIT_WARNING,
} from './v2';

/** How often the numbers are read again while the section is shown. */
export const REFRESH_MS = 2000;
const COPIED_RESET_MS = 3000;

type IssueKind = 'ad' | 'theme' | 'layout' | 'broken';

const ISSUE_KINDS: ReadonlyArray<{
  readonly id: IssueKind;
  readonly label: string;
  readonly tip: string;
}> = [
  {
    id: 'ad',
    label: 'Ad or filter',
    tip: 'Tip: Click Pinpoint element on the leaked ad or post, then Copy report.',
  },
  {
    id: 'theme',
    label: 'Theme or visual',
    tip: 'Live theme & contrast audit auto-enabled — click Pinpoint element on the misstyled element.',
  },
  {
    id: 'layout',
    label: 'Layout or dock',
    tip: 'Tip: Open the overlapping chat/menu (use 3s delay inside Pinpoint if needed), then Copy report.',
  },
  {
    id: 'broken',
    label: 'Not working',
    tip: 'Tip: Click Copy report below and paste it into a new GitHub issue.',
  },
];

function summarizePreviewPrivacy(v2: DiagnosticsReportV2 | undefined): string {
  const included = ['env', 'config', 'features'];
  if (v2) {
    if (v2.filters.length > 0) {
      included.push('filter counts');
    }
    if (v2.theming) {
      included.push(v2.theming.audit ? 'theme + contrast audit' : 'theme state');
    }
    if (v2.docks.length > 0) {
      included.push('dock geometry');
    }
    if (v2.inspectedElement) {
      included.push(
        `pinpointed DOM (${v2.inspectedElement.ancestors.length} ancestors, ${v2.inspectedElement.localSubtree.length} children)`,
      );
    }
  }
  return `Included: ${included.join(', ')} · Stripped: URLs, usernames, emails, post/DM text, and mute keywords.`;
}

/** Whether the report was copied, or the report to copy by hand when it could not be. */
type Copied = { copied: true } | { failed: string };

function downloadDiagnosticsJson(report: DiagnosticsReportV2): void {
  const date = report.capturedAtUtc.slice(0, 10);
  const safeSite = sanitizeSiteId(report.site.id);
  downloadJsonFile(
    `feed-sanity-diagnostics-${safeSite}-${date}.json`,
    formatDiagnosticsJsonV2(report),
  );
}

interface DiagnosticsPanelProps extends PanelProps<string> {
  collect: () => Diagnostics;
  collectV2?: (options?: CollectDiagnosticsV2Options) => DiagnosticsReportV2;
  loadEnvInfo?: () => Promise<DiagnosticsEnvInfo>;
  loadLiveReport?: (options?: GetTabDiagnosticsOptions) => Promise<DiagnosticsReportV2 | null>;
  pinpointElement?: (signal: AbortSignal) => Promise<ElementForensicCard | null>;
  check: CheckOverrides;
  itemNoun?: string;
  scrubMessage?: (message: string) => string;
  scrubPageType?: (pageType: string) => string;
  consumePendingInspector?: () => boolean;
  registerInspectorOpener?: (fn: (() => void) | undefined) => void;
}

function mergePreservedAudit(
  nextV2: DiagnosticsReportV2,
  prevV2: DiagnosticsReportV2 | undefined,
  auditRequested: boolean,
  includeAudit: boolean,
): DiagnosticsReportV2 {
  const prevAudit = !auditRequested && includeAudit ? prevV2?.theming?.audit : undefined;
  if (prevAudit && nextV2.theming && !nextV2.theming.audit) {
    return { ...nextV2, theming: { ...nextV2.theming, audit: prevAudit } };
  }
  return nextV2;
}

function mergeCachedEnvInfo(
  report: DiagnosticsReportV2,
  cached: DiagnosticsEnvInfo | undefined,
): DiagnosticsReportV2 {
  if (!cached) {
    return report;
  }
  const needPerm = report.site.permissionState === undefined && cached.permissionState;
  const needScripts = report.site.registeredScripts === undefined && cached.registeredScripts;
  if (!needPerm && !needScripts) {
    return report;
  }
  return {
    ...report,
    site: {
      ...report.site,
      ...(needPerm ? { permissionState: cached.permissionState } : {}),
      ...(needScripts ? { registeredScripts: cached.registeredScripts } : {}),
    },
  };
}

function projectRemoteBase(remote: DiagnosticsReportV2, fallback: Diagnostics): Diagnostics {
  const at = Date.parse(remote.capturedAtUtc) || Date.now();
  const primaryItems = remote.filters.find((f) => f.itemStats)?.itemStats;
  return {
    version: remote.env.version,
    build: remote.env.build,
    site: remote.site.id,
    pageType: remote.site.pageType,
    badge: {
      count: remote.health.badge.count,
      failed: remote.health.badge.failed,
      ...(remote.health.badge.paused === undefined ? {} : { paused: remote.health.badge.paused }),
    },
    features: remote.health.features.map((f) => ({
      id: f.id,
      state: f.state,
      errors: f.errors,
      lastError: f.lastError,
    })),
    posts: primaryItems ?? fallback.posts,
    locators: remote.locators.map((loc) => ({
      name: loc.name,
      mode: loc.mode,
      optional: loc.optional,
      overridden: loc.overridden,
      lookups: loc.lookups,
      found: loc.found,
      strategies: loc.strategies.map((s) => ({
        selector: s.selector,
        seen: s.seen,
        state: s.state,
        lookups: s.lookups,
        found: s.found,
        errors: s.errors,
        lastFound: s.lastFoundAgoSec === null ? null : at - s.lastFoundAgoSec * 1000,
      })),
    })),
    bridge: {
      state: remote.health.bridge.state,
      problem: remote.health.bridge.problem,
      readers: [...remote.health.bridge.readers],
      toggles: [...remote.health.bridge.toggles],
      actions: [...remote.health.bridge.actions],
      mounts: [...remote.health.bridge.mounts],
      failures: remote.health.bridge.failures,
    },
    ...(remote.extraSections
      ? {
          extraSections: remote.extraSections.map((s) => ({
            title: s.title,
            lines: [...s.lines],
          })),
        }
      : {}),
    at,
  };
}

/**
 * The Diagnostics section: live health overview, active features, page bridge
 * & environment telemetry, `fs-diag-v2` bug report export & preview, and
 * collapsible DOM locator inspector with selector overrides.
 */
export function DiagnosticsPanel({
  value,
  onChange,
  notify,
  collect,
  collectV2,
  loadEnvInfo,
  loadLiveReport,
  pinpointElement,
  check,
  itemNoun = 'Posts',
  scrubMessage = scrubCommonPii,
  scrubPageType = (type) => type,
  consumePendingInspector,
  registerInspectorOpener,
}: DiagnosticsPanelProps) {
  const [snapshot, setSnapshot] = useState<{
    readonly base: Diagnostics;
    readonly v2?: DiagnosticsReportV2;
  }>(() => {
    const base = collect();
    return {
      base,
      ...(collectV2 ? { v2: collectV2({ base, includeAudit: false, detailedDocks: false }) } : {}),
    };
  });
  const [envInfo, setEnvInfo] = useState<DiagnosticsEnvInfo | undefined>();
  const [includeAudit, setIncludeAudit] = useState(false);
  const [inspectedElement, setInspectedElement] = useState<ElementForensicCard | undefined>();
  const [picking, setPicking] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const diagnostics = snapshot.base;
  const v2Snapshot = snapshot.v2;
  const auditDisabled = Boolean(
    v2Snapshot && (!v2Snapshot.site.attached || v2Snapshot.theming?.mode === 'site-default'),
  );
  const effectiveIncludeAudit = includeAudit && !auditDisabled;
  const healthAlerts = useMemo(
    () => summarizeSnapshotAlerts(diagnostics, v2Snapshot, scrubMessage),
    [diagnostics, v2Snapshot, scrubMessage],
  );
  const hasAlerts = healthAlerts.critical.length + healthAlerts.warnings.length > 0;

  const [copy, setCopy] = useState<Copied>();
  const [copiedRecently, setCopiedRecently] = useState(false);
  const [issueKind, setIssueKind] = useState<IssueKind>('ad');
  const [livePaused, setLivePaused] = useState(false);
  const trimmed = value.trim();
  const [inspectorOpen, setInspectorOpen] = useState(
    () => Boolean(consumePendingInspector?.()) || (trimmed !== '' && trimmed !== '{}'),
  );
  const detailsToggledRef = useRef(false);
  const [detailsOpen, setDetailsOpen] = useState<boolean>(hasAlerts);
  const mountedRef = useRef(true);
  const liveSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const includeAuditRef = useRef(effectiveIncludeAudit);
  includeAuditRef.current = effectiveIncludeAudit;
  const envInfoRef = useRef<DiagnosticsEnvInfo | undefined>(envInfo);
  envInfoRef.current = envInfo;
  const inspectedElementRef = useRef<ElementForensicCard | undefined>(undefined);
  const pickAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pickAbortRef.current?.abort();
      pickAbortRef.current = null;
      if (copyTimerRef.current !== undefined) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = undefined;
      }
    };
  }, []);

  useEffect(() => {
    if (hasAlerts && !detailsToggledRef.current) {
      setDetailsOpen(true);
    }
  }, [hasAlerts]);

  useEffect(() => {
    if (auditDisabled && includeAudit) {
      setIncludeAudit(false);
      setSnapshot((prev) => {
        if (!prev.v2?.theming?.audit) {
          return prev;
        }
        const { audit: _staleAudit, ...restTheming } = prev.v2.theming;
        return {
          base: prev.base,
          v2: { ...prev.v2, theming: restTheming },
        };
      });
    }
  }, [auditDisabled, includeAudit]);

  useEffect(() => {
    if (!loadEnvInfo) {
      return;
    }
    let cancelled = false;
    void loadEnvInfo()
      .then((info) => {
        if (!cancelled) {
          setEnvInfo(info);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [loadEnvInfo]);

  const applyLocalSnapshot = useCallback(
    (audit: boolean, detailedDocks: boolean, preserveAudit = includeAuditRef.current) => {
      const nextBase = collect();
      const currentInspected = inspectedElementRef.current;
      const cachedEnv = envInfoRef.current;
      setSnapshot((prev) => {
        if (!collectV2) {
          return { base: nextBase };
        }
        const nextV2 = collectV2({
          base: nextBase,
          includeAudit: audit,
          detailedDocks,
          ...(cachedEnv ? { envInfo: cachedEnv } : {}),
          ...(currentInspected ? { inspectedElement: currentInspected } : {}),
        });
        return {
          base: nextBase,
          v2: mergePreservedAudit(nextV2, prev.v2, audit, preserveAudit),
        };
      });
    },
    [collect, collectV2],
  );

  const refreshNow = useCallback(
    (
      audit = false,
      detailedDocks = false,
      preserveAudit = includeAuditRef.current,
      includeEnvInfo = detailedDocks,
    ) => {
      if (loadLiveReport) {
        const seq = ++liveSeqRef.current;
        void loadLiveReport({ includeAudit: audit, detailedDocks, includeEnvInfo })
          .then((remote) => {
            if (!mountedRef.current || seq !== liveSeqRef.current) {
              return;
            }
            if (remote) {
              const withEnv = mergeCachedEnvInfo(remote, envInfoRef.current);
              setSnapshot((prev) => ({
                base: projectRemoteBase(withEnv, prev.base),
                v2: mergePreservedAudit(withEnv, prev.v2, audit, preserveAudit),
              }));
              return;
            }
            applyLocalSnapshot(audit, detailedDocks, preserveAudit);
          })
          .catch(() => {
            if (mountedRef.current && seq === liveSeqRef.current) {
              applyLocalSnapshot(audit, detailedDocks, preserveAudit);
            }
          });
        return;
      }
      applyLocalSnapshot(audit, detailedDocks, preserveAudit);
    },
    [applyLocalSnapshot, loadLiveReport],
  );

  useEffect(() => {
    if (!loadLiveReport) {
      return;
    }
    refreshNow(false, false);
  }, [loadLiveReport, refreshNow]);

  useEffect(() => {
    if (!envInfo) {
      return;
    }
    setSnapshot((prev) => {
      if (!prev.v2) {
        return prev;
      }
      return {
        base: prev.base,
        v2: {
          ...prev.v2,
          site: {
            ...prev.v2.site,
            ...(envInfo.siteEnabled === undefined ? {} : { enabled: envInfo.siteEnabled }),
            ...(envInfo.permissionState ? { permissionState: envInfo.permissionState } : {}),
            ...(envInfo.registeredScripts ? { registeredScripts: envInfo.registeredScripts } : {}),
          },
        },
      };
    });
  }, [envInfo]);

  useEffect(() => {
    if (!registerInspectorOpener) {
      return;
    }
    registerInspectorOpener(() => setInspectorOpen(true));
    return () => registerInspectorOpener(undefined);
  }, [registerInspectorOpener]);

  useEffect(() => {
    if (livePaused || picking || previewOpen) {
      return;
    }
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      refreshNow(false, false);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [livePaused, picking, previewOpen, refreshNow]);

  const buildExportReport = async (): Promise<{
    readonly text: string;
    readonly jsonReport?: DiagnosticsReportV2;
  }> => {
    if (loadLiveReport) {
      const seq = ++liveSeqRef.current;
      const remote = await loadLiveReport({
        includeAudit: effectiveIncludeAudit,
        detailedDocks: true,
        includeEnvInfo: true,
      }).catch(() => null);
      if (remote) {
        const withEnv = mergeCachedEnvInfo(remote, envInfoRef.current);
        if (mountedRef.current && seq === liveSeqRef.current) {
          setSnapshot((prev) => ({
            base: projectRemoteBase(withEnv, prev.base),
            v2: withEnv,
          }));
        }
        return { text: formatDiagnosticsMarkdownV2(withEnv), jsonReport: withEnv };
      }
    }
    if (collectV2) {
      const nextBase = collect();
      const report = collectV2({
        base: nextBase,
        includeAudit: effectiveIncludeAudit,
        detailedDocks: true,
        ...(envInfo ? { envInfo } : {}),
        ...(inspectedElement ? { inspectedElement } : {}),
      });
      if (mountedRef.current) {
        setSnapshot({ base: nextBase, v2: report });
      }
      return { text: formatDiagnosticsMarkdownV2(report), jsonReport: report };
    }
    return { text: diagnosticsReport(diagnostics, scrubMessage, scrubPageType) };
  };

  const handlePinpoint = async () => {
    if (!pinpointElement || picking) {
      return;
    }
    const controller = new AbortController();
    pickAbortRef.current = controller;
    setPicking(true);
    try {
      const card = await pinpointElement(controller.signal);
      if (!mountedRef.current) {
        return;
      }
      if (card) {
        inspectedElementRef.current = card;
        setInspectedElement(card);
        setPreviewOpen(true);
        applyLocalSnapshot(effectiveIncludeAudit, true);
      }
    } catch {
      // Ignore lazy-chunk or picker errors (e.g. invalidated extension context).
    } finally {
      if (pickAbortRef.current === controller) {
        pickAbortRef.current = null;
      }
      if (mountedRef.current) {
        setPicking(false);
      }
    }
  };

  const clearInspectedElement = () => {
    inspectedElementRef.current = undefined;
    setInspectedElement(undefined);
    applyLocalSnapshot(effectiveIncludeAudit, false);
  };

  const copyReport = async () => {
    const { text } = await buildExportReport();
    try {
      await navigator.clipboard.writeText(text);
      if (!mountedRef.current) {
        return;
      }
      setCopiedRecently(true);
      if (copyTimerRef.current !== undefined) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = undefined;
        if (mountedRef.current) {
          setCopiedRecently(false);
        }
      }, COPIED_RESET_MS);
      if (notify) {
        setCopy(undefined);
        notify('The report is copied. No names, post text, or page addresses are included.');
      } else {
        setCopy({ copied: true });
      }
    } catch {
      if (mountedRef.current) {
        setCopy({ failed: text });
      }
    }
  };

  const downloadReport = () => {
    void buildExportReport().then(({ jsonReport }) => {
      if (jsonReport) {
        downloadDiagnosticsJson(jsonReport);
      }
    });
  };

  const locatorBadge = useMemo(() => {
    let brokenCount = 0;
    let overriddenCount = 0;
    for (const loc of diagnostics.locators) {
      if (neverFound(loc)) {
        brokenCount++;
      }
      if (loc.overridden) {
        overriddenCount++;
      }
    }
    if (brokenCount > 0) {
      return <Badge tone="warning">{brokenCount} never found</Badge>;
    }
    if (overriddenCount > 0) {
      return <Badge tone="accent">{overriddenCount} custom</Badge>;
    }
    if (diagnostics.locators.length > 0) {
      return <Badge>{diagnostics.locators.length}</Badge>;
    }
  }, [diagnostics.locators]);

  const previewText = useMemo(() => {
    if (!previewOpen) {
      return '';
    }
    return v2Snapshot
      ? formatDiagnosticsMarkdownV2(v2Snapshot)
      : diagnosticsReport(diagnostics, scrubMessage, scrubPageType);
  }, [previewOpen, v2Snapshot, diagnostics, scrubMessage, scrubPageType]);

  const activeIssueMeta = ISSUE_KINDS.find((k) => k.id === issueKind) ?? ISSUE_KINDS[0]!;
  const activeIssueTip =
    issueKind === 'theme' && auditDisabled
      ? 'Tip: Open a live tab with an active theme to run the contrast audit, or Copy report as-is.'
      : activeIssueMeta.tip;
  const privacySummary = useMemo(() => summarizePreviewPrivacy(v2Snapshot), [v2Snapshot]);

  const selectIssueKind = (next: IssueKind) => {
    setIssueKind(next);
    if (next === 'theme' && !auditDisabled && !includeAudit) {
      setIncludeAudit(true);
      refreshNow(true, previewOpen, true);
    }
  };

  return (
    <section className="diag">
      <div data-fs-jump-id="copy-report">
        <HealthOverview
          diagnostics={diagnostics}
          {...(v2Snapshot ? { v2: v2Snapshot } : {})}
          alerts={healthAlerts}
          scrubMessage={scrubMessage}
          itemNoun={itemNoun}
          refreshMs={REFRESH_MS}
          livePaused={livePaused}
          picking={picking}
          copied={copiedRecently}
          onToggleLive={() => setLivePaused((paused) => !paused)}
          onRefresh={() => refreshNow(effectiveIncludeAudit, true)}
          {...(pinpointElement ? { onPinpoint: () => void handlePinpoint() } : {})}
          onCopy={() => void copyReport()}
          {...(collectV2 ? { onDownload: downloadReport } : {})}
        />
      </div>

      {collectV2 && (
        <div className="diag-report-guide">
          <div className="diag-issue-row">
            <span className="diag-issue-label">What&apos;s broken?</span>
            <div className="diag-issue-pills" role="group" aria-label="Issue type">
              {ISSUE_KINDS.map((kind) => (
                <button
                  key={kind.id}
                  type="button"
                  className="diag-pill"
                  aria-pressed={issueKind === kind.id}
                  onClick={() => selectIssueKind(kind.id)}
                >
                  {kind.label}
                </button>
              ))}
            </div>
          </div>
          <p className="diag-help">{activeIssueTip}</p>
          <div className="diag-export-row">
            <label className="diag-check" data-disabled={auditDisabled ? 'true' : undefined}>
              <input
                type="checkbox"
                checked={effectiveIncludeAudit}
                disabled={auditDisabled}
                onChange={(event) => {
                  const next = event.target.checked;
                  setIncludeAudit(next);
                  refreshNow(next, previewOpen, next);
                }}
              />
              Include live theme &amp; contrast audit in report
              {auditDisabled && (
                <span className="diag-audit-note">(needs an active theme on a live tab)</span>
              )}
            </label>
            <a
              className={copiedRecently ? 'button primary' : 'button'}
              href={ISSUES_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open GitHub issue
              <span aria-hidden="true"> →</span>
            </a>
          </div>
        </div>
      )}

      {copy && 'copied' in copy && (
        <p role="status" className="diag-copy-status">
          The report is copied. No names, post text, or page addresses are included.
        </p>
      )}
      {copy && 'failed' in copy && (
        <SettingCard title="Report">
          <div className="diag-card-pad">
            <p role="status" className="error">
              The report could not be copied. Select the text below and copy it.
            </p>
            <textarea
              className="field diag-code"
              rows={8}
              readOnly
              aria-label="Report"
              value={copy.failed}
            />
          </div>
        </SettingCard>
      )}

      {inspectedElement && (
        <PinpointedElementCard card={inspectedElement} onClear={clearInspectedElement} />
      )}

      {collectV2 && (
        <SettingCard>
          <Disclosure
            label="Preview scrubbed bug report"
            open={previewOpen}
            onToggle={() => {
              const next = !previewOpen;
              setPreviewOpen(next);
              if (next) {
                refreshNow(effectiveIncludeAudit, true);
              }
            }}
          >
            <div className="diag-drawer-pad">
              <div className="diag-privacy-strip">{privacySummary}</div>
              <div className="diag-export-bar">
                <span className="diag-help">
                  {(previewText.length / 1024).toFixed(1)} KB / 64 KB GitHub limit · live refresh
                  paused while reading
                  {previewText.length > GITHUB_MARKDOWN_LIMIT_WARNING
                    ? ' — use Download JSON and attach the file to the GitHub issue.'
                    : ''}
                </span>
                <button
                  className="button"
                  type="button"
                  onClick={() => refreshNow(effectiveIncludeAudit, true)}
                >
                  Refresh preview
                </button>
              </div>
              <textarea
                className="field diag-code diag-preview"
                rows={12}
                readOnly
                aria-label="Scrubbed diagnostics preview"
                value={previewText}
              />
            </div>
          </Disclosure>
        </SettingCard>
      )}

      <SettingCard>
        <Disclosure
          label="Technical details"
          badge={hasAlerts ? <Badge tone="warning">Alerts</Badge> : undefined}
          open={detailsOpen}
          onToggle={() => {
            detailsToggledRef.current = true;
            setDetailsOpen((open) => !open);
          }}
        >
          <div className="diag-details-stack">
            {v2Snapshot && <RuntimeSummaryCards v2={v2Snapshot} />}
            <Features diagnostics={diagnostics} scrubMessage={scrubMessage} />
            <Posts diagnostics={diagnostics} itemNoun={itemNoun} />
            <ExtraSections diagnostics={diagnostics} scrubMessage={scrubMessage} />
            <Facts
              diagnostics={diagnostics}
              {...(v2Snapshot ? { v2: v2Snapshot } : {})}
              scrubMessage={scrubMessage}
              scrubPageType={scrubPageType}
            />
          </div>
        </Disclosure>
      </SettingCard>

      <SettingCard jumpId="locator-overrides">
        <Disclosure
          label="Locator inspector & custom selectors"
          badge={locatorBadge}
          open={inspectorOpen}
          onToggle={() => setInspectorOpen((open) => !open)}
        >
          <div className="diag-drawer-pad">
            <h4 className="diag-subheading">Locators</h4>
            <Locators diagnostics={diagnostics} scrubMessage={scrubMessage} />
            <h4 className="diag-subheading">Your selectors</h4>
            <OverridesEditor value={value} onChange={onChange} check={check} />
          </div>
        </Disclosure>
      </SettingCard>
    </section>
  );
}

export interface DiagnosticsPanelSource {
  /** Reads the diagnostics for the page now. */
  collect: () => Diagnostics;
  /** Optional site `SavedData` whose `DiagnosticsHub` auto-enables `fs-diag-v2` collection & export. */
  data?: SavedData;
  /** Optional `fs-diag-v2` structured snapshot collector (overrides `data`-derived collection when provided). */
  collectV2?: (options?: CollectDiagnosticsV2Options) => DiagnosticsReportV2;
  /** Optional async loader for background permission/script-registration info. */
  loadEnvInfo?: () => Promise<DiagnosticsEnvInfo>;
  /** Optional async loader pulling a live `fs-diag-v2` snapshot from an open tab (standalone Settings). */
  loadLiveReport?: (options?: GetTabDiagnosticsOptions) => Promise<DiagnosticsReportV2 | null>;
  /** The user's locator overrides, the saved value `createPage` reads. */
  overrides: SavedValue<LocatorOverrides>;
  /** The name of every locator. A locator can become known after startup, when it is first used. */
  locatorNames: () => readonly string[];
  /** Optional plural item noun for this site (e.g. `'Threads'` on Gmail, default `'Posts'`). */
  itemNoun?: string;
  /** Optional site-specific PII scrubber for the text report. */
  scrubMessage?: (message: string) => string;
  /** Optional scrubber for `pageType` in copied reports (e.g. masking Facebook profile slugs). */
  scrubPageType?: (pageType: string) => string;
}

/** The Diagnostics part of the options dialog. Its value is the overrides as the user typed them. */
export function diagnosticsPanel({
  collect,
  data,
  collectV2: providedCollectV2,
  loadEnvInfo: providedLoadEnvInfo,
  loadLiveReport,
  overrides,
  locatorNames,
  itemNoun = 'Posts',
  scrubMessage,
  scrubPageType,
}: DiagnosticsPanelSource): OptionsPanel {
  const hub = data ? getDiagnosticsHub(data) : undefined;
  const hubCtx = hub?.getRuntimeContext();
  const effectiveScrub = scrubMessage ?? hubCtx?.scrubPii;
  const collectV2 =
    providedCollectV2 ??
    (hub && hubCtx
      ? (opts?: CollectDiagnosticsV2Options) =>
          collectDiagnosticsV2({
            base: opts?.base ?? collect(),
            siteId: hubCtx.siteId,
            displayName: hubCtx.displayName,
            attached: true,
            siteEnabled: hubCtx.isSiteEnabled(),
            options: hubCtx.options,
            data: hubCtx.data,
            env: hubCtx.env,
            ...(hubCtx.theme ? { theme: hubCtx.theme } : {}),
            hub,
            includeAudit: opts?.includeAudit === true,
            detailedDocks: opts?.detailedDocks ?? true,
            ...(opts?.envInfo ? { envInfo: opts.envInfo } : {}),
            ...(opts?.inspectedElement ? { inspectedElement: opts.inspectedElement } : {}),
            scrubMessage: effectiveScrub ?? scrubCommonPii,
            ...(scrubPageType ? { scrubPageType } : {}),
          })
      : undefined);
  if (hub && collectV2) {
    hub.setV2Collector(collectV2);
  }
  const loadEnvInfo = providedLoadEnvInfo ?? hubCtx?.loadEnvInfo;
  const pinpointElement = hub?.createPinpointElement(() => collect().locators, effectiveScrub);

  // The dialog asks on every render, and the editor asks again, mostly about the same text.
  let last: { text: string; checked: CheckedOverrides } | undefined;
  const check: CheckOverrides = (text) => {
    if (last?.text !== text) {
      last = { text, checked: checkOverrides(text, locatorNames()) };
    }
    return last.checked;
  };
  let inspectorPending = false;
  let inspectorOpener: (() => void) | undefined;
  const requestInspector = (): void => {
    if (inspectorOpener) {
      inspectorOpener();
    } else {
      inspectorPending = true;
    }
  };
  const consumePendingInspector = (): boolean => {
    const pending = inspectorPending;
    inspectorPending = false;
    return pending;
  };
  const registerInspectorOpener = (fn: (() => void) | undefined): void => {
    inspectorOpener = fn;
    if (fn && inspectorPending) {
      inspectorPending = false;
      fn();
    }
  };
  return definePanel<string>({
    section: 'Diagnostics',
    css,
    ready: overrides.ready,
    read: () => overridesText(overrides.get()),
    searchItems: () => [
      {
        id: 'copy-report',
        title: 'Copy diagnostics bug report',
        description: 'Copy PII-scrubbed feature, bridge, and locator health report.',
        keywords: ['diagnostics', 'bug', 'report', 'debug', 'bridge'],
      },
      {
        id: 'locator-overrides',
        title: 'Custom DOM locator overrides (Your selectors)',
        description: 'Override CSS selectors when a host site updates its markup.',
        keywords: ['selectors', 'locators', 'overrides', 'debug'],
        onSelect: requestInspector,
      },
    ],
    save: async (text) => {
      const checked = check(text);
      if (checked.overrides === null) {
        throw new Error(`the locator overrides have problems: ${checked.problems.join(' ')}`);
      }
      await overrides.set(checked.overrides);
    },
    problem: (text) =>
      check(text).problems.length > 0
        ? 'Your selectors in Diagnostics have a mistake, so nothing is saved until it is fixed.'
        : null,
    Panel: (props) => (
      <DiagnosticsPanel
        {...props}
        collect={collect}
        {...(collectV2 ? { collectV2 } : {})}
        {...(loadEnvInfo ? { loadEnvInfo } : {})}
        {...(loadLiveReport ? { loadLiveReport } : {})}
        {...(pinpointElement ? { pinpointElement } : {})}
        check={check}
        itemNoun={itemNoun}
        consumePendingInspector={consumePendingInspector}
        registerInspectorOpener={registerInspectorOpener}
        {...(effectiveScrub ? { scrubMessage: effectiveScrub } : {})}
        {...(scrubPageType ? { scrubPageType } : {})}
      />
    ),
  });
}
