// The calendar and the clock, as far as a backdrop cares about them. Everything comes
// from the viewer's own clock: no location, network, or extra permission is involved.

import { dayPhaseAt } from './celestial';
import { lerp } from './digital-rain/math';

const DECEMBER = 11;
const CHRISTMAS_EVE = 24;
const CHRISTMAS_DAY = 25;

/** Seconds between sleigh sightings on an ordinary night, and on the night itself. */
export const SLEIGH_GAP_ORDINARY = 300;
export const SLEIGH_GAP_CHRISTMAS_EVE = 45;
const SLEIGH_GAP_DECEMBER_START = 210;
const SLEIGH_GAP_DECEMBER_END = 90;
const SLEIGH_GAP_CHRISTMAS_DAY = 75;

/**
 * Average seconds between sleigh sightings on `date`. Most of the year one crosses
 * the sky every five minutes. Through December they come more often as the 25th
 * gets closer, and on Christmas Eve there is hardly a minute without one.
 */
export function sleighGapSeconds(date: Date): number {
  if (date.getMonth() !== DECEMBER) {
    return SLEIGH_GAP_ORDINARY;
  }
  const day = date.getDate();
  if (day === CHRISTMAS_EVE) {
    return SLEIGH_GAP_CHRISTMAS_EVE;
  }
  if (day === CHRISTMAS_DAY) {
    return SLEIGH_GAP_CHRISTMAS_DAY;
  }
  if (day > CHRISTMAS_DAY) {
    return SLEIGH_GAP_ORDINARY;
  }
  const nearness = (day - 1) / (CHRISTMAS_EVE - 2);
  return Math.round(lerp(SLEIGH_GAP_DECEMBER_START, SLEIGH_GAP_DECEMBER_END, nearness));
}

/** Share of a street's lamps that are out in the early evening, and in the small hours. */
export const LAMPS_OUT_EVENING = 0.1;
export const LAMPS_OUT_SMALL_HOURS = 0.6;

/** Hour of the day against the share of lamps that are out by then. */
const LAMPS_OUT_BY_HOUR: ReadonlyArray<readonly [number, number]> = [
  [0, 0.45],
  [1.5, LAMPS_OUT_SMALL_HOURS],
  [5, LAMPS_OUT_SMALL_HOURS],
  [7.5, 0.3],
  [16, 0.22],
  [18, LAMPS_OUT_EVENING],
  [21.5, 0.14],
  [24, 0.45],
];

/**
 * Share of a street's lived-in windows that are dark at `date`'s time of day. Nearly
 * every lamp is on through the evening, people go to bed from about ten, and by the
 * small hours more than half of them are out.
 */
export function lampsOutShare(date: Date): number {
  const hour = dayPhaseAt(date) * 24;
  for (let i = 1; i < LAMPS_OUT_BY_HOUR.length; i++) {
    const from = LAMPS_OUT_BY_HOUR[i - 1];
    const to = LAMPS_OUT_BY_HOUR[i];
    if (from && to && hour <= to[0]) {
      return lerp(from[1], to[1], (hour - from[0]) / (to[0] - from[0]));
    }
  }
  return LAMPS_OUT_SMALL_HOURS;
}
