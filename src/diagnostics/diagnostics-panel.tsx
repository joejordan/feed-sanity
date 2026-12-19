import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FeatureState } from '../core/app';
import type { LocatorOverrides, LocatorStats } from '../core/locator';
import type { SavedData, SavedValue } from '../core/saved';
import type { GetTabDiagnosticsOptions } from '../platform/diagnostics-ipc';
import type { OptionsPanel, PanelProps } from '../ui/options-dialog/panel';
import type { Diagnostics } from './collect';
import type { CollectDiagnosticsV2Options } from './hub';
import type { CheckedOverrides } from './overrides';
import type {
  DiagnosticsEnvInfo,
  DiagnosticsReportV2,
  DockDiagnosticsSnapshot,
  ElementForensicCard,
} from './schema';
import { ISSUES_URL, NAME } from '../../project';
import { MIN_INSET_SURFACE_DELTA_L, WCAG_AA_TEXT_CONTRAST } from '../core/theming/color';
import { setOptionsDialogHidden } from '../ui/options-dialog';
import { definePanel } from '../ui/options-dialog/panel';
import { Badge, Disclosure, downloadJsonFile, SettingCard, UiIcon } from '../ui/primitives';
import css from './diagnostics-panel.css?inline';
import { getDiagnosticsHub } from './hub';
import { checkOverrides, OVERRIDES_EXAMPLE, overridesText } from './overrides';
import {
  ago,
  badgeSummary,
  bridgeSummary,
  scrub as defaultScrub,
  diagnosticsReport,
  NEVER_FOUND_AFTER,
  NOT_STARTED,
  neverFound,
  plural,
  postSummary,
  STRATEGY_STATES,
  slotSummary,
} from './report';
import { formatSanitizedNodeLabel, sanitizeSiteId } from './schema';
import {
  collectDiagnosticsV2,
  formatDiagnosticsJsonV2,
  formatDiagnosticsMarkdownV2,
  formatFilterBuckets,
  GITHUB_MARKDOWN_LIMIT_WARNING,
} from './v2';

/** How often the numbers are read again while the section is shown. */
export const REFRESH_MS = 2000;

/** True for a locator the user should look at. */
const needsLook = (locator: LocatorStats): boolean =>
  neverFound(locator) ||
  locator.overridden ||
  locator.strategies.some((strategy) => strategy.state !== 'ready');

const names = (locators: readonly LocatorStats[]): string =>
  locators.map((locator) => locator.name).join(', ');

const FEATURE_WORD_OVERRIDES: Readonly<Record<string, string>> = {
  css: 'CSS',
  id: 'ID',
  ig: 'Instagram',
  x: 'X',
};

function formatFeatureLabel(id: string): string {
  return id
    .split(/[_-]+/)
    .filter(Boolean)
    .map((word) => FEATURE_WORD_OVERRIDES[word] ?? word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

function featureBadgeTone(state: FeatureState): 'success' | 'warning' | 'neutral' {
  if (state === 'running') {
    return 'success';
  }
  if (state === 'failed') {
    return 'warning';
  }
  return 'neutral';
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

function downloadDiagnosticsJson(report: DiagnosticsReportV2): void {
  const date = report.capturedAtUtc.slice(0, 10);
  const safeSite = sanitizeSiteId(report.site.id);
  downloadJsonFile(
    `feed-sanity-diagnostics-${safeSite}-${date}.json`,
    formatDiagnosticsJsonV2(report),
  );
}

function formatDockSummary(dock: DockDiagnosticsSnapshot): string {
  if (!dock.visible) {
    return `${dock.tagPrefix} (hidden)`;
  }
  const maxFlag = dock.hitMaxSteps ? ' MAX' : '';
  return `${dock.tagPrefix} (right ${dock.placement.right}px, bottom ${dock.placement.bottom}px, ${dock.resolveSteps} steps${maxFlag})`;
}

function HealthOverview({
  diagnostics,
  v2,
  scrubMessage,
  itemNoun,
  livePaused,
  picking,
  onToggleLive,
  onRefresh,
  onPinpoint,
  onCopy,
  onDownload,
}: {
  diagnostics: Diagnostics;
  v2?: DiagnosticsReportV2;
  scrubMessage: (msg: string) => string;
  itemNoun: string;
  livePaused: boolean;
  picking?: boolean;
  onToggleLive: () => void;
  onRefresh: () => void;
  onPinpoint?: () => void;
  onCopy: () => void;
  onDownload?: () => void;
}) {
  const failed = diagnostics.features.filter((f) => f.state === 'failed');
  const running = diagnostics.features.filter((f) => f.state === 'running');
  const brokenLocators = diagnostics.locators.filter(neverFound);
  const bridgeDown = diagnostics.bridge.state === 'unavailable';
  const guardedScopes = v2?.filters.filter((f) => f.guardTripped) ?? [];
  const conflictingExt = v2?.env.conflictingExtensions ?? [];
  const missingPerm = v2?.site.permissionState === 'missing';
  const issues: string[] = [];
  if (failed.length > 0) {
    issues.push(
      `${plural(failed.length, 'feature', 'features')} stopped with errors: ${failed.map((f) => f.id).join(', ')}`,
    );
  }
  if (bridgeDown) {
    issues.push(
      `Page bridge unavailable (${diagnostics.bridge.problem ? scrubMessage(diagnostics.bridge.problem) : 'page script did not answer'})`,
    );
  }
  if (missingPerm) {
    issues.push('Optional site host permission has not been granted');
  }
  if (guardedScopes.length > 0) {
    issues.push(
      `Runaway filter guard auto-paused: ${guardedScopes.map((s) => s.scope).join(', ')} (ads stay blocked)`,
    );
  }
  if (conflictingExt.length > 0) {
    issues.push(`Conflicting styling extension detected: ${conflictingExt.join(', ')}`);
  }
  if (brokenLocators.length > 0) {
    issues.push(
      `${plural(brokenLocators.length, 'locator', 'locators')} stopped matching: ${names(brokenLocators)}`,
    );
  }

  let healthState: 'healthy' | 'warning' | 'error' = 'healthy';
  let headline = 'All systems healthy';
  if (failed.length > 0 || bridgeDown || missingPerm) {
    healthState = 'error';
    headline =
      issues.length === 1 ? '1 issue needs attention' : `${issues.length} issues need attention`;
  } else if (guardedScopes.length > 0 || conflictingExt.length > 0) {
    healthState = 'warning';
    headline = issues.length === 1 ? '1 warning detected' : `${issues.length} warnings detected`;
  } else if (brokenLocators.length > 0) {
    healthState = 'warning';
    headline = `${plural(brokenLocators.length, 'selector', 'selectors')} stopped matching`;
  }

  const bridgePill = bridgeShortLabel(diagnostics.bridge.state);
  const trackedValue = diagnostics.posts.started ? String(diagnostics.posts.tracked) : 'Standby';
  const trackedSub = diagnostics.posts.started
    ? `${diagnostics.posts.withId} with ID`
    : 'Idle until filtering runs';

  return (
    <div className="diag-overview">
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
              : `Live snapshot · updates every ${REFRESH_MS / 1000}s · last checked ${formatClock(diagnostics.at)}`}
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
            {livePaused ? 'Resume live' : 'Pause'}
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
          {onDownload && (
            <button className="button" type="button" onClick={onDownload}>
              Download JSON
            </button>
          )}
          <button className="button primary" type="button" onClick={onCopy}>
            Copy report
          </button>
        </div>
      </div>

      <div className="diag-kpis">
        <div className="diag-kpi">
          <span className="diag-kpi-label">Features</span>
          <strong className="diag-kpi-value">
            {running.length} / {diagnostics.features.length}
          </strong>
          <span className="diag-kpi-sub">
            {failed.length > 0 ? `${failed.length} failed` : 'Running on this page'}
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

function Facts({
  diagnostics,
  v2,
  scrubMessage,
  scrubPageType,
}: {
  diagnostics: Diagnostics;
  v2?: DiagnosticsReportV2;
  scrubMessage: (msg: string) => string;
  scrubPageType: (type: string) => string;
}) {
  const { version, build, site, pageType, badge, bridge } = diagnostics;
  const safeBridge = {
    ...bridge,
    problem: bridge.problem ? scrubMessage(bridge.problem) : null,
  };
  const domEnv = v2?.health.domEnv;
  return (
    <SettingCard title="Environment & Page Bridge">
      <dl className="diag-facts">
        <div className="diag-fact-row">
          <dt>Version</dt>
          <dd>{version}</dd>
        </div>
        <div className="diag-fact-row">
          <dt>Build</dt>
          <dd>
            {build}
            {v2 ? ` · ${v2.env.browserFamily} / ${v2.env.osFamily}` : ''}
          </dd>
        </div>
        {site && (
          <div className="diag-fact-row">
            <dt>Site</dt>
            <dd>
              <code>{site}</code>
              {v2?.site.permissionState ? ` · permissions: ${v2.site.permissionState}` : ''}
              {v2 && !v2.site.attached ? ' · detached (standalone)' : ''}
            </dd>
          </div>
        )}
        <div className="diag-fact-row">
          <dt>Page type</dt>
          <dd>
            <code>{scrubMessage(scrubPageType(pageType))}</code>
          </dd>
        </div>
        <div className="diag-fact-row">
          <dt>Toolbar badge</dt>
          <dd>{badgeSummary(badge)}</dd>
        </div>
        <div className="diag-fact-row">
          <dt>Page bridge</dt>
          <dd className={bridge.state === 'unavailable' ? 'diag-warn' : undefined}>
            {bridgeSummary(safeBridge)}
            {bridge.failures &&
              bridge.failures.timeout + bridge.failures.detached + bridge.failures.failed > 0 && (
                <span className="diag-small">
                  Failures: {bridge.failures.timeout} timeout, {bridge.failures.detached} detached,{' '}
                  {bridge.failures.failed} failed
                </span>
              )}
            <span className="diag-small">
              Reads React fiber data, timeline APIs, and page controls without breaking site code.
            </span>
          </dd>
        </div>
        {domEnv && (
          <div className="diag-fact-row">
            <dt>DOM &amp; Shadow</dt>
            <dd>
              {domEnv.shadowRootCount} shadow roots · {domEnv.iframeCount} iframes ·{' '}
              {domEnv.mutationsPerSec10s} mut/s
              {domEnv.topMutatedTag ? ` (top: <${domEnv.topMutatedTag}>)` : ''}
            </dd>
          </div>
        )}
        {v2 && v2.health.mountedStyles.length > 0 && (
          <div className="diag-fact-row">
            <dt>Injected styles</dt>
            <dd>
              <code>{v2.health.mountedStyles.join(', ')}</code>
            </dd>
          </div>
        )}
      </dl>
    </SettingCard>
  );
}

function RuntimeSummaryCards({ v2 }: { readonly v2: DiagnosticsReportV2 }) {
  const [eventsOpen, setEventsOpen] = useState(false);
  const modifiedCount = Object.keys(v2.config.modifiedOptions).length;
  const t = v2.theming;
  return (
    <>
      <SettingCard title="Filters, Guard & Config">
        <dl className="diag-facts">
          {v2.filters.map((f) => {
            const buckets = formatFilterBuckets(f.ledger.buckets);
            let statusLabel = f.active ? 'Active' : 'Idle';
            if (f.guardTripped) {
              statusLabel = 'Auto-paused (Guard — ads still blocked)';
            } else if (f.paused) {
              statusLabel = 'Paused (Show all)';
            }
            return (
              <div key={f.scope} className="diag-fact-row">
                <dt>
                  <code>{f.scope}</code>
                </dt>
                <dd className={f.guardTripped ? 'diag-warn' : undefined}>
                  {statusLabel} · hidden {f.ledger.total}
                  {buckets ? ` (${buckets})` : ''}
                </dd>
              </div>
            );
          })}
          <div className="diag-fact-row">
            <dt>Configuration</dt>
            <dd>
              {plural(modifiedCount, 'modified option', 'modified options')} ·{' '}
              {v2.config.customFilters.total} custom rules ({v2.config.customFilters.runnable}{' '}
              runnable
              {v2.config.customFilters.invalid > 0
                ? `, ${v2.config.customFilters.invalid} invalid`
                : ''}
              )
            </dd>
          </div>
          {v2.docks.length > 0 && (
            <div className="diag-fact-row">
              <dt>Floating docks</dt>
              <dd>{v2.docks.map(formatDockSummary).join(' · ')}</dd>
            </div>
          )}
        </dl>
      </SettingCard>

      {t && (
        <SettingCard title="Theming, CSSOM & Effects">
          <dl className="diag-facts">
            <div className="diag-fact-row">
              <dt>Active theme</dt>
              <dd>
                <code>{t.themeId ?? t.mode}</code> ({t.mode}
                {t.palette ? `, ${t.palette.colorScheme}` : ', native'}) · host:{' '}
                {t.hostScheme.detected} ({t.hostScheme.confirmed ? 'confirmed' : 'unconfirmed'})
              </dd>
            </div>
            <div className="diag-fact-row">
              <dt>CSSOM &amp; Healer</dt>
              <dd>
                {t.cssom.readableSheets} readable / {t.cssom.crossOriginSkippedSheets} cross-origin
                sheets · {t.cssom.adaptiveRulesGenerated} adaptive rules
                {t.cssom.ruleCapHit ? ' (cap hit)' : ''} · healer:{' '}
                {t.healer.active ? `${t.healer.healedElements} healed` : 'idle'}
              </dd>
            </div>
            <div className="diag-fact-row">
              <dt>Effects &amp; WebGL</dt>
              <dd className={t.backdrop.lastGlslError ? 'diag-warn' : undefined}>
                mode: {t.effectsMode} · renderer: {t.backdrop.renderer}
                {t.backdrop.surfaceFinish ? ` · surface: ${t.backdrop.surfaceFinish}` : ''}
                {t.backdrop.lastGlslError ? ` · GLSL error: ${t.backdrop.lastGlslError}` : ''}
              </dd>
            </div>
            {t.audit && (
              <div className="diag-fact-row">
                <dt>Theme audit</dt>
                <dd>
                  Score {t.audit.score}/100 ({t.audit.totalChecked} checked: contrast{' '}
                  {t.audit.summary.contrast}, polarity {t.audit.summary.polarityLeak}, occlusion{' '}
                  {t.audit.summary.headerOcclusion}, shift {t.audit.summary.layoutShift})
                </dd>
              </div>
            )}
          </dl>
        </SettingCard>
      )}

      {v2.recentEvents.length > 0 && (
        <SettingCard>
          <Disclosure
            label="Recent runtime events"
            badge={<Badge>{v2.recentEvents.length}</Badge>}
            open={eventsOpen}
            onToggle={() => setEventsOpen((open) => !open)}
          >
            <div className="diag-drawer-pad">
              <ul className="diag-events">
                {v2.recentEvents.slice(-20).map((ev, idx) => (
                  // Bounded chronological ring buffer entries without unique IDs.
                  // biome-ignore lint/suspicious/noArrayIndexKey: bounded diagnostic log ring
                  <li key={idx} className="diag-event-row">
                    <span className="diag-event-time">{ev.offsetSec}s</span>
                    <span className="diag-event-kind">
                      [{ev.kind}:{ev.scope}]
                    </span>
                    <span>{ev.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          </Disclosure>
        </SettingCard>
      )}
    </>
  );
}

function Features({
  diagnostics,
  scrubMessage,
}: {
  diagnostics: Diagnostics;
  scrubMessage: (msg: string) => string;
}) {
  return (
    <SettingCard title="Features">
      <div className="diag-card-pad">
        <p className="diag-help">
          Each module running on this page. <strong>off</strong> means disabled in your settings;{' '}
          <strong>failed</strong> means a module stopped itself after repeated runtime errors.
        </p>
        <div className="diag-scroll">
          <table className="diag-table">
            <thead>
              <tr>
                <th scope="col">Feature</th>
                <th scope="col">State</th>
                <th scope="col">Errors</th>
                <th scope="col">Last error</th>
              </tr>
            </thead>
            <tbody>
              {diagnostics.features.map(({ id, state, errors, lastError }) => (
                <tr key={id} className={state === 'failed' ? 'diag-failed' : undefined}>
                  <td>
                    <span className="diag-feature-label">{formatFeatureLabel(id)}</span>
                    <span className="diag-feature-id">{id}</span>
                  </td>
                  <td>
                    <Badge tone={featureBadgeTone(state)}>{state}</Badge>
                  </td>
                  <td className="diag-num">{errors}</td>
                  <td className="diag-err-cell">
                    {lastError === null ? '—' : scrubMessage(lastError)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </SettingCard>
  );
}

function Posts({ diagnostics, itemNoun }: { diagnostics: Diagnostics; itemNoun: string }) {
  const { posts } = diagnostics;
  return (
    <SettingCard title={`${itemNoun} detection`}>
      <div className="diag-card-pad">
        {posts.started ? (
          <div className="diag-posts-copy">
            <p>{postSummary(posts)}</p>
            <p className={posts.unrecognised > 0 ? 'diag-warn' : undefined}>{slotSummary(posts)}</p>
            <p className="diag-help">
              Items without an ID are typically promoted ads or special cards without a standard
              permalink.
            </p>
          </div>
        ) : (
          <p className="diag-notice">{NOT_STARTED}</p>
        )}
      </div>
    </SettingCard>
  );
}

function ExtraSections({
  diagnostics,
  scrubMessage,
}: {
  diagnostics: Diagnostics;
  scrubMessage: (msg: string) => string;
}) {
  if (!diagnostics.extraSections || diagnostics.extraSections.length === 0) {
    return null;
  }
  return (
    <>
      {diagnostics.extraSections.map((section) => (
        <SettingCard key={section.title} title={section.title}>
          <dl className="diag-facts">
            {section.lines.map((rawLine) => {
              const line = scrubMessage(rawLine);
              const colon = line.indexOf(':');
              if (colon > 0 && colon < line.length - 1) {
                const label = line.slice(0, colon).trim();
                const value = line.slice(colon + 1).trim();
                return (
                  <div key={line} className="diag-fact-row">
                    <dt>{label}</dt>
                    <dd className="diag-num">{value}</dd>
                  </div>
                );
              }
              return (
                <div key={line} className="diag-fact-row">
                  <dd>{line}</dd>
                </div>
              );
            })}
          </dl>
        </SettingCard>
      ))}
    </>
  );
}

function LocatorRows({
  locator,
  now,
  scrubMessage,
}: {
  locator: LocatorStats;
  now: number;
  scrubMessage: (msg: string) => string;
}) {
  const never = neverFound(locator);
  const rowClass = never ? 'diag-never' : undefined;
  return (
    <>
      {locator.strategies.map((strategy, index) => (
        // Strategies have no identity of their own, and the list only changes as a whole.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        <tr key={index} className={rowClass}>
          {index === 0 && (
            <th scope="rowgroup" rowSpan={locator.strategies.length}>
              <span className="diag-name">{locator.name}</span>{' '}
              <span className="diag-small">
                {locator.mode}, {plural(locator.lookups, 'lookup', 'lookups')}, {locator.found}{' '}
                found
              </span>{' '}
              {locator.overridden && <span className="diag-tag diag-yours">your selectors</span>}{' '}
              {never && <span className="diag-tag diag-bad">never found</span>}
            </th>
          )}
          <td className="diag-selector" title={strategy.note}>
            {strategy.seen === null ? scrubMessage(strategy.selector) : strategy.selector}
          </td>
          <td>{strategy.seen ?? 'yours'}</td>
          <td className={strategy.state === 'ready' ? undefined : 'diag-warn'}>
            {STRATEGY_STATES[strategy.state]}
            {strategy.errors > 0 && (
              <span className="diag-small diag-warn">
                {plural(strategy.errors, 'error', 'errors')}
              </span>
            )}
          </td>
          <td className="diag-num">{strategy.lookups}</td>
          <td className="diag-num">{strategy.found}</td>
          <td>{ago(strategy.lastFound, now)}</td>
        </tr>
      ))}
    </>
  );
}

function Locators({
  diagnostics,
  scrubMessage,
}: {
  diagnostics: Diagnostics;
  scrubMessage: (msg: string) => string;
}) {
  const [onlyToLook, setOnlyToLook] = useState(false);
  const { locators, at } = diagnostics;
  const never = locators.filter(neverFound);
  const overridden = locators.filter((locator) => locator.overridden);
  const shown = onlyToLook ? locators.filter(needsLook) : locators;
  return (
    <>
      <p className="diag-help">
        Locators are the CSS selectors {NAME} uses to find posts, menus, and videos on this site. If
        a site redesign breaks a feature, check which locator stopped matching and override it
        below.
      </p>
      {never.length > 0 && (
        <p className="diag-warn">
          Looked up {NEVER_FOUND_AFTER} times or more and never found anything: {names(never)}.
        </p>
      )}
      {overridden.length > 0 && <p>Your selectors stand in for: {names(overridden)}.</p>}
      <label className="diag-check">
        <input
          type="checkbox"
          checked={onlyToLook}
          onChange={(event) => setOnlyToLook(event.target.checked)}
        />
        Only show locators that are overridden, never found anything, or have a strategy that is not
        ready
      </label>
      <div className="diag-scroll">
        <table className="diag-table diag-locators">
          <thead>
            <tr>
              <th scope="col">Locator</th>
              <th scope="col">Selector</th>
              <th scope="col">Seen</th>
              <th scope="col">State</th>
              <th scope="col">Lookups</th>
              <th scope="col">Found</th>
              <th scope="col">Last found</th>
            </tr>
          </thead>
          {shown.map((locator) => (
            <tbody key={locator.name}>
              <LocatorRows locator={locator} now={at} scrubMessage={scrubMessage} />
            </tbody>
          ))}
        </table>
      </div>
      {onlyToLook && shown.length === 0 && <p className="empty">No locator needs a look.</p>}
    </>
  );
}

/** Checks the overrides the user typed. */
type Check = (text: string) => CheckedOverrides;

interface OverridesEditorProps extends PanelProps<string> {
  check: Check;
}

function OverridesEditor({ value, onChange, check }: OverridesEditorProps) {
  const id = useId();
  const { problems } = check(value);
  return (
    <>
      <p className="description" id={`${id}-description`}>
        Selectors typed here stand in for a locator's own, by locator name, as in{' '}
        <code>{OVERRIDES_EXAMPLE}</code>. They take effect when you save, with no reload.
      </p>
      <textarea
        className="field diag-code"
        rows={6}
        aria-label="Your selectors"
        aria-describedby={`${id}-description`}
        aria-invalid={problems.length > 0 || undefined}
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {problems.length > 0 && (
        <ul className="diag-problems">
          {problems.map((problem) => (
            <li key={problem} className="error">
              {problem}
            </li>
          ))}
        </ul>
      )}
      <button
        className="button"
        type="button"
        disabled={value.trim() === '' || value.trim() === '{}'}
        onClick={() => onChange(overridesText({}))}
      >
        Use the built-in selectors
      </button>
    </>
  );
}

/** Whether the report was copied, or the report to copy by hand when it could not be. */
type Copied = { copied: true } | { failed: string };

function PinpointedElementCard({
  card,
  onClear,
}: {
  readonly card: ElementForensicCard;
  readonly onClear: () => void;
}) {
  const targetLabel = formatSanitizedNodeLabel(card.target);
  const lowSeparation =
    card.styles.bgDeltaL !== null && card.styles.bgDeltaL < MIN_INSET_SURFACE_DELTA_L;
  const lowContrast =
    card.styles.textContrastRatio !== null && card.styles.textContrastRatio < WCAG_AA_TEXT_CONTRAST;
  return (
    <SettingCard
      title="Pinpointed Element"
      action={
        <button className="button" type="button" onClick={onClear}>
          Clear
        </button>
      }
    >
      <dl className="diag-facts">
        <div className="diag-fact-row">
          <dt>Target</dt>
          <dd>
            <code>{targetLabel}</code> ({card.styles.rect.w}×{card.styles.rect.h}px ·{' '}
            {card.ancestors.length} ancestors · {card.localSubtree.length} subtree nodes)
          </dd>
        </div>
        <div className="diag-fact-row">
          <dt>Visual &amp; Contrast</dt>
          <dd className={lowSeparation || lowContrast ? 'diag-warn' : undefined}>
            bg: <code>{card.styles.backgroundColor || 'transparent'}</code>
            {card.styles.bgDeltaL !== null && (
              <>
                {' '}
                · ΔL {card.styles.bgDeltaL.toFixed(3)}
                {lowSeparation ? ' (blends into parent)' : ''}
              </>
            )}
            {card.styles.textContrastRatio !== null && (
              <>
                {' '}
                · contrast {card.styles.textContrastRatio}:1{lowContrast ? ' (low)' : ''}
              </>
            )}
          </dd>
        </div>
        <div className="diag-fact-row">
          <dt>CSS &amp; Locators</dt>
          <dd>
            {plural(card.winningRules.length, 'matching rule', 'matching rules')}
            {card.matchingLocators.length > 0
              ? ` · locators: ${card.matchingLocators.join(', ')}`
              : ' · no matching locators'}
          </dd>
        </div>
        {card.trackedItemVerdict && (
          <div className="diag-fact-row">
            <dt>Filter verdict</dt>
            <dd>
              scope <code>{card.trackedItemVerdict.scope}</code> · hide:{' '}
              {card.trackedItemVerdict.hideReason ?? 'none'} · custom matches:{' '}
              {card.trackedItemVerdict.matchedCustomRuleCount}
            </dd>
          </div>
        )}
        {card.pageWorldTrace && (
          <div className="diag-fact-row">
            <dt>Page-world trace</dt>
            <dd>
              {card.pageWorldTrace.componentChain.length} components
              {card.pageWorldTrace.adSchemaKeysPresent.length > 0
                ? ` · ad keys: ${card.pageWorldTrace.adSchemaKeysPresent.join(', ')}`
                : ' · no ad schema keys'}
            </dd>
          </div>
        )}
      </dl>
    </SettingCard>
  );
}

interface DiagnosticsPanelProps extends PanelProps<string> {
  collect: () => Diagnostics;
  collectV2?: (options?: CollectDiagnosticsV2Options) => DiagnosticsReportV2;
  loadEnvInfo?: () => Promise<DiagnosticsEnvInfo>;
  loadLiveReport?: (options?: GetTabDiagnosticsOptions) => Promise<DiagnosticsReportV2 | null>;
  pinpointElement?: (signal: AbortSignal) => Promise<ElementForensicCard | null>;
  check: Check;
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
  const capturedAt = Date.parse(remote.capturedAtUtc);
  const at = Number.isFinite(capturedAt) ? capturedAt : Date.now();
  const primaryStats = remote.filters.find((f) => f.itemStats)?.itemStats ?? fallback.posts;
  return {
    version: remote.env.version,
    build: remote.env.build,
    site: remote.site.id,
    pageType: remote.site.pageType,
    badge: { ...remote.health.badge },
    features: remote.health.features.map((f) => ({ ...f })),
    posts: { ...primaryStats },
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
  scrubMessage = defaultScrub,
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
        if (mountedRef.current && seq === liveSeqRef.current) {
          setSnapshot((prev) => ({
            base: projectRemoteBase(remote, prev.base),
            v2: remote,
          }));
        }
        return { text: formatDiagnosticsMarkdownV2(remote), jsonReport: remote };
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
            scrubMessage: effectiveScrub ?? defaultScrub,
            ...(scrubPageType ? { scrubPageType } : {}),
          })
      : undefined);
  if (hub && collectV2) {
    hub.setV2Collector(collectV2);
  }
  const loadEnvInfo = providedLoadEnvInfo ?? hubCtx?.loadEnvInfo;
  const pinpointElement =
    hub && hubCtx
      ? async (signal: AbortSignal): Promise<ElementForensicCard | null> => {
          const combined = new AbortController();
          const onAbort = () => combined.abort();
          signal.addEventListener('abort', onAbort, { once: true });
          const detachDispose = hubCtx.env.scope.add(onAbort);
          setOptionsDialogHidden(true);
          try {
            const { pickElementForDiagnostics } = await import('./element-picker');
            const picked = await pickElementForDiagnostics(hubCtx.env.doc, combined.signal);
            if (!picked || combined.signal.aborted) {
              return null;
            }
            const [{ extractElementForensics, parsePageWorldTrace }, rawTrace] = await Promise.all([
              import('./element-forensics'),
              hub.inspectPageWorldElement(picked.element, combined.signal),
            ]);
            if (combined.signal.aborted) {
              return null;
            }
            const pageWorldTrace = parsePageWorldTrace(rawTrace);
            const currentBase = collect();
            return extractElementForensics(picked.element, {
              point: { x: picked.x, y: picked.y },
              hub,
              locators: currentBase.locators,
              ...(hubCtx.themeMapping ? { themeMapping: hubCtx.themeMapping } : {}),
              scrubMessage: effectiveScrub ?? defaultScrub,
              ...(pageWorldTrace ? { pageWorldTrace } : {}),
            });
          } finally {
            signal.removeEventListener('abort', onAbort);
            detachDispose();
            setOptionsDialogHidden(false);
          }
        }
      : undefined;
  // The dialog asks on every render, and the editor asks again, mostly about the same text.
  let last: { text: string; checked: CheckedOverrides } | undefined;
  const check: Check = (text) => {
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
