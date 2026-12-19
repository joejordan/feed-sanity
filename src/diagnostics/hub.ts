// Per-runtime diagnostics registry bound to `SavedData` (zero `window.*`
// globals). Filter controllers, floating docks, network taps, and item trackers
// register lightweight pull-based readers here so `fs-diag-v2` and the Element
// Forensic Picker work across all 8 sites with zero per-site boilerplate.

import type { DomEnvironment } from '../core/dom-env';
import type { LocatorStats } from '../core/locator';
import type { Options } from '../core/options';
import type { FeatureData, SavedData } from '../core/saved';
import type { SiteThemeMapping } from '../core/theming';
import type { ThemeController } from '../core/theming/controller';
import type { Diagnostics } from './collect';
import type {
  DiagnosticsEnvInfo,
  DiagnosticsReportV2,
  DockDiagnosticsSnapshot,
  ElementForensicCard,
  FilterScopeDiagnostics,
  NetworkTapDiagnosticsSnapshot,
} from './schema';
import { resolveDataOwner } from '../core/saved';

export interface CollectDiagnosticsV2Options {
  readonly base?: Diagnostics;
  readonly includeAudit?: boolean;
  readonly detailedDocks?: boolean;
  readonly envInfo?: DiagnosticsEnvInfo;
  readonly inspectedElement?: ElementForensicCard;
}

export interface RuntimeDiagnosticsContext {
  readonly siteId: string;
  readonly displayName: string;
  readonly isSiteEnabled: () => boolean;
  readonly options: Options;
  readonly data: SavedData;
  readonly env: DomEnvironment;
  readonly theme?: ThemeController;
  readonly themeMapping?: SiteThemeMapping;
  readonly scrubPii: (message: string) => string;
  readonly loadEnvInfo?: () => Promise<DiagnosticsEnvInfo>;
}

export type TrackedItemVerdict = NonNullable<ElementForensicCard['trackedItemVerdict']>;

export type TrackedItemInspector = (element: Element) => TrackedItemVerdict | null;

export type PageWorldElementProbe = (element: Element, signal?: AbortSignal) => Promise<unknown>;

export type PinpointElementFn = (signal: AbortSignal) => Promise<ElementForensicCard | null>;

export type PinpointElementFactory = (
  getLocators: () => readonly LocatorStats[],
  scrubMessage?: (message: string) => string,
) => PinpointElementFn;

export type BootDiagnosticsInfo = NonNullable<DiagnosticsReportV2['health']['boot']>;

export interface DiagnosticsHub {
  setRuntimeContext: (ctx: RuntimeDiagnosticsContext) => void;
  getRuntimeContext: () => RuntimeDiagnosticsContext | undefined;
  setBootInfo: (boot: BootDiagnosticsInfo) => void;
  getBootInfo: () => BootDiagnosticsInfo | undefined;
  setPinpointFactory: (factory: PinpointElementFactory) => void;
  createPinpointElement: (
    getLocators: () => readonly LocatorStats[],
    scrubMessage?: (message: string) => string,
  ) => PinpointElementFn | undefined;
  setV2Collector: (
    collector: (options?: CollectDiagnosticsV2Options) => DiagnosticsReportV2,
  ) => void;
  collectV2: (options?: CollectDiagnosticsV2Options) => DiagnosticsReportV2 | null;
  registerFilterScope: (scopeId: string, read: () => FilterScopeDiagnostics) => () => void;
  registerDock: (
    tagPrefix: string,
    read: (detailed?: boolean) => DockDiagnosticsSnapshot | null,
  ) => () => void;
  registerNetworkTap: (read: () => NetworkTapDiagnosticsSnapshot | null) => () => void;
  registerItemInspector: (scopeId: string, inspect: TrackedItemInspector) => () => void;
  registerElementProbe: (probe: PageWorldElementProbe) => () => void;
  collectFilters: () => FilterScopeDiagnostics[];
  collectDocks: (detailed?: boolean) => DockDiagnosticsSnapshot[];
  collectNetworkTap: () => NetworkTapDiagnosticsSnapshot | undefined;
  inspectElementItem: (element: Element) => TrackedItemVerdict | undefined;
  inspectPageWorldElement: (element: Element, signal?: AbortSignal) => Promise<unknown>;
  hasGuardTripped: () => boolean;
  clear: () => void;
}

const hubsByData = new WeakMap<object, DiagnosticsHub>();
const hubsByDoc = new WeakMap<Document, DiagnosticsHub>();

function registerIn<V>(map: Map<string, V>, key: string, value: V): () => void {
  map.set(key, value);
  return () => {
    if (map.get(key) === value) {
      map.delete(key);
    }
  };
}

export function createDiagnosticsHub(): DiagnosticsHub {
  const filterScopes = new Map<string, () => FilterScopeDiagnostics>();
  const docks = new Map<string, (detailed?: boolean) => DockDiagnosticsSnapshot | null>();
  const itemInspectors = new Map<string, TrackedItemInspector>();
  let readNetworkTap: (() => NetworkTapDiagnosticsSnapshot | null) | undefined;
  let elementProbe: PageWorldElementProbe | undefined;
  let runtimeContext: RuntimeDiagnosticsContext | undefined;
  let bootInfo: BootDiagnosticsInfo | undefined;
  let pinpointFactory: PinpointElementFactory | undefined;
  let v2Collector: ((options?: CollectDiagnosticsV2Options) => DiagnosticsReportV2) | undefined;

  return {
    setRuntimeContext(ctx) {
      runtimeContext = ctx;
    },
    getRuntimeContext() {
      return runtimeContext;
    },
    setBootInfo(boot) {
      bootInfo = boot;
    },
    getBootInfo() {
      return bootInfo;
    },
    setPinpointFactory(factory) {
      pinpointFactory = factory;
    },
    createPinpointElement(getLocators, scrubMessage) {
      return pinpointFactory?.(getLocators, scrubMessage);
    },
    setV2Collector(collector) {
      v2Collector = collector;
    },
    collectV2(options) {
      return v2Collector ? v2Collector(options) : null;
    },
    registerFilterScope: (scopeId, read) => registerIn(filterScopes, scopeId, read),
    registerDock: (tagPrefix, read) => registerIn(docks, tagPrefix, read),
    registerNetworkTap(read) {
      readNetworkTap = read;
      return () => {
        if (readNetworkTap === read) {
          readNetworkTap = undefined;
        }
      };
    },
    registerItemInspector: (scopeId, inspect) => registerIn(itemInspectors, scopeId, inspect),
    registerElementProbe(probe) {
      elementProbe = probe;
      return () => {
        if (elementProbe === probe) {
          elementProbe = undefined;
        }
      };
    },
    collectFilters() {
      const out: FilterScopeDiagnostics[] = [];
      for (const read of filterScopes.values()) {
        try {
          out.push(read());
        } catch {
          // Never let one failing reader break diagnostics collection.
        }
      }
      return out;
    },
    collectDocks(detailed = false) {
      const out: DockDiagnosticsSnapshot[] = [];
      for (const read of docks.values()) {
        try {
          const snap = read(detailed);
          if (snap) {
            out.push(snap);
          }
        } catch {
          // Ignore individual dock collection errors.
        }
      }
      return out;
    },
    collectNetworkTap() {
      if (!readNetworkTap) {
        return;
      }
      try {
        return readNetworkTap() ?? undefined;
      } catch {
        // Ignore network-tap reader failures during diagnostics collection.
      }
    },
    inspectElementItem(element) {
      for (const inspect of itemInspectors.values()) {
        try {
          const verdict = inspect(element);
          if (verdict) {
            return verdict;
          }
        } catch {
          // Ignore individual inspector errors.
        }
      }
    },
    async inspectPageWorldElement(element, signal) {
      if (!elementProbe) {
        return;
      }
      try {
        return await elementProbe(element, signal);
      } catch {
        // Ignore bridge/probe failures during element forensics.
      }
    },
    hasGuardTripped() {
      for (const read of filterScopes.values()) {
        try {
          if (read().guardTripped) {
            return true;
          }
        } catch {
          // Ignore errors.
        }
      }
      return false;
    },
    clear() {
      filterScopes.clear();
      docks.clear();
      itemInspectors.clear();
      readNetworkTap = undefined;
      elementProbe = undefined;
      runtimeContext = undefined;
      bootInfo = undefined;
      pinpointFactory = undefined;
      v2Collector = undefined;
    },
  };
}

/** Binds a `DiagnosticsHub` to a site's `SavedData` (and optionally its host `Document`). */
export function registerDiagnosticsHub(
  data: FeatureData,
  hub: DiagnosticsHub,
  doc?: Document,
): () => void {
  const owner = resolveDataOwner(data);
  hubsByData.set(owner, hub);
  if (doc) {
    hubsByDoc.set(doc, hub);
  }
  return () => {
    if (hubsByData.get(owner) === hub) {
      hubsByData.delete(owner);
    }
    if (doc && hubsByDoc.get(doc) === hub) {
      hubsByDoc.delete(doc);
    }
    hub.clear();
  };
}

/** Returns the `DiagnosticsHub` associated with `data`, if one was registered by `startSite`. */
export function getDiagnosticsHub(data: FeatureData): DiagnosticsHub | undefined {
  return hubsByData.get(resolveDataOwner(data));
}

/** Returns the `DiagnosticsHub` associated with a host `Document` (falling back to same-origin parent doc for iframes). */
export function getDiagnosticsHubForDoc(doc: Document): DiagnosticsHub | undefined {
  const direct = hubsByDoc.get(doc);
  if (direct) {
    return direct;
  }
  try {
    const parentDoc = doc.defaultView?.parent?.document;
    if (parentDoc && parentDoc !== doc) {
      return hubsByDoc.get(parentDoc);
    }
  } catch {
    // Cross-origin parent access throws SecurityError; ignore.
  }
  return undefined;
}
