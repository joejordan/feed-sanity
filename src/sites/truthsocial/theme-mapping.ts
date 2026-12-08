import type { SiteThemeMapping, ThemePalette } from '../../core/theming';
import { hexToRgbTriplet, hexWithAlpha, mixHex, TEXT_INPUT_SELECTOR } from '../../core/theming';
import { TS_STATUS_SELECTOR } from './selectors';

const TRUTHSOCIAL_COLOR_VARS: Readonly<Record<string, (p: ThemePalette) => string>> = {
  // Shadcn semantic tokens (identical semantic roles in both light and .dark modes)
  '--background': (p) => p.background,
  '--foreground': (p) => p.text,
  '--card': (p) => p.surface,
  '--card-foreground': (p) => p.text,
  '--popover': (p) => p.surface,
  '--popover-foreground': (p) => p.text,
  '--primary': (p) => p.accent,
  '--primary-foreground': (p) => p.accentText,
  '--secondary': (p) => p.accentSecondary ?? p.accent,
  '--secondary-foreground': (p) => p.accentText,
  '--muted': (p) => p.surfaceAlt,
  '--muted-foreground': (p) => p.textMuted,
  '--accent': (p) => p.surfaceAlt,
  '--accent-foreground': (p) => p.text,
  '--border': (p) => p.border,
  '--input': (p) => p.border,
  '--ring': (p) => p.accent,
  '--destructive': (p) => p.danger,
  '--destructive-foreground': () => '#ffffff',
  '--placeholder': (p) => p.surfaceAlt,

  // Brand & gradient palette tokens
  '--color-primary-100': (p) => hexWithAlpha(p.accent, 0.14),
  '--color-primary-200': (p) => hexWithAlpha(p.accent, 0.24),
  '--color-primary-400': (p) => p.accent,
  '--color-primary-500': (p) => p.accent,
  '--color-primary-600': (p) => mixHex(p.accent, p.text, 0.12),
  '--color-secondary-400': (p) => p.accentSecondary ?? p.accent,
  '--color-secondary-500': (p) => p.accentSecondary ?? p.accent,
  '--color-accent-blue': (p) => p.accent,
  '--color-gradient-start': (p) => p.accent,
  '--color-gradient-end': (p) => p.accentSecondary ?? p.accent,
  '--tp-base': (p) => p.surface,
  '--tp-glow': (p) => p.accent,
};

/**
 * Maps Feed Sanity's semantic `ThemePalette` onto Truth Social's shadcn token
 * layer, polarity-aware Tailwind v4 `--color-gray-*` ladder, sticky rails,
 * Virtuoso timeline, modals, floating Messages dock, and `em-emoji-picker`.
 */
export const truthSocialThemeMapping: SiteThemeMapping = {
  siteId: 'truthsocial',
  rootSelectors: [':root', 'html.dark', '.dark'],
  adaptive: {
    enabled: true,
    brandColors: ['#5448ee', '#818cf8', '#4338ca', '#ff4775'],
    mediaPreserveSelectors: [
      '.media-gallery *',
      '[data-testid="video-container"] *',
      '[data-testid="still-image-container"] *',
      '[role="region"][aria-roledescription="carousel"] *',
    ],
  },
  colorVars: TRUTHSOCIAL_COLOR_VARS,
  extraCss: (p) => {
    const hoverTint = hexWithAlpha(p.text, 0.06);
    const frostedBg = hexWithAlpha(p.background, 0.9);
    const popupShadow =
      p.colorScheme === 'dark'
        ? '0 8px 28px rgb(0 0 0 / 55%), 0 0 1px rgb(255 255 255 / 12%)'
        : '0 8px 28px rgb(0 0 0 / 14%), 0 0 1px rgb(0 0 0 / 12%)';

    return `
/* === 1. Polarity-aware Tailwind v4 gray ladder so all 4 host×theme combinations stay WCAG-crisp === */
html.dark {
  --color-gray-950: ${p.background} !important;
  --color-gray-900: ${p.background} !important;
  --color-gray-850: ${p.surface} !important;
  --color-gray-800: ${p.surfaceAlt} !important;
  --color-gray-700: ${p.border} !important;
  --color-gray-600: ${p.textMuted} !important;
  --color-gray-500: ${p.textMuted} !important;
  --color-gray-400: ${mixHex(p.textMuted, p.text, 0.35)} !important;
  --color-gray-300: ${mixHex(p.textMuted, p.text, 0.65)} !important;
  --color-gray-200: ${p.text} !important;
  --color-gray-100: ${p.text} !important;
  --color-gray-50: ${p.text} !important;
}
html:not(.dark) {
  --color-gray-50: ${p.background} !important;
  --color-gray-100: ${p.surface} !important;
  --color-gray-200: ${p.surfaceAlt} !important;
  --color-gray-300: ${p.border} !important;
  --color-gray-400: ${mixHex(p.border, p.textMuted, 0.45)} !important;
  --color-gray-500: ${p.textMuted} !important;
  --color-gray-600: ${p.textMuted} !important;
  --color-gray-700: ${p.textMuted} !important;
  --color-gray-800: ${mixHex(p.textMuted, p.text, 0.7)} !important;
  --color-gray-850: ${p.text} !important;
  --color-gray-900: ${p.text} !important;
  --color-gray-950: ${p.text} !important;
}

/* === 2. Document canvas, page shell, sticky rails, and mobile nav === */
html,
body,
#root {
  background-color: var(--fs-reveal-canvas, ${p.background}) !important;
  color: ${p.text} !important;
  scrollbar-color: ${p.border} ${p.background} !important;
}
main {
  background-color: var(--fs-reveal-canvas, ${p.background}) !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
aside.sticky,
nav.sticky {
  background-color: var(--fs-reveal-canvas, ${frostedBg}) !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}

/* === 3. Status cards, quoted posts, link cards, and action bars === */
${TS_STATUS_SELECTOR} {
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
${TS_STATUS_SELECTOR}:hover {
  background-color: ${hoverTint} !important;
}
[data-testid="quoted-status"] {
  background-color: ${p.surface} !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
p[data-testid="markup"] {
  color: ${p.text} !important;
}
p[data-testid="markup"] a.mention,
p[data-testid="markup"] a.hashtag,
p[data-testid="markup"] a[href^="http"] {
  color: ${p.accent} !important;
}
[data-testid="status-action-bar"] button {
  color: ${p.textMuted} !important;
}
[data-testid="status-action-bar"] button:hover {
  color: ${p.accent} !important;
}

/* === 4. Right rail cards, announcements, modals, Messages dock, and inputs === */
[data-testid="truth-plus-panel"],
[data-testid="announcement"],
[data-testid="sign-up-panel"],
[data-testid="modal-component"],
[role="menu"],
[role="listbox"],
[role="dialog"],
div.messages-trigger {
  background-color: ${p.surface} !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
[data-testid="modal-component"],
[role="menu"],
[role="listbox"],
div.messages-trigger {
  box-shadow: ${popupShadow} !important;
}
${TEXT_INPUT_SELECTOR},
textarea,
select,
[role="combobox"] {
  background-color: ${p.surfaceAlt} !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
[role="combobox"] ${TEXT_INPUT_SELECTOR} {
  background-color: transparent !important;
  border-color: transparent !important;
  color: ${p.text} !important;
}

/* === 5. Emoji-mart picker web component === */
em-emoji-picker {
  --rgb-background: ${hexToRgbTriplet(p.surface)} !important;
  --rgb-input: ${hexToRgbTriplet(p.surfaceAlt)} !important;
  --rgb-color: ${hexToRgbTriplet(p.text)} !important;
  --rgb-accent: ${hexToRgbTriplet(p.accent)} !important;
}
`.trim();
  },
  surfaces: {
    transparentShell: ['aside.sticky', 'nav.sticky'],
    columns: ['main'],
    softSurfaces: ['[data-testid="announcement"]', '[data-testid="sign-up-panel"]'],
    leafCards: ['[data-testid="truth-plus-panel"]'],
    overlayScopes: [
      '[data-testid="modal"]',
      'div.messages-trigger',
      '[role="region"][aria-roledescription="carousel"]',
    ],
    popups: [
      '[data-testid="modal-component"]',
      '[role="menu"]',
      '[role="listbox"]',
      '[role="dialog"]',
    ],
    primaryCtas: ['button[data-testid="submit"]'],
    feedCards: [TS_STATUS_SELECTOR],
    searchContainers: ['[role="combobox"]'],
  },
};
