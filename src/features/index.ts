import type { Feature } from '../core/feature';
import type { SavedData } from '../core/saved';
import type { FacebookPage } from '../facebook/feature';
import type { OptionsPanel } from '../ui/options-dialog/panel';
import { APP_STORE_BUILD } from '../platform/store-policy';
import customStylesheet from './custom-stylesheet';
import facebookDisplayNotice from './facebook-display-notice';
import hideFeedShelves from './hide-feed-shelves';
import homeFeed from './home-feed';
import keepFeedPosts from './keep-feed-posts';
import postFilters from './post-filters';
import { filtersPanel } from './post-filters/filters-panel';
import readPosts from './read-posts';
import stopVideoAutoplay from './stop-autoplay';
import stopFeedRefresh from './stop-feed-refresh';
import storiesKeepPlaying from './stories-keep-playing';
import videoClickPauses from './video-click-pauses';
import videoDownload from './video-download';
import videoScrubber from './video-scrubber';

/** Every feature the extension runs, in start order. Add new features here. */
export const features: readonly Feature<FacebookPage>[] = [
  homeFeed,
  facebookDisplayNotice,
  stopFeedRefresh,
  keepFeedPosts,
  hideFeedShelves,
  postFilters,
  readPosts,
  storiesKeepPlaying,
  stopVideoAutoplay,
  videoScrubber,
  videoClickPauses,
  // Video and story download stay out of the App Store build (see APP_STORE_BUILD).
  ...(APP_STORE_BUILD ? [] : [videoDownload]),
  customStylesheet,
];

/** The parts of the options dialog that features draw themselves. */
export function optionsPanels(data: SavedData): OptionsPanel[] {
  return [filtersPanel(data)];
}
