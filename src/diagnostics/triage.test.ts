import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DiagnosticsReportV2, ElementForensicCard } from './schema';
import { SITE_MANIFEST } from '../sites/manifest';
import { extractElementForensics } from './element-forensics';
import { diagnostics, diagnosticsV2 } from './testing';
import {
  analyzeDiagnosticsBundle,
  buildTriagePayload,
  formatTriageSummary,
  MAX_DIAG_INPUT_CHARS,
  parseDiagnosticsBundle,
  scaffoldHappyDomFixture,
} from './triage';
import { collectDiagnosticsV2, formatDiagnosticsJsonV2, formatDiagnosticsMarkdownV2 } from './v2';

function makeProblematicElement(): ElementForensicCard {
  return {
    pickedAtViewport: { x: 100, y: 200 },
    target: { tag: 'div', testId: 'ad-card' },
    ancestors: [{ tag: 'article', role: 'article', shadowBoundary: 'open' }],
    localSubtree: [{ tag: 'span', textSummary: 'keyword:"sponsored"' }],
    styles: {
      rect: { x: 80, y: 180, w: 400, h: 120 },
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      position: 'relative',
      zIndex: 'auto',
      overflow: 'visible',
      backdropFilter: 'none',
      transform: 'none',
      isolation: 'auto',
      pointerEvents: 'auto',
      color: 'rgb(80, 80, 80)',
      backgroundColor: 'rgb(24, 24, 27)',
      parentBackgroundColor: 'rgb(24, 24, 27)',
      bgDeltaL: 0,
      textContrastRatio: 2.3,
      boxShadow: 'none',
      cssVars: {},
    },
    winningRules: [],
    matchingLocators: [],
    pageWorldTrace: {
      componentChain: [{ depth: 0, name: 'SponsoredCard' }],
      adSchemaKeysPresent: ['sponsored_data'],
    },
  };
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
      {
        scope: 'feed',
        active: true,
        paused: true,
        guardTripped: true,
        guardBurst: { hidden: 30, visible: 0, windowMs: 4000 },
        ledger: { total: 30, items: 30, aux: 0, shields: 0, buckets: { suggested: 30 } },
      },
    ],
    theming: {
      mode: 'live',
      themeId: 'phosphor-rain',
      palette: {
        colorScheme: 'dark',
        background: '#111111',
        surface: '#1c1c1c',
        surfaceAlt: '#262626',
        text: '#ffffff',
        accent: '#3b82f6',
      },
      hostScheme: { detected: 'light', confirmed: false, source: 'fallback' },
      effectsMode: 'full',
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
      customCssBytes: 0,
      hasExternalCssUrl: false,
      audit: {
        score: 82,
        totalChecked: 50,
        summary: { contrast: 3, polarityLeak: 1, layoutShift: 0, headerOcclusion: 0 },
        topViolations: [],
      },
    },
    docks: [
      {
        tagPrefix: 'fb-feed',
        visible: true,
        placement: { right: 20, bottom: 20, dockHeight: 36 },
        resolveSteps: 10,
        hitMaxSteps: true,
        matchedObstacles: [],
        cornerStackHits: [],
      },
    ],
    networkTap: {
      active: true,
      totalMatched: 5,
      totalTransformed: 1,
      totalErrors: 2,
      rules: [{ id: 'rule-1', matched: 5, transformed: 1, errors: 2 }],
      lastError: { ruleId: 'rule-1', phase: 'transform', message: 'parse error' },
    },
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
    expect(fixture).toContain("import { expect, it } from 'vitest';");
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

  it('runs scripts/diag-inspect.mjs across stdin, file, --help, --json, --fixture, and error exit codes', () => {
    const report = makeProblematicReport();
    const markdown = formatDiagnosticsMarkdownV2(report);
    const cliPath = resolve(process.cwd(), 'scripts/diag-inspect.mjs');

    // --help exits 0
    const helpRes = spawnSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
    expect(helpRes.status).toBe(0);
    expect(helpRes.stdout).toContain('Usage: pnpm diag:inspect');

    // stdin + --json + --fixture
    const jsonRes = spawnSync(process.execPath, [cliPath, '--json', '--fixture'], {
      input: markdown,
      encoding: 'utf8',
    });
    expect(jsonRes.status, jsonRes.stderr).toBe(0);
    const cliParsed = JSON.parse(jsonRes.stdout) as {
      site: { id: string };
      anomalies: { code: string }[];
      fixture: string;
    };
    expect(cliParsed.site.id).toBe('facebook');
    expect(cliParsed.anomalies.some((a) => a.code === 'element-leaked-ad')).toBe(true);
    expect(cliParsed.fixture).toContain("target.setAttribute('data-testid', 'ad-card')");

    // File path mode (default human-readable stdout) + directory/oversized/missing file errors
    const tmpDir = mkdtempSync(join(tmpdir(), 'fs-diag-cli-'));
    try {
      const reportFile = join(tmpDir, 'report.md');
      writeFileSync(reportFile, markdown, 'utf8');
      const fileRes = spawnSync(process.execPath, [cliPath, reportFile], { encoding: 'utf8' });
      expect(fileRes.status, fileRes.stderr).toBe(0);
      expect(fileRes.stdout).toContain('Feed Sanity Triage Summary (fs-diag-v2)');

      const dirRes = spawnSync(process.execPath, [cliPath, tmpDir], { encoding: 'utf8' });
      expect(dirRes.status).toBe(1);
      expect(dirRes.stderr).toContain('directory');

      const hugeFile = join(tmpDir, 'huge.txt');
      writeFileSync(hugeFile, 'a'.repeat(MAX_DIAG_INPUT_CHARS + 16), 'utf8');
      const hugeRes = spawnSync(process.execPath, [cliPath, hugeFile], { encoding: 'utf8' });
      expect(hugeRes.status).toBe(1);
      expect(hugeRes.stderr).toContain('maximum size');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }

    // Error exit codes: invalid stdin (1), missing file (1), too many positionals (2), unknown flag (1)
    expect(
      spawnSync(process.execPath, [cliPath], { input: 'not a report', encoding: 'utf8' }).status,
    ).toBe(1);
    expect(
      spawnSync(process.execPath, [cliPath, 'does-not-exist.md'], { encoding: 'utf8' }).status,
    ).toBe(1);
    expect(
      spawnSync(process.execPath, [cliPath, 'a.md', 'b.md'], { encoding: 'utf8' }).status,
    ).toBe(2);
    expect(
      spawnSync(process.execPath, [cliPath, '--unknown-flag'], { encoding: 'utf8' }).status,
    ).toBe(1);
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
