// Hacker News story list reader built purely on semantic DOM observation
// (zero React, zero MAIN-world bridge, strictly Trusted Types safe).
// Each HN story spans three sibling `<tr>` rows (`tr.athing.submission`,
// subtext `<tr>`, and `tr.spacer`); this reader reads metadata from the first
// two rows without ever moving or inserting nodes between them.

import type { FeedStats } from '../../capabilities';
import type { DomEnvironment } from '../../core/dom-env';
import type { FilterFields } from '../../core/filter-engine';
import type { Locate } from '../../core/locator';
import type { FilterableItem, ItemFilterSource } from '../../features/shared/item-filters';
import { createLazyFields } from '../../core/filter-engine';
import { callSafely, Listeners } from '../../core/listeners';
import { createLogger } from '../../core/log';
import { OWN_ATTR } from '../../core/surface';
import { HN_STORY_ROW } from './selectors';

const log = createLogger('hackernews-stories');

export type HackerNewsStoryType = 'ask' | 'job' | 'launch' | 'link' | 'show' | 'tell' | 'text';

export interface HackerNewsStory extends FilterableItem {
  readonly element: HTMLElement;
  readonly subtextRow: HTMLElement | null;
  readonly id: string | null;
  readonly title: string;
  readonly url: string | null;
  readonly domain: string | null;
  readonly author: string | null;
  readonly points: number | null;
  readonly comments: number | null;
  readonly rank: number | null;
  readonly postedAt: Date | null;
  readonly type: HackerNewsStoryType;
  readonly isJob: boolean;
  readonly pending: boolean;
  readonly readLowerText: () => string;
  readonly readFields: () => FilterFields;
}

const STORY_TEXT_PARTS: readonly string[] = ['text', 'title', 'domain', 'author'];

/**
 * Parses HN's `span.age[title]` timestamp (`YYYY-MM-DDTHH:MM:SS` or
 * `YYYY-MM-DDTHH:MM:SS <unixSeconds>`). Returns `null` when absent or invalid.
 */
export function parseHackerNewsTimestamp(raw: string | null | undefined): Date | null {
  if (!raw) {
    return null;
  }
  const tokens = raw.trim().split(/\s+/);
  const unixToken = tokens[1];
  if (unixToken && /^\d{9,12}$/.test(unixToken)) {
    const ms = Number(unixToken) * 1000;
    return Number.isFinite(ms) ? new Date(ms) : null;
  }
  const isoToken = tokens[0];
  if (!isoToken) {
    return null;
  }
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(isoToken) ? isoToken : `${isoToken}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

/** Returns the story's primary title `<a>` inside `span.titleline`, if present. */
export function findStoryTitleLink(storyRow: Element): HTMLAnchorElement | null {
  return storyRow.querySelector<HTMLAnchorElement>('span.titleline > a');
}

/** Returns the sibling subtext `<tr>` immediately following a story's `tr.athing` row. */
export function findSubtextRow(storyRow: Element): HTMLElement | null {
  const next = storyRow.nextElementSibling;
  if (
    next instanceof HTMLElement &&
    next.localName === 'tr' &&
    !next.classList.contains('athing') &&
    !next.classList.contains('spacer')
  ) {
    return next;
  }
  return null;
}

/** Returns the comments `item?id=` anchor in a story's subtext row, if present. */
export function findStoryCommentsLink(subtextRow: Element | null): HTMLAnchorElement | null {
  if (!subtextRow) {
    return null;
  }
  const links = subtextRow.querySelectorAll<HTMLAnchorElement>('a[href^="item?id="]');
  return links.length > 0 ? (links.item(links.length - 1) ?? null) : null;
}

function parseRank(storyRow: Element): number | null {
  const raw = storyRow.querySelector('span.rank')?.textContent?.trim() ?? '';
  const match = /^(\d+)\.?$/.exec(raw);
  return match?.[1] ? Number.parseInt(match[1], 10) : null;
}

function parsePoints(subtextRow: Element | null): number | null {
  const raw = subtextRow?.querySelector('span.score')?.textContent ?? '';
  const match = /(\d+)\s+point/i.exec(raw);
  return match?.[1] ? Number.parseInt(match[1], 10) : null;
}

function parseComments(subtextRow: Element | null): number | null {
  if (!subtextRow) {
    return null;
  }
  const links = subtextRow.querySelectorAll('a[href^="item?id="]');
  for (let i = links.length - 1; i >= 0; i--) {
    const text = (links.item(i)?.textContent ?? '').replace(/\u00a0/g, ' ').trim();
    if (/^discuss$/i.test(text)) {
      return 0;
    }
    const match = /(\d+)\s+comment/i.exec(text);
    if (match?.[1]) {
      return Number.parseInt(match[1], 10);
    }
  }
  return null;
}

function classifyStoryType(info: {
  readonly title: string;
  readonly url: string | null;
  readonly domain: string | null;
  readonly points: number | null;
  readonly author: string | null;
  readonly hasSubtext: boolean;
  readonly pending: boolean;
}): HackerNewsStoryType {
  if (!info.pending && info.hasSubtext && info.points === null && info.author === null) {
    return 'job';
  }
  if (/^ask\s+hn:/i.test(info.title)) {
    return 'ask';
  }
  if (/^show\s+hn:/i.test(info.title)) {
    return 'show';
  }
  if (/^launch\s+hn:/i.test(info.title)) {
    return 'launch';
  }
  if (/^tell\s+hn:/i.test(info.title)) {
    return 'tell';
  }
  if (!info.domain && (!info.url || /^item\?id=/i.test(info.url))) {
    return 'text';
  }
  return 'link';
}

function buildStory(element: HTMLElement, waitingForDom: boolean): HackerNewsStory {
  const subtextRow = findSubtextRow(element);
  const titleLink = findStoryTitleLink(element);
  const title = titleLink?.textContent?.trim() ?? '';
  const url = titleLink?.getAttribute('href')?.trim() || null;
  const domain = element.querySelector('span.sitestr')?.textContent?.trim() || null;
  const rank = parseRank(element);
  const points = parsePoints(subtextRow);
  const author = subtextRow?.querySelector('a[href^="user?id="]')?.textContent?.trim() || null;
  const postedAt = parseHackerNewsTimestamp(
    subtextRow?.querySelector('span.age')?.getAttribute('title'),
  );
  const comments = parseComments(subtextRow);
  // While the document is still streaming, a subtext `<tr>` is only guaranteed
  // complete once its following `tr.spacer` sibling has been parsed.
  const pending = waitingForDom && (subtextRow === null || subtextRow.nextElementSibling === null);
  const type = classifyStoryType({
    title,
    url,
    domain,
    points,
    author,
    hasSubtext: subtextRow !== null,
    pending,
  });
  const isJob = type === 'job';

  let cachedText: string | undefined;
  const readCombinedText = (): string => {
    cachedText ??= [title, domain, author, type].filter(Boolean).join(' ');
    return cachedText;
  };
  let cachedLower: string | undefined;
  const readLowerText = (): string => {
    cachedLower ??= readCombinedText().toLowerCase();
    return cachedLower;
  };

  let cachedFields: FilterFields | undefined;
  const readFields = (): FilterFields => {
    cachedFields ??= createLazyFields(
      {
        text: readCombinedText,
        title: () => title || null,
        domain: () => domain,
        url: () => url,
        author: () => author,
        type: () => type,
        points: () => (points === null ? null : String(points)),
        comments: () => (comments === null ? null : String(comments)),
        rank: () => (rank === null ? null : String(rank)),
      },
      STORY_TEXT_PARTS,
    );
    return cachedFields;
  };

  return {
    element,
    subtextRow,
    id: element.id || null,
    title,
    url,
    domain,
    author,
    points,
    comments,
    rank,
    postedAt,
    type,
    isJob,
    pending,
    readLowerText,
    readFields,
  };
}

export class HackerNewsStoryList implements ItemFilterSource<HackerNewsStory> {
  readonly #env: DomEnvironment;
  readonly #locate: Locate;
  readonly #tracked = new Map<HTMLElement, HackerNewsStory>();
  readonly #pending = new Set<HTMLElement>();
  readonly #addListeners = new Listeners<[HackerNewsStory]>(log);
  readonly #updateListeners = new Listeners<[HackerNewsStory]>(log);
  readonly #removeListeners = new Listeners<[HackerNewsStory]>(log);

  #stop: (() => void) | undefined;
  #stopReady: (() => void) | undefined;

  constructor(env: DomEnvironment, locate: Locate) {
    this.#env = env;
    this.#locate = locate;
  }

  onAdd(listener: (story: HackerNewsStory) => void): () => void {
    for (const story of this.#tracked.values()) {
      callSafely(log, listener, story);
    }
    const remove = this.#addListeners.add(listener);
    this.#ensureStarted();
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  onUpdate(listener: (story: HackerNewsStory) => void): () => void {
    const remove = this.#updateListeners.add(listener);
    this.#ensureStarted();
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  onRemove(listener: (story: HackerNewsStory) => void): () => void {
    const remove = this.#removeListeners.add(listener);
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  stats(): FeedStats {
    let withId = 0;
    for (const story of this.#tracked.values()) {
      if (story.id !== null) {
        withId++;
      }
    }
    return {
      started: this.#stop !== undefined,
      tracked: this.#tracked.size,
      withId,
      withoutId: this.#tracked.size - withId,
      identifying: this.#pending.size,
      unrecognised: 0,
    };
  }

  #ensureStarted(): void {
    if (this.#stop) {
      return;
    }
    this.#stop = this.#env.watch(this.#locate(HN_STORY_ROW), {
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
  }

  #watchDomReady(): void {
    if (this.#stopReady || this.#env.doc.readyState !== 'loading') {
      return;
    }
    const onReady = (): void => {
      this.#stopReady?.();
      this.#stopReady = undefined;
      for (const el of [...this.#pending]) {
        this.#pending.delete(el);
        if (!el.isConnected || !this.#tracked.has(el)) {
          continue;
        }
        const updated = buildStory(el, false);
        this.#tracked.set(el, updated);
        this.#updateListeners.emit(updated);
      }
    };
    this.#env.doc.addEventListener('DOMContentLoaded', onReady, { once: true });
    this.#stopReady = () => this.#env.doc.removeEventListener('DOMContentLoaded', onReady);
  }

  #maybeStop(): void {
    const active =
      this.#addListeners.size + this.#updateListeners.size + this.#removeListeners.size;
    if (active > 0) {
      return;
    }
    this.#stop?.();
    this.#stop = undefined;
    this.#stopReady?.();
    this.#stopReady = undefined;
    this.#tracked.clear();
    this.#pending.clear();
  }

  #enter(element: HTMLElement): void {
    if (
      this.#tracked.has(element) ||
      element.hasAttribute(OWN_ATTR) ||
      // Never hide the focal story header on an `/item?id=` permalink page.
      element.closest('table.fatitem') !== null
    ) {
      return;
    }
    const waiting = this.#env.doc.readyState === 'loading';
    const story = buildStory(element, waiting);
    this.#tracked.set(element, story);
    if (story.pending) {
      this.#pending.add(element);
      this.#watchDomReady();
    }
    this.#addListeners.emit(story);
  }

  #leave(element: HTMLElement): void {
    this.#pending.delete(element);
    const story = this.#tracked.get(element);
    if (!story) {
      return;
    }
    this.#tracked.delete(element);
    this.#removeListeners.emit(story);
  }
}
