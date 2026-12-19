import type { SiteThemeMapping, ThemePalette } from '../../core/theming';
import { OWN_ATTR } from '../../core/surface';
import {
  accentHoverColor,
  hexToRgbTriplet,
  hexWithAlpha,
  mixHex,
  TEXT_INPUT_SELECTOR,
} from '../../core/theming';
import {
  TS_ANNOUNCEMENT_SELECTOR,
  TS_DROPDOWN_MENU_SELECTOR,
  TS_QUOTED_STATUS_SELECTOR,
  TS_RIGHT_RAIL_SELECTOR,
  TS_SIGN_UP_PANEL_SELECTOR,
  TS_STATUS_SELECTOR,
  TS_TRUTH_PLUS_PANEL_SELECTOR,
} from './selectors';

const placeholderToneOf = (p: ThemePalette): string => mixHex(p.surfaceAlt, p.border, 0.6);
const secondaryAccentOf = (p: ThemePalette): string => p.accentSecondary ?? p.accent;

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
  '--secondary': secondaryAccentOf,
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
  '--placeholder': placeholderToneOf,

  // Brand & gradient palette tokens (full hover/active ladder so Tailwind v4 hover:* utilities work)
  '--color-primary-50': (p) => hexWithAlpha(p.accent, 0.08),
  '--color-primary-100': (p) => hexWithAlpha(p.accent, 0.14),
  '--color-primary-200': (p) => hexWithAlpha(p.accent, 0.24),
  '--color-primary-400': (p) => p.accent,
  '--color-primary-500': (p) => p.accent,
  '--color-primary-600': (p) => accentHoverColor(p.accent, p.colorScheme, 0.14),
  '--color-primary-700': (p) => accentHoverColor(p.accent, p.colorScheme, 0.22),
  '--color-primary-800': (p) => hexWithAlpha(p.accent, 0.24),
  '--color-primary-900': (p) => hexWithAlpha(p.accent, 0.16),
  '--color-secondary-100': (p) => hexWithAlpha(secondaryAccentOf(p), 0.14),
  '--color-secondary-200': (p) => hexWithAlpha(secondaryAccentOf(p), 0.24),
  '--color-secondary-400': secondaryAccentOf,
  '--color-secondary-500': secondaryAccentOf,
  '--color-secondary-600': (p) => accentHoverColor(secondaryAccentOf(p), p.colorScheme, 0.14),
  '--color-secondary-700': (p) => accentHoverColor(secondaryAccentOf(p), p.colorScheme, 0.22),
  '--color-accent-blue': (p) => p.accent,
  '--color-gradient-start': (p) => p.accent,
  '--color-gradient-end': secondaryAccentOf,
  '--tp-base': (p) => p.surface,
  '--tp-glow': (p) => p.accent,
};

const TRUTHSOCIAL_MEDIA_PRESERVE_SELECTORS = [
  '.media-gallery *',
  '[data-testid="video-container"]',
  '[data-testid="video-container"] *',
  '[data-testid="still-image-container"] *',
  '[role="region"][aria-roledescription="carousel"] *',
] as const;

const TRUTHSOCIAL_MEDIA_EXCLUDE = TRUTHSOCIAL_MEDIA_PRESERVE_SELECTORS.join(', ');
const TRUTHSOCIAL_MODAL_CARD_SELECTOR =
  '[data-testid="modal-component"] > div.rounded-2xl:not(:has([data-testid="video-container"]))';
const TRUTHSOCIAL_POPUP_SELECTORS = [
  TRUTHSOCIAL_MODAL_CARD_SELECTOR,
  TS_DROPDOWN_MENU_SELECTOR,
  '[role="menu"]',
  '[role="listbox"]',
] as const;
const TRUTHSOCIAL_POPUP_SELECTOR_LIST = TRUTHSOCIAL_POPUP_SELECTORS.join(',\n');
const TRUTHSOCIAL_AI_SEARCH_BOX_SELECTOR = 'form > div.rounded-2xl:has(textarea)';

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
    // Truth Social's dark-mode grays (`#08051b`, `#14112c`, `#201c3c`, `#14102f`)
    // carry an intentional indigo-slate chroma of ~0.048..0.060.
    neutralMaxChroma: 0.065,
    brandColors: ['#5448ee', '#818cf8', '#4338ca', '#ff4775'],
    mediaPreserveSelectors: TRUTHSOCIAL_MEDIA_PRESERVE_SELECTORS,
  },
  colorVars: TRUTHSOCIAL_COLOR_VARS,
  extraCss: (p) => {
    const hoverTint = hexWithAlpha(p.text, 0.07);
    const navHoverTint = hexWithAlpha(p.text, p.colorScheme === 'dark' ? 0.12 : 0.09);
    const controlHoverBg = mixHex(p.surfaceAlt, p.text, 0.1);
    const frostedBg = hexWithAlpha(p.background, 0.9);
    const placeholderTone = placeholderToneOf(p);
    const popupShadow =
      p.colorScheme === 'dark'
        ? '0 8px 28px rgb(0 0 0 / 55%), 0 0 1px rgb(255 255 255 / 12%)'
        : '0 8px 28px rgb(0 0 0 / 14%), 0 0 1px rgb(0 0 0 / 12%)';
    const crossPolarityRoot = p.colorScheme === 'light' ? 'html.dark' : 'html:not(.dark)';
    const whiteInkExclude = `:not(:where(.bg-primary-500, .bg-primary-500 *, .bg-secondary-500, .bg-secondary-500 *, .bg-danger-500, .bg-danger-500 *, ${TRUTHSOCIAL_MEDIA_EXCLUDE}))`;
    const navInteractive =
      ':is(a, button):not(:where([data-testid="submit"], .bg-primary-500, .bg-secondary-500, .bg-danger-500, :has(> img[alt="Logo"]), :disabled, [aria-disabled="true"])):is(:hover, :focus-visible)';
    const neutralControlExclude = `:not(:where(.bg-primary-500, .bg-secondary-500, .bg-danger-500, ${TRUTHSOCIAL_MEDIA_EXCLUDE}, [role="switch"], [role="switch"] *, :disabled, [aria-disabled="true"]))`;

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

/* === 2. Document canvas, page shell, sticky rails, and zero-flash Tailwind utilities === */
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
/* Compiled into the synchronous early-cache sheet so outer frames, sticky headers,
 * tabs, composer, and sidebar text never flash the host's native polarity before
 * Layer 1 finishes scanning Truth Social's external Tailwind stylesheet.
 * Wrapping root polarity in :where(...) keeps utility specificity at (0, 1, 0) so
 * later semantic component rules (popups, quoted posts, inputs, hover tints) win cleanly. */
:where(html.dark) :is(.dark\\:bg-gray-900, .dark\\:bg-gray-900\\!),
:where(html:not(.dark)) .bg-white:not(:where(${TRUTHSOCIAL_MEDIA_EXCLUDE}, [role="switch"], [role="switch"] *)) {
  background-color: var(--fs-reveal-canvas, ${p.background}) !important;
}
:where(html.dark) .dark\\:bg-gray-900\\/90,
:where(html:not(.dark)) .bg-white\\/90 {
  background-color: ${frostedBg} !important;
}
:where(html.dark) :is(.dark\\:bg-gray-850, .dark\\:bg-gray-800),
:where(html:not(.dark)) :is(.bg-gray-100, .bg-gray-200) {
  background-color: ${p.surface} !important;
}
:where(html.dark) .dark\\:bg-primary-900 {
  background-color: ${p.surfaceAlt} !important;
}
:where(html.dark) :is(.dark\\:text-gray-400, .dark\\:text-gray-500, .dark\\:text-gray-600),
:where(html:not(.dark)) :is(.text-gray-600, .text-gray-700) {
  color: ${p.textMuted} !important;
}
:where(html.dark) :is(.dark\\:text-gray-100, .dark\\:text-gray-100\\!, .dark\\:text-gray-200, .dark\\:text-gray-50),
:where(html:not(.dark)) :is(.text-gray-900, .text-gray-900\\!, .text-gray-800) {
  color: ${p.text} !important;
}
:where(html.dark) .dark\\:text-white${whiteInkExclude} {
  color: ${p.text} !important;
}
:where(html.dark) .dark\\:fill-white${whiteInkExclude} {
  fill: ${p.text} !important;
}
:where(html.dark) :is(.dark\\:border-gray-900, .dark\\:border-gray-800, .dark\\:border-gray-700),
:where(html:not(.dark)) :is(.border-gray-200, .border-gray-300) {
  border-color: ${p.border} !important;
}
:where(html.dark) :is(.dark\\:divide-gray-800, .dark\\:divide-gray-700\\/50) > :is(div, li, article, section, a, button):not(:last-child),
:where(html:not(.dark)) .divide-gray-300 > :is(div, li, article, section, a, button):not(:last-child) {
  border-color: ${p.border} !important;
}
:where(html.dark) :is(.dark\\:ring-gray-900, .dark\\:ring-gray-800),
:where(html:not(.dark)) :is(.ring-white, .ring-gray-200, .ring-gray-300) {
  --tw-ring-color: ${p.border} !important;
}
/* Canvas fade-out gradients ("Show More" masks) on both dark and light hosts. */
:where(html.dark) .dark\\:from-gray-900,
:where(html:not(.dark)) .from-white {
  --tw-gradient-from: var(--fs-reveal-canvas, ${p.background}) !important;
}
:where(html.dark) .dark\\:via-gray-900,
:where(html:not(.dark)) .via-white {
  --tw-gradient-via: var(--fs-reveal-canvas, ${p.background}) !important;
}
:where(html.dark) .dark\\:to-gray-900,
:where(html:not(.dark)) .to-white {
  --tw-gradient-to: var(--fs-reveal-canvas, ${p.background}) !important;
}
/* Truth Social swaps the top-left wordmark between baked #fff and #08051b SVG data URIs. */
${crossPolarityRoot} img[alt="Logo"][src^="data:image/svg+xml"] {
  filter: invert(1) hue-rotate(180deg) !important;
}
/* Soft skeleton placeholders (block-character tab/feed loaders) and accented spinner blades
 * (keeps .after:bg-white spinners inside dark video overlays white). */
.text-placeholder,
.animate-pulse :is(.text-gray-200, .text-gray-300, .text-gray-300\\!, .dark\\:text-gray-700, .dark\\:text-gray-800, .dark\\:text-gray-800\\!, .dark\\:text-primary-800),
:where(html.dark) :is(.animate-pulse.dark\\:text-gray-800, .animate-pulse.dark\\:text-gray-800\\!, .animate-pulse.dark\\:text-gray-700, .animate-pulse.dark\\:text-primary-800),
:where(html:not(.dark)) :is(.animate-pulse.text-gray-200, .animate-pulse.text-gray-300, .animate-pulse.text-gray-300\\!) {
  color: ${placeholderTone} !important;
}
[data-testid="spinner"] .animate-spinner:not(.after\\:bg-white)::after {
  background-color: ${p.accent} !important;
}

/* === 3. Status cards, quoted posts, link cards, and action bars === */
${TS_STATUS_SELECTOR} {
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
${TS_STATUS_SELECTOR}:hover {
  background-color: ${hoverTint} !important;
}
${TS_QUOTED_STATUS_SELECTOR} {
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

/* === 4. Right rail cards, announcements, modals, dropdown menus, Messages dock, and inputs === */
${TS_TRUTH_PLUS_PANEL_SELECTOR},
${TS_ANNOUNCEMENT_SELECTOR},
${TS_SIGN_UP_PANEL_SELECTOR},
${TRUTHSOCIAL_POPUP_SELECTOR_LIST},
div.messages-trigger {
  background-color: ${p.surface} !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
${TRUTHSOCIAL_POPUP_SELECTOR_LIST},
div.messages-trigger {
  box-shadow: ${popupShadow} !important;
}
/* Keep Watch theater floating controls legible on light and dark themes without touching video overlays. */
[data-testid="modal-component"] :is(
  button[title="Close"],
  button[title="Expand"],
  button[aria-label="Next"],
  button[aria-label="Previous"]
).text-white:not([data-testid="video-container"] *) {
  background-color: ${p.surface} !important;
  box-shadow: inset 0 0 0 1px ${p.border} !important;
  color: ${p.text} !important;
}
/* Crisp hover feedback for left-column navigation links/buttons, dropdown menus,
 * and neutral/secondary buttons whose base Tailwind backgrounds are pinned in @layer fs-mapping. */
[data-testid="sidebar-navigation-link"]:is(:hover, :focus-visible),
aside:not(${TS_RIGHT_RAIL_SELECTOR}) ${navInteractive},
nav ${navInteractive},
${TS_DROPDOWN_MENU_SELECTOR} :is(a, button):not(:where(.bg-danger-500, :disabled, [aria-disabled="true"])):is(:hover, :focus-visible) {
  background-color: ${navHoverTint} !important;
}
button[data-testid="button"]${neutralControlExclude}:hover,
:where(html.dark) :is(a, button):is(.dark\\:bg-gray-900, .dark\\:bg-gray-850, .dark\\:bg-gray-800, .dark\\:bg-primary-900)${neutralControlExclude}:hover,
:where(html:not(.dark)) :is(a, button):is(.bg-white, .bg-gray-100, .bg-gray-200)${neutralControlExclude}:hover {
  background-color: ${controlHoverBg} !important;
}
/* Keep notification badges (e.g. Alerts unread count) high-contrast on accent fill. */
span.bg-secondary-500,
span.bg-primary-500 {
  background-color: ${p.accent} !important;
  color: ${p.accentText} !important;
}
/* Keep textarea/select specificity at (0,0,1) so compileBaseChromeCss's
 * [role="combobox"] textarea / searchContainers transparent-inner rules win. */
${TEXT_INPUT_SELECTOR},
textarea:not(:where([${OWN_ATTR}], .bg-transparent, .border-0)),
select:not(:where([${OWN_ATTR}])) {
  background-color: ${p.surfaceAlt} !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
/* Borderless composers (Home/reply) are natively seamless with their canvas or card. */
textarea.border-0:not(:where([${OWN_ATTR}])) {
  background-color: transparent !important;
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
    softSurfaces: [TS_ANNOUNCEMENT_SELECTOR, TS_SIGN_UP_PANEL_SELECTOR],
    // Keep `leafCards` strictly to standalone right-rail panels (matching X/Facebook/Reddit):
    // putting in-feed `[data-testid="quoted-status"]` cards here gives only quote posts full
    // Snowcap/Glaze top trims inside a flat single-column feed, attaches virtualized Glass blur
    // on scroll, and triggers backdrop-shell rescans as quote posts mount/unmount.
    leafCards: [
      TS_TRUTH_PLUS_PANEL_SELECTOR,
      `${TS_RIGHT_RAIL_SELECTOR} section:not(:has(${TS_TRUTH_PLUS_PANEL_SELECTOR}, ${TS_ANNOUNCEMENT_SELECTOR}, ${TS_SIGN_UP_PANEL_SELECTOR}, section))`,
    ],
    overlayScopes: [
      '[data-testid="modal"]',
      '[data-testid="modal-component"]',
      'div.messages-trigger',
      '[role="region"][aria-roledescription="carousel"]',
    ],
    popups: TRUTHSOCIAL_POPUP_SELECTORS,
    primaryCtas: [
      'button[data-testid="submit"]',
      ':is(a, button).bg-primary-500',
      ':is(a, button).bg-secondary-500',
    ],
    feedCards: [TS_STATUS_SELECTOR],
    searchContainers: ['[role="combobox"]', TRUTHSOCIAL_AI_SEARCH_BOX_SELECTOR],
  },
};
