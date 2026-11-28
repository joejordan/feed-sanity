// Gmail `ThreadListCapability` built purely on semantic ARIA/DOM observation
// (zero React, zero MAIN-world bridge, strictly Trusted Types safe).

import type { FeedStats, ThreadListCapability, ThreadRow } from '../../capabilities';
import type { DomEnvironment } from '../../core/dom-env';
import type { FilterFields } from '../../core/filter-engine';
import type { Locate } from '../../core/locator';
import { hasBadgeText } from '../../core/dom';
import { createLazyFields, listPart } from '../../core/filter-engine';
import { callSafely, Listeners } from '../../core/listeners';
import { createLogger } from '../../core/log';
import { OWN_ATTR } from '../../core/surface';
import { GMAIL_THREAD_ROW } from './selectors';

const log = createLogger('gmail-threads');

export interface GmailThreadRow extends ThreadRow {
  readonly isAd: boolean;
  readonly readLowerText: () => string;
}

// Strict exact-match ad badges (never unconstrained substring `*=` that could match
// filenames like `Sponsored_Deck.pdf` or user-created labels).
const AD_ATTR_SELECTOR =
  '[data-ad="true"], [data-tooltip="Ad"], [data-tooltip="Sponsored"], [aria-label="Ad"], [aria-label="Sponsored"]';

const NON_AD_TEXT_ANCESTOR =
  '[data-thread-subject], [data-snippet], [role="link"], span[email], .bog, .av';

function extractThreadId(row: Element): string | null {
  const direct =
    row.getAttribute('data-legacy-thread-id') ??
    row.getAttribute('data-thread-id') ??
    row.querySelector('[data-legacy-thread-id]')?.getAttribute('data-legacy-thread-id') ??
    row.querySelector('[data-thread-id]')?.getAttribute('data-thread-id');
  if (direct && direct.length > 0) {
    return direct;
  }
  return row.id && row.id.length > 0 ? row.id : null;
}

function isUnreadRow(row: Element): boolean {
  if (row.getAttribute('data-unread') === 'true' || row.classList.contains('zE')) {
    return true;
  }
  const label = row.getAttribute('aria-label');
  return typeof label === 'string' && /\bunread\b/i.test(label);
}

function isAdRow(row: Element): boolean {
  if (row.getAttribute('data-ad') === 'true' || row.querySelector(AD_ATTR_SELECTOR) !== null) {
    return true;
  }
  // Real user messages carry a sender `span[email]` or Gmail legacy thread ID;
  // avoid text-heuristic false positives on ordinary emails without an explicit ad marker.
  if (
    row.hasAttribute('data-legacy-thread-id') ||
    row.querySelector('[data-legacy-thread-id], span[email]') !== null
  ) {
    return false;
  }
  return hasBadgeText(row, (trimmed) => trimmed === 'Ad' || trimmed === 'Sponsored', {
    maxLength: 16,
    leafElementOnly: true,
    excludeSelector: NON_AD_TEXT_ANCESTOR,
    skipAttr: OWN_ATTR,
    pierceShadow: false,
  });
}

/** Parts whose text a filter's replace action rewrites on screen. */
const GMAIL_TEXT_PARTS: readonly string[] = ['text', 'sender', 'subject', 'snippet', 'label'];

export class GmailThreadList implements ThreadListCapability {
  readonly #env: DomEnvironment;
  readonly #locate: Locate;
  readonly #tracked = new Map<HTMLElement, GmailThreadRow>();
  readonly #addListeners = new Listeners<[GmailThreadRow]>(log);
  readonly #removeListeners = new Listeners<[GmailThreadRow]>(log);
  readonly #resetListeners = new Listeners<[]>(log);

  #stop: (() => void) | undefined;
  #stopUrl: (() => void) | undefined;
  #started = false;

  constructor(env: DomEnvironment, locate: Locate) {
    this.#env = env;
    this.#locate = locate;
  }

  onAdd(listener: (row: GmailThreadRow) => void): () => void {
    for (const row of this.#tracked.values()) {
      callSafely(log, listener, row);
    }
    const remove = this.#addListeners.add(listener);
    this.#ensureStarted();
    return () => {
      remove();
      this.#maybeStop();
    };
  }

  onRemove(listener: (row: GmailThreadRow) => void): () => void {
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

  stats(): FeedStats {
    let withId = 0;
    for (const row of this.#tracked.values()) {
      if (row.id !== null) {
        withId++;
      }
    }
    return {
      started: this.#started,
      tracked: this.#tracked.size,
      withId,
      withoutId: this.#tracked.size - withId,
      identifying: 0,
      unrecognised: 0,
    };
  }

  #ensureStarted(): void {
    if (this.#stop) {
      return;
    }
    this.#started = true;
    this.#stop = this.#env.watch(this.#locate(GMAIL_THREAD_ROW), {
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
      this.#resetListeners.emit();
    });
  }

  #maybeStop(): void {
    const active = this.#addListeners.size + this.#removeListeners.size + this.#resetListeners.size;
    if (active > 0) {
      return;
    }
    this.#started = false;
    this.#stop?.();
    this.#stop = undefined;
    this.#stopUrl?.();
    this.#stopUrl = undefined;
    this.#tracked.clear();
  }

  #enter(element: HTMLElement): void {
    if (this.#tracked.has(element) || element.hasAttribute(OWN_ATTR)) {
      return;
    }
    let cachedLower: string | undefined;
    const readLowerText = (): string => {
      cachedLower ??= (element.textContent ?? '').toLowerCase();
      return cachedLower;
    };
    const isAd = isAdRow(element);
    const readFields = (): FilterFields =>
      createLazyFields(
        {
          text: () => element.textContent ?? '',
          sender: () => {
            const senderEl = element.querySelector('span[email], .yW');
            const emailAttr = senderEl?.getAttribute('email') ?? '';
            const senderName = senderEl?.textContent?.trim() ?? '';
            return emailAttr && !senderName.includes(emailAttr)
              ? `${senderName} <${emailAttr}>`.trim()
              : senderName || emailAttr;
          },
          subject: () =>
            element.querySelector('[data-thread-subject], .bog')?.textContent?.trim() ?? '',
          snippet: () => element.querySelector('[data-snippet], .y2')?.textContent?.trim() ?? '',
          label: () =>
            listPart(
              [...element.querySelectorAll('.av, [data-label-name]')].map(
                (el) => el.textContent?.trim() ?? '',
              ),
            ),
          sponsored: () => (isAd ? 'sponsored' : null),
        },
        GMAIL_TEXT_PARTS,
      );
    const row: GmailThreadRow = {
      element,
      id: extractThreadId(element),
      unread: isUnreadRow(element),
      isAd,
      readLowerText,
      readFields,
    };
    this.#tracked.set(element, row);
    this.#addListeners.emit(row);
  }

  #leave(element: HTMLElement): void {
    const row = this.#tracked.get(element);
    if (!row) {
      return;
    }
    this.#tracked.delete(element);
    this.#removeListeners.emit(row);
  }
}
