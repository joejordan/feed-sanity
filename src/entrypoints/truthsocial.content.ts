import { defineContentScript } from 'wxt/utils/define-content-script';
import { startSite } from '../core/site';
import { extensionPlatform } from '../platform/extension';
import { truthSocialSite } from '../sites/truthsocial';
import { TRUTHSOCIAL_EXCLUDE_MATCHES, TRUTHSOCIAL_MATCHES } from '../sites/truthsocial/urls';

export default defineContentScript({
  matches: [...TRUTHSOCIAL_MATCHES],
  excludeMatches: [...TRUTHSOCIAL_EXCLUDE_MATCHES],
  runAt: 'document_start',
  async main() {
    await startSite(truthSocialSite, extensionPlatform);
  },
});
