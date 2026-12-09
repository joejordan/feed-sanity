import type { SiteFeedItem } from '../../shared/feed';
import type { YouTubePage } from '../feature';
import { createFeedFiltersFeature } from '../../../features/shared/feed-filters';
import { isWatchedYouTubeCard } from '../feed';
import { youtubePageType } from '../page';
import { YT_DOCK_OBSTACLE_SELECTOR, YT_FEED_ITEM_SELECTOR } from '../selectors';

/**
 * YouTube feed, search, and Watch-sidebar filtering: hides in-feed & search
 * ads (presentation-only), YouTube Mixes (`RD*` playlists), watched videos
 * (`startPercent` / progress bar), bulk muted keywords, and custom Filter Rules.
 */
export default createFeedFiltersFeature<YouTubePage>({
  id: 'yt_feed_filters',
  prefix: 'yt',
  itemSelector: YT_FEED_ITEM_SELECTOR,
  itemNoun: 'video',
  sponsoredTitle: 'Hide feed & search ads',
  sponsoredDescription:
    'Hide sponsored video cards on Home, Search, and the Watch sidebar (presentation-only; never blocks ad requests).',
  sponsoredDefault: true,
  suggestedTitle: 'Hide YouTube Mixes',
  suggestedDescription: 'Hide auto-generated YouTube Mix playlists from Home, Search, and Watch.',
  suggestedDefault: false,
  keywordsTitle: 'Hide videos matching keywords',
  keywordsDescription:
    'One keyword, topic, or channel name per line (case-insensitive) across Home, Search, Subscriptions, and Watch.',
  extraToggles: [
    {
      key: 'yt_hide_watched',
      title: 'Hide watched videos',
      description: 'Hide videos that already show a watched progress bar on their thumbnail.',
      default: false,
      keywords: ['watched', 'seen', 'progress', 'already'],
      reason: 'watched',
      matches: (item) => isWatchedYouTubeCard(item.element, (item as SiteFeedItem).meta),
    },
  ],
  floatingDock: {
    dockObstacleSelector: YT_DOCK_OBSTACLE_SELECTOR,
    dockObstacleAttributes: ['active'],
    shouldShowOnRoute: () => {
      const kind = youtubePageType();
      return kind !== 'watch' && kind !== 'shorts';
    },
  },
});
