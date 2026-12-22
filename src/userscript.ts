// Entry point of the userscript build. See vite.userscript.config.ts.
import { createLogger } from './core/log';
import { userscriptPlatform } from './platform/userscript';
import { announceFeedSanityPresence, isWebsiteHost } from './platform/website-presence';
import { start } from './start';

if (isWebsiteHost(location.hostname, false)) {
  announceFeedSanityPresence(document, {
    version: import.meta.env.FEED_SANITY_VERSION ?? '0.0.0',
    runtime: 'userscript',
    browser: 'userscript',
    supportsActions: false,
  });
} else {
  // Nothing awaits this call, so a failure to start has to be reported here.
  start(userscriptPlatform).catch((error: unknown) => {
    createLogger('start').error('failed to start', error);
  });
}
