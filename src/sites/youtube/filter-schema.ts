// Filter editor vocabulary for YouTube video cards across Home, Subscriptions,
// Search, Channel grids, and the Watch related sidebar.

import type { FilterSchema } from '../../ui/filters/schema';
import { newAction, newCondition, newFilter } from '../../core/filter-types';
import {
  HIGHLIGHT_CSS,
  standardFilterActions,
  WEEKDAY_TARGET_OPTION,
} from '../../ui/filters/schema';

export const YOUTUBE_FILTER_SCHEMA: FilterSchema = {
  siteName: 'YouTube',
  itemSingular: 'video',
  itemPlural: 'videos',
  targetLabel: 'Part of the video card',
  selectorPlaceholder: 'e.g. ytd-ad-slot-renderer, yt-thumbnail-overlay-progress-bar-view-model',
  targets: [
    {
      value: 'text',
      label: 'Any card text',
      simpleLabel: 'Anything',
      primary: true,
      elementTest: true,
      group: 'Video details',
      placeholder: 'e.g. reaction, spoilers, drama',
    },
    {
      value: 'title',
      label: 'Video title',
      simpleLabel: 'Title',
      primary: true,
      group: 'Video details',
      placeholder: 'Words inside the video title',
    },
    {
      value: 'channel',
      label: 'Channel name',
      simpleLabel: 'Channel',
      primary: true,
      group: 'People & sources',
      placeholder: 'e.g. Channel name',
    },
    {
      value: 'status',
      label: 'Video status (live, mix, watched, playlist)',
      simpleLabel: 'Status',
      primary: true,
      list: true,
      group: 'Feed signals',
      placeholder: 'e.g. live, mix, watched, playlist',
    },
    {
      value: 'duration',
      label: 'Duration text',
      group: 'Video details',
      placeholder: 'e.g. 1:00:00 or 10:',
    },
    {
      value: 'views',
      label: 'Views / metadata line',
      group: 'Video details',
      placeholder: 'e.g. watching, Premiere, Streamed',
    },
    {
      value: 'link_urls',
      label: 'Link address',
      list: true,
      group: 'Media & links',
      placeholder: 'e.g. /shorts/, list=RD',
    },
    {
      value: 'suggested',
      label: 'Mix / auto-playlist signal',
      group: 'Feed signals',
      placeholder: 'suggested',
    },
    {
      value: 'sponsored',
      label: 'Ad / Sponsored signal',
      group: 'Feed signals',
      placeholder: 'sponsored',
    },
    WEEKDAY_TARGET_OPTION,
  ],
  actions: standardFilterActions('video'),
  recipes: [
    {
      id: 'yt-mute-keyword',
      title: 'Mute videos by keyword',
      description: 'Hide videos whose title or card contains a muted topic or spoiler.',
      badge: 'Hide',
      tone: 'hide',
      create: () => newFilter({ name: 'Mute topic', conditions: [newCondition('title')] }),
    },
    {
      id: 'yt-hide-channel',
      title: 'Hide a channel',
      description: 'Remove videos from a specific YouTube channel across Home, Search, and Watch.',
      badge: 'Hide',
      tone: 'hide',
      create: () =>
        newFilter({
          name: 'Hide channel',
          conditions: [newCondition('channel')],
          actions: [{ ...newAction('hide'), note: false }],
        }),
    },
    {
      id: 'yt-hide-live',
      title: 'Hide live streams from feeds',
      description: 'Hide active live-stream cards across Home, Subscriptions, and Search.',
      badge: 'Hide',
      tone: 'hide',
      create: () =>
        newFilter({
          name: 'Hide live streams',
          conditions: [{ ...newCondition('status'), test: 'is', values: ['live'] }],
          actions: [{ ...newAction('hide'), note: false }],
        }),
    },
    {
      id: 'yt-highlight-channel',
      title: 'Highlight a favorite channel',
      description: 'Give videos from channels you never want to miss a crisp accent outline.',
      badge: 'Style',
      tone: 'style',
      create: () =>
        newFilter({
          name: 'Highlight channel',
          conditions: [newCondition('channel')],
          actions: [{ ...newAction('style'), css: HIGHLIGHT_CSS.accent }],
        }),
    },
    {
      id: 'yt-allowlist',
      title: 'Always keep a channel visible',
      description: 'Protect a favorite channel from keyword hides and quick shields.',
      badge: 'Keep',
      tone: 'keep',
      create: () =>
        newFilter({
          name: 'Keep favorite channel',
          conditions: [newCondition('channel')],
          actions: [newAction('keep')],
          stopAfter: true,
        }),
    },
  ],
};
