// Hacker News story filtering: hides YC job posts, Ask/Show HN toggles,
// bulk keywords, and custom Filter Rules (including numeric points/comments/rank
// and age conditions). Hides all three sibling rows (`tr.athing`, subtext `tr`,
// and `tr.spacer`) purely through CSS sibling selectors without ever moving or
// inserting nodes between a story's rows, paired with a compact lower-right
// floating filter dock (`ScopeFilterInstrument`).

import type { OptionSpec } from '../../../core/options';
import type { ScopeHideReason } from '../../../features/shared/page-tally';
import type { QuickToggleSpec } from '../../../features/shared/quick-toggles';
import type { HackerNewsStory } from '../stories';
import { addStyle } from '../../../core/dom';
import { testAgeCondition } from '../../../core/filter-engine';
import { watchOptionChange, watchOptionScope } from '../../../core/options';
import { HIDDEN_ATTR } from '../../../core/surface';
import { parseKeywords } from '../../../features/shared/apply-filter-outcome';
import { createItemFilterController } from '../../../features/shared/item-filters';
import {
  buildQuickToggleOptionSpecs,
  createQuickToggleGroup,
} from '../../../features/shared/quick-toggles';
import { createScopeFilterHost } from '../../../features/shared/scope-filter-bar';
import { defineHackerNewsFeature } from '../feature';
import { hackernewsPageType } from '../page';

const THREE_ROW_HIDE_STYLE_ID = 'feed_sanity_hn_story_rows';
const THREE_ROW_HIDE_CSS = [
  `tr.athing:not(.comtr)[${HIDDEN_ATTR}="none"] + tr:not(.athing),`,
  `tr.athing:not(.comtr)[${HIDDEN_ATTR}="none"] + tr:not(.athing) + tr.spacer {`,
  '  display: none !important;',
  '}',
].join('\n');

const STORY_TOGGLES: readonly QuickToggleSpec<HackerNewsStory>[] = [
  {
    id: 'jobs',
    optionKey: 'hn_hide_jobs',
    title: 'Hide YC job posts',
    description:
      'Hide Y Combinator job listings on story lists (kept visible when visiting /jobs directly).',
    keywords: ['jobs', 'ads', 'hiring', 'yc', 'sponsored'],
    default: true,
    reason: 'ad',
    statsCategory: 'ad',
    matches: (story) =>
      story.isJob && hackernewsPageType(location, story.element.ownerDocument) !== 'jobs',
  },
  {
    id: 'ask',
    optionKey: 'hn_hide_ask',
    title: 'Hide Ask HN posts',
    description: 'Hide Ask HN discussions from mixed lists (kept visible on /ask).',
    keywords: ['ask', 'ask hn', 'questions'],
    reason: 'extra',
    matches: (story) =>
      story.type === 'ask' && hackernewsPageType(location, story.element.ownerDocument) !== 'ask',
  },
  {
    id: 'show',
    optionKey: 'hn_hide_show',
    title: 'Hide Show HN posts',
    description: 'Hide Show HN launches from mixed lists (kept visible on /show).',
    keywords: ['show', 'show hn', 'launches'],
    reason: 'extra',
    matches: (story) =>
      story.type === 'show' && hackernewsPageType(location, story.element.ownerDocument) !== 'show',
  },
];

const STORY_FILTER_OPTIONS: Record<string, OptionSpec> = {
  ...buildQuickToggleOptionSpecs(STORY_TOGGLES),
  hn_show_filter_dock: {
    section: 'Filtering',
    group: 'Quick Shields',
    title: 'Show floating filter dock',
    description:
      'Show a compact lower-right filter pill on story lists with live filtered counts and quick toggles.',
    keywords: ['dock', 'floating', 'toolbar', 'pill', 'counter'],
    default: true,
  },
  hn_keywords: {
    section: 'Filtering',
    group: 'Bulk Keyword Blocklist',
    advanced: true,
    title: 'Hide stories matching keywords',
    description: 'Hide stories whose title, domain, or author matches any line (case-insensitive).',
    keywords: ['mute', 'words', 'blocklist', 'domain', 'title'],
    default: '',
    multiline: true,
  },
};

export default defineHackerNewsFeature({
  id: 'hn_story_filters',
  options: STORY_FILTER_OPTIONS,
  setup({ page, options, data, scope, badge }) {
    scope.add(addStyle(THREE_ROW_HIDE_STYLE_ID, THREE_ROW_HIDE_CSS, page.doc));

    const isStoryList = hackernewsPageType(location, page.doc) !== 'item';
    let hasStories = false;
    let rawKeywords = String(options.get('hn_keywords') ?? '');
    let keywords = parseKeywords(rawKeywords);

    const syncAll = (): void => {
      controller.sync();
      dockHost.flush();
    };

    const toggles = createQuickToggleGroup(options, scope, STORY_TOGGLES, {
      onAfterToggle: () => controller.setPaused(false),
      onChange: () => syncAll(),
    });

    const controller = createItemFilterController<HackerNewsStory, ScopeHideReason | null>({
      source: page.stories,
      data,
      scope,
      badge,
      itemNoun: 'story',
      pierceShadow: false,
      hasBuiltInRules: () => toggles.hasActive() || keywords.length > 0,
      shouldBuiltInHide: (story) => {
        const toggleReason = toggles.match(story);
        if (toggleReason !== null) {
          return toggleReason;
        }
        if (keywords.length > 0) {
          const lower = story.readLowerText();
          if (keywords.some((word) => lower.includes(word))) {
            return 'keyword';
          }
        }
        return null;
      },
      classifyHidden: (_story, result) =>
        result.builtInReason === null
          ? 'custom'
          : (toggles.statsCategoryFor(result.builtInReason) ?? 'custom'),
      testCondition: (story) =>
        story.postedAt
          ? (condition, ctx) =>
              condition.kind === 'age'
                ? testAgeCondition(condition, story.postedAt, ctx.now)
                : undefined
          : undefined,
    });

    const dockHost = createScopeFilterHost({
      doc: page.doc,
      scope,
      controller,
      config: {
        mode: 'floating',
        tagPrefix: 'hn-feed',
        popoverId: 'fs-hn-feed-popover',
        nounSingular: 'story',
        nounPlural: 'stories',
        scopeTitle: 'Story',
      },
      shouldMount: () => hasStories,
      getExtraState: () => ({
        extraToggles: toggles.dockItems(),
      }),
    });

    // Story lists are short, finite pages where often nothing matches, so the dock mounts with
    // the first story rather than the first hidden one. Otherwise its toggles are unreachable.
    if (isStoryList) {
      watchOptionScope(options, scope, 'hn_show_filter_dock', (dockScope) => {
        dockScope.add(
          page.stories.onAdd(() => {
            if (!hasStories) {
              hasStories = true;
              dockHost.scheduleFlush();
            }
          }),
        );
        dockScope.add(() => {
          hasStories = false;
          dockHost.flush();
        });
      });
    }

    watchOptionChange(options, scope, 'hn_keywords', (val) => {
      const nextRaw = String(val ?? '');
      if (nextRaw === rawKeywords) {
        return;
      }
      rawKeywords = nextRaw;
      keywords = parseKeywords(rawKeywords);
      syncAll();
    });

    syncAll();
  },
});
