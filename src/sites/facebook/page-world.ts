import { servePageWorld } from '../../core/page-world';
import { createSetDisplayModeAction, SET_DISPLAY_MODE } from '../../facebook/display-mode-page';
import { createKeepFeedPostsAction, KEEP_FEED_POSTS } from '../../facebook/keep-feed-posts-page';
import { createSetHomeFeedAction, PAGE_ACTIONS, SET_HOME_FEED } from '../../facebook/page-actions';
import { PAGE_MOUNTS } from '../../facebook/page-mounts';
import {
  createStopFeedRefreshToggle,
  PAGE_TOGGLES,
  STOP_FEED_REFRESH,
} from '../../facebook/page-toggles';
import { PAGE_READERS } from '../../facebook/react-readers';

/** Starts Facebook's MAIN-world PageBridge responder (shared by extension and userscript). */
export function startFacebookPageWorld(): void {
  const keepFeedPosts = createKeepFeedPostsAction(undefined, { prewarm: true });
  const setHomeFeed = createSetHomeFeedAction();
  const stopFeedRefresh = createStopFeedRefreshToggle();
  const setDisplayMode = createSetDisplayModeAction();
  const emitter = servePageWorld(
    PAGE_READERS,
    { ...PAGE_TOGGLES, [STOP_FEED_REFRESH]: stopFeedRefresh },
    {
      ...PAGE_ACTIONS,
      [KEEP_FEED_POSTS]: keepFeedPosts,
      [SET_HOME_FEED]: setHomeFeed,
      [SET_DISPLAY_MODE]: setDisplayMode,
    },
    PAGE_MOUNTS,
  );
  emitter.onDispose(() => {
    keepFeedPosts.dispose();
    setHomeFeed.dispose();
    stopFeedRefresh.dispose();
    setDisplayMode.dispose();
  });
}
