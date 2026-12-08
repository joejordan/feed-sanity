import { describe, expect, it } from 'vitest';
import type { SiteManifestEntry } from './manifest';
import {
  ALL_SITE_HOST_PERMISSIONS,
  runtimeGrantSites,
  SITE_MANIFEST,
  splitSiteHostPermissions,
  withoutOptionalSiteScripts,
} from './manifest';

// Not real sites: only the manifest helpers read these entries.
const fakeSiteId = (id: string) => id as 'gmail';

const OPTIONAL_SITE: SiteManifestEntry = {
  id: fakeSiteId('example'),
  displayName: 'Example',
  description: 'Fake optional site for tests.',
  access: 'optional',
  matches: ['https://example.test/*', 'https://www.example.test/*'],
  excludeMatches: ['https://example.test/login*'],
  excludeGlobs: [],
};

const REQUIRED_SITE: SiteManifestEntry = {
  id: fakeSiteId('required'),
  displayName: 'Required',
  description: 'Fake required site for tests.',
  matches: ['https://required.test/*'],
  excludeMatches: [],
  excludeGlobs: [],
};

const SITES = [REQUIRED_SITE, OPTIONAL_SITE];

describe('splitSiteHostPermissions', () => {
  it('asks for the experimental sites at runtime on Chrome and Firefox, in manifest order', () => {
    const optionalIds = SITE_MANIFEST.filter((site) => site.access === 'optional').map(
      (site) => site.id,
    );
    expect(optionalIds).toEqual(['instagram', 'reddit', 'gmail', 'hackernews', 'truthsocial']);
    for (const browser of ['chrome', 'firefox']) {
      expect(splitSiteHostPermissions(browser)).toEqual({
        required: [
          'https://*.facebook.com/*',
          'https://x.com/*',
          'https://twitter.com/*',
          'https://www.youtube.com/*',
          'https://youtube.com/*',
        ],
        optional: [
          'https://www.instagram.com/*',
          'https://www.reddit.com/*',
          'https://reddit.com/*',
          'https://sh.reddit.com/*',
          'https://mail.google.com/*',
          'https://news.ycombinator.com/*',
          'https://truthsocial.com/*',
          'https://www.truthsocial.com/*',
        ],
      });
    }
    // Safari keeps every site an install-time host.
    expect(splitSiteHostPermissions('safari')).toEqual({
      required: ALL_SITE_HOST_PERMISSIONS,
      optional: [],
    });
  });

  it('lists the runtime-grant sites per browser', () => {
    expect(runtimeGrantSites('chrome').map((site) => site.id)).toEqual([
      'instagram',
      'reddit',
      'gmail',
      'hackernews',
      'truthsocial',
    ]);
    expect(runtimeGrantSites('safari')).toEqual([]);
    expect(runtimeGrantSites('firefox', SITES)).toEqual([OPTIONAL_SITE]);
  });

  it('moves an optional site to the runtime-requested list on Chrome and Firefox', () => {
    for (const browser of ['chrome', 'firefox', 'edge']) {
      expect(splitSiteHostPermissions(browser, SITES)).toEqual({
        required: ['https://required.test/*'],
        optional: ['https://example.test/*', 'https://www.example.test/*'],
      });
    }
  });

  it('keeps an optional site required on Safari', () => {
    expect(splitSiteHostPermissions('safari', SITES)).toEqual({
      required: ['https://required.test/*', 'https://example.test/*', 'https://www.example.test/*'],
      optional: [],
    });
  });
});

describe('withoutOptionalSiteScripts', () => {
  const manifestScripts = [
    { matches: ['https://required.test/*'], js: ['content-scripts/required.js'] },
    {
      matches: ['https://example.test/*'],
      js: ['content-scripts/example-page-world.js'],
      world: 'MAIN',
    },
    { matches: ['https://example.test/*'], js: ['content-scripts/example.js'] },
  ];

  it('drops the optional site entries and keeps the rest untouched', () => {
    const result = withoutOptionalSiteScripts(manifestScripts, SITES);
    expect(result).toEqual([manifestScripts[0]]);
    expect(result[0]).toBe(manifestScripts[0]);
  });

  it('removes only the optional files from an entry that also holds other scripts', () => {
    const shared = {
      matches: ['https://example.test/*'],
      js: ['content-scripts/example.js', 'content-scripts/shared.js'],
    };
    expect(withoutOptionalSiteScripts([shared], SITES)).toEqual([
      { ...shared, js: ['content-scripts/shared.js'] },
    ]);
  });

  it('returns the list unchanged when no site is optional', () => {
    expect(withoutOptionalSiteScripts(manifestScripts, [REQUIRED_SITE])).toEqual(manifestScripts);
  });
});
