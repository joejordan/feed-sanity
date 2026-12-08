import type { SiteThemeMapping, ThemePalette } from '../../core/theming';
import { hexWithAlpha, mixHex } from '../../core/theming';

const YOUTUBE_SEARCH_CONTAINERS = [
  // Direct-child Classic / mweb search pill (`<yt-searchbox> > .ytSearchboxComponentInputBox`),
  // leaving the outer rectangular `<yt-searchbox>` host unstyled so theme fills and focus rings
  // hug the pill's curved silhouette instead of painting a rectangle around it.
  'yt-searchbox > .ytSearchboxComponentInputBox',
  // Wrapped Classic & single-line Unified ("Ask YouTube") rounded search pill (`border-radius: 40px`).
  'yt-searchbox .ytSearchboxComponentInputContainer:not(.ytSearchboxComponentInputContainerIsFocused) > .ytSearchboxComponentInputBox',
  // Expanded Unified search container when focused (`border-radius: 24px`).
  'yt-searchbox .ytSearchboxComponentInputContainer.ytSearchboxComponentInputContainerIsFocused',
] as const;

const YOUTUBE_CINEMATICS_SELECTOR =
  '#cinematics, #cinematics-container, #cinematics-full-bleed-container';

// Vertical cards where the 16:9 video thumbnail spans the entire top edge (`y = 0`),
// so top-edge surface trims (e.g. Snowcap drifts/icicles, Candy Glaze icing) drape over
// the top of the thumbnail via `::before` without overlapping text titles.
const YOUTUBE_VERTICAL_FEED_CARDS = [
  'ytd-rich-item-renderer',
  'ytd-grid-renderer yt-lockup-view-model',
  'yt-horizontal-list-renderer yt-lockup-view-model',
] as const;

// Scope standalone `yt-lockup-view-model` cards to non-rich-grid surfaces so inner lockups
// inside `ytd-rich-item-renderer` on Home/Subscriptions/Channel grids never double-match
// (which stacked translucent card fills and produced double underlines on 1-line cards).
// Horizontal Watch-sidebar (`#related`) and Search cards stay outside `YOUTUBE_VERTICAL_FEED_CARDS`
// so their video titles at `y = 0` stay in front of host `background-image` trims.
const YOUTUBE_FEED_CARDS = [
  ...YOUTUBE_VERTICAL_FEED_CARDS,
  '#related yt-lockup-view-model',
  'ytd-search yt-lockup-view-model',
  'ytd-video-renderer',
] as const;

// Unobtrusive non-thumbnail leaf cards where top-edge surface finishes (e.g. Snowcap drifts/icicles,
// Candy Glaze icing) render unobstructed without overlapping video thumbnails or scrollable panels.
// Community posts are scoped under `ytd-item-section-renderer` (standalone Posts tabs) so in-feed
// Home posts nested inside `ytd-rich-item-renderer > ... > ytd-backstage-post-thread-renderer`
// never double-match `leafCards`.
const YOUTUBE_CONTENT_CARDS = [
  'ytd-watch-metadata #description.ytd-watch-metadata',
  'ytd-item-section-renderer ytd-backstage-post-thread-renderer > ytd-backstage-post-renderer',
] as const;

const YOUTUBE_LEAF_CARDS = [...YOUTUBE_FEED_CARDS, ...YOUTUBE_CONTENT_CARDS] as const;

// Keep `material.feedHover` active when YouTube's external `#video-preview` portal covers
// the thumbnail and steals native `:hover` away from the underlying card.
const YOUTUBE_FEED_HOVER_STATES: readonly string[] = YOUTUBE_FEED_CARDS.map((sel) =>
  sel === 'ytd-video-renderer'
    ? `${sel}:has([style*="--ytd-video-preview-anchor"])`
    : `${sel}:has(.ytLockupViewModelHost > .ytSpecTouchFeedbackShapeHovered, [style*="--ytd-video-preview-anchor"])`,
);

const YOUTUBE_HIDE_CINEMATICS_CSS = `${YOUTUBE_CINEMATICS_SELECTOR} {\n  display: none !important;\n}`;

// Suppress YouTube's per-video thumbnail-sampled `-12px` touch-feedback hover halo on lockups
// (random colors + height mismatch against `ytd-rich-item-renderer`), while keeping the host
// `<yt-touch-feedback-shape>` mounted for `.ytSpecTouchFeedbackShapeHovered` and leaving
// nested button ripples (e.g. the `⋮` overflow menu) untouched.
const YOUTUBE_LOCKUP_HOVER_HALO_SELECTORS = [
  '.ytLockupViewModelHost > yt-touch-feedback-shape > .ytSpecTouchFeedbackShapeHoverEffect',
  '.ytLockupViewModelHost > yt-touch-feedback-shape > .ytSpecTouchFeedbackShapeFill',
  '.ytLockupViewModelHost > yt-touch-feedback-shape > .ytSpecTouchFeedbackShapeStroke',
] as const;

const YOUTUBE_HIDE_LOCKUP_HOVER_HALO_CSS = `${YOUTUBE_LOCKUP_HOVER_HALO_SELECTORS.join(',\n')} {\n  display: none !important;\n}`;

// Clip the rich-shelf "Show more" divider mask container to match its inner pill button so
// sharp 90-degree background corners do not protrude over Studio backdrops.
const YOUTUBE_SHELF_MORE_PILL_CSS =
  '.button-container.ytd-rich-shelf-renderer {\n  border-radius: 9999px !important;\n}';

const YOUTUBE_SHARED_HOST_CSS = [
  YOUTUBE_HIDE_CINEMATICS_CSS,
  YOUTUBE_HIDE_LOCKUP_HOVER_HALO_CSS,
  YOUTUBE_SHELF_MORE_PILL_CSS,
].join('\n');

const YOUTUBE_LOTTIE_WHITE_INK = [
  'rgb(255,255,255)',
  'rgb(255, 255, 255)',
  '#ffffff',
  '#fff',
  'white',
] as const;

const YOUTUBE_LOTTIE_DARK_INK = [
  'rgb(15,15,15)',
  'rgb(15, 15, 15)',
  'rgb(3,3,3)',
  'rgb(3, 3, 3)',
  'rgb(0,0,0)',
  'rgb(0, 0, 0)',
  '#0f0f0f',
  '#030303',
  '#000000',
  '#000',
  'black',
] as const;

function compileYouTubeLottieIconCss(hostPrefix: string, values: readonly string[]): string {
  return (['stroke', 'fill'] as const)
    .map((attr) => {
      const matchers = values.map((v) => `[${attr}="${v}" i]`).join(', ');
      return `${hostPrefix} like-button-view-model lottie-component svg [${attr}]:is(${matchers}) {\n  ${attr}: currentColor !important;\n}`;
    })
    .join('\n');
}

const YOUTUBE_LOTTIE_ICON_CSS: Readonly<Record<ThemePalette['colorScheme'], string>> = {
  light: compileYouTubeLottieIconCss('html[dark]', YOUTUBE_LOTTIE_WHITE_INK),
  dark: compileYouTubeLottieIconCss('html:not([dark])', YOUTUBE_LOTTIE_DARK_INK),
};

function buildYouTubeColorVars(): Record<string, (p: ThemePalette) => string> {
  return {
    // YouTube `color-version="v2_0"` baseline semantic tokens (replaces retired `--yt-spec-*`).
    '--yt-sys-color-baseline--base-background': (p) => p.background,
    '--yt-sys-color-baseline--raised-background': (p) => p.surface,
    '--yt-sys-color-baseline--surface-container': (p) => p.surface,
    '--yt-sys-color-baseline--menu-background': (p) => p.surface,
    '--yt-sys-color-baseline--inverted-background': (p) => p.text,
    '--yt-sys-color-baseline--inverted-background-hover': (p) => mixHex(p.text, p.background, 0.16),
    '--yt-sys-color-baseline--additive-background': (p) => hexWithAlpha(p.text, 0.08),
    '--yt-sys-color-baseline--additive-background-inverse': (p) => hexWithAlpha(p.background, 0.12),
    '--yt-sys-color-baseline--outline': (p) => p.border,
    '--yt-sys-color-baseline--outline-inverse': (p) => hexWithAlpha(p.background, 0.2),
    '--yt-sys-color-baseline--text-primary': (p) => p.text,
    '--yt-sys-color-baseline--text-primary-inverse': (p) => p.background,
    '--yt-sys-color-baseline--text-secondary': (p) => p.textMuted,
    '--yt-sys-color-baseline--text-secondary-inverse': (p) => hexWithAlpha(p.background, 0.72),
    '--yt-sys-color-baseline--text-disabled': (p) => hexWithAlpha(p.textMuted, 0.55),
    '--yt-sys-color-baseline--text-disabled-inverse': (p) => hexWithAlpha(p.background, 0.45),
    '--yt-sys-color-baseline--call-to-action': (p) => p.accent,
    '--yt-sys-color-baseline--call-to-action-inverse': (p) => p.accentText,
    '--yt-sys-color-baseline--suggested-action': (p) => hexWithAlpha(p.accent, 0.16),
    '--yt-sys-color-baseline--suggested-action-inverse': (p) => p.accent,
    '--yt-sys-color-baseline--touch-response': (p) => hexWithAlpha(p.text, 0.12),
    '--yt-sys-color-baseline--touch-response-inverse': (p) => hexWithAlpha(p.background, 0.16),
    '--yt-sys-color-baseline--wordmark-text': (p) => p.text,
    '--yt-sys-color-baseline--red-indicator': (p) => p.accent,
    '--yt-sys-color-baseline--brand-red-contrast': (p) => p.accent,
    '--yt-sys-color-baseline--error-indicator': (p) => p.danger,
    '--yt-sys-color-baseline--error-background-red': (p) => hexWithAlpha(p.danger, 0.16),
    '--yt-sys-color-baseline--themed-overlay-background': (p) => hexWithAlpha(p.background, 0.85),

    // Live Chat (`iframe#chatframe`) surface and typography tokens.
    '--yt-live-chat-background-color': (p) => p.surface,
    '--yt-live-chat-action-panel-background-color': (p) => p.surface,
    '--yt-live-chat-secondary-background-color': (p) => p.surfaceAlt,
    '--yt-live-chat-header-background-color': (p) => p.surface,
    '--yt-live-chat-primary-text-color': (p) => p.text,
    '--yt-live-chat-secondary-text-color': (p) => p.textMuted,
    '--yt-live-chat-tertiary-text-color': (p) => hexWithAlpha(p.textMuted, 0.78),
    '--yt-live-chat-author-chip-owner-background-color': (p) => p.accent,
    '--yt-live-chat-author-chip-owner-text-color': (p) => p.accentText,
    '--yt-live-chat-toast-background-color': (p) => p.surfaceAlt,
    '--yt-live-chat-toast-text-color': (p) => p.text,
    '--yt-live-chat-dialog-background-color': (p) => p.surface,
    '--yt-live-chat-dialog-text-color': (p) => p.text,
  };
}

/**
 * Maps Feed Sanity's semantic `ThemePalette` onto YouTube's `color-version="v2_0"`
 * design system (`--yt-sys-color-baseline--*`), Polymer app shell, frosted masthead,
 * Watch/Shorts surfaces, and same-origin Live Chat (`iframe#chatframe`).
 */
export const youtubeThemeMapping: SiteThemeMapping = {
  siteId: 'youtube',
  rootSelectors: [
    ':root',
    'html',
    'html[dark]',
    'html[color-version="v2_0"]',
    'html[color-version="v2_0"][dark]',
    '[dark]',
    '[light]',
  ],
  colorVars: buildYouTubeColorVars(),
  adaptive: {
    enabled: true,
    brandColors: ['#ff0000', '#ff0033', '#cc0000', '#3ea6ff', '#065fd4'],
    mediaPreserveSelectors: [
      '#movie_player',
      '#movie_player *',
      '#shorts-player',
      '#shorts-player *',
      '#cinematics',
      '#cinematics *',
      'ytd-thumbnail img',
      'yt-thumbnail-view-model img',
      'yt-thumbnail-overlay-progress-bar-view-model *',
    ],
  },
  extraCss: (p) =>
    `
ytd-app,
ytd-browse,
ytd-watch-flexy,
ytd-search,
ytd-shorts {
  background-color: ${p.background} !important;
  color: ${p.text} !important;
}
#background.ytd-masthead {
  background-color: ${hexWithAlpha(p.background, 0.88)} !important;
  border-bottom: 1px solid ${p.border} !important;
}
ytd-app:not([masthead-hidden]) {
  --ytd-toolbar-height: calc(56px + var(--fs-ribbon-top, 0px)) !important;
}
ytd-app:not([masthead-hidden]) ytd-masthead {
  padding-top: var(--fs-ribbon-top, 0px) !important;
}
ytd-app:not([masthead-hidden]) #background.ytd-masthead {
  top: 0 !important;
  height: calc(56px + var(--fs-ribbon-top, 0px)) !important;
}
ytd-mini-guide-renderer,
#guide-content.ytd-app {
  background-color: ${p.background} !important;
  color: ${p.text} !important;
}
ytd-multi-page-menu-renderer,
ytd-menu-popup-renderer,
tp-yt-paper-dialog {
  background-color: ${p.surface} !important;
  color: ${p.text} !important;
  border-color: ${p.border} !important;
}
ytd-watch-metadata {
  --yt-saturated-base-background: ${p.background} !important;
  --yt-saturated-raised-background: ${p.surface} !important;
  --yt-saturated-additive-background: ${hexWithAlpha(p.text, 0.08)} !important;
  --yt-saturated-text-primary: ${p.text} !important;
  --yt-saturated-text-secondary: ${p.textMuted} !important;
  --yt-saturated-inverted-background: ${p.text} !important;
  --yt-saturated-text-primary-inverse: ${p.background} !important;
  --yt-saturated-outline: ${p.border} !important;
  --yt-saturated-card-outline: ${p.border} !important;
  --yt-saturated-overlay-background: ${hexWithAlpha(p.background, 0.85)} !important;
  --yt-saturated-overlay-text-primary: ${p.text} !important;
}
${YOUTUBE_SHARED_HOST_CSS}
ytd-watch-metadata #description.ytd-watch-metadata,
ytd-live-chat-frame#chat {
  background-color: ${p.surface} !important;
  border-color: ${p.border} !important;
}
yt-live-chat-app,
yt-live-chat-renderer,
yt-live-chat-header-renderer,
yt-live-chat-message-input-renderer {
  background-color: ${p.surface} !important;
  color: ${p.text} !important;
}
${YOUTUBE_LOTTIE_ICON_CSS[p.colorScheme]}
`.trim(),
  surfaces: {
    transparentShell: [
      'ytd-app',
      'ytd-browse',
      'ytd-watch-flexy',
      'ytd-search',
      'ytd-shorts',
      'ytd-page-manager',
    ],
    columns: ['ytd-mini-guide-renderer', '#guide-content.ytd-app'],
    softSurfaces: ['ytd-live-chat-frame#chat', 'ytd-playlist-panel-renderer'],
    leafCards: YOUTUBE_LEAF_CARDS,
    feedCards: YOUTUBE_FEED_CARDS,
    feedHoverStates: YOUTUBE_FEED_HOVER_STATES,
    feedHoverOverlay: true,
    feedHoverPortalSelectors: [
      'ytd-video-preview.ytdVideoPreviewActive',
      'ytd-video-preview[active]',
    ],
    feedCardTopTrimOverlay: YOUTUBE_VERTICAL_FEED_CARDS,
    feedCardRadius: 12,
    feedHoverSuppressSelectors: YOUTUBE_LOCKUP_HOVER_HALO_SELECTORS,
    popups: ['ytd-multi-page-menu-renderer', 'ytd-menu-popup-renderer', 'tp-yt-paper-dialog'],
    searchContainers: YOUTUBE_SEARCH_CONTAINERS,
    primaryCtas: [
      'ytd-subscribe-button-renderer button.yt-spec-button-shape-next--filled',
      'ytd-subscribe-button-renderer button.ytSpecButtonShapeNextFilled',
    ],
    extraRevealCss: (palette) => (palette ? '' : YOUTUBE_SHARED_HOST_CSS),
  },
};
