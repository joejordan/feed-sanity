import { defineContentScript } from 'wxt/utils/define-content-script';
import { startSite } from '../core/site';
import { extensionPlatform } from '../platform/extension';
import { youtubeSite } from '../sites/youtube';
import { YOUTUBE_EXCLUDE_MATCHES, YOUTUBE_MATCHES } from '../sites/youtube/urls';

export default defineContentScript({
  matches: [...YOUTUBE_MATCHES],
  excludeMatches: [...YOUTUBE_EXCLUDE_MATCHES],
  runAt: 'document_start',
  async main() {
    await startSite(youtubeSite, extensionPlatform);
  },
});
