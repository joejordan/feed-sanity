import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Filter } from '../../core/filter-types';
import { ContentShieldTracker } from '../../core/content-signals';
import { Options } from '../../core/options';
import { SavedData } from '../../core/saved';
import { inMemoryStore } from '../../core/testing';
import { buildContentShieldOptionSpecs } from '../../features/shared/content-shields';
import {
  IG_POST_SHIELD_KEYS,
  INSTAGRAM_CONTENT_SHIELDS_CONFIG,
} from '../../sites/instagram/content-shields';
import { INSTAGRAM_FILTER_SCHEMA } from '../../sites/instagram/filter-schema';
import {
  TRUTHSOCIAL_CONTENT_SHIELDS_CONFIG,
  TS_POST_SHIELD_KEYS,
  TS_REPLIES_MATCH_POSTS_KEY,
  TS_REPLY_SHIELD_KEYS,
} from '../../sites/truthsocial/content-shields';
import { TRUTHSOCIAL_FILTER_SCHEMA } from '../../sites/truthsocial/filter-schema';
import { ContentShields } from './content-shields';
import { createFiltersPanel, SiteFiltersPanel } from './filters-panel';

afterEach(cleanup);

async function makeShieldOptions(initial: Record<string, unknown> = {}): Promise<Options> {
  const store = inMemoryStore({
    'v2/truthsocial/test/options': initial,
  });
  const options = new Options(store, 'v2/truthsocial/test/options');
  options.register({
    ...buildContentShieldOptionSpecs(TS_POST_SHIELD_KEYS, {
      section: 'Filtering',
      group: 'Feed Posts',
      nounSingular: 'post',
      nounPlural: 'posts',
    }),
    ...buildContentShieldOptionSpecs(TS_REPLY_SHIELD_KEYS, {
      section: 'Filtering',
      group: 'Replies',
      nounSingular: 'reply',
      nounPlural: 'replies',
    }),
    [TS_REPLIES_MATCH_POSTS_KEY]: {
      section: 'Filtering',
      group: 'Replies',
      hiddenInList: true,
      title: 'Use same shields as Feed Posts',
      description: 'Mirror Feed Posts shields for replies.',
      default: false,
    },
  });
  await options.load();
  return options;
}

describe('ContentShields', () => {
  it('applies presets with Undo, detects Custom edits, and shows live hidden counts', async () => {
    const user = userEvent.setup();
    const options = await makeShieldOptions();
    const tracker = new ContentShieldTracker();
    tracker.setScopeCount('posts', 7);

    let lastUndo: (() => void) | undefined;
    const notify = vi.fn((_msg: string, onUndo?: () => void) => {
      lastUndo = onUndo;
    });

    render(
      <ContentShields
        config={TRUTHSOCIAL_CONTENT_SHIELDS_CONFIG}
        options={options}
        shieldTracker={tracker}
        notify={notify}
      />,
    );

    expect(screen.getByText(/Allowing all organic posts/i)).toBeTruthy();
    expect(screen.getByText('7 hidden here')).toBeTruthy();

    // Apply Anti-Spam preset
    await user.click(screen.getByRole('button', { name: /Anti-Spam/i }));
    await waitFor(() => {
      expect(options.get(TS_POST_SHIELD_KEYS.mediaMode)).toBe('media-only');
      expect(options.get(TS_POST_SHIELD_KEYS.hideTagOnly)).toBe(true);
      expect(options.get(TS_POST_SHIELD_KEYS.limitMentions)).toBe(true);
      expect(options.get(TS_POST_SHIELD_KEYS.emojiMode)).toBe('emoji-only');
    });
    expect(notify).toHaveBeenCalledWith(
      'Applied Anti-Spam shields to Feed Posts',
      expect.any(Function),
    );
    expect(screen.getByText(/Hiding posts with media-only/i)).toBeTruthy();

    // Custom edit switches badge to Custom
    await user.click(screen.getByRole('button', { name: 'External' }));
    await waitFor(() => {
      expect(options.get(TS_POST_SHIELD_KEYS.linkMode)).toBe('external');
      expect(screen.getByText('Custom')).toBeTruthy();
    });

    // Undo restores the previous Clean preset state
    lastUndo?.();
    await waitFor(() => {
      expect(options.get(TS_POST_SHIELD_KEYS.mediaMode)).toBe('allow');
      expect(options.get(TS_POST_SHIELD_KEYS.linkMode)).toBe('allow');
      expect(options.get(TS_POST_SHIELD_KEYS.hideTagOnly)).toBe(false);
    });
  });

  it('switches between Feed Posts and Replies scopes and supports match-posts inheritance & copy-detach', async () => {
    const user = userEvent.setup();
    const options = await makeShieldOptions({
      [TS_POST_SHIELD_KEYS.mediaMode]: 'media-only',
      [TS_POST_SHIELD_KEYS.linkMode]: 'external',
      [TS_REPLIES_MATCH_POSTS_KEY]: true,
    });
    const notify = vi.fn();

    render(
      <ContentShields
        config={TRUTHSOCIAL_CONTENT_SHIELDS_CONFIG}
        options={options}
        notify={notify}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Replies/i }));
    expect(screen.getByText('Synced')).toBeTruthy();
    expect(screen.getByText(/Hiding replies with media-only · external links/i)).toBeTruthy();

    // Clicking "Customize replies separately" copies Feed Posts state into Replies and disables inheritance
    await user.click(screen.getByRole('button', { name: /Customize replies separately/i }));
    await waitFor(() => {
      expect(options.get(TS_REPLIES_MATCH_POSTS_KEY)).toBe(false);
      expect(options.get(TS_REPLY_SHIELD_KEYS.mediaMode)).toBe('media-only');
      expect(options.get(TS_REPLY_SHIELD_KEYS.linkMode)).toBe('external');
    });
    expect(notify).toHaveBeenCalledWith(
      'Copied Feed Posts shields into Replies',
      expect.any(Function),
    );
  });

  it('updates mention limit stepper, emoji limit stepper, min words stepper, and muted words drawer', async () => {
    const user = userEvent.setup();
    const options = await makeShieldOptions();

    render(<ContentShields config={TRUTHSOCIAL_CONTENT_SHIELDS_CONFIG} options={options} />);

    // Enable @mention spam and raise threshold from 4 -> 5
    await user.click(screen.getByLabelText('Block @mention spam'));
    await waitFor(() => {
      expect(options.get(TS_POST_SHIELD_KEYS.limitMentions)).toBe(true);
    });
    await user.click(screen.getByRole('button', { name: 'Increase Maximum @mentions per post' }));
    await waitFor(() => {
      expect(options.get(TS_POST_SHIELD_KEYS.maxMentions)).toBe(5);
    });

    // Switch Emojis to Limit and lower max from 3 -> 2
    await user.click(screen.getByRole('button', { name: 'Limit' }));
    await waitFor(() => {
      expect(options.get(TS_POST_SHIELD_KEYS.emojiMode)).toBe('limit');
    });
    await user.click(screen.getByRole('button', { name: 'Decrease Maximum emojis per post' }));
    await waitFor(() => {
      expect(options.get(TS_POST_SHIELD_KEYS.maxEmojis)).toBe(2);
    });

    // Raise Minimum written words from Off (0) -> 2
    const incWords = screen.getByRole('button', {
      name: 'Increase Minimum written words per post',
    });
    await user.click(incWords);
    await user.click(incWords);
    await waitFor(() => {
      expect(options.get(TS_POST_SHIELD_KEYS.minWords)).toBe(2);
    });

    // Expand Muted words drawer and save keywords
    await user.click(screen.getByRole('button', { name: /Muted words \(posts\)/i }));
    const textarea = screen.getByRole('textbox', { name: 'Muted words for posts' });
    fireEvent.input(textarea, { target: { value: 'crypto\nairdrop' } });
    await user.click(screen.getByRole('button', { name: 'Save words' }));
    await waitFor(() => {
      expect(options.get(TS_POST_SHIELD_KEYS.keywords ?? '')).toBe('crypto\nairdrop');
    });
  });

  it('integrates cleanly above Custom Filters in SiteFiltersPanel and hides while editing a rule', async () => {
    const user = userEvent.setup();
    const options = await makeShieldOptions();

    function Host() {
      const [filters, setFilters] = useState<Filter[]>([]);
      return (
        <SiteFiltersPanel
          value={filters}
          onChange={setFilters}
          options={options}
          schema={TRUTHSOCIAL_FILTER_SCHEMA}
          shields={TRUTHSOCIAL_CONTENT_SHIELDS_CONFIG}
        />
      );
    }

    render(<Host />);
    expect(screen.getByText('Content shields')).toBeTruthy();
    expect(screen.getByText(/Keep rules always override the shields above/i)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Create a new filter' }));
    expect(screen.queryByText('Content shields')).toBeNull();
  });

  it('indexes every Content Shields searchItem ID to a rendered data-fs-jump-id target', async () => {
    const store = inMemoryStore();
    const data = new SavedData(store, 'v2/truthsocial/test');
    const options = await makeShieldOptions();
    const panel = createFiltersPanel(data, TRUTHSOCIAL_FILTER_SCHEMA, {
      shields: TRUTHSOCIAL_CONTENT_SHIELDS_CONFIG,
    });
    await panel.ready;

    const { container } = render(
      <ContentShields config={TRUTHSOCIAL_CONTENT_SHIELDS_CONFIG} options={options} />,
    );
    const shieldItems = (panel.searchItems?.() ?? []).filter((item) =>
      item.id.startsWith('shield:'),
    );
    expect(shieldItems.map((item) => item.id)).toContain('shield:keywords');
    for (const item of shieldItems) {
      expect(container.querySelector(`[data-fs-jump-id="${item.id}"]`)).not.toBeNull();
    }
  });

  it('omits scope tabs and derives single-scope search copy for 1-scope sites like Instagram', async () => {
    const store = inMemoryStore();
    const options = new Options(store, 'v2/instagram/test/options');
    options.register(
      buildContentShieldOptionSpecs(IG_POST_SHIELD_KEYS, {
        section: 'Filtering',
        group: 'Content shields',
        nounSingular: 'post',
        nounPlural: 'posts',
      }),
    );
    await options.load();

    const data = new SavedData(store, 'v2/instagram/test');
    const panel = createFiltersPanel(data, INSTAGRAM_FILTER_SCHEMA, {
      shields: INSTAGRAM_CONTENT_SHIELDS_CONFIG,
    });
    await panel.ready;

    render(<ContentShields config={INSTAGRAM_CONTENT_SHIELDS_CONFIG} options={options} />);
    expect(screen.queryByRole('group', { name: 'Shield scope' })).toBeNull();
    expect(screen.getByText('Hide tag-only posts')).toBeTruthy();

    const tagOnlyItem = (panel.searchItems?.() ?? []).find((item) => item.id === 'shield:tag-only');
    expect(tagOnlyItem?.title).toBe('Hide tag-only posts');
  });
});
