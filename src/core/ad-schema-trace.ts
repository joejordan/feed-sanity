// Framework-agnostic, keys-only ad-schema trace allowlist and Web Component
// ancestor inspector shared across MAIN-world page scripts (React, Polymer,
// Shreddit) and `element-forensics.ts`. Zero React coupling, zero prop values.

import { isPlainObject } from './bridge-protocol';

export interface PageWorldElementTrace {
  readonly componentChain: readonly { readonly depth: number; readonly name: string }[];
  readonly adSchemaKeysPresent: readonly string[];
}

/** Static allowlist of known ad/sponsored/promoted object keys (keys only — NEVER values). */
export const AD_SCHEMA_KEY_ALLOWLIST = new Set<string>([
  'sponsored_data',
  'sponsoredData',
  'isSponsored',
  'is_sponsored',
  'is_promoted',
  'isPromoted',
  'promotedMetadata',
  'promoted_metadata',
  'promoted_content',
  'promotedContent',
  'promotedContentAdvertiser',
  'ad_id',
  'adId',
  'ad_token',
  'ad_action',
  'adClient',
  'adSlot',
  'adSlotRenderer',
  'promotedSparklesWebRenderer',
  'inFeedAdLayoutRenderer',
  'adLayoutMetadataSpec',
  'branded_content',
  'paid_partnership',
  'paid_partnership_info',
  'injected',
  'product_type',
  'tracking_token',
]);

export const SAFE_COMPONENT_NAME = /^[A-Za-z0-9_$./-]{1,64}$/;
export const MAX_TRACE_DEPTH = 15;
export const MAX_TRACE_COMPONENTS = 12;
export const MAX_TRACE_AD_KEYS = 16;
export const MAX_TRACE_OBJECTS_VISITED = 128;

const SKIP_TRACE_KEYS = new Set(['children', '_owner', '_store', 'ref', 'key']);

export interface AdSchemaWalkState {
  readonly seen: Set<object>;
  remaining: number;
}

/**
 * Collects ONLY keys matching `AD_SCHEMA_KEY_ALLOWLIST` from an object and up to
 * `maxDepth` levels of nested plain objects (cycle-safe and budgeted). Never reads
 * or emits property values.
 */
export function collectAdSchemaKeys(
  value: unknown,
  out: Set<string>,
  maxDepth = 2,
  state: AdSchemaWalkState = { seen: new Set<object>(), remaining: MAX_TRACE_OBJECTS_VISITED },
): void {
  const walk = (node: unknown, depth: number): void => {
    if (
      !isPlainObject(node) ||
      depth > maxDepth ||
      out.size >= MAX_TRACE_AD_KEYS ||
      state.remaining <= 0 ||
      state.seen.has(node) ||
      'nodeType' in node
    ) {
      return;
    }
    state.seen.add(node);
    state.remaining--;
    let inspected = 0;
    for (const key of Object.keys(node)) {
      if (inspected >= 48 || out.size >= MAX_TRACE_AD_KEYS || state.remaining <= 0) {
        break;
      }
      inspected++;
      if (SKIP_TRACE_KEYS.has(key)) {
        continue;
      }
      if (AD_SCHEMA_KEY_ALLOWLIST.has(key)) {
        out.add(key);
      }
      if (depth < maxDepth) {
        const child = node[key];
        if (isPlainObject(child)) {
          walk(child, depth + 1);
        }
      }
    }
  };
  walk(value, 0);
}

/**
 * Shared keys-only custom-element (Web Components / Polymer / Shreddit) ancestor
 * inspector for Diagnostics Phase 2. Pierces open Shadow Roots safely across
 * realms and lets each site inspect custom-element host properties via `visit`.
 */
export function inspectCustomElementStructure(
  element: Element,
  visit: (cur: Element, adKeys: Set<string>, walkState: AdSchemaWalkState) => void,
): PageWorldElementTrace | null {
  const componentChain: { readonly depth: number; readonly name: string }[] = [];
  const adKeys = new Set<string>();
  const walkState: AdSchemaWalkState = {
    seen: new Set<object>(),
    remaining: MAX_TRACE_OBJECTS_VISITED,
  };
  let cur: Element | null = element;
  for (let depth = 0; depth <= MAX_TRACE_DEPTH && cur; depth++) {
    const tag = cur.localName;
    if (
      tag.includes('-') &&
      SAFE_COMPONENT_NAME.test(tag) &&
      componentChain.length < MAX_TRACE_COMPONENTS
    ) {
      componentChain.push({ depth, name: tag });
    }
    visit(cur, adKeys, walkState);
    const root = cur.getRootNode();
    cur =
      cur.parentElement ??
      (root && root.nodeType === 11 && 'host' in root ? (root as ShadowRoot).host : null);
  }
  if (componentChain.length === 0 && adKeys.size === 0) {
    return null;
  }
  return {
    componentChain,
    adSchemaKeysPresent: [...adKeys].sort(),
  };
}
