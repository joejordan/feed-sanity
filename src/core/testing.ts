import type { Store } from './storage';

/** Reactive in-memory `Store` implementation for core unit tests. */
export function inMemoryStore(initial: Record<string, unknown> = {}): Store {
  const data = new Map<string, unknown>(Object.entries(initial));
  const listeners = new Map<string, Set<(oldValue: unknown, newValue: unknown) => void>>();
  return {
    get: (key) => Promise.resolve(data.get(key)),
    set: (key, value) => {
      const prev = data.get(key);
      data.set(key, value);
      for (const listener of [...(listeners.get(key) ?? [])]) {
        listener(prev, value);
      }
      return Promise.resolve();
    },
    onChange: (key, listener) => {
      let bucket = listeners.get(key);
      if (!bucket) {
        bucket = new Set();
        listeners.set(key, bucket);
      }
      bucket.add(listener);
      return () => {
        bucket.delete(listener);
        if (bucket.size === 0) {
          listeners.delete(key);
        }
      };
    },
  };
}

/**
 * Simulates browser-enforced strict Trusted Types CSP (`require-trusted-types-for 'script'`)
 * in unit tests by throwing on `innerHTML`, `outerHTML`, and `insertAdjacentHTML` writes.
 * Returns a cleanup callback restoring original property descriptors.
 */
export function enforceStrictTrustedTypes(): () => void {
  const origInner = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  const origOuter = Object.getOwnPropertyDescriptor(Element.prototype, 'outerHTML');
  const origInsert = Element.prototype.insertAdjacentHTML;
  const origShadowInner =
    typeof ShadowRoot === 'undefined'
      ? undefined
      : Object.getOwnPropertyDescriptor(ShadowRoot.prototype, 'innerHTML');

  const deny = (): never => {
    throw new TypeError("This document requires 'TrustedHTML' assignment.");
  };

  Object.defineProperty(Element.prototype, 'innerHTML', {
    ...(origInner?.get ? { get: origInner.get } : {}),
    set: deny,
    configurable: true,
  });
  Object.defineProperty(Element.prototype, 'outerHTML', {
    ...(origOuter?.get ? { get: origOuter.get } : {}),
    set: deny,
    configurable: true,
  });
  Element.prototype.insertAdjacentHTML = deny;
  if (typeof ShadowRoot !== 'undefined') {
    Object.defineProperty(ShadowRoot.prototype, 'innerHTML', {
      ...(origShadowInner?.get ? { get: origShadowInner.get } : {}),
      set: deny,
      configurable: true,
    });
  }

  return () => {
    if (origInner) {
      Object.defineProperty(Element.prototype, 'innerHTML', origInner);
    }
    if (origOuter) {
      Object.defineProperty(Element.prototype, 'outerHTML', origOuter);
    }
    Element.prototype.insertAdjacentHTML = origInsert;
    if (typeof ShadowRoot !== 'undefined' && origShadowInner) {
      Object.defineProperty(ShadowRoot.prototype, 'innerHTML', origShadowInner);
    }
  };
}
