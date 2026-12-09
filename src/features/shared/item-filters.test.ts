import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FilterableItem, ItemFilterSource } from './item-filters';
import { getContentShieldTracker } from '../../core/content-signals';
import { createDomEnvironment } from '../../core/dom-env';
import { createLazyFields } from '../../core/filter-engine';
import { CUSTOM_FILTERS_KEY, newCondition, newFilter } from '../../core/filter-types';
import { Options } from '../../core/options';
import { SavedData } from '../../core/saved';
import { Scope } from '../../core/scope';
import { startSite } from '../../core/site';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import { inMemoryStore } from '../../core/testing';
import { instagramSite } from '../../sites/instagram';
import { readInstagramContentSignals } from '../../sites/instagram/feed';
import { xSite } from '../../sites/x';
import {
  bindContentShieldScope,
  buildContentShieldOptionSpecs,
  contentShieldKeys,
  isContentShieldReason,
} from './content-shields';
import { createItemFilterController, filterItemSource } from './item-filters';
import { createDomItemStream } from './item-stream';
import { buildQuickToggleOptionSpecs, createQuickToggleGroup } from './quick-toggles';

interface FakeItem extends FilterableItem {
  readonly kind: 'post' | 'reply';
  readonly text: string;
  readonly isAd?: boolean;
}

function createFakeSource() {
  const add = new Set<(item: FakeItem) => void>();
  const update = new Set<(item: FakeItem) => void>();
  const remove = new Set<(item: FakeItem) => void>();
  const reset = new Set<() => void>();
  const source: ItemFilterSource<FakeItem> = {
    onAdd: (fn) => {
      add.add(fn);
      return () => add.delete(fn);
    },
    onUpdate: (fn) => {
      update.add(fn);
      return () => update.delete(fn);
    },
    onRemove: (fn) => {
      remove.add(fn);
      return () => remove.delete(fn);
    },
    onReset: (fn) => {
      reset.add(fn);
      return () => reset.delete(fn);
    },
  };
  return {
    source,
    emitAdd: (item: FakeItem) => {
      for (const fn of add) {
        fn(item);
      }
    },
    emitUpdate: (item: FakeItem) => {
      for (const fn of update) {
        fn(item);
      }
    },
    emitRemove: (item: FakeItem) => {
      for (const fn of remove) {
        fn(item);
      }
    },
    emitReset: () => {
      for (const fn of reset) {
        fn();
      }
    },
  };
}

describe('Phase 1 shared filtering primitives', () => {
  afterEach(() => {
    globalThis.dispatchEvent(new Event('pagehide'));
    document.body.replaceChildren();
    document.head.replaceChildren();
    history.replaceState({}, '', '/');
    vi.restoreAllMocks();
  });

  it('coalesces streaming bursts per microtask, respects skipPermalink, and fires onReadAction', async () => {
    const fake = createFakeSource();
    const store = inMemoryStore({
      [`v2/test/anon/${CUSTOM_FILTERS_KEY}`]: [
        newFilter({
          name: 'Mark read',
          conditions: [{ ...newCondition(), values: ['newsletter'] }],
          actions: [{ kind: 'set_read' }],
        }),
      ],
    });
    const data = new SavedData(store, 'v2/test/anon');
    const scope = new Scope();
    const badges: number[] = [];
    const readActions: Array<{ id: string | null | undefined; state: 'read' | 'unread' }> = [];

    const { sync } = createItemFilterController<FakeItem, 'ad' | null>({
      source: fake.source,
      data,
      scope,
      badge: (n) => badges.push(n),
      itemNoun: 'post',
      pierceShadow: false,
      hasBuiltInRules: () => true,
      shouldBuiltInHide: (item) => (item.isAd ? 'ad' : null),
      fallbackFields: (item) => createLazyFields({ text: () => item.text }),
      onReadAction: (item, state) => readActions.push({ id: item.id, state }),
    });
    sync();
    expect(badges).toEqual([0]);

    const el1 = document.createElement('div');
    const el2 = document.createElement('div');
    const focal = document.createElement('div');
    const news = document.createElement('div');
    document.body.append(el1, el2, focal, news);

    // Burst of 4 streaming adds should coalesce into a single badge update.
    fake.emitAdd({ element: el1, id: '1', kind: 'post', text: 'ad 1', isAd: true });
    fake.emitAdd({ element: el2, id: '2', kind: 'post', text: 'ad 2', isAd: true });
    fake.emitAdd({
      element: focal,
      id: '3',
      kind: 'post',
      text: 'focal ad',
      isAd: true,
      permalink: true,
    });
    fake.emitAdd({ element: news, id: '4', kind: 'post', text: 'weekly newsletter' });

    // Not flushed yet until the microtask runs.
    expect(badges).toEqual([0]);
    await Promise.resolve();
    expect(badges).toEqual([0, 2]);
    expect(el1.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(el2.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(focal.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(readActions).toEqual([{ id: '4', state: 'read' }]);
    scope.dispose();
  });

  it('filterItemSource splits streams by predicate and handles predicate flips and container swaps', () => {
    const fake = createFakeSource();
    const replies = filterItemSource(fake.source, (item) => item.kind === 'reply');
    const added: string[] = [];
    const removed: string[] = [];
    const updated: string[] = [];

    const stopAdd = replies.onAdd((item) => added.push(item.id ?? ''));
    const stopUpdate = replies.onUpdate?.((item) => updated.push(item.id ?? ''));
    const stopRemove = replies.onRemove((item) => removed.push(item.id ?? ''));

    const el = document.createElement('div');
    document.body.append(el);
    fake.emitAdd({ element: el, id: 'p1', kind: 'post', text: 'post' });
    expect(added).toEqual([]);

    // Recycled element flips from post -> reply.
    fake.emitUpdate({ element: el, id: 'r1', kind: 'reply', text: 'reply' });
    expect(added).toEqual(['r1']);

    // Stays reply -> update.
    fake.emitUpdate({ element: el, id: 'r1', kind: 'reply', text: 'reply edited' });
    expect(updated).toEqual(['r1']);

    // Flips back to post -> removed from reply stream.
    fake.emitUpdate({ element: el, id: 'p2', kind: 'post', text: 'post 2' });
    expect(removed).toEqual(['r1']);

    stopAdd();
    stopUpdate?.();
    stopRemove();
  });

  it('bindContentShieldScope mirrors primary scope while enabled and detaches cleanly on writeOwnState', async () => {
    const primaryKeys = contentShieldKeys('demo_posts');
    const secondaryKeys = contentShieldKeys('demo_replies', 'demo_reply_kw');
    const matchKey = 'demo_replies_match_posts';
    const store = inMemoryStore({});
    const options = new Options(store, 'v2/demo/anon/options');
    options.register({
      ...buildContentShieldOptionSpecs(primaryKeys, {
        section: 'Filtering',
        group: 'Content shields',
        nounSingular: 'post',
        nounPlural: 'posts',
      }),
      ...buildContentShieldOptionSpecs(secondaryKeys, {
        section: 'Filtering',
        group: 'Content shields',
        nounSingular: 'reply',
        nounPlural: 'replies',
      }),
      [matchKey]: { section: 'Filtering', title: 'match', description: '', default: false },
    });
    await options.load();

    const scope = new Scope();
    const changes = vi.fn();
    const binding = bindContentShieldScope(options, scope, {
      keys: secondaryKeys,
      matchPrimaryKey: matchKey,
      primaryKeys,
      onChange: changes,
    });

    await options.set(primaryKeys.mediaMode, 'media-only');
    expect(binding.getState().mediaMode).toBe('allow');
    expect(changes).not.toHaveBeenCalled();

    await options.set(matchKey, true);
    expect(binding.isMatchingPrimary()).toBe(true);
    expect(binding.getState().mediaMode).toBe('media-only');

    // Multi-key atomic `setMany` on primary keys fires `onChange` only once.
    changes.mockClear();
    await options.setMany({
      [primaryKeys.mediaMode]: 'all',
      [primaryKeys.linkMode]: 'external',
      [primaryKeys.hideTagOnly]: true,
    });
    expect(changes).toHaveBeenCalledTimes(1);
    expect(binding.getState().mediaMode).toBe('all');
    expect(binding.getState().linkMode).toBe('external');

    await binding.writeOwnState({ ...binding.getState(), hideTagOnly: true });
    expect(binding.isMatchingPrimary()).toBe(false);
    expect(options.get(matchKey)).toBe(false);
    expect(binding.getState().hideTagOnly).toBe(true);
    scope.dispose();
  });

  it('protects focal permalink tweets on X and excludes quoted-tweet hashtags from readXFields', async () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('twid=u%3D42');
    history.replaceState({}, '', '/alice/status/999');

    const focal = document.createElement('article');
    focal.dataset.testid = 'tweet';
    const focalLink = document.createElement('a');
    focalLink.href = '/alice/status/999';
    const focalText = document.createElement('div');
    focalText.dataset.testid = 'tweetText';
    focalText.textContent = 'blockedword inside focal tweet';
    focal.append(focalLink, focalText);

    const outerWithQuote = document.createElement('article');
    outerWithQuote.dataset.testid = 'tweet';
    const outerLink = document.createElement('a');
    outerLink.href = '/bob/status/1000';
    const outerText = document.createElement('div');
    outerText.dataset.testid = 'tweetText';
    outerText.textContent = 'Clean commentary';
    const quote = document.createElement('div');
    quote.dataset.testid = 'quoteTweet';
    const quoteTag = document.createElement('a');
    quoteTag.href = '/hashtag/QuotedSpam';
    quoteTag.textContent = '#QuotedSpam';
    quote.append(quoteTag);
    outerWithQuote.append(outerLink, outerText, quote);

    const directTagTweet = document.createElement('article');
    directTagTweet.dataset.testid = 'tweet';
    const directLink = document.createElement('a');
    directLink.href = '/carol/status/1001';
    const directTag = document.createElement('a');
    directTag.href = '/hashtag/QuotedSpam';
    directTag.textContent = '#QuotedSpam';
    directTagTweet.append(directLink, directTag);

    document.body.append(focal, outerWithQuote, directTagTweet);

    const store = inMemoryStore({
      'v2/x/42/options': {
        x_keywords: 'blockedword',
        x_hide_sponsored: false,
        x_hide_suggested: false,
      },
      [`v2/x/42/${CUSTOM_FILTERS_KEY}`]: [
        newFilter({
          name: 'Hide quoted hashtag',
          conditions: [{ ...newCondition(), part: 'hashtags', values: ['QuotedSpam'] }],
          actions: [{ kind: 'hide', note: false }],
        }),
      ],
    });
    const failed = await startSite(xSite, {
      store,
      build: 'test',
      onOpenOptions: () => undefined,
      setBadge: () => undefined,
      installPageWorld: () => Promise.reject(new Error('no page world')),
    });
    expect(failed).toEqual([]);
    // Focal permalink tweet is never hidden even when matching a keyword.
    expect(focal.hasAttribute(HIDDEN_ATTR)).toBe(false);
    // Quoted tweet hashtag does not leak into outer tweet's `hashtags` field, while direct hashtag matches.
    expect(outerWithQuote.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(directTagTweet.getAttribute(HIDDEN_ATTR)).toBe('none');
    globalThis.dispatchEvent(new Event('pagehide'));
  });

  it('protects focal permalink posts on Instagram and scopes body field to explicit captions', async () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('ds_user_id=77');
    history.replaceState({}, '', '/p/ABC1234/');

    const focal = document.createElement('article');
    const focalLink = document.createElement('a');
    focalLink.href = '/p/ABC1234/';
    const focalCaption = document.createElement('h1');
    focalCaption.textContent = 'focal caption spamword';
    focal.append(focalLink, focalCaption);

    const other = document.createElement('article');
    const otherLink = document.createElement('a');
    otherLink.href = '/p/XYZ9876/';
    const otherCaption = document.createElement('h1');
    otherCaption.textContent = 'Clean caption';
    const comment = document.createElement('div');
    comment.dataset.testid = 'post-comment-root';
    comment.textContent = 'commentonlyword';
    other.append(otherLink, otherCaption, comment);

    const matchedCaption = document.createElement('article');
    const matchedLink = document.createElement('a');
    matchedLink.href = '/p/DEF4567/';
    const matchedH1 = document.createElement('h1');
    matchedH1.textContent = 'caption has commentonlyword';
    matchedCaption.append(matchedLink, matchedH1);

    const sponsoredNoLink = document.createElement('article');
    const adBadge = document.createElement('span');
    adBadge.textContent = 'Sponsored';
    sponsoredNoLink.append(adBadge);

    document.body.append(focal, other, matchedCaption, sponsoredNoLink);
    expect(readInstagramContentSignals(other).wordCount).toBe(2);

    const store = inMemoryStore({
      'v2/sites': { instagram: true },
      'v2/instagram/77/options': {
        ig_keywords: 'spamword',
        ig_hide_sponsored: true,
        ig_hide_suggested: false,
      },
      [`v2/instagram/77/${CUSTOM_FILTERS_KEY}`]: [
        newFilter({
          name: 'Caption-only filter',
          conditions: [{ ...newCondition(), part: 'body', values: ['commentonlyword'] }],
          actions: [{ kind: 'hide', note: false }],
        }),
      ],
    });
    const failed = await startSite(instagramSite, {
      store,
      build: 'test',
      onOpenOptions: () => undefined,
      setBadge: () => undefined,
      installPageWorld: () => Promise.reject(new Error('no page world')),
    });
    expect(failed).toEqual([]);
    await vi.waitFor(() => expect(matchedCaption.getAttribute(HIDDEN_ATTR)).toBe('none'));
    expect(focal.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(other.hasAttribute(HIDDEN_ATTR)).toBe(false);
    // Sponsored `<article>` without a shortcode link must still be hidden on `/p/<shortcode>/`.
    expect(sponsoredNoLink.getAttribute(HIDDEN_ATTR)).toBe('none');

    // Navigating away from `/p/ABC1234/` to `/` recomputes `permalink` so `focal` is now filtered.
    history.pushState({}, '', '/');
    const triggerNode = document.createElement('div');
    document.body.append(triggerNode);
    await vi.waitFor(() => expect(focal.getAttribute(HIDDEN_ATTR)).toBe('none'));
    globalThis.dispatchEvent(new Event('pagehide'));
  });

  it('owns pause/resume, route auto-resume, aux channels, shieldScope, and cascadeHide in createItemFilterController', async () => {
    const fake = createFakeSource();
    const store = inMemoryStore({});
    const data = new SavedData(store, 'v2/test/ctrl');
    const scope = new Scope();
    const badge = vi.fn();
    const onPauseChange = vi.fn();
    const routeListeners = new Set<() => void>();

    const parent = document.createElement('div');
    const childReply = document.createElement('div');
    document.body.append(parent, childReply);

    const controller = createItemFilterController<FakeItem, 'media-only' | null>({
      source: fake.source,
      data,
      scope,
      badge,
      itemNoun: 'comment',
      hasBuiltInRules: () => true,
      shouldBuiltInHide: (item) => (item.text.includes('spam') ? 'media-only' : null),
      builtInHiding: () => ({ label: 'Hidden spam', showNote: true, forceNote: true }),
      cascadeHide: (item) => (item.element === parent ? [childReply] : []),
      shieldScope: {
        scopeId: 'comments',
        isShieldReason: (reason) => isContentShieldReason(reason, true),
      },
      onRouteChange: (listener) => {
        routeListeners.add(listener);
        return () => routeListeners.delete(listener);
      },
      onPauseChange,
      fallbackFields: (item) => createLazyFields({ text: () => item.text }),
    });

    const tracker = getContentShieldTracker(data);
    controller.sync();
    fake.emitAdd({ element: parent, id: 'c-1', kind: 'reply', text: 'spam reply' });
    await Promise.resolve();

    expect(parent.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(childReply.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(controller.ledger.totalCount).toBe(1);
    expect(controller.ledger.shieldCount).toBe(1);
    expect(tracker.countFor('comments')).toBe(1);

    // Clicking the hide note reveals both the parent and its cascaded descendant, then re-hides both.
    const noteBtn = document.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="filter-note"]`)!;
    expect(noteBtn).not.toBeNull();
    noteBtn.click();
    expect(parent.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(childReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    noteBtn.click();
    expect(parent.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(childReply.getAttribute(HIDDEN_ATTR)).toBe('none');

    // Auxiliary noise channel contributes to unified ledger total, buckets, and badge without inflating shieldCount.
    controller.setAuxCount('ad-slots', 2, 'ad');
    await Promise.resolve();
    expect(controller.ledger.totalCount).toBe(3);
    expect(controller.ledger.bucketCounts.get('ads')).toBe(2);
    expect(controller.ledger.bucketCounts.get('media')).toBe(1);
    expect(badge).toHaveBeenLastCalledWith(3);
    expect(tracker.countFor('comments')).toBe(1);

    // Lazy onRouteChange is NOT subscribed until paused.
    expect(routeListeners.size).toBe(0);

    // Controller-owned pause un-hides items, attaches route watcher, fires onPauseChange, and zeros badge/shield counts.
    controller.togglePaused();
    expect(controller.isPaused()).toBe(true);
    expect(routeListeners.size).toBe(1);
    expect(onPauseChange).toHaveBeenLastCalledWith(true);
    expect(parent.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(childReply.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(badge).toHaveBeenLastCalledWith(0);
    expect(tracker.countFor('comments')).toBe(0);

    // Route change auto-resumes paused controller via microtask, detaches route watcher, and restores surviving auxCount badge.
    for (const listener of routeListeners) {
      listener();
    }
    await Promise.resolve();
    expect(controller.isPaused()).toBe(false);
    expect(routeListeners.size).toBe(0);
    expect(onPauseChange).toHaveBeenLastCalledWith(false);
    expect(badge).toHaveBeenLastCalledWith(2);

    // Idempotent setPaused does not re-fire onPauseChange.
    onPauseChange.mockClear();
    controller.setPaused(false);
    expect(onPauseChange).not.toHaveBeenCalled();

    // Disposing while paused detaches lazy route watcher cleanly.
    controller.setPaused(true);
    expect(routeListeners.size).toBe(1);
    controller.setPaused(false);
    expect(routeListeners.size).toBe(0);

    // Stable-ID hidden items keep their ledger reason when a pending update arrives before hydration.
    const pendingEl = document.createElement('div');
    document.body.append(pendingEl);
    fake.emitAdd({ element: pendingEl, id: 'c-2', kind: 'reply', text: 'spam pending' });
    await Promise.resolve();
    expect(controller.ledger.reasons.get('c-2')).toBe('media-only');
    fake.emitUpdate({
      element: pendingEl,
      id: 'c-2',
      kind: 'reply',
      text: 'hydrating...',
      pending: true,
    });
    await Promise.resolve();
    expect(controller.ledger.reasons.get('c-2')).toBe('media-only');

    // Disposing the scope clears tracker and resets badge to 0.
    scope.dispose();
    expect(badge).toHaveBeenLastCalledWith(0);
    expect(tracker.hasReported('comments')).toBe(false);
  });

  it('ignores site custom filters when useCustomFilters is false and auto-clears pause when no rules remain', async () => {
    const fake = createFakeSource();
    const store = inMemoryStore({
      [`v2/test/built-in-only/${CUSTOM_FILTERS_KEY}`]: [
        newFilter({
          name: 'Hide everything',
          conditions: [{ ...newCondition(), values: ['hello'] }],
          actions: [{ kind: 'hide', note: false }],
        }),
      ],
    });
    const data = new SavedData(store, 'v2/test/built-in-only');
    const scope = new Scope();
    const badge = vi.fn();
    let builtInOn = false;

    const controller = createItemFilterController<FakeItem, 'faded' | null>({
      source: fake.source,
      data,
      scope,
      badge,
      itemNoun: 'comment',
      useCustomFilters: false,
      hasBuiltInRules: () => builtInOn,
      shouldBuiltInHide: (item) => (builtInOn && item.text.includes('hello') ? 'faded' : null),
    });

    const el = document.createElement('div');
    document.body.append(el);
    controller.sync();
    expect(controller.hasActiveRules()).toBe(false);
    fake.emitAdd({ element: el, id: '1', kind: 'reply', text: 'hello world' });
    await Promise.resolve();
    // Custom filter is ignored when `useCustomFilters: false`.
    expect(el.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // Enabling built-in rule hides item; pausing then disabling all built-in rules auto-clears pause.
    builtInOn = true;
    controller.sync();
    fake.emitAdd({ element: el, id: '1', kind: 'reply', text: 'hello world' });
    await Promise.resolve();
    expect(el.getAttribute(HIDDEN_ATTR)).toBe('none');

    controller.setPaused(true);
    expect(controller.isPaused()).toBe(true);
    builtInOn = false;
    controller.sync();
    expect(controller.isPaused()).toBe(false);
    scope.dispose();
  });

  it('derives option specs, reactive matching, and pre-bound dock switches from createQuickToggleGroup', async () => {
    interface DemoItem {
      readonly isAd: boolean;
      readonly isReblog: boolean;
    }
    const specs = [
      {
        id: 'ads',
        optionKey: 'demo_hide_ads',
        title: 'Hide ads',
        dockLabel: 'Hide demo ads',
        description: 'Hide ads.',
        default: true,
        reason: 'ad' as const,
        statsCategory: 'ad' as const,
        matches: (item: DemoItem) => item.isAd,
      },
      {
        id: 'reblogs',
        optionKey: 'demo_hide_reblogs',
        title: 'Hide reblogs',
        description: 'Hide reblogs.',
        reason: 'retruth' as const,
        matches: (item: DemoItem) => item.isReblog,
      },
    ];

    const optionSpecs = buildQuickToggleOptionSpecs(specs);
    expect(optionSpecs.demo_hide_ads?.default).toBe(true);
    expect(optionSpecs.demo_hide_reblogs?.default).toBe(false);

    const store = inMemoryStore({});
    const options = new Options(store, 'v2/demo/options');
    options.register(optionSpecs);
    await options.load();

    const scope = new Scope();
    const changes = vi.fn();
    const afterToggle = vi.fn();
    const group = createQuickToggleGroup(options, scope, specs, {
      onAfterToggle: afterToggle,
      onChange: changes,
    });

    expect(group.hasActive()).toBe(true);
    expect(group.match({ isAd: true, isReblog: false })).toBe('ad');
    expect(group.match({ isAd: false, isReblog: true })).toBeNull();
    expect(group.statsCategoryFor('ad')).toBe('ad');

    const items = group.dockItems();
    expect(items.map((i) => [i.id, i.label, i.checked])).toEqual([
      ['ads', 'Hide demo ads', true],
      ['reblogs', 'Hide reblogs', false],
    ]);

    // Toggling from the popover writes the option, fires onAfterToggle(optionKey), and keeps declaration precedence.
    items[1]!.onToggle();
    await Promise.resolve();
    expect(afterToggle).toHaveBeenCalledTimes(1);
    expect(afterToggle).toHaveBeenCalledWith('demo_hide_reblogs');
    expect(changes).toHaveBeenCalledWith('demo_hide_reblogs', true);
    expect(group.match({ isAd: false, isReblog: true })).toBe('retruth');
    expect(group.dockItems()[1]!.checked).toBe(true);

    // Toggling the first rule off and back on preserves its higher declaration precedence.
    items[0]!.onToggle();
    items[0]!.onToggle();
    await Promise.resolve();
    expect(group.match({ isAd: true, isReblog: true })).toBe('ad');

    // Same array reference reused in place (zero per-flush allocations).
    expect(group.dockItems()).toBe(items);

    // External option writes update state & dockItems without calling onAfterToggle.
    afterToggle.mockClear();
    expect(group.isEnabled('demo_hide_ads')).toBe(true);
    expect(group.isEnabled('missing_key')).toBe(false);
    await options.set('demo_hide_ads', false);
    await options.set('demo_hide_reblogs', false);
    expect(afterToggle).not.toHaveBeenCalled();
    expect(group.hasActive()).toBe(false);
    expect(group.dockItems().map((i) => i.checked)).toEqual([false, false]);
    scope.dispose();
  });

  it('streams pure-DOM items with multi-attr coalescing, container swaps, URL recomputation, re-entrant replay, and clean idle teardown via createDomItemStream', async () => {
    const env = createDomEnvironment({ doc: document });
    try {
      const watchSpy = vi.spyOn(env, 'watch');
      const urlSpy = vi.spyOn(env, 'onUrlChange');

      interface CommentItem extends FilterableItem {
        readonly faded: boolean;
        readonly score: string;
      }

      let wrapper = document.createElement('section');
      const row = document.createElement('div');
      row.className = 'demo-comment';
      row.dataset.id = '101';
      row.dataset.faded = '0';
      row.dataset.score = '5';
      wrapper.append(row);
      document.body.append(wrapper);

      let parseCalls = 0;
      let skipParse = false;
      const stream = createDomItemStream<CommentItem>({
        logName: 'demo-comments',
        env,
        target: '.demo-comment',
        watchAttrs: ['data-faded', 'data-score'],
        recomputeOnUrlChange: true,
        parse: (el) => {
          parseCalls++;
          if (skipParse) {
            return null;
          }
          return {
            element: el.parentElement instanceof HTMLElement ? el.parentElement : el,
            id: el.dataset.id ?? null,
            permalink: location.pathname === `/item/${el.dataset.id}`,
            faded: el.dataset.faded === '1',
            score: el.dataset.score ?? '0',
          };
        },
      });

      // Lazy start: no watchers until first subscriber.
      expect(watchSpy).not.toHaveBeenCalled();

      const added: CommentItem[] = [];
      const updated: CommentItem[] = [];
      const removed: CommentItem[] = [];
      let resets = 0;

      const stopAdd = stream.onAdd((item) => added.push(item));
      const stopUpdate = stream.onUpdate?.((item) => updated.push(item));
      const stopRemove = stream.onRemove((item) => removed.push(item));
      const stopReset = stream.onReset?.(() => {
        resets++;
      });

      expect(watchSpy).toHaveBeenCalledTimes(1);
      expect(urlSpy).toHaveBeenCalledTimes(1);
      expect(added.length).toBe(1);
      expect(added[0]!.faded).toBe(false);

      // Late onAdd subscriber receives exact single replay of currently tracked items.
      const lateAdded: CommentItem[] = [];
      const stopLate = stream.onAdd((item) => lateAdded.push(item));
      expect(lateAdded.length).toBe(1);
      stopLate();

      // Mutating two watched attributes in the same tick coalesces into one parse + one update.
      parseCalls = 0;
      row.dataset.faded = '1';
      row.dataset.score = '10';
      await vi.waitFor(() => expect(updated.length).toBe(1));
      expect(parseCalls).toBe(1);
      expect(updated[0]!.faded).toBe(true);
      expect(updated[0]!.score).toBe('10');

      // URL change triggered by an UNRELATED DOM mutation recomputes permalink without touching row attrs.
      history.pushState({}, '', '/item/101');
      const unrelated = document.createElement('div');
      document.body.append(unrelated);
      await vi.waitFor(() => expect(resets).toBeGreaterThanOrEqual(1));
      expect(updated.some((item) => item.permalink === true)).toBe(true);

      // Hide-container swap via reparse() emits onRemove(old) followed by onAdd(new).
      const nextWrapper = document.createElement('article');
      document.body.append(nextWrapper);
      nextWrapper.append(row);
      wrapper.remove();
      wrapper = nextWrapper;
      const prevAddedLen = added.length;
      const prevRemovedLen = removed.length;
      stream.reparse();
      expect(removed.length).toBe(prevRemovedLen + 1);
      expect(added.length).toBe(prevAddedLen + 1);
      expect(added.at(-1)!.element).toBe(nextWrapper);

      // parse() returning null evicts tracked item via reparse().
      skipParse = true;
      stream.reparse();
      expect(removed.length).toBe(prevRemovedLen + 2);
      skipParse = false;

      // Unsubscribing every listener tears down cleanly; re-subscribing starts fresh.
      stopAdd();
      stopUpdate?.();
      stopRemove();
      stopReset?.();

      const addedAgain: CommentItem[] = [];
      const stopAgain = stream.onAdd((item) => addedAgain.push(item));
      expect(watchSpy).toHaveBeenCalledTimes(2);
      expect(addedAgain.length).toBe(1);
      stopAgain();
    } finally {
      env.dispose();
    }
  });

  it('re-evaluates route predicates on reset in filterItemSource and gates conceal/activeScope via isActive', () => {
    let onTargetRoute = false;
    const itemA = document.createElement('div');
    const itemB = document.createElement('div');
    document.body.append(itemA, itemB);

    const addListeners = new Set<
      (item: { element: HTMLElement; id: string; isReply: boolean }) => void
    >();
    const removeListeners = new Set<
      (item: { element: HTMLElement; id: string; isReply: boolean }) => void
    >();
    const resetListeners = new Set<() => void>();
    const items = [
      { element: itemA, id: 'a', isReply: true },
      { element: itemB, id: 'b', isReply: false },
    ];
    const baseSource = {
      onAdd(fn: (item: { element: HTMLElement; id: string; isReply: boolean }) => void) {
        addListeners.add(fn);
        for (const item of items) {
          fn(item);
        }
        return () => addListeners.delete(fn);
      },
      onRemove(fn: (item: { element: HTMLElement; id: string; isReply: boolean }) => void) {
        removeListeners.add(fn);
        return () => removeListeners.delete(fn);
      },
      onReset(fn: () => void) {
        resetListeners.add(fn);
        return () => resetListeners.delete(fn);
      },
    };

    const filtered = filterItemSource(baseSource, (item) => onTargetRoute && item.isReply);
    const events: string[] = [];
    const stopAdd = filtered.onAdd((item) => events.push(`add:${item.id}`));
    const stopRemove = filtered.onRemove((item) => events.push(`remove:${item.id}`));
    const stopReset = filtered.onReset!(() => events.push('reset'));

    expect(events).toEqual([]);

    // Flipping route predicate true and emitting reset promotes connected matching items AFTER reset.
    onTargetRoute = true;
    for (const fn of resetListeners) {
      fn();
    }
    expect(events).toEqual(['reset', 'add:a']);

    // Flipping route predicate false and emitting reset evicts items BEFORE reset.
    events.length = 0;
    onTargetRoute = false;
    for (const fn of resetListeners) {
      fn();
    }
    expect(events).toEqual(['remove:a', 'reset']);

    stopAdd();
    stopRemove();
    stopReset();

    // Verify `isActive` tears down `conceal` and hidden state cleanly when false.
    const scope = new Scope();
    const store = inMemoryStore();
    const data = new SavedData(store, 'test');
    let routeActive = false;
    const controller = createItemFilterController({
      source: baseSource,
      data,
      scope,
      badge: () => undefined,
      itemNoun: 'item',
      useCustomFilters: false,
      hasBuiltInRules: () => true,
      isActive: () => routeActive,
      shouldBuiltInHide: (item) => (item.isReply ? 'keyword' : null),
      conceal: {
        doc: document,
        activeAttr: 'data-test-filtering',
        checkedAttr: 'data-test-checked',
        styleId: 'test_is_active_conceal',
        itemSelector: 'div',
      },
    });

    controller.sync();
    expect(document.documentElement.hasAttribute('data-test-filtering')).toBe(false);
    expect(itemA.hasAttribute(HIDDEN_ATTR)).toBe(false);

    routeActive = true;
    controller.sync();
    expect(document.documentElement.hasAttribute('data-test-filtering')).toBe(true);
    expect(itemA.getAttribute(HIDDEN_ATTR)).toBe('none');

    routeActive = false;
    controller.sync();
    expect(document.documentElement.hasAttribute('data-test-filtering')).toBe(false);
    expect(itemA.hasAttribute(HIDDEN_ATTR)).toBe(false);

    scope.dispose();
    data.dispose();
  });
});
