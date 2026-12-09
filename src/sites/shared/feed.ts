// Shared `FeedCapability` implementation for site adapters (Instagram, X.com,
// and future feed-based sites). Handles watcher lifecycle, single-delivery
// initial replay, lazy text reading, AbortController-guarded bridge enrichment,
// recheck on late Network Tap captures, and accurate `FeedStats` accounting.

import type { FeedCapability, FeedItem, FeedStats } from '../../capabilities';
import type { PageBridge } from '../../core/bridge';
import type { ContentSignals } from '../../core/content-signals';
import type { DomEnvironment } from '../../core/dom-env';
import type { FilterFields } from '../../core/filter-engine';
import type { Locate, LocatorSpec } from '../../core/locator';
import type { Watch } from '../../core/page-watcher';
import { callSafely, Listeners } from '../../core/listeners';
import { createLogger } from '../../core/log';
import { isObject } from '../../engines/react';

export interface SiteFeedItem extends FeedItem {
  readonly isAd: boolean;
  readonly isSuggested: boolean;
  readonly pending: boolean;
  readonly readLowerText: () => string;
  /** Optional MAIN-world structured metadata returned by the site's bridge reader. */
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface SiteFeedItemSignals {
  readonly isAd: boolean;
  readonly isSuggested: boolean;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface SiteFeedConfig {
  readonly logName: string;
  readonly itemSpec: LocatorSpec;
  readonly readerName: string;
  readonly readDomSignals: (element: HTMLElement) => {
    readonly id: string | null;
    readonly isAd: boolean;
    readonly isSuggested: boolean;
  };
  /** Optional text extractor (defaults to `element.textContent`). Return `null` to skip caching until hydrated. */
  readonly readText?: (element: HTMLElement) => string | null;
  /** Optional structured field extractor for custom cross-site Filter Rules. */
  readonly readFields?: (element: HTMLElement, signals: SiteFeedItemSignals) => FilterFields;
  /** Optional lazy Content Signals extractor for cross-site Content Shields. */
  readonly readSignals?: (element: HTMLElement, signals: SiteFeedItemSignals) => ContentSignals;
  /** Optional predicate identifying the focal item on a single-item permalink route. */
  readonly isPermalink?: (element: HTMLElement, id: string | null) => boolean;
}

function sameShallowRecord(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) {
    return false;
  }
  return keysA.every((key) => Object.is(a[key], b[key]));
}

export class SiteFeed implements FeedCapability {
  readonly #env: DomEnvironment;
  readonly #locate: Locate;
  readonly #bridge: PageBridge;
  readonly #config: SiteFeedConfig;
  readonly #onBridgeActive: (() => void) | undefined;
  readonly #log: ReturnType<typeof createLogger>;

  readonly #tracked = new Map<HTMLElement, SiteFeedItem>();
  readonly #lowerTextCache = new WeakMap<HTMLElement, string>();
  readonly #identifying = new Map<HTMLElement, AbortController>();
  readonly #trackListeners: Listeners<[SiteFeedItem]>;
  readonly #untrackListeners: Listeners<[SiteFeedItem]>;
  readonly #addListeners: Listeners<[SiteFeedItem]>;
  readonly #updateListeners: Listeners<[SiteFeedItem]>;
  readonly #removeListeners: Listeners<[SiteFeedItem]>;
  readonly #resetListeners: Listeners<[]>;

  #stop: Watch | undefined;
  #stopUrl: (() => void) | undefined;
  #started = false;

  constructor(
    env: DomEnvironment,
    locate: Locate,
    bridge: PageBridge,
    config: SiteFeedConfig,
    onBridgeActive?: () => void,
  ) {
    this.#env = env;
    this.#locate = locate;
    this.#bridge = bridge;
    this.#config = config;
    this.#onBridgeActive = onBridgeActive;
    this.#log = createLogger(config.logName);
    this.#trackListeners = new Listeners(this.#log);
    this.#untrackListeners = new Listeners(this.#log);
    this.#addListeners = new Listeners(this.#log);
    this.#updateListeners = new Listeners(this.#log);
    this.#removeListeners = new Listeners(this.#log);
    this.#resetListeners = new Listeners(this.#log);
  }

  onTrack(listener: (item: SiteFeedItem) => void): () => void {
    for (const item of this.#tracked.values()) {
      callSafely(this.#log, listener, item);
    }
    const remove = this.#trackListeners.add(listener);
    this.#ensureStarted();
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  onUntrack(listener: (item: SiteFeedItem) => void): () => void {
    const remove = this.#untrackListeners.add(listener);
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  onAdd(listener: (item: SiteFeedItem) => void): () => void {
    for (const item of this.#tracked.values()) {
      callSafely(this.#log, listener, item);
    }
    const remove = this.#addListeners.add(listener);
    this.#ensureStarted();
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  onUpdate(listener: (item: SiteFeedItem) => void): () => void {
    const remove = this.#updateListeners.add(listener);
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  onRemove(listener: (item: SiteFeedItem) => void): () => void {
    const remove = this.#removeListeners.add(listener);
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  onReset(listener: () => void): () => void {
    const remove = this.#resetListeners.add(listener);
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  /** Re-runs the underlying selector watch to pick up newly revealed or newly hidden-ancestor items. */
  refresh(): void {
    this.#stop?.refresh();
  }

  /** Re-runs DOM + bridge classification for items not yet flagged as ad/suggested (e.g. after Network Tap capture). */
  recheck(): void {
    if (!this.#started) {
      return;
    }
    for (const [element, item] of this.#tracked) {
      if (item.isAd || item.isSuggested) {
        continue;
      }
      const current = this.#mergeSignals(element, item, false, undefined, true);
      if (
        !current.isAd &&
        !current.isSuggested &&
        this.#bridge.status().state !== 'unavailable' &&
        !this.#identifying.has(element)
      ) {
        void this.#enrich(element, false);
      }
    }
  }

  stats(): FeedStats {
    let withId = 0;
    let withoutId = 0;
    for (const [el, item] of this.#tracked) {
      if (item.id !== null) {
        withId++;
      } else if (!this.#identifying.has(el)) {
        withoutId++;
      }
    }
    return {
      started: this.#started,
      tracked: this.#tracked.size,
      withId,
      withoutId,
      identifying: this.#identifying.size,
      unrecognised: 0,
    };
  }

  #ensureStarted(): void {
    if (this.#stop) {
      return;
    }
    this.#started = true;
    this.#stop = this.#env.watch(this.#locate(this.#config.itemSpec), {
      added: (el) => {
        if (el instanceof HTMLElement) {
          this.#enter(el);
        }
      },
      removed: (el) => {
        if (el instanceof HTMLElement) {
          this.#leave(el);
        }
      },
    });
    this.#stopUrl = this.#env.onUrlChange(() => {
      if (this.#config.isPermalink) {
        for (const [element, item] of this.#tracked) {
          if (!element.isConnected) {
            continue;
          }
          const nextPermalink = this.#computePermalink(
            element,
            item.id,
            item.isAd,
            item.isSuggested,
          );
          if (nextPermalink !== item.permalink) {
            this.#lowerTextCache.delete(element);
            const updated: SiteFeedItem = { ...item, permalink: nextPermalink };
            this.#tracked.set(element, updated);
            this.#updateListeners.emit(updated);
          }
        }
      }
      // Reset previous-route tallies BEFORE refreshing so newly revealed destination
      // items enter fresh as persistent (non-ephemeral) entries without double-eval.
      this.#resetListeners.emit();
      this.#stop?.refresh();
    });
  }

  #maybeStop(): void {
    const activeCount =
      this.#trackListeners.size +
      this.#untrackListeners.size +
      this.#addListeners.size +
      this.#updateListeners.size +
      this.#removeListeners.size +
      this.#resetListeners.size;
    if (activeCount > 0) {
      return;
    }
    this.#started = false;
    this.#stop?.();
    this.#stop = undefined;
    this.#stopUrl?.();
    this.#stopUrl = undefined;
    for (const controller of this.#identifying.values()) {
      controller.abort();
    }
    this.#identifying.clear();
    this.#tracked.clear();
  }

  #makeReadFields(
    element: HTMLElement,
    isAd: boolean,
    isSuggested: boolean,
    meta?: Readonly<Record<string, unknown>>,
  ): (() => FilterFields) | undefined {
    const reader = this.#config.readFields;
    return reader
      ? () => reader(element, { isAd, isSuggested, ...(meta ? { meta } : {}) })
      : undefined;
  }

  #makeReadSignals(
    element: HTMLElement,
    isAd: boolean,
    isSuggested: boolean,
    meta?: Readonly<Record<string, unknown>>,
  ): (() => ContentSignals) | undefined {
    const reader = this.#config.readSignals;
    return reader
      ? () => reader(element, { isAd, isSuggested, ...(meta ? { meta } : {}) })
      : undefined;
  }

  #computePermalink(
    element: HTMLElement,
    id: string | null,
    isAd: boolean,
    isSuggested: boolean,
  ): boolean {
    if (isAd || isSuggested || !this.#config.isPermalink) {
      return false;
    }
    return this.#config.isPermalink(element, id) === true;
  }

  #readLowerText(element: HTMLElement): string {
    const cached = this.#lowerTextCache.get(element);
    if (cached !== undefined) {
      return cached;
    }
    const extracted = this.#config.readText?.(element);
    if (extracted) {
      const lower = extracted.toLowerCase();
      this.#lowerTextCache.set(element, lower);
      return lower;
    }
    const lower = (element.textContent ?? '').toLowerCase();
    if (!this.#config.readText && lower.length > 0) {
      this.#lowerTextCache.set(element, lower);
    }
    return lower;
  }

  #enter(element: HTMLElement): void {
    if (this.#tracked.has(element)) {
      return;
    }
    this.#lowerTextCache.delete(element);
    const dom = this.#config.readDomSignals(element);
    const readLowerText = (): string => this.#readLowerText(element);
    const readFields = this.#makeReadFields(element, dom.isAd, dom.isSuggested);
    const readSignals = this.#makeReadSignals(element, dom.isAd, dom.isSuggested);
    const willEnrich = this.#bridge.status().state !== 'unavailable';
    const pending = willEnrich && !dom.isAd && !dom.isSuggested;
    const permalink = this.#computePermalink(element, dom.id, dom.isAd, dom.isSuggested);
    const item: SiteFeedItem = {
      element,
      content: element,
      id: dom.id,
      permalink,
      isAd: dom.isAd,
      isSuggested: dom.isSuggested,
      pending,
      readLowerText,
      ...(readFields ? { readFields } : {}),
      ...(readSignals ? { readSignals } : {}),
    };
    this.#tracked.set(element, item);
    this.#trackListeners.emit(item);
    this.#addListeners.emit(item);
    if (willEnrich && (pending || dom.id === null)) {
      void this.#enrich(element, true);
    }
  }

  #mergeSignals(
    element: HTMLElement,
    item: SiteFeedItem,
    settlePending: boolean,
    answer: unknown,
    readDom: boolean,
  ): SiteFeedItem {
    const answerObj = isObject(answer) ? answer : undefined;
    const answerAd = answerObj?.isAd === true;
    const answerSuggested = answerObj?.isSuggested === true;
    const answerId =
      typeof answerObj?.id === 'string' && answerObj.id.length > 0 ? answerObj.id : null;
    const skipDom =
      !readDom || ((item.id !== null || answerId !== null) && (answerAd || answerSuggested));
    const dom = skipDom ? undefined : this.#config.readDomSignals(element);

    const nextId = answerId ?? dom?.id ?? item.id;
    const nextAd = item.isAd || answerAd || dom?.isAd === true;
    const nextSuggested = item.isSuggested || answerSuggested || dom?.isSuggested === true;
    const nextPending = settlePending || nextAd || nextSuggested ? false : item.pending;
    const nextMeta = answerObj ?? item.meta;
    const nextPermalink = this.#computePermalink(element, nextId, nextAd, nextSuggested);
    this.#lowerTextCache.delete(element);
    if (
      nextPending === item.pending &&
      nextId === item.id &&
      nextAd === item.isAd &&
      nextSuggested === item.isSuggested &&
      nextPermalink === item.permalink &&
      sameShallowRecord(nextMeta, item.meta)
    ) {
      return item;
    }
    const updatedReadFields = this.#makeReadFields(element, nextAd, nextSuggested, nextMeta);
    const updatedReadSignals = this.#makeReadSignals(element, nextAd, nextSuggested, nextMeta);
    const updated: SiteFeedItem = {
      ...item,
      id: nextId,
      permalink: nextPermalink,
      isAd: nextAd,
      isSuggested: nextSuggested,
      pending: nextPending,
      ...(nextMeta ? { meta: nextMeta } : {}),
      ...(updatedReadFields ? { readFields: updatedReadFields } : {}),
      ...(updatedReadSignals ? { readSignals: updatedReadSignals } : {}),
    };
    this.#tracked.set(element, updated);
    this.#updateListeners.emit(updated);
    return updated;
  }

  async #enrich(element: HTMLElement, readDomAfter: boolean): Promise<void> {
    if (this.#bridge.status().state === 'unavailable') {
      const current = this.#tracked.get(element);
      if (current?.pending) {
        this.#mergeSignals(element, current, true, undefined, false);
      }
      return;
    }
    this.#onBridgeActive?.();
    const controller = new AbortController();
    this.#identifying.set(element, controller);
    let answer: unknown;
    try {
      answer = await this.#bridge.ask(element, this.#config.readerName, controller.signal);
    } catch {
      // Bridge unavailable, aborted, or detached; DOM signals remain authoritative.
    } finally {
      if (this.#identifying.get(element) === controller) {
        this.#identifying.delete(element);
      }
    }
    if (controller.signal.aborted) {
      return;
    }
    const latest = this.#tracked.get(element);
    if (latest) {
      this.#mergeSignals(element, latest, true, answer, readDomAfter);
    }
  }

  #leave(element: HTMLElement): void {
    const item = this.#tracked.get(element);
    if (!item) {
      return;
    }
    this.#tracked.delete(element);
    this.#lowerTextCache.delete(element);
    const controller = this.#identifying.get(element);
    if (controller) {
      controller.abort();
      this.#identifying.delete(element);
    }
    this.#untrackListeners.emit(item);
    this.#removeListeners.emit(item);
  }
}
