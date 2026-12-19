import { useState } from 'react';
import type { FeatureState } from '../../core/app';
import type { Diagnostics } from '../collect';
import type { DiagnosticsReportV2, DockDiagnosticsSnapshot } from '../schema';
import { Badge, Disclosure, SettingCard } from '../../ui/primitives';
import {
  badgeSummary,
  bridgeSummary,
  NOT_STARTED,
  plural,
  postSummary,
  slotSummary,
} from '../report';
import { formatFilterBuckets } from '../v2';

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

function featureBadgeTone(state: FeatureState): 'success' | 'warning' | 'neutral' {
  if (state === 'running') {
    return 'success';
  }
  if (state === 'failed') {
    return 'warning';
  }
  return 'neutral';
}

function formatDockSummary(dock: DockDiagnosticsSnapshot): string {
  if (!dock.visible) {
    return `${dock.tagPrefix} (hidden)`;
  }
  const maxFlag = dock.hitMaxSteps ? ' MAX' : '';
  return `${dock.tagPrefix} (right ${dock.placement.right}px, bottom ${dock.placement.bottom}px, ${dock.resolveSteps} steps${maxFlag})`;
}

export function Facts({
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

export function RuntimeSummaryCards({ v2 }: { readonly v2: DiagnosticsReportV2 }) {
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

export function Features({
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

export function Posts({ diagnostics, itemNoun }: { diagnostics: Diagnostics; itemNoun: string }) {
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

export function ExtraSections({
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
