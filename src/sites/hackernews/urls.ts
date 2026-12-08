// Keep this file free of DOM or browser-API imports so Node build configs
// (`vite.userscript.config.ts`, `src/sites/manifest.ts`) and content scripts
// can import Hacker News's URL match rules directly.

export const HACKERNEWS_MATCHES: readonly string[] = ['https://news.ycombinator.com/*'];

export const HACKERNEWS_EXCLUDE_MATCHES: readonly string[] = [];

/** True for Hacker News hosts (`news.ycombinator.com`). */
export const isHackerNewsHost = (hostname: string): boolean =>
  /^news\.ycombinator\.com$/i.test(hostname);
