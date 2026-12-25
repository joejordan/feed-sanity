import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDomEnvironment } from '../dom-env';
import { Scope } from '../scope';
import { OVERLAY_ATTR, SHELL_ATTR } from '../surface';
import {
  createThemeHealer,
  HEAL_BG_ATTR,
  HEAL_BORDER_ATTR,
  HEAL_FG_ATTR,
  HEAL_RING_ATTR,
  HEAL_SVG_ATTR,
  HEALER_STYLE_ID,
} from './healer';
import { findThemePreset } from './presets';
import { extractDynamicPreserveAttrs, splitMediaPreserveSelectors } from './types';

const warmPaper = findThemePreset('warm-paper')!.palette;
const crimsonVelvet = findThemePreset('crimson-velvet')!.palette;
const midnight = findThemePreset('midnight-slate')!.palette;

describe('core/theming/healer', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.body.style.backgroundColor = '';
    document.documentElement.style.removeProperty('--fs-reveal-canvas');
  });

  it('heals inline dark surfaces and light-on-light text in real time, preserves compact CTAs, and reverts cleanly', () => {
    document.body.style.backgroundColor = warmPaper.background;
    document.body.innerHTML = `
      <div id="dark-popup" role="dialog" style="background-color: rgb(22, 24, 28); color: rgb(231, 233, 234);">
        <span id="washed-text" style="color: rgb(231, 233, 234);">Popup text</span>
      </div>
      <div id="light-on-light" style="background-color: rgb(244, 239, 230);">
        <span id="bio-span" style="color: rgb(231, 233, 234);">Unreadable bio</span>
      </div>
      <button id="cta-pill" type="button" style="background-color: rgb(15, 20, 25); color: rgb(255, 255, 255);">
        Follow
      </button>
    `;
    const cta = document.querySelector('#cta-pill') as HTMLElement;
    cta.getBoundingClientRect = () => new DOMRect(0, 0, 90, 36);

    const env = createDomEnvironment({ pierceShadow: true });
    const scope = new Scope();
    const healer = createThemeHealer(env, scope);

    healer.setPalette(warmPaper);
    const count = healer.healNow();
    expect(count).toBeGreaterThanOrEqual(2);

    // Opposite-polarity dark popup healed to light surface AND its light child text
    // healed in the SAME pass via planned `bgCache` seeding; light-on-light bio healed too.
    const popup = document.querySelector('#dark-popup') as HTMLElement;
    const washedText = document.querySelector('#washed-text') as HTMLElement;
    const bioSpan = document.querySelector('#bio-span') as HTMLElement;
    expect(popup.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(washedText.getAttribute(HEAL_FG_ATTR)).toBe('text');
    expect(bioSpan.getAttribute(HEAL_FG_ATTR)).toBe('text');
    const healerStyle = document.querySelector(`#${HEALER_STYLE_ID}`);
    expect(healerStyle).not.toBeNull();
    expect(healerStyle?.textContent).toContain(
      `:is(a, button, [role="button"]):hover:not(:disabled, [aria-disabled="true"])[${HEAL_BG_ATTR}="accent"]`,
    );
    expect(healerStyle?.textContent).toContain(
      `:is(a, button, [role="button"]):hover:not(:disabled, [aria-disabled="true"])[${HEAL_BG_ATTR}="surface"]`,
    );

    // Compact high-contrast CTA pill is intentionally preserved.
    expect(cta.hasAttribute(HEAL_BG_ATTR)).toBe(false);

    // Resetting to Site Default cleanly removes all heal attributes and styles.
    healer.setPalette(null);
    expect(popup.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(bioSpan.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(document.querySelector(`#${HEALER_STYLE_ID}`)).toBeNull();

    scope.dispose();
    env.dispose();
  });

  it('heals chromatic low-contrast links and nasty custom themes using contrast-light/contrast-dark fallbacks', () => {
    // Nasty custom theme: bright lime background with unreadable yellow text & blue link.
    const nastyPalette = {
      ...warmPaper,
      colorScheme: 'light' as const,
      background: '#d9f99d',
      surface: '#bef264',
      surfaceAlt: '#a3e635',
      text: '#fef08a', // terrible contrast on lime!
      textMuted: '#fde047',
      accent: '#22c55e',
    };
    document.body.style.backgroundColor = nastyPalette.background;
    document.body.innerHTML = `
      <div id="card" style="background-color: #bef264;">
        <p id="bad-text" style="color: #fef08a;">Unreadable custom text</p>
        <a id="bad-link" href="#" style="color: #86efac;">Unreadable chromatic link</a>
      </div>
    `;

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope);
    healer.setPalette(nastyPalette);

    const healed = healer.healNow();
    expect(healed).toBeGreaterThanOrEqual(2);
    expect(document.querySelector('#bad-text')?.getAttribute(HEAL_FG_ATTR)).toBe('contrast-dark');
    expect(document.querySelector('#bad-link')?.getAttribute(HEAL_FG_ATTR)).toBe('contrast-dark');
    // Native `@layer fs-healer` beats site-mapping `!important` rules cleanly without repeated-attribute hacks.
    const healerCss = document.querySelector(`#${HEALER_STYLE_ID}`)?.textContent ?? '';
    expect(healerCss).toContain('@layer fs-healer');
    expect(healerCss).toContain(`[${HEAL_FG_ATTR}="contrast-dark"]`);
    expect(healerCss).not.toContain(`[${HEAL_FG_ATTR}="contrast-dark"][${HEAL_FG_ATTR}]`);

    // SVG icon nodes are skipped cleanly and never stamped with heal attributes.
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.setAttribute('style', 'color: #fef08a; background-color: #111111;');
    svg.append(path);
    document.body.append(svg);
    healer.healNow();
    expect(svg.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(svg.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(path.hasAttribute(HEAL_FG_ATTR)).toBe(false);

    scope.dispose();
    env.dispose();
  });

  it('heals dynamically inserted Shadow DOM elements and avoids bgCache poisoning when background resists override', async () => {
    const env = createDomEnvironment({ pierceShadow: true });
    const scope = new Scope();
    const healer = createThemeHealer(env, scope);
    healer.setPalette(findThemePreset('midnight-slate')!.palette);

    // 1. Late-inserted dark-on-light node inside an open ShadowRoot heals automatically via Shadow MutationObserver.
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    document.body.append(host);
    await new Promise((r) => setTimeout(r, 25));

    const latePopup = document.createElement('div');
    latePopup.style.cssText = 'background-color: rgb(255, 255, 255); color: rgb(20, 20, 20);';
    latePopup.textContent = 'Late shadow card';
    shadow.append(latePopup);

    await vi.waitFor(() => expect(latePopup.getAttribute(HEAL_BG_ATTR)).toBe('surface'));

    // 2. When an element already has `data-fs-heal-bg="surface"` yet computed bg stays white
    //    (e.g. inline `!important`), descendant text heals against the true white backdrop (`contrast-dark`).
    const stubborn = document.createElement('div');
    stubborn.setAttribute(HEAL_BG_ATTR, 'surface');
    stubborn.style.cssText = 'background-color: rgb(255, 255, 255) !important;';
    const washed = document.createElement('span');
    washed.style.cssText = 'color: rgb(230, 237, 247);';
    washed.textContent = 'Light text on stubborn white';
    stubborn.append(washed);
    document.body.append(stubborn);

    healer.healNow();
    expect(washed.getAttribute(HEAL_FG_ATTR)).toBe('contrast-dark');

    scope.dispose();
    env.dispose();
  });

  it('schedules flush slices via requestIdleCallback when available and cancels them on dispose', () => {
    const callbacks = new Map<number, IdleRequestCallback>();
    let nextId = 1;
    const reqIdle = vi.fn((cb: IdleRequestCallback) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    });
    const cancelIdle = vi.fn((id: number) => {
      callbacks.delete(id);
    });
    vi.stubGlobal('requestIdleCallback', reqIdle);
    vi.stubGlobal('cancelIdleCallback', cancelIdle);

    try {
      document.body.style.backgroundColor = warmPaper.background;
      document.body.innerHTML =
        '<div id="idle-card" style="background-color: rgb(22, 24, 28);">Dark card</div>';

      const env = createDomEnvironment();
      const scope = new Scope();
      const healer = createThemeHealer(env, scope);

      healer.setPalette(warmPaper);
      expect(reqIdle).toHaveBeenCalledTimes(1);

      // Disposing cancels any pending idle callback cleanly.
      scope.dispose();
      expect(cancelIdle).toHaveBeenCalledTimes(1);
      expect(callbacks.size).toBe(0);
      env.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('heals a large page in a few forced slices when the host never goes idle', () => {
    let pending: IdleRequestCallback | undefined;
    let timeout: number | undefined;
    vi.stubGlobal('requestIdleCallback', (cb: IdleRequestCallback, opts?: IdleRequestOptions) => {
      pending = cb;
      timeout = opts?.timeout;
      return 1;
    });
    vi.stubGlobal('cancelIdleCallback', vi.fn());
    // At 0.05 ms per element the 8 ms budget covers about 160 elements, so the 80-element cap of
    // an idle slice would need four slices here.
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      now += 0.05;
      return now;
    });

    try {
      const rows = '<p style="background-color: rgb(255, 255, 255);">Row</p>'.repeat(300);
      document.body.innerHTML = `${rows}<div id="late-panel" style="background-color: rgb(255, 255, 255);">Panel</div>`;
      const env = createDomEnvironment();
      const scope = new Scope();
      const healer = createThemeHealer(env, scope);
      healer.setPalette(midnight);
      expect(timeout).toBeLessThanOrEqual(100);

      let slices = 0;
      while (pending && slices < 50) {
        const run = pending;
        pending = undefined;
        run({ didTimeout: true, timeRemaining: () => 0 });
        slices++;
      }
      expect(document.querySelector('#late-panel')?.getAttribute(HEAL_BG_ATTR)).toBe('surface');
      expect(slices).toBeLessThanOrEqual(3);

      scope.dispose();
      env.dispose();
    } finally {
      clock.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('never stamps opaque heal backgrounds on transparentShell wrappers while a Studio backdrop is active and strips stale shell heals', () => {
    const darkPalette = findThemePreset('miami-sunset')!.palette;
    document.body.innerHTML = `
      <div id="react-root">
        <div id="shell-wrap" style="background-color: rgb(255, 255, 255);">
          <div id="auto-shell-wrap" style="background-color: rgb(255, 255, 255);">
            <div id="inner-card" style="background-color: rgb(255, 255, 255);">Card</div>
          </div>
        </div>
      </div>
    `;

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope, {
      transparentShellSelectors: ['#react-root', '#react-root > div'],
    });

    // Without a Studio backdrop, both wrappers get healed as usual.
    healer.setPalette(darkPalette);
    healer.healNow();
    const shellWrap = document.querySelector('#shell-wrap') as HTMLElement;
    const autoShellWrap = document.querySelector('#auto-shell-wrap') as HTMLElement;
    const innerCard = document.querySelector('#inner-card') as HTMLElement;
    expect(shellWrap.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(autoShellWrap.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(innerCard.getAttribute(HEAL_BG_ATTR)).toBe('surface');

    // Marking an ancestor with universal SHELL_ATTR + enabling a Studio backdrop strips stale
    // HEAL_BG_ATTR from both selector-based and SHELL_ATTR wrappers while cards stay healed.
    autoShellWrap.setAttribute(SHELL_ATTR, '');
    healer.setBackdropActive(true);
    expect(shellWrap.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(autoShellWrap.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(innerCard.getAttribute(HEAL_BG_ATTR)).toBe('surface');

    healer.healNow();
    expect(shellWrap.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(autoShellWrap.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(innerCard.getAttribute(HEAL_BG_ATTR)).toBe('surface');

    // Turning the Studio backdrop back off (and clearing SHELL_ATTR) allows wrappers to heal again cleanly.
    autoShellWrap.removeAttribute(SHELL_ATTR);
    healer.setBackdropActive(false);
    healer.healNow();
    expect(shellWrap.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(autoShellWrap.getAttribute(HEAL_BG_ATTR)).toBe('surface');

    // Disposing the healer stops reacting to subsequent mutations in connected open ShadowRoots.
    const shadowHost = document.createElement('div');
    const shadow = shadowHost.attachShadow({ mode: 'open' });
    document.body.append(shadowHost);
    scope.dispose();
    const afterDispose = document.createElement('div');
    afterDispose.style.cssText = 'background-color: rgb(255, 255, 255); color: rgb(20, 20, 20);';
    afterDispose.textContent = 'Post-dispose node';
    shadow.append(afterDispose);
    expect(afterDispose.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    env.dispose();
  });

  it('defers mutation-driven healing briefly (~120ms) and cancels pending deferral on dispose', async () => {
    vi.useFakeTimers();
    const reqIdle = vi.fn((cb: IdleRequestCallback) => {
      cb({ didTimeout: false, timeRemaining: () => 16 });
      return 1;
    });
    const cancelIdle = vi.fn();
    vi.stubGlobal('requestIdleCallback', reqIdle);
    vi.stubGlobal('cancelIdleCallback', cancelIdle);

    try {
      const darkPalette = findThemePreset('midnight-slate')!.palette;
      const env = createDomEnvironment();
      const scope = new Scope();
      const healer = createThemeHealer(env, scope);

      healer.setPalette(darkPalette);
      reqIdle.mockClear();

      // Appending a new node must NOT trigger immediate synchronous/next-tick healing.
      const added = document.createElement('div');
      added.style.cssText = 'background-color: rgb(255, 255, 255); color: rgb(20, 20, 20);';
      added.textContent = 'Dynamic popup';
      document.body.append(added);
      await Promise.resolve();

      await vi.advanceTimersByTimeAsync(80);
      expect(reqIdle).not.toHaveBeenCalled();
      expect(added.hasAttribute(HEAL_BG_ATTR)).toBe(false);

      // Once the 120ms deferral window elapses, healing runs.
      await vi.advanceTimersByTimeAsync(50);
      expect(reqIdle).toHaveBeenCalledTimes(1);
      expect(added.getAttribute(HEAL_BG_ATTR)).toBe('surface');

      // Disposing during the deferral window cancels the pending timeout cleanly.
      reqIdle.mockClear();
      const cancelled = document.createElement('div');
      cancelled.style.cssText = 'background-color: rgb(255, 255, 255); color: rgb(20, 20, 20);';
      cancelled.textContent = 'Cancelled before heal';
      document.body.append(cancelled);
      await Promise.resolve();

      scope.dispose();
      await vi.advanceTimersByTimeAsync(200);
      expect(reqIdle).not.toHaveBeenCalled();
      expect(cancelled.hasAttribute(HEAL_BG_ATTR)).toBe(false);
      env.dispose();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('heals ordinary dark-mode host buttons under a Light theme while keeping inverted light CTAs, and heals main content beyond 250 DOM nodes', async () => {
    document.body.style.backgroundColor = warmPaper.background;
    // Pad the left header with >300 DOM nodes so a naive 250-node walk from <body> would never reach <main>.
    const navSpam = Array.from({ length: 320 }, (_, i) => `<div id="nav-${i}"></div>`).join('');
    document.body.innerHTML = `
      <header role="banner">${navSpam}</header>
      <main role="main">
        <div id="deep-dark-card" style="background-color: rgb(22, 24, 28);">
          <span id="deep-light-text" style="color: rgb(231, 233, 234);">Tweet body</span>
        </div>
        <button id="dark-host-btn" type="button" style="background-color: rgb(22, 24, 28); color: rgb(231, 233, 234);">
          More
        </button>
        <button id="white-cta-btn" type="button" style="background-color: rgb(239, 243, 244); color: rgb(15, 20, 25);">
          Follow
        </button>
      </main>
    `;
    const darkBtn = document.querySelector('#dark-host-btn') as HTMLElement;
    const whiteBtn = document.querySelector('#white-cta-btn') as HTMLElement;
    darkBtn.getBoundingClientRect = () => new DOMRect(0, 0, 96, 36);
    whiteBtn.getBoundingClientRect = () => new DOMRect(0, 0, 96, 36);

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope);

    // On a natively dark host (`hostScheme: 'dark'`), switching to Warm Paper heals both deep <main>
    // cards AND ordinary dark-mode buttons (`#dark-host-btn`).
    healer.setPalette(warmPaper, 'dark');
    await vi.waitFor(() => {
      expect(document.querySelector('#deep-dark-card')?.getAttribute(HEAL_BG_ATTR)).toBe('surface');
      expect(document.querySelector('#deep-light-text')?.getAttribute(HEAL_FG_ATTR)).toBe('text');
      expect(darkBtn.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    });

    // On a natively light host (`hostScheme: 'light'`), the same dark pill is an intentional
    // inverted CTA (its dark bg opposes `hostScheme === 'light'`) and must be preserved.
    healer.setPalette(warmPaper, 'light');
    healer.healNow();
    expect(darkBtn.hasAttribute(HEAL_BG_ATTR)).toBe(false);

    // On a natively dark host under a Dark theme (`crimsonVelvet`), an inverted white Follow CTA
    // (`isOppositePolarityNeutral === true`, bg polarity `'light' !== 'dark'`) is preserved.
    document.body.style.backgroundColor = crimsonVelvet.background;
    healer.setPalette(crimsonVelvet, 'dark');
    healer.healNow();
    expect(whiteBtn.hasAttribute(HEAL_BG_ATTR)).toBe(false);

    scope.dispose();
    env.dispose();
  });

  it('attaches zero DOM or Shadow DOM watchers on Site Default and releases them when reset to null', () => {
    const env = createDomEnvironment({ pierceShadow: true });
    const watchTreeSpy = vi.spyOn(env.watcher, 'watchTree');
    const shadowSpy = vi.spyOn(env, 'onShadowRoot');
    const scope = new Scope();
    const healer = createThemeHealer(env, scope);

    // Zero observers while palette is null (Site Default).
    expect(watchTreeSpy).not.toHaveBeenCalled();
    expect(shadowSpy).not.toHaveBeenCalled();

    healer.setPalette(warmPaper);
    expect(watchTreeSpy).toHaveBeenCalledTimes(1);
    // One for shadow healing watcher, one inside addStyleAcrossRoots for HEALER_STYLE_ID.
    expect(shadowSpy).toHaveBeenCalledTimes(2);

    // Resetting to Site Default releases watchers, and re-applying re-attaches them cleanly.
    healer.setPalette(null);
    healer.setPalette(crimsonVelvet);
    expect(watchTreeSpy).toHaveBeenCalledTimes(2);
    expect(shadowSpy).toHaveBeenCalledTimes(4);

    scope.dispose();
    env.dispose();
  });

  it('preserves nested inverted icon buttons on dark hosts, heals dark-on-dark monochrome SVG icons, and skips chromatic/avatar/disabled SVGs', () => {
    document.body.style.backgroundColor = midnight.background;
    document.body.innerHTML = `
      <div role="button" aria-label="Next photo" style="color: rgb(228, 230, 235);">
        <div id="next-circle" style="background-color: rgb(255, 255, 255); color: rgb(228, 230, 235);">
          <svg id="next-svg" width="24" height="24" fill="currentColor" style="color: rgb(8, 8, 9);">
            <defs><clipPath id="c"><rect width="24" height="24" fill="white"></rect></clipPath></defs>
            <path d="M9 5l7 7-7 7"></path>
          </svg>
        </div>
      </div>
      <a id="card-link" href="/post/1">
        <div id="card-badge" style="background-color: rgb(255, 255, 255); color: rgb(8, 8, 9);">Meta badge</div>
      </a>
      <div id="dark-btn" style="background-color: rgb(19, 25, 38);">
        <svg id="stroke-svg" width="20" height="20" fill="none" stroke="rgb(8, 8, 9)">
          <path d="M4 12h16"></path>
        </svg>
        <svg id="hitbox-svg" width="24" height="24">
          <rect width="24" height="24" fill="transparent"></rect>
          <path fill="rgb(8, 8, 9)" d="M4 12h16"></path>
        </svg>
        <svg id="figma-none-svg" width="24" height="24" fill="none">
          <path fill="rgb(8, 8, 9)" d="M4 12h16"></path>
        </svg>
        <svg id="spacer-stroke-svg" width="24" height="24">
          <rect width="24" height="24" fill="none"></rect>
          <path fill="none" stroke="rgb(8, 8, 9)" stroke-width="2" d="M5 12h14"></path>
        </svg>
        <svg id="group-stroke-svg" width="20" height="20" fill="none">
          <g fill="none" stroke="rgb(8, 8, 9)"><path d="M4 12h16"></path></g>
        </svg>
        <svg id="ext-grad-svg" width="20" height="20">
          <path fill="url(#external-grad)" d="M4 12h16"></path>
        </svg>
        <svg id="zero-stroke-svg" width="20" height="20">
          <path fill="rgb(8, 8, 9)" stroke="rgb(255, 0, 0)" stroke-width="0" d="M4 12h16"></path>
        </svg>
        <svg id="brand-svg" width="16" height="16" fill="currentColor" style="color: rgb(8, 102, 255);">
          <path d="M8 1l7 7-7 7-7-7z"></path>
        </svg>
        <svg id="multicolor-svg" width="20" height="20">
          <circle fill="rgb(8, 8, 9)" cx="10" cy="10" r="8"></circle>
          <path fill="rgb(255, 255, 255)" d="M6 10h8"></path>
        </svg>
        <svg id="avatar-svg" width="32" height="32">
          <image href="https://example.com/a.jpg" width="32" height="32"></image>
          <circle fill="rgb(8, 8, 9)" cx="16" cy="16" r="14"></circle>
        </svg>
      </div>
      <button id="disabled-btn" type="button" aria-disabled="true" style="background-color: rgb(19, 25, 38);">
        <svg id="disabled-svg" width="20" height="20" fill="currentColor" style="color: rgb(45, 50, 58);">
          <path d="M4 12h16"></path>
        </svg>
      </button>
    `;

    const nextCircle = document.querySelector('#next-circle') as HTMLElement;
    nextCircle.getBoundingClientRect = () => new DOMRect(0, 0, 48, 48);
    const cardLink = document.querySelector('#card-link') as HTMLElement;
    cardLink.getBoundingClientRect = () => new DOMRect(0, 0, 600, 320);
    const cardBadge = document.querySelector('#card-badge') as HTMLElement;
    cardBadge.getBoundingClientRect = () => new DOMRect(0, 0, 120, 28);
    const nextSvg = document.querySelector('#next-svg') as Element;
    const strokeSvg = document.querySelector('#stroke-svg') as Element;
    const hitboxSvg = document.querySelector('#hitbox-svg') as Element;
    const figmaNoneSvg = document.querySelector('#figma-none-svg') as Element;
    const spacerStrokeSvg = document.querySelector('#spacer-stroke-svg') as Element;
    const groupStrokeSvg = document.querySelector('#group-stroke-svg') as Element;
    const extGradSvg = document.querySelector('#ext-grad-svg') as Element;
    const zeroStrokeSvg = document.querySelector('#zero-stroke-svg') as Element;
    const brandSvg = document.querySelector('#brand-svg') as Element;
    const multicolorSvg = document.querySelector('#multicolor-svg') as Element;
    const avatarSvg = document.querySelector('#avatar-svg') as Element;
    const disabledBtn = document.querySelector('#disabled-btn') as HTMLElement;
    const disabledSvg = document.querySelector('#disabled-svg') as Element;

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope);

    // 1. On a dark host under a Dark theme, the nested 48x48 white photo-nav circle with a dark
    //    `<svg>` arrow (even with Figma `<defs><clipPath><rect fill="white"/>`) stays intact,
    //    while a compact white badge inside a large card-wrapping `<a>` IS healed.
    healer.setPalette(midnight, 'dark');
    healer.healNow();
    expect(nextCircle.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(nextSvg.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(cardBadge.getAttribute(HEAL_BG_ATTR)).toBe('surface');

    // Monochrome fill/stroke/hit-box/Figma/spacer/zero-stroke SVGs heal cleanly; external gradients,
    // chromatic, multi-color, avatar, and disabled SVGs remain untouched.
    expect(strokeSvg.getAttribute(HEAL_FG_ATTR)).toBe('text');
    expect(strokeSvg.getAttribute(HEAL_SVG_ATTR)).toBe('S');
    expect(hitboxSvg.getAttribute(HEAL_FG_ATTR)).toBe('text');
    expect(hitboxSvg.getAttribute(HEAL_SVG_ATTR)).toBe('f');
    expect(figmaNoneSvg.getAttribute(HEAL_FG_ATTR)).toBe('text');
    expect(figmaNoneSvg.getAttribute(HEAL_SVG_ATTR)).toBe('f');
    expect(spacerStrokeSvg.getAttribute(HEAL_FG_ATTR)).toBe('text');
    expect(spacerStrokeSvg.getAttribute(HEAL_SVG_ATTR)).toBe('s');
    expect(groupStrokeSvg.getAttribute(HEAL_FG_ATTR)).toBe('text');
    expect(groupStrokeSvg.getAttribute(HEAL_SVG_ATTR)).toMatch(/^[sS]$/);
    expect(zeroStrokeSvg.getAttribute(HEAL_FG_ATTR)).toBe('text');
    expect(zeroStrokeSvg.getAttribute(HEAL_SVG_ATTR)).toBe('f');
    expect(extGradSvg.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(brandSvg.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(multicolorSvg.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(avatarSvg.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(disabledSvg.hasAttribute(HEAL_FG_ATTR)).toBe(false);

    // Healer CSS explicitly overrides `[fill]` children inside `<svg fill="none">` and never
    // applies blanket child strokes to `mode="s"` icons (preserving invisible bounding boxes).
    const healerCss = document.querySelector(`#${HEALER_STYLE_ID}`)?.textContent ?? '';
    expect(healerCss).toContain(':not([fill="none" i], [fill="transparent" i]) { fill:');
    expect(healerCss).toContain('[fill]:not([fill="none" i], [fill="transparent" i],');
    expect(healerCss).not.toContain(`:is([${HEAL_SVG_ATTR}="s"], [${HEAL_SVG_ATTR}="S"])`);

    // Toggling a healed button into `aria-disabled="true"` strips stale SVG heal attributes.
    disabledBtn.removeAttribute('aria-disabled');
    healer.healNow();
    expect(disabledSvg.getAttribute(HEAL_FG_ATTR)).toBe('muted');
    expect(disabledSvg.getAttribute(HEAL_SVG_ATTR)).toBe('f');
    disabledBtn.setAttribute('aria-disabled', 'true');
    healer.healNow();
    expect(disabledSvg.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(disabledSvg.hasAttribute(HEAL_SVG_ATTR)).toBe(false);

    // 2. On a light host under a Dark theme, the white circle heals to dark `surface` AND its
    //    dark `<svg>` arrow heals to light `text` in the SAME pass (never dark-on-dark!).
    healer.setPalette(midnight, 'light');
    healer.healNow();
    expect(nextCircle.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(nextSvg.getAttribute(HEAL_FG_ATTR)).toBe('text');
    expect(nextSvg.getAttribute(HEAL_SVG_ATTR)).toBe('f');

    // 3. Clearing to Site Default strips HEAL_SVG_ATTR as well as HEAL_FG_ATTR / HEAL_BG_ATTR.
    healer.setPalette(null);
    expect(nextCircle.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(nextSvg.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(nextSvg.hasAttribute(HEAL_SVG_ATTR)).toBe(false);
    expect(strokeSvg.hasAttribute(HEAL_SVG_ATTR)).toBe(false);
    expect(groupStrokeSvg.hasAttribute(HEAL_SVG_ATTR)).toBe(false);

    scope.dispose();
    env.dispose();
  });

  it('heals inline brand accents, soft toggle tracks, box-shadow rings, and multi-color brand SVG meters, and auto-clears & re-heals across dynamic round-trip transitions and Shadow DOM', async () => {
    const toggleStyle = document.createElement('style');
    toggleStyle.textContent = `
      #toggle[aria-checked="true"] #toggle-track { background-color: rgb(142, 205, 248); }
      #toggle[aria-checked="false"] #toggle-track { background-color: rgb(62, 65, 68); }
      #toggle[aria-checked="true"] #toggle-thumb { background-color: rgb(29, 155, 240); }
      #toggle[aria-checked="false"] #toggle-thumb { background-color: rgb(83, 100, 113); }
      #standalone-svg.brand { color: rgb(29, 155, 240); }
      #standalone-svg.muted { color: rgb(113, 118, 123); }
    `;
    document.head.append(toggleStyle);

    document.body.style.backgroundColor = crimsonVelvet.background;
    document.body.innerHTML = `
      <div id="toggle" role="switch" aria-checked="true">
        <div id="toggle-track"></div>
        <div id="toggle-thumb"></div>
      </div>
      <div id="accent-pill" style="background-color: rgb(29, 155, 240);">
        <span id="pill-label" style="color: rgb(255, 255, 255);">Active</span>
      </div>
      <span id="notice" style="color: rgb(29, 155, 240);">Show 116 posts</span>
      <div id="skin-ring" style="box-shadow: rgb(15, 20, 25) 0px 0px 0px 2px, rgb(29, 155, 240) 0px 0px 0px 4px;"></div>
      <div id="brand-border" style="border: 2px solid rgb(29, 155, 240); outline: 2px solid rgb(29, 155, 240);"></div>
      <div id="invisible-outline" style="border: 1px solid rgba(29, 155, 240, 0); outline: 2px solid rgba(29, 155, 240, 0);"></div>
      <svg id="length-meter" width="24" height="24" viewBox="0 0 24 24">
        <circle id="meter-track" cx="12" cy="12" r="10" fill="none" stroke="rgb(47, 51, 54)" stroke-width="2"></circle>
        <circle id="meter-progress" cx="12" cy="12" r="10" fill="none" stroke="rgb(29, 155, 240)" stroke-width="2"></circle>
        <circle id="meter-spinner" cx="12" cy="12" r="6" fill="none" stroke="rgb(29, 155, 240)" stroke-width="2"></circle>
      </svg>
      <svg id="standalone-svg" class="brand" width="20" height="20" viewBox="0 0 20 20">
        <path id="standalone-path" d="M2 2h16v16H2z" fill="currentColor"></path>
      </svg>
      <div id="shadow-host"></div>
    `;

    const shadowHost = document.querySelector('#shadow-host') as HTMLElement;
    const shadow = shadowHost.attachShadow({ mode: 'open' });
    const shadowRing = document.createElement('div');
    shadowRing.id = 'shadow-ring';
    shadowRing.style.boxShadow = 'rgb(29, 155, 240) 0px 0px 0px 2px';
    shadow.append(shadowRing);

    const toggle = document.querySelector('#toggle') as HTMLElement;
    const toggleTrack = document.querySelector('#toggle-track') as HTMLElement;
    const toggleThumb = document.querySelector('#toggle-thumb') as HTMLElement;
    const accentPill = document.querySelector('#accent-pill') as HTMLElement;
    const pillLabel = document.querySelector('#pill-label') as HTMLElement;
    const notice = document.querySelector('#notice') as HTMLElement;
    const skinRing = document.querySelector('#skin-ring') as HTMLElement;
    const brandBorder = document.querySelector('#brand-border') as HTMLElement;
    const invisibleOutline = document.querySelector('#invisible-outline') as HTMLElement;
    const meterTrack = document.querySelector('#meter-track') as Element;
    const meterProgress = document.querySelector('#meter-progress') as Element;
    const meterSpinner = document.querySelector('#meter-spinner') as Element;
    const standaloneSvg = document.querySelector('#standalone-svg') as Element;
    const standalonePath = document.querySelector('#standalone-path') as Element;

    const env = createDomEnvironment({ pierceShadow: true });
    const scope = new Scope();
    const healer = createThemeHealer(env, scope, { brandColors: ['#1d9bf0'] });

    // Use a bright-accent dark preset (`catppuccin-mocha`) so white text inside `#accent-pill`
    // is contrast-healed to `contrast-dark` and verified to clear when `#accent-pill` turns dark.
    const mocha = findThemePreset('catppuccin-mocha')!.palette;
    healer.setPalette(mocha, 'dark');
    healer.healNow();

    expect(toggleTrack.getAttribute(HEAL_BG_ATTR)).toBe('accent-soft');
    expect(toggleThumb.getAttribute(HEAL_BG_ATTR)).toBe('accent');
    expect(accentPill.getAttribute(HEAL_BG_ATTR)).toBe('accent');
    expect(pillLabel.getAttribute(HEAL_FG_ATTR)).toBe('contrast-dark');
    expect(notice.getAttribute(HEAL_FG_ATTR)).toBe('accent');
    expect(skinRing.getAttribute(HEAL_RING_ATTR)).toBe('r0');
    expect(shadowRing.getAttribute(HEAL_RING_ATTR)).toBe('r1');
    expect(brandBorder.getAttribute(HEAL_BORDER_ATTR)).toBe('accent-both');
    // Zero-alpha transition-ready brand outlines/borders stay untouched (never turned opaque).
    expect(invisibleOutline.hasAttribute(HEAL_BORDER_ATTR)).toBe(false);
    // Multi-color length meter heals ONLY the brand circles, leaving the grey track untouched.
    expect(meterTrack.hasAttribute(HEAL_SVG_ATTR)).toBe(false);
    expect(meterProgress.getAttribute(HEAL_SVG_ATTR)).toBe('brand-s');
    expect(meterSpinner.getAttribute(HEAL_SVG_ATTR)).toBe('brand-s');
    expect(standalonePath.getAttribute(HEAL_SVG_ATTR)).toBe('brand-f');

    const healerCss = document.querySelector(`#${HEALER_STYLE_ID}`)?.textContent ?? '';
    expect(healerCss).toContain(
      `[${HEAL_RING_ATTR}="r0"] { box-shadow: rgb(15, 20, 25) 0px 0px 0px 2px, ${mocha.accent} 0px 0px 0px 4px !important; }`,
    );
    expect(shadow.querySelector(`#${HEALER_STYLE_ID}`)?.textContent).toContain(
      `[${HEAL_RING_ATTR}="r1"] { box-shadow: ${mocha.accent} 0px 0px 0px 2px !important; }`,
    );

    // 1. Dynamic state OFF via enclosing `[role="switch"]` (`aria-checked` only!), owning `<svg>` class,
    //    multi-shape SVG selective change, and container bg toggle clearing stale child contrast heal.
    toggle.setAttribute('aria-checked', 'false');
    standaloneSvg.setAttribute('class', 'muted');
    meterProgress.setAttribute('stroke', '#ffd400');
    accentPill.style.backgroundColor = 'rgb(30, 30, 46)';

    await vi.waitFor(() => {
      expect(toggleTrack.hasAttribute(HEAL_BG_ATTR)).toBe(false);
      expect(toggleThumb.hasAttribute(HEAL_BG_ATTR)).toBe(false);
      expect(standalonePath.hasAttribute(HEAL_SVG_ATTR)).toBe(false);
      expect(meterProgress.hasAttribute(HEAL_SVG_ATTR)).toBe(false);
      expect(meterSpinner.getAttribute(HEAL_SVG_ATTR)).toBe('brand-s');
      expect(accentPill.hasAttribute(HEAL_BG_ATTR)).toBe(false);
      expect(pillLabel.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    });

    // 2. Round-trip back ON (OFF -> ON): watched controls & progress rings re-heal cleanly!
    toggle.setAttribute('aria-checked', 'true');
    meterProgress.setAttribute('stroke', 'rgb(29, 155, 240)');
    standaloneSvg.setAttribute('class', 'brand');

    await vi.waitFor(() => {
      expect(toggleTrack.getAttribute(HEAL_BG_ATTR)).toBe('accent-soft');
      expect(toggleThumb.getAttribute(HEAL_BG_ATTR)).toBe('accent');
      expect(meterProgress.getAttribute(HEAL_SVG_ATTR)).toBe('brand-s');
      expect(standalonePath.getAttribute(HEAL_SVG_ATTR)).toBe('brand-f');
    });

    // 3. Reverting to Site Default strips every brand heal attribute including HEAL_RING_ATTR across Shadow DOM.
    healer.setPalette(null);
    expect(notice.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(skinRing.hasAttribute(HEAL_RING_ATTR)).toBe(false);
    expect(shadowRing.hasAttribute(HEAL_RING_ATTR)).toBe(false);
    expect(brandBorder.hasAttribute(HEAL_BORDER_ATTR)).toBe(false);
    expect(shadow.querySelector(`#${HEALER_STYLE_ID}`)).toBeNull();

    scope.dispose();
    env.dispose();
  });

  it('waits for Dark Reader to withdraw its start-up paint before judging colors', () => {
    vi.useFakeTimers();
    try {
      const paint = document.createElement('style');
      paint.className = 'darkreader darkreader--fallback';
      paint.textContent =
        'body a { background-color: rgb(24, 26, 27) !important; color: rgb(232, 230, 227) !important; }';
      document.head.append(paint);
      const link = document.createElement('a');
      link.href = '#';
      link.textContent = '3 comments';
      link.getBoundingClientRect = () => new DOMRect(0, 0, 70, 12);
      document.body.append(link);

      const scope = new Scope();
      const healer = createThemeHealer(createDomEnvironment(), scope);
      healer.setPalette(midnight, 'light');
      vi.advanceTimersByTime(1000);
      expect(link.hasAttribute(HEAL_BG_ATTR)).toBe(false);

      paint.remove();
      vi.advanceTimersByTime(1000);
      expect(healer.stats().pendingQueue).toBe(0);
      expect(link.hasAttribute(HEAL_BG_ATTR)).toBe(false);

      // A Dark Reader that never withdraws must not switch healing off for good.
      document.head.append(paint);
      healer.setPalette(null);
      healer.setPalette(midnight, 'light');
      vi.advanceTimersByTime(10_000);
      expect(healer.stats().pendingQueue).toBe(0);
      expect(link.getAttribute(HEAL_BG_ATTR)).toBe('inverted');
      scope.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('remaps cross-polarity inverted CTA pills to inverted palette role and heals same-polarity raw inline neutral surfaces', () => {
    document.body.style.backgroundColor = warmPaper.background;
    document.body.innerHTML = `
      <button id="follow-pill" style="background-color: rgb(239, 243, 244); color: rgb(15, 20, 25);">Follow</button>
      <div id="raw-black" style="background-color: rgb(0, 0, 0);">Dark raw inline canvas</div>
    `;
    const followPill = document.querySelector('#follow-pill') as HTMLElement;
    const rawBlack = document.querySelector('#raw-black') as HTMLElement;
    followPill.getBoundingClientRect = () => new DOMRect(0, 0, 96, 36);

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope);

    // 1. Dark host -> Light theme: white Follow CTA pill flips to `inverted` (`palette.text` bg / `palette.background` fg).
    healer.setPalette(warmPaper, 'dark');
    healer.healNow();
    expect(followPill.getAttribute(HEAL_BG_ATTR)).toBe('inverted');

    // Pass 2+ stability: re-healing an already-healed `inverted` pill (computed bg = palette.text)
    // must keep `inverted` rather than flattening to `surface`.
    followPill.style.backgroundColor = warmPaper.text;
    followPill.style.color = warmPaper.background;
    healer.healNow();
    expect(followPill.getAttribute(HEAL_BG_ATTR)).toBe('inverted');

    // Layer 0 already-mapped inverted CTA pill (no heal attr yet, bg = palette.text, fg = palette.background)
    // must NOT be flattened to `surface`.
    const mappedPill = document.createElement('button');
    mappedPill.textContent = 'Post';
    mappedPill.style.backgroundColor = warmPaper.text;
    mappedPill.style.color = warmPaper.background;
    mappedPill.getBoundingClientRect = () => new DOMRect(0, 0, 84, 36);
    document.body.append(mappedPill);

    // Already-themed normal buttons (both translucent floating controls and stylesheet-themed
    // opaque surface buttons) must NOT be misclassified as raw dark-host white inverted CTA pills.
    const themedStyle = document.createElement('style');
    themedStyle.textContent = `.themed-surface-btn { background-color: ${warmPaper.surface} !important; color: ${warmPaper.text} !important; }`;
    document.head.append(themedStyle);
    const themedTranslucentBtn = document.createElement('button');
    themedTranslucentBtn.textContent = 'Prev';
    themedTranslucentBtn.style.backgroundColor = 'rgba(253, 250, 244, 0.92)';
    themedTranslucentBtn.style.color = warmPaper.text;
    themedTranslucentBtn.getBoundingClientRect = () => new DOMRect(0, 0, 48, 32);
    const themedSurfaceBtn = document.createElement('button');
    themedSurfaceBtn.className = 'themed-surface-btn';
    themedSurfaceBtn.textContent = 'Filter';
    themedSurfaceBtn.style.backgroundColor = 'rgb(20, 20, 20)';
    themedSurfaceBtn.getBoundingClientRect = () => new DOMRect(0, 0, 64, 32);
    document.body.append(themedTranslucentBtn, themedSurfaceBtn);

    healer.healNow();
    expect(mappedPill.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(themedTranslucentBtn.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(themedSurfaceBtn.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    mappedPill.remove();
    themedTranslucentBtn.remove();
    themedSurfaceBtn.remove();
    themedStyle.remove();

    // Restore original host pill styling before testing dark-to-dark same-polarity pass.
    followPill.style.backgroundColor = 'rgb(239, 243, 244)';
    followPill.style.color = 'rgb(15, 20, 25)';

    // 2. Dark host -> Dark tinted theme (`catppuccin-mocha`): raw `#000` inline surface maps to `canvas`.
    const mocha = findThemePreset('catppuccin-mocha')!.palette;
    healer.setPalette(mocha, 'dark');
    healer.healNow();
    expect(rawBlack.getAttribute(HEAL_BG_ATTR)).toBe('canvas');
    // Same-polarity intentional white CTA pill stays untouched.
    expect(followPill.hasAttribute(HEAL_BG_ATTR)).toBe(false);

    healer.setPalette(null);
    scope.dispose();
    env.dispose();
  });

  it('preserves translucent dark on-video control buttons under light themes and clears stale heals on route exclusion', async () => {
    document.body.innerHTML = `
      <header>
        <svg id="brand-logo" width="24" height="24" viewBox="0 0 24 24">
          <path id="brand-arc" fill="rgb(8, 102, 255)" d="M0 0h24v24H0z"></path>
          <path fill="rgb(255, 255, 255)" d="M2 2h4v4H2z"></path>
        </svg>
      </header>
      <main id="stage" role="main" style="background-color: rgb(24, 25, 26);">
        <button id="vol-btn" type="button" style="background-color: rgba(0, 0, 0, 0.45); color: rgb(255, 255, 255);">Mute</button>
      </main>
    `;
    const brandLogo = document.querySelector('#brand-logo') as SVGSVGElement;
    brandLogo.getBoundingClientRect = () => new DOMRect(0, 0, 24, 24);
    const brandArc = document.querySelector('#brand-arc') as SVGPathElement;
    const stage = document.querySelector('#stage') as HTMLElement;
    const volBtn = document.querySelector('#vol-btn') as HTMLElement;

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope, {
      brandColors: ['#0866ff'],
      mediaPreserveSelectors: [
        'html[data-fs-fb-theater="1"] [role="main"]',
        'html[data-fs-fb-theater="1"] [role="main"] *',
      ],
    });

    healer.setPalette(warmPaper, 'dark');
    healer.healNow();
    // Translucent dark overlay button stays dark (never washed out to white surface),
    // while opaque stage heals before entering theater mode and header brand SVG heals.
    expect(volBtn.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(stage.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(brandArc.getAttribute(HEAL_SVG_ATTR)).toBe('brand-f');

    // Entering a theater route stamps the attribute and triggers URL-change cleanup of stale
    // media-preserved heals without stripping persistent brand-healed SVG child shapes outside it.
    document.documentElement.setAttribute('data-fs-fb-theater', '1');
    history.pushState({}, '', '/reel/12345');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await Promise.resolve();
    expect(stage.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(brandArc.getAttribute(HEAL_SVG_ATTR)).toBe('brand-f');

    // Leaving the theater route re-enqueues previously excluded landmarks automatically without a hard refresh.
    document.documentElement.removeAttribute('data-fs-fb-theater');
    // Touch a harmless attribute on `stage` to invalidate Happy-DOM's stale ancestor-attribute `matches()` cache.
    stage.setAttribute('data-route', 'stories');
    history.pushState({}, '', '/stories/67890');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(() => expect(stage.getAttribute(HEAL_BG_ATTR)).toBe('surface'));
    expect(volBtn.hasAttribute(HEAL_BG_ATTR)).toBe(false);

    document.documentElement.removeAttribute('data-fs-fb-theater');
    history.replaceState({}, '', '/');
    healer.setPalette(null);
    scope.dispose();
    env.dispose();
  });

  it('prioritizes late-mounted SPA push-view landmarks ahead of large background feeds', async () => {
    const bgFeed = document.createElement('div');
    bgFeed.setAttribute('role', 'main');
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 4100; i++) {
      frag.append(document.createElement('div'));
    }
    bgFeed.append(frag);

    const pushView = document.createElement('div');
    pushView.innerHTML = `
      <nav id="stories-nav" role="navigation" style="background-color: rgb(36, 37, 38);">All stories</nav>
      <main id="stories-main" role="main" style="background-color: rgb(24, 25, 26);">Story</main>
    `;
    document.body.append(bgFeed, pushView);

    const storiesNav = document.querySelector('#stories-nav') as HTMLElement;
    const storiesMain = document.querySelector('#stories-main') as HTMLElement;

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope);

    healer.setPalette(warmPaper, 'dark');
    await vi.waitFor(() => {
      expect(storiesMain.getAttribute(HEAL_BG_ATTR)).toBe('surface');
      expect(storiesNav.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    });

    healer.setPalette(null);
    scope.dispose();
    env.dispose();
  });

  it('heals full-width unrounded page wash containers to canvas instead of white surface, while keeping cards and headers as surface', async () => {
    const royalCobalt = findThemePreset('royal-cobalt')!.palette;
    document.body.style.backgroundColor = 'rgb(242, 244, 247)';

    const themedStyle = document.createElement('style');
    themedStyle.textContent = `.themed-surface-panel { background-color: ${royalCobalt.surface}; }`;
    document.head.append(themedStyle);

    const main = document.createElement('div');
    main.setAttribute('role', 'main');
    main.getBoundingClientRect = () => new DOMRect(0, 56, 1200, 1600);

    // Full-width group wash wrapper (e.g. Facebook GroupsCometColorExpandedWrapper `--x-backgroundColor: #EEE9F2`)
    const groupWash = document.createElement('div');
    groupWash.setAttribute('style', 'background-color: rgb(238, 233, 242);');
    groupWash.getBoundingClientRect = () => new DOMRect(0, 400, 1200, 1200);

    // Deeper wash color landing in `surfaceAlt` band (`L < 0.93`) still heals to `canvas`.
    const deeperWash = document.createElement('div');
    deeperWash.setAttribute('style', 'background-color: rgb(228, 223, 236);');
    deeperWash.getBoundingClientRect = () => new DOMRect(0, 400, 1200, 600);
    deeperWash.append(document.createElement('div'));

    // Full-width tall rounded panel and shadowed panel must stay `surface`, not `canvas`.
    const roundedPanel = document.createElement('div');
    roundedPanel.setAttribute('style', 'background-color: rgb(238, 233, 242); border-radius: 8px;');
    roundedPanel.getBoundingClientRect = () => new DOMRect(0, 420, 1200, 400);
    roundedPanel.append(document.createElement('div'));

    const shadowedPanel = document.createElement('div');
    shadowedPanel.setAttribute(
      'style',
      'background-color: rgb(238, 233, 242); box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);',
    );
    shadowedPanel.getBoundingClientRect = () => new DOMRect(0, 420, 1200, 400);
    shadowedPanel.append(document.createElement('div'));

    // Narrow card inside the wash wrapper must stay `surface`, not `canvas`.
    const feedCard = document.createElement('div');
    feedCard.setAttribute(
      'style',
      'background-color: rgb(238, 233, 242); border-radius: 8px; box-shadow: none; border: 1px solid rgb(20, 20, 20);',
    );
    feedCard.getBoundingClientRect = () => new DOMRect(200, 420, 500, 400);
    const cardBody = document.createElement('p');
    cardBody.textContent = 'Group post';
    feedCard.append(cardBody);

    // Already-themed opaque surface panel with an unrelated inline layout style must NOT turn transparent under a backdrop.
    const themedLayoutPanel = document.createElement('div');
    themedLayoutPanel.className = 'themed-surface-panel';
    themedLayoutPanel.setAttribute('style', 'min-height: 400px;');
    themedLayoutPanel.getBoundingClientRect = () => new DOMRect(0, 420, 1200, 400);
    themedLayoutPanel.append(document.createElement('div'));

    // Full-width but short (< 200px) banner/header bar must stay `surface`.
    const headerBar = document.createElement('div');
    headerBar.setAttribute('style', 'background-color: rgb(238, 233, 242);');
    headerBar.getBoundingClientRect = () => new DOMRect(0, 56, 1200, 80);
    headerBar.append(document.createElement('span'));

    // Full-width wash inside a dialog must stay `surface`.
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const dialogBody = document.createElement('div');
    dialogBody.setAttribute('style', 'background-color: rgb(238, 233, 242);');
    dialogBody.getBoundingClientRect = () => new DOMRect(0, 100, 1200, 500);
    dialogBody.append(document.createElement('div'));
    dialog.append(dialogBody);

    // Full-width fixed overlay curtain must stay `surface`, not `canvas`.
    const fixedCurtain = document.createElement('div');
    fixedCurtain.setAttribute('style', 'position: fixed; background-color: rgb(238, 233, 242);');
    fixedCurtain.getBoundingClientRect = () => new DOMRect(0, 0, 1200, 800);
    fixedCurtain.append(document.createElement('div'));

    groupWash.append(feedCard);
    main.append(headerBar, groupWash, deeperWash, roundedPanel, shadowedPanel, themedLayoutPanel);
    document.body.append(main, dialog, fixedCurtain);

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope);

    // Same-polarity light host -> light theme (`royal-cobalt`: tinted canvas `#ebf0fa`, white surface `#ffffff`).
    healer.setPalette(royalCobalt, 'light');
    healer.healNow();

    expect(groupWash.getAttribute(HEAL_BG_ATTR)).toBe('canvas');
    expect(deeperWash.getAttribute(HEAL_BG_ATTR)).toBe('canvas');
    expect(roundedPanel.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(shadowedPanel.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(feedCard.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(feedCard.getAttribute(HEAL_BORDER_ATTR)).toBe('1');
    expect(themedLayoutPanel.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(headerBar.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(dialogBody.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(fixedCurtain.getAttribute(HEAL_BG_ATTR)).toBe('surface');

    // `clearBgHeals` strips only `HEAL_BG_ATTR`, retaining non-bg heal attributes so teardown clears them.
    healer.clearBgHeals([groupWash, feedCard]);
    expect(groupWash.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(feedCard.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(feedCard.getAttribute(HEAL_BORDER_ATTR)).toBe('1');

    // Toggling `setBackdropActive(true)` automatically re-enqueues and heals an opaque inline wash
    // whose RGB matches `palette.background` (without manual `healNow()`), while leaving themed
    // panels with unrelated inline layout styles untouched.
    groupWash.setAttribute('style', `background-color: ${royalCobalt.background};`);
    healer.setBackdropActive(true);
    await vi.waitFor(() => expect(groupWash.getAttribute(HEAL_BG_ATTR)).toBe('canvas'));
    expect(themedLayoutPanel.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(feedCard.getAttribute(HEAL_BORDER_ATTR)).toBe('1');
    healer.setPalette(null);
    expect(feedCard.hasAttribute(HEAL_BORDER_ATTR)).toBe(false);
    healer.setBackdropActive(false);
    groupWash.setAttribute('style', 'background-color: rgb(238, 233, 242);');

    // Opposite-polarity light host -> dark theme also maps full-width page wash to `canvas`.
    const mocha = findThemePreset('catppuccin-mocha')!.palette;
    healer.setPalette(mocha, 'light');
    healer.healNow();
    expect(groupWash.getAttribute(HEAL_BG_ATTR)).toBe('canvas');
    expect(feedCard.getAttribute(HEAL_BG_ATTR)).toBe('surface');

    healer.setPalette(null);
    themedStyle.remove();
    scope.dispose();
    env.dispose();
  });

  it('heals tinted dark-slate surfaces above 0.045 chroma only when neutralMaxChroma is raised', () => {
    const box = document.createElement('div');
    box.style.backgroundColor = 'rgb(32, 28, 60)'; // #201c3c, C ≈ 0.059
    box.textContent = 'Banner';
    document.body.append(box);

    const env = createDomEnvironment();
    const scope = new Scope();
    const defaultHealer = createThemeHealer(env, scope);
    defaultHealer.setPalette(warmPaper, 'dark');
    defaultHealer.healNow();
    expect(box.getAttribute(HEAL_BG_ATTR)).toBeNull();
    defaultHealer.dispose();

    const tintedHealer = createThemeHealer(env, scope, { neutralMaxChroma: 0.065 });
    tintedHealer.setPalette(warmPaper, 'dark');
    tintedHealer.healNow();
    expect(box.getAttribute(HEAL_BG_ATTR)).toBe('surface');

    tintedHealer.dispose();
    scope.dispose();
    env.dispose();
  });

  it('preserves soft Unicode block loading skeletons instead of forcing dark text ink, and heals leaked opposite-polarity block skeletons to soft skeleton tone', () => {
    document.body.style.backgroundColor = warmPaper.background;

    const softSkeleton = document.createElement('span');
    softSkeleton.style.color = warmPaper.surfaceAlt;
    softSkeleton.textContent = '████████████ ████████';

    const darkLeakedSkeleton = document.createElement('span');
    darkLeakedSkeleton.style.color = 'rgb(32, 28, 60)';
    darkLeakedSkeleton.textContent = '████████████████';

    const tintedDarkSkeleton = document.createElement('span');
    tintedDarkSkeleton.style.color = 'rgb(24, 56, 36)'; // dark forest green (high chroma)
    tintedDarkSkeleton.textContent = '██████████';

    const realProseWithBlock = document.createElement('span');
    realProseWithBlock.style.color = warmPaper.surfaceAlt;
    realProseWithBlock.textContent = 'Loading ████ 80%';

    document.body.append(softSkeleton, darkLeakedSkeleton, tintedDarkSkeleton, realProseWithBlock);

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope, { neutralMaxChroma: 0.065 });
    healer.setPalette(warmPaper, 'dark');
    healer.healNow();

    expect(softSkeleton.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(darkLeakedSkeleton.getAttribute(HEAL_FG_ATTR)).toBe('skeleton');
    expect(tintedDarkSkeleton.getAttribute(HEAL_FG_ATTR)).toBe('skeleton');
    expect(realProseWithBlock.getAttribute(HEAL_FG_ATTR)).toBe('text');

    healer.dispose();
    scope.dispose();
    env.dispose();
  });

  it('prunes strict-child S * mediaPreserveSelectors and root-scoped html[...] * selectors in top-down walks', () => {
    document.body.style.backgroundColor = warmPaper.background;
    const gallery = document.createElement('div');
    gallery.className = 'media-gallery';
    gallery.style.backgroundColor = 'rgb(20, 20, 20)';
    const overlay = document.createElement('div');
    overlay.style.backgroundColor = 'rgb(20, 20, 20)';
    overlay.textContent = 'Caption';
    gallery.append(overlay);
    const outside = document.createElement('div');
    outside.style.backgroundColor = 'rgb(20, 20, 20)';
    outside.textContent = 'Card';
    document.body.append(gallery, outside);

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope, {
      mediaPreserveSelectors: ['.media-gallery *', 'html[data-theater="1"] *'],
    });
    healer.setPalette(warmPaper, 'dark');
    healer.healNow();

    // `.media-gallery *` preserves descendants without blocking `.media-gallery` itself, and heals outside cards.
    expect(gallery.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(overlay.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(outside.getAttribute(HEAL_BG_ATTR)).toBe('surface');

    // Root-scoped `html[data-theater="1"] *` skips the entire body in `healNow()`.
    healer.setPalette(null);
    document.documentElement.setAttribute('data-theater', '1');
    healer.setPalette(warmPaper, 'dark');
    healer.healNow();
    expect(outside.hasAttribute(HEAL_BG_ATTR)).toBe(false);

    document.documentElement.removeAttribute('data-theater');
    healer.dispose();
    scope.dispose();
    env.dispose();
  });

  it('stamps data-fs-overlay on transparent elevated floating panels under a live backdrop and clears it on disable', async () => {
    document.documentElement.style.setProperty('--fs-reveal-canvas', 'transparent');
    const mockRect = (el: Element, width: number, height: number): void => {
      el.getBoundingClientRect = () => new DOMRect(20, 20, width, height);
    };

    // 1. Floating shadowed dropdown with zero ARIA/library attributes -> marked `data-fs-overlay`.
    const dropdown = document.createElement('div');
    dropdown.style.position = 'absolute';
    dropdown.style.backgroundColor = 'transparent';
    dropdown.style.boxShadow = '0 10px 24px rgba(0, 0, 0, 0.25)';
    const dropdownItem = document.createElement('button');
    dropdownItem.style.color = 'rgb(245, 240, 232)';
    dropdownItem.textContent = 'Post to Public';
    dropdown.append(dropdownItem);
    mockRect(dropdown, 220, 140);

    // 2. Floating rounded-border menu without box-shadow -> marked `data-fs-overlay`.
    // Dark border also triggers `HEAL_BORDER_ATTR` so multi-attr retention is exercised.
    const borderedPopover = document.createElement('div');
    borderedPopover.style.position = 'fixed';
    borderedPopover.style.backgroundColor = 'transparent';
    borderedPopover.style.borderRadius = '12px';
    borderedPopover.style.border = '1px solid rgb(24, 24, 28)';
    borderedPopover.append(document.createElement('button'));
    mockRect(borderedPopover, 200, 100);

    // 3. Flat "Show More" gradient fade mask -> NOT marked.
    const fadeMask = document.createElement('div');
    fadeMask.style.position = 'absolute';
    fadeMask.style.backgroundColor = 'transparent';
    fadeMask.style.backgroundImage = 'linear-gradient(transparent, white)';
    fadeMask.style.boxShadow = '0 4px 8px rgba(0, 0, 0, 0.1)';
    fadeMask.append(document.createElement('span'));
    mockRect(fadeMask, 400, 80);

    // 4. Full-viewport scrim -> NOT marked.
    const scrim = document.createElement('div');
    scrim.style.position = 'fixed';
    scrim.style.backgroundColor = 'transparent';
    scrim.style.boxShadow = '0 4px 8px rgba(0, 0, 0, 0.1)';
    scrim.append(document.createElement('div'));
    mockRect(scrim, globalThis.innerWidth || 1280, globalThis.innerHeight || 720);

    // 5a. Floating dropdown already inside a semantic overlay scope (`role="dialog"`) -> NOT marked.
    const dialogScope = document.createElement('div');
    dialogScope.setAttribute('role', 'dialog');
    const nestedDialogDropdown = document.createElement('div');
    nestedDialogDropdown.style.position = 'absolute';
    nestedDialogDropdown.style.backgroundColor = 'transparent';
    nestedDialogDropdown.style.boxShadow = '0 8px 16px rgba(0, 0, 0, 0.2)';
    nestedDialogDropdown.append(document.createElement('button'));
    mockRect(nestedDialogDropdown, 200, 120);
    dialogScope.append(nestedDialogDropdown);

    // 5b. Floating dropdown with non-transparent `--fs-reveal-canvas` (site overlay scope) -> NOT marked.
    const customScopedDropdown = document.createElement('div');
    customScopedDropdown.style.position = 'absolute';
    customScopedDropdown.style.backgroundColor = 'transparent';
    customScopedDropdown.style.boxShadow = '0 8px 16px rgba(0, 0, 0, 0.2)';
    customScopedDropdown.style.setProperty('--fs-reveal-canvas', 'rgb(24, 24, 37)');
    customScopedDropdown.append(document.createElement('button'));
    mockRect(customScopedDropdown, 200, 120);

    // 6. Transparent positioned interactive outline button over a dark banner -> NOT marked
    //    and its white text over the dark banner must not be corrupted to dark ink.
    const darkBanner = document.createElement('div');
    darkBanner.style.backgroundColor = 'rgb(16, 18, 22)';
    const outlinePill = document.createElement('button');
    outlinePill.style.position = 'absolute';
    outlinePill.style.backgroundColor = 'transparent';
    outlinePill.style.borderRadius = '999px';
    outlinePill.style.border = '1px solid rgb(255, 255, 255)';
    const pillLabel = document.createElement('span');
    pillLabel.style.color = 'rgb(255, 255, 255)';
    pillLabel.textContent = 'Watch';
    outlinePill.append(pillLabel);
    mockRect(outlinePill, 110, 36);
    darkBanner.append(outlinePill);

    // 7. Positioned box with invisible (`transparent`) rounded border and no shadow -> NOT marked.
    const transparentBorderBox = document.createElement('div');
    transparentBorderBox.style.position = 'absolute';
    transparentBorderBox.style.backgroundColor = 'transparent';
    transparentBorderBox.style.borderRadius = '12px';
    transparentBorderBox.style.border = '1px solid transparent';
    transparentBorderBox.append(document.createElement('span'));
    mockRect(transparentBorderBox, 180, 90);

    // 8. Marked transparent page shell (`SHELL_ATTR`) -> NOT marked.
    const shell = document.createElement('div');
    shell.setAttribute(SHELL_ATTR, '');
    shell.style.position = 'fixed';
    shell.style.backgroundColor = 'transparent';
    shell.style.boxShadow = '0 6px 14px rgba(0, 0, 0, 0.15)';
    shell.append(document.createElement('div'));
    mockRect(shell, 240, 120);

    // 9. Pre-mounted empty positioned container populated lazily via childList mutation.
    const lazyMenu = document.createElement('div');
    lazyMenu.style.position = 'absolute';
    lazyMenu.style.backgroundColor = 'transparent';
    lazyMenu.style.boxShadow = '0 10px 24px rgba(0, 0, 0, 0.25)';
    mockRect(lazyMenu, 220, 140);

    document.body.append(
      dropdown,
      borderedPopover,
      fadeMask,
      scrim,
      dialogScope,
      customScopedDropdown,
      darkBanner,
      transparentBorderBox,
      shell,
      lazyMenu,
    );

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope);
    healer.setBackdropActive(true);
    healer.setPalette(warmPaper, 'dark');
    healer.healNow();

    expect(dropdown.hasAttribute(OVERLAY_ATTR)).toBe(true);
    expect(dropdownItem.getAttribute(HEAL_FG_ATTR)).toBe('text');
    expect(borderedPopover.hasAttribute(OVERLAY_ATTR)).toBe(true);
    expect(borderedPopover.hasAttribute(HEAL_BORDER_ATTR)).toBe(true);
    expect(fadeMask.hasAttribute(OVERLAY_ATTR)).toBe(false);
    expect(scrim.hasAttribute(OVERLAY_ATTR)).toBe(false);
    expect(nestedDialogDropdown.hasAttribute(OVERLAY_ATTR)).toBe(false);
    expect(customScopedDropdown.hasAttribute(OVERLAY_ATTR)).toBe(false);
    expect(outlinePill.hasAttribute(OVERLAY_ATTR)).toBe(false);
    expect(transparentBorderBox.hasAttribute(OVERLAY_ATTR)).toBe(false);
    expect(shell.hasAttribute(OVERLAY_ATTR)).toBe(false);
    expect(lazyMenu.hasAttribute(OVERLAY_ATTR)).toBe(false);

    // Populating an already-mounted empty positioned container or dynamically inserting a new
    // floating dropdown both receive `data-fs-overlay` automatically via PageWatcher.
    const dynamicMenu = document.createElement('div');
    dynamicMenu.style.position = 'absolute';
    dynamicMenu.style.backgroundColor = 'transparent';
    dynamicMenu.style.boxShadow = '0 8px 20px rgba(0, 0, 0, 0.2)';
    dynamicMenu.append(document.createElement('button'));
    mockRect(dynamicMenu, 200, 120);
    lazyMenu.append(document.createElement('button'));
    document.body.append(dynamicMenu);

    await vi.waitFor(
      () => {
        expect(lazyMenu.hasAttribute(OVERLAY_ATTR)).toBe(true);
        expect(dynamicMenu.hasAttribute(OVERLAY_ATTR)).toBe(true);
      },
      { timeout: 1000 },
    );

    // Turning the live backdrop off strips `OVERLAY_ATTR` while preserving other heal attrs
    // (`HEAL_BORDER_ATTR`) and keeping the element tracked so `setPalette(null)` clears it.
    healer.setBackdropActive(false);
    expect(dropdown.hasAttribute(OVERLAY_ATTR)).toBe(false);
    expect(borderedPopover.hasAttribute(OVERLAY_ATTR)).toBe(false);
    expect(borderedPopover.hasAttribute(HEAL_BORDER_ATTR)).toBe(true);

    healer.setPalette(null);
    expect(borderedPopover.hasAttribute(HEAL_BORDER_ATTR)).toBe(false);

    // Site Default + Live Backdrop (`palette === null`, `backdropActive === true`) still stamps
    // `OVERLAY_ATTR` without injecting `HEALER_STYLE_ID` or color heals, and clears cleanly on off.
    healer.setBackdropActive(true);
    healer.healNow();
    expect(document.querySelector(`#${HEALER_STYLE_ID}`)).toBeNull();
    expect(dropdown.hasAttribute(OVERLAY_ATTR)).toBe(true);
    expect(dropdownItem.hasAttribute(HEAL_FG_ATTR)).toBe(false);

    healer.setBackdropActive(false);
    expect(dropdown.hasAttribute(OVERLAY_ATTR)).toBe(false);

    healer.dispose();
    scope.dispose();
    env.dispose();
  });

  it('promotes same-polarity inline canvas-colored floating overlays to opaque surface + data-fs-overlay under a live backdrop', () => {
    document.documentElement.style.setProperty('--fs-reveal-canvas', 'transparent');
    const inlineMenu = document.createElement('div');
    inlineMenu.style.position = 'absolute';
    inlineMenu.style.backgroundColor = 'rgb(0, 0, 0)';
    inlineMenu.style.boxShadow = '0 10px 24px rgba(0, 0, 0, 0.35)';
    inlineMenu.append(document.createElement('button'));
    inlineMenu.getBoundingClientRect = () => new DOMRect(20, 20, 220, 140);
    document.body.append(inlineMenu);

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope);
    healer.setBackdropActive(true);
    healer.setPalette(midnight, 'dark');
    healer.healNow();

    expect(inlineMenu.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(inlineMenu.hasAttribute(OVERLAY_ATTR)).toBe(true);

    healer.dispose();
    scope.dispose();
    env.dispose();
  });

  it('heals Tailwind-style neutral cutout box-shadows and re-evaluates them cleanly across focusin/focusout', async () => {
    const composer = document.createElement('textarea');
    const unfocusedShadow =
      'rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgb(255, 255, 255) 0px 0px 0px 4px';
    composer.style.boxShadow = unfocusedShadow;
    document.body.append(composer);

    const env = createDomEnvironment();
    const scope = new Scope();
    const mocha = findThemePreset('catppuccin-mocha')!.palette;
    const healer = createThemeHealer(env, scope);

    // 1. Light host + dark theme: 4px white cutout ring remaps to theme canvas even with no brandColors.
    healer.setPalette(mocha, 'light');
    healer.healNow();
    expect(composer.getAttribute(HEAL_RING_ATTR)).toBe('r0');
    expect(document.querySelector(`#${HEALER_STYLE_ID}`)?.textContent).toContain(
      `[${HEAL_RING_ATTR}="r0"] { box-shadow: rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, ${mocha.background} 0px 0px 0px 4px !important; }`,
    );

    // 2. Focus removes host shadow (`focus:shadow-none`): `focusin` strips HEAL_RING_ATTR so
    //    host/Studio focus styles are never clobbered; `focusout` restores it on blur.
    composer.style.boxShadow = 'none';
    composer.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await vi.waitFor(() => {
      expect(composer.hasAttribute(HEAL_RING_ATTR)).toBe(false);
    });

    composer.style.boxShadow = unfocusedShadow;
    composer.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await vi.waitFor(() => {
      expect(composer.getAttribute(HEAL_RING_ATTR)).toBe('r0');
    });

    // 3. Same-polarity tinted light theme (Warm Paper on light host) also remaps pure white 4px cutout ring.
    healer.setPalette(warmPaper, 'light');
    healer.healNow();
    expect(composer.getAttribute(HEAL_RING_ATTR)).toBe('r0');
    expect(document.querySelector(`#${HEALER_STYLE_ID}`)?.textContent).toContain(
      `${warmPaper.background} 0px 0px 0px 4px !important;`,
    );

    // 4. Dark host + light theme: dark canvas cutout ring heals to canvas and stays idempotent on re-heal.
    const darkCutout = document.createElement('div');
    darkCutout.style.boxShadow = 'rgb(0, 0, 0) 0px 0px 0px 4px';
    document.body.append(darkCutout);
    healer.setPalette(warmPaper, 'dark');
    healer.healNow();
    expect(darkCutout.getAttribute(HEAL_RING_ATTR)).toBe('r0');
    expect(document.querySelector(`#${HEALER_STYLE_ID}`)?.textContent).toContain(
      `[${HEAL_RING_ATTR}="r0"] { box-shadow: ${warmPaper.background} 0px 0px 0px 4px !important; }`,
    );
    healer.healNow();
    expect(darkCutout.getAttribute(HEAL_RING_ATTR)).toBe('r0');

    // 5. Same-polarity dark host + dark theme preserves intentional white highlight rings.
    const whiteRing = document.createElement('button');
    whiteRing.style.boxShadow = 'rgb(255, 255, 255) 0px 0px 0px 2px';
    document.body.append(whiteRing);
    healer.setPalette(mocha, 'dark');
    healer.healNow();
    expect(whiteRing.hasAttribute(HEAL_RING_ATTR)).toBe(false);

    healer.dispose();
    scope.dispose();
    env.dispose();
  });

  it('preserves intentionally dark stages and tooltips on confirmed light hosts under light themes, while still healing dark-on-dark text and light-host surfaces', () => {
    document.body.style.backgroundColor = 'rgb(255, 255, 255)';
    document.body.innerHTML = `
      <div id="video-stage" style="background-color: rgb(0, 0, 0); border: 1px solid rgb(24, 25, 26);">
        <span id="stage-label" style="color: rgb(255, 255, 255);">Poster Name</span>
        <span id="dark-leak-text" style="color: rgb(20, 20, 20);">Accidental dark ink</span>
      </div>
      <div id="dark-tooltip" role="tooltip" style="background-color: rgb(24, 25, 26); color: rgb(228, 230, 235);">
        Mute video
      </div>
      <div id="light-card" style="background-color: rgb(238, 233, 242); border: 1px solid rgb(20, 20, 20);">
        <span id="card-text" style="color: rgb(28, 25, 23);">Light card body</span>
      </div>
    `;

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope);

    healer.setPalette(warmPaper, 'light');
    healer.healNow();

    const videoStage = document.querySelector('#video-stage') as HTMLElement;
    const stageLabel = document.querySelector('#stage-label') as HTMLElement;
    const darkLeakText = document.querySelector('#dark-leak-text') as HTMLElement;
    const darkTooltip = document.querySelector('#dark-tooltip') as HTMLElement;
    const lightCard = document.querySelector('#light-card') as HTMLElement;

    // Confirmed light host + light theme: dark media stage & dark tooltip stay dark (never washed out white).
    expect(videoStage.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    expect(videoStage.hasAttribute(HEAL_BORDER_ATTR)).toBe(false);
    expect(stageLabel.hasAttribute(HEAL_FG_ATTR)).toBe(false);
    expect(darkTooltip.hasAttribute(HEAL_BG_ATTR)).toBe(false);
    // Low-contrast dark text inside the preserved black stage still heals to crisp white.
    expect(darkLeakText.getAttribute(HEAL_FG_ATTR)).toBe('contrast-light');
    // Light-host cards still heal their inline background and dark neutral border normally.
    expect(lightCard.getAttribute(HEAL_BG_ATTR)).toBe('surface');
    expect(lightCard.getAttribute(HEAL_BORDER_ATTR)).toBe('1');

    healer.dispose();
    scope.dispose();
    env.dispose();
  });

  it('strips stale heals when a dynamic data-fs-* mediaPreserve marker lands after mount and extracts dynamic preserve attrs accurately', async () => {
    const selectors = [
      'html.__fb-light-mode body .__fb-dark-mode',
      'html.__fb-light-mode body .__fb-dark-mode *',
      'html:not(.__fb-light-mode, [data-fs-fb-stories="1"]) body .__fb-dark-mode',
      'html:not(.__fb-light-mode, [data-fs-fb-stories="1"]) body .__fb-dark-mode *',
      'html[data-fs-fb-stories="1"] [data-fs-fb-stories-stage="1"]',
      'html[data-fs-fb-stories="1"] [data-fs-fb-stories-stage="1"] *',
    ];
    const split = splitMediaPreserveSelectors(selectors);
    expect(split.self).toEqual([
      'html.__fb-light-mode body .__fb-dark-mode',
      'html:not(.__fb-light-mode, [data-fs-fb-stories="1"]) body .__fb-dark-mode',
      'html[data-fs-fb-stories="1"] [data-fs-fb-stories-stage="1"]',
    ]);
    expect(split.strictChildren).toEqual([]);
    expect(extractDynamicPreserveAttrs(selectors)).toEqual(['data-fs-fb-stories-stage']);

    document.documentElement.setAttribute('data-fs-fb-stories', '1');
    document.body.innerHTML = `
      <div id="push-stage" style="background-color: rgb(0, 0, 0);">
        <span id="stage-text" style="color: rgb(255, 255, 255);">Story</span>
      </div>
    `;
    const pushStage = document.querySelector('#push-stage') as HTMLElement;
    const stageText = document.querySelector('#stage-text') as HTMLElement;

    const env = createDomEnvironment();
    const scope = new Scope();
    const healer = createThemeHealer(env, scope, {
      mediaPreserveSelectors: [
        'html[data-fs-fb-stories="1"] [data-fs-fb-stories-stage="1"]',
        'html[data-fs-fb-stories="1"] [data-fs-fb-stories-stage="1"] *',
      ],
    });

    try {
      // Dark host + light theme heals `#push-stage` before the dynamic marker arrives.
      healer.setPalette(warmPaper, 'dark');
      healer.healNow();
      expect(pushStage.getAttribute(HEAL_BG_ATTR)).toBe('surface');
      expect(stageText.getAttribute(HEAL_FG_ATTR)).toBe('text');

      // Stamping the dynamic preserve marker clears stale heals on both the stage and its children.
      pushStage.setAttribute('data-fs-fb-stories-stage', '1');
      await vi.waitFor(() => {
        expect(pushStage.hasAttribute(HEAL_BG_ATTR)).toBe(false);
        expect(stageText.hasAttribute(HEAL_FG_ATTR)).toBe(false);
      });

      // Removing the marker re-enqueues the element cleanly.
      pushStage.removeAttribute('data-fs-fb-stories-stage');
      await vi.waitFor(() => {
        expect(pushStage.getAttribute(HEAL_BG_ATTR)).toBe('surface');
      });
    } finally {
      document.documentElement.removeAttribute('data-fs-fb-stories');
      healer.dispose();
      scope.dispose();
      env.dispose();
    }
  });
});
