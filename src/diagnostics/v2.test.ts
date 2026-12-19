import { afterEach, describe, expect, it } from 'vitest';
import { createDomEnvironment } from '../core/dom-env';
import { CUSTOM_FILTERS_KEY, newAction, newCondition, newFilter } from '../core/filter-types';
import {
  clearDiagnosticEvents,
  createLogger,
  readRecentDiagnosticEvents,
  recordDiagnosticEvent,
} from '../core/log';
import { Options } from '../core/options';
import { scrubCommonPii } from '../core/pii';
import { SavedData } from '../core/saved';
import { inMemoryStore } from '../core/testing';
import { parseNetworkTapDiagnostics } from '../engines/network-tap';
import { scrubFacebookPii } from '../facebook/page';
import {
  diagnosticsEnvListener,
  getDiagnosticsEnvMessage,
  resolveDiagnosticsEnv,
} from '../platform/diagnostics-ipc';
import { createDiagnosticsHub, registerDiagnosticsHub } from './hub';
import { diagnosticsReport } from './report';
import { diagnostics, locator, strategy } from './testing';
import { parseDiagnosticsBundle } from './triage';
import {
  collectDiagnosticsV2,
  formatDiagnosticsJsonV2,
  formatDiagnosticsMarkdownV2,
  GITHUB_MARKDOWN_SOFT_BUDGET,
} from './v2';

describe('fs-diag-v2 privacy, collection, formatting, and IPC', () => {
  afterEach(() => {
    clearDiagnosticEvents();
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const attr of [...document.documentElement.attributes]) {
      if (attr.name.startsWith('data-feed-sanity') || attr.name.startsWith('data-fs-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
  });

  it('hardens scrubCommonPii against JWTs, Bearer tokens, query secrets, CSS url(), and IPv4s', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV';
    const raw = [
      `bg: url("https://cdn.example.com/private/avatar.jpg")`,
      `auth=${jwt}`,
      `Bearer secret_token_12345678`,
      `?token=abc123secret&state=xyz999`,
      `host 192.168.1.42`,
      `email alice@example.com`,
    ].join(' | ');

    const scrubbed = scrubCommonPii(raw);
    expect(scrubbed).not.toContain('cdn.example.com');
    expect(scrubbed).not.toContain('avatar.jpg');
    expect(scrubbed).not.toContain('eyJhbGci');
    expect(scrubbed).not.toContain('secret_token');
    expect(scrubbed).not.toContain('abc123secret');
    expect(scrubbed).not.toContain('192.168.1.42');
    expect(scrubbed).not.toContain('alice@example.com');
    expect(scrubbed).toContain('url(<redacted>)');
    expect(scrubbed).toContain('<token>');
    expect(scrubbed).toContain('<ip>');
    expect(scrubbed).toContain('<email>');
  });

  it('scrubs custom locator overrides and prints Site and strategy errors in diagnosticsReport', () => {
    const report = diagnosticsReport(
      diagnostics({
        site: 'x',
        locators: [
          locator('tweet', {
            overridden: true,
            strategies: [
              strategy({
                selector: 'a[href="https://x.com/alice/status/987654321"]',
                seen: null,
                errors: 3,
              }),
            ],
          }),
        ],
      }),
    );

    expect(report).toContain('Site: x');
    expect(report).toContain('3 errors');
    expect(report).not.toContain('alice');
    expect(report).not.toContain('987654321');
    expect(report).toContain('<address>');
  });

  it('maintains a bounded 50-entry scrubbed diagnostic event ring buffer in core/log', () => {
    const log = createLogger('test-scope');
    for (let i = 0; i < 60; i++) {
      recordDiagnosticEvent('route', 'nav', `step ${i} for alice@example.com`);
    }
    log.error('boom on https://secret.example/path', new Error('id 123456789'));

    const events = readRecentDiagnosticEvents();
    expect(events.length).toBe(50);
    const last = events.at(-1)!;
    expect(last.kind).toBe('error');
    expect(last.scope).toBe('test-scope');
    expect(last.message).not.toContain('secret.example');
    expect(last.message).not.toContain('123456789');
    expect(events.every((e) => !e.message.includes('alice@example.com'))).toBe(true);
  });

  it('collects fs-diag-v2 with redacted sensitive options, filter metadata, guard state, conflicting extensions, and mounted styles', async () => {
    const store = inMemoryStore({
      'v2/truthsocial/anon/options': {
        ts_hide_ads: true,
        ts_muted_words: 'secret-word-one\nsecret-word-two',
        ts_custom_css_url: 'https://private.host/my.css',
        ts_mode: 'strict',
      },
      [`v2/truthsocial/anon/${CUSTOM_FILTERS_KEY}`]: [
        newFilter({
          name: 'My private filter name',
          conditions: [{ ...newCondition('text'), values: ['very-private-term'] }],
          actions: [newAction('hide')],
        }),
      ],
    });
    const options = new Options(store, 'v2/truthsocial/anon/options');
    options.register({
      ts_hide_ads: { section: 'Filtering', title: 'Ads', description: '', default: false },
      ts_muted_words: {
        section: 'Filtering',
        title: 'Muted',
        description: '',
        default: '',
        multiline: true,
      },
      ts_custom_css_url: {
        section: 'Appearance',
        title: 'URL',
        description: '',
        default: '',
        noBackup: true,
      },
      ts_mode: {
        section: 'Filtering',
        title: 'Mode',
        description: '',
        default: 'off',
        choices: [
          { value: 'off', label: 'Off' },
          { value: 'strict', label: 'Strict' },
        ],
      },
    });
    await options.load();

    const data = new SavedData(store, 'v2/truthsocial/anon');
    const env = createDomEnvironment({ doc: document, pierceShadow: true });
    const hub = createDiagnosticsHub();
    const unregHub = registerDiagnosticsHub(data, hub, document);
    hub.registerFilterScope('posts', () => ({
      scope: 'posts',
      active: true,
      paused: true,
      guardTripped: true,
      guardBurst: { hidden: 30, visible: 0, windowMs: 8000 },
      ledger: { total: 2, items: 1, aux: 1, shields: 0, buckets: { ads: 2 } },
    }));

    // Mount FS style + html flag + Dark Reader marker.
    const fsStyle = document.createElement('style');
    fsStyle.id = 'feed_sanity_ts_hide_ads';
    const drStyle = document.createElement('style');
    drStyle.className = 'darkreader';
    document.head.append(fsStyle, drStyle);
    document.documentElement.setAttribute('data-feed-sanity-filtering', '1');

    // Wait for SavedData's custom filters read.
    const { savedFilters } = await import('../core/filter-types');
    await savedFilters(data).ready;

    try {
      const report = collectDiagnosticsV2({
        base: diagnostics({
          site: 'truthsocial',
          pageType: 'home',
          bridge: {
            state: 'not-used',
            problem: null,
            readers: [],
            toggles: [],
            actions: [],
            mounts: [],
          },
        }),
        siteId: 'truthsocial',
        displayName: 'Truth Social',
        attached: true,
        siteEnabled: true,
        options,
        data,
        env,
        hub,
        doc: document,
        envInfo: { permissionState: 'required', registeredScripts: ['truthsocial-main'] },
      });

      expect(report.schemaVersion).toBe(2);
      expect(report.site.id).toBe('truthsocial');
      expect(report.site.permissionState).toBe('required');
      expect(report.env.conflictingExtensions).toContain('dark-reader');
      expect(report.health.mountedStyles).toContain('feed_sanity_ts_hide_ads');
      expect(report.health.htmlFlags).toContain('data-feed-sanity-filtering=1');
      expect(report.health.bridge.state).toBe('not-used');

      // Boolean & choice options preserved; multiline & noBackup strings redacted to metadata only.
      expect(report.config.modifiedOptions.ts_hide_ads).toBe(true);
      expect(report.config.modifiedOptions.ts_mode).toBe('strict');
      expect(report.config.modifiedOptions.ts_muted_words).toEqual({
        redactedChars: 'secret-word-one\nsecret-word-two'.length,
        lines: 2,
      });
      expect(report.config.modifiedOptions.ts_custom_css_url).toEqual({
        redactedChars: 'https://private.host/my.css'.length,
      });

      // Custom filter names & values NEVER appear anywhere in serialized Markdown or JSON!
      expect(report.config.customFilters).toEqual({
        total: 1,
        runnable: 1,
        invalid: 0,
        conditionKinds: ['text'],
        actionKinds: ['hide'],
        usesContentSignals: false,
      });
      expect(report.filters[0]?.guardTripped).toBe(true);

      const md = formatDiagnosticsMarkdownV2(report);
      const json = formatDiagnosticsJsonV2(report);
      expect(md).toContain('fs-diag-v2');
      expect(md).toContain('Runaway filter guard auto-paused: posts');
      expect(md).toContain('Conflicting styling extension detected: dark-reader');
      for (const output of [md, json]) {
        expect(output).not.toContain('secret-word');
        expect(output).not.toContain('private.host');
        expect(output).not.toContain('My private filter name');
        expect(output).not.toContain('very-private-term');
      }
    } finally {
      unregHub();
      env.dispose();
      options.dispose();
      data.dispose();
    }
  });

  it('resolves permission state and dynamic script registrations via diagnosticsEnvListener', async () => {
    const requiredInfo = await resolveDiagnosticsEnv('facebook', {
      permissions: { contains: async () => true },
      scripting: {
        getRegisteredContentScripts: async () => [
          { id: 'facebook-page-world' },
          { id: 'reddit-content' },
        ],
      },
    });
    expect(requiredInfo.permissionState).toBe('required');
    expect(requiredInfo.registeredScripts).toEqual(['facebook-page-world']);

    const optionalMissing = await resolveDiagnosticsEnv(
      'reddit',
      { permissions: { contains: async () => false } },
      'chrome',
    );
    expect(optionalMissing.permissionState).toBe('missing');

    const safariOptional = await resolveDiagnosticsEnv(
      'reddit',
      { permissions: { contains: async () => false } },
      'safari',
    );
    expect(safariOptional.permissionState).toBe('required');

    const reply = await new Promise((resolve) => {
      const listener = diagnosticsEnvListener(
        {
          permissions: { contains: async () => true },
        },
        'ext-1',
      );
      const handled = listener(getDiagnosticsEnvMessage('reddit'), { id: 'ext-1' }, (res) =>
        resolve(res),
      );
      expect(handled).toBe(true);
    });
    expect(reply).toEqual({ permissionState: 'granted' });
  });

  it('resolves DiagnosticsHub across scoped FeatureData wrappers via resolveDataOwner', async () => {
    const { registerDataOwner } = await import('../core/saved');
    const { getDiagnosticsHub } = await import('./hub');
    const data = new SavedData(inMemoryStore(), 'test/owner');
    const hub = createDiagnosticsHub();
    const unreg = registerDiagnosticsHub(data, hub);
    const scopedWrapper = {
      value: data.value.bind(data),
    };
    registerDataOwner(scopedWrapper, data);
    try {
      expect(getDiagnosticsHub(scopedWrapper)).toBe(hub);
    } finally {
      unreg();
      data.dispose();
    }
  });

  it('validates networkTap payloads, scrubs networkTap + recentEvents pfbid/URLs, and redacts custom theme IDs', async () => {
    const { parseNetworkTapDiagnostics } = await import('../engines/network-tap');
    const { THEME_DATA_KEY } = await import('../core/theming');

    expect(parseNetworkTapDiagnostics({ active: true })).toBeUndefined();
    const parsed = parseNetworkTapDiagnostics({
      active: true,
      totalMatched: 4,
      totalTransformed: 2,
      totalErrors: 1,
      rules: [{ id: 'rule-https://evil.example/u', matched: 4, transformed: 2, errors: 1 }],
      lastError: {
        ruleId: 'rule-123456789',
        phase: 'transform',
        message: 'failed on facebook.com/jane.doe/posts/pfbid02AbCdEfGhIj',
      },
    });
    expect(parsed?.totalErrors).toBe(1);

    const store = inMemoryStore({
      [`test/sec/${THEME_DATA_KEY}`]: {
        version: 1,
        id: 'jane-doe-personal-theme',
        name: 'Jane Doe Personal Theme',
        palette: {
          colorScheme: 'dark',
          background: '#111111',
          surface: '#1c1c1c',
          surfaceAlt: '#262626',
          text: '#ffffff',
          accent: '#3b82f6',
        },
      },
    });
    const data = new SavedData(store, 'test/sec');
    await data.value(THEME_DATA_KEY, (v) => v).ready;

    const hub = createDiagnosticsHub();
    const unregHub = registerDiagnosticsHub(data, hub, document);
    hub.registerNetworkTap(() => parsed ?? null);
    recordDiagnosticEvent('error', 'fb', 'failed at facebook.com/jane.doe/posts/pfbid02XyZaBcDeFg');

    try {
      const report = collectDiagnosticsV2({
        base: diagnostics({ site: 'facebook', pageType: 'newsfeed' }),
        siteId: 'facebook',
        displayName: 'Facebook',
        attached: true,
        siteEnabled: true,
        data,
        hub,
        scrubMessage: scrubFacebookPii,
        theme: {
          apply: () => undefined,
          preview: () => undefined,
          clearPreview: () => undefined,
          current: () => null,
          dispose: () => undefined,
          diagnostics: (opts) => ({
            mode: opts?.mode ?? 'custom',
            themeId: opts?.themeId ?? null,
            palette: null,
            hostScheme: { detected: 'dark', confirmed: true, source: 'fallback' },
            effectsMode: 'full',
            backdrop: {
              key: null,
              surfaceFinish: null,
              connected: false,
              renderer: 'none',
              glslErrorCount: 0,
              lastGlslError: null,
            },
            cssom: {
              readableSheets: 0,
              crossOriginSkippedSheets: 0,
              adaptiveRulesGenerated: 0,
              ruleCapHit: false,
            },
            healer: {
              active: false,
              deferred: false,
              healedElements: 0,
              pendingQueue: 0,
              dynamicRings: 0,
            },
            customCssBytes: 0,
            hasExternalCssUrl: false,
          }),
        },
      });

      expect(report.theming?.themeId).toBe('custom');
      expect(report.networkTap?.rules[0]?.id).toBe('<address>');
      expect(report.networkTap?.lastError?.ruleId).toBe('rule-<number>');
      const serialized = formatDiagnosticsJsonV2(report);
      expect(serialized).not.toContain('jane-doe-personal-theme');
      expect(serialized).not.toContain('jane.doe');
      expect(serialized).not.toContain('pfbid02');
      expect(serialized).not.toContain('evil.example');
    } finally {
      unregHub();
      data.dispose();
    }
  });

  it('captures boot timing, network-tap observed stats, and compacts oversized Markdown reports for GitHub', () => {
    const hub = createDiagnosticsHub();
    hub.setBootInfo({
      initialReadyState: 'loading',
      featuresStartedMs: 42,
      earlyThemeCacheHit: true,
    });
    const parsedTap = parseNetworkTapDiagnostics({
      active: true,
      totalMatched: 6,
      totalTransformed: 0,
      totalObserved: 14,
      totalErrors: 0,
      rules: [
        {
          id: 'ig-feed-metadata',
          kind: 'observe',
          matched: 6,
          transformed: 0,
          observed: 14,
          errors: 0,
        },
      ],
    });
    expect(parsedTap?.totalObserved).toBe(14);
    expect(parsedTap?.rules[0]?.kind).toBe('observe');
    expect(parsedTap?.rules[0]?.observed).toBe(14);

    hub.registerNetworkTap(() => parsedTap ?? null);
    const report = collectDiagnosticsV2({
      base: diagnostics({ site: 'instagram', pageType: 'home' }),
      siteId: 'instagram',
      displayName: 'Instagram',
      attached: true,
      siteEnabled: true,
      hub,
    });
    expect(report.health.boot).toEqual({
      initialReadyState: 'loading',
      featuresStartedMs: 42,
      earlyThemeCacheHit: true,
    });
    const md = formatDiagnosticsMarkdownV2(report);
    expect(md).toContain(
      '**Network tap:** active · matched 6, transformed 0, observed 14, errors 0',
    );
    expect(parseDiagnosticsBundle(md)?.health.boot?.earlyThemeCacheHit).toBe(true);

    // Level-1 compaction trims recentEvents to 20 while preserving all locators.
    const level1Report = {
      ...report,
      recentEvents: Array.from({ length: 45 }, (_, i) => ({
        offsetSec: -i,
        kind: 'error' as const,
        scope: 'feed',
        message: `${'x'.repeat(1200)}-${i}`,
      })),
    };
    const level1Md = formatDiagnosticsMarkdownV2(level1Report);
    expect(level1Md.length).toBeLessThan(GITHUB_MARKDOWN_SOFT_BUDGET);
    expect(parseDiagnosticsBundle(level1Md)?.recentEvents).toHaveLength(20);

    // Level-2 compaction drops zero-lookup unused locators and trims recentEvents to 10 when level-1 is still > budget.
    const hugeReport = {
      ...level1Report,
      locators: [
        ...Array.from({ length: 45 }, (_, i) => ({
          name: `unused-${i}`,
          mode: 'any' as const,
          optional: true,
          overridden: false,
          neverFound: false,
          lookups: 0,
          found: 0,
          strategies: [
            {
              selector: `.unused-${i}-${'a'.repeat(900)}`,
              seen: '2026-01',
              state: 'ready' as const,
              lookups: 0,
              found: 0,
              errors: 0,
              lastFoundAgoSec: null,
            },
          ],
        })),
        {
          name: 'used-post',
          mode: 'any' as const,
          optional: false,
          overridden: false,
          neverFound: false,
          lookups: 12,
          found: 12,
          strategies: [],
        },
      ],
    };
    const compactedMd = formatDiagnosticsMarkdownV2(hugeReport);
    expect(compactedMd.length).toBeLessThan(GITHUB_MARKDOWN_SOFT_BUDGET);
    const reparsed = parseDiagnosticsBundle(compactedMd);
    expect(reparsed).not.toBeNull();
    expect(reparsed!.recentEvents).toHaveLength(10);
    expect(reparsed!.locators.map((l) => l.name)).toEqual(['used-post']);
  });
});
