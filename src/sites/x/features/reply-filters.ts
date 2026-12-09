// X (Twitter) thread reply filtering & inline thread filter bar:
// - Unified Content Shields for `/<user>/status/<id>` replies (photos & videos,
//   external/internal links, tag-only replies, @mention spam, emojis, minimum
//   written words, and muted reply keywords — optionally mirroring Feed Posts
//   shields via `x_replies_match_posts`)
// - Hides Promoted ads inside reply threads when `x_hide_sponsored` is enabled
//   while strictly protecting the focal permalink post (`!item.permalink`)
// - Full Custom Filter Rules (`Keep` overrides built-in reply shields)
// - Optional inline thread filter bar mounted outside virtualized `cellInnerDiv`
//   rows that morphs into a compact lower-right dock on scroll (`ScopeFilterInstrument`)

import type { ScopeHideReason } from '../../../features/shared/page-tally';
import type { XTweet } from '../feed';
import { watchOptionChange } from '../../../core/options';
import { pauseMediaIn } from '../../../features/shared/apply-filter-outcome';
import {
  bindContentShieldScope,
  buildThreadShieldOptionSpecs,
  classifyContentShieldItem,
  isContentShieldReason,
} from '../../../features/shared/content-shields';
import {
  createItemFilterController,
  filterItemSource,
} from '../../../features/shared/item-filters';
import { createRouteThreadBarHost } from '../../../features/shared/scope-filter-bar';
import {
  X_POST_SHIELD_KEYS,
  X_REPLIES_MATCH_POSTS_KEY,
  X_REPLY_SHIELD_KEYS,
} from '../content-shields';
import { defineXFeature } from '../feature';
import { xPageType } from '../page';
import { X_DOCK_OBSTACLE_SELECTOR } from '../selectors';

const X_STATUS_ID_RE = /\/status\/(\d+)/;

function xStatusRouteKey(doc: Document): string {
  const pathname = doc.defaultView?.location.pathname ?? location.pathname;
  return X_STATUS_ID_RE.exec(pathname)?.[1] ?? pathname;
}

const REPLY_FILTER_OPTIONS = buildThreadShieldOptionSpecs({
  keys: X_REPLY_SHIELD_KEYS,
  matchPrimaryKey: X_REPLIES_MATCH_POSTS_KEY,
  showFilterBarKey: 'x_replies_show_filter_bar',
  nounSingular: 'reply',
  nounPlural: 'replies',
  matchDescription:
    'Automatically mirror your Feed Posts content shields onto status replies instead of tuning them separately.',
  barTitle: 'Show inline thread filter bar',
  barDescription:
    'Display a unified reply filter bar on status threads that morphs into a compact lower-right dock on scroll with presets, live counts, and shield controls.',
});

export default defineXFeature({
  id: 'x_reply_filters',
  options: REPLY_FILTER_OPTIONS,
  setup({ page, options, data, scope, badge }) {
    const isOnStatusRoute = (): boolean => xPageType() === 'status';
    let hideSponsored = options.get('x_hide_sponsored') === true;

    const syncAll = (): void => {
      controller.sync();
      barHost.flush();
    };

    const shieldBinding = bindContentShieldScope(options, scope, {
      keys: X_REPLY_SHIELD_KEYS,
      matchPrimaryKey: X_REPLIES_MATCH_POSTS_KEY,
      primaryKeys: X_POST_SHIELD_KEYS,
      onChange: syncAll,
    });

    const replySource = filterItemSource<XTweet>(
      page.feed,
      (tweet) => isOnStatusRoute() && !tweet.permalink,
    );

    const controller = createItemFilterController<XTweet, ScopeHideReason | null>({
      source: replySource,
      data,
      scope,
      badge,
      itemNoun: 'reply',
      pierceShadow: false,
      skipPermalink: true,
      isActive: isOnStatusRoute,
      onRouteChange: page.onUrlChange,
      runawayGuard: { doc: page.doc },
      shieldScope: {
        scopeId: 'replies',
        isShieldReason: (reason) => isContentShieldReason(reason, true),
      },
      hasBuiltInRules: () => hideSponsored || shieldBinding.hasActive(),
      shouldBuiltInHide: (tweet) => {
        if (hideSponsored && tweet.isAd) {
          return 'ad';
        }
        return classifyContentShieldItem(
          shieldBinding.getState(),
          shieldBinding.getKeywords(),
          tweet.readSignals,
          tweet.readLowerText,
        );
      },
      classifyHidden: (_tweet, result) => {
        if (result.builtInReason === 'ad') {
          return 'ad';
        }
        return result.customHidden || result.builtInReason === 'keyword' ? 'custom' : 'other';
      },
      onHide: (el) => pauseMediaIn(el, false),
    });

    const promotedToggle = {
      id: 'sponsored',
      label: 'Hide Promoted replies',
      checked: hideSponsored,
      onToggle: () => {
        void options.set('x_hide_sponsored', !hideSponsored);
        controller.setPaused(false);
      },
    };
    const promotedToggles = [promotedToggle] as const;

    const barHost = createRouteThreadBarHost({
      doc: page.doc,
      env: page.env,
      options,
      scope,
      controller,
      source: replySource,
      shieldBinding,
      showBarKey: 'x_replies_show_filter_bar',
      isOnRoute: isOnStatusRoute,
      routeKey: () => xStatusRouteKey(page.doc),
      onRouteChange: page.onUrlChange,
      syncRouteActive: true,
      getExtraToggles: () => promotedToggles,
      config: {
        mode: 'bar-and-dock',
        tagPrefix: 'x-reply',
        popoverId: 'fs-x-reply-popover',
        nounSingular: 'reply',
        nounPlural: 'replies',
        scopeTitle: 'Reply',
        primaryScopeLabel: 'Feed Posts',
        dockObstacleSelector: X_DOCK_OBSTACLE_SELECTOR,
        mountInline: (bar) => {
          const primaryCol = page.doc.querySelector('[data-testid="primaryColumn"]');
          const section =
            primaryCol?.querySelector('section[role="region"], section') ??
            page.doc.querySelector('main section[role="region"], main section');
          if (section?.parentElement) {
            // Mount outside the virtualized `cellInnerDiv` list so transforms never overlap the bar.
            section.before(bar);
            return true;
          }
          if (primaryCol) {
            primaryCol.prepend(bar);
            return true;
          }
          const main = page.doc.querySelector('main');
          if (main) {
            main.prepend(bar);
            return true;
          }
          return false;
        },
      },
    });

    watchOptionChange(options, scope, 'x_hide_sponsored', (val) => {
      hideSponsored = val === true;
      promotedToggle.checked = hideSponsored;
      syncAll();
    });

    syncAll();
  },
});
