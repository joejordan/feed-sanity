import { defineContentScript } from 'wxt/utils/define-content-script';
import { startSite } from '../core/site';
import { extensionPlatform } from '../platform/extension';
import { hackernewsSite } from '../sites/hackernews';
import { HACKERNEWS_EXCLUDE_MATCHES, HACKERNEWS_MATCHES } from '../sites/hackernews/urls';

export default defineContentScript({
  matches: [...HACKERNEWS_MATCHES],
  excludeMatches: [...HACKERNEWS_EXCLUDE_MATCHES],
  runAt: 'document_start',
  async main() {
    await startSite(hackernewsSite, extensionPlatform);
  },
});
