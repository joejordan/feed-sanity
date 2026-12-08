import { describe, expect, it, vi } from 'vitest';
import type { AttachableSiteSpec } from './auto-attach';
import type { OptionalSiteRegisteredScript, OptionalSitesApi } from './optional-sites';
import { OPTIONAL_SITES, syncOptionalSiteScripts } from './optional-sites';

// Not a real site: the registration code only reads these fields.
const EXAMPLE_SITE = {
  siteId: 'example',
  matches: ['https://example.test/*', 'https://www.example.test/*'],
  excludeMatches: ['https://example.test/login*'],
  excludeGlobs: [],
  contentScript: '/content-scripts/example.js',
  pageWorldScript: '/content-scripts/example-page-world.js',
} as unknown as AttachableSiteSpec;

const NO_PAGE_WORLD_SITE = {
  siteId: 'plain',
  matches: ['https://plain.test/*'],
  excludeMatches: [],
  excludeGlobs: [],
  contentScript: '/content-scripts/plain.js',
} as unknown as AttachableSiteSpec;

const SITES = [EXAMPLE_SITE, NO_PAGE_WORLD_SITE];

/** In-memory `permissions` + `scripting` pair that behaves like Chrome's registry. */
function fakeApi(initialGrants: readonly string[] = []) {
  const granted = new Set(initialGrants);
  const registered = new Map<string, OptionalSiteRegisteredScript>();
  const api = {
    permissions: {
      contains: vi.fn(async ({ origins }: { origins: string[] }) =>
        origins.every((origin) => granted.has(origin)),
      ),
    },
    scripting: {
      getRegisteredContentScripts: vi.fn(async (filter?: { ids?: string[] }) =>
        [...registered.values()].filter((script) => filter?.ids?.includes(script.id) ?? true),
      ),
      registerContentScripts: vi.fn(async (scripts: OptionalSiteRegisteredScript[]) => {
        for (const script of scripts) {
          if (registered.has(script.id)) {
            throw new Error(`Duplicate script ID '${script.id}'`);
          }
          registered.set(script.id, script);
        }
      }),
      updateContentScripts: vi.fn(async (scripts: OptionalSiteRegisteredScript[]) => {
        for (const script of scripts) {
          registered.set(script.id, script);
        }
      }),
      unregisterContentScripts: vi.fn(async (filter?: { ids?: string[] }) => {
        for (const id of filter?.ids ?? [...registered.keys()]) {
          registered.delete(id);
        }
      }),
    },
  } satisfies OptionalSitesApi;
  return { api, granted, registered };
}

describe('syncOptionalSiteScripts', () => {
  it('covers the shipped optional sites in this build', () => {
    expect(OPTIONAL_SITES.map((site) => site.siteId)).toEqual([
      'instagram',
      'reddit',
      'gmail',
      'hackernews',
      'truthsocial',
    ]);
  });

  it('does nothing when no site is optional', async () => {
    const { api } = fakeApi(['https://example.test/*']);

    await syncOptionalSiteScripts(api, []);

    expect(api.permissions.contains).not.toHaveBeenCalled();
    expect(api.scripting.getRegisteredContentScripts).not.toHaveBeenCalled();
  });

  it('registers nothing until the hosts are granted', async () => {
    const { api, registered } = fakeApi();

    await syncOptionalSiteScripts(api, SITES);

    expect(registered.size).toBe(0);
    expect(api.scripting.registerContentScripts).not.toHaveBeenCalled();
    expect(api.scripting.unregisterContentScripts).not.toHaveBeenCalled();
  });

  it('registers the isolated and MAIN-world scripts of a granted site', async () => {
    const { api, registered } = fakeApi(EXAMPLE_SITE.matches);

    await syncOptionalSiteScripts(api, SITES);

    expect([...registered.values()]).toEqual([
      {
        id: 'feed-sanity-optional-example',
        matches: ['https://example.test/*', 'https://www.example.test/*'],
        excludeMatches: ['https://example.test/login*'],
        js: ['/content-scripts/example.js'],
        runAt: 'document_start',
        persistAcrossSessions: true,
      },
      {
        id: 'feed-sanity-optional-example-page-world',
        matches: ['https://example.test/*', 'https://www.example.test/*'],
        excludeMatches: ['https://example.test/login*'],
        js: ['/content-scripts/example-page-world.js'],
        runAt: 'document_start',
        persistAcrossSessions: true,
        world: 'MAIN',
      },
    ]);
  });

  it('limits a partly granted site to its granted hosts', async () => {
    const { api, registered } = fakeApi(['https://www.example.test/*', 'https://plain.test/*']);

    await syncOptionalSiteScripts(api, SITES);

    expect(registered.get('feed-sanity-optional-example')?.matches).toEqual([
      'https://www.example.test/*',
    ]);
    expect([...registered.keys()]).toEqual([
      'feed-sanity-optional-example',
      'feed-sanity-optional-example-page-world',
      'feed-sanity-optional-plain',
    ]);
  });

  it('updates on a repeat sync and unregisters a site whose hosts were removed', async () => {
    const { api, granted, registered } = fakeApi([...EXAMPLE_SITE.matches, 'https://plain.test/*']);
    await syncOptionalSiteScripts(api, SITES);
    await syncOptionalSiteScripts(api, SITES);
    expect(api.scripting.registerContentScripts).toHaveBeenCalledTimes(1);
    expect(api.scripting.updateContentScripts).toHaveBeenCalledTimes(1);

    for (const origin of EXAMPLE_SITE.matches) {
      granted.delete(origin);
    }
    await syncOptionalSiteScripts(api, SITES);

    expect(api.scripting.unregisterContentScripts).toHaveBeenLastCalledWith({
      ids: ['feed-sanity-optional-example', 'feed-sanity-optional-example-page-world'],
    });
    expect([...registered.keys()]).toEqual(['feed-sanity-optional-plain']);
  });

  it('runs overlapping calls in order so the last permission state wins', async () => {
    const { api, granted, registered } = fakeApi(EXAMPLE_SITE.matches);

    const grantSync = syncOptionalSiteScripts(api, SITES);
    granted.clear();
    const revokeSync = syncOptionalSiteScripts(api, SITES);
    await Promise.all([grantSync, revokeSync]);

    expect(registered.size).toBe(0);
  });

  it('keeps working after a failed sync', async () => {
    const { api, registered } = fakeApi(['https://plain.test/*']);
    api.scripting.getRegisteredContentScripts.mockRejectedValueOnce(
      new Error('worker shutting down'),
    );

    await expect(syncOptionalSiteScripts(api, SITES)).rejects.toThrow('worker shutting down');
    await syncOptionalSiteScripts(api, SITES);

    expect([...registered.keys()]).toEqual(['feed-sanity-optional-plain']);
  });
});
