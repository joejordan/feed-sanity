import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDisplayModeSync } from './display-mode';
import { SET_DISPLAY_MODE } from './display-mode-page';

function fakeBridge() {
  return { run: vi.fn(() => Promise.resolve({ applied: true })) };
}

describe('facebook/display-mode', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends only the settled polarity after quick changes', () => {
    vi.useFakeTimers();
    const bridge = fakeBridge();
    const sync = createDisplayModeSync(bridge, 150);

    sync.set('dark');
    sync.set('light');
    sync.set('dark');
    vi.advanceTimersByTime(149);
    expect(bridge.run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(bridge.run).toHaveBeenCalledTimes(1);
    expect(bridge.run).toHaveBeenCalledWith(SET_DISPLAY_MODE, { mode: 'dark' });
  });

  it('skips repeats and an initial Site Default, but restores after a theme', () => {
    vi.useFakeTimers();
    const bridge = fakeBridge();
    const sync = createDisplayModeSync(bridge, 150);

    sync.set(null);
    vi.runAllTimers();
    expect(bridge.run).not.toHaveBeenCalled();

    sync.set('light');
    vi.runAllTimers();
    sync.set('light');
    vi.runAllTimers();
    expect(bridge.run).toHaveBeenCalledTimes(1);

    sync.set(null);
    vi.runAllTimers();
    expect(bridge.run).toHaveBeenLastCalledWith(SET_DISPLAY_MODE, { mode: null });
  });

  it('sends a repeat of a request that failed', async () => {
    vi.useFakeTimers();
    const bridge = fakeBridge();
    bridge.run.mockImplementationOnce(() => Promise.reject(new Error('unavailable')));
    const sync = createDisplayModeSync(bridge, 150);

    sync.set('dark');
    await vi.runAllTimersAsync();
    sync.set('dark');
    await vi.runAllTimersAsync();

    expect(bridge.run).toHaveBeenCalledTimes(2);
  });

  it('drops pending changes once disposed', () => {
    vi.useFakeTimers();
    const bridge = fakeBridge();
    const sync = createDisplayModeSync(bridge, 150);

    sync.set('dark');
    sync.dispose();
    sync.set('light');
    vi.runAllTimers();

    expect(bridge.run).not.toHaveBeenCalled();
  });
});
