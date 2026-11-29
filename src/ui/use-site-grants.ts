import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { SiteAccessClient } from '../core/site-access';

const NONE: ReadonlySet<string> = new Set();
const noSubscription = (): (() => void) => () => undefined;

export interface SiteGrants {
  /** Sites on the runtime-grant list whose hosts are not all granted. */
  readonly missing: ReadonlySet<string>;
  /** The site waiting on the browser's prompt. */
  readonly granting: string | null;
  /** The site whose prompt was declined last, until the user acts on a site again. */
  readonly declined: string | null;
  /**
   * Asks for `siteId`'s hosts and resolves whether they were granted (at once for
   * sites with install-time hosts). Call it from the click itself, before any
   * `await`. Returns `undefined` where `access` cannot prompt (content scripts).
   */
  readonly request: (siteId: string) => Promise<boolean> | undefined;
  readonly clearDeclined: () => void;
}

/** The prompt state the Sites panel and the toolbar popup share for `access`. */
export function useSiteGrants(access: SiteAccessClient | undefined): SiteGrants {
  const missing = useSyncExternalStore(
    access ? access.onChange : noSubscription,
    access ? access.missing : () => NONE,
  );
  const [granting, setGranting] = useState<string | null>(null);
  const [declined, setDeclined] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const request = (siteId: string): Promise<boolean> | undefined => {
    const pending = access?.request?.(siteId);
    if (!pending) {
      return undefined;
    }
    setDeclined(null);
    setGranting(siteId);
    // A client that rejects counts as a decline, so `granting` never sticks.
    return pending
      .catch(() => false)
      .then((granted) => {
        if (alive.current) {
          setGranting(null);
          setDeclined(granted ? null : siteId);
        }
        return granted;
      });
  };

  const clearDeclined = useCallback(() => setDeclined(null), []);
  return { missing, granting, declined, request, clearDeclined };
}
