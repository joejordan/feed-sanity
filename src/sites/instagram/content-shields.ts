// Instagram Content Shields option-key wiring shared by `ig_feed_filters`,
// `instagramSite.createPanels`, and standalone Settings.

import { contentShieldKeys, singleScopeShieldsConfig } from '../../features/shared/content-shields';

export const IG_POST_SHIELD_KEYS = contentShieldKeys('ig_posts', 'ig_keywords');

export const INSTAGRAM_CONTENT_SHIELDS_CONFIG = singleScopeShieldsConfig(
  'Instagram',
  IG_POST_SHIELD_KEYS,
);
