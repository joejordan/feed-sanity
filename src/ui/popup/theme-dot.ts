import type { ThemeDocumentV1 } from '../../core/theming/document';
import { findBackdropOption } from '../../core/theme-effects/model';

/** Half light, half dark: the site's own look, whichever it is. */
export const SITE_DEFAULT_FILL = 'linear-gradient(135deg, #f3f4f6 50%, #1f2937 50%)';

/** A theme's dot, as a CSS background: its swatches, its colors or a picture of its scene. */
export function themeDotFill(doc: ThemeDocumentV1): string {
  const swatches = doc.meta.swatches;
  if (swatches && swatches.length >= 3) {
    return `linear-gradient(135deg, ${swatches.slice(0, 4).join(', ')})`;
  }
  if (doc.palette) {
    return `linear-gradient(135deg, ${doc.palette.background} 50%, ${doc.palette.accent} 50%)`;
  }
  const backdropId = doc.effects?.backdrop?.id;
  if (backdropId && backdropId !== 'none') {
    const backdrop = findBackdropOption(backdropId);
    if (backdrop) {
      return backdrop.preview;
    }
  }
  return SITE_DEFAULT_FILL;
}
