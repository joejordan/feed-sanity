// Passive observer for Meta Comet / Haste's internal `__debug.modulesMap`
// module loader. Shared across Meta Comet sites (Facebook and Instagram).
// Runs in the page's own world, so it imports only generic React types/helpers.
//
// Calling `requireLazy` at `document_start` can execute a module factory before
// inline ServerJS populates `qex` / `justknobx` / `gkx` keys, crashing Comet
// boot (see invariant #11799). Wrapping uninitialized factories inside
// `require('__debug').modulesMap` instead observes modules passively the
// instant the host initializes them.

import type { AnyFunction, Loose } from '../react';
import { isObject, loadModule } from '../react';

export type { AnyFunction, Loose };
export { isObject };

export interface PageLoader {
  readonly require?: unknown;
  readonly requireLazy?: unknown;
}

export interface ModuleRecord {
  readonly name: string;
  readonly exports: Record<string, unknown>;
  readonly loaded?: unknown;
  readonly entry?: Record<string, unknown> | undefined;
}

export type RequireLazy = (
  deps: readonly string[],
  callback: (...modules: unknown[]) => void,
) => unknown;

const BOOT_POLL_MS = 10;
const LAZY_POLL_MS = 500;
const MAX_LOADER_WAIT_MS = 15_000;

/** Reads Meta Comet's internal module registry from `require('__debug').modulesMap`, if available. */
export function readModulesMap(loader: PageLoader): Loose | undefined {
  const debug = loadModule(loader, '__debug');
  const map = isObject(debug) ? debug.modulesMap : undefined;
  return isObject(map) ? map : undefined;
}

/** Reads one module entry object from `require('__debug').modulesMap[name]`, if present. */
export function readModuleEntry(loader: PageLoader, name: string): Loose | undefined {
  const map = readModulesMap(loader);
  const entry = map ? map[name] : undefined;
  return isObject(entry) ? entry : undefined;
}

/** Writes `value` onto `target[key]` when writable, returning whether the property holds `value`. */
export function writeProp(target: Loose, key: string, value: unknown): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor === undefined || descriptor.writable !== true) {
    return false;
  }
  if (target[key] === value) {
    return true;
  }
  try {
    target[key] = value;
    return true;
  } catch {
    return false;
  }
}

export interface ObserveModulesOptions {
  /** Called once if the observer falls back from `__debug.modulesMap` to `requireLazy`. */
  readonly onRequireLazy?: () => void;
}

/**
 * Passively observes one or more Meta Comet modules by name and invokes
 * `onCapture(record)` once each module's factory finishes initializing.
 * Never forces early module initialization via `requireLazy` while Comet is
 * still booting. Returns a stop function that halts polling.
 */
export function observeModules(
  loader: PageLoader,
  names: readonly string[],
  onCapture: (record: ModuleRecord) => void,
  options: ObserveModulesOptions = {},
): () => void {
  const targets = [...new Set(names)];
  const captured = new Set<string>();
  const wrappedFactories = new WeakSet<Loose>();
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let pollIntervalMs = 0;
  const deadline = Date.now() + MAX_LOADER_WAIT_MS;
  let stopped = false;

  const stopPolling = (): void => {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
      pollIntervalMs = 0;
    }
  };

  const deliver = (name: string, exportsObj: unknown, entry?: Loose): void => {
    const hasExportsObj = isObject(exportsObj);
    const hasDefaultEntry = Boolean(entry && typeof entry.defaultExport === 'function');
    const hasFunctionExport = typeof exportsObj === 'function';
    if (
      stopped ||
      captured.has(name) ||
      (!hasExportsObj && !hasDefaultEntry && !hasFunctionExport)
    ) {
      return;
    }
    captured.add(name);
    onCapture({
      name,
      exports: hasExportsObj ? exportsObj : {},
      loaded: exportsObj,
      entry,
    });
    if (captured.size >= targets.length) {
      stopPolling();
    }
  };

  const scanMap = (): { hasMap: boolean; allWrapped: boolean } => {
    const map = readModulesMap(loader);
    if (!map) {
      return { hasMap: false, allWrapped: false };
    }
    let allWrapped = true;
    for (const name of targets) {
      if (captured.has(name)) {
        continue;
      }
      const entry = map[name];
      if (!isObject(entry) || entry.hasError === true) {
        allWrapped = false;
        continue;
      }
      const hasExport =
        isObject(entry.exports) ||
        typeof entry.exports === 'function' ||
        typeof entry.defaultExport === 'function';
      if (hasExport && (entry.factoryFinished === true || entry.factoryFinished === undefined)) {
        deliver(name, entry.exports, entry);
        continue;
      }
      if (typeof entry.factory === 'function') {
        if (!wrappedFactories.has(entry)) {
          const desc = Object.getOwnPropertyDescriptor(entry, 'factory');
          if (desc?.writable === true) {
            wrappedFactories.add(entry);
            const origFactory = entry.factory as AnyFunction;
            entry.factory = function wrappedFactory(this: unknown, ...args: unknown[]): unknown {
              const result = origFactory.apply(this, args);
              if (stopped || captured.has(name)) {
                return result;
              }
              let exp: Loose | undefined;
              if (isObject(entry.exports)) {
                exp = entry.exports;
              } else if (isObject(args[6])) {
                exp = args[6];
              }
              if (exp && Object.keys(exp).length > 0) {
                deliver(name, exp, entry);
              }
              // Haste may finalize `entry.exports` / `entry.defaultExport` after
              // `factory` returns; re-scan in a microtask only if still uncaptured.
              if (!stopped && !captured.has(name)) {
                queueMicrotask(() => {
                  if (!stopped && !captured.has(name)) {
                    scanMap();
                  }
                });
              }
              return result;
            };
          } else {
            allWrapped = false;
          }
        }
      } else {
        allWrapped = false;
      }
    }
    return { hasMap: true, allWrapped };
  };

  const tryRequireLazy = (): boolean => {
    if (
      typeof loader.require === 'function' ||
      typeof loader.requireLazy !== 'function' ||
      typeof document === 'undefined' ||
      document.readyState !== 'complete'
    ) {
      return false;
    }
    options.onRequireLazy?.();
    const requireLazy = loader.requireLazy as RequireLazy;
    for (const name of targets) {
      if (captured.has(name)) {
        continue;
      }
      try {
        requireLazy([name], (loaded) => {
          deliver(name, loaded);
        });
      } catch {
        // Ignore missing modules in synthetic or partial environments.
      }
    }
    return true;
  };

  const ensurePoll = (intervalMs: number): void => {
    if (stopped || captured.size >= targets.length || pollIntervalMs === intervalMs) {
      return;
    }
    stopPolling();
    pollIntervalMs = intervalMs;
    pollTimer = setInterval(tick, intervalMs);
  };

  const tick = (): void => {
    if (stopped || captured.size >= targets.length) {
      stopPolling();
      return;
    }
    const { hasMap, allWrapped } = scanMap();
    if (hasMap) {
      if (allWrapped) {
        stopPolling();
      } else {
        // Poll quickly while Comet boots, then fall back to a light interval
        // for modules registered lazily on later route transitions.
        ensurePoll(Date.now() < deadline ? BOOT_POLL_MS : LAZY_POLL_MS);
      }
      return;
    }
    if (tryRequireLazy() || Date.now() >= deadline) {
      stopPolling();
      return;
    }
    ensurePoll(BOOT_POLL_MS);
  };

  tick();

  return () => {
    stopped = true;
    stopPolling();
  };
}
