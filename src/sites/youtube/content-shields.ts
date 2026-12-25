// YouTube Content Shields option-key wiring shared by `yt_comment_filters`,
// `yt_live_chat`, `youtubeSite.createPanels`, and standalone Settings.

import type { ContentShieldsConfig } from '../../features/shared/content-shields';
import {
  contentShieldKeys,
  liveChatShieldScopeConfig,
} from '../../features/shared/content-shields';

export const YT_COMMENT_SHIELD_KEYS = contentShieldKeys('yt_comments', 'yt_comment_keywords');
export const YT_LIVE_CHAT_SHIELD_KEYS = contentShieldKeys('yt_chat', 'yt_chat_keywords');

export const YOUTUBE_CONTENT_SHIELDS_CONFIG: ContentShieldsConfig = {
  siteName: 'YouTube',
  scopes: [
    {
      id: 'comments',
      label: 'Comments',
      nounSingular: 'comment',
      nounPlural: 'comments',
      keys: YT_COMMENT_SHIELD_KEYS,
    },
    liveChatShieldScopeConfig(YT_LIVE_CHAT_SHIELD_KEYS),
  ],
};
