// Instagram Content Shields option-key wiring shared by `ig_feed_filters`,
// `ig_comment_filters`, `instagramSite.createPanels`, and standalone Settings.

import { contentShieldKeys, dualScopeShieldsConfig } from '../../features/shared/content-shields';

export const IG_POST_SHIELD_KEYS = contentShieldKeys('ig_posts', 'ig_keywords');
export const IG_COMMENT_SHIELD_KEYS = contentShieldKeys('ig_comments', 'ig_comment_keywords');
export const IG_COMMENTS_MATCH_POSTS_KEY = 'ig_comments_match_posts';

export const INSTAGRAM_CONTENT_SHIELDS_CONFIG = dualScopeShieldsConfig({
  siteName: 'Instagram',
  postKeys: IG_POST_SHIELD_KEYS,
  threadScopeId: 'comments',
  threadLabel: 'Comments',
  threadNounSingular: 'comment',
  threadNounPlural: 'comments',
  threadKeys: IG_COMMENT_SHIELD_KEYS,
  matchPrimaryKey: IG_COMMENTS_MATCH_POSTS_KEY,
});
