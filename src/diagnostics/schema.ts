// Versioned, strictly PII-scrubbed diagnostic schema (`fs-diag-v2`) shared by
// the live Diagnostics panel, Markdown/JSON bug-report exporter, Element Forensic
// Picker (Phase 2), and local triage CLI (`scripts/diag-inspect.mjs`, Phase 3).

import type { DiagnosticEventKind } from '../core/log';

export const DIAG_SCHEMA_VERSION = 2 as const;

/** Fixed static allowlist of generic ad-disclosure labels shared by Element Forensics and Triage. */
export const DOM_AD_DISCLOSURE_KEYWORDS: ReadonlySet<string> = new Set([
  'ad',
  'ads',
  'advertisement',
  'sponsored',
  'sponsored-content',
  'promoted',
  'paid partnership',
  'boosted',
  'why this ad',
]);

export interface CompactRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Rounds a DOMRect into a compact, JSON-friendly viewport box. */
export function toCompactRect(rect: DOMRectReadOnly): CompactRect {
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    w: Math.round(rect.width),
    h: Math.round(rect.height),
  };
}

/** Normalizes a site ID to safe filename/identifier characters. */
export function sanitizeSiteId(siteId: string): string {
  return siteId.replaceAll(/[^a-z0-9_-]/gi, '') || 'site';
}

/** Formats a short human/Markdown label for a sanitized forensic node. */
export function formatSanitizedNodeLabel(node: SanitizedNode): string {
  return [
    node.tag,
    node.testId ? `[data-testid="${node.testId}"]` : '',
    node.role ? `[role="${node.role}"]` : '',
  ]
    .filter(Boolean)
    .join('');
}

export interface DiagnosticEvent {
  /** Negative seconds relative to capture time (0 = just happened). */
  readonly offsetSec: number;
  readonly kind: DiagnosticEventKind;
  readonly scope: string;
  readonly message: string;
}

export interface BridgeFailureCounts {
  readonly timeout: number;
  readonly detached: number;
  readonly failed: number;
}

export interface DomEnvDiagnosticsSnapshot {
  readonly pierceShadow: boolean;
  readonly includeIframes: boolean;
  readonly shadowRootCount: number;
  readonly iframeCount: number;
  readonly directShadowHookActive: boolean;
  readonly mutationsPerSec10s: number;
  readonly topMutatedTag: string | null;
}

export interface FilterScopeDiagnostics {
  readonly scope: string;
  readonly active: boolean;
  readonly paused: boolean;
  readonly guardTripped: boolean;
  readonly guardBurst?: {
    readonly hidden: number;
    readonly visible: number;
    readonly windowMs: number;
  };
  readonly itemStats?: {
    readonly started: boolean;
    readonly tracked: number;
    readonly withId: number;
    readonly withoutId: number;
    readonly identifying: number;
    readonly unrecognised: number;
  };
  readonly ledger: {
    readonly total: number;
    readonly items: number;
    readonly aux: number;
    readonly shields: number;
    readonly buckets: Readonly<Record<string, number>>;
  };
}

export interface ThemingAuditDiagnostics {
  readonly score: number;
  readonly totalChecked: number;
  readonly summary: {
    readonly contrast: number;
    readonly polarityLeak: number;
    readonly layoutShift: number;
    readonly headerOcclusion: number;
  };
  readonly topViolations: readonly {
    readonly kind: string;
    readonly selector: string;
    readonly detail: string;
  }[];
}

export interface ThemingDiagnosticsSnapshot {
  readonly mode: 'site-default' | 'preset' | 'live' | 'custom' | 'v2';
  readonly themeId: string | null;
  readonly palette: {
    readonly colorScheme: 'dark' | 'light';
    readonly background: string;
    readonly surface: string;
    readonly surfaceAlt: string;
    readonly text: string;
    readonly accent: string;
  } | null;
  readonly hostScheme: {
    readonly detected: 'dark' | 'light' | 'unknown';
    readonly confirmed: boolean;
    readonly source: string;
  };
  readonly effectsMode: 'full' | 'calm' | 'off';
  readonly backdrop: {
    readonly key: string | null;
    readonly surfaceFinish: string | null;
    readonly connected: boolean;
    readonly renderer: 'webgl2' | 'canvas2d' | 'css' | 'none';
    readonly glslErrorCount: number;
    readonly lastGlslError: string | null;
  };
  readonly cssom: {
    readonly readableSheets: number;
    readonly crossOriginSkippedSheets: number;
    readonly adaptiveRulesGenerated: number;
    readonly ruleCapHit: boolean;
  };
  readonly healer: {
    readonly active: boolean;
    readonly deferred: boolean;
    readonly healedElements: number;
    readonly pendingQueue: number;
    readonly dynamicRings: number;
  };
  readonly customCssBytes: number;
  readonly hasExternalCssUrl: boolean;
  readonly audit?: ThemingAuditDiagnostics;
}

export type DockObstacleVerdict =
  | 'accepted'
  | 'rejected:full-height-sidebar'
  | 'rejected:portal'
  | 'rejected:non-interactive'
  | 'own';

export interface DockDiagnosticsSnapshot {
  readonly tagPrefix: string;
  readonly visible: boolean;
  readonly mounted?: boolean;
  readonly placement: {
    readonly right: number;
    readonly bottom: number;
    readonly dockHeight: number;
  };
  readonly initialPlacement?: { readonly right: number; readonly bottom: number };
  readonly appliedPlacement?: { readonly right: number; readonly bottom: number } | null;
  readonly repositionCount?: number;
  readonly resolveSteps: number;
  readonly hitMaxSteps: boolean;
  readonly matchedObstacles: readonly { readonly desc: string; readonly rect: CompactRect }[];
  readonly cornerStackHits: readonly {
    readonly desc: string;
    readonly rect: CompactRect;
    readonly verdict: DockObstacleVerdict;
    readonly position: string;
    readonly zIndex: string;
    readonly overflowY: string;
  }[];
}

export interface NetworkTapDiagnosticsSnapshot {
  readonly active: boolean;
  readonly totalMatched: number;
  readonly totalTransformed: number;
  readonly totalObserved?: number;
  readonly totalErrors: number;
  readonly rules: readonly {
    readonly id: string;
    readonly kind?: 'transform' | 'observe';
    readonly matched: number;
    readonly transformed: number;
    readonly observed?: number;
    readonly errors: number;
  }[];
  readonly lastError?: {
    readonly ruleId: string;
    readonly phase: string;
    readonly message: string;
  };
}

export interface SanitizedNode {
  readonly tag: string;
  readonly shadowBoundary?: 'open' | 'iframe';
  readonly parentIdx?: number;
  readonly role?: string;
  readonly testId?: string;
  readonly pagelet?: string;
  readonly dataIndex?: string;
  readonly dataType?: string;
  readonly fsAttrs?: Readonly<Record<string, string>>;
  readonly ariaStates?: Readonly<Record<string, string>>;
  readonly safeAriaLabel?: string;
  readonly safeTitle?: string;
  readonly adAttrNames?: readonly string[];
  readonly inlineCssVarNames?: readonly string[];
  readonly safeClasses?: readonly string[];
  readonly textSummary?: string;
  readonly rect?: CompactRect;
}

export interface ElementForensicCard {
  readonly pickedAtViewport: { readonly x: number; readonly y: number };
  readonly target: SanitizedNode;
  readonly ancestors: readonly SanitizedNode[];
  readonly localSubtree: readonly SanitizedNode[];
  readonly styles: {
    readonly rect: CompactRect;
    readonly display: string;
    readonly visibility: string;
    readonly opacity: string;
    readonly position: string;
    readonly zIndex: string;
    readonly overflow: string;
    readonly backdropFilter: string;
    readonly transform: string;
    readonly isolation: string;
    readonly pointerEvents: string;
    readonly color: string;
    readonly backgroundColor: string;
    readonly borderColor?: string;
    readonly backgroundImage?: string;
    readonly parentBackgroundColor: string | null;
    readonly bgDeltaL: number | null;
    readonly textContrastRatio: number | null;
    readonly boxShadow: string;
    readonly cssVars: Readonly<Record<string, string>>;
  };
  readonly winningRules: readonly {
    readonly property:
      | 'background-color'
      | 'background-image'
      | 'border-color'
      | 'color'
      | 'box-shadow'
      | 'backdrop-filter'
      | 'display'
      | 'height';
    readonly source: string;
    readonly layer: string | null;
    readonly selector: string;
    readonly value: string;
    readonly important: boolean;
  }[];
  readonly matchingLocators: readonly string[];
  readonly matchedSurfaceSlots?: readonly string[];
  readonly ancestorSurfaceSlots?: readonly string[];
  readonly trackedItemVerdict?: {
    readonly scope: string;
    readonly flags: Readonly<Record<string, boolean>>;
    readonly hideReason: string | null;
    readonly matchedCustomRuleCount: number;
    readonly hasHiddenAttr: string | null;
  };
  readonly pageWorldTrace?: {
    readonly componentChain: readonly { readonly depth: number; readonly name: string }[];
    readonly adSchemaKeysPresent: readonly string[];
  };
}

export interface DiagnosticsEnvInfo {
  readonly siteEnabled?: boolean;
  readonly permissionState?: 'required' | 'granted' | 'missing' | 'unknown';
  readonly registeredScripts?: readonly string[];
}

export type ModifiedOptionDiagnosticValue =
  | boolean
  | number
  | string
  | { readonly redactedChars: number; readonly lines?: number };

export interface DiagnosticsReportV2 {
  readonly schemaVersion: typeof DIAG_SCHEMA_VERSION;
  readonly capturedAtUtc: string;
  readonly env: {
    readonly version: string;
    readonly build: string;
    readonly browserFamily: string;
    readonly osFamily: string;
    readonly viewport: { readonly width: number; readonly height: number; readonly dpr: number };
    readonly prefersColorScheme: 'dark' | 'light' | 'no-preference';
    readonly prefersReducedMotion: boolean;
    readonly trustedTypesRequired: boolean;
    readonly documentReadyState: DocumentReadyState;
    readonly conflictingExtensions: readonly ('dark-reader' | 'stylus-or-userstyle')[];
  };
  readonly site: {
    readonly id: string;
    readonly displayName: string;
    readonly enabled: boolean;
    readonly attached: boolean;
    readonly pageType: string;
    readonly permissionState?: 'required' | 'granted' | 'missing' | 'unknown';
    readonly registeredScripts?: readonly string[];
  };
  readonly config: {
    readonly modifiedOptions: Readonly<Record<string, ModifiedOptionDiagnosticValue>>;
    readonly customFilters: {
      readonly total: number;
      readonly runnable: number;
      readonly invalid: number;
      readonly conditionKinds: readonly string[];
      readonly actionKinds: readonly string[];
      readonly usesContentSignals: boolean;
    };
  };
  readonly health: {
    readonly badge: { readonly count: number; readonly failed: boolean; readonly paused?: boolean };
    readonly features: readonly {
      readonly id: string;
      readonly state: 'off' | 'running' | 'failed';
      readonly errors: number;
      readonly lastError: string | null;
    }[];
    readonly bridge: {
      readonly state: 'not-used' | 'not started' | 'connecting' | 'connected' | 'unavailable';
      readonly problem: string | null;
      readonly readers: readonly string[];
      readonly toggles: readonly string[];
      readonly actions: readonly string[];
      readonly mounts: readonly string[];
      readonly failures: BridgeFailureCounts;
    };
    readonly domEnv: DomEnvDiagnosticsSnapshot;
    readonly mountedStyles: readonly string[];
    readonly htmlFlags: readonly string[];
    readonly boot?: {
      readonly initialReadyState: DocumentReadyState;
      readonly featuresStartedMs: number | null;
      readonly earlyThemeCacheHit: boolean;
    };
  };
  readonly filters: readonly FilterScopeDiagnostics[];
  readonly theming?: ThemingDiagnosticsSnapshot;
  readonly docks: readonly DockDiagnosticsSnapshot[];
  readonly networkTap?: NetworkTapDiagnosticsSnapshot;
  readonly locators: readonly {
    readonly name: string;
    readonly mode: 'any' | 'first';
    readonly optional: boolean;
    readonly overridden: boolean;
    readonly neverFound: boolean;
    readonly lookups: number;
    readonly found: number;
    readonly strategies: readonly {
      readonly selector: string;
      readonly seen: string | null;
      readonly state: 'ready' | 'waiting' | 'invalid';
      readonly lookups: number;
      readonly found: number;
      readonly errors: number;
      readonly lastFoundAgoSec: number | null;
    }[];
  }[];
  readonly extraSections?: readonly { readonly title: string; readonly lines: readonly string[] }[];
  readonly recentEvents: readonly DiagnosticEvent[];
  readonly inspectedElement?: ElementForensicCard;
}
