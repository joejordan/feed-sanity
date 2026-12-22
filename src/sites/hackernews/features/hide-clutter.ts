import type { HackerNewsPage } from '../feature';
import { createHideClutterFeature } from '../../../features/shared/hide-clutter';
import {
  HN_FOOTER,
  HN_HEADER_KARMA,
  HN_RANKS,
  HN_REPLY_FORM,
  HN_SCORES,
  HN_VOTE_ARROWS,
} from '../selectors';

// HN prints "name (<span id=karma>) | logout" with the brackets as bare text nodes, so hiding the
// span alone leaves "name ()". Collapse the bare text and redraw the separator. Sizes are HN's own.
const HEADER_KARMA_CSS = `
.pagetop:has(> #karma) {
  font-size: 0 !important;
}
.pagetop:has(> #karma) > a {
  font-size: 10pt;
}
#karma ~ #logout::before {
  content: '|';
  display: inline-block;
  margin: 0 4px;
}
@media only screen and (min-width: 300px) and (max-width: 750px) {
  .pagetop:has(> #karma) > a {
    font-size: 12px;
  }
}
`.trim();

/** Hides optional Hacker News UI clutter (vote arrows, ranks, scores, karma, footer, reply box) via zero-flash CSS rules. */
export default createHideClutterFeature<HackerNewsPage>({
  id: 'hn_hide_clutter',
  section: 'Navigation & Layout',
  group: 'Hide from Hacker News',
  rules: [
    {
      key: 'hn_hide_vote_arrows',
      spec: HN_VOTE_ARROWS,
      title: 'Vote arrows',
      description: 'Hide upvote and downvote arrows on stories and comments.',
      keywords: ['vote', 'upvote', 'arrows', 'karma'],
    },
    {
      key: 'hn_hide_ranks',
      spec: HN_RANKS,
      title: 'Rank numbers',
      description: 'Hide story position numbers (1., 2., 3., ...) on list pages.',
      keywords: ['rank', 'numbers', 'order'],
    },
    {
      key: 'hn_hide_scores',
      spec: HN_SCORES,
      title: 'Story points',
      description: 'Hide story point counts in the subtext line for distraction-free reading.',
      keywords: ['points', 'score', 'karma'],
    },
    {
      key: 'hn_hide_karma',
      spec: HN_HEADER_KARMA,
      title: 'Header karma counter',
      description: 'Hide your karma count next to your username in the header.',
      keywords: ['karma', 'header', 'profile'],
      companionCss: HEADER_KARMA_CSS,
    },
    {
      key: 'hn_hide_footer',
      spec: HN_FOOTER,
      title: 'Footer & search bar',
      description: 'Hide the bottom guidelines links and Algolia search box.',
      keywords: ['footer', 'search', 'algolia'],
    },
    {
      key: 'hn_hide_reply_form',
      spec: HN_REPLY_FORM,
      title: 'Comment reply box',
      description: 'Hide the top-level reply textarea on item pages for read-only browsing.',
      keywords: ['reply', 'comment', 'form', 'readonly'],
    },
  ],
});
