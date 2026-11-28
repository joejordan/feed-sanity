import { act } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverlayOptions } from './overlay';
import { createDomEnvironment } from '../core/dom-env';
import { sleep } from '../core/timing';
import { FakeResizeObserver, placeAt } from '../facebook/testing';
import { HOST_TAG } from './mount';
import { mountOverlay } from './overlay';

/** Flushes the page watcher and the check it queues. */
const settle = () => sleep(10);

describe('mountOverlay', () => {
  let container: HTMLElement;
  let target: HTMLElement;
  let removes: (() => void)[];

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    document.body.innerHTML =
      '<div id="post"><div id="player"><div id="frame"><video></video></div><div id="layer"></div></div></div>';
    container = document.querySelector('#player') as HTMLElement;
    target = document.querySelector('video') as HTMLElement;
    removes = [];
  });

  afterEach(() => {
    act(() => {
      for (const remove of removes) {
        remove();
      }
    });
    vi.unstubAllGlobals();
  });

  const show = (options: OverlayOptions = { container: () => container }): HTMLElement => {
    act(() => {
      removes.push(mountOverlay(target, <button type="button">Seek</button>, options));
    });
    const host = document.querySelector<HTMLElement>(HOST_TAG);
    if (!host) {
      throw new Error('no host');
    }
    return host;
  };

  it("goes last in the container, marked as this project's, with the UI in a shadow root", () => {
    const host = show();

    expect(container.lastElementChild).toBe(host);
    expect(host.hasAttribute('data-feed-sanity')).toBe(true);
    expect(host.shadowRoot?.querySelector('button')?.textContent).toBe('Seek');
    expect(host.style.pointerEvents).toBe('none');
    expect(host.style.position).toBe('absolute');
  });

  it("goes in the target's parent by default", () => {
    const host = show({});

    expect(host.parentElement?.id).toBe('frame');
  });

  it('takes the place and size of the target when they are reported', () => {
    const host = show();
    placeAt(target, 110, 220, 400, 300);
    // Where the host's containing block starts.
    placeAt(host, 100, 200, 0, 0);

    FakeResizeObserver.latest?.report();

    expect([host.style.left, host.style.top, host.style.width, host.style.height]).toEqual([
      '10px',
      '20px',
      '400px',
      '300px',
    ]);
    expect(FakeResizeObserver.latest?.observed).toEqual(new Set([container, target]));
  });

  it('calls onMeasure before it moves any host, and measures again when asked', () => {
    const widths: string[] = [];
    let host: HTMLElement | undefined;
    const overlay = mountOverlay(target, <p>Bar</p>, {
      container: () => container,
      onMeasure: () => widths.push(host?.style.width ?? ''),
    });
    removes.push(overlay);
    host = document.querySelector<HTMLElement>(HOST_TAG) ?? undefined;
    placeAt(target, 0, 0, 400, 300);
    placeAt(host as Element, 0, 0, 0, 0);
    const observer = FakeResizeObserver.latest;

    observer?.report();
    expect(widths).toEqual(['0px']);
    expect(host?.style.width).toBe('400px');

    overlay.measure();
    expect(observer?.pending.has(target)).toBe(true);
    observer?.report([target]);
    expect(widths).toHaveLength(2);

    // A containing block further up that changes size moves the host and nothing else.
    const post = document.querySelector('#post') as HTMLElement;
    Object.defineProperty(host, 'offsetParent', { get: () => post, configurable: true });
    observer?.report([target]);
    observer?.report([post]);
    expect(widths).toHaveLength(3);
  });

  it('also follows the size of a containing block further up', () => {
    const host = show();
    const post = document.querySelector('#post') as HTMLElement;
    Object.defineProperty(host, 'offsetParent', { get: () => post, configurable: true });

    FakeResizeObserver.latest?.report();

    expect(FakeResizeObserver.latest?.observed).toEqual(new Set([container, target, post]));
    act(() => removes.pop()?.());
    expect(FakeResizeObserver.latest?.observed.size ?? 0).toBe(0);
  });

  it('is put back when it is removed while the target stays', async () => {
    const host = show();

    host.remove();
    await settle();

    expect(container.lastElementChild).toBe(host);
    expect(host.shadowRoot?.querySelector('button')).not.toBeNull();
  });

  it('follows the target to a new container', async () => {
    let current = container;
    const host = show({ container: () => current });
    const other = document.createElement('div');
    document.body.append(other);

    current = other;
    other.append(target);
    await settle();

    expect(host.parentElement).toBe(other);
    expect(FakeResizeObserver.latest?.observed.has(container)).toBe(false);
    expect(FakeResizeObserver.latest?.observed.has(other)).toBe(true);
  });

  it('is not put back once the target has left the page', async () => {
    const host = show();

    document.querySelector('#post')?.remove();
    document.body.append(container);
    target.remove();
    host.remove();
    await settle();

    expect(host.isConnected).toBe(false);
  });

  it('keeps presses, clicks and keys from the page, and lets pointer moves through', () => {
    const host = show();
    const heard: string[] = [];
    for (const type of ['pointerdown', 'click', 'keydown', 'pointermove']) {
      container.addEventListener(type, () => heard.push(type));
    }
    const button = host.shadowRoot?.querySelector('button') as HTMLElement;

    for (const type of ['pointerdown', 'click', 'pointermove']) {
      button.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true }));
    }
    button.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true }));

    expect(heard).toEqual(['pointermove']);
  });

  it('applies zIndex only when requested', () => {
    const plain = show();
    expect(plain.style.zIndex).toBe('');

    act(() => removes.pop()?.());
    const raised = show({ container: () => container, zIndex: 3 });
    expect(raised.style.zIndex).toBe('3');
  });

  it('prevents an enclosing host link from navigating or dragging on overlay clicks while keeping internal links working', () => {
    const link = document.createElement('a');
    link.href = 'https://www.facebook.com/reel/12345/';
    link.target = '_blank';
    document.body.append(link);
    link.append(container);

    act(() => {
      removes.push(
        mountOverlay(
          target,
          <div>
            <button type="button">Seek</button>
            <a href="#inside">Inside</a>
          </div>,
          { container: () => container },
        ),
      );
    });
    const host = document.querySelector<HTMLElement>(HOST_TAG) as HTMLElement;
    const button = host.shadowRoot?.querySelector('button') as HTMLElement;
    const innerLink = host.shadowRoot?.querySelector('a') as HTMLElement;

    const click = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true });
    const auxclick = new MouseEvent('auxclick', {
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    button.dispatchEvent(click);
    button.dispatchEvent(auxclick);
    expect(click.defaultPrevented).toBe(true);
    expect(auxclick.defaultPrevented).toBe(true);

    // Shadow-internal links keep their native click behavior.
    const innerClick = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true });
    innerLink.dispatchEvent(innerClick);
    expect(innerClick.defaultPrevented).toBe(false);

    // Dragging an overlay control inside `<a href>` dispatches `dragstart` directly on `link`.
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
    const drag = new Event('dragstart', { bubbles: true, cancelable: true });
    link.dispatchEvent(drag);
    expect(drag.defaultPrevented).toBe(true);

    // Once the press ends, normal drags on the host link are no longer blocked.
    globalThis.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    const laterDrag = new Event('dragstart', { bubbles: true, cancelable: true });
    link.dispatchEvent(laterDrag);
    expect(laterDrag.defaultPrevented).toBe(false);
  });

  it('leaves clicks non-defaultPrevented when not inside a host link', () => {
    const host = show();
    const button = host.shadowRoot?.querySelector('button') as HTMLElement;
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true });
    button.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });

  it('re-parents when a 0x0 target gains size and container() resolves higher', () => {
    const frame = document.querySelector('#frame') as HTMLElement;
    let current: HTMLElement = frame;
    const host = show({ container: () => current });
    expect(host.parentElement).toBe(frame);

    placeAt(target, 0, 0, 320, 560);
    current = container;
    FakeResizeObserver.latest?.report([target]);

    expect(host.parentElement).toBe(container);
    expect(container.lastElementChild).toBe(host);
  });

  it('ignores unrelated document.body mutations without re-calling container()', async () => {
    const resolveContainer = vi.fn(() => container);
    show({ container: resolveContainer });
    const callsAfterMount = resolveContainer.mock.calls.length;

    const unrelated = document.createElement('div');
    document.body.append(unrelated);
    await settle();

    expect(resolveContainer).toHaveBeenCalledTimes(callsAfterMount);
  });

  it('promotes the host when a non-Feed-Sanity sibling is appended after it without ping-ponging two overlays', async () => {
    const first = show();
    act(() => {
      removes.push(mountOverlay(target, <span>Badge</span>, { container: () => container }));
    });
    const hosts = [...container.querySelectorAll<HTMLElement>(HOST_TAG)];
    const second = hosts.find((el) => el !== first) as HTMLElement;

    const lateOverlay = document.createElement('div');
    container.append(lateOverlay);
    await settle();

    expect(container.lastElementChild?.hasAttribute('data-feed-sanity')).toBe(true);
    expect(lateOverlay.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
      0,
    );
    expect(lateOverlay.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
      0,
    );
  });

  it('promotes the host when an enclosing ancestor gains sibling layers and container() upgrades', async () => {
    const frame = document.querySelector('#frame') as HTMLElement;
    document.querySelector('#layer')?.remove();
    let current: HTMLElement = frame;
    const host = show({ container: () => current });
    expect(host.parentElement).toBe(frame);

    // Host later mounts an overlay sibling in `#player` (which encloses `#frame`).
    current = container;
    const siblingLayer = document.createElement('div');
    container.append(siblingLayer);
    await settle();

    expect(host.parentElement).toBe(container);
    expect(container.lastElementChild).toBe(host);
    expect(FakeResizeObserver.latest?.observed.has(frame)).toBe(false);
    expect(FakeResizeObserver.latest?.observed.has(container)).toBe(true);
  });

  it('tracks document.body anchors via window resize instead of ResizeObserver', () => {
    const host = show();
    Object.defineProperty(host, 'offsetParent', { get: () => document.body, configurable: true });

    FakeResizeObserver.latest?.report();

    expect(FakeResizeObserver.latest?.observed.has(document.body)).toBe(false);
    act(() => removes.pop()?.());
    expect(FakeResizeObserver.latest?.observed.size ?? 0).toBe(0);
  });

  it('removes the host and stops watching sizes when removed', () => {
    const host = show();
    const observer = FakeResizeObserver.latest;

    act(() => removes.pop()?.());

    expect(host.isConnected).toBe(false);
    expect(host.shadowRoot?.querySelector('button')).toBeNull();
    expect(observer?.observed.size).toBe(0);
  });

  it('self-heals overlays inside open Shadow Roots and blocks enclosing light-DOM links across shadow boundaries', async () => {
    const link = document.createElement('a');
    link.href = 'https://example.com/post';
    const playerHost = document.createElement('div');
    const shadow = playerHost.attachShadow({ mode: 'open' });
    const shadowWrap = document.createElement('div');
    const shadowVideo = document.createElement('video');
    shadowWrap.append(shadowVideo);
    shadow.append(shadowWrap);
    link.append(playerHost);
    document.body.append(link);

    const env = createDomEnvironment({ pierceShadow: true });
    let overlayHost: HTMLElement | null = null;
    act(() => {
      removes.push(
        mountOverlay(shadowVideo, <button type="button">Download</button>, {
          container: () => shadowWrap,
          env,
        }),
      );
    });
    overlayHost = shadowWrap.querySelector<HTMLElement>(HOST_TAG);
    expect(overlayHost).not.toBeNull();
    expect(shadowWrap.lastElementChild).toBe(overlayHost);

    // Clicking inside the shadow-mounted overlay must prevent the enclosing light-DOM `<a href>` from navigating.
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true });
    overlayHost!.shadowRoot?.querySelector('button')?.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);

    // Removing the overlay host from the ShadowRoot must self-heal via `env.shadowWatcherOf(shadow)`.
    overlayHost!.remove();
    expect(overlayHost!.isConnected).toBe(false);
    await settle();
    expect(overlayHost!.isConnected).toBe(true);
    expect(shadowWrap.lastElementChild).toBe(overlayHost);

    act(() => removes.pop()?.());
    env.dispose();
    link.remove();
  });
});
