import type { YouTubePage } from '../feature';
import { createHideClutterFeature } from '../../../features/shared/hide-clutter';
import {
  YT_AD_SLOTS,
  YT_AI_ASK_CANDIDATE,
  YT_AMBIENT_MODE,
  YT_ENDSCREENS,
  YT_HOME_CHIPS,
  YT_HOME_SHELVES,
  YT_LIVE_CHAT_FRAME,
  YT_MERCH_SHELF,
  YT_SHORTS_ALL,
  YT_WATCH_COMMENTS,
  YT_WATCH_RELATED,
} from '../selectors';

const ASK_BUTTON_RE = /^(?:ask|ask about this video|ask youtube)$/i;

function resolveAskTarget(el: Element): Element | null {
  if (el.getAttribute('target-id') === 'PAyouchat') {
    return el;
  }
  const btn = el.querySelector('button');
  const label = (btn?.getAttribute('aria-label') ?? el.textContent ?? '').trim();
  if (ASK_BUTTON_RE.test(label)) {
    return el;
  }
  return null;
}

/**
 * Reversible YouTube clutter removal covering Shorts shelves & nav links,
 * Home chips/shelves, display/companion ad slots (presentation-only), AI Ask
 * buttons & `PAyouchat` panel, channel merch, endscreens, Ambient Mode glow,
 * Watch comments, and Watch sidebar recommendations.
 */
export default createHideClutterFeature<YouTubePage>({
  id: 'yt_hide_clutter',
  section: 'Navigation & Clutter',
  rules: [
    {
      key: 'yt_hide_shorts',
      spec: YT_SHORTS_ALL,
      group: 'Shorts & Feeds',
      title: 'Hide Shorts shelves & nav links',
      description:
        'Remove Shorts shelves from Home, Subscriptions, and Search, plus the Shorts sidebar link and channel tab.',
      keywords: ['shorts', 'reels', 'vertical', 'shelves'],
    },
    {
      key: 'yt_hide_ad_slots',
      spec: YT_AD_SLOTS,
      group: 'Shorts & Feeds',
      title: 'Hide banner & companion ad slots',
      description:
        'Collapse display banners and Watch companion ad slots visually without blocking or altering ad requests.',
      keywords: ['ads', 'masthead', 'banner', 'companion', 'sponsored'],
      default: true,
    },
    {
      key: 'yt_hide_home_chips',
      spec: YT_HOME_CHIPS,
      group: 'Shorts & Feeds',
      title: 'Hide Home category chips',
      description: 'Hide the horizontal topic chip bar at the top of the Home feed.',
      keywords: ['chips', 'topics', 'tags', 'home'],
    },
    {
      key: 'yt_hide_home_shelves',
      spec: YT_HOME_SHELVES,
      group: 'Shorts & Feeds',
      title: 'Hide Home news & promo shelves',
      description: 'Hide Top news, Playables, Podcasts, and promotional shelves on the Home feed.',
      keywords: ['news', 'playables', 'podcasts', 'shelves', 'promo'],
    },
    {
      key: 'yt_hide_ai_ask',
      spec: YT_AI_ASK_CANDIDATE,
      group: 'Watch Page',
      title: 'Hide AI Ask buttons & panel',
      description:
        'Hide YouTube AI Ask buttons in the search box, under the video and inside the player, plus the Ask side panel.',
      keywords: ['ai', 'ask', 'gemini', 'youchat', 'assistant'],
      zeroFlashCss:
        'ytd-engagement-panel-section-list-renderer[target-id="PAyouchat"] { display: none !important; }',
      target: resolveAskTarget,
    },
    {
      key: 'yt_hide_merch',
      spec: YT_MERCH_SHELF,
      group: 'Watch Page',
      title: 'Hide channel merch shelves',
      description: 'Hide product and merchandise carousels below videos on Watch pages.',
      keywords: ['merch', 'shop', 'store', 'products'],
    },
    {
      key: 'yt_hide_endscreens',
      spec: YT_ENDSCREENS,
      group: 'Watch Page',
      title: 'Hide end-screen video cards',
      description: 'Hide recommended video and subscribe overlay cards at the end of playback.',
      keywords: ['endscreen', 'end cards', 'overlay', 'outro'],
    },
    {
      key: 'yt_hide_ambient',
      spec: YT_AMBIENT_MODE,
      group: 'Watch Page',
      title: 'Disable Ambient Mode glow',
      description:
        'Hide YouTube’s large `#cinematics` glow canvases behind the player to reduce GPU usage.',
      keywords: ['ambient', 'cinematics', 'glow', 'gpu', 'performance'],
    },
    {
      key: 'yt_hide_comments',
      spec: YT_WATCH_COMMENTS,
      group: 'Watch Page',
      title: 'Hide Watch comments',
      description: 'Hide the comments section below videos on Watch pages.',
      keywords: ['comments', 'focus', 'distraction'],
    },
    {
      key: 'yt_hide_related',
      spec: YT_WATCH_RELATED,
      group: 'Watch Page',
      title: 'Hide Watch sidebar recommendations',
      description: 'Hide the right-hand recommended videos sidebar on Watch pages.',
      keywords: ['related', 'sidebar', 'recommendations', 'focus', 'up next'],
    },
    {
      key: 'yt_hide_live_chat',
      spec: YT_LIVE_CHAT_FRAME,
      section: 'Live Chat',
      group: 'Live Streams',
      title: 'Hide Live Chat panel',
      description: 'Hide the Live Chat panel next to YouTube live streams and premieres.',
      keywords: ['live', 'chat', 'stream', 'hide'],
    },
  ],
});
