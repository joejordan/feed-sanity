import { servePageWorld } from '../../core/page-world';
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
  const setHomeFeed = createSetHomeFeedAction();
  const stopFeedRefresh = createStopFeedRefreshToggle();
  const emitter = servePageWorld(
    PAGE_READERS,
    { ...PAGE_TOGGLES, [STOP_FEED_REFRESH]: stopFeedRefresh },
    { ...PAGE_ACTIONS, [SET_HOME_FEED]: setHomeFeed },
    PAGE_MOUNTS,
  );
  emitter.onDispose(() => {
    setHomeFeed.dispose();
    stopFeedRefresh.dispose();
  });
}
