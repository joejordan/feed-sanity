// Universal site-agnostic scope filter instrument:
// - `'bar-and-dock'` mode: expanded inline toolbar above a reply/comment/chat
//   list (`.fs-rf-bar`) that morphs via GPU-composited WAAPI FLIP animation into
//   a compact lower-right floating dock (`.fs-rf-dock`) on scroll.
// - `'floating'` mode: compact lower-right floating dock only (for main feeds),
//   keeping timelines clutter-free while providing accurate cumulative tallies,
//   explicit breakdown chips, Quick Toggles, 1-click Presets, and fine-tuning.
// - One viewport-level shared settings popover (`.fs-rf-popover`) mounted on
//   `document.body` (`position: fixed`), immune to virtualizer `overflow: hidden`
//   clipping and stacking-context traps.
//
// Strictly Trusted Types safe (pure DOM + createElementNS APIs, zero innerHTML),
// zero scroll-event layout polling (IntersectionObserver), zero backdrop-filter,
// per-Document ref-counted stylesheet injection, O(1) incremental bucket counts,
// and respects `prefers-reduced-motion` and fullscreen media playback.

import type {
  ContentShieldPresetId,
  ContentShieldState,
  EmojiFilterMode,
  LinkFilterMode,
  MediaFilterMode,
} from '../../core/content-signals';
import type { DomEnvironment } from '../../core/dom-env';
import type { Options } from '../../core/options';
import type { Scope } from '../../core/scope';
import type { ContentShieldScopeBinding, ModeChoice } from './content-shields';
import type { FilterableItem, ItemFilterController, ItemFilterSource } from './item-filters';
import type { ScopeHideReason, ScopeLedgerView } from './page-tally';
import {
  CONTENT_SHIELD_PRESETS,
  countActiveContentShields,
  DEFAULT_CONTENT_SHIELD_STATE,
  detectContentShieldPreset,
} from '../../core/content-signals';
import { addStyle } from '../../core/dom';
import { watchOptionScope } from '../../core/options';
import { OWN_ATTR } from '../../core/surface';
import { detectConfirmedHostColorScheme } from '../../core/theming/host-scheme';
import { createShieldPatchHandler, EMOJI_MODE_CHOICES, MAX_MIN_WORDS_CAP } from './content-shields';
import { SCOPE_REASON_BUCKET_LABEL } from './page-tally';

export type { ScopeHideReason } from './page-tally';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_INLINE_CHIPS = 3;

const POPOVER_MEDIA_CHOICES: readonly ModeChoice<MediaFilterMode>[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'media-only', label: 'Media-only' },
  { value: 'all', label: 'Hide all' },
];

const POPOVER_LINK_CHOICES: readonly ModeChoice<LinkFilterMode>[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'external', label: 'External' },
  { value: 'all', label: 'Hide all' },
];

const PRESET_BAR_LABELS: Readonly<Record<ContentShieldPresetId, string>> = {
  clean: 'Off',
  'anti-spam': 'Anti-Spam',
  'text-first': 'Text-First',
};

const PRESET_STATE_BY_ID: ReadonlyMap<ContentShieldPresetId, ContentShieldState> = new Map(
  CONTENT_SHIELD_PRESETS.map((p) => [p.id, p.state]),
);

const PRESET_CHOICES: readonly (ModeChoice<ContentShieldPresetId> & {
  readonly title: string;
})[] = CONTENT_SHIELD_PRESETS.map((p) => ({
  value: p.id,
  label: PRESET_BAR_LABELS[p.id],
  title: p.description,
}));

interface ReasonBucket {
  readonly label: string;
  readonly count: number;
}

interface HiddenSummary {
  readonly total: number;
  readonly buckets: readonly ReasonBucket[];
  readonly breakdownText: string;
}

const EMPTY_HIDDEN_SUMMARY: HiddenSummary = {
  total: 0,
  buckets: [],
  breakdownText: '',
};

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
  readonly matchPrimary?: boolean;
  readonly shields?: ContentShieldState;
  readonly extraToggles?: readonly ScopeExtraToggleItem[];
}

export interface ScopeFilterInstrumentHandlers {
  readonly toggleReveal?: () => void;
  readonly patchShields?: (patch: (current: ContentShieldState) => ContentShieldState) => void;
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
  /** Optional selector for a bottom-right host button/drawer that the floating dock should lift above. */
  readonly dockObstacleSelector?: string;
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
  readonly dispose: () => void;
}

export const SCOPE_FILTER_BAR_STYLE_ID = 'feed_sanity_scope_filter_bar';

const SCOPE_FILTER_BAR_CSS = `
/* Shared visual tokens & defensive host-CSS resets across inline bar, floating dock, and popover */
.fs-rf-bar,
.fs-rf-dock,
.fs-rf-popover {
  --fs-rf-bg: var(--fs-host-surface, #ffffff);
  --fs-rf-surface-alt: var(--fs-host-surface-alt, #f1f3f8);
  --fs-rf-text: var(--fs-host-text, #161822);
  --fs-rf-muted: var(--fs-host-muted, #5c6375);
  --fs-rf-border: var(--fs-host-border, rgba(100, 110, 140, 0.28));
  --fs-rf-accent: var(--fs-host-accent, #5448ee);
  --fs-rf-accent-text: var(--fs-host-accent-text, #ffffff);
  box-sizing: border-box;
  font-family: inherit;
  font-size: 12.5px;
  font-style: normal;
  font-weight: 400;
  line-height: 1.35;
  letter-spacing: normal;
  word-spacing: normal;
  text-align: left;
  text-transform: none;
  text-decoration: none;
  text-shadow: none;
  color: var(--fs-rf-text);
}
.fs-rf-ghost,
.fs-rf-mode-btn,
.fs-rf-dock-trigger,
.fs-rf-seg-btn,
.fs-rf-switch,
.fs-rf-step-btn {
  box-sizing: border-box;
  margin: 0;
  min-width: 0;
  min-height: 0;
  letter-spacing: normal;
  text-transform: none;
  text-decoration: none;
  text-shadow: none;
}
.fs-rf-segmented,
.fs-rf-stepper,
.fs-rf-popover-note,
.fs-rf-popover-section,
.fs-rf-popover-head,
.fs-rf-chip,
.fs-rf-badge {
  box-sizing: border-box;
}
.fs-rf-bar[data-fs-scheme="dark"],
.fs-rf-dock[data-fs-scheme="dark"],
.fs-rf-popover[data-fs-scheme="dark"],
.dark .fs-rf-bar,
[data-theme="dark"] .fs-rf-bar,
html[dark] .fs-rf-bar,
html[style*="color-scheme: dark"] .fs-rf-bar,
.dark .fs-rf-dock,
[data-theme="dark"] .fs-rf-dock,
html[dark] .fs-rf-dock,
html[style*="color-scheme: dark"] .fs-rf-dock,
.dark .fs-rf-popover,
[data-theme="dark"] .fs-rf-popover,
html[dark] .fs-rf-popover,
html[style*="color-scheme: dark"] .fs-rf-popover {
  --fs-rf-bg: var(--fs-host-surface, #181a24);
  --fs-rf-surface-alt: var(--fs-host-surface-alt, #232635);
  --fs-rf-text: var(--fs-host-text, #f2f4fa);
  --fs-rf-muted: var(--fs-host-muted, #9aa3ba);
  --fs-rf-border: var(--fs-host-border, rgba(160, 170, 200, 0.24));
}

.fs-rf-chips[hidden],
.fs-rf-ghost[hidden],
.fs-rf-dock[hidden],
.fs-rf-popover[hidden],
.fs-rf-popover-sub[hidden],
.fs-rf-popover-note[hidden],
.fs-rf-popover-section[hidden],
.fs-rf-popover-rows[hidden] {
  display: none !important;
}

/* 1. Expanded inline toolbar at top of thread/list */
.fs-rf-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  padding: 7px 12px;
  margin: 4px 0 8px;
  border: 1px solid var(--fs-rf-border);
  border-radius: 14px;
  background: var(--fs-rf-bg);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
  transform-origin: center center;
  transition: opacity 200ms ease, transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
.fs-rf-bar--docked {
  opacity: 0.2;
  transform: scale(0.96);
  pointer-events: none;
}
.fs-rf-bar-lead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.fs-rf-anchor {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 600;
  white-space: nowrap;
}
.fs-rf-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--fs-rf-accent);
}
.fs-rf-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--fs-rf-accent);
  color: var(--fs-rf-accent-text);
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.fs-rf-badge[data-muted="true"] {
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-muted);
}
.fs-rf-chips {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.fs-rf-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-muted);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.fs-rf-bar-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.fs-rf-ghost {
  appearance: none;
  border: 1px solid transparent;
  border-radius: 999px;
  padding: 4px 10px;
  background: transparent;
  color: var(--fs-rf-muted);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}
.fs-rf-ghost:hover {
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-text);
}
.fs-rf-ghost[data-active="true"] {
  background: var(--fs-rf-surface-alt);
  border-color: var(--fs-rf-accent);
  color: var(--fs-rf-text);
}
.fs-rf-ghost:focus-visible,
.fs-rf-mode-btn:focus-visible,
.fs-rf-dock-trigger:focus-visible,
.fs-rf-seg-btn:focus-visible,
.fs-rf-switch:focus-visible,
.fs-rf-step-btn:focus-visible {
  outline: 2px solid var(--fs-rf-accent);
  outline-offset: 2px;
}
.fs-rf-mode-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--fs-rf-border);
  border-radius: 999px;
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-text);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 140ms ease, background 140ms ease;
}
.fs-rf-mode-btn:hover,
.fs-rf-mode-btn[aria-expanded="true"] {
  border-color: var(--fs-rf-accent);
}
.fs-rf-chevron {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  color: var(--fs-rf-muted);
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.fs-rf-mode-btn[aria-expanded="true"] .fs-rf-chevron,
.fs-rf-dock-trigger[aria-expanded="true"] .fs-rf-chevron {
  transform: rotate(180deg);
}

/* 2. Compact floating lower-right dock (morphed twin of the top bar's lead anchor) */
.fs-rf-dock {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 2147483000;
  transform-origin: center center;
}
.fs-rf-dock-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 13px;
  border: 1px solid var(--fs-rf-border);
  border-radius: 999px;
  background: var(--fs-rf-bg);
  color: var(--fs-rf-text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22), 0 2px 6px rgba(0, 0, 0, 0.12);
  transition: transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1), border-color 140ms ease, box-shadow 160ms ease;
}
.fs-rf-dock-trigger:hover {
  border-color: var(--fs-rf-accent);
  transform: translateY(-2px);
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.26), 0 3px 8px rgba(0, 0, 0, 0.14);
}
.fs-rf-dock-trigger:active {
  transform: translateY(0) scale(0.98);
}

/* 3. Shared viewport-level settings popover (never clipped by virtualizer overflow or stacking contexts) */
.fs-rf-popover {
  position: fixed;
  right: 20px;
  z-index: 2147483001;
  width: 304px;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  padding: 12px;
  border: 1px solid var(--fs-rf-border);
  border-radius: 14px;
  background: var(--fs-rf-bg);
  color: var(--fs-rf-text);
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.28), 0 4px 12px rgba(0, 0, 0, 0.14);
}
.fs-rf-popover[data-placement="down"] {
  transform-origin: top right;
  animation: fs-rf-popover-down 190ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
.fs-rf-popover[data-placement="up"] {
  transform-origin: bottom right;
  animation: fs-rf-popover-up 190ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
@keyframes fs-rf-popover-down {
  from {
    opacity: 0;
    transform: translateY(-6px) scale(0.95);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
@keyframes fs-rf-popover-up {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.95);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
.fs-rf-popover-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--fs-rf-border);
}
.fs-rf-popover-title {
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.fs-rf-popover-sub {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--fs-rf-muted);
}
.fs-rf-popover-chips {
  margin-top: 5px;
}
.fs-rf-popover-note {
  margin: 0 0 10px;
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-muted);
  font-size: 11px;
}
.fs-rf-popover-note--paused {
  border: 1px solid var(--fs-rf-accent);
  color: var(--fs-rf-text);
}
.fs-rf-popover-section {
  margin-bottom: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--fs-rf-border);
}
.fs-rf-popover-section:last-child {
  margin-bottom: 0;
  padding-bottom: 0;
  border-bottom: 0;
}
.fs-rf-popover-rows {
  display: flex;
  flex-direction: column;
  gap: 9px;
  transition: opacity 150ms ease;
}
.fs-rf-popover-rows[data-paused="true"] {
  opacity: 0.58;
}
.fs-rf-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.fs-rf-row--stacked {
  flex-direction: column;
  align-items: stretch;
  gap: 5px;
}
.fs-rf-row-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--fs-rf-text);
}
.fs-rf-segmented {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: 9px;
  background: var(--fs-rf-surface-alt);
}
.fs-rf-seg-btn {
  appearance: none;
  border: 0;
  border-radius: 6px;
  padding: 4px 6px;
  background: transparent;
  color: var(--fs-rf-muted);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.fs-rf-seg-btn:hover {
  color: var(--fs-rf-text);
}
.fs-rf-seg-btn[aria-pressed="true"],
.fs-rf-seg-btn[aria-checked="true"] {
  background: var(--fs-rf-accent);
  color: var(--fs-rf-accent-text);
}
.fs-rf-switch {
  appearance: none;
  position: relative;
  width: 34px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--fs-rf-border);
  border-radius: 999px;
  background: var(--fs-rf-surface-alt);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 150ms ease, border-color 150ms ease;
}
.fs-rf-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--fs-rf-muted);
  transition: transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1), background 150ms ease;
}
.fs-rf-switch[aria-checked="true"] {
  background: var(--fs-rf-accent);
  border-color: var(--fs-rf-accent);
}
.fs-rf-switch[aria-checked="true"]::after {
  transform: translateX(14px);
  background: var(--fs-rf-accent-text);
}
.fs-rf-stepper {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px;
  border: 1px solid var(--fs-rf-border);
  border-radius: 8px;
  background: var(--fs-rf-surface-alt);
}
.fs-rf-step-btn {
  appearance: none;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fs-rf-text);
  font: inherit;
  font-size: 14px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
}
.fs-rf-step-btn:hover:not(:disabled) {
  background: var(--fs-rf-bg);
}
.fs-rf-step-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.fs-rf-step-val {
  min-width: 34px;
  text-align: center;
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
@media (prefers-reduced-motion: reduce) {
  .fs-rf-bar,
  .fs-rf-ghost,
  .fs-rf-mode-btn,
  .fs-rf-dock-trigger,
  .fs-rf-chevron,
  .fs-rf-popover,
  .fs-rf-popover-rows,
  .fs-rf-switch,
  .fs-rf-switch::after {
    animation: none !important;
    transition: none !important;
  }
}
`.trim();

// Per-Document ref-counted stylesheet ownership so sibling instruments sharing
// `SCOPE_FILTER_BAR_STYLE_ID` (e.g. feed dock + reply bar) never unstyle each other on route swap.
const styleRefCounts = new WeakMap<Document, { count: number; stop: () => void }>();

function acquireFilterBarStyle(doc: Document): () => void {
  let entry = styleRefCounts.get(doc);
  if (!entry) {
    entry = { count: 0, stop: addStyle(SCOPE_FILTER_BAR_STYLE_ID, SCOPE_FILTER_BAR_CSS, doc) };
    styleRefCounts.set(doc, entry);
  } else if (!doc.querySelector(`#${SCOPE_FILTER_BAR_STYLE_ID}`)) {
    entry.stop();
    entry.stop = addStyle(SCOPE_FILTER_BAR_STYLE_ID, SCOPE_FILTER_BAR_CSS, doc);
  }
  entry.count++;
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    const current = styleRefCounts.get(doc);
    if (!current || current !== entry) {
      return;
    }
    current.count--;
    if (current.count <= 0) {
      current.stop();
      styleRefCounts.delete(doc);
    }
  };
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
  readonly onFlush?: ItemFilterController['onFlush'];
};

/**
 * Manages a `ScopeFilterInstrument`'s mount/reconnect, version-gated
 * controller-flush subscription, default `toggleReveal` handler, auto-resume on
 * unmount while paused, and `Scope`-bound teardown lifecycle.
 */
export function createScopeFilterHost(opts: {
  readonly doc: Document;
  readonly scope: Scope;
  readonly config: ScopeFilterInstrumentConfig;
  readonly controller: ScopeFilterHostController;
  readonly handlers?: ScopeFilterInstrumentHandlers;
  readonly shouldMount: () => boolean;
  readonly canSchedule?: () => boolean;
  readonly getExtraState?: () => ScopeFilterHostExtraState;
}): ScopeFilterHost {
  let instrument: ScopeFilterInstrumentController | null = null;
  let flushQueued = false;
  let lastRenderedVersion = -1;
  let lastRenderedPaused = false;
  let lastRenderedActive = false;

  const isConnected = (): boolean => Boolean(instrument?.root.isConnected);

  const remove = (): void => {
    flushQueued = false;
    lastRenderedVersion = -1;
    instrument?.dispose();
    instrument = null;
  };

  const resolvedHandlers: ScopeFilterInstrumentHandlers = {
    toggleReveal: () => {
      opts.controller.togglePaused();
      flush();
    },
    ...opts.handlers,
  };

  const flush = (): void => {
    flushQueued = false;
    if (opts.scope.disposed) {
      return;
    }
    if (!opts.shouldMount()) {
      remove();
      if (opts.controller.isPaused()) {
        opts.controller.setPaused(false);
      }
      return;
    }
    if (!instrument || !instrument.root.isConnected) {
      instrument?.dispose();
      instrument = mountScopeFilterInstrument(opts.doc, opts.config, resolvedHandlers);
    }
    if (!instrument) {
      lastRenderedVersion = -1;
      return;
    }
    const paused = opts.controller.isPaused();
    const active = opts.controller.hasActiveRules();
    lastRenderedVersion = opts.controller.ledger.version;
    lastRenderedPaused = paused;
    lastRenderedActive = active;
    instrument.update({
      ledger: opts.controller.ledger,
      hasHideRule: active,
      revealAllActive: paused,
      ...opts.getExtraState?.(),
    });
  };

  const scheduleFlush = (): void => {
    if (flushQueued || opts.scope.disposed) {
      return;
    }
    if (!instrument && opts.canSchedule && !opts.canSchedule()) {
      return;
    }
    flushQueued = true;
    queueMicrotask(() => {
      if (flushQueued) {
        flush();
      }
    });
  };

  const scheduleIfChanged = (): void => {
    if (
      opts.controller.ledger.version !== lastRenderedVersion ||
      opts.controller.isPaused() !== lastRenderedPaused ||
      opts.controller.hasActiveRules() !== lastRenderedActive ||
      (opts.controller.ledger.totalCount > 0 && !isConnected())
    ) {
      scheduleFlush();
    }
  };

  if (opts.controller.onFlush) {
    opts.scope.add(opts.controller.onFlush(scheduleIfChanged));
  }
  opts.scope.add(remove);

  return {
    flush,
    scheduleFlush,
    scheduleIfChanged,
    remove,
    isConnected,
  };
}

/**
 * Wires a route-scoped thread filter bar (`bar-and-dock`) with:
 * - `showBarKey` option scoping via `watchOptionScope`
 * - route-scoped item presence tracking (`env.whileOnRoute` + `source.onAdd`)
 * - Content Shield popover patching & `matchPrimary` status reflection
 * - clean SPA route transitions (skipping redundant work on non-thread -> non-thread navs)
 */
export function createRouteThreadBarHost<Item extends FilterableItem>(opts: {
  readonly doc: Document;
  readonly env: Pick<DomEnvironment, 'whileOnRoute'>;
  readonly options: Pick<Options, 'get' | 'watch'>;
  readonly scope: Scope;
  readonly controller: ItemFilterController;
  readonly source: Pick<ItemFilterSource<Item>, 'onAdd'>;
  readonly shieldBinding: ContentShieldScopeBinding;
  readonly showBarKey: string;
  readonly isOnRoute: () => boolean;
  /** Optional stable identity for the current thread (e.g. post/status ID) so same-thread hash/query/lightbox URL changes keep the bar mounted. */
  readonly routeKey?: () => string;
  readonly onRouteChange: (listener: () => void) => () => void;
  readonly config: ScopeFilterInstrumentConfig;
  readonly getExtraToggles?: () => readonly ScopeExtraToggleItem[];
  /** When true, syncs the controller's route activation state (`controller.sync(false)`) on route changes. */
  readonly syncRouteActive?: boolean;
}): ScopeFilterHost {
  const resolveRouteKey = (onRoute: boolean): string => {
    if (!onRoute) {
      return '';
    }
    return opts.routeKey ? opts.routeKey() : 'on';
  };

  let showFilterBar = opts.options.get(opts.showBarKey) === true;
  let hadItemsOnRoute = false;
  let wasOnRoute = opts.isOnRoute();
  let lastRouteKey = resolveRouteKey(wasOnRoute);

  const barHost = createScopeFilterHost({
    doc: opts.doc,
    scope: opts.scope,
    controller: opts.controller,
    config: opts.config,
    handlers: {
      patchShields: createShieldPatchHandler(opts.shieldBinding, opts.controller.isPaused, () =>
        opts.controller.setPaused(false),
      ),
    },
    shouldMount: () =>
      showFilterBar &&
      opts.isOnRoute() &&
      (opts.controller.isPaused() ||
        opts.controller.hasActiveRules() ||
        opts.controller.ledger.totalCount > 0 ||
        hadItemsOnRoute),
    canSchedule: () => showFilterBar && opts.isOnRoute(),
    getExtraState: () => ({
      matchPrimary: opts.shieldBinding.isMatchingPrimary(),
      shields: opts.shieldBinding.getState(),
      ...(opts.getExtraToggles ? { extraToggles: opts.getExtraToggles() } : {}),
    }),
  });

  // Register `onRouteChange` BEFORE `watchOptionScope` / `whileOnRoute` so route resets
  // always run prior to `whileOnRoute` subscribing and replaying `source.onAdd`.
  opts.scope.add(
    opts.onRouteChange(() => {
      const onRoute = opts.isOnRoute();
      const nextKey = resolveRouteKey(onRoute);
      if (!onRoute && !wasOnRoute) {
        return;
      }
      if (onRoute && wasOnRoute && nextKey === lastRouteKey) {
        // Same thread URL tweak (e.g. `#hash`, `?sort=`, or `/photo/1` lightbox): keep `hadItemsOnRoute` and bar intact.
        if (showFilterBar && !barHost.isConnected()) {
          barHost.scheduleFlush();
        }
        return;
      }
      wasOnRoute = onRoute;
      lastRouteKey = nextKey;
      hadItemsOnRoute = false;
      barHost.remove();
      if (opts.syncRouteActive) {
        opts.controller.sync(false);
      }
      if (onRoute) {
        barHost.scheduleFlush();
      }
    }),
  );

  watchOptionScope(opts.options, opts.scope, opts.showBarKey, (barOptScope) => {
    showFilterBar = true;
    opts.env.whileOnRoute(barOptScope, opts.isOnRoute, (routeScope) => {
      routeScope.add(
        opts.source.onAdd(() => {
          const shouldFlush = !hadItemsOnRoute || !barHost.isConnected();
          hadItemsOnRoute = true;
          if (shouldFlush) {
            barHost.scheduleFlush();
          }
        }),
      );
      routeScope.add(() => {
        hadItemsOnRoute = false;
        barHost.remove();
      });
    });
    barOptScope.add(() => {
      showFilterBar = false;
      barHost.flush();
    });
    barHost.flush();
  });

  return barHost;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function setTextIfChanged(el: HTMLElement, next: string): void {
  if (el.textContent !== next) {
    el.textContent = next;
  }
}

function setAttrIfChanged(el: HTMLElement, attr: string, next: string): void {
  if (el.getAttribute(attr) !== next) {
    el.setAttribute(attr, next);
  }
}

function setBoolAttr(el: HTMLElement, attr: string, value: boolean): void {
  setAttrIfChanged(el, attr, value ? 'true' : 'false');
}

function setPresenceAttr(el: HTMLElement, attr: string, present: boolean): void {
  if (present) {
    setAttrIfChanged(el, attr, 'true');
  } else if (el.hasAttribute(attr)) {
    el.removeAttribute(attr);
  }
}

function startAnimation(
  el: Element,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
  onDone?: (anim: Animation) => void,
): Animation | undefined {
  if (typeof el.animate !== 'function') {
    return undefined;
  }
  const anim = el.animate(keyframes, options);
  // Prevent unhandled `AbortError` promise rejections when `.cancel()` interrupts an in-flight morph.
  void anim.finished?.catch(() => undefined);
  if (onDone) {
    anim.onfinish = () => onDone(anim);
  }
  return anim;
}

function prefersReducedMotion(): boolean {
  try {
    return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

function createActionButton(
  doc: Document,
  opts: {
    readonly className: string;
    readonly ownTag: string;
    readonly text?: string;
    readonly ariaLabel?: string;
    readonly onClick: () => void;
  },
): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = opts.className;
  btn.setAttribute(OWN_ATTR, opts.ownTag);
  if (opts.text !== undefined) {
    btn.textContent = opts.text;
  }
  if (opts.ariaLabel !== undefined) {
    btn.setAttribute('aria-label', opts.ariaLabel);
  }
  btn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    opts.onClick();
  });
  return btn;
}

function createSvgIcon(doc: Document, className: string, pathData: string): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathData);
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function createLabeledRow(doc: Document, labelText: string, stacked = false): HTMLDivElement {
  const row = doc.createElement('div');
  row.className = stacked ? 'fs-rf-row fs-rf-row--stacked' : 'fs-rf-row';
  const label = doc.createElement('span');
  label.className = 'fs-rf-row-label';
  label.textContent = labelText;
  row.append(label);
  return row;
}

function createSegmentedRow<T extends string>(
  doc: Document,
  tagPrefix: string,
  labelText: string,
  choices: readonly (ModeChoice<T> & { readonly title?: string })[],
  onSelect: (value: T) => void,
  mode: 'group' | 'radiogroup' = 'group',
): { readonly row: HTMLDivElement; readonly setValue: (value: T | null) => void } {
  const row = createLabeledRow(doc, labelText, true);
  const group = doc.createElement('div');
  group.className = 'fs-rf-segmented';
  group.setAttribute('role', mode);
  group.setAttribute('aria-label', labelText);

  const isRadio = mode === 'radiogroup';
  const stateAttr = isRadio ? 'aria-checked' : 'aria-pressed';
  const buttons: Array<{ readonly value: T; readonly btn: HTMLButtonElement }> = [];
  for (let i = 0; i < choices.length; i++) {
    const choice = choices[i]!;
    const btn = createActionButton(doc, {
      className: 'fs-rf-seg-btn',
      ownTag: `${tagPrefix}-${isRadio ? 'preset' : 'seg'}`,
      text: choice.label,
      onClick: () => onSelect(choice.value),
    });
    if (isRadio) {
      btn.setAttribute('role', 'radio');
      btn.tabIndex = i === 0 ? 0 : -1;
    }
    if (choice.title) {
      btn.title = choice.title;
    }
    btn.setAttribute(stateAttr, 'false');
    buttons.push({ value: choice.value, btn });
    group.append(btn);
  }
  if (isRadio && buttons.length > 1) {
    group.addEventListener('keydown', (event) => {
      let delta = 0;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        delta = 1;
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        delta = -1;
      } else {
        return;
      }
      const idx = buttons.findIndex((entry) => entry.btn === doc.activeElement);
      if (idx === -1) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const next = buttons[(idx + delta + buttons.length) % buttons.length];
      if (next) {
        next.btn.focus();
        onSelect(next.value);
      }
    });
  }
  row.append(group);
  return {
    row,
    setValue: (value) => {
      let hasMatchedRadio = false;
      for (const { value: choiceValue, btn } of buttons) {
        const active = value === choiceValue;
        setBoolAttr(btn, stateAttr, active);
        if (isRadio) {
          btn.tabIndex = active ? 0 : -1;
          if (active) {
            hasMatchedRadio = true;
          }
        }
      }
      if (isRadio && !hasMatchedRadio && buttons[0]) {
        buttons[0].btn.tabIndex = 0;
      }
    },
  };
}

function createSwitchRow(
  doc: Document,
  ownTag: string,
  labelText: string,
  onToggle: () => void,
): { readonly row: HTMLDivElement; readonly setChecked: (checked: boolean) => void } {
  const row = createLabeledRow(doc, labelText);
  const sw = createActionButton(doc, {
    className: 'fs-rf-switch',
    ownTag,
    ariaLabel: labelText,
    onClick: onToggle,
  });
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-checked', 'false');
  row.append(sw);
  return {
    row,
    setChecked: (checked) => {
      setBoolAttr(sw, 'aria-checked', checked);
    },
  };
}

function createStepperRow(
  doc: Document,
  tagPrefix: string,
  labelText: string,
  opts: {
    readonly max: number;
    readonly onStep: (delta: -1 | 1) => void;
  },
): { readonly row: HTMLDivElement; readonly setValue: (value: number) => void } {
  const row = createLabeledRow(doc, labelText);
  const stepper = doc.createElement('div');
  stepper.className = 'fs-rf-stepper';
  stepper.setAttribute('role', 'group');
  stepper.setAttribute('aria-label', labelText);

  const dec = createActionButton(doc, {
    className: 'fs-rf-step-btn',
    ownTag: `${tagPrefix}-step`,
    text: '−',
    ariaLabel: 'Decrease minimum written words',
    onClick: () => opts.onStep(-1),
  });
  const val = doc.createElement('span');
  val.className = 'fs-rf-step-val';
  val.setAttribute(OWN_ATTR, `${tagPrefix}-step-val`);
  val.setAttribute('aria-live', 'polite');
  val.textContent = 'Off';
  const inc = createActionButton(doc, {
    className: 'fs-rf-step-btn',
    ownTag: `${tagPrefix}-step`,
    text: '+',
    ariaLabel: 'Increase minimum written words',
    onClick: () => opts.onStep(1),
  });
  stepper.append(dec, val, inc);
  row.append(stepper);
  return {
    row,
    setValue: (n) => {
      setTextIfChanged(val, n > 0 ? `${n}+` : 'Off');
      dec.disabled = n <= 0;
      inc.disabled = n >= opts.max;
    },
  };
}

function createStatusAnchor(
  doc: Document,
  tagPrefix: string,
  surface: 'bar' | 'dock',
): {
  readonly icon: SVGSVGElement;
  readonly label: HTMLSpanElement;
  readonly badge: HTMLSpanElement;
  readonly sync: (leadText: string, badgeText: string, muted: boolean) => void;
} {
  const icon = createSvgIcon(doc, 'fs-rf-icon', FUNNEL_ICON_PATH);
  const label = doc.createElement('span');
  label.setAttribute(OWN_ATTR, `${tagPrefix}-${surface}-label`);
  label.textContent = 'Filtered';
  const badge = doc.createElement('span');
  badge.className = 'fs-rf-badge';
  badge.setAttribute(OWN_ATTR, `${tagPrefix}-${surface}-badge`);
  badge.textContent = '0';
  return {
    icon,
    label,
    badge,
    sync: (leadText, badgeText, muted) => {
      setTextIfChanged(label, leadText);
      setTextIfChanged(badge, badgeText);
      setPresenceAttr(badge, 'data-muted', muted);
    },
  };
}

function createChipGroup(
  doc: Document,
  tagPrefix: string,
  ownTag: string,
  extraClass: string | undefined,
  maxVisible: number | null,
): {
  readonly container: HTMLDivElement;
  readonly sync: (
    visible: boolean,
    buckets: readonly ReasonBucket[],
    breakdownText: string,
  ) => void;
} {
  const container = doc.createElement('div');
  container.className = extraClass ? `fs-rf-chips ${extraClass}` : 'fs-rf-chips';
  container.setAttribute(OWN_ATTR, ownTag);
  container.hidden = true;
  let lastKey = '';

  return {
    container,
    sync: (visible, buckets, breakdownText) => {
      container.hidden = !visible;
      if (!visible || breakdownText === lastKey) {
        return;
      }
      lastKey = breakdownText;
      const limit = maxVisible === null ? buckets.length : maxVisible;
      const visibleCount = Math.min(buckets.length, limit);
      const overflowCount = buckets.length - visibleCount;
      const targetCount = visibleCount + (overflowCount > 0 ? 1 : 0);

      while (container.children.length > targetCount) {
        container.lastElementChild?.remove();
      }
      for (let i = 0; i < targetCount; i++) {
        let chip = container.children[i] as HTMLSpanElement | undefined;
        if (!chip) {
          chip = doc.createElement('span');
          chip.className = 'fs-rf-chip';
          chip.setAttribute(OWN_ATTR, `${tagPrefix}-chip`);
          container.append(chip);
        }
        if (i < visibleCount) {
          const bucket = buckets[i]!;
          setTextIfChanged(chip, `${bucket.count} ${bucket.label}`);
          if (chip.title) {
            chip.title = '';
          }
        } else {
          setTextIfChanged(chip, `+${overflowCount} more`);
          if (chip.title !== breakdownText) {
            chip.title = breakdownText;
          }
        }
      }
    },
  };
}

/**
 * Classifies hidden items into explicit, plain-English buckets (zero `"other"` catch-all),
 * sorted descending by count so the largest noise drivers appear first. Uses pre-aggregated
 * O(1) `ledger.bucketCounts` when supplied by `ItemFilterController.ledger`.
 */
function summarizeHiddenReasons(state: ScopeFilterInstrumentState): HiddenSummary {
  const extraAds = Math.max(0, state.extraAdCount ?? 0);
  const bucketCounts = state.ledger?.bucketCounts;
  const total =
    (state.ledger ? state.ledger.totalCount : (state.hiddenReasons?.size ?? 0)) + extraAds;
  if (total === 0) {
    return EMPTY_HIDDEN_SUMMARY;
  }
  const buckets: ReasonBucket[] = [];
  if (bucketCounts) {
    let addedExtraAds = false;
    for (const [label, rawCount] of bucketCounts) {
      const count = label === 'ads' ? rawCount + extraAds : rawCount;
      if (label === 'ads') {
        addedExtraAds = true;
      }
      if (count > 0) {
        buckets.push({ label, count });
      }
    }
    if (extraAds > 0 && !addedExtraAds) {
      buckets.push({ label: 'ads', count: extraAds });
    }
  } else if (state.hiddenReasons) {
    const counts = new Map<string, number>();
    for (const reason of state.hiddenReasons.values()) {
      const label = SCOPE_REASON_BUCKET_LABEL[reason];
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    if (extraAds > 0) {
      counts.set('ads', (counts.get('ads') ?? 0) + extraAds);
    }
    for (const [label, count] of counts) {
      buckets.push({ label, count });
    }
  } else if (extraAds > 0) {
    buckets.push({ label: 'ads', count: extraAds });
  }
  buckets.sort((a, b) => b.count - a.count);
  const breakdownText = buckets.map((b) => `${b.count} ${b.label}`).join(' · ');
  return { total, buckets, breakdownText };
}

function formatModeTriggerLabel(state: ScopeFilterInstrumentState): string {
  if (state.revealAllActive) {
    return 'Paused';
  }
  if (state.shields) {
    const preset = detectContentShieldPreset(state.shields);
    if (preset === 'clean') {
      return state.hasHideRule ? 'Custom' : 'Filters · Off';
    }
    if (preset !== 'custom') {
      return PRESET_BAR_LABELS[preset];
    }
    const activeCount = countActiveContentShields(state.shields);
    return activeCount > 0 ? `Custom (${activeCount})` : 'Filters';
  }
  return state.hasHideRule ? 'Filters' : 'Filters · Off';
}

function isDomNode(value: unknown): value is Node {
  return (
    value !== null && typeof value === 'object' && typeof (value as Node).nodeType === 'number'
  );
}

function computeDockBottomPx(doc: Document, obstacleSelector?: string): number {
  if (!obstacleSelector) {
    return 20;
  }
  const trigger = doc.querySelector<HTMLElement>(obstacleSelector);
  if (!trigger) {
    return 20;
  }
  const rect = trigger.getBoundingClientRect();
  const view = doc.defaultView ?? globalThis;
  const vh = view.innerHeight || 0;
  // Only lift above compact bottom-corner buttons/collapsed drawers (ignore expanded chat drawers).
  if (
    rect.height > 0 &&
    rect.height <= 120 &&
    rect.width > 0 &&
    (vh === 0 || rect.bottom >= vh - 80)
  ) {
    return clampNumber(Math.round(rect.height + 16), 20, 140);
  }
  return 20;
}

const FUNNEL_ICON_PATH = 'M2 3.5h12L9.5 8.2v3.6l-3 1.4V8.2L2 3.5Z';
const CHEVRON_DOWN_PATH = 'M4.5 6.5L8 10l3.5-3.5';
const CHEVRON_UP_PATH = 'M4.5 9.5L8 6l3.5 3.5';

interface InlineBarRefs {
  readonly root: HTMLDivElement;
  readonly status: ReturnType<typeof createStatusAnchor>;
  readonly chips: ReturnType<typeof createChipGroup>;
  readonly revealBtn: HTMLButtonElement | null;
  readonly modeBtn: HTMLButtonElement;
  readonly modeText: HTMLSpanElement;
}

/**
 * Mounts the unified Feed Sanity scope filter instrument in either:
 * - `'bar-and-dock'` mode (inline top bar + scroll-morphing lower-right dock), or
 * - `'floating'` mode (compact lower-right dock only, ideal for main feeds).
 * Both modes share one viewport-fixed settings popover on `doc.body` and one
 * per-Document ref-counted stylesheet.
 */
export function mountScopeFilterInstrument(
  doc: Document,
  config: ScopeFilterInstrumentConfig,
  handlers: ScopeFilterInstrumentHandlers,
): ScopeFilterInstrumentController | null {
  if (!doc.body) {
    return null;
  }
  const view = doc.defaultView ?? globalThis;
  const isFloatingOnly = config.mode === 'floating';
  const { tagPrefix, popoverId, nounSingular, nounPlural, scopeTitle } = config;
  const scopeTitleLower = scopeTitle.toLowerCase();
  const patchShields = handlers.patchShields;

  // Read host polarity & bottom-corner obstacle geometry BEFORE injecting styles
  // or appending nodes to avoid read-after-write style/layout thrashing on mount.
  const initialIsDark = detectConfirmedHostColorScheme(doc) === 'dark';
  const initialDockBottomPx = isFloatingOnly
    ? computeDockBottomPx(doc, config.dockObstacleSelector)
    : undefined;

  const applySchemeAttr = (surface: HTMLElement | undefined, isDark: boolean): void => {
    if (!surface) {
      return;
    }
    if (isDark) {
      setAttrIfChanged(surface, 'data-fs-scheme', 'dark');
    } else if (surface.hasAttribute('data-fs-scheme')) {
      surface.removeAttribute('data-fs-scheme');
    }
  };

  let popoverAnchor: 'bar' | 'dock' | null = null;

  const createRevealButton = (ownTag: string): HTMLButtonElement | null => {
    if (!handlers.toggleReveal) {
      return null;
    }
    const btn = createActionButton(doc, {
      className: 'fs-rf-ghost',
      ownTag,
      text: 'Show all',
      onClick: handlers.toggleReveal,
    });
    btn.hidden = true;
    return btn;
  };

  const createPopoverTrigger = (
    anchor: 'bar' | 'dock',
    opts: { readonly className: string; readonly ownTag: string; readonly ariaLabel: string },
  ): HTMLButtonElement => {
    const btn = createActionButton(doc, {
      ...opts,
      onClick: () => setPopoverAnchor(popoverAnchor === anchor ? null : anchor),
    });
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-controls', popoverId);
    btn.setAttribute('aria-expanded', 'false');
    return btn;
  };

  // 1. Optional expanded inline top bar (only mounted in `'bar-and-dock'` mode).
  let bar: InlineBarRefs | null = null;
  if (config.mode === 'bar-and-dock') {
    const root = doc.createElement('div');
    root.className = 'fs-rf-bar';
    root.setAttribute(OWN_ATTR, `${tagPrefix}-bar`);
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', `Feed Sanity ${scopeTitleLower} filters`);

    const lead = doc.createElement('div');
    lead.className = 'fs-rf-bar-lead';

    const barAnchorWrap = doc.createElement('span');
    barAnchorWrap.className = 'fs-rf-anchor';
    const status = createStatusAnchor(doc, tagPrefix, 'bar');
    barAnchorWrap.append(status.icon, status.label, status.badge);

    const chips = createChipGroup(
      doc,
      tagPrefix,
      `${tagPrefix}-bar-chips`,
      undefined,
      MAX_INLINE_CHIPS,
    );
    lead.append(barAnchorWrap, chips.container);

    const actions = doc.createElement('div');
    actions.className = 'fs-rf-bar-actions';

    const revealBtn = createRevealButton(`${tagPrefix}-reveal`);
    const modeBtn = createPopoverTrigger('bar', {
      className: 'fs-rf-mode-btn',
      ownTag: `${tagPrefix}-bar-trigger`,
      ariaLabel: `${scopeTitle} filter settings`,
    });
    const modeText = doc.createElement('span');
    modeText.setAttribute(OWN_ATTR, `${tagPrefix}-mode-label`);
    modeText.textContent = 'Filters';
    const barChevron = createSvgIcon(doc, 'fs-rf-chevron', CHEVRON_DOWN_PATH);
    modeBtn.append(modeText, barChevron);

    if (revealBtn) {
      actions.append(revealBtn);
    }
    actions.append(modeBtn);
    root.append(lead, actions);
    applySchemeAttr(root, initialIsDark);

    if (!config.mountInline(root)) {
      return null;
    }
    bar = { root, status, chips, revealBtn, modeBtn, modeText };
  }

  const releaseStyle = acquireFilterBarStyle(doc);

  const syncDockBottom = (): number => {
    const bottomPx = computeDockBottomPx(doc, config.dockObstacleSelector);
    const next = `${bottomPx}px`;
    if (dock.style.bottom !== next) {
      dock.style.bottom = next;
    }
    return bottomPx;
  };

  // 2. Compact floating lower-right dock (same anchor anatomy as the top bar).
  const dock = doc.createElement('div');
  dock.className = 'fs-rf-dock';
  dock.setAttribute(OWN_ATTR, `${tagPrefix}-dock`);
  dock.hidden = !isFloatingOnly || Boolean(doc.fullscreenElement);
  applySchemeAttr(dock, initialIsDark);
  if (initialDockBottomPx !== undefined) {
    dock.style.bottom = `${initialDockBottomPx}px`;
  }

  const dockTrigger = createPopoverTrigger('dock', {
    className: 'fs-rf-dock-trigger',
    ownTag: `${tagPrefix}-dock-trigger`,
    ariaLabel: `${scopeTitle} filters`,
  });
  const dockStatus = createStatusAnchor(doc, tagPrefix, 'dock');
  const dockChevron = createSvgIcon(doc, 'fs-rf-chevron', CHEVRON_UP_PATH);
  dockTrigger.append(dockStatus.icon, dockStatus.label, dockStatus.badge, dockChevron);
  dock.append(dockTrigger);
  doc.body.append(dock);

  // 3. One shared viewport-level settings popover mounted on `doc.body`.
  const popover = doc.createElement('div');
  popover.id = popoverId;
  popover.className = 'fs-rf-popover';
  popover.setAttribute(OWN_ATTR, `${tagPrefix}-popover`);
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', `${scopeTitle} filter settings`);
  popover.setAttribute('data-placement', isFloatingOnly ? 'up' : 'down');
  popover.hidden = true;

  const popHead = doc.createElement('div');
  popHead.className = 'fs-rf-popover-head';
  const popTitleWrap = doc.createElement('div');
  const popTitle = doc.createElement('div');
  popTitle.className = 'fs-rf-popover-title';
  popTitle.setAttribute(OWN_ATTR, `${tagPrefix}-pop-title`);
  const popSub = doc.createElement('div');
  popSub.className = 'fs-rf-popover-sub';
  popSub.setAttribute(OWN_ATTR, `${tagPrefix}-pop-sub`);
  const popChips = createChipGroup(
    doc,
    tagPrefix,
    `${tagPrefix}-pop-chips`,
    'fs-rf-popover-chips',
    null,
  );
  popTitleWrap.append(popTitle, popSub, popChips.container);

  const popRevealBtn = createRevealButton(`${tagPrefix}-pop-reveal`);
  popHead.append(popTitleWrap);
  if (popRevealBtn) {
    popHead.append(popRevealBtn);
  }

  const popPausedNote = doc.createElement('p');
  popPausedNote.className = 'fs-rf-popover-note fs-rf-popover-note--paused';
  popPausedNote.textContent = patchShields
    ? `Paused — showing all ${nounPlural}. Pick a preset or toggle any shield to resume.`
    : `Paused — showing all ${nounPlural}. Toggle any filter or click Resume.`;
  popPausedNote.hidden = true;

  const popMatchNote = doc.createElement('p');
  popMatchNote.className = 'fs-rf-popover-note';
  popMatchNote.textContent = `Mirroring ${config.primaryScopeLabel ?? 'primary'} shields — edits apply to ${nounPlural}.`;
  popMatchNote.hidden = true;

  popover.append(popHead, popPausedNote, popMatchNote);

  // Optional platform Quick Toggles section (used by main-feed floaters for Sponsored/Suggested/etc.).
  const extraTogglesSection = doc.createElement('div');
  extraTogglesSection.className = 'fs-rf-popover-section';
  extraTogglesSection.hidden = true;
  const extraTogglesRows = doc.createElement('div');
  extraTogglesRows.className = 'fs-rf-popover-rows';
  extraTogglesSection.append(extraTogglesRows);
  popover.append(extraTogglesSection);
  const extraSwitchMap = new Map<
    string,
    {
      readonly row: HTMLDivElement;
      readonly setChecked: (checked: boolean) => void;
      onToggle: () => void;
    }
  >();

  // Optional Quick Presets and fine-tune Content Shield controls.
  let presetRow: ReturnType<typeof createSegmentedRow<ContentShieldPresetId>> | null = null;
  let popRows: HTMLDivElement | null = null;
  let mediaRow: ReturnType<typeof createSegmentedRow<MediaFilterMode>> | null = null;
  let linkRow: ReturnType<typeof createSegmentedRow<LinkFilterMode>> | null = null;
  let emojiRow: ReturnType<typeof createSegmentedRow<EmojiFilterMode>> | null = null;
  let tagOnlyRow: ReturnType<typeof createSwitchRow> | null = null;
  let mentionSpamRow: ReturnType<typeof createSwitchRow> | null = null;
  let minWordsRow: ReturnType<typeof createStepperRow> | null = null;

  if (patchShields) {
    const presetSection = doc.createElement('div');
    presetSection.className = 'fs-rf-popover-section';
    presetRow = createSegmentedRow<ContentShieldPresetId>(
      doc,
      tagPrefix,
      'Preset',
      PRESET_CHOICES,
      (presetId) => {
        const target = PRESET_STATE_BY_ID.get(presetId);
        if (target) {
          patchShields(() => ({ ...target }));
        }
      },
      'radiogroup',
    );
    presetSection.append(presetRow.row);
    popover.append(presetSection);

    mediaRow = createSegmentedRow<MediaFilterMode>(
      doc,
      tagPrefix,
      'Photos & videos',
      POPOVER_MEDIA_CHOICES,
      (mediaMode) => patchShields((cur) => ({ ...cur, mediaMode })),
    );
    linkRow = createSegmentedRow<LinkFilterMode>(
      doc,
      tagPrefix,
      'Links',
      POPOVER_LINK_CHOICES,
      (linkMode) => patchShields((cur) => ({ ...cur, linkMode })),
    );
    emojiRow = createSegmentedRow<EmojiFilterMode>(
      doc,
      tagPrefix,
      'Emojis',
      EMOJI_MODE_CHOICES,
      (emojiMode) => patchShields((cur) => ({ ...cur, emojiMode })),
    );
    tagOnlyRow = createSwitchRow(doc, `${tagPrefix}-switch`, `Hide tag-only ${nounPlural}`, () =>
      patchShields((cur) => ({ ...cur, hideTagOnly: !cur.hideTagOnly })),
    );
    mentionSpamRow = createSwitchRow(doc, `${tagPrefix}-switch`, 'Limit @mention spam', () =>
      patchShields((cur) => ({ ...cur, limitMentions: !cur.limitMentions })),
    );
    minWordsRow = createStepperRow(doc, tagPrefix, 'Min written words', {
      max: MAX_MIN_WORDS_CAP,
      onStep: (delta) =>
        patchShields((cur) => ({
          ...cur,
          minWords: clampNumber(cur.minWords + delta, 0, MAX_MIN_WORDS_CAP),
        })),
    });
    popRows = doc.createElement('div');
    popRows.className = 'fs-rf-popover-rows';
    popRows.append(
      mediaRow.row,
      linkRow.row,
      emojiRow.row,
      tagOnlyRow.row,
      mentionSpamRow.row,
      minWordsRow.row,
    );
    popover.append(popRows);
  }
  applySchemeAttr(popover, initialIsDark);
  doc.body.append(popover);

  const syncHostScheme = (): void => {
    const isDark = detectConfirmedHostColorScheme(doc) === 'dark';
    applySchemeAttr(bar?.root, isDark);
    applySchemeAttr(dock, isDark);
    applySchemeAttr(popover, isDark);
  };

  // 4. Shared popover open/close, positioning, lazy rendering & dismissal handling.
  let latestState: ScopeFilterInstrumentState | null = null;
  let latestSummary: HiddenSummary = EMPTY_HIDDEN_SUMMARY;
  let latestPopTitle = '';
  let latestPopSub = '';
  let popoverDirty = false;

  const syncRevealButton = (
    btn: HTMLButtonElement | null,
    hidden: boolean,
    paused: boolean,
  ): void => {
    if (!btn) {
      return;
    }
    btn.hidden = hidden;
    setPresenceAttr(btn, 'data-active', paused);
    setTextIfChanged(btn, paused ? 'Resume' : 'Show all');
  };

  const syncExtraToggles = (toggles: readonly ScopeExtraToggleItem[] | undefined): void => {
    const list = toggles ?? [];
    if (list.length === 0) {
      extraTogglesSection.hidden = true;
      if (extraSwitchMap.size > 0) {
        for (const entry of extraSwitchMap.values()) {
          entry.row.remove();
        }
        extraSwitchMap.clear();
      }
      return;
    }
    extraTogglesSection.hidden = false;
    const prevSize = extraSwitchMap.size;
    let matchedExisting = 0;
    for (const item of list) {
      let entry = extraSwitchMap.get(item.id);
      if (entry) {
        matchedExisting++;
        entry.onToggle = item.onToggle;
      } else {
        const created = createSwitchRow(doc, `${tagPrefix}-extra-${item.id}`, item.label, () => {
          extraSwitchMap.get(item.id)?.onToggle();
        });
        entry = { ...created, onToggle: item.onToggle };
        extraSwitchMap.set(item.id, entry);
        extraTogglesRows.append(entry.row);
      }
      entry.setChecked(item.checked);
    }
    if (matchedExisting !== prevSize) {
      const seen = new Set(list.map((item) => item.id));
      for (const [id, entry] of extraSwitchMap) {
        if (!seen.has(id)) {
          entry.row.remove();
          extraSwitchMap.delete(id);
        }
      }
    }
  };

  const syncPopover = (): void => {
    if (!latestState) {
      return;
    }
    const state = latestState;
    const shields = state.shields ?? DEFAULT_CONTENT_SHIELD_STATE;
    const { total, buckets, breakdownText } = latestSummary;
    const showChips = !state.revealAllActive && buckets.length > 0;

    setTextIfChanged(popTitle, latestPopTitle);
    popSub.hidden = latestPopSub.length === 0;
    if (latestPopSub) {
      setTextIfChanged(popSub, latestPopSub);
    }
    popChips.sync(showChips, buckets, breakdownText);
    syncRevealButton(popRevealBtn, !state.revealAllActive && total === 0, state.revealAllActive);

    popPausedNote.hidden = !state.revealAllActive;
    popMatchNote.hidden = !state.matchPrimary;
    syncExtraToggles(state.extraToggles);
    setPresenceAttr(extraTogglesRows, 'data-paused', state.revealAllActive);

    if (presetRow) {
      const matchedPreset = detectContentShieldPreset(shields);
      presetRow.setValue(
        !state.revealAllActive && matchedPreset !== 'custom' ? matchedPreset : null,
      );
    }
    if (popRows) {
      setPresenceAttr(popRows, 'data-paused', state.revealAllActive);
      mediaRow?.setValue(shields.mediaMode);
      linkRow?.setValue(shields.linkMode);
      emojiRow?.setValue(shields.emojiMode);
      tagOnlyRow?.setChecked(shields.hideTagOnly);
      mentionSpamRow?.setChecked(shields.limitMentions);
      minWordsRow?.setValue(shields.minWords);
    }
    popoverDirty = false;
  };

  const activeTriggerEl = (): HTMLButtonElement | null => {
    if (popoverAnchor === 'bar') {
      return bar?.modeBtn ?? null;
    }
    if (popoverAnchor === 'dock') {
      return dockTrigger;
    }
    return null;
  };

  const positionPopover = (anchor: 'bar' | 'dock', knownDockBottomPx?: number): void => {
    const vw = view.innerWidth || 1280;
    const vh = view.innerHeight || 720;
    const trigger = anchor === 'bar' && bar ? bar.modeBtn : dockTrigger;
    const rect = trigger.getBoundingClientRect();
    const hasRect = rect.width > 0 && rect.height > 0;
    const rightPx = hasRect ? clampNumber(Math.round(vw - rect.right), 16, vw - 16) : 20;
    popover.style.right = `${rightPx}px`;

    const spaceBelow = hasRect ? vh - rect.bottom : vh;
    const placeUp = anchor === 'dock' || (hasRect && spaceBelow < 360 && rect.top > spaceBelow);
    if (placeUp) {
      const gap = anchor === 'dock' ? 10 : 8;
      const fallbackBottom =
        (knownDockBottomPx ?? computeDockBottomPx(doc, config.dockObstacleSelector)) + 46;
      const bottomPx = hasRect
        ? clampNumber(Math.round(vh - rect.top + gap), 16, vh - 16)
        : fallbackBottom;
      setAttrIfChanged(popover, 'data-placement', 'up');
      popover.style.top = 'auto';
      popover.style.bottom = `${bottomPx}px`;
    } else {
      setAttrIfChanged(popover, 'data-placement', 'down');
      popover.style.bottom = 'auto';
      popover.style.top = `${hasRect ? clampNumber(Math.round(rect.bottom + 8), 16, vh - 16) : 64}px`;
    }
  };

  const onOutsidePointerDown = (event: PointerEvent): void => {
    const target = event.target;
    const trigger = activeTriggerEl();
    if (trigger && isDomNode(target) && !popover.contains(target) && !trigger.contains(target)) {
      setPopoverAnchor(null);
    }
  };

  const onEscapeKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      const triggerToFocus = activeTriggerEl();
      setPopoverAnchor(null);
      triggerToFocus?.focus();
    }
  };

  const onBarScrollOrResize = (): void => {
    if (popoverAnchor === 'bar') {
      setPopoverAnchor(null);
    }
  };

  const setPopoverAnchor = (nextAnchor: 'bar' | 'dock' | null): void => {
    if (popoverAnchor === nextAnchor) {
      return;
    }
    const prevAnchor = popoverAnchor;
    const wasOpen = prevAnchor !== null;
    popoverAnchor = nextAnchor;
    const isOpen = nextAnchor !== null;

    if (nextAnchor !== null) {
      // Perform geometry reads BEFORE style/attribute writes to avoid forced synchronous reflow.
      const dockBottomPx =
        nextAnchor === 'dock' ? computeDockBottomPx(doc, config.dockObstacleSelector) : undefined;
      if (dockBottomPx !== undefined) {
        const nextBottom = `${dockBottomPx}px`;
        if (dock.style.bottom !== nextBottom) {
          dock.style.bottom = nextBottom;
        }
      }
      positionPopover(nextAnchor, dockBottomPx);
      syncHostScheme();
      if (popoverDirty) {
        syncPopover();
      }
    }
    popover.hidden = !isOpen;
    if (bar) {
      setBoolAttr(bar.modeBtn, 'aria-expanded', nextAnchor === 'bar');
    }
    setBoolAttr(dockTrigger, 'aria-expanded', nextAnchor === 'dock');

    if (isOpen && !wasOpen) {
      doc.addEventListener('pointerdown', onOutsidePointerDown, true);
      doc.addEventListener('keydown', onEscapeKey, true);
    } else if (!isOpen && wasOpen) {
      doc.removeEventListener('pointerdown', onOutsidePointerDown, true);
      doc.removeEventListener('keydown', onEscapeKey, true);
    }
    if (nextAnchor === 'bar' && prevAnchor !== 'bar') {
      view.addEventListener('scroll', onBarScrollOrResize, { passive: true });
      view.addEventListener('resize', onBarScrollOrResize, { passive: true });
    } else if (nextAnchor !== 'bar' && prevAnchor === 'bar') {
      view.removeEventListener('scroll', onBarScrollOrResize);
      view.removeEventListener('resize', onBarScrollOrResize);
    }
  };

  // 5. Whimsical FLIP morph animation between top bar <-> lower-right dock (bar-and-dock mode).
  let isDocked = isFloatingOnly;
  let activeDockAnim: Animation | undefined;
  let activeBarAnim: Animation | undefined;
  let badgeAnim: Animation | undefined;
  let lastCount = -1;

  const cancelFlightAnimations = (): void => {
    activeDockAnim?.cancel();
    activeDockAnim = undefined;
    activeBarAnim?.cancel();
    activeBarAnim = undefined;
  };

  const setDocked = (nextDocked: boolean, animate = true, knownBarRect?: DOMRectReadOnly): void => {
    if (!bar || nextDocked === isDocked) {
      return;
    }
    isDocked = nextDocked;
    cancelFlightAnimations();

    const shouldAnimate = animate && !prefersReducedMotion();

    if (nextDocked) {
      const fromRect = shouldAnimate ? (knownBarRect ?? bar.root.getBoundingClientRect()) : null;
      syncDockBottom();
      setPopoverAnchor(null);
      dock.hidden = Boolean(doc.fullscreenElement);
      bar.root.classList.add('fs-rf-bar--docked');

      if (shouldAnimate && !dock.hidden && fromRect && fromRect.width > 0) {
        const toRect = dock.getBoundingClientRect();
        if (toRect.width > 0 && toRect.height > 0) {
          const vh = view.innerHeight || 800;
          const clampedTop = clampNumber(fromRect.top, 12, vh * 0.35);
          const dx = fromRect.left + fromRect.width / 2 - (toRect.left + toRect.width / 2);
          const dy = clampedTop + fromRect.height / 2 - (toRect.top + toRect.height / 2);
          const sx = clampNumber(fromRect.width / toRect.width, 1.08, 2.3);
          const sy = clampNumber(fromRect.height / toRect.height, 0.9, 1.45);
          activeDockAnim = startAnimation(
            dock,
            [
              {
                transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy}) rotate(0deg)`,
                opacity: 0.92,
              },
              {
                transform: `translate(${dx * 0.28}px, ${dy * 0.42 - 18}px) scale(0.94, 0.94) rotate(-2.4deg)`,
                opacity: 1,
                offset: 0.56,
              },
              {
                transform: 'translate(0px, 3px) scale(1.04, 0.97) rotate(0.8deg)',
                opacity: 1,
                offset: 0.84,
              },
              {
                transform: 'translate(0px, 0px) scale(1, 1) rotate(0deg)',
                opacity: 1,
              },
            ],
            {
              duration: 460,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            },
            (finished) => {
              if (activeDockAnim === finished) {
                activeDockAnim = undefined;
              }
            },
          );
        }
      }
      return;
    }

    const fromRect = shouldAnimate ? dock.getBoundingClientRect() : null;
    setPopoverAnchor(null);
    dock.hidden = true;
    bar.root.classList.remove('fs-rf-bar--docked');

    if (shouldAnimate && fromRect && fromRect.width > 0) {
      const toRect = knownBarRect ?? bar.root.getBoundingClientRect();
      if (toRect.width > 0 && toRect.height > 0) {
        const dx = fromRect.left + fromRect.width / 2 - (toRect.left + toRect.width / 2);
        const dy = fromRect.top + fromRect.height / 2 - (toRect.top + toRect.height / 2);
        const sx = clampNumber(fromRect.width / toRect.width, 0.35, 0.85);
        const sy = clampNumber(fromRect.height / toRect.height, 0.72, 1.15);
        activeBarAnim = startAnimation(
          bar.root,
          [
            {
              transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy}) rotate(2deg)`,
              opacity: 0.9,
            },
            {
              transform: `translate(${dx * 0.25}px, ${dy * 0.38 - 16}px) scale(0.96, 1.03) rotate(-1deg)`,
              opacity: 1,
              offset: 0.58,
            },
            {
              transform: 'translate(0px, -3px) scale(1.015, 1.02) rotate(0deg)',
              opacity: 1,
              offset: 0.85,
            },
            {
              transform: 'translate(0px, 0px) scale(1, 1) rotate(0deg)',
              opacity: 1,
            },
          ],
          {
            duration: 480,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          },
          (finished) => {
            if (activeBarAnim === finished) {
              activeBarAnim = undefined;
            }
          },
        );
      }
    }
  };

  let observer: IntersectionObserver | undefined;
  const IO = view.IntersectionObserver ?? globalThis.IntersectionObserver;
  if (bar && typeof IO === 'function') {
    const observedBar = bar.root;
    let hasObservedInitial = false;
    observer = new IO(
      (entries) => {
        const entry = entries.at(-1);
        if (!entry) {
          return;
        }
        const animate = hasObservedInitial;
        hasObservedInitial = true;
        if (
          !observedBar.isConnected ||
          entry.boundingClientRect.width <= 0 ||
          entry.boundingClientRect.height <= 0
        ) {
          setPopoverAnchor(null);
          setDocked(false, false);
          return;
        }
        if (entry.isIntersecting) {
          setDocked(false, animate, entry.boundingClientRect);
        } else if (entry.boundingClientRect.bottom <= 8) {
          setDocked(true, animate, entry.boundingClientRect);
        }
      },
      { threshold: 0 },
    );
    observer.observe(observedBar);
  }

  // Hide the floating dock cleanly whenever a video enters fullscreen playback.
  const onFullscreenChange = (): void => {
    if (doc.fullscreenElement) {
      setPopoverAnchor(null);
      dock.hidden = true;
    } else if (isDocked) {
      dock.hidden = false;
    }
  };
  doc.addEventListener('fullscreenchange', onFullscreenChange);

  // 6. Reactive state sync for expanded top bar, floating dock, and shared popover.
  const update = (state: ScopeFilterInstrumentState): void => {
    const summary = state.revealAllActive ? EMPTY_HIDDEN_SUMMARY : summarizeHiddenReasons(state);
    latestState = state;
    latestSummary = summary;
    const { total, buckets, breakdownText } = summary;
    const noun = total === 1 ? nounSingular : nounPlural;

    let leadText: string;
    let badgeText: string;
    let badgeMuted: boolean;
    let tooltipText: string;

    if (state.revealAllActive) {
      leadText = 'Paused';
      badgeText = 'All';
      badgeMuted = true;
      latestPopTitle = `${scopeTitle} shields paused`;
      latestPopSub = `Showing all ${nounPlural}`;
      tooltipText = `${scopeTitle} shields paused — click to adjust ${scopeTitleLower} filters`;
    } else if (total > 0) {
      leadText = 'Filtered';
      badgeText = String(total);
      badgeMuted = false;
      latestPopTitle = `Filtered ${total} ${noun}`;
      latestPopSub = '';
      tooltipText = `Filtered ${total} ${noun} (${breakdownText}) — click to adjust ${scopeTitleLower} filters`;
    } else if (state.hasHideRule) {
      leadText = 'Filtered';
      badgeText = '0';
      badgeMuted = true;
      latestPopTitle = `${scopeTitle} shields active`;
      latestPopSub = `0 ${nounPlural} hidden so far`;
      tooltipText = `${scopeTitle} shields active (0 hidden) — click to adjust ${scopeTitleLower} filters`;
    } else {
      leadText = 'Filters';
      badgeText = 'Off';
      badgeMuted = true;
      latestPopTitle = `${scopeTitle} filters`;
      latestPopSub = patchShields
        ? 'Pick a preset or toggle shields below'
        : 'Toggle filters below to clean up this view';
      tooltipText = `Click to configure ${scopeTitleLower} filters`;
    }

    bar?.status.sync(leadText, badgeText, badgeMuted);
    dockStatus.sync(leadText, badgeText, badgeMuted);
    if (dockTrigger.title !== tooltipText) {
      dockTrigger.title = tooltipText;
    }
    setAttrIfChanged(dockTrigger, 'aria-label', tooltipText);

    if (bar) {
      bar.chips.sync(!state.revealAllActive && buckets.length > 0, buckets, breakdownText);
      syncRevealButton(bar.revealBtn, !state.revealAllActive && total === 0, state.revealAllActive);
      const modeLabel = formatModeTriggerLabel(state);
      setTextIfChanged(bar.modeText, modeLabel);
      setAttrIfChanged(bar.modeBtn, 'aria-label', `${scopeTitle} filter settings: ${modeLabel}`);
    }

    // Subtle badge pop when filtered count ticks up while docked.
    if (
      isDocked &&
      !state.revealAllActive &&
      lastCount >= 0 &&
      total > lastCount &&
      !prefersReducedMotion()
    ) {
      badgeAnim?.cancel();
      badgeAnim = startAnimation(
        dockStatus.badge,
        [
          { transform: 'scale(1)' },
          { transform: 'scale(1.22)', offset: 0.45 },
          { transform: 'scale(1)' },
        ],
        { duration: 240, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' },
        (finished) => {
          if (badgeAnim === finished) {
            badgeAnim = undefined;
          }
        },
      );
    }
    lastCount = total;

    if (popoverAnchor === null) {
      popoverDirty = true;
    } else {
      syncPopover();
    }
  };

  const dispose = (): void => {
    doc.removeEventListener('fullscreenchange', onFullscreenChange);
    observer?.disconnect();
    observer = undefined;
    setPopoverAnchor(null);
    cancelFlightAnimations();
    badgeAnim?.cancel();
    badgeAnim = undefined;
    extraSwitchMap.clear();
    latestState = null;
    popover.remove();
    bar?.root.remove();
    dock.remove();
    releaseStyle();
  };

  return {
    root: bar?.root ?? dock,
    dock,
    update,
    dispose,
  };
}
