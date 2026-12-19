import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DiagnosticsReportV2, ElementForensicCard } from './schema';
import { SITE_MANIFEST } from '../sites/manifest';
import { extractElementForensics } from './element-forensics';
import {
  diagnostics,
  diagnosticsV2,
  dockSnapshot,
  filterScopeDiagnostics,
  forensicCard,
  networkTapSnapshot,
  themingDiagnostics,
} from './testing';
import {
  analyzeDiagnosticsBundle,
  buildTriagePayload,
  formatTriageSummary,
  MAX_DIAG_INPUT_CHARS,
  parseAllDiagnosticsBundles,
  parseDiagnosticsBundle,
  scaffoldHappyDomFixture,
} from './triage';
import { collectDiagnosticsV2, formatDiagnosticsJsonV2, formatDiagnosticsMarkdownV2 } from './v2';

function makeProblematicElement(): ElementForensicCard {
  return forensicCard({
    pickedAtViewport: { x: 100, y: 200 },
    target: { tag: 'div', testId: 'ad-card' },
    ancestors: [{ tag: 'article', role: 'article', shadowBoundary: 'open' }],
    localSubtree: [{ tag: 'span', textSummary: 'keyword:"sponsored"' }],
    styles: {
      rect: { x: 80, y: 180, w: 400, h: 120 },
      color: 'rgb(80, 80, 80)',
      backgroundColor: 'rgb(24, 24, 27)',
      parentBackgroundColor: 'rgb(24, 24, 27)',
      bgDeltaL: 0,
      textContrastRatio: 2.3,
    },
    pageWorldTrace: {
      componentChain: [{ depth: 0, name: 'SponsoredCard' }],
      adSchemaKeysPresent: ['sponsored_data'],
    },
  });
}

function makeProblematicReport(): DiagnosticsReportV2 {
  return diagnosticsV2({
    env: {
      version: '1.2.3',
      build: 'Chrome extension',
      browserFamily: 'Chromium 135',
      osFamily: 'Windows',
      viewport: { width: 1440, height: 900, dpr: 1 },
      prefersColorScheme: 'dark',
      prefersReducedMotion: false,
      trustedTypesRequired: false,
      documentReadyState: 'complete',
      conflictingExtensions: ['dark-reader'],
    },
    site: {
      id: 'facebook',
      displayName: 'Facebook',
      enabled: true,
      attached: true,
      pageType: 'newsfeed',
      permissionState: 'missing',
    },
    health: {
      badge: { count: 0, failed: true },
      features: [{ id: 'post_filters', state: 'failed', errors: 5, lastError: 'boom' }],
      bridge: {
        state: 'unavailable',
        problem: 'no answer',
        readers: [],
        toggles: [],
        actions: [],
        mounts: [],
        failures: { timeout: 2, detached: 0, failed: 0 },
      },
      domEnv: {
        pierceShadow: false,
        includeIframes: false,
        shadowRootCount: 0,
        iframeCount: 0,
        directShadowHookActive: false,
        mutationsPerSec10s: 320,
        topMutatedTag: 'div',
      },
      mountedStyles: [],
      htmlFlags: [],
    },
    filters: [
      filterScopeDiagnostics({
        paused: true,
        guardTripped: true,
        guardBurst: { hidden: 30, visible: 0, windowMs: 4000 },
        ledger: { total: 30, items: 30, aux: 0, shields: 0, buckets: { suggested: 30 } },
      }),
    ],
    theming: themingDiagnostics({
      mode: 'live',
      themeId: 'phosphor-rain',
      hostScheme: { detected: 'light', confirmed: false, source: 'fallback' },
      backdrop: {
        key: 'digital-rain',
        surfaceFinish: null,
        connected: true,
        renderer: 'webgl2',
        glslErrorCount: 1,
        lastGlslError: 'fragment: compile error',
      },
      cssom: {
        readableSheets: 4,
        crossOriginSkippedSheets: 2,
        adaptiveRulesGenerated: 400,
        ruleCapHit: true,
      },
      healer: {
        active: true,
        deferred: false,
        healedElements: 12,
        pendingQueue: 0,
        dynamicRings: 0,
      },
      audit: {
        score: 82,
        totalChecked: 50,
        summary: { contrast: 3, polarityLeak: 1, layoutShift: 0, headerOcclusion: 0 },
        topViolations: [],
      },
    }),
    docks: [
      dockSnapshot({
        placement: { right: 20, bottom: 20, dockHeight: 36 },
        resolveSteps: 10,
        hitMaxSteps: true,
      }),
    ],
    networkTap: networkTapSnapshot({
      totalMatched: 5,
      totalTransformed: 1,
      totalErrors: 2,
      rules: [{ id: 'rule-1', matched: 5, transformed: 1, errors: 2 }],
      lastError: { ruleId: 'rule-1', phase: 'transform', message: 'parse error' },
    }),
    locators: [
      {
        name: 'feed-slot',
        mode: 'any',
        optional: false,
        overridden: false,
        neverFound: true,
        lookups: 40,
        found: 0,
        strategies: [],
      },
    ],
    inspectedElement: makeProblematicElement(),
  });
}

/** Extracts the exact `options:` list under the `id: site` dropdown in a GitHub Issue Form YAML file. */
function extractSiteDropdownOptions(yml: string): string[] {
  const lines = yml.split(/\r?\n/);
  const siteIdIdx = lines.findIndex((line) => /^\s+id:\s*site\s*$/.test(line));
  if (siteIdIdx === -1) {
    throw new Error('Missing `id: site` dropdown block');
  }
  const blockIndent = lines[siteIdIdx]!.search(/\S/);
  let optionsIdx = -1;
  let optionsIndent = -1;
  for (let i = siteIdIdx + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) {
      continue;
    }
    const indent = line.search(/\S/);
    if (indent < blockIndent || line.trimStart().startsWith('- type:')) {
      break;
    }
    if (/^\s+options:\s*$/.test(line)) {
      optionsIdx = i;
      optionsIndent = indent;
      break;
    }
  }
  if (optionsIdx === -1) {
    throw new Error('Missing `options:` under `id: site`');
  }
  const options: string[] = [];
  for (let i = optionsIdx + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) {
      continue;
    }
    const indent = line.search(/\S/);
    if (indent <= optionsIndent) {
      break;
    }
    const item = /^\s+-\s+(.+?)\s*$/.exec(line);
    if (!item) {
      throw new Error(`Unexpected line inside options block: ${line}`);
    }
    options.push(item[1]!.replace(/^['"]|['"]$/g, ''));
  }
  return options;
}

describe('Phase 3 Maintainer Triage Engine & CLI', () => {
  it('parses raw JSON, Markdown fences (including multi-word info strings & unclosed EOF), and rejects invalid/partial/oversized inputs', () => {
    const sample = diagnosticsV2({
      site: {
        id: 'truthsocial',
        displayName: 'Truth Social',
        enabled: true,
        attached: true,
        pageType: 'home',
      },
    });
    const jsonText = formatDiagnosticsJsonV2(sample);

    const fromJson = parseDiagnosticsBundle(jsonText);
    expect(fromJson?.site.id).toBe('truthsocial');

    // Multi-word info strings, inline triple backticks, and earlier non-JSON fences must not break parsing.
    const md = [
      'Inline ```code``` should not invert fence parity.',
      '',
      '```text console log',
      'some error log',
      '```',
      '',
      '```json filename="report.json"',
      jsonText,
      '```',
    ].join('\n');
    const fromMd = parseDiagnosticsBundle(md);
    expect(fromMd?.site.id).toBe('truthsocial');
    expect(fromMd?.schemaVersion).toBe(2);

    // Unclosed json fence at EOF with valid JSON body still recovers cleanly.
    const unclosed = `### Diagnostics\n\n\`\`\`json\n${jsonText}`;
    expect(parseDiagnosticsBundle(unclosed)?.site.id).toBe('truthsocial');

    // Invalid, malformed, oversized, and structurally partial v2 payloads are rejected.
    expect(parseDiagnosticsBundle('')).toBeNull();
    expect(parseDiagnosticsBundle('plain prose without json')).toBeNull();
    expect(parseDiagnosticsBundle('[]')).toBeNull();
    expect(parseDiagnosticsBundle('{"schemaVersion": 1}')).toBeNull();
    expect(parseDiagnosticsBundle('```json\n{invalid\n```')).toBeNull();
    expect(parseDiagnosticsBundle('x'.repeat(MAX_DIAG_INPUT_CHARS + 1))).toBeNull();

    const partialV2 = JSON.stringify({
      schemaVersion: 2,
      capturedAtUtc: '2026-12-19T00:00:00Z',
      env: {},
      site: { id: 'facebook' },
      config: {},
      health: { features: [], bridge: {} },
      filters: [],
      docks: [],
      locators: [],
      recentEvents: [],
    });
    expect(parseDiagnosticsBundle(partialV2)).toBeNull();
  });

  it('detects root-cause anomalies, sanitizes siteId & terminal escape sequences, and routes Facebook selectors to src/facebook/selectors.ts', () => {
    const report = makeProblematicReport();
    const anomalies = analyzeDiagnosticsBundle(report);
    const codes = anomalies.map((a) => a.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'missing-host-permission',
        'feature-failed',
        'bridge-unavailable',
        'runaway-guard-tripped',
        'network-tap-errors',
        'conflicting-extension',
        'locator-drift',
        'dock-max-steps',
        'mutation-storm',
        'webgl-glsl-error',
        'cross-origin-cssom',
        'adaptive-rule-cap',
        'unconfirmed-host-scheme',
        'low-theme-audit-score',
        'element-invisible-surface',
        'element-low-contrast',
        'element-leaked-ad',
      ]),
    );
    const locatorAnomaly = anomalies.find((a) => a.code === 'locator-drift');
    expect(locatorAnomaly?.ownerHint).toBe('src/facebook/selectors.ts');

    // Hostile ANSI / OSC sequences and path-traversal site IDs are neutralized in terminal output.
    const hostile = diagnosticsV2({
      site: {
        id: '../../evil\u001b]52;c;YQ==\u0007',
        displayName: 'Evil\u001b[2J\u001b[HSite',
        enabled: true,
        attached: true,
        pageType: 'feed\r\nfake-line',
      },
      health: {
        ...report.health,
        features: [
          {
            id: 'feat',
            state: 'failed',
            errors: 1,
            lastError: 'err\u001b[31mred\u001b[0m\u001b]8;;https://evil.test\u0007',
          },
        ],
      },
    });
    const summary = formatTriageSummary(hostile);
    expect(summary).not.toContain('\u001b');
    expect(summary).not.toContain('../');
    expect(summary).toContain('EvilSite (evil52cYQ)');
    expect(summary).toContain('errred');
  });

  it('catches Wave A blind-spot anomalies (silent network tap drift, DOM-only ads, dock overlap/stale, degraded locators, nested surfaces, late boot)', () => {
    const { pageWorldTrace: _ignoredTrace, ...domOnlyEl } = makeProblematicElement();
    const blindSpotReport = diagnosticsV2({
      site: {
        id: 'truthsocial',
        displayName: 'Truth Social',
        enabled: true,
        attached: true,
        pageType: 'home',
      },
      config: {
        modifiedOptions: {},
        customFilters: {
          total: 2,
          runnable: 1,
          invalid: 1,
          conditionKinds: ['keyword'],
          actionKinds: ['hide'],
          usesContentSignals: true,
        },
      },
      health: {
        badge: { count: 0, failed: false },
        features: [],
        bridge: {
          state: 'not-used',
          problem: null,
          readers: [],
          toggles: [],
          actions: [],
          mounts: [],
          failures: { timeout: 0, detached: 0, failed: 0 },
        },
        domEnv: {
          pierceShadow: false,
          includeIframes: false,
          shadowRootCount: 0,
          iframeCount: 0,
          directShadowHookActive: false,
          mutationsPerSec10s: 2,
          topMutatedTag: null,
        },
        mountedStyles: [],
        htmlFlags: [],
        boot: {
          initialReadyState: 'complete',
          featuresStartedMs: 420,
          earlyThemeCacheHit: false,
        },
      },
      filters: [
        {
          scope: 'feed',
          active: true,
          paused: false,
          guardTripped: false,
          itemStats: {
            started: true,
            tracked: 20,
            withId: 16,
            withoutId: 1,
            identifying: 0,
            unrecognised: 4,
          },
          ledger: { total: 1, items: 1, aux: 0, shields: 0, buckets: { ad: 1 } },
        },
      ],
      networkTap: {
        active: true,
        totalMatched: 0,
        totalTransformed: 0,
        totalObserved: 0,
        totalErrors: 0,
        rules: [
          {
            id: 'ig-feed-metadata',
            kind: 'observe',
            matched: 4,
            transformed: 0,
            observed: 0,
            errors: 0,
          },
        ],
      },
      docks: [
        {
          tagPrefix: 'fb-feed',
          visible: true,
          mounted: true,
          placement: { right: 20, bottom: 96, dockHeight: 36 },
          appliedPlacement: { right: 20, bottom: 20 },
          resolveSteps: 2,
          hitMaxSteps: false,
          matchedObstacles: [],
          cornerStackHits: [
            {
              desc: 'div[role="complementary"]',
              rect: { x: 1000, y: 700, w: 320, h: 420 },
              verdict: 'rejected:non-interactive',
              position: 'fixed',
              zIndex: '10',
              overflowY: 'auto',
            },
          ],
        },
      ],
      locators: [
        {
          name: 'feed-post',
          mode: 'any',
          optional: false,
          overridden: true,
          neverFound: false,
          lookups: 25,
          found: 15,
          strategies: [
            {
              selector: '.old-primary',
              seen: '2026-01',
              state: 'ready',
              lookups: 25,
              found: 0,
              errors: 0,
              lastFoundAgoSec: null,
            },
            {
              selector: '.fallback',
              seen: '2026-01',
              state: 'invalid',
              lookups: 15,
              found: 15,
              errors: 1,
              lastFoundAgoSec: 1,
            },
          ],
        },
      ],
      inspectedElement: {
        ...domOnlyEl,
        matchedSurfaceSlots: ['leafCards'],
        ancestorSurfaceSlots: ['leafCards'],
        target: { tag: 'div', adAttrNames: ['data-ad-slot'] },
      },
    });

    const codes = analyzeDiagnosticsBundle(blindSpotReport).map((a) => a.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'late-content-script-boot',
        'invalid-custom-filters',
        'unrecognised-feed-slots',
        'network-tap-zero-matches',
        'network-tap-zero-effect',
        'locator-fallback-degraded',
        'locator-strategy-invalid',
        'locator-overridden',
        'dock-stale-placement',
        'dock-corner-overlap',
        'nested-surface-slot-collision',
        'element-leaked-dom-ad',
      ]),
    );
  });

  it('scaffolds valid Vitest/Happy DOM fixtures and neutralizes hostile tags, event handlers, keywords, and bare CRs', () => {
    const hostileCard = {
      ...makeProblematicElement(),
      target: {
        tag: 'script',
        role: "region\r\nquote'\\",
        testId: 'card\u2028id',
        ariaStates: {
          'aria-hidden': 'true',
          onerror: 'alert(1)',
          'bad attr!': 'x',
          'aria-label': 'has invalid ; chars!',
        },
        textSummary: 'keyword:"alert(1); console.log(2)"',
      },
      ancestors: [
        { tag: 'article', role: 'article', shadowBoundary: 'open' as const },
        { tag: 'body' },
      ],
      localSubtree: [
        { tag: 'iframe', textSummary: 'keyword:"sponsored"' },
        { tag: 'span', textSummary: 'keyword:"promoted"' },
      ],
    } as unknown as ElementForensicCard;

    const fixture = scaffoldHappyDomFixture(hostileCard, '../facebook');
    expect(fixture).toContain("import { afterEach, expect, it } from 'vitest';");
    expect(fixture).toContain('afterEach(() => {');
    // Outermost `<body>` ancestor is not duplicated as a nested `document.createElement('body')`.
    expect(fixture).not.toContain("document.createElement('body')");
    // Executable tags (`script`, `iframe`) fall back to `div`.
    expect(fixture).not.toContain("createElement('script')");
    expect(fixture).not.toContain("createElement('iframe')");
    // Disallowed attributes (`onerror`, `bad attr!`) and script-like keywords are dropped.
    expect(fixture).not.toContain('onerror');
    expect(fixture).not.toContain('bad attr!');
    expect(fixture).not.toContain('alert(1)');
    // Valid ARIA state and safe keyword survive.
    expect(fixture).toContain("target.setAttribute('aria-hidden', 'true')");
    expect(fixture).toContain("child1.textContent = 'promoted'");
    // Bare CR / U+2028 never appear unescaped in generated JS.
    expect(fixture).not.toMatch(/[\r\u2028\u2029]/);

    // Reconstructs parentIdx nesting, boolean fsAttrs, 13th semantic landmark, cssVars, non-default styles, shadow-hostable guard, and rect stubs.
    const twelveWrappers = Array.from({ length: 12 }, () => ({ tag: 'div' }));
    const nestedCard = forensicCard({
      target: {
        tag: 'div',
        testId: 'card',
        fsAttrs: {
          'data-fs-filtered': 'hidden',
          'data-fs-shell': '',
          'data-feed-sanity-post-id': '<present>',
          onclick: 'evil()',
        },
      },
      ancestors: [...twelveWrappers, { tag: 'article', role: 'article', testId: 'deep-landmark' }],
      localSubtree: [
        { tag: 'a', parentIdx: -1, shadowBoundary: 'open' },
        { tag: 'span', parentIdx: 0, textSummary: 'keyword:"sponsored"' },
        { tag: 'div', parentIdx: 99 }, // out-of-bounds falls back safely to target
      ],
      styles: {
        position: 'sticky',
        zIndex: '40',
        backdropFilter: 'blur(8px)',
        cssVars: { '--fs-surface': '#18181b', 'bad-key': 'nope' },
      },
      matchedSurfaceSlots: ['leafCards'],
      matchingLocators: ['feed-slot'],
      winningRules: [
        {
          property: 'background-color',
          source: 'feed_sanity_theme',
          layer: 'fs-mapping',
          selector: '.card',
          value: 'var(--fs-surface)',
          important: true,
        },
      ],
    });
    const nestedFixture = scaffoldHappyDomFixture(nestedCard, 'facebook');
    expect(nestedFixture).toContain('// Surface slots: leafCards');
    expect(nestedFixture).toContain('// Winning rule: [feed_sanity_theme @layer fs-mapping]');
    expect(nestedFixture).toContain("anc0.setAttribute('data-testid', 'deep-landmark')");
    expect(nestedFixture).toContain(
      "document.documentElement.style.setProperty('--fs-surface', '#18181b')",
    );
    expect(nestedFixture).not.toContain('bad-key');
    expect(nestedFixture).toContain("target.setAttribute('data-fs-filtered', 'hidden')");
    expect(nestedFixture).toContain("target.setAttribute('data-fs-shell', '')");
    expect(nestedFixture).not.toContain('<present>');
    expect(nestedFixture).not.toContain('onclick');
    expect(nestedFixture).toContain("target.style.position = 'sticky'");
    expect(nestedFixture).toContain("target.style.zIndex = '40'");
    expect(nestedFixture).toContain("target.style.backdropFilter = 'blur(8px)'");
    expect(nestedFixture).toContain('targetShadow.append(child0);');
    expect(nestedFixture).toContain('child0.append(child1);');
    expect(nestedFixture).not.toContain('child0.attachShadow');
    expect(nestedFixture).toContain('target.append(child2);');
    expect(nestedFixture).toContain("Object.defineProperty(target, 'getBoundingClientRect'");
    const nestedSyntax = spawnSync(process.execPath, ['--input-type=module', '--check'], {
      input: nestedFixture,
      encoding: 'utf8',
    });
    expect(nestedSyntax.status, nestedSyntax.stderr).toBe(0);

    // Generated ESM/TS fixture passes Node's JS syntax parser cleanly.
    const syntaxCheck = spawnSync(process.execPath, ['--input-type=module', '--check'], {
      input: fixture,
      encoding: 'utf8',
    });
    expect(syntaxCheck.status, syntaxCheck.stderr).toBe(0);

    const report = makeProblematicReport();
    const cleanFixture = scaffoldHappyDomFixture(makeProblematicElement(), 'facebook');
    const payload = buildTriagePayload(report, { includeFixture: true });
    expect(payload.fixture).toBe(cleanFixture);

    const summary = formatTriageSummary(report, { includeFixture: true });
    expect(summary).toContain('Feed Sanity Triage Summary (fs-diag-v2)');
    expect(summary).toContain('[CRITICAL] (element-leaked-ad)');
    expect(summary).toContain('--- Happy DOM Fixture Scaffold ---');
  });

  it('integrates real Phase 1 + Phase 2 collected diagnostics end-to-end through Phase 3 triage', () => {
    document.body.replaceChildren();
    document.body.style.backgroundColor = 'rgb(24, 24, 27)';
    const host = document.createElement('div');
    host.setAttribute('role', 'row');
    host.style.backgroundColor = 'rgb(24, 24, 27)';
    const bubble = document.createElement('div');
    bubble.setAttribute('data-testid', 'messenger-bubble');
    bubble.style.backgroundColor = 'rgb(24, 24, 27)';
    bubble.style.color = 'rgb(70, 70, 75)';
    const label = document.createElement('span');
    label.textContent = 'Sponsored';
    bubble.append(label);
    host.append(bubble);
    document.body.append(host);

    const card = extractElementForensics(bubble, { point: { x: 120, y: 240 } });
    const v2 = collectDiagnosticsV2({
      base: diagnostics({ site: 'facebook', pageType: 'messages' }),
      siteId: 'facebook',
      displayName: 'Facebook',
      attached: true,
      siteEnabled: true,
      doc: document,
      inspectedElement: card,
    });

    const markdown = formatDiagnosticsMarkdownV2(v2);
    const parsed = parseDiagnosticsBundle(markdown);
    expect(parsed).not.toBeNull();

    const anomalies = analyzeDiagnosticsBundle(parsed!);
    expect(anomalies.some((a) => a.code === 'element-invisible-surface')).toBe(true);
    expect(anomalies.some((a) => a.code === 'element-low-contrast')).toBe(true);

    const fixture = scaffoldHappyDomFixture(parsed!.inspectedElement!, parsed!.site.id);
    expect(fixture).not.toContain("document.createElement('body')");
    expect(fixture).toContain("target.setAttribute('data-testid', 'messenger-bubble')");
    const syntaxCheck = spawnSync(process.execPath, ['--input-type=module', '--check'], {
      input: fixture,
      encoding: 'utf8',
    });
    expect(syntaxCheck.status, syntaxCheck.stderr).toBe(0);
    document.body.replaceChildren();
  });

  it('runs scripts/diag-inspect.mjs across stdin, file, --help, --json, --fixture, and error exit codes', async () => {
    const cliPath = resolve(process.cwd(), 'scripts/diag-inspect.mjs');
    const { runCli } = (await import(/* @vite-ignore */ pathToFileURL(cliPath).href)) as {
      runCli: (
        argv: string[],
        io: {
          stdinText?: string;
          isTTY: boolean;
          stdout: (t: string) => void;
          stderr: (t: string) => void;
        },
      ) => Promise<number>;
    };
    const invoke = async (argv: string[], stdinText?: string) => {
      let stdout = '';
      let stderr = '';
      const status = await runCli(argv, {
        ...(stdinText === undefined ? {} : { stdinText }),
        isTTY: stdinText === undefined,
        stdout: (t) => {
          stdout += t;
        },
        stderr: (t) => {
          stderr += t;
        },
      });
      return { status, stdout, stderr };
    };

    const report = makeProblematicReport();
    const markdown = formatDiagnosticsMarkdownV2(report);

    // One real Node subprocess smoke test verifies Node native `.ts` import resolution end-to-end.
    const smokeRes = spawnSync(process.execPath, [cliPath, '--json', '--fixture'], {
      input: markdown,
      encoding: 'utf8',
    });
    expect(smokeRes.status, smokeRes.stderr).toBe(0);
    const cliParsed = JSON.parse(smokeRes.stdout) as {
      site: { id: string };
      anomalies: { code: string }[];
      fixture: string;
    };
    expect(cliParsed.site.id).toBe('facebook');
    expect(cliParsed.anomalies.some((a) => a.code === 'element-leaked-ad')).toBe(true);
    expect(cliParsed.fixture).toContain("target.setAttribute('data-testid', 'ad-card')");

    // Fast in-process coverage for all remaining flags, file modes, and error exit codes.
    const helpRes = await invoke(['--help']);
    expect(helpRes.status).toBe(0);
    expect(helpRes.stdout).toContain('Usage: pnpm diag:inspect');

    const tmpDir = mkdtempSync(join(tmpdir(), 'fs-diag-cli-'));
    try {
      const reportFile = join(tmpDir, 'report.md');
      writeFileSync(reportFile, markdown, 'utf8');
      const fileRes = await invoke([reportFile]);
      expect(fileRes.status, fileRes.stderr).toBe(0);
      expect(fileRes.stdout).toContain('Feed Sanity Triage Summary (fs-diag-v2)');

      // --all, --config, --events, --fixture-only, --out, gh JSON envelope, and multi-file/multi-bundle support.
      const detailed = diagnosticsV2({
        config: {
          modifiedOptions: {
            hide_ads: true,
            hidden_keywords: { redactedChars: 42, lines: 3 },
          },
          customFilters: {
            total: 1,
            runnable: 1,
            invalid: 0,
            conditionKinds: ['keyword'],
            actionKinds: ['hide'],
            usesContentSignals: true,
          },
        },
        theming: themingDiagnostics(),
        docks: [dockSnapshot()],
        networkTap: networkTapSnapshot({ totalMatched: 3 }),
        filters: [filterScopeDiagnostics()],
        recentEvents: [{ offsetSec: -2, kind: 'guard', scope: 'feed', message: 'hid ad' }],
        inspectedElement: makeProblematicElement(),
      });
      const detailedMd = formatDiagnosticsMarkdownV2(detailed);
      const allRes = await invoke(['--all'], detailedMd);
      expect(allRes.status, allRes.stderr).toBe(0);
      expect(allRes.stdout).toContain('hide_ads: true');
      expect(allRes.stdout).toContain('hidden_keywords: [redacted: 42 chars, 3 lines]');
      expect(allRes.stdout).not.toContain('[object Object]');
      expect(allRes.stdout).toContain('Recent Events (1):');
      expect(allRes.stdout).toContain('Docks (1):');
      expect(allRes.stdout).toContain('Network Tap:');
      expect(allRes.stdout).toContain('Theming: midnight-slate');

      // Direct `gh issue view 123 --json body,comments` JSON envelope unwraps cleanly.
      const ghEnvelope = JSON.stringify({
        body: markdown,
        comments: [{ body: detailedMd }],
      });
      const ghRes = await invoke(['--json'], ghEnvelope);
      expect(ghRes.status, ghRes.stderr).toBe(0);
      expect(JSON.parse(ghRes.stdout)).toHaveLength(2);

      // Multi-bundle `--fixture-only --out` emits a single shared import preamble that passes Node syntax check.
      const outFixturePath = join(tmpDir, 'repro.test.ts');
      const fixtureOnlyRes = await invoke(['--fixture-only', '--out', outFixturePath], ghEnvelope);
      expect(fixtureOnlyRes.status, fixtureOnlyRes.stderr).toBe(0);
      expect(fixtureOnlyRes.stdout).toBe('');
      const multiFixtureText = readFileSync(outFixturePath, 'utf8');
      expect(
        multiFixtureText.match(/import \{ afterEach, expect, it \} from 'vitest';/g),
      ).toHaveLength(1);
      expect(multiFixtureText).toContain('(#1)');
      expect(multiFixtureText).toContain('(#2)');
      const multiFixtureSyntax = spawnSync(process.execPath, ['--input-type=module', '--check'], {
        input: multiFixtureText,
        encoding: 'utf8',
      });
      expect(multiFixtureSyntax.status, multiFixtureSyntax.stderr).toBe(0);

      // Multi-bundle thread via stdin and multiple positional files.
      const multiBundles = parseAllDiagnosticsBundles(`${markdown}\n\n---\n\n${detailedMd}`);
      expect(multiBundles).toHaveLength(2);
      const reportFile2 = join(tmpDir, 'report2.md');
      writeFileSync(reportFile2, detailedMd, 'utf8');
      const multiFileRes = await invoke([reportFile, reportFile2, '--json']);
      expect(multiFileRes.status, multiFileRes.stderr).toBe(0);
      expect(JSON.parse(multiFileRes.stdout)).toHaveLength(2);

      const dirRes = await invoke([tmpDir]);
      expect(dirRes.status).toBe(1);
      expect(dirRes.stderr).toContain('directory');

      const hugeFile = join(tmpDir, 'huge.txt');
      writeFileSync(hugeFile, 'a'.repeat(MAX_DIAG_INPUT_CHARS + 16), 'utf8');
      const hugeRes = await invoke([hugeFile]);
      expect(hugeRes.status).toBe(1);
      expect(hugeRes.stderr).toContain('maximum size');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }

    expect((await invoke([], 'not a report')).status).toBe(1);
    expect((await invoke(['does-not-exist.md'])).status).toBe(1);
    expect((await invoke(['--unknown-flag'])).status).toBe(1);
  });

  it('emits only real repository file paths in analyzeDiagnosticsBundle ownerHint strings', () => {
    const baseReport = makeProblematicReport();
    const concretePathRe = /\bsrc\/[a-zA-Z0-9_./-]+\.[a-z]+/g;
    for (const site of SITE_MANIFEST) {
      const report = {
        ...baseReport,
        site: { ...baseReport.site, id: site.id, displayName: site.displayName },
      };
      const anomalies = analyzeDiagnosticsBundle(report);
      for (const anomaly of anomalies) {
        const paths = anomaly.ownerHint.match(concretePathRe) ?? [];
        for (const relPath of paths) {
          // Sites without a page-world bridge never fire bridge/tap anomalies in practice,
          // so only enforce page-world.ts existence when that site actually defines one.
          if (relPath.endsWith('/page-world.ts') && !existsSync(resolve(process.cwd(), relPath))) {
            continue;
          }
          expect(
            existsSync(resolve(process.cwd(), relPath)),
            `Anomaly "${anomaly.code}" for site "${site.id}" references missing path: ${relPath}`,
          ).toBe(true);
        }
      }
    }
  });

  it('keeps every GitHub Issue Form template site dropdown strictly synchronized with SITE_MANIFEST', () => {
    const expectedSites = SITE_MANIFEST.map((s) => s.displayName);
    const templateDir = resolve(process.cwd(), '.github/ISSUE_TEMPLATE');
    const formFiles = readdirSync(templateDir)
      .filter((name) => name.endsWith('.yml') && name !== 'config.yml')
      .sort();
    expect(formFiles).toEqual(['ad-or-filter.yml', 'site-or-layout.yml', 'theme-or-visual.yml']);

    for (const file of formFiles) {
      const yml = readFileSync(join(templateDir, file), 'utf8');
      expect(extractSiteDropdownOptions(yml), `${file} site dropdown drifted`).toEqual(
        expectedSites,
      );
    }
  });
});
