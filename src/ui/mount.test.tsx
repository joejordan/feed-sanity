import { act } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOST_TAG, mount, setSiteThemeCss, setUserThemeCss } from './mount';

describe('mount', () => {
  let unmount: (() => void) | undefined;

  function show(css?: string): ShadowRoot {
    act(() => {
      unmount = mount(<p>Hello</p>, css === undefined ? { id: 'test_ui' } : { id: 'test_ui', css });
    });
    const host = document.querySelector(`${HOST_TAG}#test_ui`);
    if (!host?.shadowRoot) {
      throw new Error('no host');
    }
    return host.shadowRoot;
  }

  afterEach(() => {
    act(() => unmount?.());
    unmount = undefined;
    setSiteThemeCss('');
    setUserThemeCss('');
  });

  it('renders into a shadow root with the theme and the given styles', () => {
    const shadow = show('p { color: red; }');

    expect(shadow.querySelector('p')?.textContent).toBe('Hello');
    const css = shadow.querySelector('style')?.textContent ?? '';
    expect(css.endsWith('p { color: red; }')).toBe(true);
  });

  it('keeps typed keys from reaching the page', () => {
    const shadow = show();
    const onPage = vi.fn();
    document.addEventListener('keydown', onPage);

    shadow
      .querySelector('p')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, composed: true }));

    expect(onPage).not.toHaveBeenCalled();
    document.removeEventListener('keydown', onPage);
  });

  it('removes the host when unmounted', () => {
    show();
    act(() => unmount?.());
    unmount = undefined;

    expect(document.querySelector(HOST_TAG)).toBeNull();
  });

  it('skips redundant shadow style rewrites when setSiteThemeCss or setUserThemeCss is called with identical CSS', () => {
    const shadow = show();
    const style = shadow.querySelector('style')!;
    let writes = 0;
    const descriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')!;
    Object.defineProperty(style, 'textContent', {
      configurable: true,
      get: () => descriptor.get?.call(style) as string,
      set: (value: string) => {
        writes++;
        descriptor.set?.call(style, value);
      },
    });

    setSiteThemeCss(':host { --fs-accent: #111; }');
    setSiteThemeCss(':host { --fs-accent: #111; }');
    expect(writes).toBe(1);

    setUserThemeCss(':host { --fs-accent: #222; }');
    setUserThemeCss(':host { --fs-accent: #222; }');
    expect(writes).toBe(2);

    setUserThemeCss(':host { --fs-accent: #333; }');
    expect(writes).toBe(3);
  });

  function mockComputedBg(readBg: () => string) {
    return vi.spyOn(globalThis, 'getComputedStyle').mockImplementation(
      () =>
        ({
          getPropertyValue: (name: string) => (name === '--fs-background' ? readBg() : ''),
        }) as CSSStyleDeclaration,
    );
  }

  it('syncs data-fs-brand-scheme after paint without forcing synchronous getComputedStyle on mount or theme switches', async () => {
    let surfaceBg = '#ffffff';
    const computedSpy = mockComputedBg(() => surfaceBg);

    try {
      const shadow = show();
      const host = shadow.host as HTMLElement;
      // Must not force synchronous style recalc during mount.
      expect(computedSpy).not.toHaveBeenCalled();

      await vi.waitFor(() => {
        expect(host.getAttribute('data-fs-brand-scheme')).toBe('light');
      });

      // Flip host appearance (e.g. Facebook toggles `.__fb-dark-mode` on `<html>`).
      surfaceBg = '#242526';
      document.documentElement.classList.add('__fb-dark-mode');
      await vi.waitFor(() => {
        expect(host.getAttribute('data-fs-brand-scheme')).toBe('dark');
      });

      // Switching to a light user theme defers the computed-style read until after paint.
      computedSpy.mockClear();
      surfaceBg = '#f4efe6';
      setUserThemeCss(':host { --fs-background: #f4efe6; }');
      expect(computedSpy).not.toHaveBeenCalled();
      await vi.waitFor(() => {
        expect(host.getAttribute('data-fs-brand-scheme')).toBe('light');
      });

      // Unresolved computed values clear the attribute so CSS fallbacks take over.
      surfaceBg = '';
      setUserThemeCss(':host { --fs-background: var(--unresolved); }');
      await vi.waitFor(() => {
        expect(host.hasAttribute('data-fs-brand-scheme')).toBe(false);
      });
    } finally {
      document.documentElement.classList.remove('__fb-dark-mode');
      computedSpy.mockRestore();
    }
  });

  it('waits for DOMContentLoaded before reading computed styles when mounted while document is loading', async () => {
    const readyStateDesc = Object.getOwnPropertyDescriptor(document, 'readyState');
    const computedSpy = mockComputedBg(() => '#18191a');
    Object.defineProperty(document, 'readyState', {
      configurable: true,
      get: () => 'loading',
    });

    try {
      const shadow = show();
      const host = shadow.host as HTMLElement;
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(computedSpy).not.toHaveBeenCalled();
      expect(host.hasAttribute('data-fs-brand-scheme')).toBe(false);

      Object.defineProperty(document, 'readyState', {
        configurable: true,
        get: () => 'interactive',
      });
      document.dispatchEvent(new Event('DOMContentLoaded'));

      await vi.waitFor(() => {
        expect(host.getAttribute('data-fs-brand-scheme')).toBe('dark');
      });
    } finally {
      if (readyStateDesc) {
        Object.defineProperty(document, 'readyState', readyStateDesc);
      } else {
        Reflect.deleteProperty(document, 'readyState');
      }
      computedSpy.mockRestore();
    }
  });

  it('cancels pending brand-scheme syncs when the last shadow host unmounts before paint', async () => {
    const computedSpy = mockComputedBg(() => '#ffffff');

    try {
      show();
      act(() => unmount?.());
      unmount = undefined;
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(computedSpy).not.toHaveBeenCalled();
    } finally {
      computedSpy.mockRestore();
    }
  });

  it('re-arms for the next paint when styles change during the post-paint macrotask gap', () => {
    vi.useFakeTimers();
    let surfaceBg = '#ffffff';
    const computedSpy = mockComputedBg(() => surfaceBg);
    const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    });
    const cancelRafSpy = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id) => {
      const index = rafQueue.findIndex((entry) => entry.id === id);
      if (index !== -1) {
        rafQueue.splice(index, 1);
      }
    });

    try {
      const shadow = show();
      const host = shadow.host as HTMLElement;
      expect(rafQueue).toHaveLength(1);
      expect(computedSpy).not.toHaveBeenCalled();

      // Run the first rAF: it must only queue the post-paint macrotask, not read computed style.
      const firstFrame = rafQueue.shift()!;
      firstFrame.cb(16);
      expect(computedSpy).not.toHaveBeenCalled();

      // Dirty styles during the post-paint macrotask gap: must cancel the queued timer and re-arm rAF.
      surfaceBg = '#18191a';
      setUserThemeCss(':host { --fs-background: #18191a; }');
      expect(rafQueue).toHaveLength(1);

      // Advancing timers before the second rAF must NOT run the cancelled first-frame macrotask.
      vi.advanceTimersByTime(10);
      expect(computedSpy).not.toHaveBeenCalled();
      expect(host.hasAttribute('data-fs-brand-scheme')).toBe(false);

      // Run the second rAF and its post-paint macrotask: style read runs once with the latest value.
      const secondFrame = rafQueue.shift()!;
      secondFrame.cb(32);
      expect(computedSpy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(0);
      expect(computedSpy).toHaveBeenCalledTimes(1);
      expect(host.getAttribute('data-fs-brand-scheme')).toBe('dark');
    } finally {
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
      computedSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
