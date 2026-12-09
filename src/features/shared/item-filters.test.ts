import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FilterableItem, ItemFilterSource } from './item-filters';
import { createLazyFields } from '../../core/filter-engine';
import { CUSTOM_FILTERS_KEY, newCondition, newFilter } from '../../core/filter-types';
import { Options } from '../../core/options';
import { SavedData } from '../../core/saved';
import { Scope } from '../../core/scope';
import { startSite } from '../../core/site';
import { HIDDEN_ATTR } from '../../core/surface';
import { inMemoryStore } from '../../core/testing';
import { instagramSite } from '../../sites/instagram';
import { readInstagramContentSignals } from '../../sites/instagram/feed';
import { xSite } from '../../sites/x';
import {
  bindContentShieldScope,
  buildContentShieldOptionSpecs,
  contentShieldKeys,
} from './content-shields';
import { createItemFilterController, filterItemSource } from './item-filters';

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
});
