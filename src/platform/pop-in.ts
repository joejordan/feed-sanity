import type { AutoAttachTab, AutoAttachTabsApi, PopupTabProbeResult } from './auto-attach';
import type { WindowedTab } from './settings-window';
import {
  ATTACHABLE_SITES,
  matchAttachableSite,
  queryCandidateTabs,
  queryTabPopupState,
} from './auto-attach';
import { openOptionsMessage } from './messages';

export type PopInTabsApi = Pick<AutoAttachTabsApi, 'query' | 'sendMessage'>;

/** How many of a site's tabs are asked at once, most recently used first. */
const MAX_PROBED_TABS = 6;
const PROBE_TIMEOUT_MS = 800;

/** Where the Settings window pops back into: a site and the account signed in there. */
export interface PopInTarget {
  readonly siteId: string;
  readonly storagePrefix: string;
}

const answersFor = (probe: PopupTabProbeResult, target: PopInTarget): boolean =>
  probe.kind === 'ok' &&
  probe.state.siteId === target.siteId &&
  probe.state.storagePrefix === target.storagePrefix;

/** True when `tab` is on `siteId`, so a change to it can change where "Pop in" goes. */
export const isSiteTab = (tab: Pick<AutoAttachTab, 'url'>, siteId: string): boolean =>
  matchAttachableSite(tab.url)?.siteId === siteId;

async function probeRankedSiteTabs(
  tabs: PopInTabsApi,
  siteId: string,
  preferredTabId?: number,
): Promise<
  Array<{
    readonly tab: AutoAttachTab & { readonly id: number };
    readonly probe: Promise<PopupTabProbeResult>;
  }>
> {
  const spec = ATTACHABLE_SITES.find((site) => site.siteId === siteId);
  if (!spec) {
    return [];
  }
  const rank = (tab: AutoAttachTab): number =>
    tab.id === preferredTabId ? Number.POSITIVE_INFINITY : (tab.lastAccessed ?? 0);
  const candidates = (await queryCandidateTabs(tabs, [spec]))
    .filter(
      (tab): tab is AutoAttachTab & { readonly id: number } =>
        tab.id !== undefined && !tab.discarded && isSiteTab(tab, siteId),
    )
    .sort((a, b) => rank(b) - rank(a))
    .slice(0, MAX_PROBED_TABS);
  // Ask every tab at once, then take answers in rank order: the best tab answering
  // settles it without waiting out a throttled background tab's timeout.
  return candidates.map((tab) => ({
    tab,
    probe: queryTabPopupState(tabs, tab.id, PROBE_TIMEOUT_MS),
  }));
}

/**
 * Finds the `storagePrefix` of the most recently used live tab on `siteId`
 * (preferring `preferredTabId`), so Standalone Settings binds to the exact same
 * account bucket that the toolbar popup and popped-out menu write to.
 */
export async function findLiveSiteStoragePrefix(
  tabs: PopInTabsApi,
  siteId: string,
  preferredTabId?: number,
): Promise<string | undefined> {
  const probed = await probeRankedSiteTabs(tabs, siteId, preferredTabId);
  for (const { probe } of probed) {
    const result = await probe;
    if (result.kind === 'ok' && result.state.siteId === siteId) {
      return result.state.storagePrefix;
    }
  }
  return undefined;
}

/**
 * Finds an open tab "Pop in" can move the Settings window into: one on the target
 * site, signed in to its account, with Feed Sanity running. Prefers `preferredTabId`,
 * the tab the settings were popped out of, then the most recently used tab. Tabs on
 * hosts the extension can't see are never listed.
 */
export async function findPopInTab(
  tabs: PopInTabsApi,
  target: PopInTarget,
  preferredTabId?: number,
): Promise<WindowedTab | undefined> {
  const probed = await probeRankedSiteTabs(tabs, target.siteId, preferredTabId);
  for (const { tab, probe } of probed) {
    if (answersFor(await probe, target)) {
      return { id: tab.id, windowId: tab.windowId };
    }
  }
  return undefined;
}

/**
 * Opens the in-page Settings dialog on `section` in `tab`. Resolves false, sending
 * nothing, when the tab no longer shows the target site and account.
 */
export async function openDialogInTab(
  tabs: PopInTabsApi,
  tab: WindowedTab,
  target: PopInTarget,
  section?: string,
): Promise<boolean> {
  if (!answersFor(await queryTabPopupState(tabs, tab.id), target)) {
    return false;
  }
  try {
    await tabs.sendMessage(tab.id, openOptionsMessage(section));
  } catch {
    // The tab just answered; a listener that sends no reply can still reject here.
  }
  return true;
}
