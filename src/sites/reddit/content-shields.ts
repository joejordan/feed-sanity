// Reddit Content Shields option-key wiring shared by `reddit_feed_filters`,
// `redditSite.createPanels`, and standalone Settings.

import { contentShieldKeys, singleScopeShieldsConfig } from '../../features/shared/content-shields';

export const REDDIT_POST_SHIELD_KEYS = contentShieldKeys('reddit_posts', 'reddit_keywords');

export const REDDIT_CONTENT_SHIELDS_CONFIG = singleScopeShieldsConfig(
  'Reddit',
  REDDIT_POST_SHIELD_KEYS,
);
