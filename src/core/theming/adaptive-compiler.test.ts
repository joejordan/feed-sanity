import { afterEach, describe, expect, it } from 'vitest';
import type { RootCssomSnapshot } from './adaptive-compiler';
import {
  captureCssomSnapshot,
  compileAdaptiveRootCss,
  injectExcludeBeforePseudo,
  sameCssomSnapshot,
  splitSelectorList,
} from './adaptive-compiler';
import { hexWithAlpha } from './color';
import { findThemePreset } from './presets';

const warmPaper = findThemePreset('warm-paper')!.palette;
const mocha = findThemePreset('catppuccin-mocha')!.palette;

describe('core/theming/adaptive-compiler', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('auto-discovers unknown CSS custom properties and atomic paint rules while preserving layout, media, and transparent wrappers', () => {
    const style = document.createElement('style');
    style.textContent = `
      :root {
        --brand-new-card-bg: #202327;
        --brand-new-text-fg: #e7e9ea;
        --brand-new-divider-border: #2f3336;
        --brand-new-error-red: #f4212e;
      }
      .r-unknown-card {
        background-color: rgb(32, 35, 39);
        padding: 16px;
        height: 53px;
        position: sticky;
      }
      .r-transparent-wrapper {
        background-color: rgba(0, 0, 0, 0);
      }
      .r-rnw-zero-border-reset {
        border: 0px solid rgb(0, 0, 0);
      }
      .r-none-border-reset {
        border-style: none;
        border-color: rgb(47, 51, 54);
      }
      .r-real-divider {
        border-bottom-width: 1px;
        border-bottom-style: solid;
        border-bottom-color: rgb(47, 51, 54);
      }
      .r-unknown-text {
        color: rgb(231, 233, 234);
      }
      .r-brand-link {
        color: rgb(29, 155, 240);
      }
      .r-error-badge {
        color: rgb(244, 33, 46);
      }
      video.player {
        background-color: rgb(0, 0, 0);
      }
    `;
    document.head.append(style);

    const compiled = compileAdaptiveRootCss(document, warmPaper, {
      hostScheme: 'dark',
      brandColors: ['#1d9bf0'],
      mediaPreserveSelectors: ['[data-testid="videoPlayer"] *'],
    });

    // Discovered unknown custom properties remapped cleanly, leaving semantic error red untouched.
    expect(compiled).toContain(`--brand-new-card-bg: ${warmPaper.surface} !important;`);
    expect(compiled).toContain(`--brand-new-text-fg: ${warmPaper.text} !important;`);
    expect(compiled).toContain(`--brand-new-divider-border: ${warmPaper.border} !important;`);
    expect(compiled).not.toContain('--brand-new-error-red');

    // Discovered unknown atomic paint rules remapped with media guards; opaque surface-tier
    // backgrounds bind through `--fs-surface-bg` so nested rows inside elevated popups step up.
    expect(compiled).toContain('.r-unknown-card');
    expect(compiled).toContain(
      `background-color: var(--fs-surface-bg, ${warmPaper.surface}) !important;`,
    );
    expect(compiled).toContain('.r-unknown-text');
    expect(compiled).toContain(`color: ${warmPaper.text} !important;`);
    expect(compiled).toContain('.r-brand-link');
    expect(compiled).toContain(`color: ${warmPaper.accent} !important;`);

    // Strictly paint-only: zero layout properties, zero transparent-to-opaque rules, zero-width border resets, zero error/video overrides.
    expect(compiled).not.toContain('padding');
    expect(compiled).not.toContain('height');
    expect(compiled).not.toContain('position');
    expect(compiled).not.toContain('.r-transparent-wrapper');
    expect(compiled).not.toContain('.r-rnw-zero-border-reset');
    expect(compiled).not.toContain('.r-none-border-reset');
    expect(compiled).toContain('.r-real-divider');
    expect(compiled).toContain(`border-bottom-color: ${warmPaper.border} !important;`);
    expect(compiled).not.toContain('.r-error-badge');
    expect(compiled).not.toContain('video.player');
  });

  it('compiles ShadowRoot stylesheets targeting :host', () => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host { --chat-canvas: #000000; --chat-bg: #16181c; }
      .bubble { background-color: rgb(32, 35, 39); color: rgb(231, 233, 234); }
    `;
    shadow.append(style);
    document.body.append(host);

    const compiled = compileAdaptiveRootCss(shadow, warmPaper, { hostScheme: 'dark' });
    expect(compiled).toContain(':host {');
    expect(compiled).toContain(`--chat-canvas: ${warmPaper.background} !important;`);
    expect(compiled).toContain(`--chat-bg: ${warmPaper.surface} !important;`);
    expect(compiled).toContain('.bubble');
    expect(compiled).toContain(`color: ${warmPaper.text} !important;`);
  });

  it('preserves functional selectors, isolates pseudo-elements, preserves brand alpha, compiles root-scoped descendants, blocks CSS injection, and skips own cross-realm sheets', () => {
    expect(splitSelectorList(':is(.a, .b), [data-x="1,2"]')).toEqual([
      ':is(.a, .b)',
      '[data-x="1,2"]',
    ]);
    expect(splitSelectorList('[data-a="video, ) } body { display: none; } /*"]')).toEqual([
      '[data-a="video, ) } body { display: none; } /*"]',
    ]);
    expect(splitSelectorList('.a } body { display: none }')).toEqual([]);

    const doc = document.implementation.createHTMLDocument('iframe-realm');
    const ownSheet = doc.createElement('style');
    ownSheet.id = 'feed_sanity_user_theme';
    ownSheet.textContent = '.own-rule { background-color: rgb(20, 20, 20); }';

    const hostSheet = doc.createElement('style');
    hostSheet.textContent = `
      html.theme-dark .scoped-card { background-color: rgb(32, 35, 39); }
      :is(.alpha, .beta) { color: rgb(231, 233, 234); }
      .brand-wash { background-color: rgba(29, 155, 240, 0.12); }
      input::-moz-placeholder { color: rgb(113, 118, 123); }
    `;
    doc.head.append(ownSheet, hostSheet);

    const compiled = compileAdaptiveRootCss(doc, warmPaper, {
      hostScheme: 'dark',
      brandColors: ['#1d9bf0'],
    });

    // Own cross-realm sheet skipped cleanly.
    expect(compiled).not.toContain('.own-rule');
    // Root-prefixed descendant rule compiled.
    expect(compiled).toContain('html.theme-dark .scoped-card');
    // Functional pseudo-class `:is(.alpha, .beta)` stayed intact inside `@layer fs-adaptive`
    // without `:where(...)` wrapping so browsers can hash-bucket selectors in O(1).
    expect(compiled).toContain('@layer fs-adaptive');
    expect(compiled).toContain(':is(.alpha, .beta)');
    expect(compiled).not.toContain(':where(:is(.alpha, .beta))');
    // Translucent brand wash preserved alpha (`12%`).
    expect(compiled).toContain('rgb(180 83 9 / 12%) !important;');
    // Vendor pseudo-element stayed isolated in its own rule line (not merged with other selectors)
    // while still excluding Feed Sanity's own UI and media before `::`.
    const mozLine = compiled.split('\n').find((line) => line.includes('::-moz-placeholder'));
    expect(mozLine?.startsWith('input:not(:where(')).toBe(true);
    expect(mozLine?.includes('))::-moz-placeholder {')).toBe(true);
  });

  it('discovers non-:root theme tokens, honors foreground/background precedence over ring, binds backdrop canvas vars, and compiles targeted host fonts', () => {
    const style = document.createElement('style');
    style.textContent = `
      .__fb-dark-mode {
        --progress-ring-neutral-foreground: #e7e9ea;
        --progress-ring-neutral-background: #202327;
        --focus-ring-color: #2f3336;
      }
      .canvas-shell {
        background-color: rgb(0, 0, 0);
      }
      .tweet-copy {
        font-family: "TwitterChirp", -apple-system, sans-serif;
      }
      .icon-glyph {
        font-family: "Material Symbols Outlined", sans-serif;
      }
      .code-block {
        font-family: ui-monospace, SFMono-Regular, monospace;
      }
    `;
    document.head.append(style);

    const compiled = compileAdaptiveRootCss(document, warmPaper, {
      hostScheme: 'dark',
      rootSelectors: [':root', '.__fb-dark-mode'],
      backdropActive: true,
      fontFamily: 'Georgia, serif',
    });

    // Non-:root theme root (.__fb-dark-mode) tokens discovered and accurately classified.
    expect(compiled).toContain(`--progress-ring-neutral-foreground: ${warmPaper.text} !important;`);
    expect(compiled).toContain(
      `--progress-ring-neutral-background: ${warmPaper.surface} !important;`,
    );
    expect(compiled).toContain(`--focus-ring-color: ${warmPaper.border} !important;`);

    // Opaque canvas-tier backgrounds bind through `--fs-reveal-canvas` when a backdrop is active.
    expect(compiled).toContain(
      `background-color: var(--fs-reveal-canvas, ${warmPaper.background}) !important;`,
    );

    // Targeted host font overrides remap body/UI copy while preserving icon and monospace fonts.
    expect(compiled).toContain('.tweet-copy');
    expect(compiled).toContain('font-family: Georgia, serif !important;');
    expect(compiled).not.toContain('.icon-glyph');
    expect(compiled).not.toContain('.code-block');

    // Font-only compile (palette === null) still emits targeted host font overrides cleanly.
    const fontOnly = compileAdaptiveRootCss(document, null, {
      hostScheme: 'dark',
      fontFamily: 'Georgia, serif',
    });
    expect(fontOnly).toContain('.tweet-copy');
    expect(fontOnly).toContain('font-family: Georgia, serif !important;');
    expect(fontOnly).not.toContain('.canvas-shell');
  });

  it('filters inactive polarity & descendant vars and invalidates sheetCache on rootSelectors, media, and rule mutations', () => {
    const style = document.createElement('style');
    style.textContent = `
      .__fb-light-mode { --mode-surface: #ffffff; }
      .__fb-dark-mode { --mode-surface: #18191a; --dark-only-bg: #242526; }
      .__fb-dark-mode .story-overlay { --scoped-overlay-bg: #111111; }
      @media (min-width: 900px) { .wide-panel { background-color: rgb(32, 35, 39); } }
    `;
    document.head.append(style);

    let wideMatches = false;
    const origMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = ((query: string) => ({
      matches: query.includes('900px') ? wideMatches : false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof globalThis.matchMedia;

    try {
      // 1. In light hostScheme, opposite-polarity dark vars & descendant component vars are skipped.
      const lightOut = compileAdaptiveRootCss(document, warmPaper, {
        hostScheme: 'light',
        rootSelectors: [':root', '.__fb-light-mode', '.__fb-dark-mode'],
      });
      expect(lightOut).toContain(`--mode-surface: ${warmPaper.background} !important;`);
      expect(lightOut).not.toContain('--dark-only-bg');
      expect(lightOut).not.toContain('--scoped-overlay-bg');
      expect(lightOut).not.toContain('.wide-panel');

      // 2. Flipping @media match invalidates sheetCache and emits `.wide-panel`.
      wideMatches = true;
      const wideOut = compileAdaptiveRootCss(document, warmPaper, {
        hostScheme: 'dark',
        rootSelectors: [':root', '.__fb-dark-mode'],
      });
      expect(wideOut).toContain('--dark-only-bg:');
      expect(wideOut).toContain('.wide-panel');

      // 3. Adding a custom root selector invalidates sheetCache on rootSelectorsKey change.
      const customStyle = document.createElement('style');
      customStyle.textContent = '.custom-theme-root { --custom-root-bg: #1a1a1a; }';
      document.head.append(customStyle);
      expect(
        compileAdaptiveRootCss(document, warmPaper, {
          hostScheme: 'dark',
          rootSelectors: [':root'],
        }),
      ).not.toContain('--custom-root-bg');
      expect(
        compileAdaptiveRootCss(document, warmPaper, {
          hostScheme: 'dark',
          rootSelectors: [':root', '.custom-theme-root'],
        }),
      ).toContain('--custom-root-bg:');

      // 4. Mutating rules via CSSOM insertRule invalidates sheetCache.
      customStyle.sheet?.insertRule('.late-inserted { color: rgb(231, 233, 234); }', 1);
      expect(
        compileAdaptiveRootCss(document, warmPaper, {
          hostScheme: 'dark',
          rootSelectors: [':root', '.custom-theme-root'],
        }),
      ).toContain('.late-inserted');
    } finally {
      globalThis.matchMedia = origMatchMedia;
    }
  });

  it('captures weak-ID CSSOM snapshots that match compileAdaptiveRootCss, skip own sheets, and detect insertRule, replaceSync, and adoptedStyleSheets swaps', () => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const hostStyle = document.createElement('style');
    hostStyle.textContent = '.card { background-color: rgb(24, 24, 24); }';
    const adoptedA = new CSSStyleSheet();
    adoptedA.replaceSync('.pill-a { background-color: rgb(32, 32, 32); }');
    shadow.append(hostStyle);
    shadow.adoptedStyleSheets = [adoptedA];
    document.body.append(host);

    let fromCompile: RootCssomSnapshot | undefined;
    compileAdaptiveRootCss(shadow, warmPaper, {
      hostScheme: 'dark',
      onCssomSnapshot: (snap) => {
        fromCompile = snap;
      },
    });
    expect(fromCompile).toBeDefined();
    expect(sameCssomSnapshot(fromCompile!, captureCssomSnapshot(shadow))).toBe(true);

    // Injecting our own `feed_sanity_*` stylesheet must NOT invalidate the host snapshot.
    const ownStyle = document.createElement('style');
    ownStyle.id = 'feed_sanity_adaptive_theme';
    ownStyle.textContent = '.ignored { color: red; }';
    shadow.append(ownStyle);
    expect(sameCssomSnapshot(fromCompile!, captureCssomSnapshot(shadow))).toBe(true);

    // `insertRule()` invalidates snapshot.
    hostStyle.sheet?.insertRule('.card-2 { color: rgb(231, 233, 234); }', 1);
    const afterInsert = captureCssomSnapshot(shadow);
    expect(sameCssomSnapshot(fromCompile!, afterInsert)).toBe(false);

    // Same-rule-count `replaceSync()` invalidates snapshot.
    adoptedA.replaceSync('.pill-b { background-color: rgb(36, 36, 36); }');
    const afterReplace = captureCssomSnapshot(shadow);
    expect(sameCssomSnapshot(afterInsert, afterReplace)).toBe(false);

    // Swapping `adoptedStyleSheets` to a different sheet with identical rule count invalidates snapshot.
    const adoptedB = new CSSStyleSheet();
    adoptedB.replaceSync('.pill-b { background-color: rgb(36, 36, 36); }');
    shadow.adoptedStyleSheets = [adoptedB];
    const afterSwap = captureCssomSnapshot(shadow);
    expect(sameCssomSnapshot(afterReplace, afterSwap)).toBe(false);
  });

  it('preserves context-fixed and polarity-invariant tokens while flipping paired --filter-* tokens across polarities', () => {
    const midnight = findThemePreset('midnight-slate')!.palette;
    const style = document.createElement('style');
    style.textContent = `
      :root, .__fb-light-mode:root, .__fb-light-mode {
        --surface-background: #ffffff;
        --primary-button-background-on-media: #ffffff;
        --primary-button-icon-on-media: #080809;
        --custom-invariant-bg: #ffffff;
        --accent: #0866ff;
        --filter-primary-icon: invert(8%) brightness(104%);
        --filter-always-white: invert(100%);
        --filter-unsafe: url(https://evil.example/x.svg#f);
      }
      .__fb-dark-mode:root, .__fb-dark-mode {
        --surface-background: #242526;
        --primary-button-background-on-media: #ffffff;
        --primary-button-icon-on-media: #080809;
        --custom-invariant-bg: #ffffff;
        --accent: #0866ff;
        --filter-primary-icon: invert(89%) sepia(6%) hue-rotate(185deg);
        --filter-always-white: invert(100%);
        --filter-unsafe: url(https://evil.example/y.svg#f);
      }
    `;
    document.head.append(style);

    const compiled = compileAdaptiveRootCss(document, midnight, {
      hostScheme: 'light',
      rootSelectors: [':root', ':root.__fb-dark-mode', ':root.__fb-light-mode'],
      brandColors: ['#0866ff'],
    });

    // Anchored `:root.<class>` selectors still discover tokens declared on bare `.__fb-dark-mode`
    // while keeping emitted overrides anchored to `:root` so nested media theaters stay untouched.
    expect(compiled).toContain(':root, :root.__fb-dark-mode, :root.__fb-light-mode {');
    expect(compiled).not.toMatch(/(?<!:root)\.__fb-dark-mode/);
    // Theme-varying surface and brand accent still remap cleanly.
    expect(compiled).toContain(`--surface-background: ${midnight.background} !important;`);
    expect(compiled).toContain(`--accent: ${midnight.accent} !important;`);

    // Context-fixed (`on-media`) and polarity-invariant (`#ffffff` in both light & dark) neutral
    // tokens stay untouched so paired media controls never invert half of a contrast pair.
    expect(compiled).not.toContain('--primary-button-background-on-media');
    expect(compiled).not.toContain('--primary-button-icon-on-media');
    expect(compiled).not.toContain('--custom-invariant-bg');

    // Polarity-paired `--filter-*` adopts the dark-mode filter when flipping light -> dark,
    // while invariant (`invert(100%)`) and unsafe (`url(...)`) filters are skipped.
    expect(compiled).toContain(
      '--filter-primary-icon: invert(89%) sepia(6%) hue-rotate(185deg) !important;',
    );
    expect(compiled).not.toContain('--filter-always-white');
    expect(compiled).not.toContain('--filter-unsafe');

    // Same-polarity (light host -> light theme) does not flip `--filter-primary-icon`.
    const samePolarity = compileAdaptiveRootCss(document, warmPaper, {
      hostScheme: 'light',
      rootSelectors: [':root', ':root.__fb-dark-mode', ':root.__fb-light-mode'],
      brandColors: ['#0866ff'],
    });
    expect(samePolarity).not.toContain('--filter-primary-icon');
  });

  it('pairs un-scoped :root defaults with html.dark overrides and avoids substring false positives like html.highlight', () => {
    const midnight = findThemePreset('midnight-slate')!.palette;
    const style = document.createElement('style');
    style.textContent = `
      :root {
        --card-bg: #ffffff;
        --invariant-pill-bg: #ffffff;
        --icon_filter: invert(10%);
      }
      html.dark {
        --card-bg: #18191a;
        --invariant-pill-bg: #ffffff;
        --icon_filter: invert(90%);
      }
      html.highlight {
        --highlight-bg: #ffffff;
      }
      html[data-dimension="wide"] {
        --dim-attr-bg: #ffffff;
      }
    `;
    document.head.append(style);

    const compiled = compileAdaptiveRootCss(document, midnight, {
      hostScheme: 'light',
      rootSelectors: [':root', 'html.dark'],
    });
    // `:root` + `html.dark` pair recognizes invariant neutral token AND flips `--icon_filter`.
    expect(compiled).toContain(`--card-bg: ${midnight.background} !important;`);
    expect(compiled).not.toContain('--invariant-pill-bg');
    expect(compiled).toContain('--icon_filter: invert(90%) !important;');
    // `html.highlight` and `html[data-dimension="wide"]` are not misclassified as light/dark polarity blocks.
    expect(compiled).toContain('--highlight-bg:');
    expect(compiled).toContain('--dim-attr-bg:');
    // Verify `html.highlight` is also accepted on a dark host (not rejected as a light-only selector).
    const darkHighlight = document.createElement('style');
    darkHighlight.textContent = 'html.highlight { --highlight-dark-bg: #1a1a1a; }';
    document.head.append(darkHighlight);
    expect(
      compileAdaptiveRootCss(document, warmPaper, {
        hostScheme: 'dark',
        rootSelectors: [':root', 'html.dark'],
      }),
    ).toContain('--highlight-dark-bg:');
  });

  it('tracks @media (prefers-color-scheme) polarity and never leaks overridden :root tokens over active hostScheme overrides', () => {
    const style = document.createElement('style');
    style.textContent = `
      :root {
        --bg-surface: #ffffff;
        --cta-bg: #111111;
        --status-text: #555555;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --bg-surface: #0d1117;
        }
      }
      [data-theme="dark"] {
        --bg-surface: #0d1117;
        --cta-bg: #f0f0f0;
        --status-text: #4ade80;
      }
    `;
    document.head.append(style);

    const origMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = ((query: string) => ({
      matches: query.includes('prefers-color-scheme: dark'),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof globalThis.matchMedia;

    try {
      const compiled = compileAdaptiveRootCss(document, warmPaper, {
        hostScheme: 'dark',
        rootSelectors: [':root', '[data-theme="dark"]'],
      });
      // `:root` inside `@media (prefers-color-scheme: dark)` lands in dark scheme instead of
      // overwriting neutral `:root`, so `--bg-surface` is NOT falsely treated as polarity-invariant.
      expect(compiled).toContain(`--bg-surface: ${warmPaper.background} !important;`);
      // `[data-theme="dark"]` wins cleanly over lower-specificity `:root`, so dark-mode inverted
      // `--cta-bg: #f0f0f0` and chromatic `--status-text: #4ade80` are preserved without leaking `:root`.
      expect(compiled).not.toContain('--cta-bg');
      expect(compiled).not.toContain('--status-text');
    } finally {
      globalThis.matchMedia = origMatchMedia;
    }
  });

  it('remaps stylesheet outline-color, brand box-shadow rings, and soft brand tints while keeping neutral drop shadows intact', () => {
    const style = document.createElement('style');
    style.textContent = `
      .toggle-track-on { background-color: rgb(142, 205, 248); }
      .toggle-thumb-on { background-color: rgb(29, 155, 240); }
      .skin-ring { box-shadow: rgb(15, 20, 25) 0px 0px 0px 2px, rgb(29, 155, 240) 0px 0px 0px 4px; }
      .focus-outline { outline: 2px solid rgb(29, 155, 240); }
      .zero-outline { outline: 0 none rgb(29, 155, 240); }
      .card-shadow { box-shadow: rgba(0, 0, 0, 0.35) 0px 4px 12px; }
    `;
    document.head.append(style);

    const compiled = compileAdaptiveRootCss(document, warmPaper, {
      hostScheme: 'dark',
      brandColors: ['#1d9bf0'],
    });

    // Soft toggle track maps to a distinct softer tint than the solid thumb.
    expect(compiled).toContain('.toggle-thumb-on');
    expect(compiled).toContain(`background-color: ${warmPaper.accent} !important;`);
    expect(compiled).toContain('.toggle-track-on');
    expect(compiled).not.toMatch(
      new RegExp(
        `\\.toggle-track-on[^{]*\\{[^}]*background-color:\\s*${warmPaper.accent}\\s*!important`,
      ),
    );
    // Brand box-shadow ring and visible outline-color remap cleanly; zero outline and neutral shadow are skipped.
    expect(compiled).toContain('@layer fs-brand');
    expect(compiled).toContain('.skin-ring');
    expect(compiled).toContain(
      `box-shadow: ${warmPaper.border} 0px 0px 0px 2px, ${warmPaper.accent} 0px 0px 0px 4px !important;`,
    );
    expect(compiled).toContain('.focus-outline');
    expect(compiled).toContain(`outline-color: ${warmPaper.accent} !important;`);
    expect(compiled).not.toContain('.zero-outline');
    expect(compiled).not.toContain('.card-shadow');
  });

  it('discovers bare RGB/HSL triplet custom properties, remaps hairline/glow shadows, and reveals canvas under Site Default + backdrop', () => {
    const midnight = findThemePreset('midnight-slate')!.palette;
    const style = document.createElement('style');
    style.textContent = `
      :root {
        --ig-primary-background: 255, 255, 255;
        --color-text: 210 20% 10%;
        --web-wash: #ffffff;
        --spacing-triplet: 8, 12, 16;
      }
      .canvas-wrap { background-color: #ffffff; }
      .card-surface { background-color: #f0f2f5; }
      .hairline { box-shadow: rgb(207, 217, 222) 0px 0px 0px 1px inset; }
    `;
    document.head.append(style);

    const compiled = compileAdaptiveRootCss(document, midnight, {
      hostScheme: 'light',
    });
    // Bare RGB & HSL triplets re-emit in their original triplet syntax; non-color triplets are ignored.
    expect(compiled).toContain('--ig-primary-background: 11, 15, 23 !important;');
    expect(compiled).toMatch(/--color-text:\s*\d+\s+\d+%\s+\d+%\s*!important;/);
    expect(compiled).not.toContain('--spacing-triplet');
    expect(compiled).toContain(`box-shadow: ${midnight.border} 0px 0px 0px 1px inset !important;`);

    // Site Default (`palette: null`) + active Studio backdrop binds ONLY canvas-tier backgrounds to `--fs-reveal-canvas`.
    const backdropOnly = compileAdaptiveRootCss(document, null, {
      hostScheme: 'light',
      backdropActive: true,
    });
    expect(backdropOnly).toContain(
      '--web-wash: var(--fs-reveal-canvas, rgb(255, 255, 255)) !important;',
    );
    expect(backdropOnly).toContain(
      '.canvas-wrap:not(:where([data-feed-sanity], [data-feed-sanity] *, video, img, canvas)) { background-color: var(--fs-reveal-canvas, rgb(255, 255, 255)) !important; }',
    );
    expect(backdropOnly).not.toContain('.card-surface');
    expect(backdropOnly).not.toContain('.hairline');
  });

  it('infers roles for opaque hashed polarity-sensitive CSS custom properties and preserves static/chromatic tokens', () => {
    const style = document.createElement('style');
    style.textContent = `
      :root {
        --tffc2fd3a644f6275: #f1f1f1;
        --t7f9b7e1603e20b94: #ffffff;
        --t3e41d7b17b187f69: #0f0f0f;
        --t7f4f2c6d54836ce0: rgba(255, 255, 255, 0.1);
        --t285d1cbb17921f77: #ffffff;
        --td176b92ada598f8f: #1d1f71;
      }
      :root:root {
        --tf3fc855af2285f5f: rgba(255, 255, 255, 0.2);
        --t6216186c28b3834b: #0f0f0f;
      }
      [dark] {
        --tffc2fd3a644f6275: #f1f1f1;
        --t7f9b7e1603e20b94: #ffffff;
        --t3e41d7b17b187f69: #0f0f0f;
        --t7f4f2c6d54836ce0: rgba(255, 255, 255, 0.1);
        --tf3fc855af2285f5f: rgba(255, 255, 255, 0.2);
        --t6216186c28b3834b: #0f0f0f;
        --td176b92ada598f8f: #1d1f71;
      }
      [light] {
        --tffc2fd3a644f6275: #0f0f0f;
        --t7f9b7e1603e20b94: #000000;
        --t3e41d7b17b187f69: #ffffff;
        --t7f4f2c6d54836ce0: rgba(0, 0, 0, 0.05);
        --tf3fc855af2285f5f: rgba(0, 0, 0, 0.1);
        --t6216186c28b3834b: #ffffff;
        --t285d1cbb17921f77: #ffffff;
        --td176b92ada598f8f: #7d81fc;
      }
      .caption { color: var(--tffc2fd3a644f6275); }
      .logo-wordmark { color: var(--t7f9b7e1603e20b94); }
      .sticky-tabs { background-color: var(--t3e41d7b17b187f69); }
      .tonal-btn { background: var(--t7f4f2c6d54836ce0); }
      .outline-btn { border: 1px solid var(--tf3fc855af2285f5f); }
      .mono-filled-btn { background: var(--tffc2fd3a644f6275); color: var(--t6216186c28b3834b); }
      .overlay-badge { color: var(--t285d1cbb17921f77); }
      .promo-chip { background-color: var(--td176b92ada598f8f); }
    `;
    document.head.append(style);

    const compiled = compileAdaptiveRootCss(document, warmPaper, {
      hostScheme: 'dark',
      rootSelectors: [':root', '[dark]', '[light]'],
    });

    // Primary text, wordmark, sticky bar background, tonal fill, outlined border, and inverted
    // mono button label all remap synchronously in Layer 1 on Dark host -> Light theme.
    expect(compiled).toContain(`--tffc2fd3a644f6275: ${warmPaper.text} !important;`);
    expect(compiled).toContain(`--t7f9b7e1603e20b94: ${warmPaper.text} !important;`);
    expect(compiled).toContain(`--t3e41d7b17b187f69: ${warmPaper.background} !important;`);
    expect(compiled).toContain(
      `--t7f4f2c6d54836ce0: ${hexWithAlpha(warmPaper.text, 0.1)} !important;`,
    );
    expect(compiled).toContain(
      `--tf3fc855af2285f5f: ${hexWithAlpha(warmPaper.text, 0.2)} !important;`,
    );
    expect(compiled).toContain(`--t6216186c28b3834b: ${warmPaper.background} !important;`);
    // Static always-white overlay token (no [dark] opposite) and chromatic token stay untouched.
    expect(compiled).not.toContain('--t285d1cbb17921f77');
    expect(compiled).not.toContain('--td176b92ada598f8f');
  });

  it('scans monolithic stylesheets past 12,000 rules so late [dark]/[light] token blocks and wordmark refs are not truncated', () => {
    const filler = Array.from({ length: 13_000 }, (_, i) => `.f${i} { opacity: 1; }`).join('\n');
    const style = document.createElement('style');
    style.textContent = `
      :root { --t7f9b7e1603e20b94: #ffffff; --tffc2fd3a644f6275: #f1f1f1; }
      ${filler}
      [dark] { --t7f9b7e1603e20b94: #ffffff; --tffc2fd3a644f6275: #f1f1f1; }
      [light] { --t7f9b7e1603e20b94: #000000; --tffc2fd3a644f6275: #0f0f0f; }
      yt-icon.ytd-logo { color: var(--t7f9b7e1603e20b94); }
      .ytLockupMetadataViewModelTitle { color: var(--tffc2fd3a644f6275); }
    `;
    document.head.append(style);

    const compiled = compileAdaptiveRootCss(document, warmPaper, {
      hostScheme: 'dark',
      rootSelectors: [':root', '[dark]', '[light]'],
    });
    expect(compiled).toContain(`--t7f9b7e1603e20b94: ${warmPaper.text} !important;`);
    expect(compiled).toContain(`--tffc2fd3a644f6275: ${warmPaper.text} !important;`);
  });

  it('compiles Tailwind v4 oklab() utilities, tinted dark neutrals via neutralMaxChroma, opaque gradient stops, and ring colors while skipping translucent media scrims', () => {
    const style = document.createElement('style');
    style.textContent = `
      .dark\\:bg-gray-900:is(.dark *) { background-color: rgb(8, 5, 27); }
      .dark\\:bg-gray-800:is(.dark *) { background-color: rgb(32, 28, 60); }
      .dark\\:via-gray-900:is(.dark *) { --tw-gradient-via: #08051b; }
      .dark\\:to-gray-900:is(.dark *) { --tw-gradient-to: #08051b; }
      .via-black\\/50 { --tw-gradient-via: rgba(0, 0, 0, 0.5); }
      .dark\\:ring-gray-800:is(.dark *) { --tw-ring-color: #201c3c; }
      .danger-fill { background-color: rgb(127, 29, 29); }
    `;
    document.head.append(style);

    // Default chroma ceiling (0.045) skips indigo-tinted #08051b / #201c3c.
    const defaultOut = compileAdaptiveRootCss(document, warmPaper, { hostScheme: 'dark' });
    expect(defaultOut).not.toContain('.dark\\:bg-gray-900');

    // Raising `neutralMaxChroma` to `0.065` remaps tinted dark neutrals, opaque canvas fade stops,
    // and ring borders while preserving translucent scrims and danger red.
    const tintedOut = compileAdaptiveRootCss(document, warmPaper, {
      hostScheme: 'dark',
      neutralMaxChroma: 0.065,
    });
    expect(tintedOut).toContain('.dark\\:bg-gray-900:is(.dark *)');
    expect(tintedOut).toContain(`background-color: ${warmPaper.background} !important;`);
    expect(tintedOut).toContain('.dark\\:bg-gray-800:is(.dark *)');
    expect(tintedOut).toContain(
      `background-color: var(--fs-surface-bg, ${warmPaper.surface}) !important;`,
    );
    expect(tintedOut).toContain(`--tw-gradient-via: ${warmPaper.background} !important;`);
    expect(tintedOut).toContain(`--tw-gradient-to: ${warmPaper.background} !important;`);
    expect(tintedOut).toContain(`--tw-ring-color: ${warmPaper.border} !important;`);
    expect(tintedOut).not.toContain('.via-black\\/50');
    expect(tintedOut).not.toContain('.danger-fill');

    // Verify CSS Color 4 `oklab()` declarations (emitted by LightningCSS / Tailwind v4) directly
    // via a synthetic CSSOM rule since happy-dom's CSS parser strips `oklab()` values.
    const oklabRule = {
      type: 1,
      selectorText: '.dark\\:bg-gray-900\\/90:is(.dark *)',
      style: {
        length: 1,
        item: (idx: number) => (idx === 0 ? 'background-color' : ''),
        getPropertyValue: (prop: string) =>
          prop === 'background-color' ? 'oklab(0.13814 0.0132242 -0.0458318 / 0.9)' : '',
      },
    };
    const fakeRoot = {
      nodeType: Node.DOCUMENT_NODE,
      defaultView: globalThis,
      styleSheets: [{ ownerNode: null, disabled: false, cssRules: [oklabRule] }],
      querySelectorAll: () => [],
    } as unknown as Document;
    const oklabOut = compileAdaptiveRootCss(fakeRoot, warmPaper, {
      hostScheme: 'dark',
      neutralMaxChroma: 0.065,
    });
    expect(oklabOut).toContain('.dark\\:bg-gray-900\\/90:is(.dark *)');
    expect(oklabOut).toContain(
      `background-color: ${hexWithAlpha(warmPaper.background, 0.9)} !important;`,
    );
  });

  it('ignores third-party Dark Reader stylesheets and --darkreader-* custom properties', () => {
    const drStyle = document.createElement('style');
    drStyle.className = 'darkreader darkreader--sync';
    drStyle.textContent = `
      :root {
        --darkreader-text-ffffff: #e8e6e3;
        --darkreader-background-ffffff: #181a1b;
      }
      .dr-only-surface { background-color: rgb(24, 26, 27); color: rgb(232, 230, 227); }
    `;
    const hostStyle = document.createElement('style');
    hostStyle.textContent = `
      :root {
        --darkreader-text-ffffff: #e8e6e3;
        --host-surface: #14112c;
      }
      .host-card { background-color: rgb(20, 20, 24); }
    `;
    document.head.append(drStyle, hostStyle);

    const out = compileAdaptiveRootCss(document, warmPaper, { hostScheme: 'dark' });
    expect(out).not.toContain('--darkreader-text-ffffff');
    expect(out).not.toContain('--darkreader-background-ffffff');
    expect(out).not.toContain('.dr-only-surface');
    expect(out).toContain('.host-card');
  });

  it('injects excludeClause before :: pseudo-elements and gates @supports rules via CSS.supports()', () => {
    const excl = ':not(:where([data-feed-sanity]))';
    expect(injectExcludeBeforePseudo('.card::after', excl)).toBe(`.card${excl}::after`);
    expect(injectExcludeBeforePseudo('.btn:hover::before', excl)).toBe(`.btn:hover${excl}::before`);
    expect(injectExcludeBeforePseudo('.wrap ::after', excl)).toBe(`.wrap *${excl}::after`);
    expect(injectExcludeBeforePseudo('[data-x="a::b"]::after', excl)).toBe(
      `[data-x="a::b"]${excl}::after`,
    );
    expect(injectExcludeBeforePseudo(':host::after', excl)).toBe(':host::after');

    const style = document.createElement('style');
    style.textContent = `
      .panel::after { background-color: rgb(20, 20, 24); }
      @supports (display: grid) {
        .supported-card { background-color: rgb(20, 20, 24); }
      }
      @supports (not-a-real-prop: 123px) {
        .unsupported-fallback { background-color: rgb(20, 20, 24); }
      }
    `;
    document.head.append(style);

    const origCss = globalThis.CSS;
    const fakeSupports = (cond: string): boolean => !cond.includes('not-a-real-prop');
    Object.defineProperty(globalThis, 'CSS', {
      value: { ...(origCss ?? {}), supports: fakeSupports },
      configurable: true,
    });
    try {
      const out = compileAdaptiveRootCss(document, warmPaper, { hostScheme: 'dark' });
      expect(out).toContain('.panel:not(:where([data-feed-sanity]');
      expect(out).toContain('))::after');
      expect(out).toContain('.supported-card');
      expect(out).not.toContain('.unsupported-fallback');
    } finally {
      Object.defineProperty(globalThis, 'CSS', { value: origCss, configurable: true });
    }
  });

  it('compiles Tailwind v4 --tw-shadow cutout/brand utilities via --tw-shadow-color and remaps --tw-ring-offset-color + @property defaults', () => {
    const coreStyle = document.createElement('style');
    coreStyle.textContent = `
      :root, :host {
        --color-white: #fff;
        --color-gray-900: #08051b;
      }
    `;
    const utilStyle = document.createElement('style');
    utilStyle.textContent = `
      .shadow-\\[0_0_0_4px_var\\(--color-white\\)\\] {
        --tw-shadow: 0 0 0 4px var(--tw-shadow-color, var(--color-white));
        box-shadow: var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow);
      }
      .shadow-\\[0_0_8px_4px_rgba\\(84\\,72\\,238\\,0\\.08\\)\\] {
        --tw-shadow: 0 0 8px 4px var(--tw-shadow-color, #5448ee14);
      }
      .shadow-mixed-cutout {
        --tw-shadow: 0 0 0 4px var(--tw-shadow-color, var(--color-white)), 0 0 0 6px var(--color-white);
      }
      .shadow-transparent-layer {
        --tw-shadow: 0 4px 6px var(--tw-shadow-color, #0000), 0 0 0 4px var(--tw-shadow-color, var(--color-white));
      }
      .shadow-md {
        --tw-shadow: 0 4px 6px -1px var(--tw-shadow-color, #0000001a), 0 2px 4px -2px var(--tw-shadow-color, #0000001a);
      }
      .focus\\:shadow-none:focus {
        --tw-shadow: 0 0 #0000;
      }
      .focus\\:ring-offset-2:focus {
        --tw-ring-offset-width: 2px;
        --tw-ring-offset-shadow: var(--tw-ring-inset, ) 0 0 0 var(--tw-ring-offset-width) var(--tw-ring-offset-color);
      }
      .ring-offset-0\\! {
        --tw-ring-offset-width: 0px !important;
        --tw-ring-offset-shadow: var(--tw-ring-inset, ) 0 0 0 var(--tw-ring-offset-width) var(--tw-ring-offset-color) !important;
      }
      [type="checkbox"]:focus {
        --tw-ring-offset-width: 2px;
        --tw-ring-offset-color: #fff;
        --tw-ring-offset-shadow: var(--tw-ring-inset) 0 0 0 var(--tw-ring-offset-width) var(--tw-ring-offset-color);
      }
      .dark\\:ring-offset-primary-900:is(.dark *) {
        --tw-ring-offset-color: #14102f;
      }
    `;
    document.head.append(coreStyle, utilStyle);

    // 1. Light host -> dark theme (`mocha`): compiles `--tw-shadow-color` (leaving `--tw-shadow`
    //    untouched so `focus:shadow-none` works natively with zero blur flash), falls back to
    //    `--tw-shadow` for mixed/transparent multi-layer shadows, remaps brand glows into
    //    `@layer fs-brand`, leaves drop shadows untouched, emits zero-specificity unlayered
    //    `:where(.focus:ring-offset-2:focus)` (no `!important`) so explicit color/var/chromatic
    //    ring-offset utilities always win, and remaps explicit `--tw-ring-offset-color: #fff`.
    const lightToDark = compileAdaptiveRootCss(document, mocha, {
      hostScheme: 'light',
      brandColors: ['#5448ee'],
      neutralMaxChroma: 0.065,
    });
    expect(lightToDark).toContain('.shadow-\\[0_0_0_4px_var\\(--color-white\\)\\]');
    expect(lightToDark).toContain(
      `--tw-shadow-color: var(--fs-cutout-bg, ${mocha.background}) !important;`,
    );
    expect(lightToDark).toContain('.shadow-mixed-cutout');
    expect(lightToDark).toContain(
      `--tw-shadow: 0 0 0 4px ${mocha.background}, 0 0 0 6px ${mocha.background} !important;`,
    );
    expect(lightToDark).toContain('.shadow-transparent-layer');
    expect(lightToDark).toContain(
      `--tw-shadow: 0 4px 6px #0000, 0 0 0 4px ${mocha.background} !important;`,
    );
    expect(lightToDark).not.toContain('.shadow-md');
    expect(lightToDark).not.toContain('.focus\\:shadow-none');
    expect(lightToDark).toContain('.shadow-\\[0_0_8px_4px_rgba\\(84\\,72\\,238\\,0\\.08\\)\\]');
    expect(lightToDark).toContain('@layer fs-brand');
    expect(lightToDark).toContain(':where(.focus\\:ring-offset-2:focus)');
    expect(lightToDark).toContain(
      `--tw-ring-offset-color: var(--fs-cutout-bg, ${mocha.background});`,
    );
    expect(lightToDark).toContain('[type="checkbox"]:focus');
    expect(lightToDark).toContain(
      `--tw-ring-offset-color: var(--fs-cutout-bg, ${mocha.background}) !important;`,
    );
    expect(lightToDark).not.toContain('.ring-offset-0\\!');

    // 2. Dark host -> light theme (`warmPaper`): hardcoded `@tailwindcss/forms` `#fff` ring-offset
    //    still remaps on dark hosts, inactive `.shadow-[0_0_0_4px_var(--color-white)]` stays
    //    untouched on dark hosts, and explicit `.dark:ring-offset-primary-900` stays `!important`
    //    inside `@layer fs-adaptive` (outranking unlayered `:where(.focus:ring-offset-2:focus)`).
    const darkToLight = compileAdaptiveRootCss(document, warmPaper, {
      hostScheme: 'dark',
      neutralMaxChroma: 0.065,
    });
    expect(darkToLight).not.toContain('.shadow-\\[0_0_0_4px_var\\(--color-white\\)\\]');
    expect(darkToLight).toContain('[type="checkbox"]:focus');
    expect(darkToLight).toContain(
      `--tw-ring-offset-color: var(--fs-cutout-bg, ${warmPaper.background}) !important;`,
    );
    expect(darkToLight).toContain('.dark\\:ring-offset-primary-900');
    expect(darkToLight).toContain(':where(.focus\\:ring-offset-2:focus)');

    // 3. Site Default + Studio Backdrop (`palette === null`): never rewrites `--tw-ring-offset-color`
    //    to transparent `--fs-reveal-canvas`.
    const backdropOnly = compileAdaptiveRootCss(document, null, {
      hostScheme: 'light',
      backdropActive: true,
    });
    expect(backdropOnly).not.toContain('--tw-ring-offset-color');

    // 3. Synthetic `@property --tw-ring-offset-color { initial-value: #fff; }` re-registers
    //    top-level `@property` for light documents and omits it for Shadow DOM roots.
    const propRule = {
      type: 0,
      name: '--tw-ring-offset-color',
      initialValue: '#fff',
      cssText:
        '@property --tw-ring-offset-color { syntax: "*"; inherits: false; initial-value: #fff; }',
    };
    const fakeDoc = {
      nodeType: Node.DOCUMENT_NODE,
      defaultView: globalThis,
      styleSheets: [{ ownerNode: null, disabled: false, cssRules: [propRule] }],
      querySelectorAll: () => [],
    } as unknown as Document;
    const propCss = compileAdaptiveRootCss(fakeDoc, mocha, { hostScheme: 'light' });
    expect(propCss).toContain(
      `@property --tw-ring-offset-color { syntax: "*"; inherits: false; initial-value: ${mocha.background}; }`,
    );

    const fakeShadow = {
      nodeType: Node.DOCUMENT_FRAGMENT_NODE,
      ownerDocument: document,
      styleSheets: [{ ownerNode: null, disabled: false, cssRules: [propRule] }],
      querySelectorAll: () => [],
    } as unknown as ShadowRoot;
    expect(compileAdaptiveRootCss(fakeShadow, mocha, { hostScheme: 'light' })).toBe('');
  });

  it('binds opaque surface-tier background-color through --fs-surface-bg without rewriting canvas or gradient stops', () => {
    const style = document.createElement('style');
    style.textContent = `
      .r-canvas-white { background-color: rgb(255, 255, 255); }
      .r-x572qd { background-color: rgb(247, 249, 249); }
      .dark-row-hover { background-color: rgb(22, 24, 28); }
      .surface-fade { --tw-gradient-from: rgb(247, 249, 249); }
    `;
    document.head.append(style);

    const lightHost = compileAdaptiveRootCss(document, mocha, { hostScheme: 'light' });
    expect(lightHost).toContain('.r-x572qd');
    expect(lightHost).toContain(
      `background-color: var(--fs-surface-bg, ${mocha.surface}) !important;`,
    );
    expect(lightHost).toContain(`--tw-gradient-from: ${mocha.surface} !important;`);
    expect(lightHost).not.toContain('--tw-gradient-from: var(--fs-surface-bg');

    const darkHost = compileAdaptiveRootCss(document, warmPaper, { hostScheme: 'dark' });
    expect(darkHost).toContain('.dark-row-hover');
    expect(darkHost).toContain(
      `background-color: var(--fs-surface-bg, ${warmPaper.surface}) !important;`,
    );

    // Flat palette (`background === surface`): canvas-tier host rules must never bind through
    // `--fs-surface-bg`, otherwise resting canvas wrappers inside popups look permanently hovered.
    const flatOled = { ...mocha, background: '#000000', surface: '#000000' };
    const flatOut = compileAdaptiveRootCss(document, flatOled, { hostScheme: 'light' });
    expect(flatOut).toMatch(/\.r-canvas-white[^{]*\{\s*background-color: #000000 !important;/);
    expect(flatOut).toMatch(
      /\.r-x572qd[^{]*\{\s*background-color: var\(--fs-surface-bg, #000000\) !important;/,
    );
  });

  it('keeps inset bubble and reply background tokens distinct from palette.surface on both light and dark hosts', () => {
    const style = document.createElement('style');
    style.textContent = `
      :root, .__fb-light-mode {
        --messenger-card-background: #FFFFFF;
        --chat-incoming-message-bubble-background-color: #F0F0F0;
        --messenger-reply-background: #F0F2F5;
        --chat-outgoing-message-bubble-background-color: transparent;
        --chat-replied-message-background-color: rgba(0, 0, 0, .03);
      }
      .__fb-dark-mode {
        --messenger-card-background: #242526;
        --chat-incoming-message-bubble-background-color: #303030;
        --messenger-reply-background: #18191A;
        --chat-outgoing-message-bubble-background-color: transparent;
        --chat-replied-message-background-color: rgba(255, 255, 255, .12);
      }
    `;
    document.head.append(style);

    const fbRoots = [':root', ':root.__fb-light-mode', ':root.__fb-dark-mode'];
    const lightCss = compileAdaptiveRootCss(document, warmPaper, {
      hostScheme: 'light',
      rootSelectors: fbRoots,
    });
    expect(lightCss).toContain(
      `--chat-incoming-message-bubble-background-color: ${warmPaper.surfaceAlt} !important;`,
    );
    expect(lightCss).toContain(`--messenger-reply-background: ${warmPaper.surfaceAlt} !important;`);
    expect(lightCss).not.toContain('--chat-outgoing-message-bubble-background-color:');
    expect(lightCss).toContain('--chat-replied-message-background-color: rgb(');

    const darkCss = compileAdaptiveRootCss(document, mocha, {
      hostScheme: 'dark',
      rootSelectors: fbRoots,
    });
    expect(darkCss).toContain(
      `--chat-incoming-message-bubble-background-color: ${mocha.surfaceAlt} !important;`,
    );
    expect(darkCss).toContain(`--messenger-card-background: ${mocha.surface} !important;`);
    expect(darkCss).not.toContain('--chat-outgoing-message-bubble-background-color:');
  });
});
