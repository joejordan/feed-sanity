import type { Diagnostics } from '../collect';
import type { HealthAlertSummary } from '../report';
import type { DiagnosticsReportV2 } from '../schema';
import { Badge, UiIcon } from '../../ui/primitives';
import { neverFound, plural, summarizeHealthAlerts } from '../report';

export function summarizeSnapshotAlerts(
  diagnostics: Diagnostics,
  v2: DiagnosticsReportV2 | undefined,
  scrubMessage: (msg: string) => string,
): HealthAlertSummary {
  return summarizeHealthAlerts({
    features: diagnostics.features,
    bridge: diagnostics.bridge,
    locators: diagnostics.locators.map((l) => ({
      name: l.name,
      neverFound: neverFound(l),
      optional: l.optional === true,
    })),
    ...(v2 ? { filters: v2.filters, conflictingExtensions: v2.env.conflictingExtensions } : {}),
    permissionState: v2?.site.permissionState,
    scrubMessage,
  });
}

function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

function bridgeShortLabel(state: Diagnostics['bridge']['state']): {
  readonly label: string;
  readonly tone: 'success' | 'warning' | 'neutral';
} {
  switch (state) {
    case 'connected':
      return { label: 'Connected', tone: 'success' };
    case 'connecting':
      return { label: 'Connecting…', tone: 'neutral' };
    case 'not-used':
      return { label: 'Not used', tone: 'neutral' };
    case 'not started':
      return { label: 'Standby', tone: 'neutral' };
    default:
      return { label: 'Unavailable', tone: 'warning' };
  }
}

export interface HealthOverviewProps {
  readonly diagnostics: Diagnostics;
  readonly v2?: DiagnosticsReportV2;
  readonly alerts?: HealthAlertSummary;
  readonly scrubMessage: (msg: string) => string;
  readonly itemNoun: string;
  readonly refreshMs: number;
  readonly livePaused: boolean;
  readonly picking?: boolean;
  readonly copied?: boolean;
  readonly onToggleLive: () => void;
  readonly onRefresh: () => void;
  readonly onPinpoint?: () => void;
  readonly onCopy: () => void;
  readonly onDownload?: () => void;
}

export function HealthOverview({
  diagnostics,
  v2,
  alerts,
  scrubMessage,
  itemNoun,
  refreshMs,
  livePaused,
  picking,
  copied,
  onToggleLive,
  onRefresh,
  onPinpoint,
  onCopy,
  onDownload,
}: HealthOverviewProps) {
  let failedCount = 0;
  let runningCount = 0;
  for (const f of diagnostics.features) {
    if (f.state === 'failed') {
      failedCount++;
    } else if (f.state === 'running') {
      runningCount++;
    }
  }
  let brokenLocatorCount = 0;
  for (const loc of diagnostics.locators) {
    if (neverFound(loc)) {
      brokenLocatorCount++;
    }
  }
  const { critical, warnings } = alerts ?? summarizeSnapshotAlerts(diagnostics, v2, scrubMessage);
  const issues = [...critical, ...warnings];

  let healthState: 'healthy' | 'warning' | 'error' = 'healthy';
  let headline = 'All systems healthy';
  if (critical.length > 0) {
    healthState = 'error';
    headline =
      issues.length === 1 ? '1 issue needs attention' : `${issues.length} issues need attention`;
  } else if (warnings.length > 0) {
    healthState = 'warning';
    if (brokenLocatorCount > 0 && warnings.length === 1) {
      headline = `${plural(brokenLocatorCount, 'selector', 'selectors')} stopped matching`;
    } else {
      headline = issues.length === 1 ? '1 warning detected' : `${issues.length} warnings detected`;
    }
  }

  const bridgePill = bridgeShortLabel(diagnostics.bridge.state);
  const trackedValue = diagnostics.posts.started ? String(diagnostics.posts.tracked) : 'Standby';
  const trackedSub = diagnostics.posts.started
    ? `${diagnostics.posts.withId} with ID`
    : 'Idle until filtering runs';

  return (
    <div className="diag-overview">
      {v2 && !v2.site.attached && (
        <div className="diag-offline-banner" role="status">
          Offline snapshot — open a {v2.site.displayName} tab or click <strong>Pop in</strong> to
          inspect live health or pinpoint an element.
        </div>
      )}
      <div className="diag-hero" data-health={healthState}>
        <div className="diag-hero-main">
          <div className="diag-hero-title-row">
            <span className="diag-status-dot" data-health={healthState} aria-hidden="true" />
            <h3 className="diag-heading">{headline}</h3>
            <Badge tone={healthState === 'healthy' ? 'success' : 'warning'}>
              {healthState === 'healthy' ? 'Healthy' : 'Attention'}
            </Badge>
          </div>
          <p className="diag-hero-meta">
            {livePaused
              ? `Snapshot paused · last checked ${formatClock(diagnostics.at)}`
              : `Live snapshot · updates every ${refreshMs / 1000}s · last checked ${formatClock(diagnostics.at)}`}
          </p>
          {issues.length > 0 && (
            <div className="diag-issue-list">
              {issues.map((issue) => (
                <p key={issue} className="diag-issue-item">
                  • {issue}
                </p>
              ))}
            </div>
          )}
        </div>
        <div className="diag-hero-actions">
          <button className="button" type="button" aria-pressed={livePaused} onClick={onToggleLive}>
            {livePaused ? 'Resume live' : 'Pause live updates'}
          </button>
          <button className="button" type="button" onClick={onRefresh}>
            <UiIcon name="refresh" size={13} />
            Refresh
          </button>
          {onPinpoint && (
            <button className="button" type="button" disabled={picking} onClick={onPinpoint}>
              {picking ? 'Picking…' : 'Pinpoint element'}
            </button>
          )}
          {!onPinpoint && v2 && (
            <button
              className="button"
              type="button"
              disabled
              title={`Open Settings on a live ${v2.site.displayName} tab (or click Pop in) to pinpoint an element`}
            >
              Pinpoint element
            </button>
          )}
          {onDownload && (
            <button className="button" type="button" onClick={onDownload}>
              Download JSON
            </button>
          )}
          <button className="button primary" type="button" onClick={onCopy}>
            {copied ? 'Copied ✓' : 'Copy report'}
          </button>
        </div>
      </div>

      <div className="diag-kpis">
        <div className="diag-kpi">
          <span className="diag-kpi-label">Features</span>
          <strong className="diag-kpi-value">
            {runningCount} / {diagnostics.features.length}
          </strong>
          <span className="diag-kpi-sub">
            {failedCount > 0 ? `${failedCount} failed` : 'Running on this page'}
          </span>
        </div>
        <div className="diag-kpi">
          <span className="diag-kpi-label">Hidden on tab</span>
          <strong className="diag-kpi-value">
            {diagnostics.badge.failed ? '!' : diagnostics.badge.count}
          </strong>
          <span className="diag-kpi-sub">Toolbar badge count</span>
        </div>
        <div className="diag-kpi">
          <span className="diag-kpi-label">Page bridge</span>
          <div className="diag-kpi-badge">
            <Badge tone={bridgePill.tone}>{bridgePill.label}</Badge>
          </div>
          <span className="diag-kpi-sub">Site data &amp; API hook</span>
        </div>
        <div className="diag-kpi">
          <span className="diag-kpi-label">Tracked {itemNoun.toLowerCase()}</span>
          <strong className="diag-kpi-value">{trackedValue}</strong>
          <span className="diag-kpi-sub">{trackedSub}</span>
        </div>
      </div>
    </div>
  );
}
