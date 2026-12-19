import type { Locator } from './locator';
import type { Logger } from './log';
import { callSafely, Listeners } from './listeners';
import { createLogger, recordDiagnosticEvent } from './log';

/**
 * Elements `watchTree` does not report, by upper-case `nodeName`: none of them
 * shows feed content worth reacting to. Removals of this project's own elements
 * are still reported, whatever their tag, so they can heal. Selector watches see
 * all of them, so a watch for `style` or `link` works.
 *
 * Left out on purpose:
 * - `IFRAME`: `DomEnvironment` attaches same-origin frames from `watchTree`'s
 *   reports and prunes them from its removals.
 * - `IMG`, `VIDEO`, `CANVAS`: visible, and features look for them.
 * - `INPUT`, `TEXTAREA`, `SELECT`: visible, and the theme healer recolours them.
 * - `OBJECT`: its fallback content is ordinary page content when it shows.
 */
const SKIPPED_TAGS: ReadonlySet<string> = new Set([
  // Never rendered.
  'BASE',
  'LINK',
  'META',
  'NOSCRIPT',
  'SCRIPT',
  'STYLE',
  'TEMPLATE',
  'TITLE',
  // Line breaks, which are always empty.
  'BR',
  'WBR',
  // Parts of media elements, which are reported themselves.
  'PARAM',
  'SOURCE',
  'TRACK',
  // Media and plugin content no feature reads, whose insides belong to the browser.
  'AUDIO',
  'EMBED',
]);
/** Attribute marking an element this project inserted into the host DOM. */
export const OWN_ATTR = 'data-feed-sanity';
const EMPTY_ELEMENTS: Element[] = [];

const isElement = (node: Node): node is Element => node.nodeType === Node.ELEMENT_NODE;
const isChildListRecord = (record: MutationRecord): boolean => record.type === 'childList';

const isWatched = (node: Node): node is Element =>
  isElement(node) && !SKIPPED_TAGS.has(node.nodeName.toUpperCase());

export interface TreeChanges {
  added?: (element: Element) => void;
  removed?: (element: Element) => void;
  /** An element whose child list changed (including Text-node additions/removals), deduplicated per batch. */
  mutated?: (parent: Element) => void;
}

/**
 * A CSS selector, or a function that builds one. A function suits selectors
 * made from translated class names: it is read again on `refresh`.
 */
export type SelectorSource = string | (() => string);

/** What a watch looks elements up with. */
type Query = Pick<Locator, 'all' | 'matches' | 'probe'>;

function selectorQuery(selector: string): Query {
  const all = <E extends Element = Element>(root: ParentNode): E[] => [
    ...root.querySelectorAll<E>(selector),
  ];
  const matches = (element: Element): boolean => element.matches(selector);
  return {
    all,
    matches,
    probe: (root) => {
      const hit = matches(root);
      if (root.childElementCount === 0) {
        return hit ? [root] : EMPTY_ELEMENTS;
      }
      const found = root.querySelectorAll(selector);
      if (found.length === 0) {
        return hit ? [root] : EMPTY_ELEMENTS;
      }
      return hit ? [root, ...found] : [...found];
    },
  };
}

export interface WatchHandlers {
  /**
   * An element matching the selector is in the page. Called for each one
   * there at the start and each one that arrives later, once while it stays.
   */
  added?: (element: Element) => void;
  /** An element `added` was called for has left the page or no longer matches. */
  removed?: (element: Element) => void;
  /** One of the watched attributes changed on a tracked element that still matches. */
  changed?: (element: Element, attribute: string) => void;
}

export interface WatchOptions {
  /**
   * Attributes whose changes can make an element start or stop matching.
   * Only the element whose attribute changed is checked again, so a selector
   * that depends on an ancestor's attribute is not.
   */
  attributes?: readonly string[];
}

/** Stops the watch when called. */
export interface Watch {
  (): void;
  /** Reads the selector again and reports the elements that start or stop matching. */
  refresh: () => void;
}

/** One batch of mutations, read only as far as a subscriber needs. */
class Batch {
  readonly records: readonly MutationRecord[];
  #childList: readonly MutationRecord[] | undefined;
  #added: Element[] | undefined;
  #removesElements: boolean | undefined;
  #attributes: Map<Element, Set<string>> | undefined;

  constructor(records: readonly MutationRecord[]) {
    this.records = records;
  }

  /** The records of added and removed nodes, without the attribute changes. */
  get childList(): readonly MutationRecord[] {
    // While no attributes are watched every record is one, and no copy is needed.
    this.#childList ??= this.records.every(isChildListRecord)
      ? this.records
      : this.records.filter(isChildListRecord);
    return this.#childList;
  }

  /** The top element of each subtree added in the batch that is still in the page, each once. */
  get added(): Element[] {
    if (!this.#added) {
      let first: Element | undefined;
      let added: Set<Element> | undefined;
      for (const record of this.childList) {
        for (const node of record.addedNodes) {
          if (isElement(node) && node.isConnected && !node.hasAttribute(OWN_ATTR)) {
            if (!first) {
              first = node;
            } else if (node !== first) {
              added ??= new Set([first]);
              added.add(node);
            }
          }
        }
      }
      if (added) {
        this.#added = [...added];
      } else {
        this.#added = first ? [first] : EMPTY_ELEMENTS;
      }
    }
    return this.#added;
  }

  /** True when an element left the page or moved in it. Removing text cannot take an element away. */
  get removesElements(): boolean {
    this.#removesElements ??= this.childList.some((record) => {
      for (const node of record.removedNodes) {
        if (isElement(node)) {
          return true;
        }
      }
      return false;
    });
    return this.#removesElements;
  }

  /** The attributes that changed, by element. */
  get attributes(): Map<Element, Set<string>> {
    if (!this.#attributes) {
      this.#attributes = new Map();
      for (const { type, target, attributeName } of this.records) {
        if (type === 'attributes' && attributeName && isElement(target)) {
          const names = this.#attributes.get(target) ?? new Set();
          names.add(attributeName);
          this.#attributes.set(target, names);
        }
      }
    }
    return this.#attributes;
  }
}

interface Subscriber {
  /** False until the subscriber is registered, and again once it stops. */
  active: boolean;
  /** The attributes it needs the observer to watch. */
  readonly attributes?: ReadonlySet<string>;
  deliver: (batch: Batch) => void;
}

function hasNonOwnAddedNode(nodes: NodeList): boolean {
  for (const node of nodes) {
    if (!isElement(node) || !node.hasAttribute(OWN_ATTR)) {
      return true;
    }
  }
  return false;
}

/** Hands each added and removed subtree to `TreeChanges`, in the order the mutations happened. */
class TreeSubscriber implements Subscriber {
  active = false;
  readonly #changes: TreeChanges;
  readonly #log: Logger;

  constructor(changes: TreeChanges, log: Logger) {
    this.#changes = changes;
    this.#log = log;
  }

  deliver({ childList }: Batch): void {
    const { added, removed, mutated } = this.#changes;
    let mutatedParents: Set<Element> | undefined;
    for (const record of childList) {
      if (added && record.addedNodes.length > 0) {
        for (const node of record.addedNodes) {
          if (this.active && isWatched(node) && node.isConnected && !node.hasAttribute(OWN_ATTR)) {
            callSafely(this.#log, added, node);
          }
        }
      }
      if (removed && record.removedNodes.length > 0) {
        for (const node of record.removedNodes) {
          // Own elements always: overlays and slots heal from their removal.
          if (
            this.active &&
            (isWatched(node) || (isElement(node) && node.hasAttribute(OWN_ATTR)))
          ) {
            callSafely(this.#log, removed, node);
          }
        }
      }
      if (
        mutated &&
        isWatched(record.target) &&
        !mutatedParents?.has(record.target) &&
        record.target.isConnected &&
        !record.target.hasAttribute(OWN_ATTR) &&
        (record.removedNodes.length > 0 || hasNonOwnAddedNode(record.addedNodes))
      ) {
        mutatedParents ??= new Set();
        mutatedParents.add(record.target);
      }
    }
    if (mutated && mutatedParents) {
      for (const parent of mutatedParents) {
        if (this.active && parent.isConnected) {
          callSafely(this.#log, mutated, parent);
        }
      }
    }
  }
}

/** One `watch` call: the elements matching its selector, and the handlers to tell. */
class SelectorSubscriber implements Subscriber {
  active = false;
  readonly attributes: ReadonlySet<string>;
  readonly #source: Locator | SelectorSource;
  readonly #handlers: WatchHandlers;
  readonly #log: Logger;
  readonly #root: () => Document | ShadowRoot;
  readonly #tracked = new Set<Element>();
  #query: Query;

  constructor(
    source: Locator | SelectorSource,
    handlers: WatchHandlers,
    options: WatchOptions,
    log: Logger,
    root: () => Document | ShadowRoot,
  ) {
    this.#source = source;
    this.#handlers = handlers;
    this.#log = log;
    this.#root = root;
    this.attributes = new Set(options.attributes);
    this.#query = this.#read();
  }

  /** The elements in the page that match now. Throws if the selector is not valid. */
  matching(): Element[] {
    return this.#query.all(this.#root());
  }

  enter(element: Element): void {
    if (!this.active || this.#tracked.has(element) || !this.#inRoot(element)) {
      return;
    }
    this.#tracked.add(element);
    if (this.#handlers.added) {
      callSafely(this.#log, this.#handlers.added, element);
    }
  }

  deliver(batch: Batch): void {
    if (this.attributes.size > 0 && batch.attributes.size > 0) {
      for (const [element, names] of batch.attributes) {
        this.#attributesChanged(element, names);
      }
    }
    if (this.#tracked.size > 0 && batch.removesElements) {
      const root = this.#root();
      for (const element of this.#tracked) {
        if (!element.isConnected || element.getRootNode() !== root) {
          this.#leave(element);
        }
      }
    }
    const added = batch.added;
    if (added.length === 0) {
      return;
    }
    for (const top of added) {
      // One lookup per subtree, so a locator that falls back picks one strategy for all of it.
      for (const element of this.#query.probe(top)) {
        this.enter(element);
      }
    }
  }

  refresh(): void {
    if (!this.active) {
      return;
    }
    try {
      this.#query = this.#read();
      for (const element of this.#tracked) {
        if (!this.#query.matches(element)) {
          this.#leave(element);
        }
      }
      for (const element of this.matching()) {
        this.enter(element);
      }
    } catch (error) {
      this.#log.error('could not look for elements again', error);
    }
  }

  #watchesAny(names: Set<string>): boolean {
    for (const name of names) {
      if (this.attributes.has(name)) {
        return true;
      }
    }
    return false;
  }

  #read(): Query {
    if (typeof this.#source === 'object') {
      return this.#source;
    }
    return selectorQuery(typeof this.#source === 'string' ? this.#source : this.#source());
  }

  #leave(element: Element): void {
    this.#tracked.delete(element);
    if (this.active && this.#handlers.removed) {
      callSafely(this.#log, this.#handlers.removed, element);
    }
  }

  #inRoot(element: Element): boolean {
    return element.isConnected && element.getRootNode() === this.#root();
  }

  #attributesChanged(element: Element, names: Set<string>): void {
    // An element that left the page is dealt with as a removal.
    if (!this.#inRoot(element) || !this.#watchesAny(names)) {
      return;
    }
    const tracked = this.#tracked.has(element);
    const matches = this.#query.matches(element);
    if (matches && !tracked) {
      this.enter(element);
    } else if (!matches && tracked) {
      this.#leave(element);
    } else if (matches && this.#handlers.changed) {
      for (const name of names) {
        if (this.active && this.attributes.has(name)) {
          callSafely(this.#log, this.#handlers.changed, element, name);
        }
      }
    }
  }
}

/**
 * Watches the whole page with one `MutationObserver`, shared by everything
 * that needs to know about changes to it. The observer runs only while
 * something is subscribed, and watches attributes only while a `watch` asks
 * for them.
 *
 * Each batch of changes is read once and handed to the subscribers in the
 * order they subscribed. A listener for address changes always hears first.
 * Every callback is feature code: one that throws is logged and the others
 * still run.
 */
export type UrlChangePhase = 'teardown' | 'default';

export interface UrlChangeOptions {
  /**
   * Dispatch ordering phase for `onUrlChange`:
   * - `'teardown'` runs strictly before `'default'` on every URL change, so
   *   outgoing route scopes and controllers tear down before incoming route
   *   watchers (`whileOnRoute`, `SiteFeed`, `createDomItemStream`) refresh.
   * - `'default'` (default) runs after all `'teardown'` listeners finish.
   */
  readonly phase?: UrlChangePhase;
}

export class PageWatcher {
  readonly #log: Logger;
  readonly #customRoot: Document | ShadowRoot | undefined;
  /** Replaced, not changed, so a batch being handed out keeps the list it started with. */
  #subscribers: readonly Subscriber[] = [];
  readonly #teardownUrlListeners: Listeners;
  readonly #urlListeners: Listeners;
  #observer: MutationObserver | undefined;
  /** The attributes the observer watches, joined, or undefined while it is stopped. */
  #observed: string | undefined;
  #lastHref = '';
  #urlWindow: (Window & typeof globalThis) | undefined;
  /** Changes that arrived while a batch was being handed out, or undefined when none is. */
  #deferred: MutationRecord[] | undefined;
  readonly #sampleMutations: boolean;
  readonly #mutationBuckets: readonly { sec: number; count: number; tag: string | null }[];

  /** Returns rolling 10-second mutation throughput and dominant sampled target tag. */
  mutationStats(): { readonly mutationsPerSec10s: number; readonly topMutatedTag: string | null } {
    const nowSec = Math.floor(Date.now() / 1000);
    let total = 0;
    const tagCounts = new Map<string, number>();
    for (const bucket of this.#mutationBuckets) {
      if (bucket.sec >= 0 && nowSec - bucket.sec < 10) {
        total += bucket.count;
        if (bucket.tag) {
          tagCounts.set(bucket.tag, (tagCounts.get(bucket.tag) ?? 0) + bucket.count);
        }
      }
    }
    let topMutatedTag: string | null = null;
    let topCount = 0;
    for (const [tag, count] of tagCounts) {
      if (count > topCount) {
        topCount = count;
        topMutatedTag = tag;
      }
    }
    return {
      mutationsPerSec10s: total / 10,
      topMutatedTag,
    };
  }

  #recordMutationSample(records: readonly MutationRecord[]): void {
    if (!this.#sampleMutations) {
      return;
    }
    const count = records.length;
    if (count === 0) {
      return;
    }
    const sec = Math.floor(Date.now() / 1000);
    const bucket = this.#mutationBuckets[sec % 10]!;
    if (bucket.sec === sec) {
      bucket.count += count;
      if (!bucket.tag) {
        const firstTarget = records[0]?.target;
        if (firstTarget && isElement(firstTarget)) {
          bucket.tag = firstTarget.localName;
        }
      }
      return;
    }
    const firstTarget = records[0]?.target;
    bucket.sec = sec;
    bucket.count = count;
    bucket.tag = firstTarget && isElement(firstTarget) ? firstTarget.localName : null;
  }

  constructor(log: Logger = createLogger('page-watcher'), root?: Document | ShadowRoot) {
    this.#log = log;
    this.#customRoot = root;
    this.#sampleMutations = !root || root.nodeType === Node.DOCUMENT_NODE;
    this.#mutationBuckets = this.#sampleMutations
      ? Array.from({ length: 10 }, () => ({ sec: -1, count: 0, tag: null }))
      : [];
    this.#teardownUrlListeners = new Listeners(log);
    this.#urlListeners = new Listeners(log);
  }

  get #urlListenerCount(): number {
    return this.#teardownUrlListeners.size + this.#urlListeners.size;
  }

  get #root(): Document | ShadowRoot {
    return this.#customRoot ?? document;
  }

  get #window(): Window & typeof globalThis {
    const root = this.#root;
    const doc = root.nodeType === Node.DOCUMENT_NODE ? (root as Document) : root.ownerDocument;
    return (doc?.defaultView ?? globalThis) as Window & typeof globalThis;
  }

  /**
   * Reports each element added to or removed from the page, at any depth.
   * Only the top element of an added or removed subtree is reported; use
   * `probe` from `src/core/dom.ts` to look inside it. Returns a function that
   * stops it.
   */
  watchTree(changes: TreeChanges): () => void {
    const subscriber = new TreeSubscriber(changes, this.#log);
    this.#subscribe(subscriber);
    return () => this.#unsubscribe(subscriber);
  }

  /**
   * Calls `handlers.added` for every element matching `selector` that is in
   * the page now or arrives later, and `handlers.removed` when one leaves.
   * An element that changes after it was found is still reported when it
   * leaves. Throws if the selector is not valid.
   *
   * With `options.attributes`, a change to one of those attributes is
   * reported too: as `added` or `removed` when the element starts or stops
   * matching, and as `changed` when it still matches.
   *
   * A locator in place of the selector is looked at again by itself
   * whenever it changes. A locator that falls back uses, in each subtree
   * added to the page, the first strategy that finds anything there.
   */
  watch(
    selector: Locator | SelectorSource,
    handlers: WatchHandlers,
    options: WatchOptions = {},
  ): Watch {
    const subscriber = new SelectorSubscriber(
      selector,
      handlers,
      options,
      this.#log,
      () => this.#root,
    );
    const present = subscriber.matching();
    this.#subscribe(subscriber);
    for (const element of present) {
      subscriber.enter(element);
    }
    const stopFollowing =
      typeof selector === 'object' ? selector.onChange(() => subscriber.refresh()) : undefined;
    return Object.assign(
      () => {
        stopFollowing?.();
        this.#unsubscribe(subscriber);
      },
      { refresh: () => subscriber.refresh() },
    );
  }

  /**
   * Calls `listener` when the page address changes without a reload, as it
   * does when moving around a single-page app. Returns a function that stops
   * it.
   *
   * A content script cannot see the page's `history.pushState` calls, so the
   * address is compared whenever the document changes, as well as on
   * `popstate`, `hashchange` and the Navigation API's `currententrychange`
   * where the browser has it. A new page always changes the document, and
   * the listener hears of the new address before any subscriber hears of the
   * content that came with it.
   */
  onUrlChange(listener: () => void, options?: UrlChangeOptions): () => void {
    if (this.#urlListenerCount === 0) {
      const win = this.#window;
      this.#urlWindow = win;
      this.#lastHref = win.location.href;
      win.addEventListener('popstate', this.#checkUrl);
      win.addEventListener('hashchange', this.#checkUrl);
      win.navigation?.addEventListener('currententrychange', this.#checkUrl);
    }
    const bucket = options?.phase === 'teardown' ? this.#teardownUrlListeners : this.#urlListeners;
    const remove = bucket.add(listener);
    this.#sync();
    let removed = false;
    return () => {
      if (removed) {
        return;
      }
      removed = true;
      remove();
      if (this.#urlListenerCount === 0) {
        const win = this.#urlWindow ?? this.#window;
        this.#urlWindow = undefined;
        win.removeEventListener('popstate', this.#checkUrl);
        win.removeEventListener('hashchange', this.#checkUrl);
        win.navigation?.removeEventListener('currententrychange', this.#checkUrl);
      }
      this.#sync();
    };
  }

  /**
   * Calls `onMatch` for matching elements until it returns anything other than
   * `false`, then stops watching immediately.
   */
  watchOnce(
    selector: Locator | SelectorSource,
    onMatch: (element: Element) => boolean | undefined,
    options?: WatchOptions,
  ): () => void {
    return watchOnce((s, h, o) => this.watch(s, h, o), selector, onMatch, options);
  }

  /**
   * Resolves with the first element matching `selector`, waiting for it to
   * be added if the page does not have it yet. Content scripts start before
   * the document is parsed, so even <head> may be missing at first.
   *
   * It never gives up. Only wait for elements that are sure to appear.
   */
  waitForElement(selector: string): Promise<Element> {
    const existing = this.#root.querySelector(selector);
    if (existing) {
      return Promise.resolve(existing);
    }
    return new Promise((resolve) => {
      this.watchOnce(selector, (element) => {
        resolve(element);
        return true;
      });
    });
  }

  #subscribe(subscriber: Subscriber): void {
    // Changes made before it subscribed are handed out first, to the others only.
    const pending = this.#observed === undefined ? [] : (this.#observer?.takeRecords() ?? []);
    if (pending.length > 0) {
      this.#dispatch(pending);
    }
    this.#subscribers = [...this.#subscribers, subscriber];
    this.#sync();
    subscriber.active = true;
  }

  #unsubscribe(subscriber: Subscriber): void {
    if (!subscriber.active) {
      return;
    }
    subscriber.active = false;
    this.#subscribers = this.#subscribers.filter((other) => other !== subscriber);
    this.#sync();
  }

  readonly #checkUrl = (): void => {
    const href = (this.#urlWindow ?? this.#window).location.href;
    if (href !== this.#lastHref) {
      this.#lastHref = href;
      recordDiagnosticEvent('route', 'page-watcher', 'SPA route changed');
      const defaultSnapshot = this.#urlListeners.snapshot();
      this.#teardownUrlListeners.emit();
      this.#urlListeners.emitSnapshot(defaultSnapshot);
    }
  };

  readonly #dispatch = (records: readonly MutationRecord[]): void => {
    // A handler that changes what is observed can hand out newer changes.
    // They wait until every subscriber has had this batch.
    if (this.#deferred) {
      this.#deferred.push(...records);
      return;
    }
    this.#deferred = [];
    try {
      this.#deliver(records);
      while (this.#deferred.length > 0) {
        this.#deliver(this.#deferred.splice(0));
      }
    } finally {
      this.#deferred = undefined;
    }
  };

  #deliver(records: readonly MutationRecord[]): void {
    this.#recordMutationSample(records);
    if (this.#urlListenerCount > 0) {
      this.#checkUrl();
    }
    if (this.#subscribers.length === 0) {
      return;
    }
    const batch = new Batch(records);
    // Subscribers added while this batch is handed out found what it holds when they started.
    for (const subscriber of this.#subscribers) {
      if (!subscriber.active) {
        continue;
      }
      try {
        subscriber.deliver(batch);
      } catch (error) {
        // A selector built by a function can turn out not to be valid.
        this.#log.error('could not handle a change to the page', error);
      }
    }
  }

  /** Starts, stops or changes the observer to fit what is subscribed. */
  #sync(): void {
    if (this.#subscribers.length === 0 && this.#urlListenerCount === 0) {
      this.#observer?.disconnect();
      this.#observed = undefined;
      return;
    }
    const attributes = [
      ...new Set(this.#subscribers.flatMap((subscriber) => [...(subscriber.attributes ?? [])])),
    ].sort();
    const observed = attributes.join(' ');
    if (this.#observed === observed) {
      return;
    }
    this.#observer ??= new MutationObserver(this.#dispatch);
    // Changing what is observed means starting again, which would drop the
    // changes not handed out yet.
    const pending = this.#observed === undefined ? [] : this.#observer.takeRecords();
    this.#observer.disconnect();
    this.#observer.observe(
      this.#root,
      attributes.length > 0
        ? { childList: true, subtree: true, attributes: true, attributeFilter: attributes }
        : { childList: true, subtree: true },
    );
    this.#observed = observed;
    if (pending.length > 0) {
      this.#dispatch(pending);
    }
  }
}

/**
 * Watches `selector` via `watch` until `onMatch(element)` returns anything
 * other than `false`, then immediately stops watching (handling synchronous
 * initial matches safely). Returns a cancel function for `scope.add`.
 */
export function watchOnce(
  watch: PageWatcher['watch'],
  selector: Locator | SelectorSource,
  onMatch: (element: Element) => boolean | undefined,
  options?: WatchOptions,
): () => void {
  let done = false;
  let stop: (() => void) | undefined;
  stop = watch(
    selector,
    {
      added: (element) => {
        if (done) {
          return;
        }
        if (onMatch(element) !== false) {
          done = true;
          stop?.();
          stop = undefined;
        }
      },
    },
    options,
  );
  if (done) {
    stop();
    stop = undefined;
  }
  return () => {
    done = true;
    stop?.();
    stop = undefined;
  };
}

/** The watcher the whole content script shares. */
export const pageWatcher = new PageWatcher();
