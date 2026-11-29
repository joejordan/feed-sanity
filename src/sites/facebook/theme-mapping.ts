import type { SiteThemeMapping } from '../../core/theming';
import { hexWithAlpha, LOADER_SCOPE, SEARCH_INPUT_SELECTOR } from '../../core/theming';
import { FB_STORIES_ATTR, FB_THEATER_ATTR } from '../../facebook/feature';

const FB_THEATER_ROOT = `html[${FB_THEATER_ATTR}="1"]`;
const FB_STORIES_ROOT = `html[${FB_STORIES_ATTR}="1"]`;
// Keep nested `div.__fb-dark-mode` theaters (Reels, Photo/Video lightboxes) dark under
// light themes, EXCEPT on `/stories/` where Comet wraps the full Stories push-view
// (including its "All stories" sidebar & chrome) inside a nested `.__fb-dark-mode` layer.
const FB_NESTED_DARK_THEATER = `html:not([${FB_STORIES_ATTR}="1"]) body .__fb-dark-mode`;
const FB_THEATER_SCOPE_LIST = [
  FB_NESTED_DARK_THEATER,
  `${FB_THEATER_ROOT} [role="main"]`,
  `${FB_THEATER_ROOT} [role="dialog"]`,
] as const;
const FB_THEATER_SCOPES = FB_THEATER_SCOPE_LIST.join(',\n');
const FB_THEATER_CANVAS_SELECTORS = `${FB_THEATER_ROOT},\n${FB_THEATER_ROOT} body,\n${FB_THEATER_ROOT} [role="main"]`;

const FB_DARK_FILTER_PRIMARY_ICON = 'invert(89%) sepia(6%) hue-rotate(185deg)';
const FB_DARK_FILTER_SECONDARY_ICON =
  'invert(62%) sepia(98%) saturate(12%) hue-rotate(175deg) brightness(90%) contrast(96%)';

const FB_DARK_THEATER_VARS = `
  --web-wash: #000000 !important;
  --wash: #000000 !important;
  --base-wash: #000000 !important;
  --surface-background: #242526 !important;
  --card-background: #242526 !important;
  --card-background-flat: #242526 !important;
  --card-background-wash: #18191a !important;
  --popover-background: #242526 !important;
  --comment-background: #3a3b3c !important;
  --input-background: #3a3b3c !important;
  --secondary-button-background: rgba(255, 255, 255, 0.1) !important;
  --secondary-button-background-floating: #3a3b3c !important;
  --secondary-button-text: #e4e6eb !important;
  --primary-text: #e4e6eb !important;
  --secondary-text: #b0b3b8 !important;
  --placeholder-text: #b0b3b8 !important;
  --primary-icon: #e4e6eb !important;
  --secondary-icon: #b0b3b8 !important;
  --placeholder-icon: #b0b3b8 !important;
  --filter-primary-icon: ${FB_DARK_FILTER_PRIMARY_ICON} !important;
  --filter-secondary-icon: ${FB_DARK_FILTER_SECONDARY_ICON} !important;
  --divider: #3e4042 !important;
  --fs-reveal-canvas: #000000 !important;
`.trim();

function buildFbTheaterDarkCss(includeTextColor: boolean): readonly string[] {
  const colorDecl = includeTextColor ? '\n  color: #e4e6eb !important;' : '';
  return [
    `${FB_THEATER_CANVAS_SELECTORS} {\n  background-color: #000000 !important;${colorDecl}\n}`,
    `${FB_THEATER_SCOPES} {\n  ${FB_DARK_THEATER_VARS}\n}`,
  ];
}

/** Maps Feed Sanity's semantic `ThemePalette` onto Facebook's Meta Comet CSS custom properties. */
export const facebookThemeMapping: SiteThemeMapping = {
  siteId: 'facebook',
  // Anchor `.__fb-dark-mode` / `.__fb-light-mode` to `:root` so light themes never overwrite
  // nested `div.__fb-dark-mode` media theaters (Reels, Photo/Video lightboxes), while explicitly
  // theming nested mode wrappers on `/stories/` so SPA push-views respond to themes & toggles.
  rootSelectors: [
    ':root',
    ':root.__fb-dark-mode',
    ':root.__fb-light-mode',
    `${FB_STORIES_ROOT} .__fb-dark-mode`,
    `${FB_STORIES_ROOT} .__fb-light-mode`,
  ],
  adaptive: {
    enabled: true,
    brandColors: ['#0866ff', '#1877f2'],
    mediaPreserveSelectors: [
      '[role="dialog"] video',
      '[data-pagelet="Stories"] *',
      '[data-video-id]',
      '[data-video-id] *',
      ...FB_THEATER_SCOPE_LIST.flatMap((sel) => [sel, `${sel} *`]),
    ],
  },
  colorVars: {
    '--web-wash': (p) => p.background,
    '--wash': (p) => p.background,
    '--base-wash': (p) => p.background,
    '--surface-background': (p) => p.surface,
    '--card-background': (p) => p.surface,
    '--card-background-flat': (p) => p.surface,
    '--card-background-wash': (p) => p.background,
    '--nav-bar-background': (p) => p.surface,
    '--nav-bar-background-gradient': (p) =>
      `linear-gradient(to top, ${p.surface}, ${hexWithAlpha(p.surface, 0)})`,
    '--nav-bar-background-gradient-wash': (p) =>
      `linear-gradient(to top, ${p.background}, ${hexWithAlpha(p.background, 0)})`,
    '--messenger-card-background': (p) => p.surface,
    '--messenger-application-background': (p) => p.background,
    '--popover-background': (p) => p.surface,
    '--comment-background': (p) => p.surfaceAlt,
    '--input-background': (p) => p.surfaceAlt,
    '--secondary-button-background': (p) => p.surfaceAlt,
    '--secondary-button-background-floating': (p) => p.surface,
    '--secondary-button-text': (p) => p.text,
    '--disabled-button-background': (p) => hexWithAlpha(p.surfaceAlt, 0.7),
    '--background-deemphasized': (p) => p.surfaceAlt,
    '--hosted-view-selected-state': (p) => hexWithAlpha(p.accent, 0.14),
    '--primary-text': (p) => p.text,
    '--secondary-text': (p) => p.textMuted,
    '--placeholder-text': (p) => p.textMuted,
    '--disabled-text': (p) => hexWithAlpha(p.textMuted, 0.55),
    '--primary-icon': (p) => p.text,
    '--secondary-icon': (p) => p.textMuted,
    '--placeholder-icon': (p) => p.textMuted,
    '--disabled-icon': (p) => hexWithAlpha(p.textMuted, 0.55),
    '--filter-primary-icon': (p) =>
      p.colorScheme === 'dark'
        ? FB_DARK_FILTER_PRIMARY_ICON
        : 'invert(8%) sepia(10%) saturate(200%) saturate(200%) saturate(166%) hue-rotate(177deg) brightness(104%) contrast(91%)',
    '--filter-secondary-icon': (p) =>
      p.colorScheme === 'dark'
        ? FB_DARK_FILTER_SECONDARY_ICON
        : 'invert(39%) sepia(21%) saturate(200%) saturate(109.5%) hue-rotate(174deg) brightness(94%) contrast(86%)',
    '--filter-disabled-icon': (p) =>
      p.colorScheme === 'dark'
        ? 'invert(100%) opacity(30%)'
        : 'invert(80%) sepia(6%) saturate(200%) saturate(120%) hue-rotate(173deg) brightness(98%) contrast(89%)',
    '--divider': (p) => p.border,
    '--media-inner-border': (p) => p.border,
    '--scroll-thumb': (p) => p.border,
    '--accent': (p) => p.accent,
    '--blue-link': (p) => p.accent,
    '--active-tab-color': (p) => p.accent,
    '--primary-button-background': (p) => p.accent,
    '--primary-button-text': (p) => p.accentText,
    '--primary-button-icon': (p) => p.accentText,
    '--primary-deemphasized-button-background': (p) => hexWithAlpha(p.accent, 0.16),
    '--primary-deemphasized-button-hovered': (p) => hexWithAlpha(p.accent, 0.24),
    '--primary-deemphasized-button-text': (p) => p.accent,
    '--negative': (p) => p.danger,
    '--progress-ring-neutral-background': (p) => hexWithAlpha(p.textMuted, 0.24),
    '--progress-ring-neutral-foreground': (p) => p.accent,
    '--progress-ring-blue-background': (p) => hexWithAlpha(p.accent, 0.24),
    '--progress-ring-blue-foreground': (p) => p.accent,
    '--progress-ring-on-media-background': () => 'rgb(255 255 255 / 24%)',
    '--progress-ring-on-media-foreground': (p) => p.accent,
    '--glimmer-spinner-icon': (p) => p.accent,
    '--glimmer-base-opaque': (p) => p.surfaceAlt,
    '--glimmer-high-contrast-base-opaque': (p) => p.border,
    '--hover-overlay': (p) =>
      p.colorScheme === 'dark' ? 'rgb(255 255 255 / 7%)' : 'rgb(0 0 0 / 5%)',
    '--press-overlay': (p) =>
      p.colorScheme === 'dark' ? 'rgb(255 255 255 / 13%)' : 'rgb(0 0 0 / 10%)',
    '--overlay-alpha-80': (p) => hexWithAlpha(p.background, p.colorScheme === 'dark' ? 0.72 : 0.58),
  },
  extraCss: (p) => {
    const rules = [
      `${LOADER_SCOPE} {
  --base-blue: ${p.accent} !important;
  --accent: ${p.accent} !important;
  --progress-ring-blue-foreground: ${p.accent} !important;
  --progress-ring-neutral-foreground: ${p.accent} !important;
}`,
    ];
    if (p.colorScheme === 'light') {
      // Keep always-dark Reels and photo/video media theaters and on-video controls (volume,
      // search, mute, play/pause, close) dark with crisp white icons under light themes.
      rules.push(
        ...buildFbTheaterDarkCss(true),
        `[data-video-id] {
  --primary-icon: #ffffff !important;
  --secondary-icon: rgba(255, 255, 255, 0.82) !important;
  --primary-text: #ffffff !important;
  --secondary-text: rgba(255, 255, 255, 0.82) !important;
  --filter-primary-icon: invert(100%) !important;
  --filter-secondary-icon: invert(85%) !important;
  --secondary-button-background: rgba(0, 0, 0, 0.45) !important;
  --secondary-button-background-floating: rgba(0, 0, 0, 0.55) !important;
  --secondary-button-text: #ffffff !important;
}`,
      );
    }
    return rules.join('\n');
  },
  surfaces: {
    transparentShell: ['[role="feed"]'],
    leafCards: ['[role="complementary"] [role="region"]'],
    feedCards: ['[data-pagelet^="FeedUnit_"]'],
    searchContainers: [
      `label:not(form[role="search"] label):has(> ${SEARCH_INPUT_SELECTOR}, > :is(div, span) > ${SEARCH_INPUT_SELECTOR})`,
      'form[role="search"]',
    ],
    // Bare `[role="dialog"]` is handled as an `overlayScope` (re-binding `--fs-reveal-canvas`
    // without painting opaque full-viewport curtains over Comet modal centering frames),
    // while `popups` inherits `DEFAULT_POPUPS` (`[role="menu"]`, `[role="listbox"]`).
    revealCssVars: (p, { cardAlpha, popupAlpha, surfaceBg }) => {
      const surface = p?.surface ?? surfaceBg;
      const cardBg = hexWithAlpha(surface, cardAlpha);
      return {
        '--web-wash': 'transparent',
        '--wash': 'transparent',
        '--base-wash': 'transparent',
        '--card-background-wash': 'transparent',
        '--messenger-application-background': 'transparent',
        '--nav-bar-background-gradient': 'transparent',
        '--nav-bar-background-gradient-wash': 'transparent',
        '--card-background': cardBg,
        '--card-background-flat': cardBg,
        '--surface-background': cardBg,
        '--nav-bar-background': hexWithAlpha(surface, Math.max(0.92, cardAlpha)),
        '--popover-background': hexWithAlpha(surface, popupAlpha),
      };
    },
    extraRevealCss: (p, { cardAlpha, popupAlpha, surfaceBg }) => {
      const popBg = hexWithAlpha(p?.surface ?? surfaceBg, popupAlpha);
      const nonTheaterDialogSel = `html:not([${FB_THEATER_ATTR}="1"]) [role="dialog"]:not(.__fb-dark-mode, .__fb-dark-mode *)`;
      const dialogSel = p
        ? `${nonTheaterDialogSel},\n${FB_STORIES_ROOT} [role="dialog"]`
        : nonTheaterDialogSel;
      const rules = [
        `${dialogSel} {
  --card-background: ${popBg} !important;
  --card-background-flat: ${popBg} !important;
  --surface-background: ${popBg} !important;
  --popover-background: ${popBg} !important;
}`,
      ];
      if (p?.colorScheme === 'light') {
        rules.push(...buildFbTheaterDarkCss(false));
      } else if (!p) {
        const darkCardBg = hexWithAlpha('#242526', cardAlpha);
        const darkNavBg = hexWithAlpha('#242526', Math.max(0.92, cardAlpha));
        const darkPopBg = hexWithAlpha('#242526', popupAlpha);
        const lightCardBg = hexWithAlpha('#ffffff', cardAlpha);
        const lightNavBg = hexWithAlpha('#ffffff', Math.max(0.92, cardAlpha));
        const lightPopBg = hexWithAlpha('#ffffff', popupAlpha);
        rules.push(
          `${FB_THEATER_CANVAS_SELECTORS} {\n  background-color: #000000 !important;\n}`,
          `${FB_THEATER_SCOPES} {\n  --web-wash: #000000 !important;\n  --wash: #000000 !important;\n  --base-wash: #000000 !important;\n  --fs-reveal-canvas: #000000 !important;\n}`,
          // Under Site Default + Studio Backdrop (`!p`), preserve each nested `/stories/`
          // mode wrapper's own surface polarity so untouched native text never lands on an
          // opposite-polarity surface (e.g. white text on a white card in Light-mode FB).
          `${FB_STORIES_ROOT} .__fb-dark-mode {
  --card-background: ${darkCardBg} !important;
  --card-background-flat: ${darkCardBg} !important;
  --surface-background: ${darkCardBg} !important;
  --nav-bar-background: ${darkNavBg} !important;
  --popover-background: ${darkPopBg} !important;
}`,
          `${FB_STORIES_ROOT} .__fb-dark-mode [role="dialog"] {
  --card-background: ${darkPopBg} !important;
  --card-background-flat: ${darkPopBg} !important;
  --surface-background: ${darkPopBg} !important;
  --popover-background: ${darkPopBg} !important;
}`,
          `${FB_STORIES_ROOT} .__fb-light-mode {
  --card-background: ${lightCardBg} !important;
  --card-background-flat: ${lightCardBg} !important;
  --surface-background: ${lightCardBg} !important;
  --nav-bar-background: ${lightNavBg} !important;
  --popover-background: ${lightPopBg} !important;
}`,
        );
      }
      return rules.join('\n');
    },
  },
};
