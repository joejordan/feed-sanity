import { describe, expect, it, vi } from 'vitest';
import { FilterHitTracker } from '../../core/filter-hits';
import { newCondition, newFilter } from '../../core/filter-types';
import { normalizeScopeHideReason, ScopeLedger } from './page-tally';

const rule = (word: string) =>
  newFilter({ name: `Hide ${word}`, conditions: [{ ...newCondition(), values: [word] }] });

describe('ScopeLedger', () => {
  it('isolates multiple ledgers sharing one FilterHitTracker and notifies once on clearItems()', () => {
    const tracker = new FilterHitTracker();
    const postsLedger = new ScopeLedger(tracker);
    const repliesLedger = new ScopeLedger(tracker);
    const f1 = rule('promo');

    const sharedEl = document.createElement('div');
    postsLedger.setMatches(sharedEl, 'p-1', [f1]);
    repliesLedger.setMatches(sharedEl, 'r-1', [f1]);
    repliesLedger.setMatches(document.createElement('div'), 'r-2', [f1]);
    expect(tracker.countFor(f1)).toBe(3);

    const listener = vi.fn();
    const stop = tracker.onChange(listener);
    repliesLedger.clearItems();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(tracker.countFor(f1)).toBe(1);
    stop();
  });
  it('maintains O(1) bucketCounts, shieldCount, aux channels, FIFO eviction, and dirty state', () => {
    const tracker = new FilterHitTracker();
    const f1 = rule('spam');
    const ledger = new ScopeLedger(tracker, {
      maxIds: 2,
      isShieldReason: (reason) => reason === 'media-only' || reason === 'external-link',
    });

    const el1 = document.createElement('div');
    const el2 = document.createElement('div');
    const el3 = document.createElement('div');

    expect(ledger.version).toBe(0);
    ledger.setItem(el1, null, 'media-only');
    expect(ledger.version).toBe(1);
    expect(ledger.totalCount).toBe(1);
    expect(ledger.shieldCount).toBe(1);
    expect(ledger.bucketCounts.get('media')).toBe(1);
    const v1 = ledger.version;
    ledger.setItem(el1, null, 'media-only');
    expect(ledger.version).toBe(v1);

    // Migrate el1 -> stable ID with updated reason.
    ledger.setItem(el1, 'p-1', 'external-link');
    ledger.setMatches(el1, 'p-1', [f1]);
    expect(ledger.version).toBeGreaterThan(v1);
    expect(ledger.reasons.has(el1)).toBe(false);
    expect(ledger.bucketCounts.get('media')).toBeUndefined();
    expect(ledger.bucketCounts.get('links')).toBe(1);
    expect(ledger.shieldCount).toBe(1);

    // Unmount preserves stable ID entry.
    ledger.unmount(el1);
    expect(ledger.itemCount).toBe(1);
    expect(ledger.shieldCount).toBe(1);
    expect(tracker.countFor(f1)).toBe(1);

    // Auxiliary noise channel contributes to totalCount & bucketCounts without inflating shieldCount.
    expect(ledger.setAuxCount('ad-slots', 2, 'ad')).toBe(true);
    expect(ledger.setAuxCount('ad-slots', 2, 'ad')).toBe(false);
    expect(ledger.setAuxCount('bad-nan', Number.NaN, 'ad')).toBe(false);
    expect(ledger.totalCount).toBe(3);
    expect(ledger.auxCount).toBe(2);
    expect(ledger.shieldCount).toBe(1);
    expect(ledger.bucketCounts.get('ads')).toBe(2);

    // FIFO eviction removes oldest item, its bucket, its shieldCount, and its hit token.
    ledger.setItem(el2, 'p-2', 'custom');
    ledger.setItem(el3, 'p-3', 'ad');
    expect(ledger.itemCount).toBe(2);
    expect(ledger.reasons.has('p-1')).toBe(false);
    expect(ledger.shieldCount).toBe(0);
    expect(ledger.bucketCounts.get('links')).toBeUndefined();
    expect(ledger.bucketCounts.get('rules')).toBe(1);
    expect(ledger.bucketCounts.get('ads')).toBe(3);
    expect(tracker.countFor(f1)).toBe(0);

    // clearItems() preserves auxiliary channels while clearing item tallies.
    ledger.clearItems();
    expect(ledger.itemCount).toBe(0);
    expect(ledger.auxCount).toBe(2);
    expect(ledger.totalCount).toBe(2);
    expect(ledger.bucketCounts.get('ads')).toBe(2);
    expect(ledger.bucketCounts.get('rules')).toBeUndefined();

    // clearAll() clears auxiliary channels as well.
    ledger.clearAll();
    expect(ledger.totalCount).toBe(0);
    expect(ledger.bucketCounts.size).toBe(0);
  });

  it('handles in-place reason updates, clearing to null, unidentified unmount, aux channel zeroing, and normalizeScopeHideReason', () => {
    const tracker = new FilterHitTracker();
    const f1 = rule('noise');
    const ledger = new ScopeLedger(tracker, {
      isShieldReason: (reason) => reason === 'media-only',
    });

    const el1 = document.createElement('div');
    const elLive = document.createElement('div');

    // In-place reason update on the same stable ID adjusts bucketCounts & shieldCount accurately.
    ledger.setItem(el1, 'p-1', 'media-only');
    expect(ledger.shieldCount).toBe(1);
    expect(ledger.bucketCounts.get('media')).toBe(1);

    ledger.setItem(el1, 'p-1', 'custom');
    expect(ledger.shieldCount).toBe(0);
    expect(ledger.bucketCounts.get('media')).toBeUndefined();
    expect(ledger.bucketCounts.get('rules')).toBe(1);

    // Clearing to null removes entry & bumps version; repeating null is a no-op.
    const vBeforeClear = ledger.version;
    ledger.setItem(el1, 'p-1', null);
    expect(ledger.itemCount).toBe(0);
    expect(ledger.bucketCounts.size).toBe(0);
    expect(ledger.version).toBe(vBeforeClear + 1);
    ledger.setItem(el1, 'p-1', null);
    expect(ledger.version).toBe(vBeforeClear + 1);

    // Unidentified live element drops reasons, shieldCount, and hit tokens on unmount.
    ledger.setItem(elLive, null, 'media-only');
    ledger.setMatches(elLive, null, [f1]);
    expect(ledger.itemCount).toBe(1);
    expect(ledger.shieldCount).toBe(1);
    expect(tracker.countFor(f1)).toBe(1);

    ledger.unmount(elLive);
    expect(ledger.itemCount).toBe(0);
    expect(ledger.shieldCount).toBe(0);
    expect(ledger.bucketCounts.size).toBe(0);
    expect(tracker.countFor(f1)).toBe(0);

    // Auxiliary channel updates, reason swaps, clamping, and zero-removal.
    expect(ledger.setAuxCount('slots', 2.9, 'ad')).toBe(true);
    expect(ledger.bucketCounts.get('ads')).toBe(2);
    expect(ledger.setAuxCount('slots', 1, 'suggested')).toBe(true);
    expect(ledger.bucketCounts.get('ads')).toBeUndefined();
    expect(ledger.bucketCounts.get('suggested')).toBe(1);
    expect(ledger.setAuxCount('slots', -5, 'suggested')).toBe(true);
    expect(ledger.auxCount).toBe(0);
    expect(ledger.bucketCounts.size).toBe(0);
    expect(ledger.setAuxCount('slots', 0, 'suggested')).toBe(false);

    // normalizeScopeHideReason rejects unknown/prototype/non-string values cleanly.
    expect(normalizeScopeHideReason('ad')).toBe('ad');
    expect(normalizeScopeHideReason('toString')).toBe('extra');
    expect(normalizeScopeHideReason('__proto__')).toBe('extra');
    expect(normalizeScopeHideReason(true)).toBe('extra');
    expect(normalizeScopeHideReason(null)).toBe('extra');
  });
});
