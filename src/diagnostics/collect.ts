import type { FeatureRunner, FeatureStatus } from '../core/app';
import type { BridgeStatus } from '../core/bridge';
import type { LocatorStats } from '../core/locator';
import type { Badge } from '../core/platform';
import type { DiagnosticSection } from '../core/site';
import type { BridgeFailureCounts } from './schema';
import { version as PACKAGE_VERSION } from '../../package.json';

/** Site-agnostic feed/item stream tracking counts (structurally identical to `PostStats`). */
export interface ItemStats {
  readonly started: boolean;
  readonly tracked: number;
  readonly withId: number;
  readonly withoutId: number;
  readonly identifying: number;
  readonly unrecognised: number;
}

/** Everything the Diagnostics section shows, read at one moment. */
export interface Diagnostics {
  readonly version: string;
  /** Which build this is, such as `Chrome extension`. */
  readonly build: string;
  /** Optional site identifier. */
  readonly site?: string;
  /** Current site page type (scrubbed before export when it may hold a profile name). */
  readonly pageType: string;
  readonly badge: Badge;
  readonly features: readonly FeatureStatus[];
  readonly posts: ItemStats;
  readonly locators: readonly LocatorStats[];
  /** Whether the page-world bridge is connected. */
  readonly bridge: BridgeStatus;
  /** Optional additional site-contributed diagnostic sections. */
  readonly extraSections?: readonly DiagnosticSection[];
  /** When it was read, in milliseconds since 1970. */
  readonly at: number;
}

function readBridgeStatus(bridge?: {
  readonly status: () => BridgeStatus;
  readonly failures?: () => BridgeFailureCounts;
}): BridgeStatus {
  if (!bridge) {
    return NOT_USED_BRIDGE;
  }
  const status = bridge.status();
  const failures = bridge.failures?.();
  return failures ? { ...status, failures } : status;
}

export const NOT_USED_BRIDGE: BridgeStatus = {
  state: 'not-used',
  problem: null,
  readers: [],
  toggles: [],
  actions: [],
  mounts: [],
};

export interface SiteDiagnosticsCollectorConfig {
  readonly site: string;
  readonly build: string;
  readonly pageType: () => string;
  readonly runner: Pick<FeatureRunner<unknown>, 'badge' | 'statuses'>;
  readonly items: { readonly stats: () => ItemStats };
  readonly locators: { readonly stats: () => LocatorStats[] };
  readonly bridge?: {
    readonly status: () => BridgeStatus;
    readonly failures?: () => BridgeFailureCounts;
  };
  readonly extraSections?: () => readonly DiagnosticSection[];
}

/** Creates a reusable `Diagnostics` snapshot collector for any `SiteAdapter`. */
export function createSiteDiagnosticsCollector({
  site,
  build,
  pageType,
  runner,
  items,
  locators,
  bridge,
  extraSections,
}: SiteDiagnosticsCollectorConfig): () => Diagnostics {
  return () => {
    const sections = extraSections?.();
    return {
      version: PACKAGE_VERSION,
      build,
      site,
      pageType: pageType(),
      badge: runner.badge(),
      features: runner.statuses(),
      posts: items.stats(),
      locators: locators.stats(),
      bridge: readBridgeStatus(bridge),
      ...(sections && sections.length > 0 ? { extraSections: sections } : {}),
      at: Date.now(),
    };
  };
}
