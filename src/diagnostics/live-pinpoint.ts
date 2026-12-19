// Live content-script "Pinpoint Broken Element" coordinator. Kept separate from
// `diagnostics-panel.tsx` so standalone Settings (`options.html`) never bundles
// `element-picker.ts`, `element-forensics.ts`, or `setOptionsDialogHidden`.

import type { LocatorStats } from '../core/locator';
import type { DiagnosticsHub, PinpointElementFn } from './hub';
import type { ElementForensicCard } from './schema';
import { scrubCommonPii } from '../core/pii';
import { setOptionsDialogHidden } from '../ui/options-dialog';

/**
 * Builds the lazy Pinpoint Element handler bound to a live site's `DiagnosticsHub`.
 * Suspends the in-page modal `<dialog>` while picking, cleans up on Escape/Abort/
 * runtime disposal, and dynamically loads picker & forensics modules on click.
 */
export function createLivePinpointElement(
  hub: DiagnosticsHub,
  getLocators: () => readonly LocatorStats[],
  scrubMessage?: (message: string) => string,
): PinpointElementFn {
  return async (signal: AbortSignal): Promise<ElementForensicCard | null> => {
    if (signal.aborted) {
      return null;
    }
    const hubCtx = hub.getRuntimeContext();
    if (!hubCtx) {
      return null;
    }
    const combined = new AbortController();
    const onAbort = () => combined.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const detachDispose = hubCtx.env.scope.add(onAbort);
    setOptionsDialogHidden(true);
    try {
      const { pickElementForDiagnostics } = await import('./element-picker');
      const picked = await pickElementForDiagnostics(hubCtx.env.doc, combined.signal);
      if (!picked || combined.signal.aborted) {
        return null;
      }
      const [{ extractElementForensics, parsePageWorldTrace }, rawTrace] = await Promise.all([
        import('./element-forensics'),
        hub.inspectPageWorldElement(picked.element, combined.signal),
      ]);
      if (combined.signal.aborted) {
        return null;
      }
      const pageWorldTrace = parsePageWorldTrace(rawTrace);
      return extractElementForensics(picked.element, {
        point: { x: picked.x, y: picked.y },
        hub,
        locators: getLocators(),
        ...(hubCtx.themeMapping ? { themeMapping: hubCtx.themeMapping } : {}),
        scrubMessage: scrubMessage ?? hubCtx.scrubPii ?? scrubCommonPii,
        ...(pageWorldTrace ? { pageWorldTrace } : {}),
      });
    } finally {
      signal.removeEventListener('abort', onAbort);
      detachDispose();
      setOptionsDialogHidden(false);
    }
  };
}
