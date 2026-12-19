import { PageWatcher, pageWatcher } from './page-watcher';

/**
 * Resolves with the first element matching `selector`, waiting for it to be
 * added if the page does not have it yet. Content scripts start before the
 * document is parsed, so even <head> may be missing at first.
 *
 * It never gives up. Only wait for elements that are sure to appear.
 */
export function waitForElement(selector: string): Promise<Element> {
  return pageWatcher.waitForElement(selector);
}

const managedStyleListeners = new WeakMap<Document, Set<(styleId: string) => void>>();

/**
 * Subscribes to Feed Sanity stylesheet / visibility-rule insertions, updates, and
 * removals targeting `doc` (including ShadowRoots owned by `doc`). Used by
 * viewport-anchored UI (such as the floating filter dock) to recalibrate geometry
 * whenever settings hide or reveal host elements.
 */
export function onManagedStyleChange(
  doc: Document,
  listener: (styleId: string) => void,
): () => void {
  let set = managedStyleListeners.get(doc);
  if (!set) {
    set = new Set();
    managedStyleListeners.set(doc, set);
  }
  set.add(listener);
  return () => {
    const current = managedStyleListeners.get(doc);
    if (!current) {
      return;
    }
    current.delete(listener);
    if (current.size === 0) {
      managedStyleListeners.delete(doc);
    }
  };
}

/** Notifies subscribers that a Feed Sanity managed stylesheet/visibility rule changed in `doc`. */
export function notifyManagedStyleChange(doc: Document, styleId: string): void {
  const set = managedStyleListeners.get(doc);
  if (!set || set.size === 0) {
    return;
  }
  for (const listener of [...set]) {
    try {
      listener(styleId);
    } catch {
      // Keep style insertion/removal resilient to subscriber failures.
    }
  }
}

/**
 * Adds a style sheet to `root` (defaults to the main `document`, also accepts
 * same-origin iframe `Document`s and open `ShadowRoot`s). Does nothing if one
 * with this ID is already present in `root`.
 *
 * Returns a function that removes the style sheet again, for `scope.add`.
 * Before a document has a `<head>`, the sheet is added once it does.
 */
export function addStyle(
  id: string,
  css: string,
  root: Document | ShadowRoot = document,
): () => void {
  const selector = `#${CSS.escape(id)}`;
  if (root.nodeType !== Node.DOCUMENT_NODE) {
    if (root.querySelector(selector)) {
      return () => undefined;
    }
    const owner = root.ownerDocument ?? document;
    const style = owner.createElement('style');
    style.id = id;
    style.textContent = css;
    root.append(style);
    notifyManagedStyleChange(owner, id);
    let removed = false;
    return () => {
      if (removed) {
        return;
      }
      removed = true;
      style.remove();
      notifyManagedStyleChange(owner, id);
    };
  }
  const doc = root as Document;
  let removed = false;
  let style: HTMLStyleElement | undefined;
  let stopWait: (() => void) | undefined;
  const insert = (head: Element): void => {
    if (removed || doc.querySelector(selector)) {
      return;
    }
    style = doc.createElement('style');
    style.id = id;
    style.textContent = css;
    head.append(style);
    notifyManagedStyleChange(doc, id);
  };
  if (doc.head) {
    insert(doc.head);
  } else {
    const watcher = doc === document ? pageWatcher : new PageWatcher(undefined, doc);
    stopWait = watcher.watchOnce('head', (head) => {
      stopWait = undefined;
      insert(head);
      return true;
    });
  }
  return () => {
    if (removed) {
      return;
    }
    removed = true;
    stopWait?.();
    stopWait = undefined;
    if (style) {
      style.remove();
      style = undefined;
      notifyManagedStyleChange(doc, id);
    }
  };
}

/** The elements matching `selector` in `root`, including `root` itself. */
export function probe(root: Element, selector: string): Element[] {
  const self = root.matches(selector);
  if (root.childElementCount === 0) {
    return self ? [root] : [];
  }
  return self ? [root, ...root.querySelectorAll(selector)] : [...root.querySelectorAll(selector)];
}

/** True when `node` is a `ShadowRoot` (works across realms/DOM implementations). */
export function isShadowRoot(node: Node): node is ShadowRoot {
  return node.nodeType === Node.DOCUMENT_FRAGMENT_NODE && 'host' in node;
}

/** Returns the host `Element` when `node` lives inside a `ShadowRoot`, else `null`. */
export function shadowHostOf(node: Node): Element | null {
  const root = node.getRootNode();
  return isShadowRoot(root) ? root.host : null;
}

/** Like `ancestor.contains(node)`, but steps across open Shadow DOM boundaries. */
export function containsAcrossShadows(ancestor: Element, node: Node): boolean {
  let current: Node | null = node;
  while (current) {
    if (ancestor.contains(current)) {
      return true;
    }
    current = shadowHostOf(current);
  }
  return false;
}

/** Like `node.parentElement`, stepping out to the shadow host at a `ShadowRoot` boundary. */
export function parentAcrossShadows(node: Element): Element | null {
  return node.parentElement ?? shadowHostOf(node);
}

/** Like `element.closest(selector)`, stepping out across open Shadow DOM boundaries. */
export function closestAcrossShadows(element: Element, selector: string): Element | null {
  let current: Element | null = element;
  while (current) {
    const match = current.closest(selector);
    if (match) {
      return match;
    }
    current = shadowHostOf(current);
  }
  return null;
}

/**
 * Returns elements at viewport point `(px, py)` in front-to-back order, recursively
 * descending into open `ShadowRoot`s up to `maxDepth` levels. Fast-paths light-DOM
 * stacks with zero allocations when no hit hosts an open `ShadowRoot`.
 */
export function pierceElementsFromPoint(
  doc: Document,
  px: number,
  py: number,
  maxDepth = 4,
  shouldSkip?: (el: Element) => boolean,
): readonly Element[] {
  if (typeof doc.elementsFromPoint !== 'function') {
    return [];
  }
  const topHits = doc.elementsFromPoint(px, py);
  if (topHits.length === 0) {
    return topHits;
  }
  let hasShadowHost = false;
  for (const hit of topHits) {
    if (hit.shadowRoot && !shouldSkip?.(hit)) {
      hasShadowHost = true;
      break;
    }
  }
  if (!hasShadowHost) {
    return topHits;
  }

  const out: Element[] = [];
  const visited = new Set<Element>();

  const pushHit = (el: Element, depth: number): void => {
    if (visited.has(el)) {
      return;
    }
    visited.add(el);
    const sr = el.shadowRoot;
    if (sr && depth < maxDepth && !shouldSkip?.(el) && typeof sr.elementsFromPoint === 'function') {
      const innerHits = sr.elementsFromPoint(px, py);
      for (const inner of innerHits) {
        if (inner.getRootNode() === sr) {
          pushHit(inner, depth + 1);
        }
      }
    }
    out.push(el);
  };

  for (const hit of topHits) {
    pushHit(hit, 0);
  }
  return out;
}

function walkElementSubtreeForShadows(
  parent: ParentNode,
  skipAttr: string | undefined,
  onShadow: (shadow: ShadowRoot) => void,
): void {
  for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
    if (skipAttr && child.hasAttribute(skipAttr)) {
      continue;
    }
    if (child.shadowRoot) {
      onShadow(child.shadowRoot);
    }
    if (child.childElementCount > 0) {
      walkElementSubtreeForShadows(child, skipAttr, onShadow);
    }
  }
}

function isInsideSkipped(el: Element, boundary: ParentNode, skipAttr: string): boolean {
  let current: Element | null = el;
  while (current && current !== boundary) {
    if (current.hasAttribute(skipAttr)) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function collectInScope(
  scope: ParentNode,
  selector: string,
  skipAttr: string | undefined,
  out: Element[],
): void {
  for (const match of scope.querySelectorAll(selector)) {
    if (!skipAttr || !isInsideSkipped(match, scope, skipAttr)) {
      out.push(match);
    }
  }
}

function findFirstInScope(
  scope: ParentNode,
  selector: string,
  skipAttr: string | undefined,
): Element | null {
  const first = scope.querySelector(selector);
  if (!first) {
    return null;
  }
  if (!skipAttr || !isInsideSkipped(first, scope, skipAttr)) {
    return first;
  }
  for (const candidate of scope.querySelectorAll(selector)) {
    if (!isInsideSkipped(candidate, scope, skipAttr)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Queries `selector` across `root` and (when `pierceShadow` is true) any nested
 * open `ShadowRoot`s while skipping subtrees marked with `skipAttr` (such as `OWN_ATTR`).
 */
export function queryDeepAll(
  root: ParentNode,
  selector: string,
  skipAttr?: string,
  pierceShadow = true,
): Element[] {
  if (skipAttr && root instanceof Element && root.hasAttribute(skipAttr)) {
    return [];
  }
  if (!pierceShadow) {
    if (!skipAttr) {
      return [...root.querySelectorAll(selector)];
    }
    const out: Element[] = [];
    collectInScope(root, selector, skipAttr, out);
    return out;
  }
  const out: Element[] = [];
  const visitScope = (scope: ParentNode): void => {
    collectInScope(scope, selector, skipAttr, out);
    walkElementSubtreeForShadows(scope, skipAttr, visitScope);
  };
  visitScope(root);
  if (root instanceof Element && root.shadowRoot) {
    visitScope(root.shadowRoot);
  }
  return out;
}

/**
 * Shallow-first (BFS) query for the first element matching `selector` inside
 * `root` or (when `pierceShadow` is true) its nested open `ShadowRoot`s,
 * skipping subtrees marked with `skipAttr`.
 */
export function queryDeepFirst(
  root: ParentNode,
  selector: string,
  skipAttr?: string,
  pierceShadow = true,
): Element | null {
  if (skipAttr && root instanceof Element && root.hasAttribute(skipAttr)) {
    return null;
  }
  if (!pierceShadow) {
    return findFirstInScope(root, selector, skipAttr);
  }
  const queue: ParentNode[] =
    root instanceof Element && root.shadowRoot ? [root, root.shadowRoot] : [root];
  const enqueue = (shadow: ShadowRoot): void => {
    queue.push(shadow);
  };
  for (const scope of queue) {
    const found = findFirstInScope(scope, selector, skipAttr);
    if (found) {
      return found;
    }
    walkElementSubtreeForShadows(scope, skipAttr, enqueue);
  }
  return null;
}

const DEFAULT_SKIP_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

export interface DeepTextWalkOptions {
  /** Tag names (uppercase) whose subtrees are skipped (defaults to `SCRIPT`, `STYLE`, `NOSCRIPT`, `TEMPLATE`). */
  readonly skipTags?: ReadonlySet<string>;
  /** Element attribute whose subtrees are skipped (e.g. `OWN_ATTR`). */
  readonly skipAttr?: string;
  /** CSS selector matching elements whose subtrees are skipped (checked via `element.matches`). */
  readonly excludeSelector?: string;
  /** Whether to descend into open `ShadowRoot`s (defaults to `true`). */
  readonly pierceShadow?: boolean;
}

/**
 * Visits `Text` nodes under `root` in document order, optionally descending
 * into open `ShadowRoot`s and skipping configured tags, attributes, or
 * excluded subtrees. Return `true` from `visit` to stop walking early.
 */
export function walkDeepTextNodes(
  root: Node,
  visit: (text: Text) => boolean | undefined,
  {
    skipTags = DEFAULT_SKIP_TEXT_TAGS,
    skipAttr,
    excludeSelector,
    pierceShadow = true,
  }: DeepTextWalkOptions = {},
): boolean {
  const shouldSkipElement = (el: Element): boolean =>
    skipTags.has(el.tagName.toUpperCase()) ||
    Boolean(skipAttr && el.hasAttribute(skipAttr)) ||
    Boolean(excludeSelector && el.matches(excludeSelector));

  const walk = (node: Node, isRoot: boolean): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      return visit(node as Text) === true;
    }
    const isEl = node.nodeType === Node.ELEMENT_NODE;
    if (isEl && !isRoot && shouldSkipElement(node as Element)) {
      return false;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (walk(child, false)) {
        return true;
      }
    }
    return isEl && pierceShadow && (node as Element).shadowRoot
      ? walk((node as Element).shadowRoot!, false)
      : false;
  };

  if (root.nodeType === Node.ELEMENT_NODE && skipAttr && (root as Element).hasAttribute(skipAttr)) {
    return false;
  }
  return walk(root, true);
}

/**
 * Collects trimmed non-empty text across light DOM and open `ShadowRoot`s,
 * joining pieces with single spaces.
 */
export function deepTextContent(root: Node, options?: DeepTextWalkOptions): string {
  const parts: string[] = [];
  walkDeepTextNodes(
    root,
    (text) => {
      const value = text.nodeValue?.trim();
      if (value) {
        parts.push(value);
      }
    },
    options,
  );
  return parts.join(' ');
}

export interface BadgeTextOptions extends DeepTextWalkOptions {
  /** Maximum raw text-node length to consider (defaults to 32). */
  readonly maxLength?: number;
  /** When true, only matches text nodes that are the sole child of their parent element. */
  readonly leafElementOnly?: boolean;
}

/**
 * Returns true when `root` contains a short badge-like text node matching
 * `matcher` outside any skipped/excluded subtrees.
 */
export function hasBadgeText(
  root: Node,
  matcher: RegExp | ((trimmed: string) => boolean),
  { maxLength = 32, leafElementOnly = false, ...walkOptions }: BadgeTextOptions = {},
): boolean {
  const matches =
    typeof matcher === 'function' ? matcher : (trimmed: string) => matcher.test(trimmed);
  return walkDeepTextNodes(
    root,
    (text) => {
      const value = text.nodeValue;
      if (!value || value.length > maxLength) {
        return;
      }
      const trimmed = value.trim();
      if (!trimmed || !matches(trimmed)) {
        return;
      }
      if (leafElementOnly) {
        const parent = text.parentElement;
        if (!parent || parent.childNodes.length !== 1) {
          return;
        }
      }
      return true;
    },
    walkOptions,
  );
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/** True when an event target is an editable form control or `contentEditable` region. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return EDITABLE_TAGS.has(target.tagName) || target.isContentEditable;
}
