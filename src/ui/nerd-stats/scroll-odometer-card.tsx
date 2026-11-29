import { useState } from 'react';
import type {
  AbsurdLengthReading,
  AbsurdUnitId,
  AdSpacingReading,
  SiteNerdStats,
  UnitSystem,
} from '../../core/nerd-stats';
import {
  ABSURD_UNITS,
  computeAdSpacing,
  computeScrollVelocity,
  computeWheelSpins,
  formatAbsurdLength,
  formatScrollDistance,
  SCROLL_VELOCITY_TIER_COUNT,
} from '../../core/nerd-stats';
import { SettingCard } from '../primitives';

// ---------------------------------------------------------------------------
// Odometer drums
// ---------------------------------------------------------------------------

type DrumKind = 'digit' | 'mark' | 'gap' | 'unit';

interface DrumCell {
  /** Wheel position counted from the right, so a wheel keeps its identity as the reading grows. */
  readonly slot: number;
  readonly text: string;
  readonly kind: DrumKind;
}

function drumKind(token: string): DrumKind {
  if (/^\p{L}/u.test(token)) {
    return 'unit';
  }
  if (/^\p{Nd}/u.test(token)) {
    return 'digit';
  }
  return /^\s/.test(token) ? 'gap' : 'mark';
}

/**
 * Splits a formatted distance such as `1.24 km` into one cell per character, with the unit
 * letters kept together on a single plate. Joining every cell's text gives the reading back
 * unchanged, which is what keeps `.ns-odometer-digits` readable as plain text.
 */
function toDrumCells(reading: string): DrumCell[] {
  const tokens = reading.match(/\p{L}+|\P{L}/gu) ?? [];
  return tokens.map((text, index) => ({
    slot: tokens.length - index,
    text,
    kind: drumKind(text),
  }));
}

// ---------------------------------------------------------------------------
// Absurd scale milestones
// ---------------------------------------------------------------------------

const MILESTONE_STEPS: readonly number[] = [1, 2, 5];

interface MilestoneSpan {
  /** The benchmark already passed, or 0 before the first whole unit. */
  readonly floor: number;
  /** The benchmark still ahead. */
  readonly next: number;
}

/** The round-number benchmarks either side of `count`: 0, 1, 2, 5, 10, 20, 50, 100 and so on. */
function milestoneSpan(count: number): MilestoneSpan {
  let floor = 0;
  for (let scale = 1; scale < 1e18; scale *= 10) {
    for (const step of MILESTONE_STEPS) {
      const next = step * scale;
      if (count < next) {
        return { floor, next };
      }
      floor = next;
    }
  }
  return { floor, next: floor * 2 };
}

/** The line under the tape: how far the reading is from the benchmark ahead of it. */
function milestoneNote(
  { unit, count }: AbsurdLengthReading,
  { floor, next }: MilestoneSpan,
): string {
  if (count <= 0) {
    return 'Scroll a feed to start measuring';
  }
  if (floor === 0) {
    const percent = count < 0.01 ? 'Under 1%' : `${Math.floor(count * 100)}%`;
    return `${percent} of the way to your first ${unit.singular}`;
  }
  const remaining = next - count;
  const remainingLabel =
    remaining < 10 ? Math.max(remaining, 0.1).toFixed(1) : Math.ceil(remaining).toLocaleString();
  return `${remainingLabel} to go until ${next.toLocaleString()} ${unit.plural}`;
}

// ---------------------------------------------------------------------------
// Gauge pods
// ---------------------------------------------------------------------------

const GAUGE_CENTER = 32;
const GAUGE_RADIUS = 25;
const GAUGE_SEGMENT_SWEEP = 180 / SCROLL_VELOCITY_TIER_COUNT;
const GAUGE_SEGMENT_GAP = 5;

/** A point on the half-dial, where 0 degrees is its left end and 180 its right end. */
function gaugePoint(degrees: number): string {
  const radians = (Math.PI * (180 - degrees)) / 180;
  const x = GAUGE_CENTER + GAUGE_RADIUS * Math.cos(radians);
  const y = GAUGE_CENTER - GAUGE_RADIUS * Math.sin(radians);
  return `${x.toFixed(2)} ${y.toFixed(2)}`;
}

const GAUGE_SEGMENTS: readonly { readonly index: number; readonly path: string }[] = Array.from(
  { length: SCROLL_VELOCITY_TIER_COUNT },
  (_, index) => {
    const start = index * GAUGE_SEGMENT_SWEEP + GAUGE_SEGMENT_GAP / 2;
    const end = (index + 1) * GAUGE_SEGMENT_SWEEP - GAUGE_SEGMENT_GAP / 2;
    return {
      index,
      path: `M ${gaugePoint(start)} A ${GAUGE_RADIUS} ${GAUGE_RADIUS} 0 0 1 ${gaugePoint(end)}`,
    };
  },
);

/** Half-dial tachometer: one arc per speed class, lit up to `level`, with the needle on the current class. */
function SpeedGauge({ level }: { readonly level: number }) {
  const clampedLevel = Math.max(0, Math.min(SCROLL_VELOCITY_TIER_COUNT, level));
  // The needle is drawn pointing straight up, so -90 degrees rests it on the left stop.
  const needleDegrees = clampedLevel > 0 ? (clampedLevel - 0.5) * GAUGE_SEGMENT_SWEEP - 90 : -90;
  const needleVars: Record<string, string> = { '--ns-needle': `${needleDegrees}deg` };
  return (
    <svg className="ns-pod-dial ns-gauge" viewBox="0 0 64 38" aria-hidden="true">
      {GAUGE_SEGMENTS.map((segment) => (
        <path
          key={segment.index}
          className="ns-gauge-seg"
          d={segment.path}
          data-lit={segment.index < clampedLevel ? 'true' : undefined}
        />
      ))}
      <line
        className="ns-gauge-needle"
        x1={GAUGE_CENTER}
        y1={GAUGE_CENTER}
        x2={GAUGE_CENTER}
        y2="13"
        style={needleVars}
      />
      <circle className="ns-gauge-hub" cx={GAUGE_CENTER} cy={GAUGE_CENTER} r="3.2" />
    </svg>
  );
}

/** Notched mechanical desktop mouse wheel whose index mark rotates with the current revolution. */
function ScrollWheelDial({
  turnFraction,
  active,
}: {
  readonly turnFraction: number;
  readonly active: boolean;
}) {
  const wheelVars: Record<string, string> = {
    '--ns-wheel-rot': `${(turnFraction * 360).toFixed(1)}deg`,
  };
  return (
    <svg
      className="ns-pod-dial ns-wheel"
      viewBox="0 0 44 44"
      data-empty={active ? undefined : 'true'}
      aria-hidden="true"
    >
      <g className="ns-wheel-rotor" style={wheelVars}>
        <circle className="ns-wheel-rim" cx="22" cy="22" r="18" />
        <circle className="ns-wheel-notches" cx="22" cy="22" r="15.5" />
        <circle className="ns-wheel-core" cx="22" cy="22" r="10" />
        <line className="ns-wheel-marker" x1="22" y1="6.5" x2="22" y2="12" />
      </g>
      <circle className="ns-wheel-axle" cx="22" cy="22" r="3" />
    </svg>
  );
}

/** Trip-economy ring gauge showing average scroll distance between ads. */
function AdSpacingDial({ reading }: { readonly reading: AdSpacingReading }) {
  const ringVars: Record<string, string> = { '--ns-fill': reading.fill.toFixed(4) };
  return (
    <span
      className="ns-pod-dial ns-economy"
      style={ringVars}
      data-tone={reading.tone}
      aria-hidden="true"
    >
      <span className="ns-economy-dot" />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

interface ScrollOdometerCardProps {
  readonly stats: SiteNerdStats;
  readonly unitSystem: UnitSystem;
}

/**
 * The Scroll-Odometer card: a drum odometer for the distance scrolled, a specimen stage that
 * converts it into the chosen absurd unit, the unit keys, and three small gauges.
 */
export function ScrollOdometerCard({ stats, unitSystem }: ScrollOdometerCardProps) {
  const [absurdUnit, setAbsurdUnit] = useState<AbsurdUnitId>('bananas');

  const distance = formatScrollDistance(stats.scrollPixels, unitSystem);
  const drumCells = toDrumCells(distance);
  const reading = formatAbsurdLength(stats.scrollPixels, absurdUnit);
  const { unit } = reading;
  const [absurdCount = '', ...absurdNoun] = reading.formatted.split(' ');
  const milestone = milestoneSpan(reading.count);
  const tapeProgress = Math.max(
    0,
    Math.min(1, (reading.count - milestone.floor) / (milestone.next - milestone.floor)),
  );
  const velocity = computeScrollVelocity(stats.peakScrollSpeedPxPerSec, unitSystem);
  const wheelSpins = computeWheelSpins(stats.scrollPixels);
  const adSpacing = computeAdSpacing(stats.scrollPixels, stats.adsBlocked, unitSystem);

  const rulerVars: Record<string, string> = { '--ns-progress': tapeProgress.toFixed(4) };

  return (
    <SettingCard title="Scroll-Odometer & Absurd Unit Converter" jumpId="ns-odometer">
      <div className="ns-card-body ns-odo">
        <div className="ns-odo-deck">
          {/* Drum odometer */}
          <div className="ns-bezel">
            <div className="ns-bezel-plates">
              <span>Distance scrolled</span>
              <span className="ns-bezel-raw">{`${stats.scrollPixels.toLocaleString()} px`}</span>
            </div>
            <div className="ns-odo-window">
              <strong
                className="ns-odometer-digits"
                data-compact={drumCells.length >= 8 ? 'true' : undefined}
                role="img"
                aria-label={`${distance} scrolled`}
              >
                {drumCells.map((cell) => {
                  const drumVars: Record<string, string> = { '--ns-slot': String(cell.slot) };
                  return (
                    <span
                      key={cell.slot}
                      className="ns-drum"
                      data-kind={cell.kind}
                      style={drumVars}
                    >
                      <span key={cell.text} className="ns-drum-glyph">
                        {cell.text}
                      </span>
                    </span>
                  );
                })}
              </strong>
            </div>
          </div>

          {/* Absurd scale stage */}
          <div className="ns-stage">
            <div className="ns-stage-head">
              <span key={unit.id} className="ns-specimen" aria-hidden="true">
                {unit.glyph}
              </span>
              <div className="ns-stage-copy">
                <strong className="ns-odometer-absurd">
                  <span className="ns-absurd-approx">≈ </span>
                  <span className="ns-absurd-count">{absurdCount}</span>
                  {` ${absurdNoun.join(' ')}`}
                </strong>
                <span className="ns-odometer-quip">{unit.quip}</span>
              </div>
            </div>
            <div className="ns-ruler" style={rulerVars} aria-hidden="true">
              <span className="ns-ruler-fill" />
              <span className="ns-ruler-cursor">
                <span className="ns-ruler-rider">{unit.glyph}</span>
              </span>
            </div>
            <div className="ns-ruler-scale">
              <span className="ns-ruler-end">{milestone.floor.toLocaleString()}</span>
              <span className="ns-ruler-note">{milestoneNote(reading, milestone)}</span>
              <span className="ns-ruler-end">{milestone.next.toLocaleString()}</span>
            </div>
          </div>
        </div>

        {/* Unit keys */}
        <div className="ns-unit-chips" role="group" aria-label="Absurd distance units">
          {ABSURD_UNITS.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              className="ns-unit-chip"
              aria-pressed={absurdUnit === candidate.id}
              onClick={() => setAbsurdUnit(candidate.id)}
            >
              <span aria-hidden="true">{candidate.glyph}</span>
              <span>{candidate.label}</span>
            </button>
          ))}
        </div>

        {/* Desktop trip-computer gauge pods */}
        <div className="ns-pods">
          <div className="ns-pod">
            <span className="ns-pod-label">Peak scroll speed</span>
            <SpeedGauge level={velocity.tierLevel} />
            <strong className="ns-pod-value">{velocity.formatted}</strong>
            <span className="ns-pod-note">{`Speed class: ${velocity.tier}`}</span>
          </div>
          <div className="ns-pod">
            <span className="ns-pod-label">Mouse wheel spins</span>
            <ScrollWheelDial
              turnFraction={wheelSpins.turnFraction}
              active={wheelSpins.notches > 0}
            />
            <strong className="ns-pod-value">{wheelSpins.formatted}</strong>
            <span className="ns-pod-note">{wheelSpins.note}</span>
          </div>
          <div className="ns-pod">
            <span className="ns-pod-label">Ad spacing</span>
            <AdSpacingDial reading={adSpacing} />
            <strong className="ns-pod-value">{adSpacing.formatted}</strong>
            <span className="ns-pod-note">{adSpacing.note}</span>
          </div>
        </div>
      </div>
    </SettingCard>
  );
}
