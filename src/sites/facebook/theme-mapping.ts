import type { SiteThemeMapping } from '../../core/theming';
import { hexWithAlpha, LOADER_SCOPE, SEARCH_INPUT_SELECTOR } from '../../core/theming';

/** Maps Feed Sanity's semantic `ThemePalette` onto Facebook's Meta Comet CSS custom properties. */
export const facebookThemeMapping: SiteThemeMapping = {
  siteId: 'facebook',
  rootSelectors: [':root', '.__fb-dark-mode', '.__fb-light-mode'],
  adaptive: {
    enabled: true,
    brandColors: ['#0866ff', '#1877f2'],
    mediaPreserveSelectors: ['[role="dialog"] video', '[data-pagelet="Stories"] *'],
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
        ? 'invert(89%) sepia(6%) hue-rotate(185deg)'
        : 'invert(8%) sepia(10%) saturate(200%) saturate(200%) saturate(166%) hue-rotate(177deg) brightness(104%) contrast(91%)',
    '--filter-secondary-icon': (p) =>
      p.colorScheme === 'dark'
        ? 'invert(62%) sepia(98%) saturate(12%) hue-rotate(175deg) brightness(90%) contrast(96%)'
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
  extraCss: (p) =>
    `
${LOADER_SCOPE} {
  --base-blue: ${p.accent} !important;
  --accent: ${p.accent} !important;
  --progress-ring-blue-foreground: ${p.accent} !important;
  --progress-ring-neutral-foreground: ${p.accent} !important;
}
`.trim(),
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
    extraRevealCss: (p, { popupAlpha, surfaceBg }) => {
      const popBg = hexWithAlpha(p?.surface ?? surfaceBg, popupAlpha);
      return `
[role="dialog"] {
  --card-background: ${popBg} !important;
  --card-background-flat: ${popBg} !important;
  --surface-background: ${popBg} !important;
  --popover-background: ${popBg} !important;
}`.trim();
    },
  },
};
