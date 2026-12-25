import type { SiteThemeMapping } from '../../core/theming';
import {
  hexWithAlpha,
  insetSurfaceColor,
  LOADER_SCOPE,
  SEARCH_INPUT_SELECTOR,
} from '../../core/theming';
import { FB_MODE_SYNC_ATTR } from '../../facebook/display-mode-page';
import { FB_STORIES_ATTR, FB_STORIES_STAGE_ATTR, FB_THEATER_ATTR } from '../../facebook/feature';

const FB_THEATER_ROOT = `html[${FB_THEATER_ATTR}="1"]`;
const FB_STORIES_ROOT = `html[${FB_STORIES_ATTR}="1"]`;
const FB_STORIES_STAGE_SEL = `[${FB_STORIES_STAGE_ATTR}="1"]`;
const FB_STORIES_STAGE_TARGETS = ['[role="main"]', FB_STORIES_STAGE_SEL] as const;
const FB_STORIES_STAGE_LIST = FB_STORIES_STAGE_TARGETS.map((sel) => `${FB_STORIES_ROOT} ${sel}`);
const FB_STORIES_OUTSIDE_STAGE = `:not(${FB_STORIES_STAGE_TARGETS.flatMap((sel) => [sel, `${sel} *`]).join(', ')})`;
// On a light Facebook page (`html.__fb-light-mode`), nested `.__fb-dark-mode` wrappers are
// always forced-dark media stages/controls (including `/stories/` push-view video stages and
// on-video controls), so never rewrite them as Stories chrome. Only on dark Facebook pages
// (`html:not(.__fb-light-mode)`) does `/stories/` sidebar chrome carry `.__fb-dark-mode`.
const FB_STORIES_DARK_CHROME = `html:not(.__fb-light-mode)[${FB_STORIES_ATTR}="1"] .__fb-dark-mode${FB_STORIES_OUTSIDE_STAGE}`;
const FB_STORIES_LIGHT_CHROME = `${FB_STORIES_ROOT} .__fb-light-mode${FB_STORIES_OUTSIDE_STAGE}`;
const FB_SYNCED_DARK = `[${FB_MODE_SYNC_ATTR}="dark"]`;
// Nested `div.__fb-dark-mode` wrappers under a light page are always forced-dark media
// stages/controls (Stories stage, Reels, photo viewer) that stay dark under light themes.
// On a dark page, two exceptions drop the guard: `/stories/` (where Comet wraps the sidebar
// chrome in a nested `.__fb-dark-mode` layer while the viewer stage stays always-dark) and
// pages whose mode `set-display-mode` aligned to a dark theme, where nested dark wrappers
// follow the page.
const FB_NESTED_DARK_THEATER_LIST = [
  'html.__fb-light-mode body .__fb-dark-mode',
  `html:not(.__fb-light-mode, [${FB_STORIES_ATTR}="1"], ${FB_SYNCED_DARK}) body .__fb-dark-mode`,
] as const;
// Comet repeats the page's own mode class on portaled layer roots (post/comment dialogs),
// each comment and the comment box, and each wrapper re-declares Facebook's tokens, so the
// theme must reach them too. A light page always qualifies; a dark page only once
// `set-display-mode` aligned it to a dark theme, since forced-dark controls share the class.
// Anchored on `html`, not `:root`, so the shadow `:root` -> `:host()` rewrite leaves them valid.
const FB_LIGHT_PAGE = `html.__fb-light-mode:not([${FB_STORIES_ATTR}="1"])`;
const FB_SYNCED_DARK_PAGE = `html.__fb-dark-mode${FB_SYNCED_DARK}:not([${FB_STORIES_ATTR}="1"])`;
const FB_NESTED_LIGHT_MIRROR = `${FB_LIGHT_PAGE} body .__fb-light-mode`;
const FB_NESTED_DARK_MIRROR = `${FB_SYNCED_DARK_PAGE} body .__fb-dark-mode`;
// Root reveal vars also land on every mirrored wrapper, so wrappers inside a dialog (which
// paints no background of its own) need the dialog's opaque surface re-bound on themselves.
const FB_DIALOG_MIRRORS = [
  `${FB_LIGHT_PAGE} [role="dialog"]:not(.__fb-dark-mode, .__fb-dark-mode *) .__fb-light-mode`,
  `${FB_SYNCED_DARK_PAGE} [role="dialog"] .__fb-dark-mode`,
].join(',\n');
const FB_THEATER_SCOPE_LIST = [
  ...FB_NESTED_DARK_THEATER_LIST,
  `${FB_THEATER_ROOT} [role="main"]`,
  `${FB_THEATER_ROOT} [role="dialog"]`,
  ...FB_STORIES_STAGE_LIST,
] as const;
const FB_THEATER_SCOPES = [
  ...FB_THEATER_SCOPE_LIST,
  ...FB_STORIES_STAGE_LIST.flatMap((stage) => [
    `${stage} .__fb-dark-mode`,
    `${stage} .__fb-light-mode`,
  ]),
].join(',\n');
const FB_THEATER_CANVAS_SELECTORS = [
  FB_THEATER_ROOT,
  `${FB_THEATER_ROOT} body`,
  `${FB_THEATER_ROOT} [role="main"]`,
  ...FB_STORIES_STAGE_LIST,
].join(',\n');

const FB_DARK_FILTER_PRIMARY_ICON = 'invert(89%) sepia(6%) hue-rotate(185deg)';
const FB_DARK_FILTER_SECONDARY_ICON =
  'invert(62%) sepia(98%) saturate(12%) hue-rotate(175deg) brightness(90%) contrast(96%)';
const FB_DARK_FILTER_PLACEHOLDER_ICON =
  'invert(59%) sepia(11%) saturate(200%) saturate(135%) hue-rotate(176deg) brightness(96%) contrast(94%)';

const FB_DARK_THEATER_VARS = `
  color-scheme: dark !important;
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
  --disabled-button-background: rgba(255, 255, 255, 0.1) !important;
  --background-deemphasized: rgba(255, 255, 255, 0.1) !important;
  --primary-text: #e4e6eb !important;
  --secondary-text: #b0b3b8 !important;
  --placeholder-text: #b0b3b8 !important;
  --disabled-text: rgba(255, 255, 255, 0.3) !important;
  --primary-icon: #e4e6eb !important;
  --secondary-icon: #b0b3b8 !important;
  --placeholder-icon: #b0b3b8 !important;
  --disabled-icon: rgba(255, 255, 255, 0.3) !important;
  --filter-primary-icon: ${FB_DARK_FILTER_PRIMARY_ICON} !important;
  --filter-secondary-icon: ${FB_DARK_FILTER_SECONDARY_ICON} !important;
  --filter-disabled-icon: invert(100%) opacity(30%) !important;
  --filter-placeholder-icon: ${FB_DARK_FILTER_PLACEHOLDER_ICON} !important;
  --hover-overlay: rgba(255, 255, 255, 0.1) !important;
  --press-overlay: rgba(255, 255, 255, 0.2) !important;
  --overlay-alpha-80: rgba(11, 11, 11, 0.8) !important;
  --divider: #3e4042 !important;
  --media-inner-border: rgba(255, 255, 255, 0.05) !important;
  --scroll-thumb: rgba(255, 255, 255, 0.3) !important;
  --fs-reveal-canvas: #000000 !important;
`.trim();

const FB_THEATER_DARK_RULES = [
  `${FB_THEATER_CANVAS_SELECTORS} {\n  background-color: #000000 !important;\n  color: #e4e6eb !important;\n}`,
  `${FB_THEATER_SCOPES} {\n  ${FB_DARK_THEATER_VARS}\n}`,
] as const;

function buildFbSurfaceRule(
  selector: string,
  cardBg: string,
  popBg: string,
  extra?: { readonly navBg?: string; readonly revealCanvas?: string },
): string {
  const navLine = extra?.navBg ? `\n  --nav-bar-background: ${extra.navBg} !important;` : '';
  const canvasLine = extra?.revealCanvas
    ? `\n  --fs-reveal-canvas: ${extra.revealCanvas} !important;`
    : '';
  return `${selector} {
  --card-background: ${cardBg} !important;
  --card-background-flat: ${cardBg} !important;
  --surface-background: ${cardBg} !important;${navLine}
  --popover-background: ${popBg} !important;${canvasLine}
}`;
}

/** Maps Feed Sanity's semantic `ThemePalette` onto Facebook's Meta Comet CSS custom properties. */
export const facebookThemeMapping: SiteThemeMapping = {
  siteId: 'facebook',
  // Anchor `.__fb-dark-mode` to `:root` so light themes never overwrite nested
  // `div.__fb-dark-mode` media controls (Reels, photo viewer). Nested wrappers in the page's
  // own mode (light pages, or dark pages aligned to a dark theme) and `/stories/` chrome
  // wrappers are themed explicitly so dialogs, comments and SPA push-views follow the theme.
  rootSelectors: [
    ':root',
    ':root.__fb-dark-mode',
    ':root.__fb-light-mode',
    FB_NESTED_LIGHT_MIRROR,
    FB_NESTED_DARK_MIRROR,
    FB_STORIES_DARK_CHROME,
    FB_STORIES_LIGHT_CHROME,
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
    '--messenger-reply-background': insetSurfaceColor,
    '--chat-incoming-message-bubble-background-color': insetSurfaceColor,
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
      // Keep always-dark Reels, Stories stage, and photo/video media theaters plus on-video
      // controls (volume, search, mute, play/pause, close, poster name) crisp light over dark.
      rules.push(
        ...FB_THEATER_DARK_RULES,
        `[data-video-id],
${FB_STORIES_STAGE_LIST.map((stage) => `${stage} [data-id]`).join(',\n')} {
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
      const nonTheaterDialogSel = [
        `html:not([${FB_THEATER_ATTR}="1"]) [role="dialog"]:not(.__fb-dark-mode, .__fb-dark-mode *, ${FB_STORIES_STAGE_SEL}, ${FB_STORIES_STAGE_SEL} *)`,
        `${FB_SYNCED_DARK_PAGE}:not([${FB_THEATER_ATTR}="1"]) [role="dialog"]`,
      ].join(',\n');
      const dialogSel = p
        ? `${nonTheaterDialogSel},\n${FB_STORIES_ROOT} [role="dialog"]${FB_STORIES_OUTSIDE_STAGE}`
        : nonTheaterDialogSel;
      const rules = [
        buildFbSurfaceRule(dialogSel, popBg, popBg),
        buildFbSurfaceRule(FB_DIALOG_MIRRORS, popBg, popBg, { revealCanvas: popBg }),
        `${FB_THEATER_CANVAS_SELECTORS} {\n  background-color: #000000 !important;\n}`,
        `${FB_THEATER_SCOPES} {\n  --web-wash: #000000 !important;\n  --wash: #000000 !important;\n  --base-wash: #000000 !important;\n  --fs-reveal-canvas: #000000 !important;\n}`,
      ];
      if (p?.colorScheme === 'light') {
        rules.push(buildFbSurfaceRule(FB_THEATER_SCOPES, '#242526', '#242526'));
      } else if (!p) {
        const navAlpha = Math.max(0.92, cardAlpha);
        const darkPopBg = hexWithAlpha('#242526', popupAlpha);
        const lightPopBg = hexWithAlpha('#ffffff', popupAlpha);
        // Under Site Default + Studio Backdrop (`!p`), preserve each nested `/stories/`
        // mode wrapper's own surface polarity (outside the always-dark viewer stage) so
        // untouched native text never lands on an opposite-polarity surface.
        rules.push(
          buildFbSurfaceRule(
            FB_STORIES_DARK_CHROME,
            hexWithAlpha('#242526', cardAlpha),
            darkPopBg,
            { navBg: hexWithAlpha('#242526', navAlpha) },
          ),
          buildFbSurfaceRule(
            `${FB_STORIES_DARK_CHROME} [role="dialog"]${FB_STORIES_OUTSIDE_STAGE}`,
            darkPopBg,
            darkPopBg,
            { revealCanvas: darkPopBg },
          ),
          buildFbSurfaceRule(
            FB_STORIES_LIGHT_CHROME,
            hexWithAlpha('#ffffff', cardAlpha),
            lightPopBg,
            { navBg: hexWithAlpha('#ffffff', navAlpha) },
          ),
          buildFbSurfaceRule(
            `${FB_STORIES_LIGHT_CHROME} [role="dialog"]${FB_STORIES_OUTSIDE_STAGE}`,
            lightPopBg,
            lightPopBg,
            { revealCanvas: lightPopBg },
          ),
        );
      }
      return rules.join('\n');
    },
  },
};
