// X (Twitter) Content Shields option-key wiring shared by `x_feed_filters`,
// `xSite.createPanels`, and standalone Settings.

import { contentShieldKeys, singleScopeShieldsConfig } from '../../features/shared/content-shields';

export const X_POST_SHIELD_KEYS = contentShieldKeys('x_posts', 'x_keywords');

export const X_CONTENT_SHIELDS_CONFIG = singleScopeShieldsConfig('X', X_POST_SHIELD_KEYS);
