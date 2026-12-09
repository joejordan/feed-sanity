import { anyOf, firstOf } from '../../core/locator';

/** Tweet cards in X's virtualized timeline and detail threads. */
export const X_TWEET = anyOf('x-tweet', [
  { selector: 'article[data-testid="tweet"]', seen: '2026-11-22' },
]);

/** Video elements inside X timeline posts and media viewers. */
export const X_VIDEO = anyOf('x-video', [{ selector: 'video', seen: '2026-11-22' }], {
  optional: true,
});

/** Interactive controls overlaying an X video player (buttons, native scrubber, links). */
export const X_VIDEO_CONTROL = anyOf('x-video-control', [
  {
    selector:
      'button, [role=button], [role=slider], input[type="range"], [data-testid*="scrubber" i], [aria-label*="seek" i], [aria-label*="timeline" i], [aria-label*="progress" i], a[href]',
    seen: '2026-11-23',
  },
]);

/** Right sidebar column ("What's happening", "Who to follow", News/Scores). */
export const X_SIDEBAR = anyOf('x-sidebar', [
  { selector: '[data-testid="sidebarColumn"]', seen: '2026-11-22' },
]);

/** Grok left-nav link, floating drawer, and post/detail/reply Grok action buttons. */
export const X_NAV_GROK = anyOf('x-nav-grok', [
  { selector: 'a[href="/i/grok"]', seen: '2026-11-22' },
  { selector: 'a[href^="/i/grok?"]', seen: '2026-11-25' },
  { selector: 'a[href^="/i/grok/"]', seen: '2026-11-25' },
  { selector: '[data-testid="GrokDrawer"]', seen: '2026-11-22' },
  { selector: '[data-testid="grokImgGen"]', seen: '2026-11-25' },
  { selector: ':is(button, [role="button"])[aria-label="Grok actions"]', seen: '2026-11-25' },
  {
    selector:
      'article[data-testid="tweet"] :is(button, [role="button"]):is([aria-label="Grok" i], [aria-label^="Grok " i], [aria-label^="Ask Grok" i], [aria-label*="with Grok" i], [data-testid*="grok" i])',
    seen: '2026-11-25',
  },
]);

/** Premium subscription tab in left navigation. */
export const X_NAV_PREMIUM = anyOf('x-nav-premium', [
  { selector: '[data-testid="premium-hub-tab"]', seen: '2026-11-22' },
  { selector: 'a[href="/i/premium_sign_up"]', seen: '2026-11-22' },
]);

/** Explore tab in left navigation. */
export const X_NAV_EXPLORE = anyOf('x-nav-explore', [
  { selector: '[data-testid="AppTabBar_Explore_Link"]', seen: '2026-11-22' },
]);

/** Timeline tab buttons ("For you", "Following", pinned Lists) on `/home`. */
export const X_TIMELINE_TAB = anyOf('x-timeline-tab', [
  { selector: '[data-testid="primaryColumn"] [role="tab"]', seen: '2026-11-22' },
]);

/** Detail pane on `x.com/settings/display` (Settings right column, primary column fallback, or modal). */
export const X_DISPLAY_SETTINGS = firstOf('x-display-settings', [
  { selector: 'section[aria-labelledby="detail-header"]', seen: '2026-11-24' },
  { selector: '[data-testid="primaryColumn"]', seen: '2026-11-24' },
  { selector: '[role="dialog"]', seen: '2026-11-24' },
]);

/** Bottom-right floating drawers & launchers (DM drawer, New Chat button, Grok launcher) that the filter dock clears. */
export const X_DOCK_OBSTACLE_SELECTOR = [
  '[data-testid="DMDrawer"]',
  '[data-testid="chat-drawer-main"]',
  '[data-testid="GrokDrawer"]',
  '[data-testid="GrokDrawerHeader"]',
].join(', ');
