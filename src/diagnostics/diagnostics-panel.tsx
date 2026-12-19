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
import { HealthOverview } from './panel/overview';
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
  const [copy, setCopy] = useState<Copied>();
  const [livePaused, setLivePaused] = useState(false);
  const trimmed = value.trim();
  const [inspectorOpen, setInspectorOpen] = useState(
    () => Boolean(consumePendingInspector?.()) || (trimmed !== '' && trimmed !== '{}'),
  );
  const mountedRef = useRef(true);
  const liveSeqRef = useRef(0);
  const includeAuditRef = useRef(includeAudit);
  includeAuditRef.current = includeAudit;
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
    };
  }, []);

  const diagnostics = snapshot.base;
  const v2Snapshot = snapshot.v2;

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
        includeAudit,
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
        includeAudit,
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
        applyLocalSnapshot(includeAudit, true);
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
    applyLocalSnapshot(includeAudit, false);
  };

  const copyReport = async () => {
    const { text } = await buildExportReport();
    try {
      await navigator.clipboard.writeText(text);
      if (notify) {
        setCopy(undefined);
        notify('The report is copied. No names, post text, or page addresses are included.');
      } else {
        setCopy({ copied: true });
      }
    } catch {
      setCopy({ failed: text });
    }
  };

  const downloadReport = () => {
    void buildExportReport().then(({ jsonReport }) => {
      if (jsonReport) {
        downloadDiagnosticsJson(jsonReport);
      }
    });
  };

  const brokenCount = diagnostics.locators.filter(neverFound).length;
  const overriddenCount = diagnostics.locators.filter((l) => l.overridden).length;
  let locatorBadge: ReturnType<typeof Badge> | undefined;
  if (brokenCount > 0) {
    locatorBadge = <Badge tone="warning">{brokenCount} never found</Badge>;
  } else if (overriddenCount > 0) {
    locatorBadge = <Badge tone="accent">{overriddenCount} custom</Badge>;
  } else if (diagnostics.locators.length > 0) {
    locatorBadge = <Badge>{diagnostics.locators.length}</Badge>;
  }

  const previewText = useMemo(() => {
    if (!previewOpen) {
      return '';
    }
    return v2Snapshot
      ? formatDiagnosticsMarkdownV2(v2Snapshot)
      : diagnosticsReport(diagnostics, scrubMessage, scrubPageType);
  }, [previewOpen, v2Snapshot, diagnostics, scrubMessage, scrubPageType]);

  return (
    <section className="diag">
      <div data-fs-jump-id="copy-report">
        <HealthOverview
          diagnostics={diagnostics}
          {...(v2Snapshot ? { v2: v2Snapshot } : {})}
          scrubMessage={scrubMessage}
          itemNoun={itemNoun}
          refreshMs={REFRESH_MS}
          livePaused={livePaused}
          picking={picking}
          onToggleLive={() => setLivePaused((paused) => !paused)}
          onRefresh={() => refreshNow(includeAudit, true)}
          {...(pinpointElement ? { onPinpoint: () => void handlePinpoint() } : {})}
          onCopy={() => void copyReport()}
          {...(collectV2 ? { onDownload: downloadReport } : {})}
        />
      </div>

      {collectV2 && (
        <div className="diag-export-bar">
          <label className="diag-check">
            <input
              type="checkbox"
              checked={includeAudit}
              onChange={(event) => {
                const next = event.target.checked;
                setIncludeAudit(next);
                refreshNow(next, previewOpen, next);
              }}
            />
            Include live theme &amp; contrast audit in report
          </label>
          <span className="diag-help">
            Strictly scrubbed locally — no usernames, post text, keywords, or URLs.
          </span>
          <a
            className="button"
            href={ISSUES_URL}
            target="_blank"
            rel="noopener noreferrer"
            style={{ textDecoration: 'none' }}
          >
            Open GitHub issue
          </a>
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

      {collectV2 && (
        <SettingCard>
          <Disclosure
            label="Preview scrubbed bug report"
            open={previewOpen}
            onToggle={() => {
              const next = !previewOpen;
              setPreviewOpen(next);
              if (next) {
                refreshNow(includeAudit, true);
              }
            }}
          >
            <div className="diag-drawer-pad">
              <div className="diag-export-bar" style={{ marginBottom: '8px' }}>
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
                  onClick={() => refreshNow(includeAudit, true)}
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
