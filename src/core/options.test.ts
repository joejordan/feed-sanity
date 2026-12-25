import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { extensionStore } from '../platform/extension-store';
import { Options, watchOptionChange } from './options';
import { Scope } from './scope';

const specs = {
  greeting: { section: 'General', title: 'Greeting', description: '', default: 'hello' },
  enabled: { section: 'General', title: 'Enabled', description: '', default: false },
};

function newOptions(): Options {
  const options = new Options(extensionStore, '42/options');
  options.register(specs);
  return options;
}

describe('Options', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  it('reads the default when nothing was saved', async () => {
    const options = newOptions();
    await options.load();
    expect(options.get('greeting')).toBe('hello');
    expect(options.get('enabled')).toBe(false);
  });

  it('reads saved values in place of defaults', async () => {
    await browser.storage.local.set({ '42/options': { greeting: 'hi' } });
    const options = newOptions();
    await options.load();
    expect(options.get('greeting')).toBe('hi');
    expect(options.get('enabled')).toBe(false);
  });

  it('saves a changed value under its storage key', async () => {
    const options = newOptions();
    await options.load();
    await options.set('enabled', true);
    expect(await browser.storage.local.get('42/options')).toEqual({
      '42/options': { enabled: true },
    });
  });

  it('calls a watcher with the current value and with each change until stopped', async () => {
    const options = newOptions();
    await options.load();
    const listener = vi.fn();
    const stop = options.watch('greeting', listener);
    await options.set('greeting', 'hey');
    stop();
    await options.set('greeting', 'yo');
    expect(listener.mock.calls).toEqual([['hello'], ['hey']]);
  });

  it('still saves and tells the other watchers when one watcher throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const options = newOptions();
    await options.load();
    const later = vi.fn();
    options.watch('greeting', (value) => {
      if (value !== 'hello') {
        throw new Error('selector not found');
      }
    });
    options.watch('greeting', later);
    await options.set('greeting', 'hey');
    expect(later).toHaveBeenLastCalledWith('hey');
    expect(await browser.storage.local.get('42/options')).toEqual({
      '42/options': { greeting: 'hey' },
    });
  });

  it('stops telling watchers a value that one of them has already replaced', async () => {
    const options = newOptions();
    await options.load();
    options.watch('greeting', (value) => {
      if (value === 'hey') {
        void options.set('greeting', 'HEY');
      }
    });
    const later = vi.fn();
    options.watch('greeting', later);
    await options.set('greeting', 'hey');
    expect(later.mock.calls).toEqual([['hello'], ['HEY']]);
  });

  it('follows a value saved by another tab', async () => {
    const options = newOptions();
    await options.load();
    const listener = vi.fn();
    options.watch('greeting', listener);
    await browser.storage.local.set({ '42/options': { greeting: 'hi', enabled: true } });
    expect(listener.mock.calls).toEqual([['hello'], ['hi']]);

    // A save made here keeps what the other tab saved.
    await options.set('greeting', 'hey');
    expect(await browser.storage.local.get('42/options')).toEqual({
      '42/options': { greeting: 'hey', enabled: true },
    });

    await browser.storage.local.remove('42/options');
    expect(listener).toHaveBeenLastCalledWith('hello');
    expect(options.get('enabled')).toBe(false);
  });

  it('keeps a value set here when the report of an older save arrives late', async () => {
    const options = newOptions();
    await options.load();
    await options.set('greeting', 'hey');
    await options.set('enabled', true);
    const listener = vi.fn();
    options.watch('enabled', listener);
    // The first save's report, as storage would deliver it after the second.
    await fakeBrowser.storage.onChanged.trigger(
      { '42/options': { oldValue: undefined, newValue: { greeting: 'hey' } } },
      'local',
    );
    expect(options.get('enabled')).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('reads the default when the saved value has the wrong type', async () => {
    await browser.storage.local.set({ '42/options': { greeting: 5, enabled: 'yes' } });
    const options = newOptions();
    await options.load();
    expect(options.get('greeting')).toBe('hello');
    expect(options.get('enabled')).toBe(false);
  });

  it('starts from nothing saved when the store holds something other than an object', async () => {
    await browser.storage.local.set({ '42/options': 'corrupt' });
    const options = newOptions();
    await options.load();
    expect(options.get('greeting')).toBe('hello');
    await options.set('greeting', 'hey');
    expect(await browser.storage.local.get('42/options')).toEqual({
      '42/options': { greeting: 'hey' },
    });
  });

  it('does nothing when the value is unchanged', async () => {
    const options = newOptions();
    await options.load();
    const listener = vi.fn();
    options.watch('greeting', listener);
    await options.set('greeting', 'hello');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(await browser.storage.local.get('42/options')).toEqual({});
  });

  it('lists every option in the order registered', () => {
    const options = newOptions();
    const more = { size: { section: 'Advanced', title: 'Size', description: '', default: 3 } };
    options.register(more);

    expect(options.list()).toEqual([
      ['greeting', specs.greeting],
      ['enabled', specs.enabled],
      ['size', more.size],
    ]);
  });

  it('settles loaded once the saved values are read', async () => {
    const options = newOptions();
    let loaded = false;
    void options.loaded.then(() => {
      loaded = true;
    });
    await Promise.resolve();
    expect(loaded).toBe(false);

    await options.load();
    await options.loaded;
    expect(loaded).toBe(true);
  });

  it('rejects an option key that two features both define', () => {
    const options = newOptions();
    expect(() => options.register({ greeting: specs.greeting })).toThrow(/defined twice/);
  });

  describe('with choices', () => {
    const feed = {
      section: 'General',
      title: 'Feed',
      description: '',
      default: 'home',
      choices: [
        { value: 'home', label: 'Home' },
        { value: 'friends', label: 'Friends' },
      ],
    };

    it('reads a saved choice, and the default for a value that is not one', async () => {
      await browser.storage.local.set({ '42/options': { feed: 'friends' } });
      const options = newOptions();
      options.register({ feed });
      await options.load();
      expect(options.get('feed')).toBe('friends');

      await options.set('feed', 'gone');
      expect(options.get('feed')).toBe('home');
    });

    it('rejects a default that is not one of the choices', () => {
      const options = newOptions();
      expect(() => options.register({ feed: { ...feed, default: 'pages' } })).toThrow(
        /not one of its choices/,
      );
    });
  });

  it('rejects an unknown key', async () => {
    await browser.storage.local.set({ '42/options': { missing: 1 } });
    const options = newOptions();
    await options.load();
    expect(() => options.get('missing')).toThrow(/Unknown option/);
    await expect(options.set('missing', 1)).rejects.toThrow(/Unknown option/);
  });

  describe('setMany', () => {
    it('writes all changed keys in a single storage write and exposes full updated state to every watcher', async () => {
      const setSpy = vi.spyOn(extensionStore, 'set');
      const options = new Options(extensionStore, '42/options');
      options.register(specs);
      await options.load();

      const observed: Array<{ greeting: unknown; enabled: unknown }> = [];
      options.watch('greeting', () => {
        observed.push({ greeting: options.get('greeting'), enabled: options.get('enabled') });
      });
      options.watch('enabled', () => {
        observed.push({ greeting: options.get('greeting'), enabled: options.get('enabled') });
      });
      observed.length = 0;

      await options.setMany({ greeting: 'hi', enabled: true });

      expect(setSpy).toHaveBeenCalledTimes(1);
      expect(observed).toEqual([
        { greeting: 'hi', enabled: true },
        { greeting: 'hi', enabled: true },
      ]);
      expect(await browser.storage.local.get('42/options')).toEqual({
        '42/options': { greeting: 'hi', enabled: true },
      });
    });

    it('skips storage writes when every patched key is unchanged and rejects unknown keys without partial mutation', async () => {
      const setSpy = vi.spyOn(extensionStore, 'set');
      const options = new Options(extensionStore, '42/options');
      options.register(specs);
      await options.load();

      await options.setMany({ greeting: 'hello', enabled: false });
      expect(setSpy).not.toHaveBeenCalled();

      await expect(options.setMany({ greeting: 'changed', missing: 1 })).rejects.toThrow(
        /Unknown option/,
      );
      expect(options.get('greeting')).toBe('hello');
      expect(setSpy).not.toHaveBeenCalled();
    });

    it('avoids double-notifying on re-entrant watcher updates, isolates throwing watchers, and skips undefined entries', async () => {
      const options = newOptions();
      await options.load();

      const enabledValues: unknown[] = [];
      options.watch('greeting', (val) => {
        if (val === 'trigger') {
          void options.set('enabled', false);
        }
      });
      options.watch('greeting', () => {
        throw new Error('boom');
      });
      options.watch('enabled', (val) => {
        enabledValues.push(val);
      });
      enabledValues.length = 0;

      // `greeting` watcher re-entrantly flips `enabled` back to `false` during `setMany`.
      await options.setMany({ greeting: 'trigger', enabled: true });
      expect(enabledValues).toEqual([false]);
      expect(options.get('enabled')).toBe(false);

      // `undefined` patch entries are ignored while valid entries still persist.
      await options.setMany({ greeting: undefined, enabled: true });
      expect(options.get('greeting')).toBe('trigger');
      expect(options.get('enabled')).toBe(true);
    });
  });

  describe('watchOptionChange', () => {
    it('skips synchronous initial emit, forwards subsequent changes, handles async watch mocks, and respects scope disposal', async () => {
      const options = newOptions();
      await options.load();
      const scope = new Scope();
      const seen: unknown[] = [];

      watchOptionChange(options, scope, 'greeting', (val) => seen.push(val));
      expect(seen).toEqual([]);

      await options.set('greeting', 'next');
      expect(seen).toEqual(['next']);

      scope.dispose();
      await options.set('greeting', 'after-dispose');
      expect(seen).toEqual(['next']);

      // Already-disposed scope skips subscribing altogether.
      const disposedWatch = vi.fn(() => () => undefined);
      watchOptionChange({ watch: disposedWatch }, scope, 'greeting', () => undefined);
      expect(disposedWatch).not.toHaveBeenCalled();

      // Non-synchronous watch mock does not drop its first change.
      let asyncEmit: ((val: string) => void) | undefined;
      const asyncScope = new Scope();
      const asyncSeen: unknown[] = [];
      watchOptionChange(
        {
          watch: (_key, listener) => {
            asyncEmit = listener as (val: string) => void;
            return () => undefined;
          },
        },
        asyncScope,
        'greeting',
        (val) => asyncSeen.push(val),
      );
      asyncEmit?.('first-async');
      expect(asyncSeen).toEqual(['first-async']);
      asyncScope.dispose();
    });
  });

  describe('migrate', () => {
    it('reads migrated values from legacy keys until overwritten, reacts to external legacy updates, and ignores invalid migrated values', async () => {
      await browser.storage.local.set({ '42/options': { legacy_flag: true } });
      const options = new Options(extensionStore, '42/options');
      options.register({
        mode: {
          section: 'General',
          title: 'Mode',
          description: '',
          default: 'off',
          choices: [
            { value: 'off', label: 'Off' },
            { value: 'on', label: 'On' },
          ],
          migrate: (saved) => {
            if (saved.legacy_flag === true) {
              return 'on';
            }
            if (saved.legacy_flag === 'bogus') {
              return 'invalid-choice';
            }
          },
        },
      });
      await options.load();

      expect(options.get('mode')).toBe('on');

      const seen: unknown[] = [];
      options.watch('mode', (val) => seen.push(val));
      expect(seen).toEqual(['on']);

      // External update clearing legacy key reverts to default and notifies watchers.
      await browser.storage.local.set({ '42/options': { legacy_flag: false } });
      expect(options.get('mode')).toBe('off');
      expect(seen).toEqual(['on', 'off']);

      // Invalid migrated value falls back to default.
      await browser.storage.local.set({ '42/options': { legacy_flag: 'bogus' } });
      expect(options.get('mode')).toBe('off');

      // Explicit set permanently overrides legacy keys.
      await browser.storage.local.set({ '42/options': { legacy_flag: true } });
      expect(options.get('mode')).toBe('on');
      await options.set('mode', 'off');
      expect(options.get('mode')).toBe('off');
      expect(await browser.storage.local.get('42/options')).toEqual({
        '42/options': { legacy_flag: true, mode: 'off' },
      });
    });

    it('keeps watchers synchronized when target and legacy keys change in the same external update', async () => {
      await browser.storage.local.set({
        '43/options': { mode: 'off', legacy_flag: true },
      });
      const options = new Options(extensionStore, '43/options');
      options.register({
        mode: {
          section: 'General',
          title: 'Mode',
          description: '',
          default: 'off',
          choices: [
            { value: 'off', label: 'Off' },
            { value: 'on', label: 'On' },
            { value: 'alt', label: 'Alt' },
          ],
          migrate: (saved) => (saved.legacy_flag === true ? 'on' : undefined),
        },
      });
      await options.load();

      const seen: unknown[] = [];
      options.watch('mode', (val) => seen.push(val));
      expect(seen).toEqual(['off']);

      // Simultaneous reset (`{ mode: 'off', legacy_flag: true } -> {}`) must NOT emit a transient `'on'`.
      await browser.storage.local.set({ '43/options': {} });
      expect(options.get('mode')).toBe('off');
      expect(seen).toEqual(['off']);

      // Overwriting `{ mode: 'alt' } -> { legacy_flag: true }` must deliver the final migrated `'on'`.
      await browser.storage.local.set({ '43/options': { mode: 'alt' } });
      expect(seen).toEqual(['off', 'alt']);
      await browser.storage.local.set({ '43/options': { legacy_flag: true } });
      expect(options.get('mode')).toBe('on');
      expect(seen).toEqual(['off', 'alt', 'on']);

      // Materializing `{ legacy_flag: true } -> { legacy_flag: false, mode: 'on' }` keeps the same
      // effective value and must NOT emit a duplicate notification.
      await browser.storage.local.set({
        '43/options': { legacy_flag: false, mode: 'on' },
      });
      expect(options.get('mode')).toBe('on');
      expect(seen).toEqual(['off', 'alt', 'on']);
    });
  });
});
