import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { FacebookPage, PageWorld } from '../../facebook/feature';
import { FeatureRunner } from '../../core/app';
import { Options } from '../../core/options';
import { pageWatcher } from '../../core/page-watcher';
import { SavedData } from '../../core/saved';
import { bindPage } from '../../facebook/feature';
import { FEED_POSITION } from '../../facebook/selectors';
import { FakePosts, fakeLocate, makePost, testBridge } from '../../facebook/testing';
import { Videos } from '../../facebook/videos';
import { extensionStore } from '../../platform/extension-store';
import { FILTER_STATUS_HOST_ID, SILENT_STREAK_IDLE_MS } from './filter-status';
import postFilters from './index';

function mountFeedShell(): HTMLElement {
  const main = document.createElement('div');
  main.setAttribute('role', 'main');
  const feed = document.createElement('div');
  feed.setAttribute('role', 'feed');
  main.append(feed);
  document.body.append(main);
  return feed;
}

function addFeedSlot(posts: FakePosts, feed: HTMLElement, text: string, pos: number) {
  const post = makePost(`<p>${text}</p>`);
  post.element.setAttribute(FEED_POSITION, String(pos));
  feed.append(post.element);
  return posts.add(post, String(pos));
}

const statusHost = (): Element | null => document.querySelector(`#${FILTER_STATUS_HOST_ID}`);
const statusText = (): string | null => statusHost()?.shadowRoot?.textContent ?? null;

describe('post_filters silent loading status card', () => {
  let posts: FakePosts;
  let options: Options;
  let data: SavedData;
  let runner: FeatureRunner<FacebookPage> | undefined;
  let feed: HTMLElement;

  beforeEach(() => {
    fakeBrowser.reset();
    document.body.replaceChildren();
    document.head.replaceChildren();
    history.replaceState({}, '', '/');
    feed = mountFeedShell();
    posts = new FakePosts();
    options = new Options(extensionStore, 'u/options');
    data = new SavedData(extensionStore, 'u');
  });

  afterEach(() => {
    runner?.stop();
    runner = undefined;
    options.dispose();
    data.dispose();
    vi.useRealTimers();
  });

  const start = async (
    values: Record<string, boolean | string> = {},
    bridge: PageWorld = testBridge(),
  ) => {
    const page = bindPage({
      locate: fakeLocate,
      posts: posts.services,
      videos: new Videos(fakeLocate),
      bridge,
      watch: (selector, handlers, watchOptions) =>
        pageWatcher.watch(selector, handlers, watchOptions),
    });
    if (Object.keys(values).length > 0) {
      await extensionStore.set('u/options', values);
    }
    const instance = new FeatureRunner([postFilters], options, page, data);
    await instance.start();
    runner = instance;
  };

  it('shows a Facebook-style loading card after 2+ silently hidden feed posts and clears on a newer visible post', async () => {
    await start({
      hidden_keywords: 'promo',
      hide_sponsored_posts: false,
      post_filters_notes: false,
    });

    const visibleFirst = addFeedSlot(posts, feed, 'Hello world', 1);
    expect(statusHost()).toBeNull();

    // 1 silently hidden post does not flicker the card.
    const hidden1 = addFeedSlot(posts, feed, 'promo one', 2);
    expect(statusHost()).toBeNull();

    // 2nd consecutive silently hidden post mounts the status card right after [role=feed].
    addFeedSlot(posts, feed, 'promo two', 3);
    const host = statusHost();
    expect(host).not.toBeNull();
    expect(feed.nextElementSibling).toBe(host);
    await vi.waitFor(() =>
      expect(statusText()).toContain('Hid 2 posts in a row while loading more'),
    );

    // Re-updating an already-hidden post does not double-count, and updating an older visible post does not clear it.
    posts.update(hidden1);
    posts.update(visibleFirst);
    expect(statusText()).toContain('Hid 2 posts in a row while loading more');

    // More silently hidden posts increment the live counter.
    addFeedSlot(posts, feed, 'promo three', 4);
    await vi.waitFor(() =>
      expect(statusText()).toContain('Hid 3 posts in a row while loading more'),
    );

    // A newer visible post immediately clears the loading card.
    addFeedSlot(posts, feed, 'Clean friend post', 5);
    expect(statusHost()).toBeNull();
  });

  it('does not show when Leave a note is on or during bulk option changes', async () => {
    await start({ hidden_keywords: 'promo', post_filters_notes: true });
    addFeedSlot(posts, feed, 'promo one', 1);
    addFeedSlot(posts, feed, 'promo two', 2);
    addFeedSlot(posts, feed, 'promo three', 3);
    expect(statusHost()).toBeNull();

    // Switching notes off re-filters existing posts in bulk without popping up a fake loading card.
    await options.set('post_filters_notes', false);
    expect(statusHost()).toBeNull();
  });

  it('keeps the card visible while checking async ads and clears once a non-ad resolves', async () => {
    const pending = Promise.withResolvers<{ sponsored: boolean }>();
    let calls = 0;
    const bridge = testBridge({
      'post-sponsored': () => {
        calls++;
        if (calls <= 2) {
          return { sponsored: true };
        }
        return pending.promise;
      },
    });
    await start({ hide_sponsored_posts: true, post_filters_notes: false }, bridge);

    addFeedSlot(posts, feed, 'Ad one', 1);
    addFeedSlot(posts, feed, 'Ad two', 2);
    await vi.waitFor(() =>
      expect(statusText()).toContain('Hid 2 posts in a row while loading more'),
    );

    // Third post is still waiting on async ad check: card remains visible.
    addFeedSlot(posts, feed, 'Maybe clean', 3);
    expect(statusHost()).not.toBeNull();

    // Resolving as non-ad clears the loading card.
    pending.resolve({ sponsored: false });
    await vi.waitFor(() => expect(statusHost()).toBeNull());
  });

  it('hides automatically after the idle timeout or on feed reset', async () => {
    vi.useFakeTimers();
    await start({
      hidden_keywords: 'promo',
      hide_sponsored_posts: false,
      post_filters_notes: false,
    });

    addFeedSlot(posts, feed, 'promo one', 1);
    addFeedSlot(posts, feed, 'promo two', 2);
    expect(statusHost()).not.toBeNull();

    vi.advanceTimersByTime(SILENT_STREAK_IDLE_MS);
    expect(statusHost()).toBeNull();

    // Feed reset clears an active streak immediately.
    addFeedSlot(posts, feed, 'promo three', 3);
    addFeedSlot(posts, feed, 'promo four', 4);
    expect(statusHost()).not.toBeNull();
    posts.reset();
    expect(statusHost()).toBeNull();
  });

  it('does not re-trigger on delayed onAdd/onUpdate for older hidden posts, and clears when the frontier post turns visible', async () => {
    await start({
      hidden_keywords: 'promo',
      hide_sponsored_posts: false,
      post_filters_notes: false,
    });

    const p1 = makePost('<p>promo one</p>');
    p1.element.setAttribute(FEED_POSITION, '1');
    const p2 = makePost('<p>promo two</p>');
    p2.element.setAttribute(FEED_POSITION, '2');
    const p3 = makePost('<p>Clean post</p>');
    p3.element.setAttribute(FEED_POSITION, '3');
    feed.append(p1.element, p2.element, p3.element);

    // Simulate real Posts batching: onTrack fires for #1, #2, #3 before onAdd delivers IDs 50ms later.
    posts.track(p1);
    posts.track(p2);
    expect(statusHost()).not.toBeNull();
    posts.track(p3);
    expect(statusHost()).toBeNull();

    // Delayed onAdd on older hidden posts #1 and #2 must not re-mount the loading card.
    posts.announce(p1, '1');
    posts.announce(p2, '2');
    expect(statusHost()).toBeNull();

    // Frontier hidden post transitioning to visible on update clears the loading card immediately.
    const p4 = addFeedSlot(posts, feed, 'promo four', 4);
    const p5 = addFeedSlot(posts, feed, 'promo five', 5);
    expect(statusHost()).not.toBeNull();
    p5.element.textContent = 'Now clean content';
    posts.update(p5);
    expect(statusHost()).toBeNull();
    // Updating p4 (now older than visible p5) also does not re-trigger the card.
    posts.update(p4);
    expect(statusHost()).toBeNull();
  });

  it('re-anchors cleanly when [role=feed] is replaced and suppresses the card during bulk ad-toggle updates', async () => {
    const bridge = testBridge({ 'post-sponsored': () => ({ sponsored: true }) });
    await start(
      { hidden_keywords: 'promo', hide_sponsored_posts: false, post_filters_notes: false },
      bridge,
    );

    // Populate feed with non-keyword posts that are actually ads, then toggle hide_sponsored_posts ON.
    addFeedSlot(posts, feed, 'Ad one', 1);
    addFeedSlot(posts, feed, 'Ad two', 2);
    await options.set('hide_sponsored_posts', true);
    await vi.waitFor(() =>
      expect(feed.querySelectorAll('[data-feed-sanity-hidden]').length).toBe(2),
    );
    // Bulk option toggle must not pop up the scrolling loading card.
    expect(statusHost()).toBeNull();

    // Now simulate an in-place feed swap where the old [role=feed] is replaced by a fresh one.
    const main = feed.parentElement as HTMLElement;
    addFeedSlot(posts, feed, 'promo a', 3);
    addFeedSlot(posts, feed, 'promo b', 4);
    expect(statusHost()).not.toBeNull();

    const feed2 = document.createElement('div');
    feed2.setAttribute('role', 'feed');
    feed.remove();
    main.append(feed2);

    addFeedSlot(posts, feed2, 'promo c', 5);
    addFeedSlot(posts, feed2, 'promo d', 6);
    const host = statusHost();
    expect(host).not.toBeNull();
    expect(feed2.nextElementSibling).toBe(host);
  });
});
