import { act, cleanup, render, screen, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createNerdStatsClient,
  formatScrollDistance,
  localDateKey,
  NERD_STATS_PREFS_KEY,
  nerdStatsStorageKey,
} from '../../core/nerd-stats';
import { inMemoryStore } from '../../core/testing';
import { NerdStatsPanelView, nerdStatsPanel } from './nerd-stats-panel';

afterEach(cleanup);

describe('NerdStatsPanelView', () => {
  it('renders telemetry, switches scope & units, converts absurd units, copies receipt, and resets with confirmation', async () => {
    const today = localDateKey();
    const store = inMemoryStore({
      [nerdStatsStorageKey('facebook')]: {
        itemsSeen: 240,
        itemsHidden: 80,
        adsBlocked: 55,
        suggestedHidden: 15,
        customHidden: 10,
        scrollPixels: 120_000,
        peakScrollSpeedPxPerSec: 4200,
        nightOwlHidden: 6,
        activeSeconds: 420,
        sessions: 4,
        firstSeenAt: Date.now() - 86_400_000 * 3,
        lastActiveAt: Date.now(),
        daily: { [today]: { hidden: 80, ads: 55, seen: 240 } },
      },
      [nerdStatsStorageKey('x')]: {
        itemsSeen: 100,
        itemsHidden: 25,
        adsBlocked: 20,
        suggestedHidden: 5,
        customHidden: 0,
        scrollPixels: 40_000,
        peakScrollSpeedPxPerSec: 1800,
        nightOwlHidden: 0,
        activeSeconds: 120,
        sessions: 2,
        firstSeenAt: Date.now() - 86_400_000,
        lastActiveAt: Date.now(),
        daily: { [today]: { hidden: 25, ads: 20, seen: 100 } },
      },
    });

    const client = createNerdStatsClient(store, { flushDelayMs: 50 });
    await client.load();

    const notify = vi.fn();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const { container } = render(
      <NerdStatsPanelView client={client} currentSiteId="facebook" notify={notify} />,
    );

    // Combined totals across Facebook + X: 105 hidden, 75 ads, 340 seen, Signal Purity 69.1%.
    const kpiGroup = within(screen.getByRole('group', { name: 'Key telemetry counters' }));
    expect(kpiGroup.getByText('105')).toBeTruthy();
    expect(kpiGroup.getByText('75')).toBeTruthy();
    expect(kpiGroup.getByText('340')).toBeTruthy();
    expect(kpiGroup.getByText('69.1%')).toBeTruthy();
    expect(screen.getByText(/^LVL \d+$/)).toBeTruthy();

    // Clicking "View progression" reveals the 10-rank lab ladder with eclipsed, current, and upcoming ranks.
    await userEvent.click(screen.getByRole('button', { name: /View progression/ }));
    const ladder = within(screen.getByRole('region', { name: 'Rank progression ladder' }));
    expect(ladder.getByText('2 / 10 ranks reached')).toBeTruthy();
    expect(ladder.getByText('Lab Intern')).toBeTruthy();
    expect(ladder.getByText('✓ Eclipsed')).toBeTruthy();
    expect(ladder.getByText('Field Technician')).toBeTruthy();
    expect(ladder.getByText('Current')).toBeTruthy();
    expect(ladder.getByText('Supreme Architect of Silence')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Hide progression/ }));
    expect(screen.queryByRole('region', { name: 'Rank progression ladder' })).toBeNull();

    expect(screen.getByText(/Noisiest: Facebook/)).toBeTruthy();
    expect(screen.getByText(/Ad Boss/)).toBeTruthy();
    expect(screen.getByRole('img', { name: '14-day hidden items activity chart' })).toBeTruthy();

    // Platform Noise Leaderboard appears above the Scroll-Odometer card.
    const platformsCard = container.querySelector('[data-fs-jump-id="ns-platforms"]');
    const odometerCard = container.querySelector('[data-fs-jump-id="ns-odometer"]');
    expect(platformsCard && odometerCard).toBeTruthy();
    expect(
      platformsCard!.compareDocumentPosition(odometerCard!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Hovering a stacked bar segment on the Platform Noise Leaderboard reveals its breakdown tooltip.
    const fbRow = screen.getByRole('button', { name: 'Inspect Facebook stats' });
    const fbAdsSegment = fbRow.querySelector('.ns-bar-ads') as HTMLElement;
    const fbSuggestedSegment = fbRow.querySelector('.ns-bar-suggested') as HTMLElement;
    await userEvent.hover(fbAdsSegment);
    expect(within(fbRow).getByRole('tooltip').textContent).toContain('Ads · 55 (69%)');
    await userEvent.hover(fbSuggestedSegment);
    expect(within(fbRow).getByRole('tooltip').textContent).toContain('Suggested · 15 (19%)');
    await userEvent.unhover(fbSuggestedSegment);
    expect(within(fbRow).queryByRole('tooltip')).toBeNull();

    // The drum cells spell the formatted distance exactly, and the raw pixel count stays on the bezel.
    const odometer = within(odometerCard as HTMLElement);
    const digits = container.querySelector('.ns-odometer-digits');
    expect(digits?.textContent).toBe(formatScrollDistance(160_000, 'imperial'));
    expect(odometer.getByText(`${(160_000).toLocaleString()} px`)).toBeTruthy();

    // Desktop trip-computer pods reflect scroll speed, mouse wheel spins, and ad spacing.
    expect(odometer.getByText('Speed class: Caffeine Flick')).toBeTruthy();
    expect(container.querySelectorAll('.ns-gauge-seg[data-lit="true"]')).toHaveLength(3);
    expect(odometer.getByText('67 revs')).toBeTruthy();
    expect(odometer.getByText('1,600 wheel clicks (~100 px)')).toBeTruthy();
    expect(odometer.getByText(/\/ ad$/)).toBeTruthy();

    // Switch absurd unit chips to Titanics and Raccoons; the tape note tracks the next benchmark.
    await userEvent.click(screen.getByRole('button', { name: /Titanics/ }));
    expect(container.querySelector('.ns-odometer-absurd')?.textContent).toContain('Titanic');
    expect(odometer.getByText('15% of the way to your first Titanic')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Raccoons/ }));
    expect(container.querySelector('.ns-odometer-absurd')?.textContent).toContain('raccoons');
    expect(odometer.getByText('44 to go until 100 raccoons')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Surprise me/i })).toBeNull();

    // Evolving Mastery Trophy Case shows 12 feats, Mastery Stars, Next Up spotlight, and Unlocked/Locked filtering.
    expect(screen.getByText(/★ 4 Mastery/)).toBeTruthy();
    expect(screen.getByText(/4 \/ 12 feats/)).toBeTruthy();
    expect(screen.getByLabelText('Closest next milestone')).toBeTruthy();
    expect(container.querySelector('.ns-trophy-endless')).toBeNull();
    const trophyFilterGroup = within(screen.getByRole('group', { name: 'Filter trophies' }));
    await userEvent.click(trophyFilterGroup.getByRole('button', { name: 'Unlocked' }));
    expect(container.querySelectorAll('.ns-trophy')).toHaveLength(4);
    await userEvent.click(trophyFilterGroup.getByRole('button', { name: 'All' }));
    expect(container.querySelectorAll('.ns-trophy')).toHaveLength(12);

    // Switch unit system to Metric and verify persistence.
    await userEvent.click(screen.getByRole('button', { name: 'km / m' }));
    await vi.waitFor(async () => {
      expect(await store.get(NERD_STATS_PREFS_KEY)).toEqual({ unitSystem: 'metric' });
    });
    await vi.waitFor(() => {
      expect(digits?.textContent).toBe(formatScrollDistance(160_000, 'metric'));
    });

    // Switch scope to X (Twitter) by clicking its leaderboard row.
    await userEvent.click(screen.getByRole('button', { name: 'Inspect X (Twitter) stats' }));
    expect(kpiGroup.getByText('25')).toBeTruthy();
    expect(kpiGroup.getByText('20')).toBeTruthy();

    // Preview and copy the kitschy thermal receipt.
    await userEvent.click(screen.getByRole('button', { name: /Preview receipt/ }));
    expect(screen.getByLabelText('Thermal nerd receipt preview').textContent).toContain(
      'FEED SANITY · NERD RECEIPT',
    );
    await userEvent.click(screen.getByRole('button', { name: /Copy Receipt/ }));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('Nerd Receipt copied to clipboard!');

    // Live updates from incoming telemetry re-render automatically after microtask batching.
    await act(async () => {
      client.record('x', { itemsSeen: 5, itemsHidden: 3, adsBlocked: 3 });
      await Promise.resolve();
    });
    expect(kpiGroup.getByText('28')).toBeTruthy();

    // Two-step confirmation reset for X only.
    await userEvent.click(screen.getByRole('button', { name: 'Reset X (Twitter)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm reset' }));
    await vi.waitFor(() => {
      expect(client.getSite('x').itemsHidden).toBe(0);
    });
    expect(client.getSite('facebook').itemsHidden).toBe(80);

    // Panel wrapper exposes compact sidebar badge & searchable Command Jump items.
    const panel = nerdStatsPanel(client, 'facebook');
    await panel.ready;
    expect(panel.badge?.()).toBe('80');
    expect(panel.searchItems?.().length).toBeGreaterThanOrEqual(5);

    client.dispose();
  });

  it('handles clipboard rejection and storage reset errors gracefully without unhandled rejections', async () => {
    const base = inMemoryStore({
      [nerdStatsStorageKey('facebook')]: { itemsSeen: 10, itemsHidden: 4, adsBlocked: 2 },
    });
    const failingStore = {
      ...base,
      set: vi.fn(async () => {
        throw new Error('storage quota exceeded');
      }),
    };
    const client = createNerdStatsClient(failingStore, { flushDelayMs: 50 });
    await client.load();

    const notify = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });

    render(<NerdStatsPanelView client={client} currentSiteId="facebook" notify={notify} />);

    // Clipboard failure opens the receipt preview and notifies the user.
    await userEvent.click(screen.getByRole('button', { name: /Copy Receipt/ }));
    expect(screen.getByLabelText('Thermal nerd receipt preview')).toBeTruthy();
    expect(notify).toHaveBeenCalledWith('Clipboard blocked — copy your receipt below.');

    // Storage failure on reset is caught cleanly and reported via toast.
    await userEvent.click(screen.getByRole('button', { name: 'Reset all stats' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm reset' }));
    await vi.waitFor(() => {
      expect(notify).toHaveBeenCalledWith('Could not reset Stats for Nerds.');
    });

    client.dispose();
  });
});
