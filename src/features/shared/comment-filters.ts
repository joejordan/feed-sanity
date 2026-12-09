// Shared site-agnostic comment-thread filtering factory backing Reddit, YouTube,
// and Instagram comment scopes: wires `buildThreadShieldOptionSpecs`,
// `bindContentShieldScope`, `createDomItemStream`, `createItemFilterController`,
// and `createRouteThreadBarHost` with single-pass startup flush.

import type { ContentShieldState } from '../../core/content-signals';
import type { DomEnvironment } from '../../core/dom-env';
import type { Feature } from '../../core/feature';
import type { Locate, LocatorSpec } from '../../core/locator';
import type { PageWatcher } from '../../core/page-watcher';
import type { ContentShieldHideReason, ContentShieldOptionKeys } from './content-shields';
import type { FilterableItem } from './item-filters';
import type { ScopeFilterObstacleEnv } from './scope-filter-bar';
import { defineFeature } from '../../core/feature';
import { pauseMediaIn } from './apply-filter-outcome';
import {
  bindContentShieldScope,
  buildThreadShieldOptionSpecs,
  classifyContentShieldItem,
} from './content-shields';
import { createItemFilterController } from './item-filters';
import { createDomItemStream } from './item-stream';
import { createRouteThreadBarHost } from './scope-filter-bar';

export interface CommentFilterablePage {
  readonly doc: Document;
  readonly env: Pick<DomEnvironment, 'watch' | 'onUrlChange' | 'whileOnRoute'> &
    ScopeFilterObstacleEnv;
  readonly locate: Locate;
  readonly onUrlChange: PageWatcher['onUrlChange'];
}

export interface CommentFilterItem extends FilterableItem {
  readonly readLowerText?: () => string;
  /** Optional custom shield evaluator (e.g. sharing memoized body extraction between shields and keywords). */
  readonly evalShields?: (
    state: ContentShieldState,
    keywords: readonly string[],
  ) => ContentShieldHideReason | null;
}

export interface SharedCommentFiltersConfig<Item extends CommentFilterItem = CommentFilterItem> {
  readonly id: string;
  readonly logName: string;
  readonly target: LocatorSpec;
  readonly parse: (element: HTMLElement) => Item | null;
  readonly shieldKeys: ContentShieldOptionKeys;
  readonly matchPrimaryKey?: string;
  readonly primaryKeys?: ContentShieldOptionKeys;
  readonly primaryScopeLabel?: string;
  readonly showBarKey: string;
  readonly matchDescription?: string;
  readonly barTitle?: string;
  readonly barDescription: string;
  readonly pierceShadow: boolean;
  /** Pause `<video>`/`<audio>` inside hidden comments (default `false`). */
  readonly pauseMedia?: boolean;
  readonly isOnRoute: () => boolean;
  readonly routeKey: (doc: Document) => string;
  readonly tagPrefix: string;
  readonly dockObstacleSelector?: string;
  readonly dockObstacleAttributes?: readonly string[];
  readonly mountInline: (doc: Document, bar: HTMLDivElement) => boolean;
}

export function createCommentFiltersFeature<
  P extends CommentFilterablePage,
  Item extends CommentFilterItem = CommentFilterItem,
>(config: SharedCommentFiltersConfig<Item>): Feature<P> {
  const optionsSpec = buildThreadShieldOptionSpecs({
    keys: config.shieldKeys,
    ...(config.matchPrimaryKey ? { matchPrimaryKey: config.matchPrimaryKey } : {}),
    showFilterBarKey: config.showBarKey,
    nounSingular: 'comment',
    nounPlural: 'comments',
    ...(config.matchDescription ? { matchDescription: config.matchDescription } : {}),
    barTitle: config.barTitle ?? 'Show inline comment filter bar',
    barDescription: config.barDescription,
  });

  return defineFeature<typeof optionsSpec, P>({
    id: config.id,
    options: optionsSpec,
    setup({ page, options, data, scope, badge }) {
      const syncAll = (): void => {
        controller.sync();
        barHost.flush();
      };

      const shieldBinding = bindContentShieldScope(options, scope, {
        keys: config.shieldKeys,
        ...(config.matchPrimaryKey ? { matchPrimaryKey: config.matchPrimaryKey } : {}),
        ...(config.primaryKeys ? { primaryKeys: config.primaryKeys } : {}),
        onChange: syncAll,
      });

      const commentStream = createDomItemStream<Item>({
        logName: config.logName,
        env: page.env,
        target: page.locate(config.target),
        recomputeOnUrlChange: true,
        parse: config.parse,
      });

      const controller = createItemFilterController<Item, ContentShieldHideReason | null>({
        source: commentStream,
        data,
        scope,
        badge,
        itemNoun: 'comment',
        pierceShadow: config.pierceShadow,
        isActive: config.isOnRoute,
        onRouteChange: page.onUrlChange,
        runawayGuard: { doc: page.doc },
        shieldScope: {
          scopeId: 'comments',
          isShieldReason: (reason) => reason !== 'custom',
        },
        hasBuiltInRules: shieldBinding.hasActive,
        shouldBuiltInHide: (comment) => {
          const state = shieldBinding.getState();
          const keywords = shieldBinding.getKeywords();
          if (comment.evalShields) {
            return comment.evalShields(state, keywords);
          }
          return classifyContentShieldItem(
            state,
            keywords,
            comment.readSignals,
            comment.readLowerText ?? (() => ''),
          );
        },
        classifyHidden: (_comment, result) =>
          result.customHidden || result.builtInReason === 'keyword' ? 'custom' : 'other',
        ...(config.pauseMedia ? { onHide: (el) => pauseMediaIn(el, config.pierceShadow) } : {}),
      });

      // Populate the ledger before `createRouteThreadBarHost` runs its initial `watchOptionScope`
      // flush so direct thread loads render the inline bar once with final counts.
      controller.sync();

      const barHost = createRouteThreadBarHost({
        doc: page.doc,
        env: page.env,
        options,
        scope,
        controller,
        source: commentStream,
        shieldBinding,
        showBarKey: config.showBarKey,
        isOnRoute: config.isOnRoute,
        routeKey: () => config.routeKey(page.doc),
        onRouteChange: page.onUrlChange,
        syncRouteActive: true,
        config: {
          mode: 'bar-and-dock',
          tagPrefix: config.tagPrefix,
          popoverId: `fs-${config.tagPrefix}-popover`,
          nounSingular: 'comment',
          nounPlural: 'comments',
          scopeTitle: 'Comment',
          ...(config.primaryScopeLabel ? { primaryScopeLabel: config.primaryScopeLabel } : {}),
          ...(config.dockObstacleSelector
            ? { dockObstacleSelector: config.dockObstacleSelector }
            : {}),
          ...(config.dockObstacleAttributes
            ? { dockObstacleAttributes: config.dockObstacleAttributes }
            : {}),
          mountInline: (bar) => config.mountInline(page.doc, bar),
        },
      });
    },
  });
}
