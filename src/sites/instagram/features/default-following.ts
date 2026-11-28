import { interceptLinkPress, isPlainPress } from '../../../core/intercept';
import { createRedirectGuard } from '../../../core/navigation';
import { defineInstagramFeature } from '../feature';
import { instagramAccountId } from '../page';
import { IG_NAV_HOME } from '../selectors';

const FOLLOWING_URL = '/?variant=following';
const LOOP_GUARD_KEY = 'feed-sanity:ig-following-redirect';
const LOOP_GUARD_MS = 2000;

export function isPlainInstagramHome(loc: Pick<Location, 'pathname' | 'search'>): boolean {
  const path = loc.pathname.replace(/\/+$/, '') || '/';
  if (path !== '/') {
    return false;
  }
  return !new URLSearchParams(loc.search).has('variant');
}

/**
 * Redirects plain `https://www.instagram.com/` visits and Home button clicks
 * to the chronological Following feed (`/?variant=following`). Persists the
 * loop-guard timestamp in `sessionStorage` so a server redirect back to `/`
 * can never trigger a reload loop, and skips automatic redirect when signed out.
 */
export default defineInstagramFeature({
  id: 'ig_default_following',
  options: {
    ig_default_following: {
      section: 'Feed & Clutter',
      group: 'Feed',
      title: 'Default to Following feed',
      description: 'Opens your chronological Following feed automatically instead of For You.',
      keywords: ['chronological', 'following', 'feed'],
      default: false,
    },
  },
  enabledBy: 'ig_default_following',
  setup({ page, scope, log }) {
    const redirectGuard = createRedirectGuard(LOOP_GUARD_KEY, LOOP_GUARD_MS);

    const goFollowing = (): void => {
      if (instagramAccountId() === 'anonymous' || redirectGuard.recentlyRedirected()) {
        return;
      }
      redirectGuard.noteRedirect();
      location.replace(FOLLOWING_URL);
    };

    const checkCurrent = (): void => {
      if (isPlainInstagramHome(location)) {
        goFollowing();
      }
    };

    checkCurrent();
    page.onUrlChange(checkCurrent);

    const homeLocator = page.locate(IG_NAV_HOME);
    interceptLinkPress(scope, {
      resolve: (event) => {
        if (!isPlainPress(event) || !(event.target instanceof Element)) {
          return null;
        }
        return homeLocator.closest(event.target);
      },
      onActivate: () => {
        location.assign(FOLLOWING_URL);
      },
      log,
    });
  },
});
