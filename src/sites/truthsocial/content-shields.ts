// Truth Social Content Shields option-key wiring shared by `feed-filters`,
// `reply-filters`, `truthSocialSite.createPanels`, and standalone Settings.

import type { ContentShieldsConfig } from '../../features/shared/content-shields';
import { contentShieldKeys } from '../../features/shared/content-shields';

export const TS_POST_SHIELD_KEYS = contentShieldKeys('ts_posts', 'ts_keywords');
export const TS_REPLY_SHIELD_KEYS = contentShieldKeys('ts_replies', 'ts_reply_keywords');
export const TS_REPLIES_MATCH_POSTS_KEY = 'ts_replies_match_posts';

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
