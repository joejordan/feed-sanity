import type { XPage } from '../feature';
import { createFeedFiltersFeature } from '../../../features/shared/feed-filters';
import { X_POST_SHIELD_KEYS } from '../content-shields';
import { xPageType } from '../page';
import { X_DOCK_OBSTACLE_SELECTOR } from '../selectors';

/**
 * Hides Promoted ads (both by stripping promoted entries from GraphQL timeline
 * responses via the MAIN-world Network Tap before React Native Web measures
 * virtualized row heights AND by hiding any DOM/fiber promoted tweets),
 * suggested topic posts, and keyword-matched tweets.
 */
export default createFeedFiltersFeature<XPage>({
  id: 'x_feed_filters',
  prefix: 'x',
  itemSelector: 'article[data-testid="tweet"]',
  sponsoredTitle: 'Hide Promoted posts',
  sponsoredDescription:
    'Drops Promoted posts before they render so ads vanish without leaving blank gaps.',
  suggestedTitle: 'Hide Suggested topic posts',
  suggestedDescription: 'Hides algorithmic topic and community recommendations in your timeline.',
  shields: { keys: X_POST_SHIELD_KEYS },
  isRouteActive: () => xPageType() !== 'status',
  floatingDock: {
    dockObstacleSelector: X_DOCK_OBSTACLE_SELECTOR,
    shouldShowOnRoute: () => {
      const kind = xPageType();
      return kind !== 'messages' && kind !== 'settings' && kind !== 'grok' && kind !== 'status';
    },
  },
  onSponsoredChange: (() => {
    const cleanedScopes = new WeakSet<object>();
    return (page, enabled, scope) => {
      page.setStripPromoted(enabled);
      if (enabled && !cleanedScopes.has(scope)) {
        cleanedScopes.add(scope);
        scope.add(() => page.setStripPromoted(false));
      }
    };
  })(),
});
