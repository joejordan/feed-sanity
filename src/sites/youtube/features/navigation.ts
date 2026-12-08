import { watchOptionScope } from '../../../core/options';
import { defineYouTubeFeature } from '../feature';
import { extractShortsId, youtubePageType } from '../page';

/**
 * YouTube navigation & Shorts helpers:
 * - Default Home (`/`) to Subscriptions (`/feed/subscriptions`)
 * - Redirect `/shorts/<id>` into the full Watch player (`/watch?v=<id>`)
 * - Auto-skip Shorts ads cleanly via `#navigation-button-down button` when
 *   `#ads-overlay ytd-ad-slot-renderer` mounts (presentation-only; never blocks requests).
 */
export default defineYouTubeFeature({
  id: 'yt_navigation',
  options: {
    yt_default_subscriptions: {
      section: 'Navigation & Clutter',
      group: 'Navigation',
      title: 'Default Home to Subscriptions',
      description:
        'Open your Subscriptions feed automatically instead of the algorithmic Home feed.',
      keywords: ['subscriptions', 'home', 'default', 'chronological', 'redirect'],
      default: false,
    },
    yt_redirect_shorts: {
      section: 'Navigation & Clutter',
      group: 'Shorts & Feeds',
      title: 'Open Shorts in normal player',
      description: 'Redirect `/shorts/<id>` pages to the standard `/watch?v=<id>` video player.',
      keywords: ['shorts', 'watch', 'redirect', 'player'],
      default: false,
    },
    yt_skip_shorts_ads: {
      section: 'Navigation & Clutter',
      group: 'Shorts & Feeds',
      title: 'Auto-skip Shorts ads',
      description:
        'Automatically advance to the next Short whenever an in-player Shorts ad slot appears.',
      keywords: ['shorts', 'ads', 'skip', 'auto advance'],
      default: false,
    },
  },
  setup({ page, options, scope }) {
    watchOptionScope(options, scope, 'yt_default_subscriptions', (optScope) => {
      page.env.whileOnRoute(
        optScope,
        (loc) => youtubePageType(loc) === 'home',
        () => {
          const subsLink = page.doc.querySelector(
            'ytd-mini-guide-entry-renderer a[href="/feed/subscriptions"], ytd-guide-entry-renderer a[href="/feed/subscriptions"]',
          );
          if (subsLink instanceof HTMLElement) {
            subsLink.click();
          } else {
            location.replace('/feed/subscriptions');
          }
        },
      );
    });

    watchOptionScope(options, scope, 'yt_redirect_shorts', (optScope) => {
      const maybeRedirect = (): void => {
        const id = extractShortsId(location.pathname);
        if (id) {
          location.replace(`/watch?v=${encodeURIComponent(id)}`);
        }
      };
      maybeRedirect();
      optScope.add(page.onUrlChange(maybeRedirect));
    });

    watchOptionScope(options, scope, 'yt_skip_shorts_ads', (optScope) => {
      page.env.whileOnRoute(
        optScope,
        (loc) => youtubePageType(loc) === 'shorts',
        (routeScope) => {
          const SHORTS_AD_SELECTOR =
            '#ads-overlay ytd-ad-slot-renderer, #ads-overlay reels-player-overlay-layout-view-model';
          let lastSkippedNode: Element | null = null;
          const advanceIfAd = (adNode: Element): void => {
            if (
              adNode === lastSkippedNode ||
              !adNode.isConnected ||
              adNode.closest('[hidden]') !== null
            ) {
              return;
            }
            const nextBtn = page.doc.querySelector('#navigation-button-down button');
            if (nextBtn instanceof HTMLElement) {
              lastSkippedNode = adNode;
              nextBtn.click();
            }
          };

          routeScope.add(
            page.watch(SHORTS_AD_SELECTOR, {
              added: advanceIfAd,
            }),
          );
          routeScope.add(
            page.onUrlChange(() => {
              lastSkippedNode = null;
              const adNode = page.doc.querySelector(SHORTS_AD_SELECTOR);
              if (adNode) {
                advanceIfAd(adNode);
              }
            }),
          );
        },
      );
    });
  },
});
