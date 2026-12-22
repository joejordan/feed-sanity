import { describe, expect, it, vi } from 'vitest';
import {
  announceFeedSanityPresence,
  isWebsiteHost,
  isWebsiteUrl,
  PRESENCE_ACTIONS_ATTR,
  PRESENCE_BROWSER_ATTR,
  PRESENCE_INSTALLED_ATTR,
  PRESENCE_INSTALLED_EVENT,
  PRESENCE_RUNTIME_ATTR,
  WEBSITE_DEV_MATCHES,
  WEBSITE_OPEN_ONBOARDING_EVENT,
  WEBSITE_OPEN_SETTINGS_EVENT,
  WEBSITE_PROD_MATCHES,
  websiteMatches,
} from './website-presence';

describe('website presence protocol', () => {
  it('keeps localhost out of production match patterns', () => {
    expect(websiteMatches(false)).toEqual(WEBSITE_PROD_MATCHES);
    expect(websiteMatches(true)).toEqual([...WEBSITE_PROD_MATCHES, ...WEBSITE_DEV_MATCHES]);
  });

  it('matches only feed-sanity.com in production and allows localhost only when opted in', () => {
    expect(isWebsiteHost('feed-sanity.com')).toBe(true);
    expect(isWebsiteHost('WWW.FEED-SANITY.COM')).toBe(true);
    expect(isWebsiteHost('evil-feed-sanity.com')).toBe(false);
    expect(isWebsiteHost('localhost', false)).toBe(false);
    expect(isWebsiteHost('localhost', true)).toBe(true);

    expect(isWebsiteUrl('https://feed-sanity.com/install/chrome')).toBe(true);
    expect(isWebsiteUrl('http://feed-sanity.com/')).toBe(false);
    expect(isWebsiteUrl('http://localhost:3334/', false)).toBe(false);
    expect(isWebsiteUrl('http://localhost:3334/', true)).toBe(true);
    expect(isWebsiteUrl('https://example.com/', true)).toBe(false);
  });

  it('stamps DOM attributes, emits installed event, and wires action listeners', () => {
    const doc = document.implementation.createHTMLDocument('Feed Sanity');
    const onInstalled = vi.fn();
    const onOpenSettings = vi.fn();
    const onOpenOnboarding = vi.fn();
    doc.addEventListener(PRESENCE_INSTALLED_EVENT, onInstalled);

    const stop = announceFeedSanityPresence(
      doc,
      {
        version: '1.0.0',
        runtime: 'extension',
        browser: 'chrome',
        supportsActions: true,
      },
      { onOpenSettings, onOpenOnboarding },
    );

    expect(doc.documentElement.getAttribute(PRESENCE_INSTALLED_ATTR)).toBe('1.0.0');
    expect(doc.documentElement.getAttribute(PRESENCE_RUNTIME_ATTR)).toBe('extension');
    expect(doc.documentElement.getAttribute(PRESENCE_BROWSER_ATTR)).toBe('chrome');
    expect(doc.documentElement.getAttribute(PRESENCE_ACTIONS_ATTR)).toBe('true');
    expect(onInstalled).toHaveBeenCalledTimes(1);

    doc.dispatchEvent(new CustomEvent(WEBSITE_OPEN_SETTINGS_EVENT));
    doc.dispatchEvent(new CustomEvent(WEBSITE_OPEN_ONBOARDING_EVENT));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(onOpenOnboarding).toHaveBeenCalledTimes(1);

    stop();
    doc.dispatchEvent(new CustomEvent(WEBSITE_OPEN_SETTINGS_EVENT));
    doc.dispatchEvent(new CustomEvent(WEBSITE_OPEN_ONBOARDING_EVENT));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(onOpenOnboarding).toHaveBeenCalledTimes(1);
  });

  it('omits actions attribute for userscript presence', () => {
    const doc = document.implementation.createHTMLDocument('Feed Sanity');
    doc.documentElement.setAttribute(PRESENCE_ACTIONS_ATTR, 'true');

    announceFeedSanityPresence(doc, {
      version: '1.0.0',
      runtime: 'userscript',
      browser: 'userscript',
      supportsActions: false,
    });

    expect(doc.documentElement.getAttribute(PRESENCE_RUNTIME_ATTR)).toBe('userscript');
    expect(doc.documentElement.hasAttribute(PRESENCE_ACTIONS_ATTR)).toBe(false);
  });
});
