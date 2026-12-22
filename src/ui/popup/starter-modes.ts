import type { Filter } from '../../core/filter-types';
import type { OptionChoice, OptionValue } from '../../core/options';
import { newAction, newCondition, newFilter } from '../../core/filter-types';

export type StarterModeId = 'clean' | 'calm' | 'focus';

export interface StarterModeSpec {
  readonly id: StarterModeId;
  readonly label: string;
  readonly summary: string;
  readonly patch: Readonly<Record<string, OptionValue>>;
}

export interface QuickControlBase {
  readonly id: string;
  readonly label: string;
  /** Concise 1-line explanation of what disappears or changes on the page. */
  readonly description: string;
}

/** Single boolean option switch. */
export interface QuickToggleControl extends QuickControlBase {
  readonly kind: 'toggle';
  readonly key: string;
  readonly defaultValue: boolean;
}

/** Outcome bundle switch controlling multiple related options as one user intent. */
export interface QuickBundleControl extends QuickControlBase {
  readonly kind: 'bundle';
  /** Option values applied when turning the bundle ON. */
  readonly onPatch: Readonly<Record<string, OptionValue>>;
  /** Option values applied when turning the bundle OFF. */
  readonly offPatch: Readonly<Record<string, OptionValue>>;
  /** Defaults for every option referenced by `onPatch` and `offPatch`. */
  readonly defaults: Readonly<Record<string, OptionValue>>;
  /**
   * Optional set of values per key that count as "on" (e.g. a stricter shield
   * mode like `'all'` still satisfies a `'media-only'` anti-spam bundle).
   */
  readonly matchValues?: Readonly<Record<string, readonly OptionValue[]>>;
}

export type QuickChoiceOption = Readonly<OptionChoice>;

/** Compact inline segmented selector for a high-leverage multi-value option. */
export interface QuickChoiceControl extends QuickControlBase {
  readonly kind: 'choice';
  readonly key: string;
  readonly defaultValue: string;
  readonly choices: readonly QuickChoiceOption[];
  /** Friendly labels for valid option values not shown in the inline pill. */
  readonly otherLabels?: Readonly<Record<string, string>>;
}

export type QuickControlSpec = QuickToggleControl | QuickBundleControl | QuickChoiceControl;

export type QuickVideoSpeedConfig =
  | { readonly kind: 'x-saved' }
  | {
      readonly kind: 'option-steps';
      readonly key: string;
      readonly defaultValue: string;
      readonly defaultLabel: string;
      readonly steps: readonly QuickChoiceOption[];
      /** Index inside `steps` representing 1× (used as the stepping anchor from `defaultValue`). */
      readonly neutralIndex: number;
    };

export interface SiteQuickConfig {
  readonly siteId: string;
  readonly launchUrl: string;
  readonly filterSection: string;
  readonly quickMutePlaceholder: string;
  /** Per-site SavedData key holding custom locator overrides (cleared on site reset). */
  readonly locatorKey: string;
  /** Optional per-site SavedData key holding read-post history (cleared on site reset). */
  readonly readHistoryKey?: string;
  readonly videoSpeed?: QuickVideoSpeedConfig;
  readonly controls: readonly QuickControlSpec[];
  /** Default values for every option key referenced by `modes[].patch`. */
  readonly modeDefaults: Readonly<Record<string, OptionValue>>;
  /** Human-readable category names for hidden mode keys shown in confirmation prompts. */
  readonly optionLabels: Readonly<Record<string, string>>;
  readonly modes: readonly StarterModeSpec[];
}

export const QUICK_THEME_PRESET_IDS = [
  'prism-aurora',
  'cotton-candy-prism',
  'cyber-neon',
  'miami-sunset',
  'catppuccin-mocha',
  'warm-paper',
  'crimson-velvet',
] as const;

interface TierDelta {
  readonly summary: string;
  readonly patch: Readonly<Record<string, OptionValue>>;
}

/** Builds strictly additive `Clean -> Calm -> Focus` specs so higher tiers inherit earlier patches. */
function tieredModes(
  clean: TierDelta,
  calm: TierDelta,
  focus: TierDelta,
): readonly StarterModeSpec[] {
  const calmPatch = { ...clean.patch, ...calm.patch };
  const focusPatch = { ...calmPatch, ...focus.patch };
  return [
    { id: 'clean', label: 'Clean', summary: clean.summary, patch: clean.patch },
    { id: 'calm', label: 'Calm', summary: calm.summary, patch: calmPatch },
    { id: 'focus', label: 'Focus', summary: focus.summary, patch: focusPatch },
  ];
}

/** Builds a pure-boolean outcome bundle whose `onPatch` sets all keys true and `offPatch` sets all false. */
function boolBundle(spec: {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly defaults: Readonly<Record<string, boolean>>;
}): QuickBundleControl {
  const onPatch: Record<string, boolean> = {};
  const offPatch: Record<string, boolean> = {};
  for (const key of Object.keys(spec.defaults)) {
    onPatch[key] = true;
    offPatch[key] = false;
  }
  return {
    kind: 'bundle',
    id: spec.id,
    label: spec.label,
    description: spec.description,
    onPatch,
    offPatch,
    defaults: spec.defaults,
  };
}

const YT_SPEED_STEPS: readonly QuickChoiceOption[] = [
  { value: '0.5', label: '0.5×' },
  { value: '0.75', label: '0.75×' },
  { value: '1', label: '1×' },
  { value: '1.25', label: '1.25×' },
  { value: '1.5', label: '1.5×' },
  { value: '1.75', label: '1.75×' },
  { value: '2', label: '2×' },
  { value: '2.5', label: '2.5×' },
  { value: '3', label: '3×' },
  { value: '4', label: '4×' },
];

export const SITE_QUICK_CONFIGS: Readonly<Record<string, SiteQuickConfig>> = {
  facebook: {
    siteId: 'facebook',
    launchUrl: 'https://www.facebook.com/',
    filterSection: 'Filtering',
    quickMutePlaceholder: 'Mute a word or phrase…',
    locatorKey: 'locators',
    readHistoryKey: 'read_history',
    controls: [
      {
        kind: 'choice',
        id: 'home-feed',
        key: 'home_feed',
        label: 'Home feed',
        description: 'Feed shown when opening Facebook',
        defaultValue: 'home',
        choices: [
          { value: 'home', label: 'Default' },
          { value: 'friends', label: 'Friends' },
          { value: 'all', label: 'Recent' },
        ],
        otherLabels: {
          favorites: 'Favorites',
          groups: 'Groups',
          pages: 'Pages',
        },
      },
      {
        kind: 'bundle',
        id: 'ads-suggested',
        label: 'Hide ads & suggested',
        description: 'Sponsored posts, right-rail ads & suggestions',
        onPatch: {
          post_filters: true,
          hide_sponsored_posts: true,
          hide_suggested_posts: true,
        },
        offPatch: {
          hide_sponsored_posts: false,
          hide_suggested_posts: false,
        },
        defaults: {
          post_filters: true,
          hide_sponsored_posts: true,
          hide_suggested_posts: true,
        },
      },
      boolBundle({
        id: 'reels-stories',
        label: 'Hide Reels & Stories',
        description: 'Inline Reels carousels & Stories tray',
        defaults: { hide_reels_bar: false, hide_stories_bar: false },
      }),
      {
        kind: 'toggle',
        id: 'read-posts',
        key: 'read_posts',
        label: 'Mark posts as read',
        description: 'Checkmark button to archive seen posts',
        defaultValue: true,
      },
    ],
    modeDefaults: {
      post_filters: true,
      hide_sponsored_posts: true,
      hide_suggested_posts: true,
      stop_feed_refresh: true,
      post_filters_notes: true,
      home_feed: 'home',
      hide_reels_bar: false,
      hide_stories_bar: false,
      stop_video_autoplay: false,
    },
    optionLabels: {
      stop_feed_refresh: 'Auto-refresh lock',
      post_filters_notes: 'Hidden post notes',
      stop_video_autoplay: 'Video autoplay',
    },
    modes: tieredModes(
      {
        summary: 'Hides ads & suggested posts. Keeps your default Home feed.',
        patch: {
          post_filters: true,
          hide_sponsored_posts: true,
          hide_suggested_posts: true,
          stop_feed_refresh: true,
          post_filters_notes: true,
          home_feed: 'home',
        },
      },
      {
        summary: 'Clean + opens to Friends feed and hides the inline Reels bar.',
        patch: {
          home_feed: 'friends',
          hide_reels_bar: true,
        },
      },
      {
        summary: 'Calm + hides Stories bar, stops autoplay, and hides posts silently.',
        patch: {
          post_filters_notes: false,
          hide_stories_bar: true,
          stop_video_autoplay: true,
        },
      },
    ),
  },
  x: {
    siteId: 'x',
    launchUrl: 'https://x.com/',
    filterSection: 'Filtering',
    quickMutePlaceholder: 'Mute a word or @handle…',
    locatorKey: 'x_locators',
    videoSpeed: { kind: 'x-saved' },
    controls: [
      {
        kind: 'toggle',
        id: 'default-following',
        key: 'x_default_following',
        label: 'Default to Following',
        description: 'Chronological feed instead of For you',
        defaultValue: false,
      },
      boolBundle({
        id: 'ads-suggested',
        label: 'Hide ads & suggested',
        description: 'Drops Promoted & topic recommendations',
        defaults: { x_hide_sponsored: true, x_hide_suggested: true },
      }),
      boolBundle({
        id: 'grok-premium',
        label: 'Hide Grok & Premium',
        description: 'Grok drawer, post buttons & upsells',
        defaults: { x_hide_grok: false, x_hide_premium: false },
      }),
      {
        kind: 'toggle',
        id: 'hide-sidebar',
        key: 'x_hide_sidebar',
        label: 'Hide right sidebar',
        description: "What's happening, Who to follow & live cards",
        defaultValue: false,
      },
    ],
    modeDefaults: {
      x_hide_sponsored: true,
      x_hide_suggested: true,
      x_default_following: false,
      x_hide_grok: false,
      x_hide_premium: false,
      x_hide_sidebar: false,
      x_hide_explore: false,
      x_stop_autoplay: false,
      x_replies_match_posts: false,
      x_replies_media_mode: 'allow',
      x_replies_hide_tag_only: false,
      x_replies_limit_mentions: false,
      x_replies_emoji_mode: 'allow',
    },
    optionLabels: {
      x_hide_explore: 'Explore tab',
      x_stop_autoplay: 'Video autoplay',
      x_replies_match_posts: 'Reply shields',
      x_replies_media_mode: 'Reply shields',
      x_replies_hide_tag_only: 'Reply shields',
      x_replies_limit_mentions: 'Reply shields',
      x_replies_emoji_mode: 'Reply shields',
    },
    modes: tieredModes(
      {
        summary: 'Drops Promoted & Suggested posts. Keeps default X layout.',
        patch: {
          x_hide_sponsored: true,
          x_hide_suggested: true,
        },
      },
      {
        summary: 'Clean + Following feed, hides Grok & Premium, filters bot/meme replies.',
        patch: {
          x_default_following: true,
          x_hide_grok: true,
          x_hide_premium: true,
          x_replies_match_posts: false,
          x_replies_media_mode: 'media-only',
          x_replies_hide_tag_only: true,
          x_replies_limit_mentions: true,
          x_replies_emoji_mode: 'emoji-only',
        },
      },
      {
        summary: 'Calm + removes right sidebar & Explore tab, stops video autoplay.',
        patch: {
          x_hide_sidebar: true,
          x_hide_explore: true,
          x_stop_autoplay: true,
        },
      },
    ),
  },
  youtube: {
    siteId: 'youtube',
    launchUrl: 'https://www.youtube.com/',
    filterSection: 'Filtering',
    quickMutePlaceholder: 'Mute a topic or @channel…',
    locatorKey: 'youtube_locators',
    videoSpeed: {
      kind: 'option-steps',
      key: 'yt_preferred_speed',
      defaultValue: 'native',
      defaultLabel: 'Auto',
      steps: YT_SPEED_STEPS,
      neutralIndex: 2,
    },
    controls: [
      {
        kind: 'toggle',
        id: 'default-subscriptions',
        key: 'yt_default_subscriptions',
        label: 'Default to Subscriptions',
        description: 'Open Subscriptions instead of Home',
        defaultValue: false,
      },
      boolBundle({
        id: 'hide-shorts',
        label: 'Hide Shorts',
        description: 'Shelves, sidebar tab & opens links in Watch',
        defaults: { yt_hide_shorts: false, yt_redirect_shorts: false },
      }),
      boolBundle({
        id: 'hide-recommendations',
        label: 'Hide recommendations',
        description: 'Watch sidebar, end-screens & Up Next',
        defaults: {
          yt_hide_related: false,
          yt_hide_endscreens: false,
          yt_disable_autoplay: false,
        },
      }),
      {
        kind: 'toggle',
        id: 'hide-comments',
        key: 'yt_hide_comments',
        label: 'Hide Watch comments',
        description: 'Comments section below videos',
        defaultValue: false,
      },
    ],
    modeDefaults: {
      yt_hide_sponsored: true,
      yt_hide_ad_slots: true,
      yt_ad_auto_mute: false,
      yt_hide_ai_ask: false,
      yt_hide_home_shelves: false,
      yt_hide_merch: false,
      yt_default_subscriptions: false,
      yt_hide_shorts: false,
      yt_redirect_shorts: false,
      yt_hide_suggested: false,
      yt_disable_autoplay: false,
      yt_hide_endscreens: false,
      yt_hide_related: false,
      yt_hide_comments: false,
      yt_hide_live_chat: false,
      yt_hide_home_chips: false,
      yt_hide_ambient: false,
    },
    optionLabels: {
      yt_hide_sponsored: 'Feed ads',
      yt_hide_ad_slots: 'Banner ads',
      yt_ad_auto_mute: 'Ad auto-mute',
      yt_hide_ai_ask: 'AI Ask clutter',
      yt_hide_home_shelves: 'Home promo shelves',
      yt_hide_merch: 'Merch shelves',
      yt_hide_suggested: 'YouTube Mixes',
      yt_hide_live_chat: 'Live Chat',
      yt_hide_home_chips: 'Home topic chips',
      yt_hide_ambient: 'Ambient glow',
    },
    modes: tieredModes(
      {
        summary: 'Hides feed ads, auto-mutes video ads, clears AI Ask & promo shelves.',
        patch: {
          yt_hide_sponsored: true,
          yt_hide_ad_slots: true,
          yt_ad_auto_mute: true,
          yt_hide_ai_ask: true,
          yt_hide_home_shelves: true,
          yt_hide_merch: true,
        },
      },
      {
        summary: 'Clean + Subscriptions default, hides Shorts, Mixes, Watch sidebar & Up Next.',
        patch: {
          yt_default_subscriptions: true,
          yt_hide_shorts: true,
          yt_redirect_shorts: true,
          yt_hide_suggested: true,
          yt_disable_autoplay: true,
          yt_hide_endscreens: true,
          yt_hide_related: true,
        },
      },
      {
        summary: 'Calm + hides comments, Live Chat, Home chips & Ambient glow.',
        patch: {
          yt_hide_comments: true,
          yt_hide_live_chat: true,
          yt_hide_home_chips: true,
          yt_hide_ambient: true,
        },
      },
    ),
  },
  instagram: {
    siteId: 'instagram',
    launchUrl: 'https://www.instagram.com/',
    filterSection: 'Filtering',
    quickMutePlaceholder: 'Mute a word or @account…',
    locatorKey: 'ig_locators',
    controls: [
      {
        kind: 'toggle',
        id: 'default-following',
        key: 'ig_default_following',
        label: 'Default to Following',
        description: 'Chronological feed instead of For You',
        defaultValue: false,
      },
      boolBundle({
        id: 'ads-suggested',
        label: 'Hide ads & suggested',
        description: 'Sponsored & "Suggested for you" posts',
        defaults: { ig_hide_sponsored: true, ig_hide_suggested: true },
      }),
      boolBundle({
        id: 'reels-explore',
        label: 'Hide Reels & Explore',
        description: 'Removes Reels, Explore & Threads tabs',
        defaults: {
          ig_hide_reels_nav: false,
          ig_hide_explore_nav: false,
          ig_hide_threads_nav: false,
        },
      }),
      {
        kind: 'toggle',
        id: 'stop-autoplay',
        key: 'ig_stop_autoplay',
        label: 'Stop video autoplay',
        description: 'Videos stay paused until clicked',
        defaultValue: false,
      },
    ],
    modeDefaults: {
      ig_hide_sponsored: true,
      ig_hide_suggested: true,
      ig_hide_threads_nav: false,
      ig_default_following: false,
      ig_hide_reels_nav: false,
      ig_hide_explore_nav: false,
      ig_stop_autoplay: false,
      ig_comments_match_posts: false,
      ig_comments_hide_tag_only: false,
      ig_comments_limit_mentions: false,
      ig_comments_emoji_mode: 'allow',
    },
    optionLabels: {
      ig_comments_match_posts: 'Comment shields',
      ig_comments_hide_tag_only: 'Comment shields',
      ig_comments_limit_mentions: 'Comment shields',
      ig_comments_emoji_mode: 'Comment shields',
    },
    modes: tieredModes(
      {
        summary: 'Hides Sponsored & Suggested posts plus the Threads promo link.',
        patch: {
          ig_hide_sponsored: true,
          ig_hide_suggested: true,
          ig_hide_threads_nav: true,
        },
      },
      {
        summary: 'Clean + Following feed, hides Reels tab, filters spam comments.',
        patch: {
          ig_default_following: true,
          ig_hide_reels_nav: true,
          ig_comments_match_posts: false,
          ig_comments_hide_tag_only: true,
          ig_comments_limit_mentions: true,
          ig_comments_emoji_mode: 'emoji-only',
        },
      },
      {
        summary: 'Calm + hides Explore tab and stops feed & Reels autoplay.',
        patch: {
          ig_hide_explore_nav: true,
          ig_stop_autoplay: true,
        },
      },
    ),
  },
  reddit: {
    siteId: 'reddit',
    launchUrl: 'https://www.reddit.com/',
    filterSection: 'Filtering',
    quickMutePlaceholder: 'Mute a word or r/subreddit…',
    locatorKey: 'reddit_locators',
    controls: [
      boolBundle({
        id: 'ads-recs',
        label: 'Hide ads & recommendations',
        description: 'Promoted posts, suggestions & app nags',
        defaults: {
          reddit_hide_sponsored: true,
          reddit_hide_suggested: true,
          reddit_hide_promos: true,
        },
      }),
      {
        kind: 'toggle',
        id: 'hide-sidebar',
        key: 'reddit_hide_sidebar',
        label: 'Hide right sidebar',
        description: 'Popular Communities & community rail',
        defaultValue: false,
      },
      {
        kind: 'toggle',
        id: 'stop-autoplay',
        key: 'reddit_stop_autoplay',
        label: 'Stop video autoplay',
        description: 'Feed videos stay paused until clicked',
        defaultValue: false,
      },
      {
        kind: 'bundle',
        id: 'meme-replies',
        label: 'Hide GIF & meme replies',
        description: 'Hides image/GIF-only & emoji-only comments',
        onPatch: {
          reddit_comments_match_posts: false,
          reddit_comments_media_mode: 'media-only',
          reddit_comments_emoji_mode: 'emoji-only',
        },
        offPatch: {
          reddit_comments_media_mode: 'allow',
          reddit_comments_emoji_mode: 'allow',
        },
        defaults: {
          reddit_comments_match_posts: false,
          reddit_comments_media_mode: 'allow',
          reddit_comments_emoji_mode: 'allow',
        },
        matchValues: {
          reddit_comments_media_mode: ['media-only', 'all'],
          reddit_comments_emoji_mode: ['emoji-only', 'limit'],
        },
      },
    ],
    modeDefaults: {
      reddit_hide_sponsored: true,
      reddit_hide_suggested: true,
      reddit_hide_promos: true,
      reddit_hide_games: false,
      reddit_hide_recent: false,
      reddit_stop_autoplay: false,
      reddit_comments_match_posts: false,
      reddit_comments_media_mode: 'allow',
      reddit_comments_emoji_mode: 'allow',
      reddit_hide_sidebar: false,
    },
    optionLabels: {
      reddit_hide_games: 'Games nav',
      reddit_hide_recent: 'Recent Posts widget',
    },
    modes: tieredModes(
      {
        summary: 'Hides Promoted & Recommended posts plus app & signup promos.',
        patch: {
          reddit_hide_sponsored: true,
          reddit_hide_suggested: true,
          reddit_hide_promos: true,
        },
      },
      {
        summary: 'Clean + stops autoplay, hides GIF-only comments, trims Games & Recent.',
        patch: {
          reddit_hide_games: true,
          reddit_hide_recent: true,
          reddit_stop_autoplay: true,
          reddit_comments_match_posts: false,
          reddit_comments_media_mode: 'media-only',
          reddit_comments_emoji_mode: 'emoji-only',
        },
      },
      {
        summary: 'Calm + removes the entire right sidebar for wider reading.',
        patch: {
          reddit_hide_sidebar: true,
        },
      },
    ),
  },
  gmail: {
    siteId: 'gmail',
    launchUrl: 'https://mail.google.com/',
    filterSection: 'Inbox Filtering',
    quickMutePlaceholder: 'Mute a sender or subject…',
    locatorKey: 'gmail_locators',
    controls: [
      {
        kind: 'toggle',
        id: 'hide-ads',
        key: 'gmail_hide_ads',
        label: 'Hide inbox ads',
        description: 'Sponsored rows in Promotions & Social',
        defaultValue: true,
      },
      {
        kind: 'toggle',
        id: 'hide-gemini',
        key: 'gmail_hide_gemini',
        label: 'Hide Gemini AI',
        description: 'Ask Gemini header button & triggers',
        defaultValue: false,
      },
      {
        kind: 'toggle',
        id: 'hide-chat-meet',
        key: 'gmail_hide_chat_meet',
        label: 'Hide Chat & Meet',
        description: 'Left Chat, Spaces & Meet switcher rail',
        defaultValue: false,
      },
      {
        kind: 'toggle',
        id: 'hide-side-panel',
        key: 'gmail_hide_side_panel',
        label: 'Hide right add-ons',
        description: 'Calendar, Keep, Tasks & Contacts strip',
        defaultValue: false,
      },
    ],
    modeDefaults: {
      gmail_hide_ads: true,
      gmail_hide_gemini: false,
      gmail_hide_chat_meet: false,
      gmail_hide_side_panel: false,
      gmail_hide_category_tabs: false,
    },
    optionLabels: {
      gmail_hide_category_tabs: 'Inbox category tabs',
    },
    modes: tieredModes(
      {
        summary: 'Hides sponsored ad rows in Promotions & Social tabs.',
        patch: {
          gmail_hide_ads: true,
        },
      },
      {
        summary: 'Clean + hides Ask Gemini buttons and the Chat & Meet rail.',
        patch: {
          gmail_hide_gemini: true,
          gmail_hide_chat_meet: true,
        },
      },
      {
        summary: 'Calm + hides right add-ons strip & inbox category tabs.',
        patch: {
          gmail_hide_side_panel: true,
          gmail_hide_category_tabs: true,
        },
      },
    ),
  },
  hackernews: {
    siteId: 'hackernews',
    launchUrl: 'https://news.ycombinator.com/',
    filterSection: 'Filtering',
    quickMutePlaceholder: 'Mute a topic, domain, or @author…',
    locatorKey: 'hackernews_locators',
    controls: [
      {
        kind: 'choice',
        id: 'front-page',
        key: 'hn_default_landing',
        label: 'Front page',
        description: 'Default listing when opening HN',
        defaultValue: 'news',
        choices: [
          { value: 'news', label: 'Top' },
          { value: 'best', label: 'Best' },
          { value: 'newest', label: 'New' },
        ],
        otherLabels: {
          front: 'Past',
          active: 'Active',
        },
      },
      {
        kind: 'choice',
        id: 'collapse-replies',
        key: 'hn_max_comment_depth',
        label: 'Replies',
        description: 'Folds deeper replies in threads',
        defaultValue: 'all',
        choices: [
          { value: 'all', label: 'All' },
          { value: '1', label: '1 level' },
          { value: '0', label: 'None' },
        ],
        otherLabels: {
          '2': '2 levels',
          '3': '3 levels',
        },
      },
      {
        kind: 'toggle',
        id: 'downvoted-comments',
        key: 'hn_hide_faded_comments',
        label: 'Hide downvoted comments',
        description: 'Faded comments & their replies',
        defaultValue: false,
      },
      boolBundle({
        id: 'points-karma',
        label: 'Hide points & karma',
        description: 'Story scores & your header karma',
        defaults: { hn_hide_scores: false, hn_hide_karma: false },
      }),
    ],
    modeDefaults: {
      hn_hide_jobs: true,
      hn_hide_faded_comments: false,
      hn_highlight_op: false,
      hn_widen_layout: false,
      hn_hide_scores: false,
      hn_hide_karma: false,
      hn_max_comment_depth: 'all',
      hn_hide_vote_arrows: false,
      hn_hide_ranks: false,
      hn_hide_footer: false,
      hn_hide_reply_form: false,
    },
    optionLabels: {
      hn_hide_jobs: 'YC job posts',
      hn_highlight_op: '[OP] badges',
      hn_widen_layout: 'Wide page layout',
      hn_hide_vote_arrows: 'Vote arrows',
      hn_hide_ranks: 'Rank numbers',
      hn_hide_footer: 'Footer & search',
      hn_hide_reply_form: 'Reply box',
    },
    modes: tieredModes(
      {
        summary: 'Hides YC jobs & downvoted comments, adds [OP] badges.',
        patch: {
          hn_hide_jobs: true,
          hn_hide_faded_comments: true,
          hn_highlight_op: true,
        },
      },
      {
        summary: 'Clean + widens layout, hides scores & karma, collapses deep replies.',
        patch: {
          hn_widen_layout: true,
          hn_hide_scores: true,
          hn_hide_karma: true,
          hn_max_comment_depth: '2',
        },
      },
      {
        summary: 'Calm + read-only view without votes, ranks, footer or reply box.',
        patch: {
          hn_max_comment_depth: '1',
          hn_hide_vote_arrows: true,
          hn_hide_ranks: true,
          hn_hide_footer: true,
          hn_hide_reply_form: true,
        },
      },
    ),
  },
  truthsocial: {
    siteId: 'truthsocial',
    launchUrl: 'https://truthsocial.com/',
    filterSection: 'Filtering',
    quickMutePlaceholder: 'Mute a word, @handle, or #tag…',
    locatorKey: 'truthsocial_locators',
    controls: [
      {
        kind: 'choice',
        id: 'home-tab',
        key: 'ts_default_home_tab',
        label: 'Home tab',
        description: 'Starting tab on Home timeline',
        defaultValue: 'default',
        choices: [
          { value: 'default', label: 'Default' },
          { value: 'following', label: 'Following' },
          { value: 'for-you', label: 'For You' },
        ],
        otherLabels: {
          groups: 'Groups',
          watch: 'Watch',
        },
      },
      boolBundle({
        id: 'ads-promos',
        label: 'Hide ads & promos',
        description: 'Ads, boosts, Truth+ Live TV & nags',
        defaults: {
          ts_hide_ads: true,
          ts_hide_truth_plus: true,
          ts_hide_logged_out_nags: true,
        },
      }),
      {
        kind: 'bundle',
        id: 'reply-spam',
        label: 'Filter reply spam',
        description: 'Hides all image/video, tag & emoji spam replies',
        onPatch: {
          ts_replies_match_posts: false,
          ts_replies_media_mode: 'all',
          ts_replies_hide_tag_only: true,
          ts_replies_limit_mentions: true,
          ts_replies_emoji_mode: 'limit',
        },
        offPatch: {
          ts_replies_media_mode: 'allow',
          ts_replies_hide_tag_only: false,
          ts_replies_limit_mentions: false,
          ts_replies_emoji_mode: 'allow',
        },
        defaults: {
          ts_replies_match_posts: false,
          ts_replies_media_mode: 'allow',
          ts_replies_hide_tag_only: false,
          ts_replies_limit_mentions: false,
          ts_replies_emoji_mode: 'allow',
        },
        matchValues: {
          ts_replies_emoji_mode: ['emoji-only', 'limit'],
        },
      },
      boolBundle({
        id: 'right-sidebar',
        label: 'Hide right sidebar',
        description: 'Removes right rail & widens timeline',
        defaults: { ts_hide_right_rail: false, ts_widen_feed: false },
      }),
    ],
    modeDefaults: {
      ts_hide_ads: true,
      ts_hide_truth_plus: true,
      ts_hide_logged_out_nags: true,
      ts_hide_announcements: false,
      ts_replies_match_posts: false,
      ts_replies_media_mode: 'allow',
      ts_replies_link_mode: 'allow',
      ts_replies_hide_tag_only: false,
      ts_replies_limit_mentions: false,
      ts_replies_emoji_mode: 'allow',
      ts_replies_default_sort: 'default',
      ts_default_home_tab: 'default',
      ts_hide_account_carousel: false,
      ts_hide_topics: false,
      ts_hide_suggested_groups: false,
      ts_hide_ai_search: false,
      ts_hide_right_rail: false,
      ts_widen_feed: false,
      ts_hide_messages_dock: false,
      ts_hide_tab_dots: false,
      ts_hide_nav_discover: false,
      ts_stop_autoplay: false,
    },
    optionLabels: {
      ts_hide_announcements: 'Promo banners',
      ts_replies_link_mode: 'Reply links',
      ts_replies_default_sort: 'Reply sort',
      ts_hide_account_carousel: 'Avatar carousel',
      ts_hide_topics: 'Trending Topics',
      ts_hide_suggested_groups: 'Suggested Groups',
      ts_hide_ai_search: 'AI search link',
      ts_hide_messages_dock: 'Messages dock',
      ts_hide_tab_dots: 'Unread dots',
      ts_hide_nav_discover: 'Discover links',
      ts_stop_autoplay: 'Video autoplay',
    },
    modes: tieredModes(
      {
        summary: 'Hides ads, Truth+ promos, site nags & all image/video replies.',
        patch: {
          ts_hide_ads: true,
          ts_hide_truth_plus: true,
          ts_hide_logged_out_nags: true,
          ts_hide_announcements: true,
          ts_replies_match_posts: false,
          ts_replies_media_mode: 'all',
        },
      },
      {
        summary: 'Clean + Following tab, Newest replies, blocks tag/emoji spam & sidebar noise.',
        patch: {
          ts_replies_hide_tag_only: true,
          ts_replies_limit_mentions: true,
          ts_replies_emoji_mode: 'limit',
          ts_replies_default_sort: 'newest',
          ts_default_home_tab: 'following',
          ts_hide_account_carousel: true,
          ts_hide_topics: true,
          ts_hide_suggested_groups: true,
          ts_hide_ai_search: true,
        },
      },
      {
        summary: 'Calm + text-only replies, wide feed without sidebar, dock or autoplay.',
        patch: {
          ts_replies_link_mode: 'all',
          ts_hide_right_rail: true,
          ts_widen_feed: true,
          ts_hide_messages_dock: true,
          ts_hide_tab_dots: true,
          ts_hide_nav_discover: true,
          ts_stop_autoplay: true,
        },
      },
    ),
  },
};

export function getSiteQuickConfig(siteId: string): SiteQuickConfig | undefined {
  return SITE_QUICK_CONFIGS[siteId];
}

/** Reads an option value from a raw map when its runtime type matches `fallback`. */
export function readOption<T extends OptionValue>(
  saved: Readonly<Record<string, OptionValue>>,
  key: string,
  fallback: T,
): T {
  const value = saved[key];
  return typeof value === typeof fallback ? (value as T) : fallback;
}

/** Collects every option key surfaced by a site's Quick Controls. */
export function getVisibleControlKeys(controls: readonly QuickControlSpec[]): Set<string> {
  const keys = new Set<string>();
  for (const control of controls) {
    if (control.kind === 'bundle') {
      for (const key of Object.keys(control.onPatch)) {
        keys.add(key);
      }
      for (const key of Object.keys(control.offPatch)) {
        keys.add(key);
      }
    } else {
      keys.add(control.key);
    }
  }
  return keys;
}

export interface BundleEvaluation {
  readonly state: 'on' | 'off' | 'partial';
  readonly activeCount: number;
  readonly totalCount: number;
}

/**
 * Evaluates a `QuickBundleControl` against the current option map.
 * Keys present only in `onPatch` (prerequisites like `post_filters: true`) must
 * hold for the bundle to be active; keys in `offPatch` are counted for `activeCount`/`totalCount`.
 */
export function evaluateBundleControl(
  control: QuickBundleControl,
  saved: Readonly<Record<string, OptionValue>>,
): BundleEvaluation {
  const read = (key: string): OptionValue | undefined =>
    saved[key] === undefined ? control.defaults[key] : saved[key];

  const trackedKeys = Object.keys(control.offPatch);
  const prerequisiteFailed = Object.entries(control.onPatch).some(
    ([key, expected]) => !Object.hasOwn(control.offPatch, key) && read(key) !== expected,
  );
  if (prerequisiteFailed) {
    return { state: 'off', activeCount: 0, totalCount: trackedKeys.length };
  }

  let activeCount = 0;
  for (const key of trackedKeys) {
    const actual = read(key);
    const accepted = control.matchValues?.[key];
    const isOn = accepted
      ? actual !== undefined && accepted.includes(actual)
      : actual === control.onPatch[key];
    if (isOn) {
      activeCount++;
    }
  }

  if (activeCount === trackedKeys.length && trackedKeys.length > 0) {
    return { state: 'on', activeCount, totalCount: trackedKeys.length };
  }
  if (activeCount === 0) {
    return { state: 'off', activeCount: 0, totalCount: trackedKeys.length };
  }
  return { state: 'partial', activeCount, totalCount: trackedKeys.length };
}

/** Describes how applying a mode would change a single Quick Control relative to `saved`. */
export interface ControlModeDelta {
  readonly label: string;
  readonly tone: 'on' | 'off' | 'neutral';
}

export function previewControlModeDelta(
  control: QuickControlSpec,
  projected: Readonly<Record<string, OptionValue>>,
  saved: Readonly<Record<string, OptionValue>>,
  currentBundle?: BundleEvaluation,
): ControlModeDelta | null {
  if (control.kind === 'toggle') {
    const current = readOption(saved, control.key, control.defaultValue);
    const next = readOption(projected, control.key, control.defaultValue);
    if (current === next) {
      return null;
    }
    return { label: next ? '→ On' : '→ Off', tone: next ? 'on' : 'off' };
  }

  if (control.kind === 'bundle') {
    const current = currentBundle ?? evaluateBundleControl(control, saved);
    const next = evaluateBundleControl(control, projected);
    if (current.state === next.state && current.activeCount === next.activeCount) {
      return null;
    }
    if (next.state === 'on') {
      return { label: '→ On', tone: 'on' };
    }
    if (next.state === 'off') {
      return { label: '→ Off', tone: 'off' };
    }
    return { label: `→ ${next.activeCount}/${next.totalCount}`, tone: 'neutral' };
  }

  const current = readOption(saved, control.key, control.defaultValue);
  const next = readOption(projected, control.key, control.defaultValue);
  if (current === next) {
    return null;
  }
  const choiceLabel =
    control.choices.find((c) => c.value === next)?.label ?? control.otherLabels?.[next] ?? next;
  return { label: `→ ${choiceLabel}`, tone: 'on' };
}

export function detectActiveMode(
  modes: readonly StarterModeSpec[],
  saved: Readonly<Record<string, OptionValue>>,
  defaults: Readonly<Record<string, OptionValue>>,
): StarterModeId | null {
  const keys = Object.keys(defaults);
  for (let i = modes.length - 1; i >= 0; i--) {
    const mode = modes[i];
    if (!mode) {
      continue;
    }
    const checkKeys = keys.length > 0 ? keys : Object.keys(mode.patch);
    const matches = checkKeys.every((key) => {
      const expected = Object.hasOwn(mode.patch, key) ? mode.patch[key] : defaults[key];
      const actual = saved[key] === undefined ? defaults[key] : saved[key];
      return actual === expected;
    });
    if (matches) {
      return mode.id;
    }
  }
  return null;
}

/** True when any mode-tracked key in `saved` differs from its factory default. */
export function hasCustomModeValue(
  saved: Readonly<Record<string, OptionValue>>,
  defaults: Readonly<Record<string, OptionValue>>,
): boolean {
  return Object.keys(defaults).some(
    (key) => saved[key] !== undefined && saved[key] !== defaults[key],
  );
}

export interface StarterModeDiff {
  readonly totalChanges: number;
  /** Number of non-default hidden settings that applying `mode` would overwrite. */
  readonly hiddenCustomOverrides: number;
  /** Deduplicated human-readable names of hidden settings that would be overwritten. */
  readonly hiddenOverrideLabels: readonly string[];
}

/** Counts how many settings applying `mode` would modify and names overwritten hidden custom settings. */
export function diffStarterMode(
  mode: StarterModeSpec,
  saved: Readonly<Record<string, OptionValue>>,
  defaults: Readonly<Record<string, OptionValue>>,
  visibleControlKeys: ReadonlySet<string>,
  optionLabels: Readonly<Record<string, string>> = {},
): StarterModeDiff {
  let totalChanges = 0;
  let hiddenCustomOverrides = 0;
  const hiddenOverrideLabels: string[] = [];
  const seenLabels = new Set<string>();
  const target: Record<string, OptionValue> = { ...defaults, ...mode.patch };

  for (const [key, expected] of Object.entries(target)) {
    const actual = saved[key] === undefined ? defaults[key] : saved[key];
    if (actual !== expected) {
      totalChanges++;
      if (!visibleControlKeys.has(key) && actual !== defaults[key]) {
        hiddenCustomOverrides++;
        const label = optionLabels[key] ?? key;
        if (!seenLabels.has(label)) {
          seenLabels.add(label);
          hiddenOverrideLabels.push(label);
        }
      }
    }
  }
  return { totalChanges, hiddenCustomOverrides, hiddenOverrideLabels };
}

/** Formats overwritten hidden override labels into a compact, readable confirmation clause. */
export function formatHiddenOverrideSummary(labels: readonly string[]): string {
  if (labels.length === 0) {
    return '';
  }
  if (labels.length <= 2) {
    return labels.join(' & ');
  }
  return `${labels[0]}, ${labels[1]} & ${labels.length - 2} more`;
}

/** Resolves the next stepped playback speed option value (anchoring `defaultValue` at `neutralIndex`). */
export function stepOptionSpeed(
  config: Extract<QuickVideoSpeedConfig, { readonly kind: 'option-steps' }>,
  current: string,
  direction: -1 | 1,
): string {
  const index = config.steps.findIndex((step) => step.value === current);
  const anchor = index === -1 ? config.neutralIndex : index;
  const nextIndex = Math.max(0, Math.min(config.steps.length - 1, anchor + direction));
  return config.steps[nextIndex]?.value ?? config.defaultValue;
}

const QUICK_MUTE_DOMAIN_OR_URL =
  /^(?:https?:\/\/|www\.)|[a-z0-9-]+\.(?:com|org|net|io|co|gov|edu|app|dev|tv|news)(?:\/|$)/i;

const AUTHOR_AT_SITES: ReadonlySet<string> = new Set([
  'facebook',
  'x',
  'instagram',
  'hackernews',
  'truthsocial',
]);
const STRIP_AT_AUTHOR_SITES: ReadonlySet<string> = new Set([
  'facebook',
  'instagram',
  'hackernews',
  'truthsocial',
  'youtube',
]);
const HASHTAG_SITES: ReadonlySet<string> = new Set(['facebook', 'x', 'instagram', 'truthsocial']);
const LINK_URL_SITES: ReadonlySet<string> = new Set(['facebook', 'x', 'youtube', 'truthsocial']);
const DOMAIN_SITES: ReadonlySet<string> = new Set(['reddit', 'hackernews']);

function detectQuickMuteTarget(term: string, siteId: string): string {
  if (term.startsWith('@')) {
    if (siteId === 'gmail') {
      return 'sender';
    }
    if (siteId === 'youtube') {
      return 'channel';
    }
    if (AUTHOR_AT_SITES.has(siteId)) {
      return 'author';
    }
  }
  if (term.startsWith('#') && HASHTAG_SITES.has(siteId)) {
    return 'hashtags';
  }
  if (siteId === 'reddit') {
    if (/^r\/[a-z0-9_]+$/i.test(term)) {
      return 'subreddit';
    }
    if (/^u\/[a-z0-9_-]+$/i.test(term)) {
      return 'author';
    }
  }
  if (QUICK_MUTE_DOMAIN_OR_URL.test(term)) {
    if (LINK_URL_SITES.has(siteId)) {
      return 'link_urls';
    }
    if (DOMAIN_SITES.has(siteId)) {
      return 'domain';
    }
  }
  return 'text';
}

/**
 * Builds a safe, reversible (hide with a note) filter for the Quick Popup's
 * 1-line Quick Mute bar, mirroring `createQuickHideFilter` without pulling full
 * site adapters into `popup.html`. Supports comma-separated phrases plus smart
 * `@account`, `@channel`, `#hashtag`, `r/subreddit`, and URL normalization per site.
 */
export function createQuickMuteFilter(rawTerm: string, siteId: string): Filter | null {
  const rawParts = rawTerm
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const first = rawParts[0];
  if (!first || !Object.hasOwn(SITE_QUICK_CONFIGS, siteId)) {
    return null;
  }

  const target = rawParts.length === 1 ? detectQuickMuteTarget(first, siteId) : 'text';

  const normalize = (part: string): string => {
    if (
      (target === 'author' || target === 'channel') &&
      STRIP_AT_AUTHOR_SITES.has(siteId) &&
      part.startsWith('@')
    ) {
      return part.slice(1).trim();
    }
    // Hashtag parts hold tags without the `#`.
    if (target === 'hashtags' && part.startsWith('#')) {
      return part.slice(1).trim();
    }
    if (target === 'domain' && (part.includes('://') || part.includes('/'))) {
      try {
        const parsed = new URL(part.includes('://') ? part : `https://${part}`);
        return parsed.hostname.replace(/^www\./i, '');
      } catch {
        return part;
      }
    }
    return part;
  };

  const terms: string[] = [];
  for (const part of rawParts) {
    const cleaned = normalize(part);
    if (cleaned && !terms.some((existing) => existing.toLowerCase() === cleaned.toLowerCase())) {
      terms.push(cleaned);
    }
  }
  if (terms.length === 0) {
    return null;
  }

  return newFilter({
    name: `Mute “${terms.join(', ')}”`,
    join: 'any',
    conditions: [{ ...newCondition(target), values: terms }],
    actions: [{ ...newAction('hide'), note: true, noteText: 'Muted “{match}”' }],
  });
}
