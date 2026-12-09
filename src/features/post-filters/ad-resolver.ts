// Session-scoped ad classification & remembered Show/Hide state for Facebook posts.
// Handles async page-world `bridge.postSponsored` queries, transient retryable
// errors, and FIFO-capped preservation across Comet virtualized remounts.

import type { Logger } from '../../core/log';
import type { FacebookPage } from '../../facebook/feature';
import { BridgeError } from '../../core/bridge';

/** Where the page-world answer about a post being an ad stands. */
export type AdAnswer = 'unknown' | 'asking' | 'yes' | 'no';

export interface PostAdTarget {
  readonly post: { readonly element: HTMLElement; readonly id: string | null };
  ad: AdAnswer;
  revealed: boolean | null;
}

interface RememberedPostState {
  readonly ad: Exclude<AdAnswer, 'asking'>;
  readonly revealed: boolean | null;
}

const MAX_REMEMBERED_POSTS = 1000;

const isTransientBridgeError = (error: unknown): boolean =>
  error instanceof BridgeError &&
  (error.failure === 'timeout' || error.failure === 'detached' || error.failure === 'cancelled');

export class PostAdResolver {
  readonly #bridge: FacebookPage['bridge'];
  readonly #log: Logger;
  readonly #remembered = new Map<string, RememberedPostState>();

  constructor(bridge: FacebookPage['bridge'], log: Logger) {
    this.#bridge = bridge;
    this.#log = log;
  }

  /** Restores remembered ad status & revealed note state by post ID, or records current state if unseen. */
  syncRemembered(target: PostAdTarget): void {
    const { id } = target.post;
    if (id === null) {
      return;
    }
    const saved = this.#remembered.get(id);
    if (!saved) {
      this.remember(target);
      return;
    }
    if (saved.ad === 'yes') {
      target.ad = 'yes';
    } else if (saved.ad === 'no' && (target.ad === 'unknown' || target.ad === 'asking')) {
      target.ad = 'no';
    }
    if (target.revealed === null && saved.revealed !== null) {
      target.revealed = saved.revealed;
    }
  }

  /** Persists settled ad status and revealed state by post ID up to the session FIFO cap. */
  remember(target: PostAdTarget): void {
    const { id } = target.post;
    if (id === null) {
      return;
    }
    const ad: RememberedPostState['ad'] = target.ad === 'asking' ? 'unknown' : target.ad;
    if (ad === 'unknown' && target.revealed === null) {
      return;
    }
    const prev = this.#remembered.get(id);
    if (prev && prev.ad === ad && prev.revealed === target.revealed) {
      return;
    }
    if (!prev && this.#remembered.size >= MAX_REMEMBERED_POSTS) {
      const oldest = this.#remembered.keys().next().value;
      if (oldest !== undefined) {
        this.#remembered.delete(oldest);
      }
    }
    this.#remembered.set(id, { ad, revealed: target.revealed });
  }

  /** Clears all remembered session state (e.g. on feed switch or feature stop). */
  clear(): void {
    this.#remembered.clear();
  }

  /**
   * Asks the page-world bridge once whether `target` is an ad. Calls `onSponsored`
   * when confirmed sponsored, or `onSettled` when resolved non-sponsored or failed.
   */
  ask(
    target: PostAdTarget,
    callbacks: {
      readonly isCurrent: () => boolean;
      readonly onSponsored: () => void;
      readonly onSettled: () => void;
    },
  ): void {
    target.ad = 'asking';
    this.#bridge
      .postSponsored(target.post.element)
      .then(
        (sponsored) => {
          if (!callbacks.isCurrent()) {
            return;
          }
          if (sponsored === true) {
            target.ad = 'yes';
            this.remember(target);
            callbacks.onSponsored();
          } else {
            target.ad = 'no';
            this.remember(target);
            callbacks.onSettled();
          }
        },
        (error: unknown) => {
          if (!callbacks.isCurrent()) {
            return;
          }
          // A timeout or a detached post is asked about again on its next update.
          // Any other failure, such as an unavailable bridge, means it is not an ad.
          target.ad = isTransientBridgeError(error) ? 'unknown' : 'no';
          callbacks.onSettled();
        },
      )
      .catch((error: unknown) => this.#log.error('could not filter an ad', error));
  }
}
