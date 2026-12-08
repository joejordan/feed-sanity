import type { SiteThemeMapping } from '../../core/theming';

/**
 * Maps Feed Sanity's semantic `ThemePalette` onto Gmail's Material 3 / Closure
 * workspace surfaces (chrome, navigation rail, search bar, thread rows, compose
 * CTA, dialogs, and same-origin reading/compose iframes). Targets descendant
 * text nodes cleanly without blanket-overriding styled HTML email CTA links.
 */
export const gmailThemeMapping: SiteThemeMapping = {
  siteId: 'gmail',
  rootSelectors: [':root'],
  adaptive: {
    enabled: true,
    brandColors: ['#0b57d0', '#1a73e8', '#8ab4f8', '#a8c7fa'],
  },
  extraCss: (p) =>
    `
div.wl,
header[role="banner"],
div[role="navigation"] {
  background-color: ${p.background} !important;
  color: ${p.text} !important;
}
div[role="navigation"] a,
div[role="navigation"] span {
  color: ${p.text} !important;
}
div.nH:has(> div[role="main"]),
div[role="main"] {
  background-color: ${p.surface} !important;
  color: ${p.text} !important;
  border-color: ${p.border} !important;
}
div[role="main"] tr[role="row"],
div[role="main"] table[role="grid"] tbody > tr {
  background-color: ${p.surface} !important;
  color: ${p.text} !important;
  border-bottom-color: ${p.border} !important;
}
div[role="main"] tr[role="row"] td,
div[role="main"] tr[role="row"] span,
div[role="main"] table[role="grid"] tbody > tr td,
div[role="main"] table[role="grid"] tbody > tr span {
  color: ${p.text} !important;
}
div[role="main"] tr[role="row"]:hover,
div[role="main"] table[role="grid"] tbody > tr:hover {
  background-color: ${p.surfaceAlt} !important;
}
div[role="main"] [role="tablist"] {
  background-color: ${p.surface} !important;
  border-bottom-color: ${p.border} !important;
}
div[role="main"] [role="tab"][aria-selected="true"],
div[role="main"] [role="tab"][aria-selected="true"] * {
  color: ${p.accent} !important;
  border-bottom-color: ${p.accent} !important;
}
div[role="dialog"],
div[role="menu"] {
  background-color: ${p.surface} !important;
  color: ${p.text} !important;
  border-color: ${p.border} !important;
}
div[role="dialog"] :is(h1, h2, h3, label, span, a, button, svg):not([contenteditable="true"] *),
div[role="menu"] :is([role="menuitem"], span, a, svg) {
  color: ${p.text} !important;
}
`.trim(),
  surfaces: {
    transparentShell: ['header[role="banner"]', 'div[role="navigation"]'],
    softSurfaces: ['div[role="main"]'],
    feedCards: ['div[role="main"] tr[role="row"]'],
    feedHoverStyle: 'row',
    searchContainers: ['form[role="search"]'],
    primaryCtas: ['div[role="button"][gh="cm"]'],
    popups: ['div[role="dialog"]', 'div[role="menu"]', 'div[role="listbox"]'],
  },
};
