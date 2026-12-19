import { afterEach, describe, expect, it, vi } from 'vitest';
import { OWN_ATTR } from '../core/surface';
import { FIBER_PREFIX, inspectReactElementStructure } from '../engines/react';
import { extractElementForensics, parsePageWorldTrace } from './element-forensics';
import { pickElementForDiagnostics } from './element-picker';
import { createDiagnosticsHub } from './hub';

afterEach(() => {
  document.body.replaceChildren();
  document.head.replaceChildren();
  vi.restoreAllMocks();
});

describe('Phase 2 Element Forensics & Picker', () => {
  it('enforces strict allowlist with zero PII leakage across attributes, text, URLs, and inline styles', () => {
    const wrapper = document.createElement('div');
    wrapper.setAttribute('role', 'article');
    wrapper.setAttribute('data-testid', 'tweet');
    wrapper.setAttribute('data-index', '3');

    const hostile = document.createElement('div');
    hostile.setAttribute('data-testid', 'useravatar-container-987654321');
    hostile.setAttribute('data-pagelet', 'FeedUnit_pfbid02SecretPostId');
    hostile.setAttribute('data-feed-sanity-post-id', 'pfbid02RawFacebookStoryTokenXYZ');
    hostile.setAttribute('aria-label', 'Message from Jane Doe (jane.doe@example.com)');
    hostile.setAttribute('href', 'https://private.example/users/jane.doe?token=supersecret');
    hostile.setAttribute('src', 'https://cdn.example/avatar/987654321.jpg');
    hostile.setAttribute(
      'style',
      '--chat-composer-bg: url(https://cdn.example/secret-bg.png); --author-name: "Jane Doe"; background-color: rgb(30, 30, 30); color: rgb(240, 240, 240);',
    );
    hostile.className = 'msg-bubble useravatar-container-987654321 bg-card';
    hostile.textContent = 'Hey Jane Doe, call 5551234567 or email jane.doe@example.com!';

    const badge = document.createElement('span');
    badge.setAttribute('aria-label', 'Sponsored');
    badge.textContent = 'Sponsored';
    hostile.append(badge);
    wrapper.append(hostile);
    document.body.append(wrapper);

    const hub = createDiagnosticsHub();
    hub.registerItemInspector('feed', (el) =>
      wrapper.contains(el)
        ? {
            scope: 'feed',
            flags: { isAd: true, isSponsored: true },
            hideReason: 'ad',
            matchedCustomRuleCount: 0,
            hasHiddenAttr: null,
          }
        : null,
    );

    const card = extractElementForensics(hostile, {
      point: { x: 120, y: 240 },
      hub,
      locators: [
        {
          name: 'tweet',
          mode: 'any',
          optional: false,
          overridden: false,
          lookups: 5,
          found: 5,
          strategies: [
            {
              selector: '[data-testid="tweet"]',
              seen: '2026-01',
              state: 'ready',
              lookups: 5,
              found: 5,
              errors: 0,
              lastFound: Date.now(),
            },
          ],
        },
      ],
    });

    // Safe structural signals preserved.
    expect(card.pickedAtViewport).toEqual({ x: 120, y: 240 });
    expect(card.target.tag).toBe('div');
    expect(card.target.testId).toBeUndefined(); // rejected by SENSITIVE_ATTR_PATTERN
    expect(card.target.pagelet).toBeUndefined(); // rejected (pfbid)
    expect(card.target.inlineCssVarNames).toEqual(['--chat-composer-bg', '--author-name']);
    expect(card.target.fsAttrs?.['data-feed-sanity-post-id']).toBe('<present>');
    expect(card.styles.cssVars['--author-name']).toBeUndefined();
    expect(card.target.safeClasses).toEqual(['msg-bubble', 'bg-card']);
    expect(card.target.safeAriaLabel).toMatch(/^\[redacted: \d+ chars\]$/);
    expect(card.target.textSummary).toMatch(/^\[text: \d+ chars, \d+w\]$/);
    expect(card.localSubtree[0]?.safeAriaLabel).toBe('sponsored');
    expect(card.localSubtree[0]?.textSummary).toBe('keyword:"sponsored"');
    expect(card.ancestors[0]?.testId).toBe('tweet');
    expect(card.ancestors[0]?.dataIndex).toBe('3');
    expect(card.matchingLocators).toEqual(['tweet']);
    expect(card.trackedItemVerdict?.hideReason).toBe('ad');

    // ZERO personal data anywhere in serialized output.
    const serialized = JSON.stringify(card);
    expect(serialized).not.toContain('Jane Doe');
    expect(serialized).not.toContain('jane.doe');
    expect(serialized).not.toContain('987654321');
    expect(serialized).not.toContain('5551234567');
    expect(serialized).not.toContain('pfbid02');
    expect(serialized).not.toContain('private.example');
    expect(serialized).not.toContain('secret-bg.png');
    expect(serialized).not.toContain('supersecret');
  });

  it('computes OKLCH bgDeltaL (exposing invisible bubbles), WCAG contrast, Shadow boundaries, and @layer CSS rule provenance', () => {
    const styleEl = document.createElement('style');
    styleEl.id = 'feed_sanity_theme';
    styleEl.textContent = `
      .bubble-flat { background-color: rgb(24, 24, 27) !important; color: rgb(244, 244, 245); }
      .bubble-visible { background-color: rgb(63, 63, 70); color: rgb(250, 250, 250); }
    `;
    document.head.append(styleEl);

    // Also simulate a real browser CSSLayerBlockRule on adoptedStyleSheets.
    const origAdopted = document.adoptedStyleSheets;
    const fakeLayerRule = {
      name: 'fs-mapping',
      cssRules: [
        {
          selectorText: '.bubble-flat',
          style: {
            getPropertyValue: (p: string) => (p === 'background-color' ? 'var(--fs-surface)' : ''),
            getPropertyPriority: (p: string) => (p === 'background-color' ? 'important' : ''),
          },
        },
      ],
    };
    Object.defineProperty(document, 'adoptedStyleSheets', {
      value: [{ ownerNode: null, cssRules: [fakeLayerRule] }],
      configurable: true,
    });

    const chatPane = document.createElement('div');
    chatPane.style.backgroundColor = 'rgb(24, 24, 27)';

    const flatBubble = document.createElement('div');
    flatBubble.className = 'bubble-flat';
    flatBubble.style.backgroundColor = 'rgb(24, 24, 27)';
    flatBubble.style.color = 'rgb(244, 244, 245)';

    const visibleBubble = document.createElement('div');
    visibleBubble.className = 'bubble-visible';
    visibleBubble.style.backgroundColor = 'rgb(63, 63, 70)';
    visibleBubble.style.color = 'rgb(250, 250, 250)';

    chatPane.append(flatBubble, visibleBubble);
    document.body.append(chatPane);

    try {
      const flatCard = extractElementForensics(flatBubble, { point: { x: 10, y: 10 } });
      expect(flatCard.styles.bgDeltaL).toBe(0);
      expect(flatCard.styles.textContrastRatio).toBeGreaterThan(12);
      expect(
        flatCard.winningRules.some(
          (r) =>
            r.source === 'feed_sanity_theme' &&
            r.property === 'background-color' &&
            r.important === true,
        ),
      ).toBe(true);
      expect(
        flatCard.winningRules.some(
          (r) => r.layer === 'fs-mapping' && r.value === 'var(--fs-surface)' && r.important,
        ),
      ).toBe(true);

      const visibleCard = extractElementForensics(visibleBubble, { point: { x: 10, y: 40 } });
      expect(visibleCard.styles.bgDeltaL).toBeGreaterThan(0.1);
    } finally {
      Object.defineProperty(document, 'adoptedStyleSheets', {
        value: origAdopted,
        configurable: true,
      });
    }

    // Shadow DOM boundary climbing marks `shadowBoundary: 'open'` AND `findMatchingLocators` pierces Shadow DOM.
    const shadowHost = document.createElement('div');
    shadowHost.setAttribute('data-testid', 'shreddit-post');
    const sr = shadowHost.attachShadow({ mode: 'open' });
    const inner = document.createElement('span');
    sr.append(inner);
    document.body.append(shadowHost);

    const shadowCard = extractElementForensics(inner, {
      point: { x: 5, y: 5 },
      locators: [
        {
          name: 'reddit-post',
          mode: 'any',
          optional: false,
          overridden: false,
          lookups: 1,
          found: 1,
          strategies: [
            {
              selector: '[data-testid="shreddit-post"]',
              seen: '2026-01',
              state: 'ready',
              lookups: 1,
              found: 1,
              errors: 0,
              lastFound: Date.now(),
            },
          ],
        },
      ],
    });
    expect(shadowCard.ancestors[0]?.shadowBoundary).toBe('open');
    expect(shadowCard.ancestors[0]?.testId).toBe('shreddit-post');
    expect(shadowCard.matchingLocators).toEqual(['reddit-post']);
  });

  it('captures surface slot matches, prioritized winning-rule CSS vars, parentIdx, safeTitle, and adAttrNames', () => {
    const style = document.createElement('style');
    style.id = 'feed_sanity_theme';
    style.textContent =
      '.bubble { background-color: var(--chat-incoming-bubble-bg); border-color: rgb(60, 60, 65); }';
    document.head.append(style);

    const outerCard = document.createElement('div');
    outerCard.className = 'fs-card';
    const bubble = document.createElement('div');
    bubble.className = 'fs-card bubble';
    bubble.style.setProperty('--chat-incoming-bubble-bg', 'rgb(36, 37, 38)');
    bubble.style.backgroundImage =
      'linear-gradient(rgb(1,2,3), url("https://secret.example/x.png"))';
    bubble.setAttribute('data-ad-slot', 'secret-value-not-collected');
    bubble.setAttribute('data-ad-rendering-role', 'story_message');
    bubble.setAttribute('data-slot', 'card-title');
    bubble.setAttribute('data-address', '123-main');
    bubble.setAttribute('data-ad-campaign-987654321', 'x');
    bubble.setAttribute('title', 'sponsored-content');

    const childWrap = document.createElement('div');
    const grandChild = document.createElement('span');
    grandChild.textContent = 'Sponsored';
    childWrap.append(grandChild);
    bubble.append(childWrap);
    outerCard.append(bubble);
    document.body.append(outerCard);

    const card = extractElementForensics(bubble, {
      point: { x: 10, y: 10 },
      themeMapping: {
        site: 'facebook',
        rootSelectors: [':root'],
        surfaces: {
          leafCards: ['.fs-card'],
          columnAlphaScale: 0.9,
          feedHoverStyle: 'card',
          extraRevealCss: () => '',
        },
      } as unknown as NonNullable<Parameters<typeof extractElementForensics>[1]['themeMapping']>,
    });

    expect(card.matchedSurfaceSlots).toEqual(['leafCards']);
    expect(card.ancestorSurfaceSlots).toEqual(['leafCards']);
    expect(card.styles.cssVars['--chat-incoming-bubble-bg']).toBe('rgb(36, 37, 38)');
    expect(card.styles.backgroundImage).toContain('url(<redacted>)');
    expect(card.styles.backgroundImage).not.toContain('secret.example');
    expect(card.target.safeTitle).toBe('sponsored-content');
    expect(card.target.adAttrNames).toEqual(['data-ad-slot']);
    expect(JSON.stringify(card)).not.toContain('secret-value-not-collected');
    expect(card.localSubtree[0]?.parentIdx).toBe(-1);
    expect(card.localSubtree[1]?.parentIdx).toBe(0);
  });

  it('extracts keys-only React fiber traces with zero prop values or PII', () => {
    const el = document.createElement('div');
    function FeedStoryCard() {
      return null;
    }
    function SponsoredWrapper() {
      return null;
    }
    (el as unknown as Record<string, unknown>)[`${FIBER_PREFIX}test`] = {
      type: FeedStoryCard,
      memoizedProps: {
        authorName: 'Jane Doe',
        text: 'Secret user message',
        sponsored_data: { ad_id: '999999999', advertiser: 'Secret Corp' },
      },
      return: {
        type: SponsoredWrapper,
        memoizedProps: { isSponsored: true, userEmail: 'jane@example.com' },
        return: null,
      },
    };

    const trace = inspectReactElementStructure(el);
    expect(trace).toEqual({
      componentChain: [
        { depth: 0, name: 'FeedStoryCard' },
        { depth: 1, name: 'SponsoredWrapper' },
      ],
      adSchemaKeysPresent: ['ad_id', 'isSponsored', 'sponsored_data'],
    });
    const raw = JSON.stringify(trace);
    expect(raw).not.toContain('Jane Doe');
    expect(raw).not.toContain('Secret');
    expect(raw).not.toContain('999999999');
    expect(raw).not.toContain('jane@example.com');

    // `parsePageWorldTrace` enforces AD_SCHEMA_KEY_ALLOWLIST strictly, deduplicates, and clamps depth.
    expect(
      parsePageWorldTrace({
        componentChain: [
          { depth: 0, name: 'ValidComponent' },
          { depth: 999, name: 'ClampedComponent' },
          { depth: 1, name: 'bad name with https://evil.test' },
        ],
        adSchemaKeysPresent: [
          'sponsored_data',
          'sponsored_data',
          'promotedContent',
          'not_an_allowed_key',
          'bad key!',
        ],
      }),
    ).toEqual({
      componentChain: [
        { depth: 0, name: 'ValidComponent' },
        { depth: 15, name: 'ClampedComponent' },
      ],
      adSchemaKeysPresent: ['promotedContent', 'sponsored_data'],
    });
  });

  it('mounts Shadow-DOM element picker, picks host element on click, and cancels on Escape', async () => {
    const target = document.createElement('div');
    target.setAttribute('data-testid', 'leaked-ad-slot');
    document.body.append(target);

    const origEfp = document.elementsFromPoint;
    document.elementsFromPoint = () => [target, document.body];

    try {
      const pickPromise = pickElementForDiagnostics(document);
      const overlay = document.querySelector(`[${OWN_ATTR}="element-picker"]`);
      expect(overlay).not.toBeNull();
      expect(overlay?.shadowRoot).not.toBeNull();

      document.dispatchEvent(new MouseEvent('click', { clientX: 50, clientY: 60, bubbles: true }));
      const picked = await pickPromise;
      expect(picked).toEqual({ element: target, x: 50, y: 60 });
      expect(document.querySelector(`[${OWN_ATTR}="element-picker"]`)).toBeNull();

      // Escape cancels cleanly and removes overlay.
      const cancelPromise = pickElementForDiagnostics(document);
      expect(document.querySelector(`[${OWN_ATTR}="element-picker"]`)).not.toBeNull();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(await cancelPromise).toBeNull();
      expect(document.querySelector(`[${OWN_ATTR}="element-picker"]`)).toBeNull();

      // AbortSignal cancels cleanly and removes overlay; pointerdown on host is suppressed.
      const abortCtrl = new AbortController();
      const abortPromise = pickElementForDiagnostics(document, abortCtrl.signal);
      let hostGotPointerDown = false;
      target.addEventListener('pointerdown', () => {
        hostGotPointerDown = true;
      });
      target.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
      expect(hostGotPointerDown).toBe(false);
      abortCtrl.abort();
      expect(await abortPromise).toBeNull();
      expect(document.querySelector(`[${OWN_ATTR}="element-picker"]`)).toBeNull();
      expect(document.querySelector('#feed_sanity_picker_cursor')).toBeNull();
    } finally {
      document.elementsFromPoint = origEfp;
    }
  });

  it('supports ArrowUp/ArrowDown stepping, Enter confirm, [ / ] layer cycling, HUD top-edge auto-dodge, and 3s delayed capture', async () => {
    const outer = document.createElement('section');
    outer.setAttribute('role', 'article');
    const middle = document.createElement('div');
    const inner = document.createElement('span');
    const behind = document.createElement('aside');
    middle.append(inner);
    outer.append(middle);
    document.body.append(outer, behind);

    const origEfp = document.elementsFromPoint;
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    };
    document.elementsFromPoint = () => [inner, behind, document.body];

    try {
      // Hover near top edge (y < 88) docks HUD to bottom; ArrowUp steps to parent; ArrowDown steps back; Enter confirms.
      const stepPromise = pickElementForDiagnostics(document);
      const overlay = document.querySelector(`[${OWN_ATTR}="element-picker"]`);
      const hud = overlay?.shadowRoot?.querySelector('.fs-pick-hud');
      expect(document.querySelector('#feed_sanity_picker_cursor')).not.toBeNull();

      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 40, clientY: 20 }));
      expect(hud?.getAttribute('data-dock')).toBe('bottom');
      // Moving across top center keeps HUD docked at bottom (no chase bug).
      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 500, clientY: 20 }));
      expect(hud?.getAttribute('data-dock')).toBe('bottom');

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      const stepped = await stepPromise;
      expect(stepped?.element).toBe(middle);
      expect(document.querySelector('#feed_sanity_picker_cursor')).toBeNull();

      // Layer cycling (`]`) picks element behind the top hit.
      const layerPromise = pickElementForDiagnostics(document);
      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 40, clientY: 200 }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
      document.dispatchEvent(new MouseEvent('click', { clientX: 40, clientY: 200, bubbles: true }));
      const layered = await layerPromise;
      expect(layered?.element).toBe(behind);

      // 3s delay button yields clicks & non-Escape keys for 3 seconds, then captures target under last pointer.
      vi.useFakeTimers();
      try {
        const delayPromise = pickElementForDiagnostics(document);
        const delayOverlay = document.querySelector(`[${OWN_ATTR}="element-picker"]`);
        const buttons = [...(delayOverlay?.shadowRoot?.querySelectorAll('button') ?? [])];
        const delayBtn = buttons.find((b) => b.textContent === '3s delay');
        expect(delayBtn).toBeTruthy();

        document.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 220 }));
        delayBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
        expect(delayBtn!.getAttribute('data-active')).toBe('true');

        // Enter during 3s delay must NOT finish picker early so user can open keyboard menus.
        let resolvedEarly = false;
        void delayPromise.then(() => {
          resolvedEarly = true;
        });
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await Promise.resolve();
        expect(resolvedEarly).toBe(false);

        await vi.advanceTimersByTimeAsync(3000);
        const delayed = await delayPromise;
        expect(delayed?.element).toBe(inner);
      } finally {
        vi.useRealTimers();
      }
    } finally {
      document.elementsFromPoint = origEfp;
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  it('marks only direct shadow-boundary crossings in localSubtree so nested light children do not inherit shadowBoundary', () => {
    const host = document.createElement('div');
    const sr = host.attachShadow({ mode: 'open' });
    const link = document.createElement('a');
    const label = document.createElement('span');
    label.textContent = 'Sponsored';
    link.append(label);
    sr.append(link);
    document.body.append(host);

    const card = extractElementForensics(host, { point: { x: 10, y: 10 } });
    expect(card.localSubtree[0]?.tag).toBe('a');
    expect(card.localSubtree[0]?.shadowBoundary).toBe('open');
    expect(card.localSubtree[0]?.parentIdx).toBe(-1);
    expect(card.localSubtree[1]?.tag).toBe('span');
    expect(card.localSubtree[1]?.shadowBoundary).toBeUndefined();
    expect(card.localSubtree[1]?.parentIdx).toBe(0);
  });

  it('climbs beyond 12 wrapper divs to include the nearest semantic landmark ancestor', () => {
    const article = document.createElement('div');
    article.setAttribute('role', 'article');
    article.setAttribute('data-testid', 'deep-fb-post');
    let cur: HTMLElement = article;
    for (let i = 0; i < 16; i++) {
      const wrapper = document.createElement('div');
      cur.append(wrapper);
      cur = wrapper;
    }
    const leaf = document.createElement('span');
    cur.append(leaf);
    document.body.append(article);

    const card = extractElementForensics(leaf, { point: { x: 10, y: 10 } });
    expect(card.ancestors.length).toBe(13);
    expect(card.ancestors.at(-1)?.role).toBe('article');
    expect(card.ancestors.at(-1)?.testId).toBe('deep-fb-post');
  });
});
