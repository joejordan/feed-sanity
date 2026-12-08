import type { Platform } from './core/platform';
import { SiteRegistry } from './core/site';
import { facebookSite } from './sites/facebook';
import { gmailSite } from './sites/gmail';
import { hackernewsSite } from './sites/hackernews';
import { instagramSite } from './sites/instagram';
import { redditSite } from './sites/reddit';
import { truthSocialSite } from './sites/truthsocial';
import { xSite } from './sites/x';
import { youtubeSite } from './sites/youtube';

/** Registry of all compiled site adapters (Facebook, X, YouTube, Instagram, Reddit, Gmail, Hacker News, Truth Social). */
export const siteRegistry = new SiteRegistry()
  .register(facebookSite)
  .register(xSite)
  .register(youtubeSite)
  .register(instagramSite)
  .register(redditSite)
  .register(gmailSite)
  .register(hackernewsSite)
  .register(truthSocialSite);

/** Starts the matching site adapter on the current page. Shared by userscript and tests. */
export function start(platform: Platform): Promise<string[]> {
  const matched = siteRegistry.matchHost(location.hostname);
  return matched ? matched.start(platform) : Promise.resolve([]);
}
