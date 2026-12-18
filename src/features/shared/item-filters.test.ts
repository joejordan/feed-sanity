import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FilterableItem } from './item-filters';
import { getContentShieldTracker } from '../../core/content-signals';
import { createDomEnvironment } from '../../core/dom-env';
import { createLazyFields } from '../../core/filter-engine';
import {
  CUSTOM_FILTERS_KEY,
  newAction,
  newCondition,
  newFilter,
  savedFilters,
} from '../../core/filter-types';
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
import { createFakeItemSource } from './testing';

interface FakeItem extends FilterableItem {
  readonly kind: 'post' | 'reply';
  readonly text: string;
  readonly isAd?: boolean;
}

const createFakeSource = () => createFakeItemSource<FakeItem>();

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

    const base = createFakeItemSource([
      { element: itemA, id: 'a', isReply: true },
      { element: itemB, id: 'b', isReply: false },
    ]);

    const filtered = filterItemSource(base.source, (item) => onTargetRoute && item.isReply);
    const events: string[] = [];
    const stopAdd = filtered.onAdd((item) => events.push(`add:${item.id}`));
    const stopRemove = filtered.onRemove((item) => events.push(`remove:${item.id}`));
    const stopReset = filtered.onReset!(() => events.push('reset'));

    expect(events).toEqual([]);

    // Flipping route predicate true and emitting reset promotes connected matching items AFTER reset.
    onTargetRoute = true;
    base.emitReset();
    expect(events).toEqual(['reset', 'add:a']);

    // Flipping route predicate false and emitting reset evicts items BEFORE reset.
    events.length = 0;
    onTargetRoute = false;
    base.emitReset();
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
      source: base.source,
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

  it('runawayGuard auto-pauses consecutive hidden bursts without user scroll, resets on visible items or scroll intent, and clears on resume', () => {
    interface GuardItem {
      readonly element: HTMLElement;
      readonly id: string;
      readonly hide: boolean;
    }
    const base = createFakeItemSource<GuardItem>();
    const scope = new Scope();
    const store = inMemoryStore();
    const data = new SavedData(store, 'test');

    const controller = createItemFilterController<GuardItem, 'keyword' | null>({
      source: base.source,
      data,
      scope,
      badge: () => undefined,
      itemNoun: 'post',
      useCustomFilters: false,
      hasBuiltInRules: () => true,
      shouldBuiltInHide: (item) => (item.hide ? 'keyword' : null),
      runawayGuard: {
        maxBurstHidden: 5,
        minVisibleItems: 2,
        windowMs: 8000,
        doc: document,
      },
    });
    controller.sync();

    const makeItem = (id: string, hide: boolean): GuardItem => {
      const el = document.createElement('article');
      document.body.append(el);
      return { element: el, id, hide };
    };

    try {
      // 1. 4 hidden + 2 visible resets the burst (feed is populating normally).
      const batch1 = [
        makeItem('a1', true),
        makeItem('a2', true),
        makeItem('a3', true),
        makeItem('a4', true),
        makeItem('a5', false),
        makeItem('a6', false),
      ];
      for (const item of batch1) {
        base.emitAdd(item);
      }
      expect(controller.isPaused()).toBe(false);
      expect(controller.isGuardTripped()).toBe(false);

      // 2. 4 hidden -> user wheels -> 4 more hidden does NOT trip (user is actively scrolling).
      for (let i = 1; i <= 4; i++) {
        base.emitAdd(makeItem(`b${i}`, true));
      }
      globalThis.dispatchEvent(new Event('wheel'));
      for (let i = 5; i <= 8; i++) {
        base.emitAdd(makeItem(`b${i}`, true));
      }
      expect(controller.isPaused()).toBe(false);
      expect(controller.isGuardTripped()).toBe(false);

      // 3. One more newly hidden item completes the burst of 5 (`b5..b8` + `c-trip`) and trips immediately.
      const lastHidden = makeItem('c-trip', true);
      base.emitAdd(lastHidden);
      expect(controller.isPaused()).toBe(true);
      expect(controller.isGuardTripped()).toBe(true);
      // Auto-pause immediately reveals all hidden items so virtualized lists restore height.
      expect(lastHidden.element.hasAttribute(HIDDEN_ATTR)).toBe(false);

      // 4. Resuming clears `isGuardTripped` and restores filtering; manual pause does NOT set `isGuardTripped`.
      controller.setPaused(false);
      expect(controller.isPaused()).toBe(false);
      expect(controller.isGuardTripped()).toBe(false);

      controller.setPaused(true);
      expect(controller.isPaused()).toBe(true);
      expect(controller.isGuardTripped()).toBe(false);
      controller.setPaused(false);

      // 5. Same-ID re-evaluation (6 updates > maxBurstHidden=5) never double-counts, while recycling
      //    the same DOM node to 5 distinct hidden IDs trips strictly on the 5th unique ID.
      const recycledEl = document.createElement('article');
      document.body.append(recycledEl);
      base.emitAdd({ element: recycledEl, id: 'r1', hide: true });
      for (let repeat = 0; repeat < 6; repeat++) {
        base.emitUpdate({ element: recycledEl, id: 'r1', hide: true });
      }
      expect(controller.isPaused()).toBe(false);
      for (let i = 2; i <= 4; i++) {
        base.emitUpdate({ element: recycledEl, id: `r${i}`, hide: true });
      }
      expect(controller.isPaused()).toBe(false);
      base.emitUpdate({ element: recycledEl, id: 'r5', hide: true });
      expect(controller.isPaused()).toBe(true);
      expect(controller.isGuardTripped()).toBe(true);
    } finally {
      scope.dispose();
      data.dispose();
      document.body.replaceChildren();
    }
  });

  it('runawayGuard preserves ad blocking while auto-pausing organic filters and never trips on ads', async () => {
    interface MixedItem {
      readonly element: HTMLElement;
      readonly id: string;
      readonly reason: 'ad' | 'media-only' | null;
      readonly text: string;
    }
    const base = createFakeItemSource<MixedItem>();
    const scope = new Scope();
    const store = inMemoryStore({
      [`v2/test/${CUSTOM_FILTERS_KEY}`]: [
        newFilter({
          name: 'Hide promo text',
          conditions: [{ ...newCondition('text'), values: ['spam-custom'] }],
          actions: [newAction('hide')],
        }),
      ],
    });
    const data = new SavedData(store, 'v2/test');
    const badges: number[] = [];
    const seenAdsOnly: Array<{ id: string; adsOnly: boolean | undefined }> = [];

    const controller = createItemFilterController<MixedItem, 'ad' | 'media-only' | null>({
      source: base.source,
      data,
      scope,
      badge: (n) => badges.push(n),
      itemNoun: 'post',
      hasBuiltInRules: () => true,
      shouldBuiltInHide: (item, adsOnly) => {
        seenAdsOnly.push({ id: item.id, adsOnly });
        return item.reason;
      },
      fallbackFields: (item) => createLazyFields({ text: () => item.text }),
      shieldScope: {
        scopeId: 'posts',
        isShieldReason: (reason) => reason === 'media-only',
      },
      runawayGuard: {
        maxBurstHidden: 4,
        minVisibleItems: 2,
        windowMs: 8000,
        doc: document,
      },
    });
    controller.sync();
    await savedFilters(data).ready;

    const makeItem = (
      id: string,
      reason: 'ad' | 'media-only' | null,
      text = 'hello',
    ): MixedItem => {
      const el = document.createElement('article');
      document.body.append(el);
      return { element: el, id, reason, text };
    };

    try {
      // 1. Streaming > maxBurstHidden ads alone never trips the runaway guard.
      const existingAd = makeItem('ad-0', 'ad');
      base.emitAdd(existingAd);
      for (let i = 1; i <= 5; i++) {
        base.emitAdd(makeItem(`ad-${i}`, 'ad'));
      }
      expect(controller.isPaused()).toBe(false);
      expect(controller.isGuardTripped()).toBe(false);
      expect(existingAd.element.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(seenAdsOnly.every((entry) => entry.adsOnly === false)).toBe(true);

      // 2. Streaming 4 consecutive non-ad hidden items (3 shields + 1 custom rule) trips the guard.
      const shieldItems = [
        makeItem('org-1', 'media-only'),
        makeItem('org-2', 'media-only'),
        makeItem('org-3', 'media-only'),
      ];
      for (const item of shieldItems) {
        base.emitAdd(item);
      }
      seenAdsOnly.length = 0;
      const customItem = makeItem('org-4', null, 'spam-custom post');
      base.emitAdd(customItem);

      expect(controller.isPaused()).toBe(true);
      expect(controller.isGuardTripped()).toBe(true);
      // Guard trip re-evaluated mounted items with `adsOnly === true`.
      expect(seenAdsOnly.some((entry) => entry.id === 'ad-0' && entry.adsOnly === true)).toBe(true);
      // Organic & custom-filtered items immediately un-hide to restore feed height.
      for (const item of shieldItems) {
        expect(item.element.hasAttribute(HIDDEN_ATTR)).toBe(false);
      }
      expect(customItem.element.hasAttribute(HIDDEN_ATTR)).toBe(false);
      // Existing ads stay hidden while guard-paused!
      expect(existingAd.element.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(controller.ledger.shieldCount).toBe(0);
      expect(controller.ledger.totalCount).toBe(6);
      expect(badges.at(-1)).toBe(6);

      // 3. Newly arriving ads stay hidden during guard-pause while new organic matches stay visible.
      seenAdsOnly.length = 0;
      const lateAd = makeItem('ad-late', 'ad');
      const lateShield = makeItem('org-late-shield', 'media-only');
      const lateCustom = makeItem('org-late-custom', null, 'spam-custom late');
      base.emitAdd(lateAd);
      base.emitAdd(lateShield);
      base.emitAdd(lateCustom);
      expect(lateAd.element.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(lateShield.element.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(lateCustom.element.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(seenAdsOnly.every((entry) => entry.adsOnly === true)).toBe(true);

      // 4. Resuming restores organic + custom filtering; manual pause reveals ads too.
      seenAdsOnly.length = 0;
      controller.setPaused(false);
      expect(controller.isGuardTripped()).toBe(false);
      expect(seenAdsOnly.every((entry) => entry.adsOnly === false)).toBe(true);
      expect(lateShield.element.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(lateCustom.element.hasAttribute(HIDDEN_ATTR)).toBe(true);
      expect(lateAd.element.hasAttribute(HIDDEN_ATTR)).toBe(true);

      controller.setPaused(true);
      expect(controller.isPaused()).toBe(true);
      expect(controller.isGuardTripped()).toBe(false);
      expect(lateAd.element.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(badges.at(-1)).toBe(0);
    } finally {
      scope.dispose();
      data.dispose();
    }
  });

  it('runawayGuard disposes activeScope and conceal when only custom rules exist, then remounts on resume', async () => {
    interface CustomItem {
      readonly element: HTMLElement;
      readonly id: string;
      readonly text: string;
    }
    const base = createFakeItemSource<CustomItem>();
    const scope = new Scope();
    const store = inMemoryStore({
      [`v2/custom-only/${CUSTOM_FILTERS_KEY}`]: [
        newFilter({
          name: 'Hide spam',
          conditions: [{ ...newCondition('text'), values: ['burst-spam'] }],
          actions: [newAction('hide')],
        }),
      ],
    });
    const data = new SavedData(store, 'v2/custom-only');
    const badges: number[] = [];

    const controller = createItemFilterController<CustomItem, null>({
      source: base.source,
      data,
      scope,
      badge: (n) => badges.push(n),
      itemNoun: 'post',
      hasBuiltInRules: () => false,
      shouldBuiltInHide: () => null,
      fallbackFields: (item) => createLazyFields({ text: () => item.text }),
      conceal: {
        doc: document,
        activeAttr: 'data-fs-custom-filtering',
        checkedAttr: 'data-fs-custom-checked',
        styleId: 'fs_custom_conceal_style',
        itemSelector: 'article',
      },
      runawayGuard: {
        maxBurstHidden: 3,
        minVisibleItems: 2,
        windowMs: 8000,
        doc: document,
      },
    });
    controller.sync();
    await savedFilters(data).ready;

    const makeItem = (id: string): CustomItem => {
      const el = document.createElement('article');
      document.body.append(el);
      return { element: el, id, text: 'burst-spam' };
    };

    try {
      expect(document.documentElement.hasAttribute('data-fs-custom-filtering')).toBe(true);
      expect(document.querySelector('#fs_custom_conceal_style')).not.toBeNull();

      const items = [makeItem('c1'), makeItem('c2'), makeItem('c3')];
      for (const item of items) {
        base.emitAdd(item);
      }

      // Guard tripped with no built-in rules: activeScope + conceal tear down cleanly.
      expect(controller.isPaused()).toBe(true);
      expect(controller.isGuardTripped()).toBe(true);
      expect(document.documentElement.hasAttribute('data-fs-custom-filtering')).toBe(false);
      expect(document.querySelector('#fs_custom_conceal_style')).toBeNull();
      for (const item of items) {
        expect(item.element.hasAttribute(HIDDEN_ATTR)).toBe(false);
      }
      expect(controller.ledger.totalCount).toBe(0);
      expect(badges.at(-1)).toBe(0);

      // Late items while guard-paused are ignored (activeScope unsubscribed).
      const late = makeItem('c4');
      base.emitAdd(late);
      expect(late.element.hasAttribute(HIDDEN_ATTR)).toBe(false);

      // Resuming remounts activeScope + conceal and hides incoming custom matches again.
      controller.setPaused(false);
      expect(controller.isPaused()).toBe(false);
      expect(controller.isGuardTripped()).toBe(false);
      expect(document.documentElement.hasAttribute('data-fs-custom-filtering')).toBe(true);
      const afterResume = makeItem('c5');
      base.emitAdd(afterResume);
      expect(afterResume.element.hasAttribute(HIDDEN_ATTR)).toBe(true);
    } finally {
      scope.dispose();
      data.dispose();
    }
  });
});
