// YouTube Content Shields option-key wiring shared by `yt_comment_filters`,
// `youtubeSite.createPanels`, and standalone Settings.

import { contentShieldKeys, singleScopeShieldsConfig } from '../../features/shared/content-shields';

export const YT_COMMENT_SHIELD_KEYS = contentShieldKeys('yt_comments', 'yt_comment_keywords');

export const YOUTUBE_CONTENT_SHIELDS_CONFIG = singleScopeShieldsConfig(
  'YouTube',
  YT_COMMENT_SHIELD_KEYS,
  'Comments',
  { id: 'comments', nounSingular: 'comment', nounPlural: 'comments' },
);
