// Filter editor vocabulary for Truth Social timeline posts (replies have dedicated controls in Comments).

import type { FilterSchema } from '../../ui/filters/schema';
import { newAction, newCondition, newFilter } from '../../core/filter-types';
import {
  AGE_TARGET_OPTION,
  HIGHLIGHT_CSS,
  standardFilterActions,
  WEEKDAY_TARGET_OPTION,
} from '../../ui/filters/schema';

export const TRUTHSOCIAL_FILTER_SCHEMA: FilterSchema = {
  siteName: 'Truth Social',
  itemSingular: 'post',
  itemPlural: 'posts',
  targetLabel: 'Part of the post',
  selectorPlaceholder: 'e.g. [data-testid="quoted-status"], .media-gallery',
  targets: [
    {
      value: 'text',
      label: 'Any post text',
      simpleLabel: 'Anything',
      primary: true,
      elementTest: true,
      group: 'Post content',
      placeholder: 'Matches body, author, link preview, or quoted post',
    },
    {
      value: 'body',
      label: 'Post body',
      simpleLabel: 'Body text',
      primary: true,
      group: 'Post content',
      placeholder: 'Matches only the author’s written text',
    },
    {
      value: 'author',
      label: 'Author',
      simpleLabel: 'Author',
      primary: true,
      group: 'Who posted',
      placeholder: 'Handle or display name (without @)',
    },
    {
      value: 'hashtags',
      label: 'Hashtags',
      simpleLabel: 'Hashtag',
      primary: true,
      list: true,
      group: 'Post content',
      placeholder: 'One per line, without #',
    },
    {
      value: 'mentions',
      label: 'Mentions',
      list: true,
      group: 'Who posted',
      placeholder: 'Mentioned handles (without @)',
    },
    {
      value: 'link_urls',
      label: 'Link URLs',
      simpleLabel: 'Link or domain',
      primary: true,
      list: true,
      group: 'Links & media',
      placeholder: 'e.g. rumble.com, substack.com',
    },
    {
      value: 'link_card',
      label: 'Link preview card',
      group: 'Links & media',
      placeholder: 'Headline or description inside a shared link card',
    },
    {
      value: 'quoted_text',
      label: 'Quoted post text',
      group: 'Post content',
      placeholder: 'Text inside an embedded quote-Truth',
    },
    {
      value: 'type',
      label: 'Post type & flags',
      list: true,
      group: 'Post metadata',
      placeholder:
        'post, group, retruth, quote, poll, image, video, image-only, emoji-only, text-only, verified, premium',
    },
    {
      value: 'emoji_count',
      label: 'Emoji count',
      kind: 'number',
      group: 'Spam & media counts',
    },
    {
      value: 'media_count',
      label: 'Attached media count',
      kind: 'number',
      group: 'Spam & media counts',
    },
    {
      value: 'word_count',
      label: 'Written word count',
      kind: 'number',
      group: 'Spam & media counts',
    },
    {
      value: 'likes',
      label: 'Likes',
      kind: 'number',
      group: 'Engagement',
    },
    {
      value: 'retruths',
      label: 'ReTruths',
      kind: 'number',
      group: 'Engagement',
    },
    {
      value: 'replies',
      label: 'Replies',
      kind: 'number',
      group: 'Engagement',
    },
    AGE_TARGET_OPTION,
    WEEKDAY_TARGET_OPTION,
  ],
  actions: standardFilterActions('post'),
  recipes: [
    {
      id: 'ts-hide-image-only',
      title: 'Hide image-only posts',
      description: 'Collapse posts that contain only an image with no written text.',
      badge: 'Hide',
      tone: 'hide',
      create: () =>
        newFilter({
          name: 'Hide image-only posts',
          conditions: [{ ...newCondition('type'), values: ['image-only'] }],
          actions: [{ ...newAction('hide'), note: false }],
        }),
    },
    {
      id: 'ts-hide-emoji-spam',
      title: 'Hide emoji-heavy posts (5+ emojis)',
      description: 'Filter out posts stuffed with 5 or more Unicode emojis.',
      badge: 'Hide',
      tone: 'hide',
      create: () =>
        newFilter({
          name: 'Hide 5+ emoji posts',
          conditions: [{ kind: 'number', part: 'emoji_count', test: 'gte', value: 5 }],
          actions: [{ ...newAction('hide'), note: false }],
        }),
    },
    {
      id: 'ts-hide-short-posts',
      title: 'Hide low-effort short posts (< 3 words)',
      description: 'Surface substantive written posts by hiding posts under 3 written words.',
      badge: 'Hide',
      tone: 'hide',
      create: () =>
        newFilter({
          name: 'Hide posts under 3 words',
          conditions: [{ kind: 'number', part: 'word_count', test: 'lt', value: 3 }],
          actions: [{ ...newAction('hide'), note: false }],
        }),
    },
    {
      id: 'ts-hide-keyword',
      title: 'Mute a topic or keyword',
      description: 'Hide matching posts with a one-click Show note.',
      badge: 'Hide',
      tone: 'hide',
      create: () =>
        newFilter({
          name: 'Mute topic',
          conditions: [newCondition('text')],
          actions: [{ ...newAction('hide'), note: true }],
        }),
    },
    {
      id: 'ts-hide-author',
      title: 'Mute an account',
      description: 'Silently hide posts from a specific Truth Social handle.',
      badge: 'Hide',
      tone: 'hide',
      create: () =>
        newFilter({
          name: 'Mute account',
          conditions: [newCondition('author')],
          actions: [{ ...newAction('hide'), note: false }],
        }),
    },
    {
      id: 'ts-highlight-viral',
      title: 'Highlight popular posts (1,000+ likes)',
      description: 'Add a subtle gold highlight to highly liked posts.',
      badge: 'Style',
      tone: 'style',
      create: () =>
        newFilter({
          name: 'Popular post (1,000+ likes)',
          conditions: [{ kind: 'number', part: 'likes', test: 'gte', value: 1000 }],
          actions: [{ ...newAction('style'), css: HIGHLIGHT_CSS.gold }],
        }),
    },
    {
      id: 'ts-keep-author',
      title: 'Always keep a favorite author',
      description: 'Prevent later hide rules from hiding posts from someone you follow closely.',
      badge: 'Keep',
      tone: 'keep',
      create: () =>
        newFilter({
          name: 'Keep favorite author',
          stopAfter: true,
          conditions: [newCondition('author')],
          actions: [newAction('keep')],
        }),
    },
  ],
  sampleItem: {
    body: 'Full breakdown of the quarterly energy grid report with regional data.',
    author: 'energywatch',
    hashtags: 'Energy, Grid',
    link_urls: 'https://example.org/reports/grid-2026',
    link_card: '2026 Regional Energy Grid Report',
    type: 'post, link-card, text-only, verified',
    likes: '1640',
    retruths: '412',
    replies: '89',
    emoji_count: '0',
    media_count: '0',
    word_count: '11',
  },
};
