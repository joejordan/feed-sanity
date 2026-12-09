// Declarative Quick Toggle primitive: declare a built-in boolean filter rule
// once and automatically derive its `OptionSpec`, reactive `options.watch`
// binding, declaration-ordered built-in matcher, Stats for Nerds category, and
// pre-bound floating-dock popover switches (zero per-flush allocations).

import type { HiddenCategory } from '../../core/nerd-stats';
import type { OptionSpec, Options } from '../../core/options';
import type { Scope } from '../../core/scope';
import type { ScopeHideReason } from './page-tally';
import type { ScopeExtraToggleItem } from './scope-filter-bar';

export interface QuickToggleSpec<Item = unknown> {
  /** Short stable identifier for popover switch DOM/ARIA (e.g. `'sponsored'`, `'retruths'`). */
  readonly id: string;
  /** Registered option key (e.g. `'x_hide_sponsored'`, `'ts_hide_retruths'`). */
  readonly optionKey: string;
  /** Title displayed in Settings (and in the floating dock popover unless `dockLabel` overrides it). */
  readonly title: string;
  /** Optional concise label for the in-page floating dock popover (defaults to `title`). */
  readonly dockLabel?: string;
  /** Description displayed in Settings. */
  readonly description: string;
  /** Settings section (defaults to `'Filtering'`). */
  readonly section?: string;
  /** Settings card group (defaults to `'Quick Shields'`). */
  readonly group?: string;
  /** Optional Command Jump search synonyms. */
  readonly keywords?: readonly string[];
  /** Default boolean value (defaults to `false`). */
  readonly default?: boolean;
  /** Canonical chip bucket reason when this toggle hides an item (defaults to `'extra'`). */
  readonly reason?: ScopeHideReason;
  /** Stats for Nerds category when this toggle hides an item (defaults to `'other'`). */
  readonly statsCategory?: HiddenCategory;
  /** Optional item matcher evaluated by `group.match(item)` while enabled (omit for CSS-only / custom-classified toggles). */
  readonly matches?: (item: Item) => boolean;
}

export interface QuickToggleGroupHooks {
  /** Called whenever any toggle's boolean value changes after initial read. */
  readonly onChange: (optionKey: string, enabled: boolean) => void;
  /** Optional hook invoked right after a popover switch writes its toggled option (e.g. resuming pause). */
  readonly onAfterToggle?: (optionKey: string) => void;
}

export interface QuickToggleGroup<Item> {
  readonly isEnabled: (optionKey: string) => boolean;
  readonly hasActive: () => boolean;
  /** Returns the first active matching toggle's `reason` in declaration order (`'extra'` if omitted), or `null`. */
  readonly match: (item: Item) => ScopeHideReason | null;
  /** Returns the configured Stats for Nerds category for `reason`, if owned by this group. */
  readonly statsCategoryFor: (reason: ScopeHideReason) => HiddenCategory | undefined;
  /** Returns pre-bound popover switch descriptors kept in sync on every option change. */
  readonly dockItems: () => readonly ScopeExtraToggleItem[];
}

/** Generates `OptionSpec` entries for a list of declarative `QuickToggleSpec`s. */
export function buildQuickToggleOptionSpecs<Item>(
  specs: readonly QuickToggleSpec<Item>[],
): Record<string, OptionSpec> {
  const out: Record<string, OptionSpec> = {};
  for (const spec of specs) {
    out[spec.optionKey] = {
      section: spec.section ?? 'Filtering',
      group: spec.group ?? 'Quick Shields',
      title: spec.title,
      description: spec.description,
      ...(spec.keywords ? { keywords: spec.keywords } : {}),
      default: spec.default ?? false,
    };
  }
  return out;
}

/**
 * Binds declarative `QuickToggleSpec`s to `options` + `scope`, returning a
 * deterministic declaration-ordered matcher, option state reader, and pre-bound
 * popover switches with zero per-flush allocations.
 */
export function createQuickToggleGroup<Item>(
  options: Pick<Options, 'get' | 'set' | 'watch'>,
  scope: Scope,
  specs: readonly QuickToggleSpec<Item>[],
  hooks: QuickToggleGroupHooks,
): QuickToggleGroup<Item> {
  const active = new Set<QuickToggleSpec<Item>>();
  const byKey = new Map<string, QuickToggleSpec<Item>>();
  const categoryByReason = new Map<ScopeHideReason, HiddenCategory>();
  const dockItemsView: ScopeExtraToggleItem[] = [];
  let activeOrdered: QuickToggleSpec<Item>[] = [];

  const rebuildActiveOrder = (): void => {
    activeOrdered = specs.filter((spec) => active.has(spec));
  };

  for (const spec of specs) {
    byKey.set(spec.optionKey, spec);
    const reason = spec.reason ?? 'extra';
    if (spec.statsCategory && !categoryByReason.has(reason)) {
      categoryByReason.set(reason, spec.statsCategory);
    }
    const initial = options.get(spec.optionKey) === true;
    if (initial) {
      active.add(spec);
    }
    const item = {
      id: spec.id,
      label: spec.dockLabel ?? spec.title,
      checked: initial,
      onToggle: () => {
        void options.set(spec.optionKey, !active.has(spec));
        hooks.onAfterToggle?.(spec.optionKey);
      },
    };
    dockItemsView.push(item);

    scope.add(
      options.watch(spec.optionKey, (val) => {
        const next = val === true;
        if (next === active.has(spec)) {
          return;
        }
        if (next) {
          active.add(spec);
        } else {
          active.delete(spec);
        }
        item.checked = next;
        rebuildActiveOrder();
        hooks.onChange(spec.optionKey, next);
      }),
    );
  }
  rebuildActiveOrder();

  return {
    isEnabled: (optionKey) => {
      const spec = byKey.get(optionKey);
      return spec !== undefined && active.has(spec);
    },
    hasActive: () => active.size > 0,
    match: (item) => {
      for (const spec of activeOrdered) {
        if (spec.matches?.(item)) {
          return spec.reason ?? 'extra';
        }
      }
      return null;
    },
    statsCategoryFor: (reason) => categoryByReason.get(reason),
    dockItems: () => dockItemsView,
  };
}
