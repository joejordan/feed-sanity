// Hacker News story filtering: hides YC job posts, Ask/Show HN toggles,
// bulk keywords, and custom Filter Rules (including numeric points/comments/rank
// and age conditions). Hides all three sibling rows (`tr.athing`, subtext `tr`,
// and `tr.spacer`) purely through CSS sibling selectors without ever moving or
// inserting nodes between a story's rows.

import type { HackerNewsStory } from '../stories';
import { addStyle } from '../../../core/dom';
import { testAgeCondition } from '../../../core/filter-engine';
import { HIDDEN_ATTR } from '../../../core/surface';
import { parseKeywords } from '../../../features/shared/apply-filter-outcome';
import { createItemFilterController } from '../../../features/shared/item-filters';
import { defineHackerNewsFeature } from '../feature';
import { hackernewsPageType } from '../page';

const THREE_ROW_HIDE_STYLE_ID = 'feed_sanity_hn_story_rows';
const THREE_ROW_HIDE_CSS = [
  `tr.athing:not(.comtr)[${HIDDEN_ATTR}="none"] + tr:not(.athing),`,
  `tr.athing:not(.comtr)[${HIDDEN_ATTR}="none"] + tr:not(.athing) + tr.spacer {`,
  '  display: none !important;',
  '}',
].join('\n');

export default defineHackerNewsFeature({
  id: 'hn_story_filters',
  options: {
    hn_hide_jobs: {
      section: 'Filtering',
      group: 'Quick Shields',
      title: 'Hide YC job posts',
      description:
        'Hide Y Combinator job listings on story lists (kept visible when visiting /jobs directly).',
      keywords: ['jobs', 'ads', 'hiring', 'yc', 'sponsored'],
      default: true,
    },
    hn_hide_ask: {
      section: 'Filtering',
      group: 'Quick Shields',
      title: 'Hide Ask HN posts',
      description: 'Hide Ask HN discussions from mixed lists (kept visible on /ask).',
      keywords: ['ask', 'ask hn', 'questions'],
      default: false,
    },
    hn_hide_show: {
      section: 'Filtering',
      group: 'Quick Shields',
      title: 'Hide Show HN posts',
      description: 'Hide Show HN launches from mixed lists (kept visible on /show).',
      keywords: ['show', 'show hn', 'launches'],
      default: false,
    },
    hn_keywords: {
      section: 'Filtering',
      group: 'Bulk Keyword Blocklist',
      advanced: true,
      title: 'Hide stories matching keywords',
      description:
        'Hide stories whose title, domain, or author matches any line (case-insensitive).',
      keywords: ['mute', 'words', 'blocklist', 'domain', 'title'],
      default: '',
      multiline: true,
    },
  },
  setup({ page, options, data, scope, badge }) {
    scope.add(addStyle(THREE_ROW_HIDE_STYLE_ID, THREE_ROW_HIDE_CSS, page.doc));

    let hideJobs = false;
    let hideAsk = false;
    let hideShow = false;
    let keywords: string[] = [];

    const pageType = hackernewsPageType(location, page.doc);

    const shouldBuiltInHide = (story: HackerNewsStory): boolean => {
      if (hideJobs && story.isJob && pageType !== 'jobs') {
        return true;
      }
      if (hideAsk && story.type === 'ask' && pageType !== 'ask') {
        return true;
      }
      if (hideShow && story.type === 'show' && pageType !== 'show') {
        return true;
      }
      if (keywords.length === 0) {
        return false;
      }
      const lower = story.readLowerText();
      return keywords.some((word) => lower.includes(word));
    };

    const { sync } = createItemFilterController<HackerNewsStory>({
      source: page.stories,
      data,
      scope,
      badge,
      itemNoun: 'story',
      pierceShadow: false,
      hasBuiltInRules: () => hideJobs || hideAsk || hideShow || keywords.length > 0,
      shouldBuiltInHide,
      fallbackFields: (story) => story.readFields(),
      classifyHidden: (story, result) => {
        if (result.customHidden) {
          return 'custom';
        }
        return hideJobs && story.isJob ? 'ad' : 'custom';
      },
      testCondition: (story) =>
        story.postedAt
          ? (condition, ctx) =>
              condition.kind === 'age'
                ? testAgeCondition(condition, story.postedAt, ctx.now)
                : undefined
          : undefined,
    });

    let ready = false;
    const syncIfReady = (): void => {
      if (ready) {
        sync();
      }
    };

    options.watch('hn_hide_jobs', (next) => {
      hideJobs = next;
      syncIfReady();
    });
    options.watch('hn_hide_ask', (next) => {
      hideAsk = next;
      syncIfReady();
    });
    options.watch('hn_hide_show', (next) => {
      hideShow = next;
      syncIfReady();
    });
    options.watch('hn_keywords', (next) => {
      keywords = parseKeywords(next);
      syncIfReady();
    });

    ready = true;
    sync();
  },
});
