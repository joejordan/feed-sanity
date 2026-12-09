// Truth Social reply filter instrument wrapper built on the shared
// `ScopeFilterInstrument` (`bar-and-dock` mode: inline top bar above Virtuoso
// replies + scroll-morphing lower-right dock + viewport-fixed shared popover).

import type { ContentShieldState } from '../../../core/content-signals';
import type { ContentShieldHideReason } from '../../../features/shared/content-shields';
import {
  mountScopeFilterInstrument,
  SCOPE_FILTER_BAR_CSS,
  SCOPE_FILTER_BAR_STYLE_ID,
} from '../../../features/shared/scope-filter-bar';
import { TS_MESSAGES_TRIGGER_SELECTOR, TS_VIRTUOSO_LIST_SELECTOR } from '../selectors';

export type ReplyBarHideReason = ContentShieldHideReason | 'custom';

export interface ReplyFilterBarState {
  readonly hiddenReasons: ReadonlyMap<string | HTMLElement, ReplyBarHideReason>;
  readonly bucketCounts?: ReadonlyMap<string, number>;
  readonly hasHideRule: boolean;
  readonly revealAllActive: boolean;
  readonly matchPosts: boolean;
  readonly shields: ContentShieldState;
}

export interface ReplyFilterBarHandlers {
  readonly toggleReveal: () => void;
  readonly patchShields: (patch: (current: ContentShieldState) => ContentShieldState) => void;
}

export interface ReplyFilterBarController {
  readonly root: HTMLDivElement;
  readonly update: (state: ReplyFilterBarState) => void;
  readonly dispose: () => void;
}

export const REPLY_BAR_STYLE_ID = SCOPE_FILTER_BAR_STYLE_ID;
export const REPLY_BAR_CSS = SCOPE_FILTER_BAR_CSS;

/**
 * Mounts the unified Truth Social reply filter instrument above the post's
 * Virtuoso reply list, delegating rendering, FLIP morphing, and shared popover
 * management to `mountScopeFilterInstrument`.
 */
export function mountReplyFilterBar(
  doc: Document,
  handlers: ReplyFilterBarHandlers,
): ReplyFilterBarController | null {
  const instrument = mountScopeFilterInstrument(
    doc,
    {
      mode: 'bar-and-dock',
      tagPrefix: 'ts-reply',
      popoverId: 'fs-ts-reply-popover',
      nounSingular: 'reply',
      nounPlural: 'replies',
      scopeTitle: 'Reply',
      primaryScopeLabel: 'Feed Posts',
      dockObstacleSelector: TS_MESSAGES_TRIGGER_SELECTOR,
      mountInline: (bar) => {
        const main = doc.querySelector('main');
        if (!main) {
          return false;
        }
        const list = main.querySelector(TS_VIRTUOSO_LIST_SELECTOR);
        if (list?.parentElement) {
          list.before(bar);
        } else {
          main.prepend(bar);
        }
        return true;
      },
    },
    handlers,
  );
  if (!instrument) {
    return null;
  }
  return {
    root: instrument.root,
    update: (state) => {
      instrument.update({
        hiddenReasons: state.hiddenReasons,
        ...(state.bucketCounts ? { bucketCounts: state.bucketCounts } : {}),
        hasHideRule: state.hasHideRule,
        revealAllActive: state.revealAllActive,
        matchPrimary: state.matchPosts,
        shields: state.shields,
      });
    },
    dispose: instrument.dispose,
  };
}
