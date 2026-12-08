import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  DailySeriesPoint,
  NerdStatsClient,
  SiteNerdStats,
  UnitSystem,
} from '../../core/nerd-stats';
import type { OptionsPanel, PanelSearchItem } from '../options-dialog/panel';
import {
  aggregateNerdStats,
  computeFeedPurity,
  computeLast14Days,
  computeNerdRank,
  computeSanityStreak,
  countOtherHidden,
  EMPTY_SITE_NERD_STATS,
  evaluateAchievements,
  findClosestMilestone,
  findTopOffender,
  formatCompactCount,
  formatDuration,
  formatNerdReceipt,
  formatScrollDistance,
  hasSiteNerdStats,
  NERD_RANKS,
  xpForLevel,
} from '../../core/nerd-stats';
import { SITE_DISPLAY_NAME_BY_ID, SITE_MANIFEST } from '../../sites/manifest';
import { definePanel } from '../options-dialog/panel';
import { Badge, getSiteMark, SegmentedControl, SettingCard, UiIcon } from '../primitives';
import css from './nerd-stats-panel.css?inline';
import { ScrollOdometerCard } from './scroll-odometer-card';

const COPY_FEEDBACK_MS = 2200;

type TrophyFilter = 'all' | 'unlocked' | 'locked';

const UNIT_OPTIONS: readonly { readonly value: UnitSystem; readonly label: string }[] = [
  { value: 'imperial', label: 'Miles / ft' },
  { value: 'metric', label: 'km / m' },
];

const TROPHY_FILTER_OPTIONS: readonly { readonly value: TrophyFilter; readonly label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'unlocked', label: 'Unlocked' },
  { value: 'locked', label: 'Locked' },
];

const TROPHY_PIP_RANKS = [0, 1, 2, 3] as const;

const PANEL_SEARCH_ITEMS: readonly PanelSearchItem[] = [
  {
    id: 'ns-overview',
    title: 'Stats for Nerds — Level, Rank & Totals',
    description: 'Current Nerd Level, XP, total hidden posts, ads blocked, and signal purity.',
    keywords: ['stats', 'nerds', 'ads', 'hidden', 'level', 'rank', 'xp', 'telemetry', 'purity'],
  },
  {
    id: 'ns-platforms',
    title: 'Platform Noise Leaderboard',
    description:
      'Compare blocked ads and hidden posts across Facebook, X, YouTube, Instagram, Reddit, Gmail, Hacker News, and Truth Social.',
    keywords: [
      'platforms',
      'leaderboard',
      'facebook',
      'twitter',
      'youtube',
      'instagram',
      'reddit',
      'gmail',
      'hacker news',
      'hn',
      'truth social',
      'truthsocial',
    ],
  },
  {
    id: 'ns-odometer',
    title: 'Scroll-Odometer & Absurd Unit Converter',
    description:
      'Distance scrolled in miles, km, bananas, raccoons, CVS receipts, Titanics, and more.',
    keywords: [
      'scroll',
      'miles',
      'distance',
      'bananas',
      'raccoons',
      'titanics',
      'odometer',
      'speed',
    ],
  },
  {
    id: 'ns-ekg',
    title: '14-Day Sanity EKG',
    description: 'Two-week daily activity chart and current shielding streak.',
    keywords: ['chart', 'graph', 'streak', 'daily', 'history', 'ekg'],
  },
  {
    id: 'ns-trophies',
    title: 'Nerd Trophy Case',
    description:
      '12 evolving Bronze-to-Mythic mastery feats with endless ×2, ×3 prestige laps and Mastery Stars.',
    keywords: ['achievements', 'trophies', 'badges', 'awards', 'prestige', 'mastery', 'fun'],
  },
  {
    id: 'ns-receipt',
    title: 'Copy Nerd Receipt',
    description: 'Copy a retro thermal-printer summary of your Feed Sanity stats.',
    keywords: ['receipt', 'copy', 'share', 'export'],
  },
  {
    id: 'ns-reset',
    title: 'Reset Stats for Nerds',
    description: 'Wipe stored telemetry counters for one site or all platforms.',
    keywords: ['reset', 'clear', 'wipe', 'stats'],
  },
];

function computeTotalHiddenBadge(client: NerdStatsClient): string | null {
  let totalHidden = 0;
  for (const stats of Object.values(client.getAll())) {
    totalHidden += stats.itemsHidden;
  }
  return totalHidden > 0 ? formatCompactCount(totalHidden) : null;
}

function formatSinceDate(timestamp: number | null): string | null {
  if (timestamp === null) {
    return null;
  }
  try {
    return new Date(timestamp).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return null;
  }
}

function SanityEkgChart({ series }: { readonly series: readonly DailySeriesPoint[] }) {
  const maxHidden = Math.max(1, ...series.map((p) => p.hidden));
  const hasAny = series.some((p) => p.hidden > 0);
  const width = 420;
  const height = 98;
  const slotWidth = width / Math.max(1, series.length);
  const barWidth = Math.max(10, slotWidth - 8);
  const firstLabel = series[0]?.shortLabel ?? '';
  const midLabel = series[Math.floor(series.length / 2)]?.shortLabel ?? '';
  const lastLabel = series.at(-1)?.shortLabel ?? 'Today';

  return (
    <div className="ns-ekg-wrap">
      <svg
        className="ns-ekg-svg"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="14-day hidden items activity chart"
      >
        <line x1="0" y1="24" x2={width} y2="24" className="ns-ekg-gridline" />
        <line x1="0" y1="58" x2={width} y2="58" className="ns-ekg-gridline" />
        <line x1="0" y1="92" x2={width} y2="92" className="ns-ekg-gridline" />
        {series.map((point, index) => {
          const x = index * slotWidth + (slotWidth - barWidth) / 2;
          if (point.hidden <= 0) {
            return (
              <g key={point.dateKey}>
                <title>{`${point.shortLabel}: 0 hidden`}</title>
                <rect
                  x={x}
                  y={height - 8}
                  width={barWidth}
                  height={4}
                  rx={2}
                  className="ns-ekg-bar-empty"
                />
              </g>
            );
          }
          const totalH = Math.max(6, Math.round((point.hidden / maxHidden) * (height - 14)));
          const adsClamped = Math.min(point.ads, point.hidden);
          const adsH =
            adsClamped > 0 ? Math.max(3, Math.round((adsClamped / point.hidden) * totalH)) : 0;
          const otherH = Math.max(0, totalH - adsH);
          const yTop = height - 4 - totalH;
          return (
            <g key={point.dateKey}>
              <title>
                {`${point.shortLabel}: ${point.hidden.toLocaleString()} hidden (${point.ads.toLocaleString()} ads, ${point.seen.toLocaleString()} scanned)`}
              </title>
              {otherH > 0 && (
                <rect
                  x={x}
                  y={yTop}
                  width={barWidth}
                  height={otherH}
                  rx={2}
                  className="ns-ekg-bar-other"
                />
              )}
              {adsH > 0 && (
                <rect
                  x={x}
                  y={yTop + otherH}
                  width={barWidth}
                  height={adsH}
                  rx={2}
                  className="ns-ekg-bar-ads"
                />
              )}
            </g>
          );
        })}
      </svg>
      <div className="ns-ekg-axis" aria-hidden="true">
        <span>{firstLabel}</span>
        <span>{midLabel}</span>
        <span>{lastLabel}</span>
      </div>
      {!hasAny && (
        <p className="ns-empty-note">
          No hidden posts recorded in the last 14 days yet. Scroll any supported feed and your
          telemetry waveform will light up here.
        </p>
      )}
    </div>
  );
}

interface PlatformRowProps {
  readonly siteId: string;
  readonly displayName: string;
  readonly stats: SiteNerdStats;
  readonly maxHidden: number;
  readonly isTopOffender: boolean;
  readonly isCurrentTab: boolean;
  readonly isSelected: boolean;
  readonly unitSystem: UnitSystem;
  readonly onSelect: () => void;
}

interface StackSegment {
  readonly key: 'ads' | 'suggested' | 'custom' | 'other';
  readonly label: string;
  readonly className: string;
  readonly count: number;
  readonly widthPct: number;
  readonly sharePct: number;
  readonly midPct: number;
}

function buildStackSegments(stats: SiteNerdStats, maxHidden: number): StackSegment[] {
  const barScale = maxHidden > 0 ? Math.min(100, (stats.itemsHidden / maxHidden) * 100) : 0;
  const otherHidden = countOtherHidden(stats);
  const denom = Math.max(
    1,
    stats.itemsHidden,
    stats.adsBlocked + stats.suggestedHidden + stats.customHidden + otherHidden,
  );
  const raw: readonly {
    readonly key: StackSegment['key'];
    readonly label: string;
    readonly className: string;
    readonly count: number;
  }[] = [
    { key: 'ads', label: 'Ads', className: 'ns-bar-ads', count: stats.adsBlocked },
    {
      key: 'suggested',
      label: 'Suggested',
      className: 'ns-bar-suggested',
      count: stats.suggestedHidden,
    },
    {
      key: 'custom',
      label: 'Keywords & Custom Rules',
      className: 'ns-bar-custom',
      count: stats.customHidden,
    },
    { key: 'other', label: 'Other Hidden', className: 'ns-bar-other', count: otherHidden },
  ];
  const segments: StackSegment[] = [];
  let cursorPct = 0;
  for (const item of raw) {
    if (item.count <= 0 || barScale <= 0) {
      continue;
    }
    const widthPct = (item.count / denom) * barScale;
    segments.push({
      key: item.key,
      label: item.label,
      className: item.className,
      count: item.count,
      widthPct,
      sharePct: Math.round((item.count / denom) * 100),
      midPct: cursorPct + widthPct / 2,
    });
    cursorPct += widthPct;
  }
  return segments;
}

function PlatformShowdownRow({
  siteId,
  displayName,
  stats,
  maxHidden,
  isTopOffender,
  isCurrentTab,
  isSelected,
  unitSystem,
  onSelect,
}: PlatformRowProps) {
  const [hoveredKey, setHoveredKey] = useState<StackSegment['key'] | null>(null);
  const purity = computeFeedPurity(stats);
  const segments = buildStackSegments(stats, maxHidden);
  const hoveredSegment = hoveredKey
    ? (segments.find((segment) => segment.key === hoveredKey) ?? null)
    : null;
  let tooltipAlign: 'left' | 'center' | 'right' = 'center';
  if (hoveredSegment) {
    if (hoveredSegment.midPct < 30) {
      tooltipAlign = 'left';
    } else if (hoveredSegment.midPct > 70) {
      tooltipAlign = 'right';
    }
  }

  return (
    <li className="ns-platform-item">
      <button
        type="button"
        className="ns-platform-btn"
        data-active={isSelected ? 'true' : undefined}
        aria-pressed={isSelected}
        onClick={onSelect}
        onMouseLeave={() => setHoveredKey(null)}
        aria-label={`Inspect ${displayName} stats`}
      >
        <div className="ns-platform-top">
          <div className="ns-platform-identity">
            <span className="ns-platform-mark" aria-hidden="true">
              {getSiteMark(siteId, displayName)}
            </span>
            <span className="ns-platform-name">{displayName}</span>
            {isCurrentTab && <Badge tone="accent">This tab</Badge>}
            {isTopOffender && <Badge tone="warning">👑 Ad Boss</Badge>}
          </div>
          <div className="ns-platform-nums">
            <span>
              <strong>{stats.itemsHidden.toLocaleString()}</strong> hidden
            </span>
            <span>
              <strong>{stats.adsBlocked.toLocaleString()}</strong> ads
            </span>
            <span>
              <strong>{stats.itemsSeen.toLocaleString()}</strong> seen
            </span>
            <span>{formatScrollDistance(stats.scrollPixels, unitSystem)}</span>
            {stats.itemsSeen > 0 && <span>{`${purity.junkPercent.toFixed(0)}% junk`}</span>}
          </div>
        </div>
        <div className="ns-stack-bar-wrap" onMouseLeave={() => setHoveredKey(null)}>
          {hoveredSegment && (
            <span
              className="ns-bar-tooltip"
              role="tooltip"
              data-align={tooltipAlign}
              style={
                tooltipAlign === 'center'
                  ? { left: `${hoveredSegment.midPct.toFixed(2)}%` }
                  : undefined
              }
            >
              <span className={`ns-legend-dot ${hoveredSegment.className}`} aria-hidden="true" />
              <span>
                <strong>{hoveredSegment.label}</strong>
                {` · ${hoveredSegment.count.toLocaleString()} (${hoveredSegment.sharePct}%)`}
              </span>
            </span>
          )}
          <div className="ns-stack-bar" data-hovering={hoveredKey === null ? undefined : 'true'}>
            {segments.map((segment) => (
              <span
                key={segment.key}
                className={`ns-stack-seg ${segment.className}`}
                data-hovered={hoveredKey === segment.key ? 'true' : undefined}
                style={{ width: `${segment.widthPct}%` }}
                onMouseEnter={() => setHoveredKey(segment.key)}
              />
            ))}
          </div>
        </div>
      </button>
    </li>
  );
}

interface NerdStatsPanelViewProps {
  readonly client: NerdStatsClient;
  readonly currentSiteId?: string;
  readonly notify?: (message: string) => void;
}

export function NerdStatsPanelView({ client, currentSiteId, notify }: NerdStatsPanelViewProps) {
  const [snapshot, setSnapshot] = useState(() => ({
    bySite: client.getAll(),
    prefs: client.getPrefs(),
  }));
  const [scope, setScope] = useState<string>('all');
  const [trophyFilter, setTrophyFilter] = useState<TrophyFilter>('all');
  const [showProgression, setShowProgression] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  const [copiedRecently, setCopiedRecently] = useState(false);
  const [confirmReset, setConfirmReset] = useState<'site' | 'all' | null>(null);
  const [busy, setBusy] = useState(false);
  const progressionId = useId();

  const mountedRef = useRef(true);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    mountedRef.current = true;
    const stop = client.onChange(() => {
      setSnapshot({ bySite: client.getAll(), prefs: client.getPrefs() });
    });
    void client.load();
    return () => {
      mountedRef.current = false;
      stop();
      if (copyTimerRef.current !== undefined) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = undefined;
      }
    };
  }, [client]);

  const { bySite, prefs } = snapshot;
  const totalStats = useMemo(() => aggregateNerdStats(bySite), [bySite]);
  const activeStats = scope === 'all' ? totalStats : (bySite[scope] ?? EMPTY_SITE_NERD_STATS);
  const activeScopeLabel =
    scope === 'all' ? 'All Platforms' : (SITE_DISPLAY_NAME_BY_ID.get(scope) ?? scope);

  const rank = computeNerdRank(activeStats);
  const purity = computeFeedPurity(activeStats);
  const dailySeries = useMemo(() => computeLast14Days(activeStats.daily), [activeStats.daily]);
  const streakDays = useMemo(() => computeSanityStreak(activeStats.daily), [activeStats.daily]);
  const bestDay = dailySeries.reduce((max, pt) => Math.max(max, pt.hidden), 0);
  const achievements = useMemo(
    () => evaluateAchievements(totalStats, bySite),
    [totalStats, bySite],
  );
  const unlockedCount = achievements.filter((a) => a.unlocked).length;
  const totalStars = achievements.reduce((sum, a) => sum + a.stars, 0);
  const closestMilestone = useMemo(() => findClosestMilestone(achievements), [achievements]);
  const visibleTrophies = achievements.filter((trophy) => {
    if (trophyFilter === 'unlocked') {
      return trophy.unlocked;
    }
    if (trophyFilter === 'locked') {
      return !trophy.unlocked;
    }
    return true;
  });
  const topOffender = findTopOffender(bySite);
  const sinceDate = useMemo(
    () => formatSinceDate(activeStats.firstSeenAt),
    [activeStats.firstSeenAt],
  );

  const platformRows = useMemo(() => {
    const entries = SITE_MANIFEST.map((site) => ({
      id: site.id,
      displayName: site.displayName,
      stats: bySite[site.id] ?? EMPTY_SITE_NERD_STATS,
    }));
    return entries.sort((a, b) => {
      if (b.stats.itemsHidden !== a.stats.itemsHidden) {
        return b.stats.itemsHidden - a.stats.itemsHidden;
      }
      return b.stats.itemsSeen - a.stats.itemsSeen;
    });
  }, [bySite]);

  const maxPlatformHidden = Math.max(1, ...platformRows.map((row) => row.stats.itemsHidden));

  const scopeOptions: Array<{ readonly value: string; readonly label: string }> = [
    { value: 'all', label: 'All Platforms' },
  ];
  if (currentSiteId && SITE_DISPLAY_NAME_BY_ID.has(currentSiteId)) {
    scopeOptions.push({
      value: currentSiteId,
      label: SITE_DISPLAY_NAME_BY_ID.get(currentSiteId) ?? currentSiteId,
    });
  }
  if (scope !== 'all' && scope !== currentSiteId && SITE_DISPLAY_NAME_BY_ID.has(scope)) {
    scopeOptions.push({ value: scope, label: SITE_DISPLAY_NAME_BY_ID.get(scope) ?? scope });
  }

  const selectScope = (nextScope: string): void => {
    setScope(nextScope);
    setConfirmReset(null);
  };

  const receiptText = useMemo(
    () => (showReceipt ? formatNerdReceipt(totalStats, bySite, prefs.unitSystem) : ''),
    [showReceipt, totalStats, bySite, prefs.unitSystem],
  );

  const handleCopyReceipt = async (): Promise<void> => {
    const text = receiptText || formatNerdReceipt(totalStats, bySite, prefs.unitSystem);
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
      }, COPY_FEEDBACK_MS);
      notify?.('Nerd Receipt copied to clipboard!');
    } catch {
      if (mountedRef.current) {
        setShowReceipt(true);
        notify?.('Clipboard blocked — copy your receipt below.');
      }
    }
  };

  const handleUnitChange = (nextUnit: UnitSystem): void => {
    void client.setUnitSystem(nextUnit).catch(() => {
      if (mountedRef.current) {
        notify?.('Could not save unit preference.');
      }
    });
  };

  const handleConfirmReset = async (): Promise<void> => {
    if (!confirmReset || busy) {
      return;
    }
    setBusy(true);
    try {
      if (confirmReset === 'site' && scope !== 'all') {
        await client.resetSite(scope);
        notify?.(`Cleared Stats for Nerds for ${activeScopeLabel}.`);
      } else {
        await client.resetAll();
        notify?.('All Stats for Nerds wiped clean.');
      }
      if (mountedRef.current) {
        setConfirmReset(null);
      }
    } catch {
      if (mountedRef.current) {
        notify?.('Could not reset Stats for Nerds.');
      }
    } finally {
      if (mountedRef.current) {
        setBusy(false);
      }
    }
  };

  const hasAnyStats = hasSiteNerdStats(totalStats);
  const hasScopedStats = hasSiteNerdStats(activeStats);

  return (
    <section className="ns-panel" aria-label="Stats for Nerds telemetry dashboard">
      {/* Scope, Unit System, and Receipt controls */}
      <div className="ns-toolbar">
        <div className="ns-toolbar-left">
          <SegmentedControl
            ariaLabel="Telemetry scope"
            options={scopeOptions}
            value={scope}
            onChange={selectScope}
          />
          <SegmentedControl
            ariaLabel="Distance unit system"
            options={UNIT_OPTIONS}
            value={prefs.unitSystem}
            onChange={handleUnitChange}
          />
        </div>
        <div className="ns-toolbar-right">
          <button
            type="button"
            className="button ns-btn-icon"
            data-fs-jump-id="ns-receipt"
            onClick={() => setShowReceipt((open) => !open)}
          >
            {showReceipt ? 'Hide receipt' : '🧾 Preview receipt'}
          </button>
          <button
            type="button"
            className="button primary ns-btn-icon"
            onClick={() => void handleCopyReceipt()}
          >
            <UiIcon name={copiedRecently ? 'check' : 'copy'} size={13} />
            {copiedRecently ? 'Copied!' : 'Copy Receipt'}
          </button>
        </div>
      </div>

      {showReceipt && (
        <pre className="ns-receipt-pre" aria-label="Thermal nerd receipt preview">
          {receiptText}
        </pre>
      )}

      {/* Retro-lab Level, Rank & Telemetry Hero */}
      <div className="ns-hero" data-fs-jump-id="ns-overview">
        <div className="ns-hero-top">
          <div className="ns-rank-identity">
            <span className="ns-rank-glyph" aria-hidden="true">
              {rank.current.glyph}
            </span>
            <div className="ns-rank-copy">
              <span className="ns-lab-kicker">
                {`FEED SANITY LABS · ${activeScopeLabel.toUpperCase()}`}
              </span>
              <div className="ns-rank-heading-row">
                <h3 className="ns-rank-title">{rank.current.title}</h3>
                <span className="ns-level-pill" aria-label={`Level ${rank.level}`}>
                  {`LVL ${rank.level}`}
                </span>
                <button
                  type="button"
                  className="ns-progression-btn"
                  aria-expanded={showProgression}
                  aria-controls={progressionId}
                  onClick={() => setShowProgression((open) => !open)}
                >
                  <span>{showProgression ? 'Hide progression' : 'View progression'}</span>
                  <span
                    className="ns-progression-caret"
                    data-open={showProgression ? 'true' : undefined}
                    aria-hidden="true"
                  >
                    ▾
                  </span>
                </button>
              </div>
              <p className="ns-rank-tagline">{rank.current.tagline}</p>
            </div>
          </div>
          <div className="ns-hero-pills">
            <span
              title={
                activeStats.itemsSeen > 0 || activeStats.itemsHidden > 0
                  ? `Feed noise rating: ${purity.junkPercent.toFixed(1)}% of scanned posts were hidden (${purity.ratioNote})`
                  : 'Feed noise rating updates once posts are scanned'
              }
            >
              <Badge tone={purity.tone}>{purity.rating}</Badge>
            </span>
            {streakDays > 0 && <Badge tone="accent">{`🔥 ${streakDays}-day streak`}</Badge>}
            {sinceDate && <Badge tone="neutral">{`Since ${sinceDate}`}</Badge>}
          </div>
        </div>

        <div className="ns-xp-block">
          <div className="ns-xp-meta">
            <span>
              <span className="ns-xp-score">{`${rank.xp.toLocaleString()} XP`}</span>
              {` · ${rank.xpIntoLevel.toLocaleString()} / ${rank.levelXpSpan.toLocaleString()} to LVL ${rank.level + 1}`}
              {activeStats.sessions > 0 &&
                ` · ${activeStats.sessions.toLocaleString()} ${activeStats.sessions === 1 ? 'session' : 'sessions'}`}
              {activeStats.activeSeconds > 0 &&
                ` · ${formatDuration(activeStats.activeSeconds)} shielded`}
            </span>
            <span>
              {rank.nextRank
                ? `Next rank: ${rank.nextRank.glyph} ${rank.nextRank.title} (LVL ${rank.nextRank.minLevel})`
                : `${rank.xpToNextLevel.toLocaleString()} XP to LVL ${rank.level + 1}`}
            </span>
          </div>
          <div
            className="ns-progress-track"
            role="progressbar"
            aria-label={`Progress toward Level ${rank.level + 1}`}
            aria-valuenow={Math.round(rank.progress * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="ns-progress-fill"
              style={{ width: `${Math.round(rank.progress * 100)}%` }}
            />
          </div>
        </div>

        {showProgression && (
          <div
            id={progressionId}
            className="ns-progression-drawer"
            role="region"
            aria-label="Rank progression ladder"
          >
            <div className="ns-progression-head">
              <span className="ns-progression-kicker">FEED SANITY LABS · RANK LADDER</span>
              <span className="ns-progression-summary">
                {`${NERD_RANKS.filter((spec) => rank.level >= spec.minLevel).length} / ${NERD_RANKS.length} ranks reached`}
              </span>
            </div>
            <ol className="ns-rank-ladder">
              {NERD_RANKS.map((spec) => {
                const isCurrent = spec.title === rank.current.title;
                const isEclipsed = !isCurrent && rank.level >= spec.minLevel;
                let state: 'eclipsed' | 'current' | 'upcoming' = 'upcoming';
                let statusText = `LVL ${spec.minLevel}`;
                if (isCurrent) {
                  state = 'current';
                  statusText = 'Current';
                } else if (isEclipsed) {
                  state = 'eclipsed';
                  statusText = '✓ Eclipsed';
                }
                return (
                  <li key={spec.title} className="ns-rank-step" data-state={state}>
                    <span className="ns-rank-step-glyph" aria-hidden="true">
                      {spec.glyph}
                    </span>
                    <div className="ns-rank-step-body">
                      <div className="ns-rank-step-top">
                        <strong className="ns-rank-step-title">{spec.title}</strong>
                        <span className="ns-rank-step-badge" data-state={state}>
                          {statusText}
                        </span>
                      </div>
                      <span className="ns-rank-step-meta">
                        {`LVL ${spec.minLevel} · ${xpForLevel(spec.minLevel).toLocaleString()} XP`}
                      </span>
                      <span className="ns-rank-step-tagline">{spec.tagline}</span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
      </div>

      {/* 4-up KPI Telemetry Strip */}
      <div className="ns-kpi-grid" role="group" aria-label="Key telemetry counters">
        <div className="ns-kpi ns-kpi-accent">
          <span className="ns-kpi-label">Noise vaporized</span>
          <strong className="ns-kpi-value">{activeStats.itemsHidden.toLocaleString()}</strong>
          <span className="ns-kpi-sub">
            {`${activeStats.suggestedHidden.toLocaleString()} suggested · ${activeStats.customHidden.toLocaleString()} custom`}
          </span>
        </div>

        <div className="ns-kpi">
          <span className="ns-kpi-label">Ads squashed</span>
          <strong className="ns-kpi-value">{activeStats.adsBlocked.toLocaleString()}</strong>
          <span className="ns-kpi-sub">
            {activeStats.itemsHidden > 0
              ? `${Math.round((activeStats.adsBlocked / activeStats.itemsHidden) * 100)}% of all blocks`
              : 'Sponsored & promoted'}
          </span>
        </div>

        <div className="ns-kpi">
          <span className="ns-kpi-label">Posts scanned</span>
          <strong className="ns-kpi-value">{activeStats.itemsSeen.toLocaleString()}</strong>
          <span className="ns-kpi-sub">{purity.adDensityNote}</span>
        </div>

        <div className="ns-kpi">
          <span className="ns-kpi-label">Signal purity</span>
          <strong className="ns-kpi-value">{`${purity.signalPercent.toFixed(1)}%`}</strong>
          <span className="ns-kpi-sub">{purity.ratioNote}</span>
        </div>
      </div>

      {/* Platform Showdown */}
      <SettingCard
        title="Platform Noise Leaderboard"
        jumpId="ns-platforms"
        action={
          topOffender ? (
            <Badge tone="warning">{`Noisiest: ${topOffender.displayName}`}</Badge>
          ) : (
            <Badge tone="neutral">Click a site to filter</Badge>
          )
        }
      >
        <ul className="ns-platform-list">
          {platformRows.map((row) => (
            <PlatformShowdownRow
              key={row.id}
              siteId={row.id}
              displayName={row.displayName}
              stats={row.stats}
              maxHidden={maxPlatformHidden}
              isTopOffender={topOffender?.siteId === row.id}
              isCurrentTab={currentSiteId === row.id}
              isSelected={scope === row.id}
              unitSystem={prefs.unitSystem}
              onSelect={() => selectScope(scope === row.id ? 'all' : row.id)}
            />
          ))}
        </ul>
        <div className="ns-legend" aria-hidden="true">
          <span className="ns-legend-item">
            <span className="ns-legend-dot ns-bar-ads" />
            Ads
          </span>
          <span className="ns-legend-item">
            <span className="ns-legend-dot ns-bar-suggested" />
            Suggested
          </span>
          <span className="ns-legend-item">
            <span className="ns-legend-dot ns-bar-custom" />
            Keywords & Custom Rules
          </span>
        </div>
      </SettingCard>

      {/* The Absurd Scroll-Odometer */}
      <ScrollOdometerCard stats={activeStats} unitSystem={prefs.unitSystem} />

      {/* 14-Day Sanity EKG */}
      <SettingCard
        title="14-Day Sanity EKG"
        jumpId="ns-ekg"
        action={
          bestDay > 0 ? (
            <Badge tone="neutral">{`Best day: ${bestDay.toLocaleString()} hidden`}</Badge>
          ) : undefined
        }
      >
        <div className="ns-card-body">
          <SanityEkgChart series={dailySeries} />
        </div>
      </SettingCard>

      {/* Nerd Trophy Case */}
      <SettingCard
        title="Nerd Trophy Case"
        jumpId="ns-trophies"
        action={
          <div className="ns-trophy-controls">
            <Badge tone={totalStars > 0 ? 'accent' : 'neutral'}>
              {`★ ${totalStars.toLocaleString()} Mastery`}
            </Badge>
            <Badge tone="neutral">{`${unlockedCount} / ${achievements.length} feats`}</Badge>
            <SegmentedControl
              ariaLabel="Filter trophies"
              options={TROPHY_FILTER_OPTIONS}
              value={trophyFilter}
              onChange={setTrophyFilter}
            />
          </div>
        }
      >
        {closestMilestone && (
          <div className="ns-next-milestone" aria-label="Closest next milestone">
            <span className="ns-next-glyph" aria-hidden="true">
              {closestMilestone.nextGlyph}
            </span>
            <div className="ns-next-copy">
              <div className="ns-next-row">
                <span className="ns-next-kicker">Next up</span>
                <strong className="ns-next-title">{closestMilestone.nextTitle}</strong>
                <span className="ns-next-status">{closestMilestone.progressLabel}</span>
              </div>
              <div className="ns-trophy-bar" aria-hidden="true">
                <div
                  className="ns-trophy-bar-fill"
                  style={{ width: `${Math.round(closestMilestone.progress * 100)}%` }}
                />
              </div>
            </div>
          </div>
        )}
        {visibleTrophies.length === 0 ? (
          <div className="ns-card-body">
            <p className="ns-empty-note">
              {trophyFilter === 'unlocked'
                ? 'No feats unlocked yet — keep blocking ads and scrolling to claim your first Bronze medal!'
                : 'Every single feat unlocked — keep pushing for Mythic and endless ×2, ×3 prestige laps!'}
            </p>
          </div>
        ) : (
          <div className="ns-trophy-grid">
            {visibleTrophies.map((trophy) => (
              <div
                key={trophy.id}
                className="ns-trophy"
                data-unlocked={trophy.unlocked ? 'true' : 'false'}
                data-tier={trophy.tier}
                data-prestige={trophy.prestige > 1 ? 'true' : undefined}
              >
                <div className="ns-trophy-meta">
                  <span className="ns-trophy-track">{trophy.track}</span>
                  <span
                    className="ns-trophy-tier"
                    data-tier={trophy.tier}
                    data-prestige={trophy.prestige > 1 ? 'true' : undefined}
                  >
                    {trophy.badgeLabel}
                  </span>
                </div>
                <div className="ns-trophy-head">
                  <span className="ns-trophy-glyph" aria-hidden="true">
                    {trophy.glyph}
                  </span>
                  <span className="ns-trophy-title">{trophy.title}</span>
                </div>
                <p className="ns-trophy-desc">{trophy.description}</p>
                <div className="ns-trophy-pips" aria-hidden="true">
                  {TROPHY_PIP_RANKS.map((pip) => (
                    <span
                      key={pip}
                      className="ns-trophy-pip"
                      data-filled={pip < trophy.rankIndex ? 'true' : undefined}
                      data-rank={pip}
                    />
                  ))}
                </div>
                <div className="ns-trophy-foot">
                  <div className="ns-trophy-status-row">
                    <span className="ns-trophy-status">{trophy.progressLabel}</span>
                    {trophy.nextTitle && !trophy.maxed && (
                      <span className="ns-trophy-next">{`Next: ${trophy.nextTitle}`}</span>
                    )}
                  </div>
                  {!trophy.maxed && (
                    <div className="ns-trophy-bar" aria-hidden="true">
                      <div
                        className="ns-trophy-bar-fill"
                        style={{ width: `${Math.round(trophy.progress * 100)}%` }}
                      />
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingCard>

      {/* Telemetry Maintenance / Reset */}
      <SettingCard title="Telemetry Maintenance" jumpId="ns-reset">
        <div className="ns-card-body">
          {confirmReset ? (
            <div className="ns-reset-confirm" role="alert">
              <p className="ns-empty-note">
                {confirmReset === 'site' && scope !== 'all'
                  ? `Clear all Stats for Nerds counters for ${activeScopeLabel}? This cannot be undone.`
                  : 'Clear all Stats for Nerds counters, scroll mileage, and trophies across every platform? This cannot be undone.'}
              </p>
              <div className="ns-reset-actions">
                <button
                  type="button"
                  className="button ns-btn-icon ns-danger"
                  disabled={busy}
                  onClick={() => void handleConfirmReset()}
                >
                  <UiIcon name="trash" size={13} />
                  Confirm reset
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => setConfirmReset(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="ns-reset-row">
              <p className="ns-empty-note">
                Stats are stored locally on your device — never sent anywhere.
              </p>
              <div className="ns-reset-actions">
                {scope !== 'all' && (
                  <button
                    type="button"
                    className="button"
                    disabled={busy || !hasScopedStats}
                    onClick={() => setConfirmReset('site')}
                  >
                    {`Reset ${activeScopeLabel}`}
                  </button>
                )}
                <button
                  type="button"
                  className="button ns-danger"
                  disabled={busy || !hasAnyStats}
                  onClick={() => setConfirmReset('all')}
                >
                  Reset all stats
                </button>
              </div>
            </div>
          )}
        </div>
      </SettingCard>
    </section>
  );
}

/**
 * Cross-platform "Stats for Nerds" telemetry panel shown identically in Options
 * across every supported site and the standalone Settings page.
 */
export function nerdStatsPanel(client: NerdStatsClient, currentSiteId?: string): OptionsPanel {
  return definePanel<null>({
    section: 'Stats for Nerds',
    css,
    instant: true,
    ready: client.load(),
    read: () => null,
    save: () => Promise.resolve(),
    // Only wake OptionsDialog when the sidebar badge text actually changes so scroll/seen ticks never re-render the outer dialog.
    subscribe: (listener) => {
      let lastBadge = computeTotalHiddenBadge(client);
      return client.onChange(() => {
        const nextBadge = computeTotalHiddenBadge(client);
        if (nextBadge !== lastBadge) {
          lastBadge = nextBadge;
          listener();
        }
      });
    },
    badge: () => computeTotalHiddenBadge(client),
    searchItems: () => PANEL_SEARCH_ITEMS,
    Panel: ({ notify }) => (
      <NerdStatsPanelView
        client={client}
        {...(currentSiteId ? { currentSiteId } : {})}
        {...(notify ? { notify } : {})}
      />
    ),
  });
}
