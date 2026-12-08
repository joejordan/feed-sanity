import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PageWatcher } from './page-watcher';
import { Scope } from './scope';
import {
  concealPending,
  createHiddenTargetTracker,
  hideElement,
  markElement,
  mountDynamicSlot,
  mountSlot,
  whileOnRoute,
} from './surface';

describe('surface primitives', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    history.replaceState({}, '', '/');
  });

  it('ref-counts markElement and hideElement across overlapping scopes and manages shared style lifecycle', () => {
    const el = document.createElement('div');
    const a = new Scope();
    const b = new Scope();

    const releaseA = hideElement(a, el);
    hideElement(b, el);
    expect(el.getAttribute('data-feed-sanity-hidden')).toBe('none');
    expect(document.querySelector('#feed_sanity_surface')).not.toBeNull();

    // Early release is idempotent and leaves the second scope's hide intact.
    releaseA();
    releaseA();
    a.dispose();
    expect(el.getAttribute('data-feed-sanity-hidden')).toBe('none');
    expect(document.querySelector('#feed_sanity_surface')).not.toBeNull();

    b.dispose();
    expect(el.hasAttribute('data-feed-sanity-hidden')).toBe(false);
    expect(document.querySelector('#feed_sanity_surface')).toBeNull();

    // Already-disposed scopes are no-ops.
    hideElement(b, el);
    expect(el.hasAttribute('data-feed-sanity-hidden')).toBe(false);
    expect(document.querySelector('#feed_sanity_surface')).toBeNull();

    const c = new Scope();
    markElement(c, el, 'data-custom', '1');
    expect(el.getAttribute('data-custom')).toBe('1');
    c.dispose();
    expect(el.hasAttribute('data-custom')).toBe(false);
  });

  it('mounts a slot relative to an anchor, re-attaches after removal, and cleans up on dispose', async () => {
    const parent = document.createElement('div');
    const anchor = document.createElement('main');
    parent.append(anchor);
    document.body.append(parent);

    const slot = document.createElement('aside');
    const scope = new Scope();
    mountSlot(scope, anchor, 'after', slot);

    expect(slot.hasAttribute('data-feed-sanity')).toBe(true);
    expect(anchor.nextElementSibling).toBe(slot);

    // Simulate Facebook removing the slot while anchor stays connected.
    slot.remove();
    await vi.waitFor(() => expect(anchor.nextElementSibling).toBe(slot));

    scope.dispose();
    expect(slot.isConnected).toBe(false);
  });

  it('activates and disposes a route scope as SPA navigation enters and leaves', () => {
    const scope = new Scope();
    const enter = vi.fn();
    const leave = vi.fn();

    whileOnRoute(
      scope,
      (url) => url.search.includes('filter=friends'),
      (routeScope) => {
        enter();
        routeScope.add(leave);
      },
    );

    expect(enter).toHaveBeenCalledTimes(0);

    history.pushState({}, '', '/?filter=friends&sk=h_chr');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    expect(enter).toHaveBeenCalledTimes(1);
    expect(leave).toHaveBeenCalledTimes(0);

    history.pushState({}, '', '/watch/');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    expect(leave).toHaveBeenCalledTimes(1);

    scope.dispose();
  });

  it('hides elements inside an open ShadowRoot using a root-scoped style sheet and supports concealPending', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const card = document.createElement('article');
    shadow.append(card);

    const scope = new Scope();
    hideElement(scope, card);
    expect(card.getAttribute('data-feed-sanity-hidden')).toBe('none');
    expect(shadow.querySelector('#feed_sanity_surface')).not.toBeNull();
    expect(document.querySelector('#feed_sanity_surface')).toBeNull();

    concealPending(scope, {
      id: 'feed_sanity_conceal_test',
      activeAttr: 'data-feed-sanity-filtering',
      pendingSelector: 'article:not([data-checked])',
      maxMs: 250,
    });
    expect(document.querySelector('#feed_sanity_conceal_test')?.textContent).toContain('250ms');

    scope.dispose();
    expect(card.hasAttribute('data-feed-sanity-hidden')).toBe(false);
    expect(shadow.querySelector('#feed_sanity_surface')).toBeNull();
    expect(document.querySelector('#feed_sanity_conceal_test')).toBeNull();
  });

  it('ref-counts multi-source hidden targets, releases on source relink/removal, and no-ops when disposed', () => {
    const targetA = document.createElement('section');
    const targetB = document.createElement('section');
    const src1 = document.createElement('a');
    const src2 = document.createElement('a');
    targetA.append(src1, src2);
    document.body.append(targetA, targetB);

    const scope = new Scope();
    const tracker = createHiddenTargetTracker(scope);
    tracker.hide(src1, targetA);
    tracker.linkSource(src2, targetA);
    expect(tracker.has(targetA)).toBe(true);
    expect(targetA.getAttribute('data-feed-sanity-hidden')).toBe('none');

    // Removing one source keeps targetA hidden while src2 still references it.
    tracker.releaseFor(src1);
    expect(tracker.has(targetA)).toBe(true);
    expect(targetA.getAttribute('data-feed-sanity-hidden')).toBe('none');

    // Re-linking the sole remaining source to targetB releases targetA automatically.
    tracker.hide(src2, targetB);
    expect(tracker.has(targetA)).toBe(false);
    expect(targetA.hasAttribute('data-feed-sanity-hidden')).toBe(false);
    expect(tracker.has(targetB)).toBe(true);
    expect(targetB.getAttribute('data-feed-sanity-hidden')).toBe('none');

    scope.dispose();
    expect(targetB.hasAttribute('data-feed-sanity-hidden')).toBe(false);
    // Disposed scope is a strict no-op.
    tracker.hide(src1, targetA);
    expect(tracker.has(targetA)).toBe(false);
    expect(targetA.hasAttribute('data-feed-sanity-hidden')).toBe(false);
  });

  it('mounts dynamic slots stably on direct children of an open ShadowRoot', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const header = document.createElement('header');
    shadow.append(header);

    const shadowWatcher = new PageWatcher(undefined, shadow);
    const scope = new Scope();
    const slot = document.createElement('aside');
    const resolve = vi.fn(() => ({ anchor: header, placement: 'after' as const }));

    mountDynamicSlot(scope, shadow as unknown as Element, resolve, slot, shadowWatcher);
    expect(header.nextElementSibling).toBe(slot);

    // Removing the slot heals once without entering a microtask re-insertion loop.
    slot.remove();
    await vi.waitFor(() => expect(header.nextElementSibling).toBe(slot));
    const callsAfterHeal = resolve.mock.calls.length;
    await Promise.resolve();
    expect(resolve.mock.calls.length).toBe(callsAfterHeal);

    scope.dispose();
    expect(slot.isConnected).toBe(false);
  });

  it('supports collapse and children hiding modes for virtualized list containers', () => {
    const item = document.createElement('div');
    const child = document.createElement('article');
    item.append(child);
    document.body.append(item);

    const scope = new Scope();
    const tracker = createHiddenTargetTracker(scope, 'collapse');
    tracker.hide(child, item);
    expect(item.getAttribute('data-feed-sanity-hidden')).toBe('collapse');

    const styleText = document.querySelector('#feed_sanity_surface')?.textContent ?? '';
    expect(styleText).toContain('[data-feed-sanity-hidden="collapse"]');
    expect(styleText).toContain('height: 1px !important');
    expect(styleText).toContain('[data-feed-sanity-hidden="children"] > :not([data-feed-sanity])');

    tracker.releaseFor(child);
    expect(item.hasAttribute('data-feed-sanity-hidden')).toBe(false);

    const releaseChildren = hideElement(scope, item, 'children');
    expect(item.getAttribute('data-feed-sanity-hidden')).toBe('children');
    releaseChildren();
    expect(item.hasAttribute('data-feed-sanity-hidden')).toBe(false);

    scope.dispose();
  });
});
