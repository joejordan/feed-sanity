import type { PageBridge } from '../core/bridge';
import type { KeepFeedPostsAnswer } from './keep-feed-posts-page';
import { isRecord } from '../core/storage';
import { KEEP_FEED_POSTS, normalizeMaxPosts } from './keep-feed-posts-page';

export type { KeepFeedPostsAnswer };
export { KEEP_FEED_POSTS, normalizeMaxPosts };

/**
 * Checks what the page-world action sent back: `{ enabled, maxPosts, patched }`,
 * or null for anything else. The page can send the same custom events, so
 * nothing else in the answer is trusted.
 */
export function checkKeepFeedPosts(answer: unknown): KeepFeedPostsAnswer | null {
  if (
    !isRecord(answer) ||
    typeof answer.enabled !== 'boolean' ||
    typeof answer.maxPosts !== 'number' ||
    !Number.isFinite(answer.maxPosts) ||
    answer.maxPosts < 0 ||
    !Array.isArray(answer.patched) ||
    !answer.patched.every((name) => typeof name === 'string')
  ) {
    return null;
  }
  return {
    enabled: answer.enabled,
    maxPosts: Math.floor(answer.maxPosts),
    patched: [...answer.patched],
  };
}

/**
 * Configures Facebook's feed-post retention in the page world: `enabled = true`
 * disables Comet's capped-list wiping and feed-card virtualization (with
 * `maxPosts = 0` for unlimited or a positive cap), while `enabled = false`
 * restores Facebook's defaults immediately.
 */
export async function setKeepFeedPosts(
  bridge: Pick<PageBridge, 'run'>,
  enabled: boolean,
  maxPosts = 0,
  signal?: AbortSignal,
): Promise<KeepFeedPostsAnswer | null> {
  return checkKeepFeedPosts(
    await bridge.run(
      KEEP_FEED_POSTS,
      { enabled, maxPosts: enabled ? normalizeMaxPosts(maxPosts) : 0 },
      signal,
    ),
  );
}
