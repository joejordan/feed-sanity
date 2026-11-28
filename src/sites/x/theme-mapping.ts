import type { SiteThemeMapping, ThemePalette } from '../../core/theming';
import { hexToHslTriplet, hexWithAlpha, mixHex, TEXT_INPUT_SELECTOR } from '../../core/theming';

const ALPHA_PERCENTS = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 30, 40, 50, 60, 70, 80, 85, 90, 95, 100,
] as const;

const IN_VIDEO = '[data-testid="videoComponent"] *, [data-testid="videoPlayer"] *';
const NOT_IN_VIDEO = `:not(:where(${IN_VIDEO}))`;
const RNW_CANVAS_SELECTORS = [
  `.r-kemksi${NOT_IN_VIDEO}`,
  `.r-yfoy6g${NOT_IN_VIDEO}`,
  `.r-14lw9ot:not(:where(button, [role="button"], [role="switch"], [role="switch"] *, ${IN_VIDEO}))`,
] as const;
const X_CANVAS_CLASS = ':is(.r-kemksi, .r-yfoy6g, .r-14lw9ot)';
const X_TYPEAHEAD_SELECTORS = [
  '[role="listbox"]',
  '[id^="typeaheadDropdown"]',
  '[data-testid="typeaheadDropdown"]',
] as const;
const X_SEARCH_PILL_SELECTOR = `form[role="search"] > div:first-child > div:not(${X_TYPEAHEAD_SELECTORS.join(', ')})`;
const X_OVERLAY_ROOT = ':is([role="dialog"], [data-testid="HoverCard"])';
const X_SEARCH_INPUT_MATCH =
  ':is([data-testid="SearchBox_Search_Input"], [data-testid="gifSearchSearchInput"], [type="search"], [role="searchbox"], [aria-label*="Search" i], [placeholder*="Search" i])';
const X_SEARCH_INPUT_EL = `:is(input${X_SEARCH_INPUT_MATCH}, [role="searchbox"])`;
// Express direct-icon and sibling-div-icon pill structures without nested `:has()`
// (CSS Selectors Level 4 forbids nested `:has()` and drops the entire rule), so
// an outer wrapper and inner pill row never both match at once.
const X_DIALOG_SEARCH_PILL_SELECTORS = [
  `${X_OVERLAY_ROOT} :is(div, label):has(> svg):has(> ${X_SEARCH_INPUT_EL}, > div > ${X_SEARCH_INPUT_EL})`,
  `${X_OVERLAY_ROOT} :is(div, label):has(> div > svg):has(> div:nth-child(n+2) > ${X_SEARCH_INPUT_EL}, > div:nth-child(n+2) > div > ${X_SEARCH_INPUT_EL})`,
] as const;
const INLINE_COLOR_SEL = (rgb: string, suffix = ''): string =>
  `[style^="color: ${rgb}"]${suffix}, [style*="; color: ${rgb}"]${suffix}`;
const X_ALL_SEARCH_PILL_SELECTORS = [
  X_SEARCH_PILL_SELECTOR,
  ...X_DIALOG_SEARCH_PILL_SELECTORS,
] as const;

const NEUTRAL_STEPS = [
  ['000', 0.96],
  ['050', 0.9],
  ['100', 0.82],
  ['200', 0.72],
  ['300', 0.62],
  ['400', 0.52],
  ['500', 0.44],
  ['600', 0.36],
  ['700', 0.28],
  ['800', 0.2],
  ['900', 0.12],
  ['1000', 0.06],
  ['1100', 0.02],
] as const;

function buildXDesignSystemVars(): Record<string, (p: ThemePalette) => string> {
  const vars: Record<string, (p: ThemePalette) => string> = {
    // X modern design system (`--x-*`) used by Chat (Shadow DOM), Calls (Shadow DOM),
    // Grok, Premium, Money, and `.x-commerce` dialogs/sheets.
    '--x-bg-primary': (p) => p.background,
    '--x-bg-secondary': (p) => p.surface,
    '--x-bg-tertiary': (p) => p.surfaceAlt,
    '--x-bg-quaternary': (p) => hexWithAlpha(p.text, 0.05),
    '--x-bg-sheets': (p) => p.surface,
    '--x-bg-inputs': (p) => p.surfaceAlt,
    '--x-bg-modal': (p) => p.surface,
    '--x-modal-bg': (p) => p.surface,
    '--x-plan-tabs-page': (p) => p.background,
    '--x-fg-primary': (p) => p.text,
    '--x-fg-secondary': (p) => p.textMuted,
    '--x-fg-tertiary': (p) => hexWithAlpha(p.textMuted, 0.75),
    '--x-fg-inverted': (p) => p.background,
    '--x-fg-on-color': (p) => p.accentText,
    '--x-fg-on-brand': (p) => p.accentText,
    '--x-fg-brand': (p) => p.accent,
    '--x-brand-subtle': (p) => hexWithAlpha(p.accent, 0.16),
    '--x-brand-wash': (p) => hexWithAlpha(p.accent, 0.12),
    '--x-fg-destructive': (p) => p.danger,
    '--x-border-normal': (p) => p.border,
    '--x-border-divider': (p) => p.border,
    '--x-border-hover': (p) => hexWithAlpha(p.text, 0.25),
    '--x-border-active': (p) => p.accent,
    '--x-border-media': (p) => hexWithAlpha(p.text, 0.08),
    '--x-border-elevated': (p) => p.border,
    '--x-border-destructive': (p) => p.danger,
    '--x-btn-primary': (p) => p.text,
    '--x-btn-primary-hover': (p) => hexWithAlpha(p.text, 0.86),
    '--x-btn-primary-pressed': (p) => hexWithAlpha(p.text, 0.74),
    '--x-btn-secondary': (p) => p.surfaceAlt,
    '--x-btn-secondary-hover': (p) => mixHex(p.surfaceAlt, p.text, 0.08),
    '--x-btn-secondary-pressed': (p) => mixHex(p.surfaceAlt, p.text, 0.14),
    '--x-btn-tertiary': (p) => hexWithAlpha(p.text, 0.08),
    '--x-btn-tertiary-hover': (p) => hexWithAlpha(p.text, 0.14),
    '--x-btn-tertiary-pressed': (p) => hexWithAlpha(p.text, 0.2),
    '--x-btn-tertiary-opaque': (p) => p.surfaceAlt,
    '--x-btn-tertiary-opaque-hover': (p) => mixHex(p.surfaceAlt, p.text, 0.08),
    '--x-btn-tertiary-opaque-pressed': (p) => mixHex(p.surfaceAlt, p.text, 0.14),
    '--x-btn-ghost-hover': (p) => hexWithAlpha(p.text, 0.08),
    '--x-btn-ghost-pressed': (p) => hexWithAlpha(p.text, 0.14),
    '--x-btn-inverted': (p) => p.background,
    '--x-btn-inverted-hover': (p) => hexWithAlpha(p.background, 0.9),
    '--x-btn-inverted-pressed': (p) => hexWithAlpha(p.background, 0.8),
    '--x-btn-brand': (p) => p.accent,
    '--x-btn-brand-hover': (p) => hexWithAlpha(p.accent, 0.88),
    '--x-btn-brand-pressed': (p) => hexWithAlpha(p.accent, 0.78),
    '--x-hover-subtle': (p) => hexWithAlpha(p.text, 0.07),
    '--x-hover-faint': (p) => hexWithAlpha(p.text, 0.04),
    '--x-skeleton-shimmer': (p) => hexWithAlpha(p.text, 0.08),
    '--x-tooltip-bg': (p) => p.text,
    '--x-tooltip-fg': (p) => p.background,
    '--x-toast-bg': (p) => p.surface,
    '--x-segmented-control-thumb': (p) => p.surface,
    '--x-ring': (p) => p.accent,
    '--row-base': (p) => p.background,
    '--row-tint': (p) => hexWithAlpha(p.text, 0.08),

    // X Chat & Calls Shadow DOM utility / tray / toast tokens
    '--background': (p) => p.surface,
    '--foreground': (p) => p.text,
    '--border': (p) => p.border,
    '--color-background': (p) => hexToHslTriplet(p.background),
    '--color-text': (p) => hexToHslTriplet(p.text),
    '--color-gray-0': (p) => hexToHslTriplet(p.surface),
    '--color-gray-100': (p) => hexToHslTriplet(mixHex(p.background, p.text, 0.08)),
    '--color-gray-200': (p) => hexToHslTriplet(mixHex(p.background, p.text, 0.14)),
    '--color-gray-300': (p) => hexToHslTriplet(mixHex(p.background, p.text, 0.22)),
    '--color-gray-400': (p) => hexToHslTriplet(mixHex(p.background, p.text, 0.38)),
    '--color-gray-500': (p) => hexToHslTriplet(p.textMuted),
    '--jf-tray-surface': (p) => p.surface,
    '--jf-tray-modal-surface': (p) => p.surface,
    '--jf-tray-fg': (p) => p.text,
    '--jf-tray-separator': (p) => p.border,
    '--jf-tray-nav-hover': (p) => hexWithAlpha(p.text, 0.08),
    '--jf-tray-nav-pressed': (p) => hexWithAlpha(p.text, 0.14),
    '--jf-tray-btn-primary': (p) => p.accent,
    '--jf-tray-btn-primary-fg': (p) => p.accentText,
    '--jf-tray-btn-secondary': (p) => p.surfaceAlt,
    '--normal-bg': (p) => p.surface,
    '--normal-bg-hover': (p) => p.surfaceAlt,
    '--normal-border': (p) => p.border,
    '--normal-border-hover': (p) => hexWithAlpha(p.text, 0.28),
    '--normal-text': (p) => p.text,
  };

  for (const pct of ALPHA_PERCENTS) {
    const step = String(pct).padStart(2, '0');
    const alpha = pct / 100;
    vars[`--x-fg-alpha-${step}`] = (p) => hexWithAlpha(p.text, alpha);
    vars[`--x-bg-alpha-${step}`] = (p) => hexWithAlpha(p.background, alpha);
  }

  for (const [step, weight] of NEUTRAL_STEPS) {
    // `--x-neutral-1000`..`1100` sit near canvas; `000`..`300` sit near foreground text.
    vars[`--x-neutral-${step}`] = (p) => mixHex(p.background, p.text, weight);
  }

  return vars;
}

const X_SIDEBAR_CARD_SELECTORS = [
  '[data-testid="sidebarColumn"] section',
  '[data-testid="sidebarColumn"] aside[role="complementary"]',
  '[data-testid="sidebarColumn"] [data-testid="news_sidebar"]',
  '[data-testid="sidebarColumn"] .r-1867qdf.r-1kqtdi0',
  '[data-testid="sidebarColumn"] .r-1867qdf.r-1phboty',
] as const;

/**
 * Maps Feed Sanity's semantic `ThemePalette` onto all three layers of X.com's UI:
 * 1. Modern `--x-*` / Tailwind CSS variables (used across Chat & Calls Shadow DOM,
 *    Grok, Premium, Money, and `.x-commerce` dialogs).
 * 2. Semantic landmarks, dialogs, dropdowns, menus, tabs, search pill, composer,
 *    profile bio, and sidebar modules.
 * 3. React Native Web atomic stylesheet + inline `style="...rgb(...)..."` rules
 *    for X's Lights Out, Dim, and Light host themes (keeping media overlays,
 *    verified icons, toggles, and accent CTAs crisp).
 */
export const xThemeMapping: SiteThemeMapping = {
  siteId: 'x',
  rootSelectors: [':root', '[data-theme="dark"]', '[data-theme="light"]', '[data-theme="dim"]'],
  adaptive: {
    enabled: true,
    brandColors: ['#1d9bf0'],
    mediaPreserveSelectors: [
      '[data-testid="videoComponent"] *',
      '[data-testid="videoPlayer"] *',
      '[data-testid="tweetPhoto"] *',
    ],
  },
  colorVars: buildXDesignSystemVars(),
  extraCss: (p) => {
    const frostedBg = hexWithAlpha(p.background, 0.88);
    const floatingBg = hexWithAlpha(p.surface, 0.92);
    const popupShadow =
      p.colorScheme === 'dark'
        ? '0 4px 18px rgb(0 0 0 / 55%), 0 0 1px rgb(255 255 255 / 12%)'
        : '0 4px 18px rgb(0 0 0 / 14%), 0 0 1px rgb(0 0 0 / 12%)';

    return `
/* === 1. Document canvas, scrollbars, and left navigation rail === */
#react-root, header[role="banner"], main[role="main"] {
  background-color: ${p.background} !important;
  color: ${p.text} !important;
  scrollbar-color: ${p.border} ${p.background} !important;
}
:where(header[role="banner"]) :where(a, a span, button, button span, svg) {
  color: ${p.text} !important;
}

/* === 2. Primary column, sticky frosted bars (Home, Notifications, Status, Settings) === */
/* Only theme elements that already paint a backdrop (.r-5zmot / .r-6026j / [role="tablist"])
 * so transparent wrappers around the sticky "Post" header never become opaque curtains
 * covering the top of the post below. */
[data-testid="primaryColumn"],
[data-testid="primaryColumn"] [data-testid="toolBar"],
[data-testid="cellInnerDiv"] {
  border-color: ${p.border} !important;
}
[data-testid="primaryColumn"],
[data-testid="primaryColumn"] [data-testid="toolBar"] {
  background-color: ${p.background} !important;
}
[data-testid="primaryColumn"] [role="tablist"],
.r-5zmot${NOT_IN_VIDEO},
.r-6026j${NOT_IN_VIDEO} {
  background-color: ${frostedBg} !important;
  border-bottom-color: ${p.border} !important;
}
/* X reuses ScrollSnap-List with role="tablist" inside the composer toolbar; keep it transparent. */
[data-testid="primaryColumn"] [data-testid="toolBar"] [role="tablist"] {
  background-color: transparent !important;
  border-bottom-color: transparent !important;
}

/* === 3. React Native Web canvas reveal, semantic surfaces, elevation, and inline overrides === */
/* Dark & light host canvas (Lights Out #000, Dim #15202b, Light #fff).
 * Uses --fs-reveal-canvas so Studio backdrops turn outer shells transparent
 * while #layers, form[role="search"], and popups stay opaque cleanly. */
${RNW_CANVAS_SELECTORS.join(',\n')},
div[style*="background-color: rgb(0, 0, 0)"]:not(:where(${IN_VIDEO}, [data-testid="mask"])),
div[style*="background-color: rgb(21, 32, 43)"]:not(:where(${IN_VIDEO}, [data-testid="mask"])) {
  background-color: var(--fs-reveal-canvas, ${p.background}) !important;
}
/* Light-mode host surface buttons using .r-14lw9ot so dark themes keep readable contrast */
:where(html[style*="color-scheme: light"]) :where(button, [role="button"]).r-14lw9ot {
  background-color: ${p.surface} !important;
  border-color: ${p.border} !important;
}
[data-testid="activeRoute"] {
  background-color: ${p.surface} !important;
}
[role="separator"] {
  background-color: ${p.border} !important;
}
/* Inline host border colors (stylesheet borders, hairline shadows, and brand colors are compiled automatically by Layer 0/1) */
[style*="border-color: rgb(47, 51, 54)"],
[style*="border-color: rgb(51, 54, 57)"],
[style*="border-color: rgb(62, 65, 68)"],
[style*="border-color: rgb(83, 100, 113)"],
[style*="border-color: rgb(207, 217, 222)"] {
  border-color: ${p.border} !important;
}

/* === 4. Text & SVG foreground contrast (dark-mode & light-mode X accounts) === */
${INLINE_COLOR_SEL('rgb(231, 233, 234)', NOT_IN_VIDEO)},
${INLINE_COLOR_SEL('rgb(239, 243, 244)', NOT_IN_VIDEO)},
${INLINE_COLOR_SEL('rgb(247, 249, 249)', NOT_IN_VIDEO)},
article[data-testid="tweet"],
[data-testid="tweetText"],
[data-testid="tweetTextarea_0"],
[data-testid="tweetTextarea_0"] :is(div, span),
[data-testid="User-Name"],
[data-testid="User-Name"] span,
[data-testid="UserDescription"],
[data-testid="UserDescription"] span,
[data-testid="UserProfileHeader_Items"],
[data-testid="UserProfileHeader_Items"] span {
  color: ${p.text} !important;
}
/* Light-mode host inline text overrides (scoped with :where so CTA pills still outrank them) */
:where(html[style*="color-scheme: light"]) [style^="color: rgb(15, 20, 25)"],
:where(html[style*="color-scheme: light"]) [style*="; color: rgb(15, 20, 25)"] {
  color: ${p.text} !important;
}
${INLINE_COLOR_SEL('rgb(113, 118, 123)')},
${INLINE_COLOR_SEL('rgb(83, 100, 113)')},
[data-testid="User-Name"] a[tabindex="-1"] span,
[data-testid="UserJoinDate"] {
  color: ${p.textMuted} !important;
}
/* Manage timelines '+' button & close/back app-bar icons */
button[aria-label="Manage timelines"] svg,
[data-testid="app-bar-close"] svg,
[data-testid="app-bar-back"] svg {
  color: ${p.text} !important;
}

/* === 5. Timeline tabs, category strip, and ScrollSnap arrow buttons === */
[data-testid="primaryColumn"] [role="tab"][aria-selected="true"],
[data-testid="primaryColumn"] [role="tab"][aria-selected="true"] div,
[data-testid="primaryColumn"] [role="tab"][aria-selected="true"] span,
[data-testid="primaryColumn"] [role="tab"][aria-selected="true"] svg {
  color: ${p.text} !important;
}
[data-testid="primaryColumn"] [role="tab"][aria-selected="false"],
[data-testid="primaryColumn"] [role="tab"][aria-selected="false"] div,
[data-testid="primaryColumn"] [role="tab"][aria-selected="false"] span,
[data-testid="primaryColumn"] [role="tab"][aria-selected="false"] svg {
  color: ${p.textMuted} !important;
}
/* Category & toolbar scroll arrow buttons (For You / Following strip + composer toolbar) */
/* Use box-shadow instead of border to avoid changing button box dimensions. */
[data-testid="ScrollSnap-prevButtonWrapper"] button,
[data-testid="ScrollSnap-nextButtonWrapper"] button {
  background-color: ${floatingBg} !important;
  color: ${p.text} !important;
  box-shadow: inset 0 0 0 1px ${p.border}, ${popupShadow} !important;
}
[data-testid="ScrollSnap-prevButtonWrapper"] button div,
[data-testid="ScrollSnap-nextButtonWrapper"] button div,
[data-testid="ScrollSnap-prevButtonWrapper"] button svg,
[data-testid="ScrollSnap-nextButtonWrapper"] button svg {
  color: ${p.text} !important;
}

/* === 6. Right sidebar rail, search pill, and module cards === */
[data-testid="sidebarColumn"] {
  background-color: ${p.background} !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
/* Individual right-sidebar module cards (Today's News, Live on X, NFL/NBA/NHL, Trends, Who to follow) */
${X_SIDEBAR_CARD_SELECTORS.join(',\n')} {
  background-color: ${p.surface} !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
[data-testid="sidebarColumn"] [data-testid="pill-contents-container"] > div {
  background-color: ${p.surfaceAlt} !important;
}
/* Search pills (sidebar, Explore, GIF search modal, Emoji picker): keep 9999px rounding
 * and clip inner flex children cleanly (base colors/focus border compiled centrally from
 * surfaces.searchContainers). */
${X_ALL_SEARCH_PILL_SELECTORS.join(',\n')} {
  border-radius: 9999px !important;
  overflow: hidden !important;
}
${X_DIALOG_SEARCH_PILL_SELECTORS.map((sel) => `${sel} svg`).join(',\n')},
form[role="search"] svg,
[data-testid="SearchBox_Search_Input"]::placeholder,
[data-testid="gifSearchSearchInput"]::placeholder,
${X_OVERLAY_ROOT} ${TEXT_INPUT_SELECTOR}${X_SEARCH_INPUT_MATCH}::placeholder {
  color: ${p.textMuted} !important;
}

/* === 7. Popovers, menus, dialogs, HoverCards, Emoji/GIF/Poll/Schedule/Location === */
/* On X, [role="dialog"] is often a tall transparent 600x650 centering frame (e.g. Views modal)
 * whose actual visible card is a nested canvas surface (.r-kemksi / .r-yfoy6g / .r-14lw9ot)
 * or [data-testid="sheetDialog"] / [data-testid="confirmationSheetDialog"]. */
[role="dialog"]${X_CANVAS_CLASS},
[data-testid="sheetDialog"],
[data-testid="confirmationSheetDialog"],
[role="menu"],
[role="listbox"],
[data-testid="Dropdown"],
[data-testid="HoverCard"] {
  background-color: ${p.surface} !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
[role="dialog"] [data-testid="toolBar"],
[role="dialog"] ${X_CANVAS_CLASS}${NOT_IN_VIDEO},
[data-testid="sheetDialog"] ${X_CANVAS_CLASS},
[data-testid="confirmationSheetDialog"] ${X_CANVAS_CLASS},
[role="menu"] ${X_CANVAS_CLASS},
[data-testid="Dropdown"] ${X_CANVAS_CLASS},
[data-testid="HoverCard"] ${X_CANVAS_CLASS} {
  background-color: ${p.surface} !important;
}
[role="menu"] a,
[role="menu"] [role="menuitem"],
[role="menu"] span,
[role="menu"] svg,
[role="listbox"] [role="option"],
[role="listbox"] span,
[data-testid="Dropdown"] a,
[data-testid="Dropdown"] span,
[data-testid="Dropdown"] svg,
[data-testid="HoverCard"] a,
[data-testid="HoverCard"] [role="menuitem"],
[data-testid="HoverCard"] span,
[data-testid="HoverCard"] svg,
[data-testid="sheetDialog"] h2,
[data-testid="sheetDialog"] span,
[data-testid="sheetDialog"] svg {
  color: ${p.text} !important;
}
/* Keep HoverCard popover pointer carets matched to surface fill instead of text color. */
[data-testid="HoverCard"] > svg,
[data-testid="HoverCard"] svg[viewBox="0 0 24 12"],
[data-testid="HoverCard"] svg[viewBox="0 0 12 24"] {
  color: ${p.surface} !important;
  fill: ${p.surface} !important;
}
/* Search inputs, comboboxes, poll inputs, and schedule selects inside dialogs/popovers.
 * Never paint checkbox/radio/switch inputs (X overlays transparent <input type="checkbox">
 * controls on top of toggle switches, e.g. Snooze Topics). */
[role="dialog"] ${TEXT_INPUT_SELECTOR},
[role="dialog"] select,
[role="dialog"] textarea,
[data-testid="HoverCard"] ${TEXT_INPUT_SELECTOR},
[data-testid="HoverCard"] [role="combobox"] > div,
[role="dialog"] [role="combobox"] > div,
[data-testid="attachments"] > div {
  background-color: ${p.surfaceAlt} !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
}
/* Keep inner <input> nodes and intermediate flex wrappers inside pill search bars transparent
 * even inside dialogs/HoverCards (e.g. GIF search, Emoji picker) with higher specificity than
 * the generic dialog input rule above, without ever matching the pill container itself or
 * stripping fill/border from standalone non-pill dialog search inputs. */
form[role="search"] ${TEXT_INPUT_SELECTOR},
${X_DIALOG_SEARCH_PILL_SELECTORS.map((sel) => `${sel} ${TEXT_INPUT_SELECTOR}`).join(',\n')},
${X_ALL_SEARCH_PILL_SELECTORS.map((sel) => `${sel} [role="combobox"] > div`).join(',\n')},
${X_DIALOG_SEARCH_PILL_SELECTORS.map((sel) => `${sel} > div`).join(',\n')},
${X_OVERLAY_ROOT} ${TEXT_INPUT_SELECTOR}:is([data-testid="SearchBox_Search_Input"], [data-testid="gifSearchSearchInput"]),
[data-testid="SearchBox_Search_Input"],
[data-testid="gifSearchSearchInput"] {
  background-color: transparent !important;
  border-color: transparent !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  outline: none !important;
  color: ${p.text} !important;
}
[role="dialog"] option {
  background-color: ${p.surface} !important;
  color: ${p.text} !important;
}
/* Floating Grok / Chat drawer launcher buttons in #layers */
[data-testid="GrokDrawerHeader"],
[data-testid="chat-drawer-main"] {
  background-color: ${floatingBg} !important;
  border-color: ${p.border} !important;
  color: ${p.text} !important;
  box-shadow: ${popupShadow} !important;
}
[data-testid="GrokDrawerHeader"] svg,
[data-testid="chat-drawer-main"] svg {
  color: ${p.text} !important;
}

/* === 8. High-contrast CTA pills, accent buttons, and brand links === */
:where(button, a)[style*="background-color: rgb(239, 243, 244)"],
:where(button, a)[style*="background-color: rgb(255, 255, 255)"] {
  background-color: ${p.text} !important;
  border-color: ${p.text} !important;
  color: ${p.background} !important;
}
:where(button, a)[style*="background-color: rgb(239, 243, 244)"] :is(div, span, svg),
:where(button, a)[style*="background-color: rgb(255, 255, 255)"] :is(div, span, svg) {
  color: ${p.background} !important;
}
[role="status"] button.r-l5o3uw {
  background-color: ${p.accent} !important;
  border-color: ${p.accent} !important;
  color: ${p.accentText} !important;
}
[role="status"] button.r-l5o3uw :is(div, span, svg) {
  color: ${p.accentText} !important;
}
a[href^="/hashtag/"],
button[aria-label="Everyone can reply"],
button[aria-label="Everyone can reply"] :is(div, span, svg),
button[aria-label="Choose audience"] :is(div, span, svg),
.r-1cvl2hr {
  color: ${p.accent} !important;
}
/* Preserve verified checkmarks and engagement accents */
svg[data-testid="icon-verified"] {
  color: ${p.accent} !important;
}
`.trim();
  },
  surfaces: {
    transparentShell: ['header[role="banner"]'],
    shellAnchors: ['header[role="banner"] nav'],
    columns: ['[data-testid="primaryColumn"]'],
    leafCards: X_SIDEBAR_CARD_SELECTORS,
    overlayScopes: ['#layers', 'form[role="search"]'],
    popups: [
      `[role="dialog"]${X_CANVAS_CLASS}`,
      `[role="dialog"] ${X_CANVAS_CLASS}.r-1867qdf`,
      '[data-testid="sheetDialog"]',
      '[data-testid="confirmationSheetDialog"]',
      '[role="menu"]',
      ...X_TYPEAHEAD_SELECTORS,
      `form[role="search"] div:has(${X_TYPEAHEAD_SELECTORS.map((sel) => `> ${sel}`).join(', ')})`,
      '[data-testid="Dropdown"]',
      '[data-testid="HoverCard"]',
    ],
    primaryCtas: [
      '[data-testid="SideNav_NewTweet_Button"]',
      '[data-testid="tweetButtonInline"]',
      '[data-testid="tweetButton"]',
    ],
    feedCards: ['article[data-testid="tweet"]'],
    searchContainers: [...X_ALL_SEARCH_PILL_SELECTORS],
    extraRevealCss: (p, { hostScheme }) => {
      const hoverTint = hexWithAlpha(
        p?.text ?? (hostScheme === 'light' ? '#0f1419' : '#ffffff'),
        0.06,
      );
      return `
${RNW_CANVAS_SELECTORS.join(',\n')} {
  background-color: var(--fs-reveal-canvas, transparent) !important;
}
[data-testid="primaryColumn"] [data-testid="toolBar"] {
  background-color: transparent !important;
}
[data-testid="sidebarColumn"] section [data-testid="trend"],
[data-testid="sidebarColumn"] section [data-testid="cellInnerDiv"],
[data-testid="sidebarColumn"] section [data-testid="cellInnerDiv"] > div {
  background-color: transparent !important;
}
[data-testid="sidebarColumn"] section [data-testid="trend"]:hover {
  background-color: ${hoverTint} !important;
}`.trim();
    },
  },
};
