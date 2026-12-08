// The YouTube pages Feed Sanity runs on, and hostname matching for multi-site dispatch.

export const YOUTUBE_MATCHES = ['https://www.youtube.com/*', 'https://youtube.com/*'];

/** Embedded player, API, and auth paths under YOUTUBE_MATCHES to stay out of. */
export const YOUTUBE_EXCLUDE_MATCHES = [
  'https://www.youtube.com/embed/*',
  'https://youtube.com/embed/*',
  'https://www.youtube.com/youtubei/*',
  'https://youtube.com/youtubei/*',
  'https://www.youtube.com/api/*',
  'https://youtube.com/api/*',
  'https://www.youtube.com/signin*',
  'https://youtube.com/signin*',
];

/** True when `hostname` belongs to YouTube's desktop web app. */
export const isYouTubeHost = (hostname: string): boolean =>
  /^(?:www\.)?youtube\.com$/i.test(hostname);
