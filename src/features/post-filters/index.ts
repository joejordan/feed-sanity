// Post filters on Facebook: the built-in switches (keywords, suggested posts,
// ads), Content Shields, and the user's saved filters, backed by the unified
// `ScopeLedger` and lower-right floating `ScopeFilterInstrument` dock.

import type { ContentHideReason, ContentShieldTracker } from '../../core/content-signals';
import type { FeatureContext } from '../../core/feature';
import type { FilterOutcome } from '../../core/filter-engine';
import type { Filter } from '../../core/filter-types';
import type { NerdStatsRecorder } from '../../core/nerd-stats';
import type { Scope } from '../../core/scope';
import type { FacebookPage } from '../../facebook/feature';
import type { PostFields } from '../../facebook/post-fields';
import type { Post } from '../../facebook/posts';
import type { ScopeHideReason } from '../shared/page-tally';
import type { ScopeFilterHost } from '../shared/scope-filter-bar';
import type { AdAnswer } from './ad-resolver';
import type { FilterStatusController } from './filter-status';
import type { FilterSettings, PostFilterOptions } from './settings';
import {
  evaluateContentShields,
  getContentShieldTracker,
  hasActiveContentShields,
} from '../../core/content-signals';
import { addStyle } from '../../core/dom';
import { runFilters } from '../../core/filter-engine';
import { getFilterHitTracker } from '../../core/filter-hits';
import { isRunnable, savedFilters } from '../../core/filter-types';
import { onUrlChange } from '../../core/navigation';
import { getNerdStatsRecorder } from '../../core/nerd-stats';
import { watchOptionChange } from '../../core/options';
import { HIDDEN_ATTR, hideElement } from '../../core/surface';
import { getDiagnosticsHub } from '../../diagnostics/hub';
import { defineFeature } from '../../facebook/feature';
import { pageContext } from '../../facebook/page';
import { readPostFields, SPONSORED } from '../../facebook/post-fields';
import { hasPostText } from '../../facebook/post-text';
import { isValidPostId, savedReadHistory, setPostsRead } from '../../facebook/read-history';
import {
  FEED_FILTERING,
  MESSENGER_DOCK_OBSTACLE_SELECTOR,
  POST_CHECKED,
  RAIL_FILTERING,
} from '../../facebook/selectors';
import {
  createShieldPatchHandler,
  isContentShieldReason,
  listContentShieldOptionKeys,
  watchContentShieldOptions,
  writeContentShieldState,
} from '../shared/content-shields';
import { ScopeLedger, snapshotLedgerDiagnostics } from '../shared/page-tally';
import { createScopeFilterHost } from '../shared/scope-filter-bar';
import { PostAdResolver } from './ad-resolver';
import { applyStyling, replaceText } from './apply';
import { BUILT_IN_IDS, builtInFilters, testsPart } from './built-ins';
import { postConditions } from './conditions';
import {
  FB_POST_SHIELD_KEYS,
  readFacebookContentSignals,
  shieldNoteLabel,
} from './content-shields';
import { createFilterStatus } from './filter-status';
import { FILTERED_ATTR, FILTERED_HIDDEN, FILTERED_SHOWN, isPagePost } from './markers';
import { FilterNote } from './notes';
import { watchRightRailAds } from './right-rail-ads';
import { filtersPageType, POST_FILTER_OPTIONS, readSettings } from './settings';
import { POST_FILTERS_CSS, STYLE_ID } from './styles';

type Context = FeatureContext<PostFilterOptions, FacebookPage>;

interface PostState {
  /** The post as last reported, with its ID once known. */
  post: Post;
  /** The page type the post was first seen on. It keeps it when the address changes. */
  readonly pageType: string;
  /** Undoes what the last run did to the post, except the note and replaced text. */
  effects: Scope | null;
  /** The note while the post is hidden with one. */
  note: FilterNote | null;
  /** The note's label. */
  label: string;
  /** True or false once the user has clicked the note. Until then the page post starts revealed. */
  revealed: boolean | null;
  hideReason: ScopeHideReason | null;
  ad: AdAnswer;
  /** The read state last recorded for the post's ID, so the same write is not repeated. */
  read: 'read' | 'unread' | undefined;
}

interface MutableDockToggle {
  readonly id: string;
  readonly label: string;
  checked: boolean;
  readonly onToggle: () => void;
}

/** Filtering while it has something to do. Disposing its context's scope undoes all of it. */
class Filtering {
  readonly #ctx: Context;
  readonly #ledger: ScopeLedger;
  readonly #shieldTracker: ContentShieldTracker;
  readonly #stats: NerdStatsRecorder;
  readonly #status: FilterStatusController;
  readonly #ads: PostAdResolver;
  readonly #dockHost: ScopeFilterHost;
  readonly #states = new Map<HTMLElement, PostState>();
  readonly #dockToggles: readonly [MutableDockToggle, MutableDockToggle];
  #settings: FilterSettings;
  #filters: readonly Filter[];
  #askAds: boolean;
  #batching = false;
  #navigated = false;
  #paused = false;
  #rail: Scope | undefined;

  constructor(ctx: Context, settings: FilterSettings, filters: readonly Filter[]) {
    this.#ctx = ctx;
    this.#ledger = new ScopeLedger(getFilterHitTracker(ctx.data), {
      isShieldReason: (reason) => isContentShieldReason(reason, false),
    });
    this.#shieldTracker = getContentShieldTracker(ctx.data);
    this.#stats = getNerdStatsRecorder(ctx.data);
    this.#status = createFilterStatus(ctx.scope, ctx.page, ctx.log);
    this.#ads = new PostAdResolver(ctx.page.bridge, ctx.log);
    this.#settings = settings;
    this.#filters = filters;
    this.#askAds = testsPart(filters, 'sponsored');
    this.#dockToggles = [
      {
        id: 'suggested',
        label: 'Hide suggested posts',
        checked: settings.suggested,
        onToggle: () => {
          this.#paused = false;
          void ctx.options.set('hide_suggested_posts', !this.#settings.suggested);
        },
      },
      {
        id: 'sponsored',
        label: 'Hide ads',
        checked: settings.sponsored,
        onToggle: () => {
          this.#paused = false;
          void ctx.options.set('hide_sponsored_posts', !this.#settings.sponsored);
        },
      },
    ];
    this.#dockHost = createScopeFilterHost({
      doc: document,
      scope: ctx.scope,
      env: { watch: ctx.page.watch },
      controller: {
        ledger: this.#ledger,
        hasActiveRules: () => true,
        hasItems: () => this.#hasFilteredPosts(),
        isPaused: () => this.#paused,
        setPaused: (next) => this.#setPaused(next),
        togglePaused: () => this.#setPaused(!this.#paused),
      },
      config: {
        mode: 'floating',
        tagPrefix: 'fb-feed',
        popoverId: 'fs-fb-feed-popover',
        nounSingular: 'post',
        nounPlural: 'posts',
        scopeTitle: 'Feed',
        dockObstacleSelector: MESSENGER_DOCK_OBSTACLE_SELECTOR,
      },
      handlers: {
        patchShields: createShieldPatchHandler(
          {
            getState: () => this.#settings.shields,
            writeOwnState: (next) => {
              this.#paused = false;
              return writeContentShieldState(ctx.options, FB_POST_SHIELD_KEYS, next);
            },
          },
          () => this.#paused,
          () => this.#setPaused(false),
        ),
      },
      canSchedule: () => this.#settings.showDock,
      getExtraState: () => {
        this.#dockToggles[0].checked = this.#settings.suggested;
        this.#dockToggles[1].checked = this.#settings.sponsored;
        return {
          shields: this.#settings.shields,
          extraToggles: this.#dockToggles,
        };
      },
    });
    const diagHub = getDiagnosticsHub(ctx.data);
    if (diagHub) {
      ctx.scope.add(
        diagHub.registerFilterScope('feed', () => ({
          scope: 'feed',
          active: true,
          paused: this.#paused,
          guardTripped: false,
          ledger: snapshotLedgerDiagnostics(this.#ledger),
        })),
      );
      ctx.scope.add(
        diagHub.registerItemInspector('feed', (el) => {
          let cur: Element | null = el;
          while (cur) {
            const state = this.#states.get(cur as HTMLElement);
            if (state) {
              return {
                scope: 'feed',
                flags: {
                  isSponsored: state.ad === 'yes',
                  isAdPending: state.ad === 'asking',
                  isPagePost: isPagePost(state.post),
                  revealed: state.revealed === true,
                },
                hideReason: state.hideReason,
                matchedCustomRuleCount:
                  this.#filters.length > 0 && state.hideReason === 'custom' ? 1 : 0,
                hasHiddenAttr: cur.getAttribute(HIDDEN_ATTR),
              };
            }
            cur = cur.parentElement;
          }
          return null;
        }),
      );
    }
  }

  start(): void {
    const { scope, page } = this.#ctx;
    scope.add(addStyle(STYLE_ID, POST_FILTERS_CSS));
    scope.add(() => this.#undoAll());
    // Before the posts, so that the bridge is on its way when the first ads are asked about.
    this.#syncRail();
    this.#syncFlash();
    scope.add(
      onUrlChange(() => {
        if (this.#paused) {
          this.#setPaused(false);
        }
        this.#syncFlash();
        if (this.#states.size === 0) {
          this.#reset();
        } else {
          this.#navigated = true;
        }
      }),
    );
    page.posts.onReset(() => this.#reset());
    page.posts.onTrack((post) => this.#see(post));
    page.posts.onAdd((post) => this.#see(post));
    page.posts.onUpdate((post) => this.#see(post));
    page.posts.onUntrack((post) => this.#forget(post));
    this.#publishCounts();
    this.#dockHost.flush();
  }

  /** Takes new options or filters, and filters every post again. */
  update(settings: FilterSettings, filters: readonly Filter[]): void {
    this.#settings = settings;
    this.#filters = filters;
    this.#askAds = testsPart(filters, 'sponsored');
    if (!settings.showDock && this.#paused) {
      this.#paused = false;
    }
    this.#reapplyAll();
  }

  /** Toggles floating dock visibility without re-evaluating mounted posts unless unpausing. */
  setShowDock(showDock: boolean): void {
    if (this.#settings.showDock === showDock) {
      return;
    }
    this.#settings = { ...this.#settings, showDock };
    if (!showDock && this.#paused) {
      this.#setPaused(false);
      return;
    }
    this.#dockHost.flush();
  }

  /** Whether a mounted post is on a kind of page that the settings filter. */
  #hasFilteredPosts(): boolean {
    for (const state of this.#states.values()) {
      if (filtersPageType(this.#settings, state.pageType)) {
        return true;
      }
    }
    return false;
  }

  #setPaused(nextPaused: boolean): void {
    if (this.#ctx.scope.disposed || nextPaused === this.#paused) {
      return;
    }
    this.#paused = nextPaused;
    this.#reapplyAll();
  }

  #reapplyAll(): void {
    this.#status.clear();
    this.#ledger.clearItems();
    this.#syncRail();
    this.#syncFlash();
    if (this.#paused) {
      for (const state of this.#states.values()) {
        this.#undo(state);
        state.hideReason = null;
        this.#markChecked(state);
      }
      this.#publishCounts();
      this.#dockHost.flush();
      return;
    }
    this.#batching = true;
    try {
      for (const state of this.#states.values()) {
        this.#filter(state, true);
      }
    } finally {
      this.#batching = false;
    }
    this.#publishCounts();
    this.#dockHost.flush();
  }

  #publishCounts(): void {
    if (this.#ctx.scope.disposed) {
      return;
    }
    this.#ctx.badge(this.#paused ? 0 : this.#ledger.itemCount);
    this.#shieldTracker.setScopeCount('posts', this.#paused ? 0 : this.#ledger.shieldCount);
  }

  #see(post: Post): void {
    let state = this.#states.get(post.element);
    let prevId: string | null = null;
    const isNew = !state;
    if (state) {
      prevId = state.post.id;
      state.post = post;
    } else {
      state = {
        post,
        pageType: pageContext().type,
        effects: null,
        note: null,
        label: '',
        revealed: null,
        hideReason: null,
        ad: 'unknown',
        read: undefined,
      };
      this.#states.set(post.element, state);
    }
    if (post.id !== null && (isNew || prevId !== post.id)) {
      this.#ads.syncRemembered(state);
    }
    if (this.#paused) {
      this.#markChecked(state);
      return;
    }
    this.#filter(state);
  }

  #filter(state: PostState, bulk = false): void {
    const { post } = state;
    const { locate } = this.#ctx.page;
    if (!filtersPageType(this.#settings, state.pageType)) {
      this.#undo(state);
      this.#ledger.setMatches(post.element, post.id, []);
      this.#setHideReason(state, null);
      this.#markChecked(state);
      return;
    }
    // An empty post is left as it is until Facebook fills it again.
    if (!hasPostText(post.content, locate)) {
      return;
    }
    const pagePost = isPagePost(post);
    if (this.#askAds && !pagePost && state.ad === 'unknown') {
      this.#askAd(state, bulk);
    }
    const fields = readPostFields(post.content, locate);
    if (pagePost) {
      // The post the page is about is never taken for a suggestion or an ad.
      fields.set('suggested', null);
      fields.set('sponsored', null);
    } else if (state.ad === 'yes') {
      fields.set('sponsored', SPONSORED);
    }
    const matched: Filter[] = [];
    let outcome = runFilters(this.#filters, {
      fields,
      element: post.content,
      itemNoun: 'post',
      testCondition: postConditions(post.content, locate),
      onFilterMatch: (filter) => matched.push(filter),
      report: (message, error) => this.#ctx.log.debug(message, error),
    });
    let shieldReason: ContentHideReason | null = null;
    if (
      outcome.hiding === null &&
      !outcome.kept &&
      !pagePost &&
      hasActiveContentShields(this.#settings.shields)
    ) {
      shieldReason = evaluateContentShields(
        readFacebookContentSignals(post.content, locate, fields),
        this.#settings.shields,
      );
      if (shieldReason !== null) {
        outcome = {
          ...outcome,
          hiding: {
            label: shieldNoteLabel(shieldReason),
            showNote: true,
            forceNote: false,
          },
        };
      }
    }
    this.#ledger.setMatches(post.element, post.id, matched);
    let hideReason: ScopeHideReason | null = null;
    if (outcome.hiding === null) {
      this.#stats.recordSeen(post.element, post.id);
    } else {
      const category = this.#classifyStatsCategory(matched, fields);
      hideReason = this.#classifyHideReason(matched, category, shieldReason);
      this.#stats.recordHidden(post.element, category, post.id);
    }
    const silentlyHidden = this.#apply(state, outcome, fields, pagePost, hideReason);
    if (!bulk) {
      if (silentlyHidden) {
        this.#status.recordSilentHide(post);
      } else if (state.ad !== 'asking') {
        this.#status.recordVisible(post);
      }
    }
    if (state.ad !== 'asking') {
      this.#markChecked(state);
    }
  }

  #classifyHideReason(
    matched: readonly Filter[],
    category: 'ad' | 'suggested' | 'custom',
    shieldReason: ContentHideReason | null,
  ): ScopeHideReason {
    if (shieldReason !== null) {
      return shieldReason;
    }
    if (category !== 'custom') {
      return category;
    }
    return matched.some((filter) => filter.id === BUILT_IN_IDS.keywords) ? 'keyword' : 'custom';
  }

  #classifyStatsCategory(
    matched: readonly Filter[],
    fields: PostFields,
  ): 'ad' | 'suggested' | 'custom' {
    if (
      fields.get('sponsored') !== null ||
      matched.some((filter) => filter.id === BUILT_IN_IDS.sponsored)
    ) {
      return 'ad';
    }
    if (
      matched.some((filter) => filter.id === BUILT_IN_IDS.suggested) ||
      fields.get('suggested') !== null
    ) {
      return 'suggested';
    }
    return 'custom';
  }

  #apply(
    state: PostState,
    outcome: FilterOutcome,
    fields: PostFields,
    pagePost: boolean,
    hideReason: ScopeHideReason | null,
  ): boolean {
    const { element } = state.post;
    const { locate } = this.#ctx.page;
    state.effects?.dispose();
    const effects = this.#ctx.scope.child();
    state.effects = effects;
    const { hiding } = outcome;
    let silentlyHidden = false;
    if (hiding) {
      element.setAttribute(FILTERED_ATTR, FILTERED_HIDDEN);
      effects.add(() => element.removeAttribute(FILTERED_ATTR));
      const notes = this.#settings.notes || hiding.forceNote;
      if (pagePost || (hiding.showNote && notes)) {
        state.label = hiding.label;
        state.note ??= new FilterNote(element.ownerDocument, () => this.#toggle(state));
        state.note.place(element);
        this.#showNote(state);
      } else {
        this.#dropNote(state);
        hideElement(effects, element);
        silentlyHidden = true;
      }
    } else {
      this.#dropNote(state);
    }
    applyStyling(effects, state.post, outcome, locate);
    replaceText(fields, outcome.replacements, locate);
    this.#setHideReason(state, hideReason);
    this.#record(state, outcome.read);
    return silentlyHidden;
  }

  #showNote(state: PostState): void {
    const revealed = state.revealed ?? isPagePost(state.post);
    state.note?.show(state.label, revealed);
    state.post.element.setAttribute(FILTERED_ATTR, revealed ? FILTERED_SHOWN : FILTERED_HIDDEN);
  }

  #toggle(state: PostState): void {
    if (this.#states.get(state.post.element) !== state || !state.note) {
      return;
    }
    state.revealed = !(state.revealed ?? isPagePost(state.post));
    this.#ads.remember(state);
    this.#showNote(state);
  }

  #dropNote(state: PostState): void {
    state.note?.remove();
    state.note = null;
    state.revealed = null;
  }

  /** Records the read state a filter asked for, for a post with an ID. */
  #record(state: PostState, read: FilterOutcome['read']): void {
    if (read === undefined) {
      state.read = undefined;
      return;
    }
    const { id } = state.post;
    if (!isValidPostId(id) || state.read === read) {
      return;
    }
    state.read = read;
    setPostsRead(savedReadHistory(this.#ctx.data), [id], read === 'read').catch((error: unknown) =>
      this.#ctx.log.error('could not record a post as read', error),
    );
  }

  /** Asks the page-world side once whether the post is an ad, and filters it again on a yes. */
  #askAd(state: PostState, bulk = false): void {
    const { element } = state.post;
    this.#ads.ask(state, {
      isCurrent: () => this.#states.get(element) === state && state.ad === 'asking',
      onSponsored: () => {
        if (!this.#paused) {
          this.#filter(state, bulk);
        }
      },
      onSettled: () => this.#finishAdCheck(state, bulk),
    });
  }

  #finishAdCheck(state: PostState, bulk: boolean): void {
    this.#markChecked(state);
    if (!bulk && !this.#paused && (state.hideReason === null || state.note !== null)) {
      this.#status.recordVisible(state.post);
    }
  }

  #markChecked(state: PostState): void {
    state.post.element.setAttribute(POST_CHECKED, '');
  }

  #setHideReason(state: PostState, reason: ScopeHideReason | null): void {
    state.hideReason = reason;
    this.#ledger.setItem(state.post.element, state.post.id, reason);
    if (!this.#batching) {
      this.#publishCounts();
      this.#dockHost.scheduleIfChanged();
    }
  }

  /** Undoes everything filtering did to the post, except replaced text. */
  #undo(state: PostState): void {
    state.effects?.dispose();
    state.effects = null;
    this.#dropNote(state);
  }

  #forget(post: Post): void {
    const state = this.#states.get(post.element);
    if (!state) {
      return;
    }
    this.#status.forget(post.element);
    this.#ads.remember(state);
    this.#undo(state);
    state.hideReason = null;
    state.post.element.removeAttribute(POST_CHECKED);
    this.#states.delete(post.element);
    this.#ledger.unmount(post.element);
    if (this.#navigated && this.#states.size === 0) {
      this.#reset();
      return;
    }
    this.#publishCounts();
    this.#dockHost.scheduleIfChanged();
  }

  /** Numbering started again after an in-page move: every post from before has gone. */
  #reset(): void {
    this.#navigated = false;
    this.#ledger.clearItems();
    // Restart right-rail watcher so stale aux counts drop on non-Home routes and do not inflate across visits.
    if (this.#rail) {
      this.#rail.dispose();
      this.#rail = undefined;
      this.#syncRail();
    }
    if (this.#states.size === 0) {
      this.#ads.clear();
      this.#status.reset();
    } else if (!this.#paused) {
      for (const state of this.#states.values()) {
        if (state.hideReason !== null) {
          // Track still-mounted pre-reset posts ephemerally by element so pending unmounts drop cleanly.
          this.#ledger.setItem(state.post.element, null, state.hideReason);
        }
      }
    }
    this.#publishCounts();
    this.#dockHost.flush();
  }

  #undoAll(): void {
    this.#navigated = false;
    this.#paused = false;
    this.#dockHost.remove();
    this.#status.reset();
    for (const state of this.#states.values()) {
      this.#undo(state);
      state.post.element.removeAttribute(POST_CHECKED);
    }
    this.#states.clear();
    this.#ads.clear();
    this.#ledger.clearAll();
    this.#shieldTracker.clearScope('posts');
    document.documentElement.removeAttribute(FEED_FILTERING);
    document.documentElement.removeAttribute(RAIL_FILTERING);
  }

  /** Hides the right rail's ads while ad hiding is on and unpaused. */
  #syncRail(): void {
    const { scope, page } = this.#ctx;
    const wantRail = this.#settings.sponsored && !this.#paused;
    if (wantRail && !this.#rail) {
      const rail = scope.child();
      this.#rail = rail;
      let railAdsHidden = 0;
      rail.add(() => {
        if (this.#ledger.setAuxCount('right-rail-ads', 0, 'ad')) {
          this.#dockHost.scheduleIfChanged();
        }
      });
      // Starts the bridge early, so the first feed ads are checked before they paint.
      rail.add(page.bridge.onStatus(() => undefined));
      watchRightRailAds(page, rail, (unit) => {
        this.#stats.recordHidden(unit, 'ad');
        if (this.#ledger.setAuxCount('right-rail-ads', ++railAdsHidden, 'ad')) {
          this.#dockHost.scheduleIfChanged();
        }
      });
    } else if (!wantRail && this.#rail) {
      this.#rail.dispose();
      this.#rail = undefined;
    }
  }

  /** Keeps new feed posts and right-rail units invisible until checked, where filtering applies. */
  #syncFlash(): void {
    const context = pageContext();
    document.documentElement.toggleAttribute(
      FEED_FILTERING,
      !this.#paused &&
        this.#settings.preventFlash &&
        !context.singlePost &&
        filtersPageType(this.#settings, context.type),
    );
    document.documentElement.toggleAttribute(
      RAIL_FILTERING,
      !this.#paused && this.#settings.sponsored && this.#settings.preventFlash,
    );
  }
}

export default defineFeature({
  id: 'post_filters',
  options: POST_FILTER_OPTIONS,
  setup(ctx) {
    const { options, data, scope } = ctx;
    const saved = savedFilters(data);
    let watching: { ctx: Context; filtering: Filtering } | undefined;

    const sync = (): void => {
      if (scope.disposed) {
        return;
      }
      const settings = readSettings(options);
      const filters = [...builtInFilters(settings), ...saved.get()].filter(isRunnable);
      if (
        !settings.enabled ||
        (filters.length === 0 && !hasActiveContentShields(settings.shields))
      ) {
        watching?.ctx.scope.dispose();
        watching = undefined;
        return;
      }
      if (watching) {
        watching.filtering.update(settings, filters);
        return;
      }
      const child = ctx.child();
      watching = { ctx: child, filtering: new Filtering(child, settings, filters) };
      watching.filtering.start();
    };

    const shieldKeySet = new Set<string>(listContentShieldOptionKeys(FB_POST_SHIELD_KEYS));
    let ready = false;
    scope.add(
      watchContentShieldOptions(options, FB_POST_SHIELD_KEYS, {
        onState: () => {
          if (ready) {
            sync();
          }
        },
      }),
    );
    watchOptionChange(options, scope, 'fb_show_filter_dock', (val) => {
      watching?.filtering.setShowDock(val === true);
    });
    for (const key of Object.keys(POST_FILTER_OPTIONS) as (keyof PostFilterOptions)[]) {
      if (key === 'fb_show_filter_dock' || shieldKeySet.has(key)) {
        continue;
      }
      watchOptionChange(options, scope, key, sync);
    }
    scope.add(saved.onChange(sync));
    ready = true;
    sync();
  },
});
