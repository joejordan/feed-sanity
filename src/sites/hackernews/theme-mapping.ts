import type { SiteThemeMapping, ThemePalette } from '../../core/theming';
import { OWN_ATTR } from '../../core/surface';
import { minTextContrast, mixHex, WCAG_AA_TEXT_CONTRAST } from '../../core/theming';
import { TEXT_INPUT_SELECTOR } from '../../core/theming/types';

/**
 * Dims HN's small meta text (points, author, age, domain) below `textMuted`, which visited titles
 * use. In dark palettes `textMuted` sits close to `text`, and at HN's 7pt the two look the same.
 */
export function hackernewsMetaText(p: ThemePalette): string {
  for (const weight of [0.35, 0.25, 0.15]) {
    const dimmed = mixHex(p.textMuted, p.surface, weight);
    if (minTextContrast(dimmed, p.surfaceAlt, p.surface) >= WCAG_AA_TEXT_CONTRAST) {
      return dimmed;
    }
  }
  return p.textMuted;
}

/**
 * Maps Feed Sanity's semantic `ThemePalette` onto Hacker News's quirks-mode
 * table layout (`table#hnmain`), orange header/footer rule, story & comment
 * lists, mixed-case downvote fade ladder (`c5A`..`cDD`), and SVG vote arrows.
 * Anchoring `rootSelectors` to `table#hnmain` lets `host-scheme.ts` confirm
 * HN's native light `#f6f6ef` surface even when `html`/`body` have no fill.
 */
export const hackernewsThemeMapping: SiteThemeMapping = {
  siteId: 'hackernews',
  rootSelectors: [':root', 'table#hnmain'],
  adaptive: {
    enabled: true,
    brandColors: ['#ff6600', '#f60'],
  },
  extraCss: (p) =>
    `
table#hnmain {
  background-color: ${p.surface} !important;
  color: ${p.text} !important;
}
table#hnmain > tbody > tr:first-child > td,
table#hnmain > tbody > tr:first-child table {
  background-color: ${p.accent} !important;
  color: ${p.accentText} !important;
}
.pagetop,
.pagetop a:link,
.pagetop a:visited,
.pagetop b,
.hnname a:link,
.hnname a:visited {
  color: ${p.accentText} !important;
}
.pagetop .topsel a:link,
.pagetop .topsel a:visited {
  text-decoration: underline !important;
}
table#hnmain > tbody > tr:last-child td[bgcolor],
td[bgcolor="#ff6600" i] {
  background-color: ${p.accent} !important;
}
td,
.default,
.title {
  color: ${p.text} !important;
}
a:link,
.title a:link,
.titleline > a:link,
.c00,
.c00 a:link {
  color: ${p.text} !important;
}
a:visited,
.titleline > a:visited,
.hnmore a:visited {
  color: ${p.textMuted} !important;
}
.subtext,
.subline,
.comhead,
.sitebit,
.sitestr,
.rank,
.yclinks,
.subtext a:link,
.subtext a:visited,
.comhead a:link,
.comhead a:visited,
.yclinks a:link,
.yclinks a:visited,
.age a:link,
.age a:visited,
.hnmore a:link {
  color: ${hackernewsMetaText(p)} !important;
}
.titleline > a:hover,
.subtext a:hover,
.comhead a:hover,
.yclinks a:hover,
.morelink:hover {
  color: ${p.accent} !important;
}
.commtext,
.commtext p,
.toptext,
.toptext p {
  color: ${p.text} !important;
}
.commtext a:link,
.toptext a:link {
  color: ${p.accent} !important;
}
.commtext pre,
.commtext code,
.toptext pre,
.toptext code {
  background-color: ${p.surfaceAlt} !important;
  color: ${p.text} !important;
  border: 1px solid ${p.border} !important;
  border-radius: 4px;
}
.c5a, .c5A { color: ${p.textMuted} !important; opacity: 0.84; }
.c73 { color: ${p.textMuted} !important; opacity: 0.76; }
.c82 { color: ${p.textMuted} !important; opacity: 0.7; }
.c88 { color: ${p.textMuted} !important; opacity: 0.64; }
.c9c, .c9C { color: ${p.textMuted} !important; opacity: 0.58; }
.cae, .cAE { color: ${p.textMuted} !important; opacity: 0.52; }
.cbe, .cBE { color: ${p.textMuted} !important; opacity: 0.46; }
.cce, .cCE { color: ${p.textMuted} !important; opacity: 0.42; }
.cdd, .cDD { color: ${p.textMuted} !important; opacity: 0.36; }
${TEXT_INPUT_SELECTOR},
textarea,
select,
input[type="submit"],
button:not([${OWN_ATTR}]) {
  background-color: ${p.surfaceAlt} !important;
  color: ${p.text} !important;
  border: 1px solid ${p.border} !important;
}
${p.colorScheme === 'dark' ? '.votearrow {\n  filter: brightness(1.6) !important;\n}' : ''}
`.trim(),
  surfaces: {
    columns: ['table#hnmain'],
    softSurfaces: ['table#hnmain > tbody > tr:first-child > td'],
    leafCards: ['div.toptext'],
    feedCards: ['tr.athing.submission', 'tr.athing.comtr'],
    feedHoverStyle: 'link',
    feedHoverLinks: ['.titleline > a'],
    primaryCtas: ['form[action="comment"] input[type="submit"]'],
  },
};
