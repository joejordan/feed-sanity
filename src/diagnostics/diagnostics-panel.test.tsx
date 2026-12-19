import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/preact';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { Diagnostics } from './collect';
import type { DiagnosticsReportV2 } from './schema';
import { ISSUES_URL } from '../../project';
import { readLocatorOverrides } from '../core/locator';
import { Options } from '../core/options';
import { SavedData } from '../core/saved';
import { LOCATOR_OVERRIDES } from '../facebook/feature';
import { reportedFacebookPageType } from '../facebook/page';
import { extensionStore } from '../platform/extension-store';
import { OptionsDialog } from '../ui/options-dialog/options-dialog';
import { DiagnosticsPanel, diagnosticsPanel, REFRESH_MS } from './diagnostics-panel';
import { checkOverrides } from './overrides';
import { diagnostics, diagnosticsV2, locator, strategy } from './testing';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const editor = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your selectors' });

/** Renders the panel the way the dialog does, keeping the edited text. */
function renderPanel(collect: () => Diagnostics, initial = '{}') {
  let current = initial;
  function Host() {
    const [text, setText] = useState(initial);
    current = text;
    return (
      <DiagnosticsPanel
        value={text}
        onChange={setText}
        collect={collect}
        check={(typed) => checkOverrides(typed, ['post', 'post-reactions'])}
        scrubPageType={reportedFacebookPageType}
      />
    );
  }
  render(<Host />);
  return () => current;
}

describe('DiagnosticsPanel', () => {
  it('shows the build, the page, the features and the posts', () => {
    renderPanel(() => diagnostics());

    expect(screen.getByText('1.2.3')).toBeTruthy();
    expect(screen.getByText('Chrome extension')).toBeTruthy();
    expect(screen.getByText('newsfeed')).toBeTruthy();
    const row = screen.getByRole('row', { name: /post_filters/ });
    expect(within(row).getByText('running')).toBeTruthy();
    expect(
      screen.getByText(
        '16 posts on the page: 13 with an ID, 2 without one, 1 still being identified.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Feed slots with content not taken for posts: 0.')).toBeTruthy();
  });

  it('makes a failed feature stand out, with its last error', () => {
    renderPanel(() =>
      diagnostics({
        features: [{ id: 'post_filters', state: 'failed', errors: 10, lastError: 'no element' }],
      }),
    );

    const row = screen.getByRole('row', { name: /post_filters/ });
    expect(row.className).toContain('diag-failed');
    expect(within(row).getByText('failed')).toBeTruthy();
    expect(within(row).getByText('no element')).toBeTruthy();
  });

  it("shows the page-world bridge's state, and makes an unavailable one stand out", () => {
    renderPanel(() =>
      diagnostics({
        bridge: {
          state: 'unavailable',
          problem: 'the page script did not answer',
          readers: [],
          toggles: [],
          actions: [],
          mounts: [],
        },
      }),
    );

    const state = screen.getByText(/^unavailable: the page script did not answer\./);
    expect(state.className).toContain('diag-warn');
  });

  it('says that post detection has not started in place of zeros', () => {
    renderPanel(() =>
      diagnostics({
        posts: {
          started: false,
          tracked: 0,
          withId: 0,
          withoutId: 0,
          identifying: 0,
          unrecognised: 0,
        },
      }),
    );

    expect(screen.getByText(/^Post detection has not started/)).toBeTruthy();
    expect(screen.queryByText(/posts on the page/)).toBeNull();
  });

  it('points out locators that never found anything and those the user overrode', async () => {
    const user = userEvent.setup();
    renderPanel(() =>
      diagnostics({
        locators: [
          locator('post', { overridden: true, strategies: [strategy({ seen: null })] }),
          locator('comment'),
          locator('post-reactions', { found: 0, strategies: [strategy({ found: 0 })] }),
        ],
      }),
    );

    await user.click(button(/Locator inspector & custom selectors/));

    expect(
      screen.getByText(/never found anything: post-reactions\.$/, { selector: 'p' }),
    ).toBeTruthy();
    expect(screen.getByText('Your selectors stand in for: post.')).toBeTruthy();
    expect(screen.getByText('your selectors')).toBeTruthy();
    expect(screen.getByText('never found')).toBeTruthy();
    expect(screen.getByText('yours')).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: /comment/ })).toBeTruthy();

    await user.click(screen.getByRole('checkbox', { name: /Only show locators/ }));

    expect(screen.queryByRole('rowheader', { name: /comment/ })).toBeNull();
    expect(screen.getByRole('rowheader', { name: /post-reactions/ })).toBeTruthy();
  });

  it('reads the numbers again while it is shown, and stops once it is not', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const collect = vi.fn(() => diagnostics());
    renderPanel(collect);
    expect(collect).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(REFRESH_MS * 2);
    });
    expect(collect).toHaveBeenCalledTimes(3);

    // Preact runs the cleanups of an unmounted component after the next paint, which `act` brings forward.
    act(() => {
      cleanup();
    });
    vi.advanceTimersByTime(REFRESH_MS * 2);
    expect(collect).toHaveBeenCalledTimes(3);
  });

  it('copies a report that holds nothing personal', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPanel(() =>
      diagnostics({
        pageType: 'jane.doe',
        features: [
          {
            id: 'post_filters',
            state: 'running',
            errors: 1,
            lastError: 'no ID in https://www.facebook.com/jane.doe/posts/1234567890',
          },
        ],
      }),
    );

    fireEvent.click(button('Copy report'));

    await screen.findByText(/The report is copied\./);
    const report = writeText.mock.calls[0]?.[0] ?? '';
    expect(report).toContain('Version 1.2.3, Chrome extension');
    expect(report).toContain('Page type: other');
    expect(report).toContain('post_filters: running, 1 error. Last error: no ID in <address>');
    expect(report).not.toMatch(/jane|facebook\.com|1234567890/);
  });

  it('shows a clear health banner, supports manual Refresh, and has no class names row', () => {
    const collect = vi.fn(() => diagnostics({ locators: [locator('feed-slot')] }));
    renderPanel(collect);

    expect(screen.getByText('All systems healthy')).toBeTruthy();
    expect(screen.queryByText('Class names')).toBeNull();
    expect(collect).toHaveBeenCalledTimes(1);

    fireEvent.click(button('Refresh'));
    expect(collect).toHaveBeenCalledTimes(2);
  });

  it('shows the report to copy by hand when the clipboard refuses it', async () => {
    const writeText = vi.fn(() => Promise.reject(new Error('not allowed')));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPanel(() => diagnostics());

    fireEvent.click(button('Copy report'));

    await screen.findByText(/could not be copied/);
    const report = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Report' });
    expect(report.value).toContain('Version 1.2.3');
  });

  it('checks the selectors as they are typed', () => {
    const text = renderPanel(() => diagnostics());
    fireEvent.click(button(/Locator inspector & custom selectors/));

    fireEvent.change(editor(), { target: { value: '{ "post": [' } });
    expect(screen.getByText(/^This is not valid JSON\./)).toBeTruthy();
    expect(editor().getAttribute('aria-invalid')).toBe('true');

    fireEvent.change(editor(), { target: { value: '{ "pots": ["div"] }' } });
    expect(
      screen.getByText('"pots" is not a locator. The names are in the Locators table.'),
    ).toBeTruthy();

    fireEvent.change(editor(), { target: { value: '{ "post": ["div:not("] }' } });
    expect(screen.getByText('"div:not(" for "post" is not a valid selector.')).toBeTruthy();

    fireEvent.change(editor(), { target: { value: '{ "post": ["[role=article]"] }' } });
    expect(screen.queryByRole('listitem')).toBeNull();
    expect(editor().getAttribute('aria-invalid')).toBeNull();
    expect(text()).toBe('{ "post": ["[role=article]"] }');
  });

  it('scrubs PII in the live UI, shows Not used for non-bridge sites, and renders fs-diag-v2 cards, audit toggle, and preview', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    const baseSnap = diagnostics({
      site: 'gmail',
      pageType: 'jane.doe',
      bridge: {
        state: 'not-used',
        problem: null,
        readers: [],
        toggles: [],
        actions: [],
        mounts: [],
      },
      features: [
        {
          id: 'gmail_filters',
          state: 'failed',
          errors: 2,
          lastError:
            'failed at https://mail.google.com/mail/u/0/#inbox/1234567890 for jane@example.com',
        },
      ],
      extraSections: [
        {
          title: 'Inbox',
          lines: ['Loaded https://mail.google.com/secret?token=abc'],
        },
      ],
    });

    const auditCalls: boolean[] = [];
    const collectV2 = (opts?: { readonly includeAudit?: boolean }): DiagnosticsReportV2 => {
      auditCalls.push(opts?.includeAudit === true);
      return {
        schemaVersion: 2,
        capturedAtUtc: '2026-12-19T00:00:00.000Z',
        env: {
          version: '1.2.3',
          build: 'Chrome extension',
          browserFamily: 'Chromium 135',
          osFamily: 'Windows',
          viewport: { width: 1920, height: 1080, dpr: 1 },
          prefersColorScheme: 'dark',
          prefersReducedMotion: false,
          trustedTypesRequired: true,
          documentReadyState: 'complete',
          conflictingExtensions: ['dark-reader'],
        },
        site: {
          id: 'gmail',
          displayName: 'Gmail',
          enabled: true,
          attached: true,
          permissionState: 'granted',
          pageType: 'other',
        },
        config: {
          modifiedOptions: { gmail_hide_ads: true },
          customFilters: {
            total: 1,
            runnable: 1,
            invalid: 0,
            conditionKinds: ['text'],
            actionKinds: ['hide'],
            usesContentSignals: false,
          },
        },
        health: {
          badge: { count: 4, failed: true, paused: false },
          features: baseSnap.features,
          bridge: {
            ...baseSnap.bridge,
            failures: { timeout: 0, detached: 0, failed: 0 },
          },
          domEnv: {
            pierceShadow: false,
            includeIframes: false,
            shadowRootCount: 2,
            iframeCount: 0,
            directShadowHookActive: false,
            mutationsPerSec10s: 4.5,
            topMutatedTag: 'div',
          },
          mountedStyles: ['feed_sanity_theme'],
          htmlFlags: ['data-fs-theme=dark'],
        },
        filters: [
          {
            scope: 'inbox',
            active: true,
            paused: true,
            guardTripped: true,
            guardBurst: { hidden: 15, visible: 1, windowMs: 60_000 },
            ledger: {
              total: 4,
              items: 4,
              aux: 0,
              shields: 0,
              buckets: { ad: 3, custom: 1 },
            },
          },
        ],
        theming: {
          mode: 'preset',
          themeId: 'midnight-slate',
          palette: {
            colorScheme: 'dark',
            background: '#111827',
            surface: '#1f2937',
            surfaceAlt: '#374151',
            text: '#f9fafb',
            accent: '#38bdf8',
          },
          hostScheme: {
            detected: 'dark',
            confirmed: true,
            source: 'computed',
          },
          effectsMode: 'full',
          backdrop: {
            key: null,
            surfaceFinish: 'solid',
            connected: false,
            renderer: 'none',
            glslErrorCount: 0,
            lastGlslError: null,
          },
          cssom: {
            readableSheets: 4,
            crossOriginSkippedSheets: 1,
            adaptiveRulesGenerated: 8,
            ruleCapHit: false,
          },
          healer: {
            active: true,
            deferred: false,
            healedElements: 4,
            pendingQueue: 0,
            dynamicRings: 0,
          },
          customCssBytes: 0,
          hasExternalCssUrl: false,
          ...(opts?.includeAudit
            ? {
                audit: {
                  score: 92,
                  totalChecked: 24,
                  summary: {
                    contrast: 1,
                    polarityLeak: 0,
                    layoutShift: 0,
                    headerOcclusion: 0,
                  },
                  topViolations: [
                    {
                      kind: 'low-contrast',
                      selector: 'div.msg',
                      detail: 'contrast 2.1:1',
                    },
                  ],
                },
              }
            : {}),
        },
        docks: [
          {
            tagPrefix: 'gmail-inbox',
            visible: true,
            placement: { right: 20, bottom: 20, dockHeight: 36 },
            resolveSteps: 2,
            hitMaxSteps: false,
            matchedObstacles: [
              { desc: 'div[role="dialog"]', rect: { x: 1500, y: 500, w: 300, h: 400 } },
            ],
            cornerStackHits: [],
          },
        ],
        locators: [],
        recentEvents: [
          { offsetSec: -3, kind: 'guard', scope: 'inbox', message: 'runaway guard tripped' },
        ],
      };
    };

    render(
      <DiagnosticsPanel
        value="{}"
        onChange={() => undefined}
        collect={() => baseSnap}
        collectV2={collectV2}
        check={(typed) => checkOverrides(typed, ['post'])}
        scrubPageType={reportedFacebookPageType}
      />,
    );

    // Live UI must scrub PII in lastError, extraSections, and pageType.
    expect(document.body.textContent).not.toContain('jane.doe');
    expect(document.body.textContent).not.toContain('jane@example.com');
    expect(document.body.textContent).not.toContain('mail.google.com');
    expect(document.body.textContent).not.toContain('1234567890');
    expect(screen.getByText('Not used')).toBeTruthy();

    // Runtime summary cards render v2 guard, theming, dock, and conflicting extension warnings.
    expect(screen.getByText(/Conflicting styling extension detected: dark-reader/)).toBeTruthy();
    expect(screen.getByText(/Runaway filter guard auto-paused: inbox/)).toBeTruthy();
    expect(screen.getByText('midnight-slate')).toBeTruthy();
    expect(screen.getByText(/gmail-inbox/)).toBeTruthy();

    // Toggling Theme contrast audit re-collects with includeAudit: true and opening Preview shows fs-diag-v2 JSON.
    const auditCheckbox = screen.getByRole<HTMLInputElement>('checkbox', {
      name: /Include live theme & contrast audit/i,
    });
    await user.click(auditCheckbox);
    expect(auditCalls.at(-1)).toBe(true);

    await user.click(button(/Preview scrubbed bug report/));
    const preview = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Scrubbed diagnostics preview',
    });
    expect(preview.value).toContain('### Feed Sanity Diagnostics (`fs-diag-v2`)');
    expect(preview.value).toContain('"schemaVersion":2');
    expect(preview.value).toContain('"score":92');

    // Unchecking Theme contrast audit refreshes immediately and drops stale audit data.
    await user.click(auditCheckbox);
    expect(auditCalls.at(-1)).toBe(false);
    expect(preview.value).not.toContain('"score":92');

    // Copy report copies the v2 markdown bundle.
    await user.click(button('Copy report'));
    await screen.findByText(/The report is copied\./);
    expect(writeText.mock.calls[0]?.[0]).toContain('### Feed Sanity Diagnostics (`fs-diag-v2`)');
  });

  it('pinpoints an element, shows forensic summary card, opens scrubbed preview, and clears', async () => {
    const user = userEvent.setup();
    const baseSnap = diagnostics({ site: 'facebook', pageType: 'newsfeed' });
    const collectV2 = (opts?: {
      readonly inspectedElement?: DiagnosticsReportV2['inspectedElement'];
    }): DiagnosticsReportV2 =>
      diagnosticsV2(
        opts?.inspectedElement ? { inspectedElement: opts.inspectedElement } : {},
        baseSnap,
      );

    const pinpointElement = vi.fn(async () => ({
      pickedAtViewport: { x: 400, y: 300 },
      target: { tag: 'div', testId: 'messenger-bubble' },
      ancestors: [{ tag: 'div', role: 'row' }],
      localSubtree: [],
      styles: {
        rect: { x: 380, y: 280, w: 220, h: 42 },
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
        color: 'rgb(240, 240, 240)',
        backgroundColor: 'rgb(24, 24, 27)',
        parentBackgroundColor: 'rgb(24, 24, 27)',
        bgDeltaL: 0,
        textContrastRatio: 14.5,
        boxShadow: 'none',
        cssVars: { '--fs-surface': '#18181b' },
      },
      winningRules: [
        {
          property: 'background-color' as const,
          source: 'feed_sanity_theme',
          layer: 'fs-mapping',
          selector: '.bubble',
          value: 'var(--fs-surface)',
          important: true,
        },
      ],
      matchingLocators: [],
    }));

    render(
      <DiagnosticsPanel
        value="{}"
        onChange={() => undefined}
        collect={() => baseSnap}
        collectV2={collectV2}
        pinpointElement={pinpointElement}
        check={(typed) => checkOverrides(typed, ['post'])}
      />,
    );

    await user.click(button('Pinpoint element'));
    expect(pinpointElement).toHaveBeenCalledOnce();
    expect(await screen.findByText('Pinpointed Element')).toBeTruthy();
    expect(screen.getByText(/blends into parent/)).toBeTruthy();
    const preview = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Scrubbed diagnostics preview',
    });
    expect(preview.value).toContain('messenger-bubble');
    expect(preview.value).toContain('"bgDeltaL":0');

    // Even with an active pinpointed element, "Open GitHub issue" never puts report data in query params.
    const activeIssueLink = screen.getByRole<HTMLAnchorElement>('link', {
      name: 'Open GitHub issue',
    });
    expect(activeIssueLink.href).toBe(ISSUES_URL);
    expect(activeIssueLink.target).toBe('_blank');
    expect(activeIssueLink.rel).toBe('noopener noreferrer');

    await user.click(button('Clear'));
    expect(screen.queryByText('Pinpointed Element')).toBeNull();

    const issueLink = screen.getByRole<HTMLAnchorElement>('link', { name: 'Open GitHub issue' });
    expect(issueLink.href).toBe(ISSUES_URL);
    expect(issueLink.target).toBe('_blank');
    expect(issueLink.rel).toBe('noopener noreferrer');
  });

  it('renders standalone mode with offline banner, disabled pinpoint button, blank GitHub issue link, and live-tab fallback', async () => {
    const baseSnap = diagnostics({ site: 'reddit', pageType: 'detached' });
    const detachedReport = diagnosticsV2(
      {
        site: {
          id: 'reddit',
          displayName: 'Reddit',
          enabled: true,
          attached: false,
          pageType: 'detached',
        },
      },
      baseSnap,
    );
    const liveRemoteReport = diagnosticsV2(
      {
        site: {
          id: 'reddit',
          displayName: 'Reddit',
          enabled: true,
          attached: true,
          pageType: 'home',
        },
      },
      baseSnap,
    );
    const loadLiveReport = vi.fn(async () => liveRemoteReport);

    render(
      <DiagnosticsPanel
        value="{}"
        onChange={() => undefined}
        collect={() => baseSnap}
        collectV2={() => detachedReport}
        loadLiveReport={loadLiveReport}
        check={(typed) => checkOverrides(typed, ['post'])}
      />,
    );

    const pinpointBtn = button('Pinpoint element');
    expect(pinpointBtn.disabled).toBe(true);
    expect(screen.getByText(/Offline snapshot — open a Reddit tab/i)).toBeTruthy();
    const issueLink = screen.getByRole<HTMLAnchorElement>('link', { name: 'Open GitHub issue' });
    expect(issueLink.href).toBe(ISSUES_URL);
    expect(issueLink.target).toBe('_blank');
    expect(issueLink.rel).toBe('noopener noreferrer');

    await vi.waitFor(() => {
      expect(loadLiveReport).toHaveBeenCalledWith({
        includeAudit: false,
        detailedDocks: false,
        includeEnvInfo: false,
      });
    });
  });

  it('auto-enables theme audit for Theme or visual issue type, flips Copy report to Copied ✓, and shows privacy summary', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    const baseSnap = diagnostics({ locators: [locator('feed-slot')] });
    const auditCalls: boolean[] = [];
    const collectV2 = (opts?: { readonly includeAudit?: boolean }): DiagnosticsReportV2 => {
      auditCalls.push(opts?.includeAudit === true);
      return diagnosticsV2({}, baseSnap);
    };

    render(
      <DiagnosticsPanel
        value="{}"
        onChange={() => undefined}
        collect={() => baseSnap}
        collectV2={collectV2}
        check={(typed) => checkOverrides(typed, ['post'])}
      />,
    );

    // Healthy state collapses Technical details by default until expanded.
    expect(screen.queryByText('Environment & Page Bridge')).toBeNull();
    await user.click(button(/Technical details/));
    expect(screen.getByText('Environment & Page Bridge')).toBeTruthy();

    // Selecting "Theme or visual" automatically enables the live theme & contrast audit checkbox.
    const auditCheckbox = screen.getByRole<HTMLInputElement>('checkbox', {
      name: /Include live theme & contrast audit/i,
    });
    expect(auditCheckbox.checked).toBe(false);
    await user.click(button('Theme or visual'));
    expect(auditCheckbox.checked).toBe(true);
    expect(auditCalls.at(-1)).toBe(true);

    // Preview shows the explicit privacy summary strip.
    await user.click(button(/Preview scrubbed bug report/));
    expect(screen.getByText(/Included: .*Stripped: URLs, usernames/i)).toBeTruthy();

    // Copying flips the button label to "Copied ✓" and promotes Open GitHub issue.
    await user.click(button('Copy report'));
    expect(await screen.findByRole('button', { name: 'Copied ✓' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open GitHub issue' }).className).toContain('primary');
  });
});

describe('diagnosticsPanel in the options dialog', () => {
  let data: SavedData;
  let options: Options;

  beforeEach(async () => {
    fakeBrowser.reset();
    data = new SavedData(extensionStore, 'u');
    options = new Options(extensionStore, 'u/options');
    await options.load();
  });

  const overrides = () => data.value(LOCATOR_OVERRIDES, readLocatorOverrides);

  /** Saves overrides once the stored value has been read, as the page does. */
  async function saveOverrides(value: Record<string, string[]>) {
    await overrides().ready;
    await overrides().set(value);
  }

  async function openDialog() {
    const panel = diagnosticsPanel({
      collect: () => diagnostics(),
      overrides: overrides(),
      locatorNames: () => ['post', 'post-reactions'],
    });
    await panel.ready;
    const onClose = vi.fn<() => void>();
    render(<OptionsDialog options={options} panels={[panel]} onClose={onClose} />);
    return onClose;
  }

  it('saves the selectors with the dialog', async () => {
    await openDialog();
    fireEvent.click(button(/Locator inspector & custom selectors/));

    fireEvent.change(editor(), { target: { value: '{ "post": ["[role=article]"] }' } });
    fireEvent.click(button('Save'));

    await vi.waitFor(() => expect(overrides().get()).toEqual({ post: ['[role=article]'] }));
  });

  it('will not save selectors with a mistake, and drops them on Cancel', async () => {
    await saveOverrides({ post: ['div'] });
    await openDialog();

    fireEvent.change(editor(), { target: { value: '{ "post": ["[x"] }' } });

    expect(screen.getByText(/Your selectors in Diagnostics have a mistake/)).toBeTruthy();
    expect(button('Save').disabled).toBe(true);
    fireEvent.click(button('Cancel'));
    expect(overrides().get()).toEqual({ post: ['div'] });
  });

  it('puts the built-in selectors back', async () => {
    await saveOverrides({ post: ['div'] });
    await openDialog();
    expect(editor().value).toBe('{\n  "post": [\n    "div"\n  ]\n}');

    fireEvent.click(button('Use the built-in selectors'));
    expect(editor().value).toBe('{}');
    fireEvent.click(button('Save'));

    await vi.waitFor(() => expect(overrides().get()).toEqual({}));
  });
});
