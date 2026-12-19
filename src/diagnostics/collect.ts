import type { FeatureRunner, FeatureStatus } from '../core/app';
import type { BridgeStatus } from '../core/bridge';
import type { LocatorStats } from '../core/locator';
import type { Badge } from '../core/platform';
import type { DiagnosticSection } from '../core/site';
import type { PageStats } from '../facebook/feature';
import type { PostStats } from '../facebook/posts';
import type { BridgeFailureCounts } from './schema';
import { version as PACKAGE_VERSION } from '../../package.json';
import { mayBeName, pageContext } from '../facebook/page';

/** Facebook page type as a report gives it: `other` for a type that may be a name. */
export const reportedPageType = (type: string): string => (mayBeName(type) ? 'other' : type);

/** Everything the Diagnostics section shows, read at one moment. */
export interface Diagnostics {
  readonly version: string;
  /** Which build this is, such as `Chrome extension`. */
  readonly build: string;
  /** Optional site identifier (defaults to Facebook when omitted). */
  readonly site?: string;
  /** The page type from `pageContext`. On some pages it is a profile's name. */
  readonly pageType: string;
  readonly badge: Badge;
  readonly features: readonly FeatureStatus[];
  readonly posts: PostStats;
  readonly locators: readonly LocatorStats[];
  /** Whether the page-world bridge is connected. */
  readonly bridge: BridgeStatus;
  /** Optional additional site-contributed diagnostic sections. */
  readonly extraSections?: readonly DiagnosticSection[];
  /** When it was read, in milliseconds since 1970. */
  readonly at: number;
}

/** Where the diagnostics come from. */
export interface DiagnosticsSource {
  readonly version: string;
  readonly build: string;
  readonly page: PageStats;
  readonly runner: Pick<FeatureRunner<unknown>, 'badge' | 'statuses'>;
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

/** Reads the diagnostics for the current page. */
export function collectDiagnostics({
  version,
  build,
  page,
  runner,
}: DiagnosticsSource): Diagnostics {
  return {
    version,
    build,
    site: 'facebook',
    pageType: pageContext().type,
    badge: runner.badge(),
    features: runner.statuses(),
    posts: page.posts.stats(),
    locators: page.locators.stats(),
    bridge: readBridgeStatus(page.bridge),
    at: Date.now(),
  };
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
  readonly items: { readonly stats: () => PostStats };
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
