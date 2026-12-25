import type { Scope } from './scope';
import type { Store } from './storage';
import { createLogger } from './log';
import { isRecord } from './storage';

const log = createLogger('options');

export type OptionValue = boolean | number | string;

/** What a feature declares for each of its options. */
export interface OptionSpec {
  /** Heading the option appears under in the options dialog. */
  section: string;
  /** Optional card group heading inside `section` (e.g. `'Quick Shields'`, `'Home Feed'`). */
  group?: string;
  /** Optional sort order within its card group (lower comes first; unspecified preserves registration order). */
  order?: number;
  /** When true, tucked inside the card's collapsible "More options" disclosure drawer. */
  advanced?: boolean;
  /** When true, omitted from the generic section list because a custom panel embeds it. */
  hiddenInList?: boolean;
  /**
   * When true, settings backups leave this option out, on export and on import.
   * For values that make the page load something from the network, which a
   * shared backup must not slip in.
   */
  noBackup?: boolean;
  /**
   * When true, Diagnostics exports only non-identifying metadata (character / line count)
   * instead of the raw value. Freeform `multiline` and `noBackup` strings are also
   * treated as sensitive automatically.
   */
  sensitive?: boolean;
  /** Optional key of a boolean parent option; dims this row when the parent is off. */
  dependsOn?: string;
  /** Other sections that link to this option with a "See also" chip. */
  seeAlsoIn?: readonly string[];
  /** Optional search synonyms matched by unified Command Jump / Search. */
  keywords?: readonly string[];
  title: string;
  description: string;
  default: OptionValue;
  /**
   * Optional fallback reader used when this key has not been saved yet, so renamed
   * or consolidated options preserve legacy saved values until the user edits them.
   */
  migrate?: (saved: Readonly<Record<string, OptionValue>>) => OptionValue | undefined;
  /** For a text option: true when the value is several lines, such as a list. */
  multiline?: boolean;
  /**
   * For a text option: the values it can take, which the dialog offers as a
   * list to pick from. A saved value that is not one of them reads as the
   * default.
   */
  choices?: readonly OptionChoice[];
}

/** One value a choice option can take, and how the options dialog names it. */
export interface OptionChoice {
  value: string;
  label: string;
}

export type OptionSpecs = Record<string, OptionSpec>;

type Widen<T> = T extends boolean
  ? boolean
  : T extends number
    ? number
    : T extends string
      ? string
      : never;

/** The value type of each option, taken from the type of its default. */
export type OptionValues<S extends OptionSpecs> = { [K in keyof S]: Widen<S[K]['default']> };

/** The options store as one feature sees it: only its own keys, with their value types. */
export interface FeatureOptions<S extends OptionSpecs> {
  get: <K extends keyof S & string>(key: K) => OptionValues<S>[K];
  set: <K extends keyof S & string>(key: K, value: OptionValues<S>[K]) => Promise<void>;
  /** Applies multiple option updates atomically with one storage write and consistent watcher reads. */
  setMany: (patch: Partial<OptionValues<S>>) => Promise<void>;
  /**
   * Calls `listener` with the current value, then again after every change.
   * Returns a function that stops the calls.
   */
  watch: <K extends keyof S & string>(
    key: K,
    listener: (value: OptionValues<S>[K]) => void,
  ) => () => void;
}

/** The saved object: option key to value, for the options that were changed. */
type Saved = Record<string, OptionValue>;

/** True when `value` is one of the option's choices, or the option has none. */
const isChoice = (spec: OptionSpec, value: OptionValue): boolean =>
  !spec.choices || spec.choices.some((choice) => choice.value === value);

/** True when `value` matches `spec`'s expected primitive type, finiteness, and allowed choices. */
export function isValidOptionValue(spec: OptionSpec, value: unknown): value is OptionValue {
  if (
    value === undefined ||
    typeof value !== typeof spec.default ||
    (typeof value === 'number' && !Number.isFinite(value))
  ) {
    return false;
  }
  return isChoice(spec, value as OptionValue);
}

/** What the store holds under the storage key. Anything but an object reads as nothing saved. */
function asSaved(stored: unknown): Saved {
  return isRecord(stored) ? (stored as Saved) : {};
}

/**
 * Every feature's options, saved together as one object in the store.
 * A value that was never saved reads as the option's default.
 */
export class Options implements FeatureOptions<OptionSpecs> {
  readonly #store: Store;
  readonly #storageKey: string;
  readonly #specs = new Map<string, OptionSpec>();
  readonly #listeners = new Map<string, Set<(value: OptionValue) => void>>();
  #saved: Saved = {};
  /** Saves made here that storage has not finished writing. */
  #pendingSaves = 0;
  #followsStorage = false;
  #disposed = false;
  #unsubscribeStore: (() => void) | undefined;
  readonly #loaded = Promise.withResolvers<void>();

  constructor(store: Store, storageKey: string) {
    this.#store = store;
    this.#storageKey = storageKey;
  }

  register(specs: OptionSpecs): void {
    for (const [key, spec] of Object.entries(specs)) {
      if (this.#specs.has(key)) {
        throw new Error(`Option '${key}' is defined twice`);
      }
      if (!isChoice(spec, spec.default)) {
        throw new Error(`The default of option '${key}' is not one of its choices`);
      }
      this.#specs.set(key, spec);
    }
  }

  /** Every registered option as `[key, spec]`, in the order the features registered them. */
  list(): [string, OptionSpec][] {
    return [...this.#specs];
  }

  /**
   * Settles once `load` has first read the saved values. Until then every
   * option reads as its default, and a save would overwrite the stored ones.
   */
  get loaded(): Promise<void> {
    return this.#loaded.promise;
  }

  /** Reads the saved values, and from then on follows saves made in other tabs. */
  async load(): Promise<void> {
    this.#saved = asSaved(await this.#store.get(this.#storageKey));
    this.#loaded.resolve();
    if (this.#followsStorage || this.#disposed) {
      return;
    }
    this.#followsStorage = true;
    const stop = this.#store.onChange(this.#storageKey, (oldValue, newValue) => {
      this.#follow(asSaved(oldValue), asSaved(newValue));
    });
    if (typeof stop === 'function') {
      this.#unsubscribeStore = stop;
    }
  }

  /** Releases the storage change subscription and local listeners. */
  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#unsubscribeStore?.();
    this.#unsubscribeStore = undefined;
    this.#listeners.clear();
  }

  /**
   * A saved value of the wrong type, such as one from an import, reads as
   * the default, and so does one that is not among the option's choices.
   */
  get(key: string): OptionValue {
    const spec = this.#spec(key);
    const saved = Object.hasOwn(this.#saved, key) ? this.#saved[key] : undefined;
    if (isValidOptionValue(spec, saved)) {
      return saved;
    }
    if (saved === undefined && spec.migrate) {
      const migrated = spec.migrate(this.#saved);
      if (isValidOptionValue(spec, migrated)) {
        return migrated;
      }
    }
    return spec.default;
  }

  async set(key: string, value: OptionValue): Promise<void> {
    if (this.get(key) === value) {
      return;
    }
    this.#saved[key] = value;
    this.#emit(key);
    await this.#persist();
  }

  /**
   * Applies multiple option updates atomically: validates every key before
   * mutating, updates all changed keys before emitting watchers (so every
   * watcher reads the full new state), and performs a single storage write.
   */
  async setMany(patch: Readonly<Record<string, OptionValue | undefined>>): Promise<void> {
    const changed: [string, OptionValue][] = [];
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) {
        continue;
      }
      if (this.get(key) !== value) {
        changed.push([key, value]);
      }
    }
    if (changed.length === 0) {
      return;
    }
    for (const [key, value] of changed) {
      this.#saved[key] = value;
    }
    for (const [key, value] of changed) {
      // Skip if an earlier watcher already updated this key (its own set/setMany notified watchers).
      if (this.get(key) === value) {
        this.#emit(key);
      }
    }
    await this.#persist();
  }

  async #persist(): Promise<void> {
    this.#pendingSaves++;
    try {
      await this.#store.set(this.#storageKey, this.#saved);
    } finally {
      this.#pendingSaves--;
    }
  }

  watch(key: string, listener: (value: OptionValue) => void): () => void {
    this.#notify(key, listener, this.get(key));
    const listeners = this.#listeners.get(key) ?? new Set();
    this.#listeners.set(key, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  // The store reports every save, including the ones made here. Only the keys
  // a save changed are taken over, so a report that arrives late does not
  // undo a value set since. While a save from here is on its way, its values
  // are the newer ones and the report is ignored.
  #follow(before: Saved, after: Saved): void {
    if (this.#pendingSaves > 0) {
      return;
    }
    const changedKeys: string[] = [];
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[key] !== after[key]) {
        changedKeys.push(key);
      }
    }
    if (changedKeys.length === 0) {
      return;
    }
    // Snapshot every migrated option and every changed known option BEFORE mutating
    // `#saved` so simultaneous target + legacy key writes evaluate against the final state.
    const previousValues = new Map<string, OptionValue>();
    for (const [key, spec] of this.#specs) {
      if (spec.migrate) {
        previousValues.set(key, this.get(key));
      }
    }
    for (const key of changedKeys) {
      if (this.#specs.has(key) && !previousValues.has(key)) {
        previousValues.set(key, this.get(key));
      }
    }
    for (const key of changedKeys) {
      const value = after[key];
      if (value === undefined) {
        delete this.#saved[key];
      } else {
        this.#saved[key] = value;
      }
    }
    const toEmit: [string, OptionValue][] = [];
    for (const [key, previous] of previousValues) {
      const next = this.get(key);
      if (next !== previous) {
        toEmit.push([key, next]);
      }
    }
    for (const [key, next] of toEmit) {
      if (this.get(key) === next) {
        this.#emit(key);
      }
    }
  }

  #emit(key: string): void {
    const value = this.get(key);
    for (const listener of this.#listeners.get(key) ?? []) {
      // A listener that set the option again has already told the others
      // the newer value.
      if (this.get(key) !== value) {
        return;
      }
      this.#notify(key, listener, value);
    }
  }

  // A listener is feature code. If it throws, report it and carry on, so the
  // value is still saved and the other listeners still run.
  #notify(key: string, listener: (value: OptionValue) => void, value: OptionValue): void {
    try {
      listener(value);
    } catch (error) {
      log.error(`a listener for '${key}' failed`, error);
    }
  }

  #spec(key: string): OptionSpec {
    const spec = this.#specs.get(key);
    if (!spec) {
      throw new Error(`Unknown option '${key}'`);
    }
    return spec;
  }
}

/**
 * Watches `key` on `options` inside `scope`, skipping `options.watch`'s
 * synchronous initial emission so callers only react to subsequent changes.
 */
export function watchOptionChange<S extends OptionSpecs, K extends keyof S & string>(
  options: Pick<FeatureOptions<S>, 'watch'>,
  scope: Scope,
  key: K,
  listener: (value: OptionValues<S>[K]) => void,
): () => void {
  if (scope.disposed) {
    return () => undefined;
  }
  let ready = false;
  const stop = options.watch(key, (value) => {
    if (!ready) {
      return;
    }
    listener(value);
  });
  ready = true;
  return scope.add(stop);
}

/**
 * Ties a child `Scope` to an option's active state: creates the child scope and
 * invokes `activate` when `isActive(value)` becomes true, and disposes it when
 * `isActive(value)` becomes false (or when the parent `scope` disposes).
 */
export function watchOptionScope<S extends OptionSpecs, K extends keyof S & string>(
  options: Pick<FeatureOptions<S>, 'watch'>,
  scope: Scope,
  key: K,
  activate: (subScope: Scope, value: OptionValues<S>[K]) => void,
  isActive: (value: OptionValues<S>[K]) => boolean = (value) => value === true,
): () => void {
  if (scope.disposed) {
    return () => undefined;
  }
  let activeScope: Scope | undefined;
  const stop = options.watch(key, (value) => {
    const on = isActive(value);
    if (on && !activeScope) {
      activeScope = scope.child();
      activate(activeScope, value);
    } else if (!on && activeScope) {
      activeScope.dispose();
      activeScope = undefined;
    }
  });
  return scope.add(() => {
    stop();
    activeScope?.dispose();
    activeScope = undefined;
  });
}
