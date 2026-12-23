// Finds the refresh controls Facebook's mounted Home feed shares with its own
// posts and videos. Runs in the page's own world, so it imports only the small
// React and module helpers.

import type { Loose, PageLoader } from './module-hook';
import { readModulesMap } from './module-hook';
import { findContextValue, isObject, loadModule } from './react-host';

/** Facebook's context module that carries the Home feed's refresh controls. */
export const HOME_REFRESH_MODULE = 'CometHomeRefreshContext';

/**
 * The value of `CometHomeRefreshContext` for the Home feed mounted now, with
 * its `refreshHandler` and `blockStaleFeedRefresh`. Undefined when no Home feed
 * is mounted: another page's feed has no provider above it.
 */
export function mountedHomeRefresh(loader: PageLoader): Loose | undefined {
  const map = readModulesMap(loader);
  const entry = map?.[HOME_REFRESH_MODULE];
  // A mounted Home feed has already run this module, so asking for it never runs it early.
  if (map && !(isObject(entry) && entry.factoryFinished === true)) {
    return undefined;
  }
  // Another page's feed can sit beside a Home feed that Facebook keeps mounted for a while.
  const feeds = document.querySelectorAll('[role=feed]');
  const context = feeds.length > 0 ? loadModule(loader, HOME_REFRESH_MODULE) : undefined;
  for (const feed of feeds) {
    const value = findContextValue(feed, context);
    if (isObject(value)) {
      return value;
    }
  }
  return undefined;
}
