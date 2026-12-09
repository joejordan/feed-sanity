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
import type { FilterStatusController } from './filter-status';
import type { FilterSettings, PostFilterOptions } from './settings';
import { BridgeError } from '../../core/bridge';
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
import { hideElement } from '../../core/surface';
import { defineFeature } from '../../facebook/feature';
import { pageContext } from '../../facebook/page';
import { readPostFields, SPONSORED } from '../../facebook/post-fields';
import { hasPostText } from '../../facebook/post-text';
import { isValidPostId, savedReadHistory, setPostsRead } from '../../facebook/read-history';
import { FEED_FILTERING, POST_CHECKED } from '../../facebook/selectors';
import {
  createShieldPatchHandler,
  isContentShieldReason,
  listContentShieldOptionKeys,
  watchContentShieldOptions,
  writeContentShieldState,
} from '../shared/content-shields';
import { ScopeLedger } from '../shared/page-tally';
import { createScopeFilterHost } from '../shared/scope-filter-bar';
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

/** Where the page-world answer about a post being an ad stands. */
type AdAnswer = 'unknown' | 'asking' | 'yes' | 'no';

/** Session-scoped state preserved by post ID if Comet remounts a feed unit before a feed switch. */
interface RememberedPostState {
  readonly ad: 'unknown' | 'yes' | 'no';
  readonly revealed: boolean | null;
}

const MAX_REMEMBERED_POSTS = 1000;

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

/** True when asking about `error` again later may get an answer. */
const isTransient = (error: unknown): boolean =>
  error instanceof BridgeError &&
  (error.failure === 'timeout' || error.failure === 'detached' || error.failure === 'cancelled');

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
  readonly #dockHost: ScopeFilterHost;
  readonly #states = new Map<HTMLElement, PostState>();
  readonly #remembered = new Map<string, RememberedPostState>();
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
      controller: {
        ledger: this.#ledger,
        hasActiveRules: () => true,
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
      shouldMount: () => this.#settings.showDock && (this.#paused || this.#ledger.totalCount > 0),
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
    this.#ctx.badge(this.#paused ? 0 : this.#ledger.totalCount);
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
      this.#syncRemembered(state);
    }
    if (this.#paused) {
      this.#markChecked(state);
      return;
    }
    this.#filter(state);
  }

  #syncRemembered(state: PostState): void {
    const { id } = state.post;
    if (id === null) {
      return;
    }
    const saved = this.#remembered.get(id);
    if (!saved) {
      this.#remember(state);
      return;
    }
    if (saved.ad === 'yes') {
      state.ad = 'yes';
    } else if (saved.ad === 'no' && (state.ad === 'unknown' || state.ad === 'asking')) {
      state.ad = 'no';
    }
    if (state.revealed === null && saved.revealed !== null) {
      state.revealed = saved.revealed;
    }
  }

  #remember(state: PostState): void {
    const { id } = state.post;
    if (id === null) {
      return;
    }
    const ad: RememberedPostState['ad'] = state.ad === 'asking' ? 'unknown' : state.ad;
    if (ad === 'unknown' && state.revealed === null) {
      return;
    }
    const prev = this.#remembered.get(id);
    if (prev && prev.ad === ad && prev.revealed === state.revealed) {
      return;
    }
    if (!prev && this.#remembered.size >= MAX_REMEMBERED_POSTS) {
      const oldest = this.#remembered.keys().next().value;
      if (oldest !== undefined) {
        this.#remembered.delete(oldest);
      }
    }
    this.#remembered.set(id, { ad, revealed: state.revealed });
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
    this.#remember(state);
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
    state.ad = 'asking';
    const { element } = state.post;
    const current = (): boolean => this.#states.get(element) === state && state.ad === 'asking';
    this.#ctx.page.bridge
      .postSponsored(element)
      .then(
        (sponsored) => {
          if (!current()) {
            return;
          }
          if (sponsored === true) {
            state.ad = 'yes';
            this.#remember(state);
            if (!this.#paused) {
              this.#filter(state, bulk);
            }
          } else {
            state.ad = 'no';
            this.#remember(state);
            this.#finishAdCheck(state, bulk);
          }
        },
        (error: unknown) => {
          if (!current()) {
            return;
          }
          // A timeout or a detached post is asked about again on its next update.
          // Any other failure, such as an unavailable bridge, means it is not an ad.
          state.ad = isTransient(error) ? 'unknown' : 'no';
          this.#finishAdCheck(state, bulk);
        },
      )
      .catch((error: unknown) => this.#ctx.log.error('could not filter an ad', error));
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
    this.#remember(state);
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
    if (this.#states.size === 0) {
      this.#remembered.clear();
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
    this.#remembered.clear();
    this.#ledger.clearAll();
    this.#shieldTracker.clearScope('posts');
    document.documentElement.removeAttribute(FEED_FILTERING);
  }

  /** Hides the right rail's ads while ad hiding is on and unpaused. */
  #syncRail(): void {
    const { scope, page } = this.#ctx;
    const wantRail = this.#settings.sponsored && !this.#paused;
    if (wantRail && !this.#rail) {
      const rail = scope.child();
      this.#rail = rail;
      // Starts the bridge early, so the first feed ads are checked before they paint.
      rail.add(page.bridge.onStatus(() => undefined));
      watchRightRailAds(page, rail, (unit) => {
        this.#stats.recordHidden(unit, 'ad');
      });
    } else if (!wantRail && this.#rail) {
      this.#rail.dispose();
      this.#rail = undefined;
    }
  }

  /** Keeps new feed posts invisible until checked, where filtering applies. */
  #syncFlash(): void {
    const context = pageContext();
    document.documentElement.toggleAttribute(
      FEED_FILTERING,
      !this.#paused &&
        this.#settings.preventFlash &&
        !context.singlePost &&
        filtersPageType(this.#settings, context.type),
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
