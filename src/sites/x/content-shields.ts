// X (Twitter) Content Shields option-key wiring shared by `x_feed_filters`,
// `x_reply_filters`, `xSite.createPanels`, and standalone Settings.

import { contentShieldKeys, dualScopeShieldsConfig } from '../../features/shared/content-shields';

export const X_POST_SHIELD_KEYS = contentShieldKeys('x_posts', 'x_keywords');
export const X_REPLY_SHIELD_KEYS = contentShieldKeys('x_replies', 'x_reply_keywords');
export const X_REPLIES_MATCH_POSTS_KEY = 'x_replies_match_posts';

export const X_CONTENT_SHIELDS_CONFIG = dualScopeShieldsConfig({
  siteName: 'X',
  postKeys: X_POST_SHIELD_KEYS,
  threadScopeId: 'replies',
  threadLabel: 'Replies',
  threadNounSingular: 'reply',
  threadNounPlural: 'replies',
  threadKeys: X_REPLY_SHIELD_KEYS,
  matchPrimaryKey: X_REPLIES_MATCH_POSTS_KEY,
});
