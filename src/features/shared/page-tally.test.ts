import { describe, expect, it, vi } from 'vitest';
import { FilterHitTracker } from '../../core/filter-hits';
import { newCondition, newFilter } from '../../core/filter-types';
import { PageFilterTally } from './page-tally';

const rule = (word: string) =>
  newFilter({ name: `Hide ${word}`, conditions: [{ ...newCondition(), values: [word] }] });

describe('PageFilterTally', () => {
  it('migrates pending -> identified elements without double-counting and preserves ID totals across unmount', () => {
    const tracker = new FilterHitTracker();
    const tally = new PageFilterTally(tracker);
    const f1 = rule('spam');

    const el1 = document.createElement('div');
    const el2 = document.createElement('div');

    // Initially unidentified (pending): tracked by element.
    tally.setHidden(el1, null, true);
    tally.setMatches(el1, null, [f1]);
    expect(tally.count).toBe(1);
    expect(tracker.countFor(f1)).toBe(1);

    // ID resolves asynchronously: migrates cleanly off `el1` onto `'post-1'` without double-counting.
    tally.setHidden(el1, 'post-1', true);
    tally.setMatches(el1, 'post-1', [f1]);
    expect(tally.count).toBe(1);
    expect(tracker.countFor(f1)).toBe(1);

    // Unidentified el2 also hidden.
    tally.setHidden(el2, null, true);
    tally.setMatches(el2, null, [f1]);
    expect(tally.count).toBe(2);
    expect(tracker.countFor(f1)).toBe(2);

    // Unmounting `el1` (identified) keeps `'post-1'` counted while `el2` is still mounted.
    tally.unmount(el1);
    expect(tally.count).toBe(2);
    expect(tracker.countFor(f1)).toBe(2);
    // Unmounting `el2` (unidentified) drops its live fallback, leaving only `'post-1'`.
    tally.unmount(el2);
    expect(tally.count).toBe(1);
    expect(tracker.countFor(f1)).toBe(1);

    // Remounting `'post-1'` on a fresh DOM node deduplicates cleanly.
    const el1Remount = document.createElement('div');
    tally.setHidden(el1Remount, 'post-1', true);
    tally.setMatches(el1Remount, 'post-1', [f1]);
    expect(tally.count).toBe(1);
    expect(tracker.countFor(f1)).toBe(1);

    tally.clear();
    expect(tally.count).toBe(0);
    expect(tracker.countFor(f1)).toBe(0);
  });

  it('isolates multiple tallies sharing one FilterHitTracker and notifies once on clear()', () => {
    const tracker = new FilterHitTracker();
    const postsTally = new PageFilterTally(tracker);
    const repliesTally = new PageFilterTally(tracker);
    const f1 = rule('promo');

    const sharedEl = document.createElement('div');
    postsTally.setMatches(sharedEl, 'p-1', [f1]);
    repliesTally.setMatches(sharedEl, 'r-1', [f1]);
    repliesTally.setMatches(document.createElement('div'), 'r-2', [f1]);
    expect(tracker.countFor(f1)).toBe(3);

    const listener = vi.fn();
    const stop = tracker.onChange(listener);
    repliesTally.clear();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(tracker.countFor(f1)).toBe(1);
    stop();
  });

  it('tracks per-item hide reasons with element->ID migration and enforces FIFO maxIds cap', () => {
    const tracker = new FilterHitTracker();
    const tally = new PageFilterTally<'media' | 'short' | 'custom'>(tracker, 2);
    const f1 = rule('a');

    const el1 = document.createElement('div');
    const el2 = document.createElement('div');
    const el3 = document.createElement('div');

    tally.setHidden(el1, null, true, 'media');
    expect(tally.reasons.get(el1)).toBe('media');

    // Migrates el1 -> 'id-1' without leaving stale element reason behind.
    tally.setHidden(el1, 'id-1', true, 'short');
    expect(tally.reasons.has(el1)).toBe(false);
    expect(tally.reasons.get('id-1')).toBe('short');

    tally.setHidden(el2, 'id-2', true, 'custom');
    tally.setMatches(el1, 'id-1', [f1]);
    tally.setMatches(el2, 'id-2', [f1]);
    expect(tally.count).toBe(2);
    expect(tracker.countFor(f1)).toBe(2);

    // Adding a 3rd unique ID evicts oldest ('id-1') from hidden, reasons, and hit tokens.
    tally.setHidden(el3, 'id-3', true, 'media');
    tally.setMatches(el3, 'id-3', [f1]);
    expect(tally.count).toBe(2);
    expect(tally.reasons.has('id-1')).toBe(false);
    expect(tally.reasons.get('id-2')).toBe('custom');
    expect(tally.reasons.get('id-3')).toBe('media');
    expect(tracker.countFor(f1)).toBe(2);
  });
});
