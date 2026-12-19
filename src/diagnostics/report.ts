import type { BridgeStatus } from '../core/bridge';
import type { LocatorStats, StrategyState } from '../core/locator';
import type { Badge } from '../core/platform';
import type { Diagnostics, ItemStats } from './collect';
import { NAME } from '../../project';
import { scrubCommonPii } from '../core/pii';

/** A locator looked up this many times without finding anything is worth a look. */
export const NEVER_FOUND_AFTER = 20;

export const STRATEGY_STATES: Record<StrategyState, string> = {
  ready: 'ready',
  waiting: 'waiting for a class',
  invalid: 'invalid',
};

/** Default site-agnostic PII scrubber for diagnostics reports. */
export const scrub = scrubCommonPii;

/** True for a non-optional locator that has been looked up many times and never found anything. */
export const neverFound = (locator: LocatorStats): boolean =>
  !locator.optional && locator.lookups >= NEVER_FOUND_AFTER && locator.found === 0;

/** Formats a comma-separated list of locator names. */
export const formatLocatorNames = (locators: readonly { readonly name: string }[]): string =>
  locators.map((locator) => locator.name).join(', ');

export interface HealthAlertSummary {
  readonly critical: readonly string[];
  readonly warnings: readonly string[];
}

export interface HealthAlertInput {
  readonly features: readonly { readonly id: string; readonly state: string }[];
  readonly bridge: { readonly state: string; readonly problem: string | null };
  readonly locators: readonly {
    readonly name: string;
    readonly neverFound: boolean;
    readonly optional?: boolean;
  }[];
  readonly filters?: readonly { readonly scope: string; readonly guardTripped: boolean }[];
  readonly permissionState?: string | undefined;
  readonly conflictingExtensions?: readonly string[];
  readonly scrubMessage?: (msg: string) => string;
}

/** Shared single-source-of-truth alert classification for `HealthOverview` and Markdown export. */
export function summarizeHealthAlerts({
  features,
  bridge,
  locators,
  filters = [],
  permissionState,
  conflictingExtensions = [],
  scrubMessage = (msg) => msg,
}: HealthAlertInput): HealthAlertSummary {
  const critical: string[] = [];
  const warnings: string[] = [];

  const failed = features.filter((f) => f.state === 'failed');
  if (failed.length > 0) {
    critical.push(
      `${plural(failed.length, 'feature', 'features')} stopped with errors: ${failed.map((f) => f.id).join(', ')}`,
    );
  }
  if (bridge.state === 'unavailable') {
    critical.push(
      `Page bridge unavailable (${bridge.problem ? scrubMessage(bridge.problem) : 'page script did not answer'})`,
    );
  }
  if (permissionState === 'missing') {
    critical.push('Optional site host permission has not been granted');
  }
  const guarded = filters.filter((f) => f.guardTripped);
  if (guarded.length > 0) {
    warnings.push(
      `Runaway filter guard auto-paused: ${guarded.map((s) => s.scope).join(', ')} (ads stay blocked)`,
    );
  }
  if (conflictingExtensions.length > 0) {
    warnings.push(`Conflicting styling extension detected: ${conflictingExtensions.join(', ')}`);
  }
  const broken = locators.filter((l) => l.neverFound && !l.optional);
  if (broken.length > 0) {
    warnings.push(
      `${plural(broken.length, 'locator', 'locators')} stopped matching: ${formatLocatorNames(broken)}`,
    );
  }
  return { critical, warnings };
}

/** How long ago `time` was, as `4 s ago`, or `never` for null. */
export function ago(time: number | null, now: number): string {
  if (time === null) {
    return 'never';
  }
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 60) {
    return `${seconds} s ago`;
  }
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
}

/** What the toolbar badge shows, in words. */
export function badgeSummary({ count, failed }: Badge): string {
  if (failed) {
    return 'the failed mark (!)';
  }
  return count > 0 ? String(count) : 'nothing';
}

export const plural = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

/** The post counts in one sentence. */
export function postSummary({ tracked, withId, withoutId, identifying }: ItemStats): string {
  return `${plural(tracked, 'post', 'posts')} on the page: ${withId} with an ID, ${withoutId} without one, ${identifying} still being identified.`;
}

export const slotSummary = ({ unrecognised }: ItemStats): string =>
  `Feed slots with content not taken for posts: ${unrecognised}.`;

/** Whether the page-world bridge is connected, in words. */
export function bridgeSummary({
  state,
  problem,
  readers,
  toggles,
  actions,
  mounts,
}: BridgeStatus): string {
  switch (state) {
    case 'not-used':
      return 'not used on this site';
    case 'not started':
      return 'not started, because no feature that is on needs it';
    case 'connecting':
      return 'connecting';
    case 'connected': {
      const extras = (
        [
          [toggles, 'toggle', 'toggles'],
          [actions, 'action', 'actions'],
          [mounts, 'mount', 'mounts'],
        ] as const
      )
        .filter(([list]) => list.length > 0)
        .map(([list, one, many]) => `${plural(list.length, one, many)}: ${list.join(', ')}`);
      const readerPart =
        readers.length > 0
          ? `${plural(readers.length, 'reader', 'readers')}: ${readers.join(', ')}`
          : 'no readers';
      return `connected, with ${[readerPart, ...extras].join('; ')}`;
    }
    default:
      return `unavailable: ${problem ?? 'no reason given'}. Features that need it say so.`;
  }
}

export const NOT_STARTED =
  'Post detection has not started, because no feature that is on needs posts. Post filters start it once a keyword or a filter is set up.';

function locatorLines(
  locator: LocatorStats,
  now: number,
  scrubMessage: (message: string) => string,
): string[] {
  const flags = [
    locator.mode,
    ...(locator.overridden ? ['overridden'] : []),
    ...(neverFound(locator) ? ['never found'] : []),
  ];
  return [
    `${locator.name} (${flags.join(', ')}): ${plural(locator.lookups, 'lookup', 'lookups')}, ${locator.found} found`,
    ...locator.strategies.map((strategy) => {
      const selector = strategy.seen === null ? scrubMessage(strategy.selector) : strategy.selector;
      const errSuffix =
        strategy.errors > 0 ? ` | ${plural(strategy.errors, 'error', 'errors')}` : '';
      return `  ${selector} | seen ${strategy.seen ?? 'yours'} | ${STRATEGY_STATES[strategy.state]} | ${strategy.lookups} lookups | ${strategy.found} found | last found ${ago(strategy.lastFound, now)}${errSuffix}`;
    }),
  ];
}

/**
 * The diagnostics as text, for the user to paste into a bug report. It holds
 * nothing personal: no user ID, post text, names or page addresses. The page
 * type is left out when it may be a name, and error messages lose their
 * addresses and long numbers.
 */
export function diagnosticsReport(
  diagnostics: Diagnostics,
  scrubMessage = scrub,
  scrubPageType: (pageType: string) => string = (type) => type,
): string {
  const {
    version,
    build,
    site,
    pageType,
    badge,
    features,
    posts,
    locators,
    bridge,
    extraSections,
    at,
  } = diagnostics;
  const extraLines =
    extraSections?.flatMap((section) => [
      '',
      section.title,
      ...section.lines.map((line) => `  ${scrubMessage(line)}`),
    ]) ?? [];
  return [
    `${NAME} diagnostics`,
    `Version ${version}, ${build}`,
    ...(site ? [`Site: ${site}`] : []),
    `Page type: ${scrubPageType(pageType)}`,
    `Toolbar badge: ${badgeSummary(badge)}`,
    `Page bridge: ${bridgeSummary({ ...bridge, problem: bridge.problem && scrubMessage(bridge.problem) })}`,
    '',
    'Features',
    ...features.map(
      ({ id, state, errors, lastError }) =>
        `  ${id}: ${state}, ${plural(errors, 'error', 'errors')}${lastError === null ? '' : `. Last error: ${scrubMessage(lastError)}`}`,
    ),
    '',
    'Posts',
    ...(posts.started
      ? [`  ${postSummary(posts)}`, `  ${slotSummary(posts)}`]
      : [`  ${NOT_STARTED}`]),
    ...extraLines,
    '',
    'Locators',
    ...locators.flatMap((locator) => locatorLines(locator, at, scrubMessage)),
    '',
  ].join('\n');
}
