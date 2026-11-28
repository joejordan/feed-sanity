// Cycle-safe, depth- and node-bounded JSON graph walker and tolerant payload
// parser shared by MAIN-world site interceptors (`x`, `instagram`, `reddit`)
// and SSR hydration scanners.

import { isObject } from './react';

const META_JSON_PREFIX = 'for (;;);';

/** Strips Meta's anti-XSSI `for (;;);` prefix if present. */
export function stripMetaJsonPrefix(raw: string): string {
  return raw.startsWith(META_JSON_PREFIX) ? raw.slice(META_JSON_PREFIX.length) : raw;
}

/**
 * Parses a JSON response body that may carry Meta's `for (;;);` prefix and/or
 * newline-delimited JSON (NDJSON) chunks, returning all successfully parsed
 * values without throwing.
 */
export function parseJsonPayloads(raw: string, allowNdjson = true): unknown[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }
  const cleaned = stripMetaJsonPrefix(trimmed);
  try {
    return [JSON.parse(cleaned)];
  } catch {
    if (!allowNdjson || !cleaned.includes('\n')) {
      return [];
    }
    const results: unknown[] = [];
    for (const line of cleaned.split('\n')) {
      const part = line.trim();
      if (!part) {
        continue;
      }
      try {
        results.push(JSON.parse(stripMetaJsonPrefix(part)));
      } catch {
        // Skip non-JSON streamed chunks.
      }
    }
    return results;
  }
}

export interface WalkJsonOptions<Ctx = undefined, NodeCtx = Ctx> {
  /** Maximum object/array nesting depth (defaults to 12). */
  readonly maxDepth?: number;
  /** Maximum distinct object/array nodes to visit (defaults to 5000). */
  readonly maxNodes?: number;
  /** Property keys whose subtrees are never descended into. */
  readonly skipKeys?: ReadonlySet<string>;
  /** Initial inherited context passed to `visit`. */
  readonly initialContext?: Ctx;
  /**
   * Computes the context propagated to a child object/array property `key`
   * of `parent` from the value returned by `visit(parent, ctx, depth)`.
   * When omitted, `parent`'s incoming `ctx` is inherited unchanged.
   */
  readonly childContext?: (key: string, nodeCtx: NodeCtx, parent: Record<string, unknown>) => Ctx;
}

/**
 * Walks an arbitrary JSON value depth-first, invoking `visit` on every plain
 * object (non-array record) while defending against cycles, deep nesting, and
 * oversized payloads. Returns the number of visited object/array nodes.
 */
export function walkJsonObject<Ctx = undefined, NodeCtx = Ctx>(
  root: unknown,
  visit: (node: Record<string, unknown>, ctx: Ctx, depth: number) => NodeCtx,
  options: WalkJsonOptions<Ctx, NodeCtx> = {},
): number {
  const { maxDepth = 12, maxNodes = 5000, skipKeys, initialContext, childContext } = options;
  let visited = 0;
  const seen = new Set<unknown>();

  const walk = (node: unknown, depth: number, ctx: Ctx): void => {
    if (visited >= maxNodes || !isObject(node) || seen.has(node)) {
      return;
    }
    seen.add(node);
    visited++;

    if (Array.isArray(node)) {
      if (depth >= maxDepth) {
        return;
      }
      for (const item of node) {
        if (visited >= maxNodes) {
          break;
        }
        if (isObject(item)) {
          walk(item, depth + 1, ctx);
        }
      }
      return;
    }

    const nodeCtx = visit(node, ctx, depth);

    if (depth >= maxDepth) {
      return;
    }
    for (const key of Object.keys(node)) {
      if (visited >= maxNodes) {
        break;
      }
      if (skipKeys?.has(key)) {
        continue;
      }
      const value = node[key];
      if (!isObject(value)) {
        continue;
      }
      const nextCtx = childContext ? childContext(key, nodeCtx, node) : ctx;
      walk(value, depth + 1, nextCtx);
    }
  };

  walk(root, 0, initialContext as Ctx);
  return visited;
}
