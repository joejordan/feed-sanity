// Universal site-agnostic scope filter instrument barrel:
// - `scope-filter/types.ts`: public & host adapter interfaces
// - `scope-filter/styles.ts`: injected stylesheet & per-Document ref-counted ownership
// - `scope-filter/dom-controls.ts`: pure DOM/SVG widget factories & bucket summarizers
// - `scope-filter/instrument.ts`: inline bar, floating dock, popover, and WAAPI FLIP morphing
// - `scope-filter/host.ts`: `createScopeFilterHost` & `createRouteThreadBarHost`

export type { ScopeFilterObstacleEnv } from './scope-filter/host';
export type {
  ScopeExtraToggleItem,
  ScopeFilterHost,
  ScopeFilterHostController,
  ScopeFilterHostExtraState,
  ScopeFilterInstrumentConfig,
  ScopeFilterInstrumentController,
  ScopeFilterInstrumentHandlers,
  ScopeFilterInstrumentState,
  ScopeHideReason,
} from './scope-filter/types';
export { createRouteThreadBarHost, createScopeFilterHost } from './scope-filter/host';
export { mountScopeFilterInstrument } from './scope-filter/instrument';
export { computeDockPlacement } from './scope-filter/placement';
export { SCOPE_FILTER_BAR_STYLE_ID } from './scope-filter/styles';
