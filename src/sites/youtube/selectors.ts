// Named YouTube DOM locators (empirically verified against live 2026 YouTube:
// Polymer + Signals ViewModel `yt-lockup-view-model`, `ytd-rich-grid-renderer`,
// `ytd-watch-flexy`, `ytd-shorts`, and same-origin `iframe#chatframe`).
// Every entry is inspectable and overridable in Options -> Diagnostics.

import { anyOf } from '../../core/locator';

const SEEN = '2026-12-01';

const YT_FEED_ITEM_SELECTORS = [
  'ytd-browse:not([hidden]) ytd-rich-item-renderer',
  'ytd-browse:not([hidden]) ytd-grid-video-renderer',
  'ytd-search:not([hidden]) ytd-video-renderer',
  'ytd-search:not([hidden]) ytd-ad-slot-renderer',
  'ytd-search:not([hidden]) ytd-search-pyv-renderer',
  'ytd-watch-flexy:not([hidden]) #related yt-lockup-view-model:not(ytd-ad-slot-renderer yt-lockup-view-model, ytd-in-feed-ad-layout-renderer yt-lockup-view-model)',
  'ytd-watch-flexy:not([hidden]) #related ytd-ad-slot-renderer',
] as const;

/** Video/ad cards across Home, Subscriptions, Search, Channel grids, and Watch `#related`. */
export const YT_FEED_ITEM_SELECTOR = YT_FEED_ITEM_SELECTORS.join(', ');

export const YT_FEED_ITEM = anyOf(
  'yt-feed-item',
  YT_FEED_ITEM_SELECTORS.map((selector) => ({ selector, seen: SEEN })),
);

/** Shorts shelves & navigation links across Home, Subscriptions, Search, and Channel pages. */
export const YT_SHORTS_ALL = anyOf('yt-shorts-all', [
  { selector: 'ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])', seen: SEEN },
  { selector: 'ytd-rich-shelf-renderer[is-shorts]', seen: SEEN },
  {
    selector:
      'grid-shelf-view-model:has(ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2)',
    seen: SEEN,
  },
  { selector: 'ytd-reel-shelf-renderer', seen: SEEN },
  { selector: 'ytd-mini-guide-entry-renderer:has(a[href^="/shorts"])', seen: SEEN },
  { selector: 'ytd-guide-entry-renderer:has(a[href^="/shorts"])', seen: SEEN },
  // Since late 2026 the guide's Shorts link has no `href`. The check keeps channels named "Shorts".
  { selector: 'ytd-guide-entry-renderer:has(a[title="Shorts"]:not([href]))', seen: '2026-12-22' },
  {
    selector: 'ytd-mini-guide-entry-renderer:has(a[title="Shorts"]:not([href]))',
    seen: '2026-12-22',
  },
  { selector: 'yt-tab-shape[tab-title="Shorts"]', seen: SEEN },
]);

/** Home feed category filter chips bar (`ytd-feed-filter-chip-bar-renderer`). */
export const YT_HOME_CHIPS = anyOf('yt-home-chips', [
  { selector: 'ytd-browse[page-subtype="home"] ytd-feed-filter-chip-bar-renderer', seen: SEEN },
]);

/** Non-Shorts promo/news shelves on Home (e.g. Top news, Playables, Podcasts, Movies). */
export const YT_HOME_SHELVES = anyOf('yt-home-shelves', [
  {
    selector:
      'ytd-browse[page-subtype="home"] ytd-rich-section-renderer:has(ytd-rich-shelf-renderer:not([is-shorts]))',
    seen: SEEN,
  },
]);

/** Display/companion ad slots (presentation-only hiding; never blocks ad requests). */
export const YT_AD_SLOTS = anyOf('yt-ad-slots', [
  { selector: '#masthead-ad', seen: SEEN },
  { selector: '#player-ads', seen: SEEN },
  { selector: 'ytd-companion-slot-renderer', seen: SEEN },
  { selector: 'ytd-action-companion-ad-renderer', seen: SEEN },
  {
    selector: 'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]',
    seen: SEEN,
  },
]);

/** AI Ask buttons (search box, Watch action row, in-player quick actions) and `PAyouchat` panel. */
export const YT_AI_ASK_CANDIDATE = anyOf('yt-ai-ask', [
  { selector: 'ytd-watch-metadata #flexible-item-buttons yt-button-view-model', seen: SEEN },
  { selector: '#movie_player yt-player-quick-action-buttons button-view-model', seen: SEEN },
  { selector: 'yt-searchbox button-view-model:has(> button[aria-label])', seen: '2026-12-22' },
  {
    selector: 'ytd-engagement-panel-section-list-renderer[target-id="PAyouchat"]',
    seen: SEEN,
  },
]);

/** Channel merchandise shelf under Watch metadata. */
export const YT_MERCH_SHELF = anyOf('yt-merch-shelf', [
  { selector: 'ytd-merch-shelf-renderer', seen: SEEN },
  { selector: 'ytd-product-details-renderer', seen: SEEN },
]);

/** End-screen video overlay cards inside `#movie_player`. */
export const YT_ENDSCREENS = anyOf('yt-endscreens', [
  { selector: '#movie_player .ytp-ce-element', seen: SEEN },
]);

/** Ambient Mode `#cinematics` glow canvases behind the Watch player. */
export const YT_AMBIENT_MODE = anyOf('yt-ambient-mode', [
  { selector: 'ytd-watch-flexy #cinematics', seen: SEEN },
]);

/** Watch page comments section. */
export const YT_WATCH_COMMENTS = anyOf('yt-watch-comments', [
  { selector: 'ytd-watch-flexy ytd-comments#comments', seen: SEEN },
]);

/** Watch page comment threads (`ytd-comment-thread-renderer`). */
export const YT_COMMENT_THREAD = anyOf(
  'yt-comment-thread',
  [
    { selector: 'ytd-watch-flexy ytd-comments#comments ytd-comment-thread-renderer', seen: SEEN },
    { selector: 'ytd-comments#comments ytd-comment-thread-renderer', seen: SEEN },
  ],
  { optional: true },
);

/** Watch page right-hand sidebar recommendations (`#related`). */
export const YT_WATCH_RELATED = anyOf('yt-watch-related', [
  { selector: 'ytd-watch-flexy #related', seen: SEEN },
]);

/** Live Chat panel host on Watch pages. */
export const YT_LIVE_CHAT_FRAME = anyOf('yt-live-chat-frame', [
  { selector: 'ytd-live-chat-frame#chat', seen: SEEN },
]);

/** Primary Watch & Shorts `<video>` elements (excludes hidden 0x0 inline preview videos). */
export const YT_VIDEO = anyOf(
  'yt-video',
  [
    { selector: '#movie_player video.html5-main-video', seen: SEEN },
    { selector: '#shorts-player video.html5-main-video', seen: SEEN },
  ],
  { optional: true },
);

/** Native player control buttons & sliders inside `#movie_player`. */
export const YT_VIDEO_CONTROLS = anyOf('yt-video-controls', [
  {
    selector:
      '#movie_player .ytp-chrome-controls button, #movie_player .ytp-chrome-controls [role="slider"]',
    seen: SEEN,
  },
]);

/** Live Chat text message rows scoped strictly to `#items` (excludes nested pinned banner copies). */
export const YT_LIVE_CHAT_MESSAGE_SELECTOR = '#items yt-live-chat-text-message-renderer';

/** Live Chat monetization rows (Super Chats, Super Stickers, memberships/gifts, donations, Jewels) & ticker inside `iframe#chatframe`. */
export const YT_LIVE_CHAT_PAID_SELECTOR = [
  '#items yt-live-chat-paid-message-renderer',
  '#items yt-live-chat-paid-sticker-renderer',
  '#items yt-live-chat-membership-item-renderer',
  '#items ytd-sponsorships-live-chat-gift-purchase-announcement-renderer',
  '#items ytd-sponsorships-live-chat-gift-redemption-announcement-renderer',
  '#items yt-live-chat-donation-announcement-renderer',
  '#items yt-gift-message-view-model',
  'yt-live-chat-ticker-renderer',
].join(', ');

/** Live Chat floating emoji reactions inside `iframe#chatframe`. */
export const YT_LIVE_CHAT_REACTIONS_SELECTOR =
  'yt-reaction-control-panel-overlay-view-model, yt-emoji-fountain-view-model';

/** Bottom-right floating Miniplayer on main YouTube pages that the filter dock shifts clear of. */
export const YT_DOCK_OBSTACLE_SELECTOR = 'ytd-miniplayer[active]';

/** Bottom Live Chat composer bar inside `iframe#chatframe` that the Live Chat dock lifts above. */
export const YT_LIVE_CHAT_OBSTACLE_SELECTOR = '#input-panel, yt-live-chat-message-input-renderer';
