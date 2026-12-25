import type { ContentShieldCapability, ContentShieldState } from '../../../core/content-signals';
import type { DockDiagnosticsSnapshot } from '../../../diagnostics/schema';
import type { ItemFilterController } from '../item-filters';
import type { ScopeHideReason, ScopeLedgerView } from '../page-tally';

export type { ScopeHideReason } from '../page-tally';

export interface ScopeExtraToggleItem {
  readonly id: string;
  readonly label: string;
  readonly checked: boolean;
  readonly onToggle: () => void;
}

export interface ScopeFilterInstrumentState {
  /** Unified controller ledger (O(1) totalCount & bucketCounts including aux channels). */
  readonly ledger?: ScopeLedgerView;
  /** Optional explicit hidden-reason map (used by standalone callers/tests without a `ledger`). */
  readonly hiddenReasons?: ReadonlyMap<string | HTMLElement, ScopeHideReason>;
  /** Optional count of auxiliary hidden items added when not using `ledger.setAuxCount`. */
  readonly extraAdCount?: number;
  readonly hasHideRule: boolean;
  readonly revealAllActive: boolean;
  /** True when `revealAllActive` was tripped automatically by `runawayGuard` to stop fetch loops. */
  readonly guardTripped?: boolean;
  readonly matchPrimary?: boolean;
  readonly shields?: ContentShieldState;
  readonly extraToggles?: readonly ScopeExtraToggleItem[];
}

export interface ScopeFilterInstrumentHandlers {
  readonly toggleReveal?: () => void;
  readonly patchShields?: (patch: (current: ContentShieldState) => ContentShieldState) => void;
  readonly onPopoverClose?: () => void;
}

interface ScopeFilterInstrumentBaseConfig {
  /** Prefix for `OWN_ATTR` tags (e.g. `'ts-reply'` -> `ts-reply-bar`, `ts-reply-dock`, `ts-reply-popover`). */
  readonly tagPrefix: string;
  /** Unique DOM `id` for the shared popover (`aria-controls` target). */
  readonly popoverId: string;
  /** Singular item noun (e.g. `'reply'`, `'post'`, `'video'`). */
  readonly nounSingular: string;
  /** Plural item noun (e.g. `'replies'`, `'posts'`, `'videos'`). */
  readonly nounPlural: string;
  /** Human-readable scope title prefix (e.g. `'Reply'`, `'Feed'`). */
  readonly scopeTitle: string;
  /** Primary scope display name for `matchPrimary` note (e.g. `'Feed Posts'`). */
  readonly primaryScopeLabel?: string;
  /** Optional subset of Content Shield controls shown in the popover (defaults to all 6). */
  readonly shieldCapabilities?: readonly ContentShieldCapability[];
  /** Optional selector for bottom-right host chrome (buttons, FABs, drawers, input bars) that the floating dock should clear. */
  readonly dockObstacleSelector?: string;
  /** Optional attribute names toggled in-place on `dockObstacleSelector` matches (e.g. `['active']` for `ytd-miniplayer[active]`). */
  readonly dockObstacleAttributes?: readonly string[];
  /** Optional Shadow-piercing query for `dockObstacleSelector` (e.g. `env.queryAll`). */
  readonly queryObstacles?: (selector: string) => readonly Element[];
  /** Optional DOM watcher hook for `dockObstacleSelector` additions/removals/attribute toggles (reuses `PageWatcher`). */
  readonly watchObstacles?: (
    selector: string,
    onChange: () => void,
    attributes?: readonly string[],
  ) => () => void;
}

export type ScopeFilterInstrumentConfig =
  | (ScopeFilterInstrumentBaseConfig & {
      readonly mode: 'floating';
    })
  | (ScopeFilterInstrumentBaseConfig & {
      readonly mode: 'bar-and-dock';
      /** Inserts `bar` into the host DOM and returns `true` if mounted. */
      readonly mountInline: (bar: HTMLDivElement) => boolean;
    });

export interface ScopeFilterInstrumentController {
  /** Primary mounted element (the inline bar in `'bar-and-dock'` mode, or the floating dock in `'floating'` mode). */
  readonly root: HTMLDivElement;
  readonly dock: HTMLDivElement;
  readonly update: (state: ScopeFilterInstrumentState) => void;
  readonly isPopoverOpen?: () => boolean;
  /** Pull-based dock geometry & obstacle placement trace for Diagnostics (`detailed=false` uses cached placement without DOM reads). */
  readonly diagnostics?: (detailed?: boolean) => DockDiagnosticsSnapshot;
  readonly dispose: () => void;
}

export interface ScopeFilterHostExtraState {
  readonly matchPrimary?: boolean;
  readonly shields?: ContentShieldState;
  readonly extraToggles?: readonly ScopeExtraToggleItem[];
}

export interface ScopeFilterHost {
  readonly flush: () => void;
  readonly scheduleFlush: () => void;
  /** Queues a microtask flush only when ledger/pause/active state changed or the instrument detached. */
  readonly scheduleIfChanged: () => void;
  readonly remove: () => void;
  readonly isConnected: () => boolean;
}

export type ScopeFilterHostController = Pick<
  ItemFilterController,
  'ledger' | 'hasActiveRules' | 'isPaused' | 'setPaused' | 'togglePaused'
> & {
  readonly hasItems?: ItemFilterController['hasItems'];
  readonly isGuardTripped?: ItemFilterController['isGuardTripped'];
  readonly onFlush?: ItemFilterController['onFlush'];
};
