import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { FeatureRunner } from '../core/app';
import { Options } from '../core/options';
import { SavedData } from '../core/saved';
import { createPage, defineFeature } from '../facebook/feature';
import { POST_ARTICLE } from '../facebook/selectors';
import { installReaders } from '../facebook/testing';
import { extensionStore } from '../platform/extension-store';
import { collectDiagnostics, createSiteDiagnosticsCollector } from './collect';

describe('collectDiagnostics', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    history.replaceState({}, '', '/marketplace/');
    document.body.innerHTML = '';
  });

  afterEach(() => {
    history.replaceState({}, '', '/');
  });

  it("reads the page's counts and the features' states", async () => {
    const data = new SavedData(extensionStore, 'u');
    const page = createPage(data, installReaders());
    const looker = defineFeature({
      id: 'looker',
      setup: ({ badge, page: facebook }) => {
        facebook.locate(POST_ARTICLE).all(document);
        badge(4);
      },
    });
    const runner = new FeatureRunner(
      [looker],
      new Options(extensionStore, 'u/options'),
      page,
      data,
    );
    await runner.start();

    const diagnostics = collectDiagnostics({
      version: '1.2.3',
      build: 'userscript',
      page: page.stats,
      runner,
    });

    expect(diagnostics).toMatchObject({
      version: '1.2.3',
      build: 'userscript',
      pageType: 'marketplace',
      badge: { count: 4, failed: false },
      features: [{ id: 'looker', state: 'running', errors: 0, lastError: null }],
      posts: { started: false, tracked: 0 },
      bridge: { state: 'not started', problem: null },
    });
    const post = diagnostics.locators.find((locator) => locator.name === 'post-article');
    expect(post).toMatchObject({ lookups: 1, found: 0, overridden: false });
  });

  it('builds site diagnostics with bridge fallback and optional extraSections', () => {
    const collectWithoutBridge = createSiteDiagnosticsCollector({
      site: 'gmail',
      build: 'Chrome extension',
      pageType: () => 'inbox',
      runner: {
        badge: () => ({ count: 2, failed: false }),
        statuses: () => [{ id: 'gmail_filters', state: 'running', errors: 0, lastError: null }],
      },
      items: {
        stats: () => ({
          started: true,
          tracked: 10,
          withId: 10,
          withoutId: 0,
          identifying: 0,
          unrecognised: 0,
        }),
      },
      locators: { stats: () => [] },
    });
    const gmailSnap = collectWithoutBridge();
    expect(gmailSnap).toMatchObject({
      site: 'gmail',
      pageType: 'inbox',
      bridge: {
        state: 'not started',
        problem: null,
        readers: [],
        toggles: [],
        actions: [],
        mounts: [],
      },
    });
    expect(gmailSnap.extraSections).toBeUndefined();

    const collectWithExtra = createSiteDiagnosticsCollector({
      site: 'x',
      build: 'Chrome extension',
      pageType: () => 'home',
      runner: { badge: () => ({ count: 0, failed: false }), statuses: () => [] },
      items: {
        stats: () => ({
          started: true,
          tracked: 3,
          withId: 3,
          withoutId: 0,
          identifying: 0,
          unrecognised: 0,
        }),
      },
      locators: { stats: () => [] },
      bridge: {
        status: () => ({
          state: 'connected',
          problem: null,
          readers: ['x-tweet-meta'],
          toggles: ['x-active'],
          actions: [],
          mounts: [],
        }),
      },
      extraSections: () => [{ title: 'X network tap', lines: ['Matched: 1'] }],
    });
    const xSnap = collectWithExtra();
    expect(xSnap.bridge.state).toBe('connected');
    expect(xSnap.extraSections).toEqual([{ title: 'X network tap', lines: ['Matched: 1'] }]);
  });
});
