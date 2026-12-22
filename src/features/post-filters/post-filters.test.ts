import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { Filter } from '../../core/filter-types';
import type { FacebookPage, PageServices, PageWorld } from '../../facebook/feature';
import type { Post } from '../../facebook/posts';
import { FeatureRunner } from '../../core/app';
import { BridgeError } from '../../core/bridge';
import { getContentShieldTracker } from '../../core/content-signals';
import { getFilterHitTracker } from '../../core/filter-hits';
import { newFilter, savedFilters } from '../../core/filter-types';
import { Options } from '../../core/options';
import { pageWatcher } from '../../core/page-watcher';
import { SavedData } from '../../core/saved';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import { bindPage } from '../../facebook/feature';
import { savedReadHistory } from '../../facebook/read-history';
import {
  FEED_FILTERING,
  MARK,
  MESSENGER_DOCK_OBSTACLE_SELECTOR,
  POST_CHECKED,
  RAIL_CHECKED,
  RAIL_FILTERING,
} from '../../facebook/selectors';
import { FakePosts, fakeLocate, makePost, postHeader, testBridge } from '../../facebook/testing';
import { Videos } from '../../facebook/videos';
import { extensionStore } from '../../platform/extension-store';
import { BUILT_IN_IDS, BUILT_IN_NOTES } from './built-ins';
import { FB_POST_SHIELD_KEYS } from './content-shields';
import postFilters from './index';
import { FILTER_NOTE_CLASS, FILTERED_ATTR, isFilterHidden, isPagePost } from './markers';
import { NOTE_HIDE, NOTE_SHOW } from './notes';
import { STYLE_ID } from './styles';

/** A page-world bridge whose questions `ask` answers, for the ad paths. */
function askingBridge(ask: PageWorld['ask']): PageWorld {
  return {
    ask,
    status: () => ({
      state: 'connected',
      problem: null,
      readers: [],
      toggles: [],
      actions: [],
      mounts: [],
    }),
    onStatus: () => () => undefined,
    set: () => Promise.resolve(null),
    run: () => Promise.resolve(null),
    mount: () => Promise.resolve(null),
  };
}

const note = (post: Post): HTMLButtonElement | null =>
  post.element.querySelector<HTMLButtonElement>(`:scope > .${FILTER_NOTE_CLASS}`);
const filtered = (post: Post): string | null => post.element.getAttribute(FILTERED_ATTR);
const silentlyHidden = (post: Post): boolean =>
  post.element.getAttribute(HIDDEN_ATTR) === 'none' && note(post) === null;

const keepFilter = (overrides: Partial<Filter>): Filter =>
  newFilter({ name: 'Test', conditions: [], actions: [], ...overrides });

describe('post_filters', () => {
  let options: Options;
  let data: SavedData;
  let posts: FakePosts;
  let runner: FeatureRunner<FacebookPage> | undefined;

  beforeEach(() => {
    fakeBrowser.reset();
    history.replaceState({}, '', '/');
    document.head.replaceChildren();
    document.body.replaceChildren();
    options = new Options(extensionStore, 'u/options');
    data = new SavedData(extensionStore, 'u');
    posts = new FakePosts();
  });

  afterEach(() => {
    runner?.stop();
    runner = undefined;
    options.dispose();
    data.dispose();
    document.documentElement.removeAttribute(FEED_FILTERING);
    document.documentElement.removeAttribute(RAIL_FILTERING);
    document.head.replaceChildren();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  const start = async (
    saved: Record<string, boolean | number | string> = {},
    bridge: PageWorld = testBridge(),
  ): Promise<FeatureRunner<FacebookPage>> => {
    await fakeBrowser.storage.local.set({ 'u/options': saved });
    const page: PageServices = {
      locate: fakeLocate,
      posts: posts.services,
      videos: new Videos(fakeLocate),
      bridge,
      watch: (selector, handlers, watchOptions) =>
        pageWatcher.watch(selector, handlers, watchOptions),
    };
    runner = new FeatureRunner([postFilters], options, bindPage(page), data);
    expect(await runner.start()).toEqual([]);
    await savedFilters(data).ready;
    return runner;
  };

  const setFilters = (filters: Filter[]): Promise<void> => savedFilters(data).set(filters);

  describe('keywords', () => {
    it('hides a post that mentions a keyword behind a note that shows and hides it', async () => {
      await start({ hidden_keywords: 'cats\n\n  dogs  ' });
      const kept = posts.add(makePost('<p>Nothing to see</p>'));
      const post = posts.add(makePost('<p>I love Dogs so much</p>'));

      expect(filtered(kept)).toBeNull();
      expect(filtered(post)).toBe('hidden');
      expect(isFilterHidden(post.element)).toBe(true);
      const button = note(post);
      expect(button?.textContent).toBe(`Hidden: mentions “Dogs”${NOTE_SHOW}`);
      expect(button?.getAttribute('aria-expanded')).toBe('false');
      expect(button?.hasAttribute(OWN_ATTR)).toBe(true);
      expect(post.element.firstChild).toBe(button);

      button?.click();
      expect(filtered(post)).toBe('shown');
      expect(isFilterHidden(post.element)).toBe(true);
      expect(button?.getAttribute('aria-expanded')).toBe('true');
      expect(button?.textContent).toContain(NOTE_HIDE);

      button?.click();
      expect(filtered(post)).toBe('hidden');
      expect(button?.textContent).toContain(NOTE_SHOW);
    });

    it('names no word when show-match is off', async () => {
      await start({ hidden_keywords: 'cats', hidden_keywords_show_match: false });
      const post = posts.add(makePost('<p>cats</p>'));
      expect(note(post)?.textContent).toBe(`${BUILT_IN_NOTES.keyword}${NOTE_SHOW}`);
    });

    it('honours whole words, case and captions', async () => {
      await start({
        hidden_keywords: 'Cat',
        hidden_keywords_partial: false,
        hidden_keywords_match_case: true,
        hidden_keywords_in_captions: false,
      });
      const longer = posts.add(makePost('<p>Category news</p>'));
      const lower = posts.add(makePost('<p>my cat</p>'));
      const exact = posts.add(makePost('<p>my Cat!</p>'));
      const caption = posts.add(makePost('<p>photo</p><img alt="A Cat sleeping">'));
      expect([longer, lower, exact, caption].map(filtered)).toEqual([null, null, 'hidden', null]);

      await options.set('hidden_keywords_in_captions', true);
      expect(filtered(caption)).toBe('hidden');
    });

    it('treats punctuation literally', async () => {
      await start({ hidden_keywords: 'c++ (beta)' });
      const plain = posts.add(makePost('<p>c beta</p>'));
      const literal = posts.add(makePost('<p>Learning c++ (beta) today</p>'));
      expect(filtered(plain)).toBeNull();
      expect(filtered(literal)).toBe('hidden');
    });
  });

  it('hides suggested posts but never the post the page is about', async () => {
    await start();
    const suggested = posts.add(makePost(`${postHeader('Some Page', 'Follow')}<p>Hello</p>`));
    const friend = posts.add(makePost(`${postHeader('A Friend')}<p>Hello</p>`));
    const permalink = posts.add(
      makePost(`${postHeader('Some Page', 'Follow')}<p>Hello</p>`, { permalink: true }),
    );
    expect(note(suggested)?.textContent).toBe(`${BUILT_IN_NOTES.suggested}${NOTE_SHOW}`);
    expect(filtered(friend)).toBeNull();
    expect(filtered(permalink)).toBeNull();

    await options.set('hide_suggested_posts', false);
    expect(filtered(suggested)).toBeNull();
    expect(note(suggested)).toBeNull();
  });

  describe('notes', () => {
    it('hides without a trace when notes are off, and hides a revealed post again', async () => {
      await start({ hidden_keywords: 'cats' });
      const post = posts.add(makePost('<p>cats</p>'));
      note(post)?.click();
      expect(filtered(post)).toBe('shown');

      await options.set('post_filters_notes', false);
      expect(note(post)).toBeNull();
      expect(filtered(post)).toBe('hidden');
      expect(silentlyHidden(post)).toBe(true);

      await options.set('post_filters_notes', true);
      expect(filtered(post)).toBe('hidden');
      expect(post.element.hasAttribute(HIDDEN_ATTR)).toBe(false);
    });

    it('gives a filter that forces a note one even with notes off', async () => {
      await start({ post_filters_notes: false });
      await setFilters([
        keepFilter({
          conditions: [{ kind: 'text', part: 'text', test: 'contains', values: ['spoiler'] }],
          actions: [{ kind: 'hide', note: true, noteText: 'Spoiler: {match}' }],
        }),
      ]);
      const post = posts.add(makePost('<p>big SPOILER here</p>'));
      expect(note(post)?.textContent).toBe(`Spoiler: SPOILER${NOTE_SHOW}`);
    });

    it('puts the note back when Facebook refills the post, and reuses it', async () => {
      await start({ hidden_keywords: 'cats' });
      const post = posts.add(makePost('<p>cats</p>'));
      const first = note(post);
      first?.click();
      post.element.replaceChildren();
      const refill = document.createElement('p');
      refill.textContent = 'cats again';
      post.element.append(refill);
      posts.update(post);
      expect(note(post)).toBe(first);
      expect(post.element.firstChild).toBe(first);
      expect(filtered(post)).toBe('shown');
    });

    it('gives the page post a note that starts revealed, even with notes off', async () => {
      await start({ hidden_keywords: 'cats', post_filters_notes: false });
      const permalink = posts.add(makePost('<p>cats</p>', { permalink: true }));
      const popup = makePost('<p>cats</p>');
      popup.element.setAttribute(MARK.popupPost, '');
      posts.add(popup);
      for (const post of [permalink, popup]) {
        expect(isPagePost(post)).toBe(true);
        expect(filtered(post)).toBe('shown');
        expect(note(post)?.getAttribute('aria-expanded')).toBe('true');
      }
      note(popup)?.click();
      expect(filtered(popup)).toBe('hidden');
    });

    it('leaves an empty post alone until it is filled', async () => {
      await start({ hidden_keywords: 'cats' });
      const post = posts.add(makePost('<img src="x.png">'));
      expect(filtered(post)).toBeNull();
      expect(post.element.hasAttribute(POST_CHECKED)).toBe(false);
      const text = document.createElement('p');
      text.textContent = 'cats';
      post.element.append(text);
      posts.update(post);
      expect(filtered(post)).toBe('hidden');
    });
  });

  describe('scope', () => {
    it('filters profiles and groups only when asked to', async () => {
      history.replaceState({}, '', '/someone');
      await start({ hidden_keywords: 'cats' });
      const onProfile = posts.add(makePost('<p>cats</p>'));
      history.replaceState({}, '', '/groups/123/');
      const inGroup = posts.add(makePost('<p>cats</p>'));
      expect(filtered(onProfile)).toBeNull();
      expect(filtered(inGroup)).toBeNull();
      expect(onProfile.element.hasAttribute(POST_CHECKED)).toBe(true);

      await options.set('post_filters_on_profiles', true);
      expect(filtered(onProfile)).toBe('hidden');
      expect(filtered(inGroup)).toBeNull();

      await options.set('post_filters_in_groups', true);
      expect(filtered(inGroup)).toBe('hidden');
    });

    it('keeps the page type a post was first seen on', async () => {
      await start({ hidden_keywords: 'cats' });
      const post = posts.add(makePost('<p>cats</p>'));
      history.replaceState({}, '', '/someone');
      posts.update(post);
      expect(filtered(post)).toBe('hidden');
    });
  });

  describe('live changes', () => {
    it('filters again when an option, a saved filter or the master switch changes', async () => {
      await start();
      const post = posts.add(makePost('<p>Rainy weather today</p>'));
      expect(filtered(post)).toBeNull();

      await options.set('hidden_keywords', 'weather');
      expect(filtered(post)).toBe('hidden');
      await options.set('hidden_keywords', '');
      expect(filtered(post)).toBeNull();

      const filter = keepFilter({
        name: 'Rain',
        conditions: [{ kind: 'text', part: 'text', test: 'contains', values: ['rain'] }],
        actions: [{ kind: 'hide' }],
      });
      await setFilters([filter]);
      expect(note(post)?.textContent).toBe(`Post hidden by your “Rain” filter${NOTE_SHOW}`);

      await setFilters([{ ...filter, enabled: false }]);
      expect(filtered(post)).toBeNull();
      await setFilters([filter]);
      await options.set('post_filters', false);
      expect(filtered(post)).toBeNull();
      expect(document.querySelector(`#${STYLE_ID}`)).toBeNull();
    });

    it('lets a keep filter after a hiding one win', async () => {
      await start();
      await setFilters([
        keepFilter({
          conditions: [{ kind: 'text', part: 'text', test: 'contains', values: ['news'] }],
          actions: [{ kind: 'hide' }],
        }),
        keepFilter({
          conditions: [{ kind: 'text', part: 'text', test: 'contains', values: ['good'] }],
          actions: [{ kind: 'keep' }],
        }),
      ]);
      const bad = posts.add(makePost('<p>bad news</p>'));
      const good = posts.add(makePost('<p>good news</p>'));
      expect(filtered(bad)).toBe('hidden');
      expect(filtered(good)).toBeNull();
    });
  });

  it('undoes everything when it stops', async () => {
    await start({ hidden_keywords: 'cats' });
    await setFilters([
      keepFilter({
        conditions: [{ kind: 'text', part: 'text', test: 'contains', values: ['dogs'] }],
        actions: [
          { kind: 'add_class', className: 'marked' },
          { kind: 'style', css: 'color: red !important' },
        ],
      }),
    ]);
    const cats = posts.add(makePost('<p>cats</p>'));
    const dogs = posts.add(makePost('<p>dogs</p>'));
    expect(dogs.element.classList.contains('marked')).toBe(true);
    expect(document.querySelector(`#${STYLE_ID}`)).not.toBeNull();
    expect(document.documentElement.hasAttribute(FEED_FILTERING)).toBe(true);

    runner?.stop();
    expect(filtered(cats)).toBeNull();
    expect(note(cats)).toBeNull();
    expect(cats.element.hasAttribute(POST_CHECKED)).toBe(false);
    expect(dogs.element.classList.contains('marked')).toBe(false);
    expect(dogs.element.style.getPropertyValue('color')).toBe('');
    expect(document.querySelector(`#${STYLE_ID}`)).toBeNull();
    expect(document.documentElement.hasAttribute(FEED_FILTERING)).toBe(false);
  });

  it('counts the hidden posts on the badge, revealed ones included', async () => {
    const started = await start({ hidden_keywords: 'cats' });
    const one = posts.add(makePost('<p>cats</p>'));
    const two = posts.add(makePost('<p>more cats</p>'));
    posts.add(makePost('<p>dogs</p>'));
    expect(started.badge().count).toBe(2);
    note(one)?.click();
    expect(started.badge().count).toBe(2);
    posts.remove(two);
    expect(started.badge().count).toBe(1);
    posts.remove(one);
    posts.reset();
    expect(started.badge().count).toBe(0);
    posts.add(makePost('<p>cats</p>'));
    await options.set('post_filters', false);
    expect(started.badge().count).toBe(0);
  });

  it('reports the filters each post matched to the hit tracker', async () => {
    await start();
    const filter = keepFilter({
      conditions: [{ kind: 'text', part: 'text', test: 'contains', values: ['cats'] }],
      actions: [{ kind: 'hide' }],
    });
    await setFilters([filter]);
    const tracker = getFilterHitTracker(data);
    const post = posts.add(makePost('<p>cats</p>'));
    posts.add(makePost('<p>cats too</p>'));
    expect(tracker.countFor(filter)).toBe(2);
    posts.remove(post);
    expect(tracker.countFor(filter)).toBe(1);
    await options.set('post_filters', false);
    expect(tracker.countFor(filter)).toBe(0);
  });

  it('preserves cumulative badge and filter hit counts across virtualized unmounts for identified posts until reset or reconfiguration', async () => {
    const started = await start();
    const filter = keepFilter({
      conditions: [{ kind: 'text', part: 'text', test: 'contains', values: ['cats'] }],
      actions: [{ kind: 'hide' }],
    });
    await setFilters([filter]);
    const tracker = getFilterHitTracker(data);

    const p1 = posts.add({ ...makePost('<p>cats one</p>'), id: 'fb-101' });
    const p2 = posts.add({ ...makePost('<p>cats two</p>'), id: 'fb-102' });
    expect(started.badge().count).toBe(2);
    expect(tracker.countFor(filter)).toBe(2);

    // Virtualized scroll unmounts p1: cumulative total stays at 2.
    posts.remove(p1);
    expect(started.badge().count).toBe(2);
    expect(tracker.countFor(filter)).toBe(2);

    // Remounting p1 with the same ID must not double-count.
    const p1Remount = posts.add({ ...makePost('<p>cats one</p>'), id: 'fb-101' });
    expect(started.badge().count).toBe(2);
    expect(tracker.countFor(filter)).toBe(2);

    // Updating filters clears stale off-screen counts and reflects mounted posts only.
    posts.remove(p2);
    const updatedFilter = keepFilter({
      conditions: [{ kind: 'text', part: 'text', test: 'contains', values: ['cats one'] }],
      actions: [{ kind: 'hide' }],
    });
    await setFilters([updatedFilter]);
    expect(started.badge().count).toBe(1);
    expect(tracker.countFor(updatedFilter)).toBe(1);

    // Navigating away to a non-feed page clears cumulative totals once feed posts unmount,
    // even if no new posts ever render (`Posts.onReset` never fires).
    history.pushState({}, '', '/messages');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    posts.remove(p1Remount);
    expect(started.badge().count).toBe(0);
    expect(tracker.countFor(updatedFilter)).toBe(0);

    // Re-add one identified post and clear via `posts.reset()` while `post_filters` stays active.
    const p3 = posts.add({ ...makePost('<p>cats one</p>'), id: 'fb-103' });
    expect(started.badge().count).toBe(1);
    expect(tracker.countFor(updatedFilter)).toBe(1);
    posts.remove(p3);
    posts.reset();
    expect(started.badge().count).toBe(0);
    expect(tracker.countFor(updatedFilter)).toBe(0);
  });

  describe('outcome parts', () => {
    it('adds classes and styles to the post or to matches inside it, and undoes them exactly', async () => {
      await start();
      const filter = keepFilter({
        conditions: [{ kind: 'text', part: 'text', test: 'contains', values: ['hello'] }],
        actions: [
          { kind: 'add_class', className: 'own existing' },
          { kind: 'add_class', className: 'inner', selector: 'p' },
          { kind: 'add_class', className: 'never', selector: 'p[' },
          { kind: 'style', css: 'opacity: 0.5', selector: 'p' },
        ],
      });
      await setFilters([filter]);
      const post = makePost('<p style="opacity: 0.9">hello</p><form><p>a comment</p></form>');
      post.element.classList.add('existing');
      posts.add(post);
      const [message, comment] = post.element.querySelectorAll('p');
      expect(post.element.className).toBe('existing own');
      expect(message?.classList.contains('inner')).toBe(true);
      expect(comment?.classList.contains('inner')).toBe(false);
      expect(message?.style.getPropertyValue('opacity')).toBe('0.5');

      await setFilters([]);
      expect(post.element.className).toBe('existing');
      expect(message?.className).toBe('');
      expect(message?.style.getPropertyValue('opacity')).toBe('0.9');
    });

    it('replaces text without compounding when the post is filtered again', async () => {
      await start();
      await setFilters([
        keepFilter({
          conditions: [{ kind: 'text', part: 'text', test: 'contains', values: ['cat'] }],
          actions: [{ kind: 'replace', find: 'cat', replaceWith: 'cat cat' }],
        }),
      ]);
      const post = posts.add(
        makePost('<div data-ad-rendering-role="story_message"><span>a cat</span></div>'),
      );
      expect(post.element.textContent).toBe('a cat cat');
      posts.update(post);
      await options.set('hidden_keywords', 'nothing');
      expect(post.element.textContent).toBe('a cat cat');
    });

    it('tests element conditions inside the post only, and never matches a bad selector', async () => {
      await start();
      await setFilters([
        keepFilter({
          conditions: [{ kind: 'element', selector: 'video' }],
          actions: [{ kind: 'hide', noteText: 'video' }],
        }),
        keepFilter({
          conditions: [{ kind: 'element', selector: 'a[', negate: true }],
          actions: [{ kind: 'hide', noteText: 'bad' }],
        }),
      ]);
      const own = posts.add(makePost('<p>clip</p><video></video>'));
      const inComment = posts.add(makePost('<p>text</p><form><video></video></form>'));
      expect(note(own)?.textContent).toBe(`video${NOTE_SHOW}`);
      expect(filtered(inComment)).toBeNull();
    });

    it('tests age conditions against the post time, and never matches without one', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-27T12:00:00Z'));
      await start();
      await setFilters([
        keepFilter({
          conditions: [{ kind: 'age', olderThan: true, amount: 2, unit: 'days' }],
          actions: [{ kind: 'hide' }],
        }),
      ]);
      const old = posts.add(makePost('<p>old</p><time datetime="2026-11-20T12:00:00Z"></time>'));
      const fresh = posts.add(makePost('<p>new</p><time datetime="2026-11-27T08:00:00Z"></time>'));
      const timeless = posts.add(makePost('<p>no time</p>'));
      expect([old, fresh, timeless].map(filtered)).toEqual(['hidden', null, null]);
    });

    it('marks posts with a valid ID read or unread', async () => {
      await start();
      const history = savedReadHistory(data);
      await history.ready;
      await history.set({ '2000002': 1 });
      await setFilters([
        keepFilter({
          conditions: [{ kind: 'text', part: 'text', test: 'contains', values: ['seen'] }],
          actions: [{ kind: 'set_read' }],
        }),
        keepFilter({
          conditions: [{ kind: 'text', part: 'text', test: 'contains', values: ['again'] }],
          actions: [{ kind: 'set_unread' }],
        }),
      ]);
      const seen = posts.track(makePost('<p>seen it</p>'));
      posts.announce(seen, '1000001');
      posts.add(makePost('<p>show again</p>'), '2000002');
      posts.add(makePost('<p>seen, no id</p>'), null);
      posts.add(makePost('<p>seen, bad id</p>'), 'none');
      await vi.waitFor(() => expect(Object.keys(history.get())).toEqual(['1000001']));
    });
  });

  describe('ads', () => {
    const SPONSORED_ANSWER = { sponsored: true };

    it('hides posts the page world says are ads, and checks them only once answered', async () => {
      const answers = new Map<Element, PromiseWithResolvers<unknown>>();
      const ask = vi.fn((element: Element) => {
        const answer = Promise.withResolvers<unknown>();
        answers.set(element, answer);
        return answer.promise;
      });
      await start({ hide_sponsored_posts: true }, askingBridge(ask as PageWorld['ask']));
      const ad = posts.add(makePost('<p>Buy now</p>'));
      const plain = posts.add(makePost('<p>Sponsored</p>'));
      expect(ask).toHaveBeenCalledTimes(2);
      expect(ad.element.hasAttribute(POST_CHECKED)).toBe(false);

      answers.get(ad.element)?.resolve(SPONSORED_ANSWER);
      answers.get(plain.element)?.resolve({ sponsored: false });
      await vi.waitFor(() => expect(filtered(ad)).toBe('hidden'));
      expect(note(ad)?.textContent).toBe(`${BUILT_IN_NOTES.sponsored}${NOTE_SHOW}`);
      expect(ad.element.hasAttribute(POST_CHECKED)).toBe(true);
      await vi.waitFor(() => expect(plain.element.hasAttribute(POST_CHECKED)).toBe(true));
      // The visible word "Sponsored" is never taken for an ad.
      expect(filtered(plain)).toBeNull();

      posts.update(ad);
      expect(ask).toHaveBeenCalledTimes(2);
    });

    it('asks again after a timeout, and gives up after another failure', async () => {
      const failures: BridgeError[] = [
        new BridgeError('timeout', 'slow'),
        new BridgeError('failed', 'broken'),
      ];
      const ask = vi.fn(() => Promise.reject(failures.shift() ?? new Error('asked too often')));
      await start({ hide_sponsored_posts: true }, askingBridge(ask as PageWorld['ask']));
      const post = posts.add(makePost('<p>maybe an ad</p>'));
      await vi.waitFor(() => expect(post.element.hasAttribute(POST_CHECKED)).toBe(true));
      posts.update(post);
      expect(ask).toHaveBeenCalledTimes(2);
      await vi.waitFor(() => expect(failures).toHaveLength(0));
      posts.update(post);
      expect(ask).toHaveBeenCalledTimes(2);
      expect(filtered(post)).toBeNull();
    });

    it('takes no post for an ad when the bridge is unavailable', async () => {
      await start({ hide_sponsored_posts: true }, testBridge());
      const post = posts.add(makePost('<p>Sponsored</p>'));
      await vi.waitFor(() => expect(post.element.hasAttribute(POST_CHECKED)).toBe(true));
      expect(filtered(post)).toBeNull();
    });

    it('does not ask while no filter tests for ads, and never asks about the page post', async () => {
      const ask = vi.fn(() => Promise.resolve(SPONSORED_ANSWER));
      await start(
        { hidden_keywords: 'x', hide_sponsored_posts: false },
        askingBridge(ask as PageWorld['ask']),
      );
      const post = posts.add(makePost('<p>text</p>'));
      expect(ask).not.toHaveBeenCalled();
      expect(post.element.hasAttribute(POST_CHECKED)).toBe(true);

      await options.set('hide_sponsored_posts', true);
      expect(ask).toHaveBeenCalledTimes(1);
      posts.add(makePost('<p>text</p>', { permalink: true }));
      expect(ask).toHaveBeenCalledTimes(1);
    });

    it('hides Sponsored cards in the right rail and keeps the others', async () => {
      const rail = document.createElement('div');
      rail.dataset.pagelet = 'RightRail';
      const card = (text: string): HTMLElement => {
        const unit = document.createElement('div');
        const inner = document.createElement('span');
        inner.textContent = text;
        unit.append(inner);
        return unit;
      };
      const ad = card('An ad card');
      ad.id = 'ad';
      const birthdays = card('Birthdays');
      rail.append(ad, birthdays);
      document.body.append(rail);
      const bridge = testBridge({
        'right-rail-sponsored': (element) => ({ sponsored: element.id === 'ad' }),
      });
      await start({ hide_sponsored_posts: true }, bridge);
      await vi.waitFor(() => expect(ad.getAttribute(HIDDEN_ATTR)).toBe('none'));
      expect(birthdays.hasAttribute(HIDDEN_ATTR)).toBe(false);

      await options.set('hide_sponsored_posts', false);
      expect(ad.hasAttribute(HIDDEN_ATTR)).toBe(false);
    });

    it('remembers ad status and Show/Hide state across remounts until the feed resets', async () => {
      const ask = vi.fn<() => Promise<unknown>>(() => Promise.resolve(SPONSORED_ANSWER));
      await start(
        { hide_sponsored_posts: true, post_filters_notes: true },
        askingBridge(ask as PageWorld['ask']),
      );

      const first = posts.add(makePost('<p>Sponsored post</p>'), '1001');
      await vi.waitFor(() => expect(filtered(first)).toBe('hidden'));
      expect(ask).toHaveBeenCalledTimes(1);

      // User reveals the filtered ad via its note.
      note(first)?.click();
      expect(filtered(first)).toBe('shown');

      // Slot is detached and later remounted with the same post ID in the same feed session.
      posts.remove(first);
      const remounted = posts.add(makePost('<p>Sponsored post</p>', { id: '1001' }), '1001');
      expect(ask).toHaveBeenCalledTimes(1);
      expect(filtered(remounted)).toBe('shown');

      // Also restores ad & revealed state even if a pending `postSponsored` resolves null after `onAdd(id)`.
      posts.remove(remounted);
      const pending = Promise.withResolvers<unknown>();
      ask.mockReturnValueOnce(pending.promise);
      const twoStep = posts.add(makePost('<p>Sponsored post</p>'), '1001');
      expect(filtered(twoStep)).toBe('shown');
      pending.resolve(null);
      await Promise.resolve();
      posts.update(twoStep);
      expect(filtered(twoStep)).toBe('shown');

      // After a feed reset (switching feeds), remembered session state is cleared.
      posts.reset();
      const afterReset = posts.add(makePost('<p>Sponsored post</p>', { id: '1001' }), '1001');
      await vi.waitFor(() => expect(filtered(afterReset)).toBe('hidden'));
      expect(ask).toHaveBeenCalledTimes(3);
    });
  });

  describe('no flash', () => {
    it('marks the page while new feed posts wait to be checked', async () => {
      await start({ hidden_keywords: 'cats', hide_sponsored_posts: false });
      const html = document.documentElement;
      expect(html.hasAttribute(FEED_FILTERING)).toBe(true);
      const post = posts.add(makePost('<p>hello</p>'));
      expect(post.element.hasAttribute(POST_CHECKED)).toBe(true);

      await options.set('post_filters_prevent_flash', false);
      expect(html.hasAttribute(FEED_FILTERING)).toBe(false);
      await options.set('post_filters_prevent_flash', true);
      expect(html.hasAttribute(FEED_FILTERING)).toBe(true);

      history.pushState({}, '', '/someone/posts/12345');
      dispatchEvent(new PopStateEvent('popstate'));
      await vi.waitFor(() => expect(html.hasAttribute(FEED_FILTERING)).toBe(false));
      history.pushState({}, '', '/someone');
      dispatchEvent(new PopStateEvent('popstate'));
      await vi.waitFor(() => expect(html.hasAttribute(FEED_FILTERING)).toBe(false));
      await options.set('post_filters_on_profiles', true);
      expect(html.hasAttribute(FEED_FILTERING)).toBe(true);
    });

    it('does nothing while there is nothing to filter', async () => {
      await start({ hide_suggested_posts: false, hide_sponsored_posts: false });
      expect(document.documentElement.hasAttribute(FEED_FILTERING)).toBe(false);
      expect(document.documentElement.hasAttribute(RAIL_FILTERING)).toBe(false);
      const post = posts.add(makePost('<p>hello</p>'));
      expect(post.element.hasAttribute(POST_CHECKED)).toBe(false);
      expect(document.querySelector(`#${STYLE_ID}`)).toBeNull();
    });

    it('hides SSR right-rail ads immediately before React hydrates and collapses paired header and divider', async () => {
      // Simulate Facebook streaming SSR RightRail HTML before React attaches any fiber (bridge returns null).
      const rail = document.createElement('div');
      rail.dataset.pagelet = 'RightRail';
      const unitWrap = document.createElement('div');
      const header = document.createElement('div');
      header.innerHTML = '<div><h3><span>Sponsored</span></h3><div>&nbsp;</div></div>';
      const adCards = document.createElement('div');
      adCards.innerHTML =
        '<a aria-label="Advertiser" href="https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com">Ad</a>';
      const divider = document.createElement('div');
      unitWrap.append(header, adCards, divider);
      rail.append(unitWrap);
      document.body.append(rail);

      const ask = vi.fn(() => Promise.resolve(null));
      await start({ hide_suggested_posts: false, hide_sponsored_posts: true }, askingBridge(ask));

      expect(document.documentElement.hasAttribute(RAIL_FILTERING)).toBe(true);
      // Hidden synchronously on initial pass without waiting for React fiber hydration or retries.
      expect(adCards.getAttribute(HIDDEN_ATTR)).toBe('none');
      expect(header.getAttribute(HIDDEN_ATTR)).toBe('none');
      // Empty trailing divider is collapsed via CSS `:empty`, never permanently marked hidden,
      // so an adjacent React Suspense placeholder can still stream Birthdays/Contacts safely.
      expect(divider.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(document.querySelector(`#${STYLE_ID}`)?.textContent).toContain(
        `[${HIDDEN_ATTR}="none"] + div:empty`,
      );
      expect(rail.hasAttribute(RAIL_CHECKED)).toBe(true);
      expect(ask).not.toHaveBeenCalled();

      // Streaming Birthdays content into the empty sibling later is inspected and stays visible.
      const bdayHeading = document.createElement('h3');
      bdayHeading.textContent = 'Birthdays';
      divider.append(bdayHeading);
      await vi.waitFor(() =>
        expect(ask).toHaveBeenCalledWith(divider, 'right-rail-sponsored', expect.anything()),
      );
      expect(divider.hasAttribute(HIDDEN_ATTR)).toBe(false);

      // Counted once as 1 ad (not double-counted with the header).
      await vi.waitFor(() =>
        expect(document.querySelector(`[${OWN_ATTR}="fb-feed-dock-badge"]`)?.textContent).toBe('1'),
      );
    });

    it('holds RAIL_CHECKED until fiber retries resolve localized right-rail ads even under streaming mutations', async () => {
      vi.useFakeTimers();
      const rail = document.createElement('div');
      rail.dataset.pagelet = 'RightRail';
      const adCard = document.createElement('div');
      adCard.id = 'localized-ad';
      adCard.innerHTML = '<span>Publicidad</span>';
      const birthdays = document.createElement('div');
      birthdays.id = 'localized-bday';
      birthdays.innerHTML = '<span>Cumpleaños</span>';
      rail.append(adCard, birthdays);
      document.body.append(rail);

      let hydrated = false;
      const ask = vi.fn((el: Element) =>
        Promise.resolve(hydrated ? { sponsored: el.id === 'localized-ad' } : null),
      );
      await start({ hide_suggested_posts: false, hide_sponsored_posts: true }, askingBridge(ask));
      await Promise.resolve();

      expect(document.documentElement.hasAttribute(RAIL_FILTERING)).toBe(true);
      // Still awaiting React fiber hydration -> rail stays unchecked so CSS no-flash protects it.
      expect(rail.hasAttribute(RAIL_CHECKED)).toBe(false);
      expect(adCard.hasAttribute(HIDDEN_ATTR)).toBe(false);

      // Rapid SSR streaming mutations inside RightRail must NOT burn the hydration retry budget.
      const askCountBeforeMutations = ask.mock.calls.length;
      for (let i = 0; i < 10; i++) {
        const extra = document.createElement('span');
        birthdays.append(extra);
        await Promise.resolve();
      }
      expect(ask.mock.calls.length).toBe(askCountBeforeMutations);
      expect(rail.hasAttribute(RAIL_CHECKED)).toBe(false);

      hydrated = true;
      await vi.advanceTimersByTimeAsync(100);
      expect(adCard.getAttribute(HIDDEN_ATTR)).toBe('none');
      expect(birthdays.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(rail.hasAttribute(RAIL_CHECKED)).toBe(true);

      await options.set('hide_sponsored_posts', false);
      expect(document.documentElement.hasAttribute(RAIL_FILTERING)).toBe(false);
      expect(rail.hasAttribute(RAIL_CHECKED)).toBe(false);
      expect(adCard.hasAttribute(HIDDEN_ATTR)).toBe(false);
    });

    it('includes locale-independent open Messenger chat and bubble selectors for Facebook dock obstacle avoidance', () => {
      expect(MESSENGER_DOCK_OBSTACLE_SELECTOR).toContain('[style*="--chat-composer-"]');
      expect(MESSENGER_DOCK_OBSTACLE_SELECTOR).toContain('[aria-label^="Open chat"]');
      expect(MESSENGER_DOCK_OBSTACLE_SELECTOR).toContain('[aria-label="New message"]');
    });
  });

  it('gives the built-in filters fixed ids', () => {
    expect(new Set(Object.values(BUILT_IN_IDS)).size).toBe(3);
  });

  describe('content shields', () => {
    it('hides media-only, external link, and emoji-only posts while respecting Keep rules, page posts, and tracker counts', async () => {
      await start({
        hide_suggested_posts: false,
        [FB_POST_SHIELD_KEYS.mediaMode]: 'media-only',
        [FB_POST_SHIELD_KEYS.linkMode]: 'external',
        [FB_POST_SHIELD_KEYS.emojiMode]: 'emoji-only',
      });
      const tracker = getContentShieldTracker(data);

      // 1. Photo-only post (header has author text, no message body, photo attachment).
      const photoOnly = posts.add(
        makePost(`${postHeader('Alice')}<img src="https://scontent.fbcdn.net/photo.jpg" alt="" />`),
        'fb-photo-1',
      );
      expect(filtered(photoOnly)).toBe('hidden');
      expect(note(photoOnly)?.textContent).toContain('media-only');

      // 2. Photo with written commentary stays visible under media-only.
      const photoWithText = posts.add(
        makePost(
          `${postHeader('Bob')}<div data-ad-rendering-role="story_message">Weekend hiking photos</div><img src="https://scontent.fbcdn.net/photo2.jpg" alt="" />`,
        ),
        'fb-photo-2',
      );
      expect(filtered(photoWithText)).toBeNull();

      // 3. External link wrapped through l.facebook.com redirect is hidden.
      const externalLink = posts.add(
        makePost(
          `${postHeader('Carol')}<div data-ad-rendering-role="story_message">Read this <a href="https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fnews">article</a></div>`,
        ),
        'fb-link-1',
      );
      expect(filtered(externalLink)).toBe('hidden');
      expect(note(externalLink)?.textContent).toContain('external link');

      // 3b. Internal fb.me link stays visible under external-only link shield.
      const internalFbLink = posts.add(
        makePost(
          `${postHeader('Erin')}<div data-ad-rendering-role="story_message">Check <a href="https://fb.me/group123">this group</a></div>`,
        ),
        'fb-link-internal',
      );
      expect(filtered(internalFbLink)).toBeNull();

      // 4. Emoji-only post rendered via Facebook emoji.php <img> is hidden.
      const emojiOnly = posts.add(
        makePost(
          `${postHeader('Dan')}<div data-ad-rendering-role="story_message"><img src="https://static.xx.fbcdn.net/images/emoji.php/v9/t1/16/1f525.png" alt="🔥" width="16" height="16" /></div>`,
        ),
        'fb-emoji-1',
      );
      expect(filtered(emojiOnly)).toBe('hidden');
      expect(note(emojiOnly)?.textContent).toContain('emoji-only');
      expect(tracker.countFor('posts')).toBe(3);

      // 5. Custom Keep rule overrides Content Shields.
      const filtersStore = savedFilters(data);
      await filtersStore.ready;
      await filtersStore.set([
        keepFilter({
          conditions: [{ kind: 'text', part: 'author', test: 'is', values: ['Alice'] }],
          actions: [{ kind: 'keep' }],
        }),
      ]);
      await vi.waitFor(() => {
        expect(filtered(photoOnly)).toBeNull();
        expect(tracker.countFor('posts')).toBe(2);
      });

      // 6. Permalink page post is exempt from Content Shields.
      const permalinkPost = posts.add(
        makePost(`${postHeader('Eve')}<img src="https://scontent.fbcdn.net/photo3.jpg" alt="" />`, {
          permalink: true,
        }),
        'fb-page-post',
      );
      expect(filtered(permalinkPost)).toBeNull();
    });
  });

  describe('floating filter dock', () => {
    const dockEl = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[data-feed-sanity="fb-feed-dock"]');
    const popoverEl = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('#fs-fb-feed-popover');

    it('shows hidden breakdown, pauses and resumes posts and right-rail ads, applies popover edits, and cleans up on disable', async () => {
      const rail = document.createElement('div');
      rail.dataset.pagelet = 'RightRail';
      const adCard = document.createElement('div');
      adCard.id = 'ad';
      const inner = document.createElement('span');
      inner.textContent = 'Sponsored ad';
      adCard.append(inner);
      const birthdays = document.createElement('div');
      const bInner = document.createElement('span');
      bInner.textContent = 'Birthdays';
      birthdays.append(bInner);
      rail.append(adCard, birthdays);
      document.body.append(rail);
      const bridge = testBridge({
        'right-rail-sponsored': (element) => ({ sponsored: element.id === 'ad' }),
      });

      await start(
        {
          hide_suggested_posts: true,
          hide_sponsored_posts: true,
          [FB_POST_SHIELD_KEYS.mediaMode]: 'media-only',
        },
        bridge,
      );

      const suggested = posts.add(
        makePost(`${postHeader('Some Page', 'Follow')}<p>clickbait</p>`),
        'dock-sug-1',
      );
      const photoOnly = posts.add(
        makePost(`${postHeader('Alice')}<img src="https://scontent.fbcdn.net/photo.jpg" alt="" />`),
        'dock-photo-1',
      );
      expect(filtered(suggested)).toBe('hidden');
      expect(filtered(photoOnly)).toBe('hidden');
      await vi.waitFor(() => expect(adCard.getAttribute(HIDDEN_ATTR)).toBe('none'));

      // Floating dock mounts and reflects both feed posts + hidden right-rail ad aux count.
      await vi.waitFor(() =>
        expect(dockEl()?.querySelector(`[${OWN_ATTR}="fb-feed-dock-badge"]`)?.textContent).toBe(
          '3',
        ),
      );
      const dock = dockEl()!;

      const trigger = dock.querySelector<HTMLButtonElement>(
        `[${OWN_ATTR}="fb-feed-dock-trigger"]`,
      )!;
      trigger.click();
      const popover = popoverEl()!;
      expect(popover.hidden).toBe(false);
      expect(popover.textContent).toContain('Filtered 3 posts');
      expect(popover.textContent).toContain('1 suggested');
      expect(popover.textContent).toContain('1 media');
      expect(popover.textContent).toContain('1 ads');

      // Clicking "Show all" pauses feed filtering, reveals hidden posts & right-rail ads, and removes FEED_FILTERING.
      const revealBtn = popover.querySelector<HTMLButtonElement>(
        `[${OWN_ATTR}="fb-feed-pop-reveal"]`,
      )!;
      expect(revealBtn.textContent).toBe('Show all');
      revealBtn.click();
      expect(filtered(suggested)).toBeNull();
      expect(filtered(photoOnly)).toBeNull();
      expect(adCard.hasAttribute(HIDDEN_ATTR)).toBe(false);
      expect(document.documentElement.hasAttribute(FEED_FILTERING)).toBe(false);
      expect(revealBtn.textContent).toBe('Resume');
      expect(dock.textContent).toContain('Paused');

      // Clicking "Resume" restores filtering for posts and right-rail ads.
      revealBtn.click();
      expect(filtered(suggested)).toBe('hidden');
      expect(filtered(photoOnly)).toBe('hidden');
      expect(document.documentElement.hasAttribute(FEED_FILTERING)).toBe(true);
      await vi.waitFor(() => expect(adCard.getAttribute(HIDDEN_ATTR)).toBe('none'));
      expect(revealBtn.textContent).toBe('Show all');

      // Applying a preset in the popover while paused auto-resumes and updates options.
      revealBtn.click();
      expect(filtered(suggested)).toBeNull();
      const textFirstRadio = [
        ...popover.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
      ].find((btn) => btn.textContent === 'Text-First')!;
      textFirstRadio.click();
      await vi.waitFor(() => {
        expect(options.get(FB_POST_SHIELD_KEYS.mediaMode)).toBe('all');
        expect(filtered(suggested)).toBe('hidden');
      });

      // Disabling fb_show_filter_dock while paused auto-resumes and unmounts the dock.
      revealBtn.click();
      expect(filtered(suggested)).toBeNull();
      await options.set('fb_show_filter_dock', false);
      expect(dockEl()).toBeNull();
      expect(filtered(suggested)).toBe('hidden');

      // Re-enabling mounts again; SPA navigation away from Home clears right-rail aux counts cleanly.
      await options.set('fb_show_filter_dock', true);
      await vi.waitFor(() => expect(dockEl()).not.toBeNull());
      rail.remove();
      posts.remove(suggested);
      posts.remove(photoOnly);
      posts.reset();
      expect(dockEl()).toBeNull();

      // Re-adding a hidden post mounts the dock; disabling post_filters unmounts cleanly.
      posts.add(makePost(`${postHeader('Some Page', 'Follow')}<p>again</p>`), 'dock-sug-2');
      await vi.waitFor(() => expect(dockEl()).not.toBeNull());
      await options.set('post_filters', false);
      expect(dockEl()).toBeNull();
    });
  });
});
