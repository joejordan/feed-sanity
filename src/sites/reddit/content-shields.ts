// Reddit Content Shields option-key wiring shared by `reddit_feed_filters`,
// `reddit_comment_filters`, `redditSite.createPanels`, and standalone Settings.

import { contentShieldKeys, dualScopeShieldsConfig } from '../../features/shared/content-shields';

export const REDDIT_POST_SHIELD_KEYS = contentShieldKeys('reddit_posts', 'reddit_keywords');
export const REDDIT_COMMENT_SHIELD_KEYS = contentShieldKeys(
  'reddit_comments',
  'reddit_comment_keywords',
);
export const REDDIT_COMMENTS_MATCH_POSTS_KEY = 'reddit_comments_match_posts';

export const REDDIT_CONTENT_SHIELDS_CONFIG = dualScopeShieldsConfig({
  siteName: 'Reddit',
  postKeys: REDDIT_POST_SHIELD_KEYS,
  threadScopeId: 'comments',
  threadLabel: 'Comments',
  threadNounSingular: 'comment',
  threadNounPlural: 'comments',
  threadKeys: REDDIT_COMMENT_SHIELD_KEYS,
  matchPrimaryKey: REDDIT_COMMENTS_MATCH_POSTS_KEY,
});
