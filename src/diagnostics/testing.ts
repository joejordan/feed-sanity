// Helpers for tests. Nothing in the extension imports this file.

import type { LocatorStats, StrategyStats } from '../core/locator';
import type { Diagnostics } from './collect';
import type { DiagnosticsReportV2 } from './schema';

export const NOW = Date.UTC(2026, 10, 14, 12);

export const strategy = (changes: Partial<StrategyStats> = {}): StrategyStats => ({
  selector: '[role=article]',
  seen: '2026-11-13',
  state: 'ready',
  lookups: 30,
  found: 30,
  lastFound: NOW - 4000,
  errors: 0,
  ...changes,
});

export const locator = (name: string, changes: Partial<LocatorStats> = {}): LocatorStats => ({
  name,
  mode: 'any',
  overridden: false,
  lookups: 30,
  found: 30,
  strategies: [strategy()],
  ...changes,
});

/** Diagnostics of a page where everything works. */
export const diagnostics = (changes: Partial<Diagnostics> = {}): Diagnostics => ({
  version: '1.2.3',
  build: 'Chrome extension',
  pageType: 'newsfeed',
  badge: { count: 2, failed: false },
  features: [
    { id: 'custom_stylesheet', state: 'off', errors: 0, lastError: null },
    { id: 'post_filters', state: 'running', errors: 0, lastError: null },
  ],
  posts: {
    started: true,
    tracked: 16,
    withId: 13,
    withoutId: 2,
    identifying: 1,
    unrecognised: 0,
  },
  locators: [
    locator('feed-slot', {
      strategies: [
        strategy({ selector: '[aria-posinset]', note: 'News feed posts' }),
        strategy({ selector: '[role=feed] > [role=article]', seen: '2026-10' }),
        strategy({ selector: '[data-feed-unit]', seen: '2026', state: 'waiting', found: 0 }),
      ],
    }),
    locator('post-feedback', {
      found: 0,
      strategies: [strategy({ selector: 'form', found: 0, lastFound: null })],
    }),
  ],
  bridge: {
    state: 'connected',
    problem: null,
    readers: ['video-sources'],
    toggles: [],
    actions: [],
    mounts: [],
  },
  at: NOW,
  ...changes,
});

/** Minimal healthy `fs-diag-v2` report builder for UI and triage unit tests. */
export const diagnosticsV2 = (
  changes: Partial<DiagnosticsReportV2> = {},
  base: Diagnostics = diagnostics(),
): DiagnosticsReportV2 => ({
  schemaVersion: 2,
  capturedAtUtc: '2026-12-19T00:00:00.000Z',
  env: {
    version: base.version,
    build: base.build,
    browserFamily: 'Chromium 135',
    osFamily: 'Windows',
    viewport: { width: 1440, height: 900, dpr: 1 },
    prefersColorScheme: 'dark',
    prefersReducedMotion: false,
    trustedTypesRequired: false,
    documentReadyState: 'complete',
    conflictingExtensions: [],
  },
  site: {
    id: base.site ?? 'facebook',
    displayName: 'Facebook',
    enabled: true,
    attached: true,
    pageType: base.pageType,
  },
  config: {
    modifiedOptions: {},
    customFilters: {
      total: 0,
      runnable: 0,
      invalid: 0,
      conditionKinds: [],
      actionKinds: [],
      usesContentSignals: false,
    },
  },
  health: {
    badge: base.badge,
    features: base.features,
    bridge: { ...base.bridge, failures: { timeout: 0, detached: 0, failed: 0 } },
    domEnv: {
      pierceShadow: false,
      includeIframes: false,
      shadowRootCount: 0,
      iframeCount: 0,
      directShadowHookActive: false,
      mutationsPerSec10s: 0,
      topMutatedTag: null,
    },
    mountedStyles: [],
    htmlFlags: [],
  },
  filters: [],
  docks: [],
  locators: [],
  recentEvents: [],
  ...changes,
});
