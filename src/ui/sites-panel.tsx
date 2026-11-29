import { useEffect, useId, useRef, useState } from 'react';
import type { SiteAccessClient } from '../core/site-access';
import type { SiteSettingsClient, SiteStatus } from '../core/site-settings';
import type { OptionsPanel } from './options-dialog/panel';
import { NAME } from '../../project';
import { isSiteVisible } from '../core/site-settings';
import { definePanel } from './options-dialog/panel';
import { Badge, getSiteMark, SettingCard, Switch } from './primitives';
import css from './sites-panel.css?inline';
import { useSiteGrants } from './use-site-grants';

interface BusyToggle {
  readonly id: string;
  readonly enabling: boolean;
}

/** What a site row says about host access (see `SiteAccessClient`). */
type AccessNote =
  /** The site is on, but the browser has not granted its hosts. */
  | 'missing'
  /** The user declined the browser's prompt for this site. */
  | 'declined'
  | null;

function AccessNoteView({
  site,
  note,
  granting,
  access,
  onGrant,
}: {
  readonly site: SiteStatus;
  readonly note: AccessNote;
  readonly granting: boolean;
  readonly access: SiteAccessClient;
  readonly onGrant: (site: SiteStatus) => void;
}) {
  if (note === 'declined' && !site.enabled) {
    return (
      <p className="sites-access-note" role="status">
        Access to {site.displayName} was not granted, so it stays off.
      </p>
    );
  }
  let message: string;
  if (note === 'declined') {
    message = `Access to ${site.displayName} was not granted.`;
  } else if (access.request) {
    message = `Your browser has not given ${NAME} access to ${site.displayName}, so it is not running there.`;
  } else {
    message = `${NAME} needs access to ${site.displayName}. You can grant it on the ${NAME} settings page.`;
  }
  const canAct = Boolean(access.request || access.openSettings);
  return (
    <p className="sites-access-note" role="status">
      <span>{message}</span>
      {canAct && (
        <button
          className="button sites-access-btn"
          type="button"
          aria-label={
            access.request
              ? `Grant access to ${site.displayName}`
              : `Open ${NAME} settings to grant access to ${site.displayName}`
          }
          aria-busy={granting || undefined}
          disabled={granting}
          onClick={() => onGrant(site)}
        >
          {granting && <span className="fs-spinner" aria-hidden="true" />}
          {access.request ? 'Grant access' : 'Open settings'}
        </button>
      )}
    </p>
  );
}

function SiteCard({
  site,
  currentSiteId,
  busyToggle,
  accessNote,
  granting,
  access,
  onToggle,
  onGrant,
}: {
  readonly site: SiteStatus;
  readonly currentSiteId?: string;
  readonly busyToggle: BusyToggle | null;
  readonly accessNote: AccessNote;
  readonly granting: boolean;
  readonly access: SiteAccessClient | undefined;
  readonly onToggle: (site: SiteStatus) => void;
  readonly onGrant: (site: SiteStatus) => void;
}) {
  const busy = busyToggle?.id === site.id;
  const visualEnabled = busy ? !busyToggle.enabling : site.enabled;
  let actionLabel: string;
  if (busy) {
    actionLabel = busyToggle.enabling ? 'Enabling…' : 'Disabling…';
  } else {
    actionLabel = site.enabled ? 'Disable' : 'Enable';
  }
  const status =
    // Both notes mean the hosts are still missing (see `accessNoteOf`).
    site.enabled && accessNote ? (
      <Badge tone="warning">Needs access</Badge>
    ) : (
      <Badge tone={site.enabled ? 'success' : 'neutral'}>
        {site.enabled ? 'Enabled' : 'Disabled'}
      </Badge>
    );
  return (
    <li className="sites-row" data-fs-jump-id={`site:${site.id}`}>
      <span className="sites-mark" aria-hidden="true">
        {getSiteMark(site.id, site.displayName)}
      </span>
      <div className="sites-meta">
        <div className="sites-name-row">
          <span className="sites-name">{site.displayName}</span>
          {site.id === currentSiteId && <Badge tone="accent">Current tab</Badge>}
          {site.experimental && <Badge tone="warning">Experimental</Badge>}
          {status}
        </div>
        <p className="sites-desc">{site.description}</p>
        {access && accessNote && (
          <AccessNoteView
            site={site}
            note={accessNote}
            granting={granting}
            access={access}
            onGrant={onGrant}
          />
        )}
      </div>
      <button
        className={visualEnabled ? 'button sites-toggle-btn' : 'button primary sites-toggle-btn'}
        type="button"
        aria-label={`${visualEnabled ? 'Disable' : 'Enable'} ${site.displayName}`}
        aria-busy={busy || undefined}
        disabled={busyToggle !== null}
        onClick={() => onToggle(site)}
      >
        {busy && <span className="fs-spinner" aria-hidden="true" />}
        {actionLabel}
      </button>
    </li>
  );
}

function SitesPanelView({
  client,
  access,
  currentSiteId,
  waitForSiteSync,
  onSiteListChange,
  consumeRevealPending,
  registerReveal,
}: {
  client: SiteSettingsClient;
  access?: SiteAccessClient;
  currentSiteId?: string;
  waitForSiteSync?: (siteId: string) => Promise<void>;
  onSiteListChange: () => void;
  consumeRevealPending: () => boolean;
  registerReveal: (fn: (() => void) | undefined) => void;
}) {
  const experimentalToggleId = useId();
  const [sites, setSites] = useState<SiteStatus[]>(() => client.list());
  const [busyToggle, setBusyToggle] = useState<BusyToggle | null>(null);
  const grants = useSiteGrants(access);
  const [showExperimental, setShowExperimental] = useState<boolean>(
    () =>
      consumeRevealPending() ||
      client.isExperimentalUnlocked() ||
      sites.some((s) => s.experimental && (s.enabled || s.id === currentSiteId)),
  );
  const alive = useRef(true);
  const lastUnlockedRef = useRef(client.isExperimentalUnlocked());
  const onSiteListChangeRef = useRef(onSiteListChange);
  onSiteListChangeRef.current = onSiteListChange;

  useEffect(() => {
    registerReveal(() => setShowExperimental(true));
    return () => registerReveal(undefined);
  }, [registerReveal]);

  useEffect(() => {
    alive.current = true;
    const refresh = (): void => {
      if (alive.current) {
        setSites(client.list());
        const nextUnlocked = client.isExperimentalUnlocked();
        if (nextUnlocked !== lastUnlockedRef.current) {
          lastUnlockedRef.current = nextUnlocked;
          setShowExperimental(nextUnlocked);
        }
        onSiteListChangeRef.current();
      }
    };
    const stop = client.onChange(refresh);
    return () => {
      alive.current = false;
      stop();
    };
  }, [client]);

  // Content scripts cannot watch permission changes, so read them when the panel
  // opens and again when the user comes back from the settings page.
  const refreshAccess = access?.refresh;
  useEffect(() => {
    if (!refreshAccess) {
      return;
    }
    refreshAccess();
    globalThis.addEventListener('focus', refreshAccess);
    return () => globalThis.removeEventListener('focus', refreshAccess);
  }, [refreshAccess]);

  const toggleExperimental = (next: boolean): void => {
    lastUnlockedRef.current = next;
    setShowExperimental(next);
    void client.setExperimentalUnlocked(next).catch(() => {
      if (alive.current) {
        const persisted = client.isExperimentalUnlocked();
        lastUnlockedRef.current = persisted;
        setShowExperimental(persisted);
      }
    });
  };

  const applyToggle = async (
    site: SiteStatus,
    nextEnabled: boolean,
    grant: Promise<boolean> | undefined,
  ): Promise<void> => {
    setBusyToggle({ id: site.id, enabling: nextEnabled });
    try {
      if (grant && !(await grant)) {
        return;
      }
      await client.setEnabled(site.id, nextEnabled);
      if (site.experimental && nextEnabled && !client.isExperimentalUnlocked()) {
        await client.setExperimentalUnlocked(true);
      }
      if (waitForSiteSync) {
        await waitForSiteSync(site.id);
      }
    } catch {
      // Keep current list on transient storage error.
    } finally {
      if (alive.current) {
        setBusyToggle(null);
      }
    }
  };

  const toggle = (site: SiteStatus): void => {
    const nextEnabled = !site.enabled;
    // Ask before any `await`: the browser shows its prompt only during the click.
    const grant = nextEnabled ? grants.request(site.id) : undefined;
    if (!grant) {
      grants.clearDeclined();
    }
    void applyToggle(site, nextEnabled, grant);
  };

  const grantAccess = (site: SiteStatus): void => {
    if (!grants.request(site.id)) {
      access?.openSettings?.();
    }
  };

  const accessNoteOf = (site: SiteStatus): AccessNote => {
    if (!grants.missing.has(site.id)) {
      // Granted since, perhaps in the browser's own UI: a decline no longer applies.
      return null;
    }
    if (grants.declined === site.id) {
      return 'declined';
    }
    return site.enabled ? 'missing' : null;
  };

  const renderSiteList = (list: readonly SiteStatus[]) => (
    <ul className="sites-list">
      {list.map((site) => (
        <SiteCard
          key={site.id}
          site={site}
          {...(currentSiteId ? { currentSiteId } : {})}
          busyToggle={busyToggle}
          accessNote={accessNoteOf(site)}
          granting={grants.granting === site.id}
          access={access}
          onToggle={toggle}
          onGrant={grantAccess}
        />
      ))}
    </ul>
  );

  const productionSites = sites.filter((site) => !site.experimental);
  const experimentalSites = sites.filter((site) => site.experimental);
  const enabledExperimentalCount = experimentalSites.filter((site) => site.enabled).length;

  return (
    <section className="sites-panel">
      <SettingCard title="Supported Sites">{renderSiteList(productionSites)}</SettingCard>

      {experimentalSites.length > 0 && (
        <div className="sites-experimental">
          <div className="sites-experimental-header">
            <div className="sites-meta">
              <div className="sites-name-row">
                <label className="sites-name" htmlFor={experimentalToggleId}>
                  Experimental sites
                </label>
                <Badge tone="warning">Unfinished</Badge>
                {enabledExperimentalCount > 0 && (
                  <Badge tone="neutral">{enabledExperimentalCount} active</Badge>
                )}
              </div>
              <p className="sites-desc">
                Early support for sites that are still rough around the edges. Expect broken filters
                or unfinished styling.
              </p>
            </div>
            <Switch
              id={experimentalToggleId}
              checked={showExperimental}
              ariaLabel="Show experimental sites"
              onChange={toggleExperimental}
            />
          </div>

          {showExperimental && (
            <>
              <p className="sites-experimental-warning" role="note">
                Warning: these sites are work-in-progress and things will be broken. Each site stays
                disabled by default until you turn it on below.
              </p>
              <SettingCard>{renderSiteList(experimentalSites)}</SettingCard>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * Per-site enable/disable panel shown identically in Options across every supported site.
 * With `access`, turning on a site whose hosts are granted at runtime asks the browser
 * for them first, and a site that is on without them says so and offers a way to grant.
 */
export function sitesPanel(
  client: SiteSettingsClient,
  currentSiteId?: string,
  waitForSiteSync?: (siteId: string) => Promise<void>,
  access?: SiteAccessClient,
): OptionsPanel {
  let revealPending = false;
  let revealActive: (() => void) | undefined;
  const requestReveal = (): void => {
    if (revealActive) {
      revealActive();
    } else {
      revealPending = true;
    }
  };
  const consumeRevealPending = (): boolean => {
    const pending = revealPending;
    revealPending = false;
    return pending;
  };
  const registerReveal = (fn: (() => void) | undefined): void => {
    revealActive = fn;
    if (fn && revealPending) {
      revealPending = false;
      fn();
    }
  };

  return definePanel<null>({
    section: 'Sites',
    css,
    instant: true,
    ready: client.ready,
    read: () => null,
    save: () => Promise.resolve(),
    badge: () => {
      const relevant = client.list().filter(isSiteVisible);
      if (relevant.length === 0) {
        return null;
      }
      const on = relevant.filter((s) => s.enabled).length;
      return `${on}/${relevant.length}`;
    },
    searchItems: () =>
      client.list().map((site) => ({
        id: `site:${site.id}`,
        title: `${site.displayName} (${site.enabled ? 'Enabled' : 'Disabled'})`,
        description: site.description,
        keywords: [
          'site',
          site.id,
          site.displayName.toLowerCase(),
          ...(site.experimental ? ['experimental', 'beta'] : []),
        ],
        ...(site.experimental ? { onSelect: requestReveal } : {}),
      })),
    Panel: ({ onChange }) => (
      <SitesPanelView
        client={client}
        {...(access ? { access } : {})}
        {...(currentSiteId ? { currentSiteId } : {})}
        {...(waitForSiteSync ? { waitForSiteSync } : {})}
        onSiteListChange={() => onChange(null)}
        consumeRevealPending={consumeRevealPending}
        registerReveal={registerReveal}
      />
    ),
  });
}
