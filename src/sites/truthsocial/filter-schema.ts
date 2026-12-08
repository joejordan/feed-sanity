// Filter editor vocabulary for Truth Social timeline posts.
// Common spam/media/link/tag shields live in the unified Content Shields panel
// above Custom Filters; recipes here focus on surgical exceptions and styling.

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
        'post, group, retruth, quote, poll, media, image, video, media-only, tag-only, external-link, internal-link, emoji-only, text-only, verified, premium',
    },
    {
      value: 'mention_count',
      label: '@mention count',
      kind: 'number',
      group: 'Spam & media counts',
    },
    {
      value: 'hashtag_count',
      label: 'Hashtag count',
      kind: 'number',
      group: 'Spam & media counts',
    },
    {
      value: 'external_link_count',
      label: 'External link count',
      kind: 'number',
      group: 'Spam & media counts',
    },
    {
      value: 'internal_link_count',
      label: 'Internal link count',
      kind: 'number',
      group: 'Spam & media counts',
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
      id: 'ts-keep-author',
      title: 'Always keep a favorite author',
      description:
        'Overrides built-in Content Shields so posts from this account are never hidden.',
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
    {
      id: 'ts-hide-unverified-links',
      title: 'Hide external links from unverified accounts',
      description: 'Allow links from verified accounts while hiding external links from others.',
      badge: 'Hide',
      tone: 'hide',
      create: () =>
        newFilter({
          name: 'Hide unverified external links',
          conditions: [
            { kind: 'number', part: 'external_link_count', test: 'gte', value: 1 },
            { ...newCondition('type'), test: 'is', values: ['verified'], negate: true },
          ],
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
      id: 'ts-highlight-video',
      title: 'Highlight posts with videos',
      description: 'Give video posts an accent border so clips stand out while scrolling.',
      badge: 'Style',
      tone: 'style',
      create: () =>
        newFilter({
          name: 'Video post',
          conditions: [{ ...newCondition('type'), values: ['video'] }],
          actions: [{ ...newAction('style'), css: HIGHLIGHT_CSS.accent }],
        }),
    },
  ],
  sampleItem: {
    body: 'Full breakdown of the quarterly energy grid report with regional data.',
    author: 'energywatch',
    hashtags: 'Energy, Grid',
    link_urls: 'https://example.org/reports/grid-2026',
    link_card: '2026 Regional Energy Grid Report',
    type: 'post, link-card, external-link, text-only, verified',
    likes: '1640',
    retruths: '412',
    replies: '89',
    mention_count: '0',
    hashtag_count: '2',
    external_link_count: '1',
    internal_link_count: '0',
    emoji_count: '0',
    media_count: '0',
    word_count: '11',
  },
};
