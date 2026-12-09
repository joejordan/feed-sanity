// Truth Social Content Shields option-key wiring shared by `feed-filters`,
// `reply-filters`, `truthSocialSite.createPanels`, and standalone Settings.

import type { ContentHideReason, ContentShieldState } from '../../core/content-signals';
import type { ContentShieldsConfig } from '../../features/shared/content-shields';
import type { TruthSocialStatus } from './statuses';
import { evaluateContentShields, hasActiveContentShields } from '../../core/content-signals';
import { contentShieldKeys } from '../../features/shared/content-shields';

export const TS_POST_SHIELD_KEYS = contentShieldKeys('ts_posts', 'ts_keywords');
export const TS_REPLY_SHIELD_KEYS = contentShieldKeys('ts_replies', 'ts_reply_keywords');
export const TS_REPLIES_MATCH_POSTS_KEY = 'ts_replies_match_posts';

/** Evaluates Content Shields and muted keywords lazily (reads `status.signals` only when shields are active). */
export function classifyStatusContentShield(
  status: TruthSocialStatus,
  state: ContentShieldState,
  keywords: readonly string[],
): ContentHideReason | 'keyword' | null {
  if (status.pending) {
    return null;
  }
  if (hasActiveContentShields(state)) {
    const shieldReason = evaluateContentShields(status.signals, state);
    if (shieldReason !== null) {
      return shieldReason;
    }
  }
  if (keywords.length > 0) {
    const lower = status.readLowerText();
    if (keywords.some((word) => lower.includes(word))) {
      return 'keyword';
    }
  }
  return null;
}

export const TRUTHSOCIAL_CONTENT_SHIELDS_CONFIG: ContentShieldsConfig = {
  siteName: 'Truth Social',
  scopes: [
    {
      id: 'posts',
      label: 'Feed Posts',
      nounSingular: 'post',
      nounPlural: 'posts',
      keys: TS_POST_SHIELD_KEYS,
    },
    {
      id: 'replies',
      label: 'Replies',
      nounSingular: 'reply',
      nounPlural: 'replies',
      keys: TS_REPLY_SHIELD_KEYS,
      matchPrimaryKey: TS_REPLIES_MATCH_POSTS_KEY,
      matchPrimaryLabel: 'Use the same shields as Feed Posts',
    },
  ],
};
