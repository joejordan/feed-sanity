// DOM selectors and `LocatorSpec`s for Truth Social (`truthsocial.com`).
// Prefer stable `data-testid` attributes and semantic roles over Tailwind classes.

import type { LocatorSpec } from '../../core/locator';

const SEEN = '2026-12-08';

/** Primary post/reply card selector across timelines, profiles, groups, and threads. */
export const TS_STATUS_SELECTOR = 'div[data-testid="status"]';

/** Virtualized `react-virtuoso` item list container across feeds, profiles, and post threads. */
export const TS_VIRTUOSO_LIST_SELECTOR = '[data-testid="virtuoso-item-list"]';

/** Direct item wrapper inside `react-virtuoso` lists (requires 1 px collapse rather than display: none). */
export const TS_VIRTUOSO_ITEM_SELECTOR = `${TS_VIRTUOSO_LIST_SELECTOR} > div[data-index]`;

/** Primary post/reply element rendered across feeds, profiles, groups, search, and threads. */
export const TS_STATUS: LocatorSpec = {
  name: 'truthsocial-status',
  mode: 'first',
  strategies: [
    {
      selector: TS_STATUS_SELECTOR,
      seen: SEEN,
      note: 'Primary Truth Social status card across timelines, profiles, groups, and threads.',
    },
  ],
};

/** Non-status ad slot markers (GPT slots, skeletons, HTML card ads) collapsed purely via CSS. */
export const TS_NON_STATUS_AD_MARKERS = [
  '[data-testid="gpt-slot"]',
  '[data-testid="gpt-skeleton"]',
  'iframe[title="sponsored-content"]',
] as const;

export const TS_NON_STATUS_AD_MARKER_SELECTOR = TS_NON_STATUS_AD_MARKERS.join(', ');

/** Virtualized list items containing a non-status ad slot (status-level ads/boosts are handled by `createItemFilterController` so `/settings/boosts`, `keep`, and `showNote` work). */
export const TS_AD_ITEM_SELECTOR = `${TS_VIRTUOSO_LIST_SELECTOR} > [data-index]:has(${TS_NON_STATUS_AD_MARKER_SELECTOR})`;

/** Top banner GPT slot (outside virtuoso lists). */
export const TS_TOP_BANNER_AD_SELECTOR = '[data-testid="top-banner-ad"]';

/** Logged-out full-screen interstitial ad modal (excludes Watch viewer and content/thread modals that embed in-feed GPT ad slots). */
export const TS_INTERSTITIAL_AD_SELECTOR =
  '[data-testid="modal"]:has([data-testid="gpt-slot"]):not(:has([data-testid="video-container"], video, [data-testid="status"], [data-testid="thread-container"]))';

/** Locator for tracking ad-only items in Virtuoso lists for Stats for Nerds and badge counts. */
export const TS_AD_SLOT: LocatorSpec = {
  name: 'truthsocial-ad-slot',
  mode: 'any',
  strategies: [
    {
      selector: TS_NON_STATUS_AD_MARKER_SELECTOR,
      seen: SEEN,
      note: 'Google Publisher Tag slots, ad skeletons, and HTML sponsored card iframes.',
    },
  ],
};

/** Native HTML5 `<video>` element inside posts and the Watch viewer. */
export const TS_VIDEO: LocatorSpec = {
  name: 'truthsocial-video',
  mode: 'any',
  strategies: [
    {
      selector: 'video[data-testid="video"]',
      seen: SEEN,
      note: 'Primary Rumble-backed progressive MP4 video element.',
    },
    {
      selector: '[data-testid="video-container"] video',
      seen: SEEN,
      note: 'Fallback video element inside Truth Social video containers.',
    },
  ],
};

/** Native player control buttons inside `[data-testid="video-container"]`. */
export const TS_VIDEO_CONTROL: LocatorSpec = {
  name: 'truthsocial-video-control',
  mode: 'any',
  strategies: [
    {
      selector:
        '[data-testid="video-container"] button, [data-testid="video-container"] [role="slider"], [data-testid="video-container"] input[type="range"]',
      seen: SEEN,
    },
  ],
};

/** Video player container wrapping `video[data-testid="video"]`. */
export const TS_VIDEO_CONTAINER_SELECTOR = '[data-testid="video-container"]';

/** Status markup, account, and quoted-status selectors. */
export const TS_MARKUP_SELECTOR = 'p[data-testid="markup"]';
export const TS_ACCOUNT_SELECTOR = '[data-testid="account"]';
export const TS_QUOTED_STATUS_SELECTOR = '[data-testid="quoted-status"]';

/** Clutter and Truth+ promo selectors. */
export const TS_TRUTH_PLUS_PANEL_SELECTOR = '[data-testid="truth-plus-panel"]';
export const TS_HOME_LIVE_TV_SELECTOR = '[data-testid="home-live-tv-carousel"]';
export const TS_LIVE_ON_TRUTH_PLUS_SELECTOR = '[data-testid="live-on-truth-plus-carousel"]';
export const TS_ACCOUNT_CAROUSEL_SELECTOR = '[data-testid="account-carousel"]';
export const TS_ANNOUNCEMENT_SELECTOR = '[data-testid="announcement"]';
export const TS_MESSAGES_TRIGGER_SELECTOR = 'div.messages-trigger';
export const TS_AI_SEARCH_NAV_SELECTOR = 'aside a[href="/ai-search"], nav a[href="/ai-search"]';
export const TS_SIGN_UP_PANEL_SELECTOR = '[data-testid="sign-up-panel"]';
export const TS_MEDIA_PANEL_GRID_SELECTOR = '[data-testid="media-panel-grid"]';
export const TS_SIGN_UP_BANNER_SELECTOR = '[data-testid="banner"], [data-testid="cta-banner"]';
/** Floating UI dropdown menu portal rendered by Truth Social (`ul > li > a[role="button"]`). */
export const TS_DROPDOWN_MENU_SELECTOR = '[data-testid="dropdown-menu"]';
/** Right sidebar rail (`ASIDE + MAIN + ASIDE` layout; avoids matching the left nav rail). */
export const TS_RIGHT_RAIL_SELECTOR = 'main + aside';
