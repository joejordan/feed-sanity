// Filter editor vocabulary for Hacker News stories.

import type { FilterSchema } from '../../ui/filters/schema';
import { newAction, newCondition, newFilter } from '../../core/filter-types';
import {
  AGE_TARGET_OPTION,
  HIGHLIGHT_CSS,
  standardFilterActions,
  WEEKDAY_TARGET_OPTION,
} from '../../ui/filters/schema';

export const HACKERNEWS_FILTER_SCHEMA: FilterSchema = {
  siteName: 'Hacker News',
  itemSingular: 'story',
  itemPlural: 'stories',
  targetLabel: 'Part of the story',
  selectorPlaceholder: 'e.g. a[href*="github.com"], .sitebit',
  targets: [
    {
      value: 'text',
      label: 'Any story text',
      simpleLabel: 'Anything',
      primary: true,
      elementTest: true,
      group: 'Story content',
      placeholder: 'Matches title, domain, author, or type',
    },
    {
      value: 'title',
      label: 'Title',
      simpleLabel: 'Title',
      primary: true,
      group: 'Story content',
      placeholder: 'e.g. Show HN, AI, Rust',
    },
    {
      value: 'domain',
      label: 'Domain',
      simpleLabel: 'Domain',
      primary: true,
      group: 'Story content',
      placeholder: 'e.g. github.com, medium.com',
    },
    {
      value: 'author',
      label: 'Author',
      simpleLabel: 'Author',
      primary: true,
      group: 'Story metadata',
      placeholder: 'e.g. dang, pg',
    },
    {
      value: 'url',
      label: 'Link URL',
      group: 'Story content',
      placeholder: 'e.g. https://arxiv.org/abs/',
    },
    {
      value: 'type',
      label: 'Story type',
      group: 'Story metadata',
      placeholder: 'link, text, ask, show, launch, tell, job',
    },
    {
      value: 'points',
      label: 'Points',
      kind: 'number',
      group: 'Scores & ranking',
    },
    {
      value: 'comments',
      label: 'Comments',
      kind: 'number',
      group: 'Scores & ranking',
    },
    {
      value: 'rank',
      label: 'Rank',
      kind: 'number',
      group: 'Scores & ranking',
    },
    AGE_TARGET_OPTION,
    WEEKDAY_TARGET_OPTION,
  ],
  actions: standardFilterActions('story'),
  recipes: [
    {
      id: 'hn-hide-domain',
      title: 'Hide stories from a domain',
      description: 'Block noisy publications or domains across the front page and lists.',
      badge: 'Hide',
      tone: 'hide',
      create: () =>
        newFilter({
          name: 'Hide domain',
          conditions: [newCondition('domain')],
          actions: [{ ...newAction('hide'), note: false }],
        }),
    },
    {
      id: 'hn-min-points',
      title: 'Hide low-score stories',
      description: 'Hide stories with fewer than 50 points to focus on vetted discussions.',
      badge: 'Hide',
      tone: 'hide',
      create: () =>
        newFilter({
          name: 'Hide under 50 points',
          conditions: [{ kind: 'number', part: 'points', test: 'lt', value: 50 }],
          actions: [{ ...newAction('hide'), note: false }],
        }),
    },
    {
      id: 'hn-highlight-active',
      title: 'Highlight active discussions',
      description: 'Add a warm accent to stories with 100 or more comments.',
      badge: 'Style',
      tone: 'style',
      create: () =>
        newFilter({
          name: 'Active discussion (100+ comments)',
          conditions: [{ kind: 'number', part: 'comments', test: 'gte', value: 100 }],
          actions: [{ ...newAction('style'), css: HIGHLIGHT_CSS.gold }],
        }),
    },
    {
      id: 'hn-hide-keyword',
      title: 'Hide stories by keyword',
      description: 'Filter out overplayed topics from story titles.',
      badge: 'Hide',
      tone: 'hide',
      create: () =>
        newFilter({
          name: 'Mute topic',
          conditions: [newCondition('title')],
          actions: [{ ...newAction('hide'), note: true }],
        }),
    },
    {
      id: 'hn-allowlist-domain',
      title: 'Always keep a favorite domain',
      description: 'Stop later hide rules from hiding stories from a trusted source.',
      badge: 'Keep',
      tone: 'keep',
      create: () =>
        newFilter({
          name: 'Keep favorite domain',
          stopAfter: true,
          conditions: [newCondition('domain')],
          actions: [newAction('keep')],
        }),
    },
  ],
  sampleItem: {
    title: 'Show HN: Zero-dependency SQLite query planner in Rust',
    domain: 'github.com',
    author: 'systemsdev',
    url: 'https://github.com/example/sqlite-planner',
    type: 'show',
    points: '184',
    comments: '62',
    rank: '4',
  },
};
