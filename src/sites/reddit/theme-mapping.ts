import type { SiteThemeMapping } from '../../core/theming';
import { hexWithAlpha } from '../../core/theming';

const REDDIT_SOFT_SURFACES = [
  'header',
  'nav',
  '#left-sidebar-container',
  '#right-sidebar-container',
  'shreddit-post',
] as const;

/**
 * Maps Feed Sanity's semantic `ThemePalette` onto Reddit Shreddit's CSS custom
 * properties (`--color-neutral-*`, `--color-brand-*`, `--shreddit-*`), light
 * DOM chrome, AND nested open Shadow DOM Web Components via `shadowExtraCss`.
 */
export const redditThemeMapping: SiteThemeMapping = {
  siteId: 'reddit',
  rootSelectors: [':root', 'html.theme-dark', 'html.theme-light', 'shreddit-app'],
  adaptive: {
    enabled: true,
    brandColors: ['#ff4500', '#d93900'],
    mediaPreserveSelectors: ['shreddit-player *', 'shreddit-player-2 *'],
  },
  colorVars: {
    // Shreddit design system tokens (inherited across Shadow DOM boundaries)
    '--color-neutral-background': (p) => p.background,
    '--color-neutral-background-strong': (p) => p.surface,
    '--color-neutral-background-weak': (p) => p.surfaceAlt,
    '--color-neutral-background-hover': (p) => hexWithAlpha(p.text, 0.08),
    '--color-neutral-background-selected': (p) => hexWithAlpha(p.accent, 0.14),
    '--color-neutral-content': (p) => p.text,
    '--color-neutral-content-strong': (p) => p.text,
    '--color-neutral-content-weak': (p) => p.textMuted,
    '--color-neutral-border': (p) => p.border,
    '--color-neutral-border-weak': (p) => p.border,
    '--color-neutral-border-strong': (p) => hexWithAlpha(p.text, 0.25),
    '--color-brand-background': (p) => p.accent,
    '--color-brand-background-hover': (p) => hexWithAlpha(p.accent, 0.88),
    '--color-brand-content': (p) => p.accent,
    '--color-tone-1': (p) => p.text,
    '--color-tone-2': (p) => p.textMuted,
    '--color-tone-7': (p) => p.background,
    '--shreddit-content-background': (p) => p.background,
    '--shreddit-header-background': (p) => p.surface,
  },
  extraCss: (p) =>
    `
shreddit-app, main, reddit-header-large {
  background-color: ${p.background} !important;
  color: ${p.text} !important;
  scrollbar-color: ${p.border} ${p.background} !important;
}
${REDDIT_SOFT_SURFACES.join(', ')} {
  background-color: ${p.surface} !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
`.trim(),
  shadowExtraCss: (p) =>
    `
:where(.post-card, .shreddit-card, article, header, aside) {
  background-color: ${p.surface} !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
:where(.credit-bar, .post-meta, .muted, small) {
  color: ${p.textMuted} !important;
}
:where(a, .subreddit-link) {
  color: ${p.accent};
}
`.trim(),
  surfaces: {
    transparentShell: ['reddit-header-large'],
    softSurfaces: REDDIT_SOFT_SURFACES,
    leafCards: ['recent-posts', 'shreddit-subreddit-header'],
    feedCards: ['shreddit-post'],
    primaryCtas: [
      'reddit-header-large a[href$="/submit"]',
      'header a[href$="/submit"]',
      '#create-post',
      'button[slot="create-post"]',
    ],
  },
};
