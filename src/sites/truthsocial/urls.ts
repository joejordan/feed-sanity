// Keep this file free of DOM or browser-API imports so Node build configs
// (`vite.userscript.config.ts`, `src/sites/manifest.ts`) and content scripts
// can import Truth Social's URL match rules directly.

import { isHttpsOnDomains } from '../../core/urls.ts';

export const TRUTHSOCIAL_MATCHES: readonly string[] = [
  'https://truthsocial.com/*',
  'https://www.truthsocial.com/*',
];

export const TRUTHSOCIAL_EXCLUDE_MATCHES: readonly string[] = [
  'https://truthsocial.com/oauth/*',
  'https://www.truthsocial.com/oauth/*',
  'https://truthsocial.com/api/*',
  'https://www.truthsocial.com/api/*',
];

/** Truth Social's site and Rumble video CDN domains allowed for video downloads. */
const MEDIA_DOMAINS = ['truthsocial.com', 'cdn.rumble.cloud'];

/** True for Truth Social hosts (`truthsocial.com` and `www.truthsocial.com`). */
export const isTruthSocialHost = (hostname: string): boolean =>
  /^(?:www\.)?truthsocial\.com$/i.test(hostname);

/**
 * True when `address` is an `https:` URL on Truth Social's static asset host
 * or Rumble's progressive MP4 CDN (`*.cdn.rumble.cloud`), with no embedded
 * credentials or custom port.
 */
export function isTruthSocialMediaAddress(address: string): boolean {
  return isHttpsOnDomains(address, MEDIA_DOMAINS);
}
