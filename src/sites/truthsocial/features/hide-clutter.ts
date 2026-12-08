// Truth Social Truth+ & distraction blocking:
// - Truth+ promo card (including its animated border wrapper), Live TV carousels,
//   in-feed Truth+ carousel (1 px Virtuoso-safe collapse), right-rail Live block,
//   and Truth+ left-nav button
// - Ask Perplexity AI search link
// - Above-feed avatar carousel & site promo announcements (1 px collapse if inside Virtuoso)
// - Right sidebar modules (Topics, Suggested Groups, or entire right rail)
// - Floating bottom-right Messages dock
// - Unread red notification dots on Home feed tabs (`[role="tablist"] button[role="tab"]`)
// - Optional Discover / Groups / Boosted Truths left-nav items
// - Logged-out sign-up panels, media grid, and fixed bottom sign-up banners
// - Optional wider main timeline column

import { addStyle } from '../../../core/dom';
import { watchOptionScope } from '../../../core/options';
import {
  COLLAPSE_HIDE_DECLARATIONS,
  createHiddenTargetTracker,
  OWN_ATTR,
} from '../../../core/surface';
import { defineTruthSocialFeature } from '../feature';
import {
  TS_ACCOUNT_CAROUSEL_SELECTOR,
  TS_AI_SEARCH_NAV_SELECTOR,
  TS_ANNOUNCEMENT_SELECTOR,
  TS_HOME_LIVE_TV_SELECTOR,
  TS_LIVE_ON_TRUTH_PLUS_SELECTOR,
  TS_MEDIA_PANEL_GRID_SELECTOR,
  TS_MESSAGES_TRIGGER_SELECTOR,
  TS_RIGHT_RAIL_SELECTOR,
  TS_SIGN_UP_BANNER_SELECTOR,
  TS_SIGN_UP_PANEL_SELECTOR,
  TS_TRUTH_PLUS_PANEL_SELECTOR,
} from '../selectors';

const hideCss = (selector: string): string => `${selector} {\n  display: none !important;\n}`;

const collapseVirtuosoAndHideCss = (innerSelector: string): string =>
  [
    `[data-testid="virtuoso-item-list"] > [data-index]:has(${innerSelector}) { ${COLLAPSE_HIDE_DECLARATIONS} }`,
    `${innerSelector}:not([data-testid="virtuoso-item-list"] *) { display: none !important; }`,
  ].join('\n');

const TRUTH_PLUS_STYLE_ID = 'feed_sanity_ts_hide_truth_plus';
const TRUTH_PLUS_CSS = [
  hideCss(
    [
      `${TS_RIGHT_RAIL_SELECTOR} > div > div:has(${TS_TRUTH_PLUS_PANEL_SELECTOR})`,
      `.animate-truth-plus-pulse:has(${TS_TRUTH_PLUS_PANEL_SELECTOR})`,
      TS_TRUTH_PLUS_PANEL_SELECTOR,
      TS_HOME_LIVE_TV_SELECTOR,
      `${TS_RIGHT_RAIL_SELECTOR} section:has([data-testid="live-show-card"])`,
      `${TS_RIGHT_RAIL_SELECTOR} > div > div:has([data-testid="live-show-card"])`,
      '[data-testid="live-show-card"]',
    ].join(',\n'),
  ),
  // In-feed `live-on-truth-plus-carousel` sits inside a react-virtuoso `[data-index]` wrapper:
  // collapse the wrapper to 1 px instead of `display: none` so Virtuoso never logs zero-size errors.
  collapseVirtuosoAndHideCss(TS_LIVE_ON_TRUTH_PLUS_SELECTOR),
].join('\n');

const STYLE_RULES = {
  ts_hide_ai_search: {
    id: 'feed_sanity_ts_hide_ai_search',
    css: hideCss(TS_AI_SEARCH_NAV_SELECTOR),
  },
  ts_hide_account_carousel: {
    id: 'feed_sanity_ts_hide_account_carousel',
    css: collapseVirtuosoAndHideCss(TS_ACCOUNT_CAROUSEL_SELECTOR),
  },
  ts_hide_announcements: {
    id: 'feed_sanity_ts_hide_announcements',
    css: collapseVirtuosoAndHideCss(TS_ANNOUNCEMENT_SELECTOR),
  },
  ts_hide_topics: {
    id: 'feed_sanity_ts_hide_topics',
    css: hideCss(
      [
        `${TS_RIGHT_RAIL_SELECTOR} section:has([data-testid="hashtag"], [data-testid="sparklines"])`,
        `${TS_RIGHT_RAIL_SELECTOR} > div > div:has([data-testid="hashtag"], [data-testid="sparklines"])`,
      ].join(',\n'),
    ),
  },
  ts_hide_suggested_groups: {
    id: 'feed_sanity_ts_hide_suggested_groups',
    css: hideCss(
      [
        `${TS_RIGHT_RAIL_SELECTOR} section:has([data-testid="group-list-item"])`,
        `${TS_RIGHT_RAIL_SELECTOR} > div > div:has([data-testid="group-list-item"])`,
      ].join(',\n'),
    ),
  },
  ts_hide_right_rail: {
    id: 'feed_sanity_ts_hide_right_rail',
    css: hideCss(TS_RIGHT_RAIL_SELECTOR),
  },
  ts_hide_messages_dock: {
    id: 'feed_sanity_ts_hide_messages_dock',
    css: hideCss(TS_MESSAGES_TRIGGER_SELECTOR),
  },
  ts_hide_tab_dots: {
    id: 'feed_sanity_ts_hide_tab_dots',
    css: hideCss(
      [
        '[role="tablist"] button[role="tab"] [class*="bg-red"]',
        '[role="tablist"] button[role="tab"] [class*="bg-danger"]',
        '[role="tablist"] button[role="tab"] [class*="bg-secondary"][class*="rounded-full"]',
        '[role="tablist"] button[role="tab"] span[class*="rounded-full"][class*="h-1.5"]',
        '[role="tablist"] button[role="tab"] span[class*="rounded-full"][class*="h-2"][class*="w-2"]',
      ].join(',\n'),
    ),
  },
  ts_hide_nav_discover: {
    id: 'feed_sanity_ts_hide_nav_discover',
    css: hideCss(
      [
        'aside a[href="/discover"]',
        'aside a[href^="/groups/discover"]',
        'aside a[href="/settings/boosts"]',
        'nav a[href="/discover"]',
        'nav a[href^="/groups/discover"]',
        'nav a[href="/settings/boosts"]',
      ].join(',\n'),
    ),
  },
  ts_hide_logged_out_nags: {
    id: 'feed_sanity_ts_hide_logged_out_nags',
    css: hideCss(
      [TS_SIGN_UP_PANEL_SELECTOR, TS_MEDIA_PANEL_GRID_SELECTOR, TS_SIGN_UP_BANNER_SELECTOR].join(
        ',\n',
      ),
    ),
  },
  ts_widen_feed: {
    id: 'feed_sanity_ts_widen_feed',
    css: '@media (min-width: 1280px) {\n  main[class*="xl:col-span-6"] {\n    grid-column: span 9 / span 9 !important;\n  }\n}',
  },
} as const;

type StyleRuleKey = keyof typeof STYLE_RULES;

export default defineTruthSocialFeature({
  id: 'ts_hide_clutter',
  options: {
    ts_hide_truth_plus: {
      section: 'Layout & Clutter',
      group: 'Truth+ & Promos',
      title: 'Hide Truth+ promos, Live TV & nav button',
      description:
        'Hide the Get Truth+ sidebar promo, Live TV & Truth+ carousels, Live Shows list, and the Truth+ nav button.',
      keywords: ['truth+', 'truth plus', 'tv', 'live', 'streaming', 'promo', 'upsell'],
      default: true,
    },
    ts_hide_ai_search: {
      section: 'Layout & Clutter',
      group: 'Truth+ & Promos',
      title: 'Hide Ask Perplexity AI link',
      description: 'Hide the Ask Perplexity SI entry from the navigation bar.',
      keywords: ['ai', 'perplexity', 'search', 'nav'],
      default: false,
    },
    ts_hide_account_carousel: {
      section: 'Layout & Clutter',
      group: 'Above the Feed',
      title: 'Hide top avatar carousel',
      description: 'Hide the horizontal suggested-account avatar strip above the Home feed.',
      keywords: ['carousel', 'avatars', 'accounts', 'suggested', 'strip'],
      default: false,
    },
    ts_hide_announcements: {
      section: 'Layout & Clutter',
      group: 'Above the Feed',
      title: 'Hide site promo announcements',
      description: 'Hide promotional site announcement cards shown above the Home timeline.',
      keywords: ['announcement', 'banner', 'promo', 'follow'],
      default: false,
    },
    ts_hide_topics: {
      section: 'Layout & Clutter',
      group: 'Right Sidebar',
      title: 'Hide Trending Topics',
      description: 'Hide the Trending Topics & sparklines module in the right sidebar.',
      keywords: ['topics', 'trending', 'hashtags', 'sparklines', 'sidebar'],
      default: false,
    },
    ts_hide_suggested_groups: {
      section: 'Layout & Clutter',
      group: 'Right Sidebar',
      title: 'Hide Suggested Groups',
      description: 'Hide the Suggested Groups card in the right sidebar.',
      keywords: ['groups', 'suggested', 'sidebar', 'recommendations'],
      default: false,
    },
    ts_hide_right_rail: {
      section: 'Layout & Clutter',
      group: 'Right Sidebar',
      title: 'Hide entire right sidebar',
      description:
        'Remove the right sidebar column completely (Truth+, Live, Topics, Groups, footer).',
      keywords: ['sidebar', 'right rail', 'aside', 'distraction', 'minimal'],
      default: false,
    },
    ts_hide_messages_dock: {
      section: 'Layout & Clutter',
      group: 'Navigation & Chrome',
      title: 'Hide floating Messages dock',
      description: 'Hide the floating Messages bar fixed at the bottom-right corner.',
      keywords: ['messages', 'chat', 'dock', 'floating', 'dm'],
      default: false,
    },
    ts_hide_tab_dots: {
      section: 'Layout & Clutter',
      group: 'Navigation & Chrome',
      title: 'Hide unread dots on feed tabs',
      description:
        'Remove the red "new posts" indicator dots from Watch, For You, Following, and Groups tabs.',
      keywords: ['dots', 'red', 'unread', 'notification', 'tabs', 'badges'],
      default: false,
    },
    ts_hide_nav_discover: {
      section: 'Layout & Clutter',
      group: 'Navigation & Chrome',
      title: 'Hide Discover, Groups & Boosts nav links',
      description:
        'Trim Discover, Groups discovery, and Boosted Truths links from the navigation rail.',
      keywords: ['discover', 'groups', 'boosts', 'nav', 'sidebar', 'menu'],
      default: false,
    },
    ts_hide_logged_out_nags: {
      section: 'Layout & Clutter',
      group: 'Navigation & Chrome',
      title: 'Hide logged-out sign-up nags',
      description:
        'Hide the sign-up sidebar panel, media grid promo, and bottom sign-up banner when browsing logged out.',
      keywords: ['logged out', 'signup', 'sign up', 'banner', 'nag', 'guest'],
      default: true,
    },
    ts_widen_feed: {
      section: 'Layout & Clutter',
      group: 'Layout',
      title: 'Widen main timeline column',
      description:
        'Expand the center feed column on wide screens (best paired with hiding the right sidebar).',
      keywords: ['wide', 'width', 'column', 'layout', 'reading'],
      default: false,
    },
  },
  setup({ page, options, scope }) {
    watchOptionScope(options, scope, 'ts_hide_truth_plus', (optScope) => {
      optScope.add(addStyle(TRUTH_PLUS_STYLE_ID, TRUTH_PLUS_CSS, page.doc));
      const tracker = createHiddenTargetTracker(optScope);
      const trackedRails = new Set<Element>();
      const hiddenByRail = new Map<Element, Set<Element>>();
      const dirtyRails = new Set<Element>();
      let railFlushQueued = false;

      const scanRail = (rail: Element): void => {
        const nextHidden = new Set<Element>();
        // The Truth+ left-rail entry is rendered as a `<button>` rather than an `<a>` link.
        for (const btn of rail.querySelectorAll('button')) {
          if (btn.hasAttribute(OWN_ATTR)) {
            continue;
          }
          const label = (btn.textContent ?? '').replaceAll(/\s+/g, ' ').trim();
          const aria = (btn.getAttribute('aria-label') ?? '').trim();
          if (/^truth\+$/i.test(label) || /^truth\+$/i.test(aria)) {
            nextHidden.add(btn);
          }
        }
        // Right-rail "Live" section still mounts even when no `[data-testid="live-show-card"]` rows are active.
        if (rail.matches(TS_RIGHT_RAIL_SELECTOR)) {
          for (const card of rail.querySelectorAll(':scope > div > div')) {
            if (card.hasAttribute(OWN_ATTR)) {
              continue;
            }
            const heading =
              card.querySelector('h1, h2, h3, h4, p, span')?.textContent?.trim() ?? '';
            if (heading === 'Live') {
              nextHidden.add(card);
            }
          }
        }
        const prevHidden = hiddenByRail.get(rail);
        if (prevHidden) {
          for (const el of prevHidden) {
            if (!nextHidden.has(el)) {
              tracker.releaseFor(el);
            }
          }
        }
        for (const el of nextHidden) {
          tracker.hide(el, el);
        }
        hiddenByRail.set(rail, nextHidden);
      };

      const releaseRail = (rail: Element): void => {
        trackedRails.delete(rail);
        dirtyRails.delete(rail);
        const prev = hiddenByRail.get(rail);
        if (prev) {
          for (const el of prev) {
            tracker.releaseFor(el);
          }
          hiddenByRail.delete(rail);
        }
      };

      const scheduleRailScan = (rail: Element): void => {
        dirtyRails.add(rail);
        if (railFlushQueued) {
          return;
        }
        railFlushQueued = true;
        queueMicrotask(() => {
          railFlushQueued = false;
          if (optScope.disposed) {
            dirtyRails.clear();
            return;
          }
          for (const railEl of [...dirtyRails]) {
            dirtyRails.delete(railEl);
            if (trackedRails.has(railEl) && railEl.isConnected) {
              scanRail(railEl);
            }
          }
        });
      };

      // Watch only `<aside>`/`<nav>` rails (never buttons/divs inside `<main>`) so
      // Virtuoso feed scrolling triggers zero clutter queries.
      optScope.add(
        page.watch('aside, nav', {
          added: (rail) => {
            if (rail.hasAttribute(OWN_ATTR) || rail.parentElement?.closest('aside, nav') !== null) {
              return;
            }
            trackedRails.add(rail);
            scanRail(rail);
          },
          removed: releaseRail,
        }),
      );
      optScope.add(
        page.env.watcher.watchTree({
          mutated: (parent) => {
            if (trackedRails.size === 0) {
              return;
            }
            for (let cur: Element | null = parent; cur !== null; cur = cur.parentElement) {
              if (trackedRails.has(cur)) {
                scheduleRailScan(cur);
                return;
              }
              const tag = cur.localName;
              if (tag === 'main' || tag === 'body' || tag === 'html') {
                return;
              }
            }
          },
        }),
      );
      optScope.add(() => {
        trackedRails.clear();
        hiddenByRail.clear();
        dirtyRails.clear();
      });
    });

    for (const [key, rule] of Object.entries(STYLE_RULES) as [
      StyleRuleKey,
      (typeof STYLE_RULES)[StyleRuleKey],
    ][]) {
      watchOptionScope(options, scope, key, (optScope) => {
        optScope.add(addStyle(rule.id, rule.css, page.doc));
      });
    }
  },
});
