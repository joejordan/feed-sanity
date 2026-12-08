// End-to-end Theme Coverage & Layout-Integrity Audit on real Chromium!
// Verifies that our 3-layer Adaptive Theming Engine (Live Stylesheet/Token
// Compiler + Real-Time Self-Healer + Theme Auditor) automatically themes
// brand-new unknown CSS classes, inline-styled dark popups, Shadow DOM widgets,
// AND preserves sticky "Post" header geometry with ZERO layout shifts, ZERO
// header occlusions, ZERO polarity leaks, and ZERO contrast violations.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import type { BrowserContext, Page, Route } from '@playwright/test';
import type { CustomShaderSpec } from '../src/core/theme-effects/scene-schema';
import { OPTIONS_TITLE } from '../project';
import { EVENT_HORIZON_SHADER } from '../src/core/theme-effects/event-horizon-shader';
import { LUMINOUS_TIDE_SHADER } from '../src/core/theme-effects/luminous-tide-shader';
import { resolveEffectParams } from '../src/core/theme-effects/model';
import { CANOPY_FRAGMENT } from '../src/core/theme-effects/renderers/canopy';
import {
  buildCustomFragmentSource,
  encodeShaderParam,
} from '../src/core/theme-effects/renderers/custom-shader';
import { SHORELINE_FRAGMENT } from '../src/core/theme-effects/renderers/shoreline';
import { CLOSE_FLAKES, FROST_CORNERS } from '../src/core/theme-effects/renderers/snowy-lane';

const ROOT = path.resolve(import.meta.dirname, '..');
const USERSCRIPT = path.join(ROOT, '.output', 'userscript', 'feed-sanity.user.js');
const PAGES = path.join(import.meta.dirname, 'pages');
const CLIP_WEBM = path.join(PAGES, 'videos', 'clip.webm');

const X_ORIGIN = 'https://x.com';
const REDDIT_ORIGIN = 'https://www.reddit.com';

let cachedUserscript: string | undefined;

function readUserscriptBundle(): string {
  if (cachedUserscript === undefined) {
    if (!existsSync(USERSCRIPT)) {
      throw new Error(`${USERSCRIPT} is missing. Run \`pnpm build:userscript\` first.`);
    }
    cachedUserscript = readFileSync(USERSCRIPT, 'utf8');
  }
  return cachedUserscript;
}

async function openAppearance(page: Page) {
  await page.evaluate(() =>
    (globalThis as unknown as { __openFeedSanityOptions: () => void }).__openFeedSanityOptions(),
  );
  const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Appearance' }).click();
  return dialog;
}

async function mountStatusVideo(page: Page, id: string): Promise<void> {
  await page.evaluate((videoId) => {
    const tweet = document.querySelector('#main-post')!;
    const player = document.createElement('div');
    player.setAttribute('data-testid', 'videoPlayer');
    const video = document.createElement('video');
    video.id = videoId;
    player.append(video);
    tweet.append(player);
  }, id);
}

async function installHarness(
  page: Page,
  initialStore: Record<string, unknown>,
  cookies: string,
): Promise<void> {
  const bundle = readUserscriptBundle();
  await page.addInitScript(
    ({ initial, cookieStr }) => {
      if (globalThis.self !== globalThis.top) {
        return;
      }
      const STORAGE_KEY = '__fs_e2e_theme_audit_store__';
      if (!sessionStorage.getItem(STORAGE_KEY)) {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
      }
      const readAll = (): Record<string, unknown> =>
        JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>;
      const writeAll = (next: Record<string, unknown>): void =>
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      const listeners = new Map<
        string,
        Set<(name: string, oldVal: unknown, newVal: unknown, remote: boolean) => void>
      >();
      Object.defineProperty(document, 'cookie', { get: () => cookieStr, configurable: true });
      const menuCommands = new Map<string, () => void>();
      (globalThis as unknown as Record<string, unknown>).__openFeedSanityOptions = () => {
        for (const [caption, fn] of menuCommands) {
          if (/options/i.test(caption)) {
            fn();
            return;
          }
        }
        menuCommands.values().next().value?.();
      };
      (globalThis as unknown as Record<string, unknown>).GM = {
        getValue: async (key: string) => readAll()[key],
        setValue: async (key: string, value: unknown) => {
          const all = readAll();
          const prev = all[key];
          all[key] = value;
          writeAll(all);
          for (const cb of listeners.get(key) ?? []) {
            cb(key, prev, value, false);
          }
        },
        registerMenuCommand: (caption: string, onClick: () => void) => {
          menuCommands.set(caption, onClick);
        },
      };
      (globalThis as unknown as Record<string, unknown>).GM_addValueChangeListener = (
        key: string,
        cb: (name: string, oldVal: unknown, newVal: unknown, remote: boolean) => void,
      ) => {
        let set = listeners.get(key);
        if (!set) {
          set = new Set();
          listeners.set(key, set);
        }
        set.add(cb);
      };
    },
    { initial: initialStore, cookieStr: cookies },
  );
  await page.addInitScript({
    content: `if (globalThis.self === globalThis.top) {\n${bundle}\n}`,
  });
}

/** Default `u_<key>` values for a shader's declared params, encoded the way the runner uploads them. */
function defaultParamUniforms(shader: CustomShaderSpec): Array<[string, number[]]> {
  const specs = shader.params ?? [];
  const values = resolveEffectParams(specs, undefined);
  return specs.flatMap((spec): Array<[string, number[]]> => {
    const encoded = encodeShaderParam(spec, values[spec.key]);
    return encoded ? [[`u_${spec.key}`, [...encoded]]] : [];
  });
}

/**
 * Compiles, links, and draws one frame of a full Tier 3 fragment source on the
 * page's real WebGL 1 implementation. Runs inside the browser.
 */
function compileAndDrawShader({
  source,
  params,
}: {
  readonly source: string;
  readonly params: Array<[string, number[]]>;
}): {
  readonly webgl: boolean;
  readonly log: string;
  readonly glError: number;
  readonly brightest: number;
  readonly opaque: boolean;
} {
  const width = 160;
  const height = 90;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const gl = canvas.getContext('webgl');
  if (!gl) {
    return { webgl: false, log: '', glError: 0, brightest: 0, opaque: false };
  }
  const failed = (log: string) => ({ webgl: true, log, glError: 0, brightest: 0, opaque: false });
  const shaders: WebGLShader[] = [];
  let program: WebGLProgram | null = null;
  let buffer: WebGLBuffer | null = null;
  try {
    program = gl.createProgram();
    if (!program) {
      return failed('could not allocate a program');
    }
    const linked = program;
    const stages: Array<[number, string]> = [
      [
        gl.VERTEX_SHADER,
        'attribute vec2 aPosition;\nvoid main() { gl_Position = vec4(aPosition, 0.0, 1.0); }',
      ],
      [gl.FRAGMENT_SHADER, source],
    ];
    for (const [type, code] of stages) {
      const shader = gl.createShader(type);
      if (!shader) {
        return failed('could not allocate a shader');
      }
      shaders.push(shader);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        return failed(gl.getShaderInfoLog(shader) || 'compile failed');
      }
      gl.attachShader(linked, shader);
    }
    gl.linkProgram(linked);
    if (!gl.getProgramParameter(linked, gl.LINK_STATUS)) {
      return failed(gl.getProgramInfoLog(linked) || 'link failed');
    }
    buffer = gl.createBuffer();
    if (!buffer) {
      return failed('could not allocate a vertex buffer');
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    // biome-ignore lint/correctness/useHookAtTopLevel: WebGL API method, not a React hook
    gl.useProgram(linked);
    const position = gl.getAttribLocation(linked, 'aPosition');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.viewport(0, 0, width, height);

    const set = (name: string, values: number[]): void => {
      const loc = gl.getUniformLocation(linked, name);
      if (values.length === 1) {
        gl.uniform1fv(loc, values);
      } else if (values.length === 2) {
        gl.uniform2fv(loc, values);
      } else if (values.length === 3) {
        gl.uniform3fv(loc, values);
      } else {
        gl.uniform4fv(loc, values);
      }
    };
    // A pointer sweeping over the water plus one fresh click exercise every interactive branch.
    set('u_resolution', [width, height]);
    set('u_time', [12]);
    set('u_isDark', [1]);
    set('u_pointer', [0.3, 0.3, 1, 1]);
    set('u_pointerVel', [0.8, 0.1]);
    set('u_scroll', [0.5, 0.4]);
    set('u_dayPhase', [0.9]);
    set('u_moonPhase', [0.5]);
    set('u_bg', [0.02, 0.05, 0.09]);
    set('u_surface', [0.04, 0.09, 0.15]);
    set('u_text', [0.91, 0.96, 0.98]);
    set('u_border', [0.11, 0.21, 0.31]);
    set('u_accent', [0.27, 0.85, 1]);
    set('u_accent2', [0.37, 0.95, 0.76]);
    set('u_danger', [1, 0.54, 0.48]);
    set('u_click', [0.2, 0.8, 0.3, 2]);
    gl.uniform4fv(
      gl.getUniformLocation(linked, 'u_clicks[0]'),
      new Float32Array([0.7, 0.3, 0.4, 1, 0.2, 0.8, 0.3, 1, 0.5, 0.5, 999, 0, 0.5, 0.5, 999, 0]),
    );
    for (const [name, values] of params) {
      set(name, values);
    }

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let brightest = 0;
    let opaque = true;
    for (let i = 0; i < pixels.length; i += 4) {
      brightest = Math.max(brightest, pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0);
      opaque &&= pixels[i + 3] === 255;
    }
    return { webgl: true, log: '', glError: gl.getError(), brightest, opaque };
  } finally {
    if (buffer) {
      gl.deleteBuffer(buffer);
    }
    for (const shader of shaders) {
      gl.deleteShader(shader);
    }
    if (program) {
      gl.deleteProgram(program);
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

async function routeAudit(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  if (url.pathname === '/clip.webm') {
    await route.fulfill({ path: CLIP_WEBM, contentType: 'video/webm' });
    return;
  }
  if (url.origin === X_ORIGIN && url.pathname === '/status-audit') {
    // Realistic X status page with:
    // 1. Sticky "Post" header inside a transparent wrapper (tests ZERO resize / ZERO header occlusion!)
    // 2. Brand-new unknown atomic classes `.r-brand-new-card` & `.r-brand-new-ink` NOT in xThemeMapping!
    // 3. Inline dark popup & light-on-light text that only Layer 2 Self-Healer can catch!
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Post / X</title>
    <style>
      body { margin: 0; background: rgb(0, 0, 0); color: rgb(231, 233, 234); font-family: system-ui, sans-serif; }
      [data-testid="primaryColumn"] { width: 600px; margin: 0 auto; position: relative; }
      .sticky-shell { position: sticky; top: 0; z-index: 3; }
      .r-5zmot { background-color: rgba(0, 0, 0, 0.65); height: 53px; display: flex; align-items: center; padding: 0 16px; box-sizing: border-box; }
      .transparent-spacer { position: relative; background-color: rgba(0, 0, 0, 0); }
      .r-brand-new-card { background-color: rgb(32, 35, 39); border: 1px solid rgb(47, 51, 54); border-radius: 12px; padding: 14px; margin: 12px 0; }
      .r-brand-new-ink { color: rgb(231, 233, 234); }
      article[data-testid="tweet"] { padding: 16px; }
    </style>
  </head>
  <body>
    <div id="react-root">
      <main role="main">
        <div data-testid="primaryColumn">
          <div class="transparent-spacer">
            <div class="sticky-shell">
              <div id="post-header-bar" class="r-5zmot">
                <h2 id="post-header-title" class="r-brand-new-ink" style="margin: 0; font-size: 18px;">Post</h2>
              </div>
            </div>
            <article id="main-post" data-testid="tweet">
              <div id="main-post-text" data-testid="tweetText" class="r-brand-new-ink">First line of the actual post should never be covered by the Post header!</div>
            </article>
            <section id="unknown-new-card" class="r-brand-new-card">
              <span id="unknown-new-text" class="r-brand-new-ink">Newly shipped X feature card</span>
            </section>
          </div>
        </div>
      </main>
    </div>
  </body>
</html>`,
    });
    return;
  }
  if (url.origin === REDDIT_ORIGIN && (url.pathname === '/' || url.pathname === '/index.html')) {
    await route.fulfill({
      path: path.join(PAGES, 'reddit', 'index.html'),
      contentType: 'text/html',
    });
    return;
  }
  await route.abort('blockedbyclient');
}

const FOREGROUND_SELECTOR = '[data-feed-sanity="theme-foreground"]';
/**
 * Runs in the page. Counts strongly coloured pixels in a canvas: every row, or only the
 * bottom `rows` when that is above zero. `shadowHost` names the element whose shadow root
 * holds the canvas, or is `null` for a canvas in the page itself.
 */
function countVividPixels(target: {
  shadowHost: string | null;
  canvas: string;
  rows: number;
  minSpread: number;
  minAlpha: number;
}): number {
  const root = target.shadowHost ? document.querySelector(target.shadowHost)?.shadowRoot : document;
  const canvas = root?.querySelector<HTMLCanvasElement>(target.canvas);
  const g = canvas?.getContext('2d');
  if (!canvas || !g) {
    return 0;
  }
  const rows = target.rows > 0 ? Math.min(target.rows, canvas.height) : canvas.height;
  const { data } = g.getImageData(0, canvas.height - rows, canvas.width, rows);
  let vivid = 0;
  for (let i = 0; i < data.length; i += 4) {
    const spread =
      Math.max(data[i]!, data[i + 1]!, data[i + 2]!) -
      Math.min(data[i]!, data[i + 1]!, data[i + 2]!);
    if (data[i + 3]! >= target.minAlpha && spread > target.minSpread) {
      vivid += 1;
    }
  }
  return vivid;
}

/**
 * Runs in the page. Presses `button` and reports the click effect it spawned, counted in the
 * same task as the press so no particle can finish in between.
 */
function fireClickBurst(button: Element): {
  particles: number;
  firstBackground: string;
  lastBackground: string;
} {
  const overlaySelector = '[data-feed-sanity="theme-click-fx"]';
  document.querySelector(overlaySelector)?.shadowRoot?.replaceChildren();
  button.dispatchEvent(
    new PointerEvent('pointerdown', {
      button: 0,
      clientX: 60,
      clientY: 60,
      bubbles: true,
      composed: true,
    }),
  );
  const particles = document.querySelector(overlaySelector)?.shadowRoot;
  const background = (el: Element | null | undefined): string =>
    (el as HTMLElement | null | undefined)?.style.backgroundImage ?? '';
  return {
    particles: particles?.childElementCount ?? 0,
    firstBackground: background(particles?.firstElementChild),
    lastBackground: background(particles?.lastElementChild),
  };
}

test.describe('adaptive theme & layout-integrity audit E2E', () => {
  let context: BrowserContext;

  test.beforeAll(async () => {
    context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      // Software WebGL keeps the Tier 3 shader smoke check meaningful on GPU-less runners.
      args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--enable-unsafe-swiftshader'],
    });
    await context.route('**/*', routeAudit);
  });

  test.afterAll(async () => {
    await context.close();
  });

  test('X status page: preserves Post header geometry with zero occlusion, auto-themes unknown classes & late inline popups, and passes live Appearance Audit', async () => {
    const page = await context.newPage();
    try {
      await installHarness(page, {}, 'twid=u%3D424242');
      await page.goto(`${X_ORIGIN}/status-audit`);

      // Capture pre-theme geometry of the sticky "Post" header and the actual post below it.
      const before = await page.evaluate(() => ({
        header: document.querySelector('#post-header-bar')!.getBoundingClientRect().toJSON(),
        postText: document.querySelector('#main-post-text')!.getBoundingClientRect().toJSON(),
      }));
      expect(before.header.bottom).toBeLessThanOrEqual(before.postText.top);

      // Switch to Warm Paper (light theme on dark-mode X!).
      await page.evaluate(() =>
        (
          globalThis as unknown as { __openFeedSanityOptions: () => void }
        ).__openFeedSanityOptions(),
      );
      const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Appearance' }).click();
      await dialog.getByRole('button', { name: /Warm Paper/i }).click();

      // 1. Layer 1 Adaptive Compiler automatically themed `.r-brand-new-card` & `.r-brand-new-ink`
      //    even though neither class name exists anywhere in `xThemeMapping.ts`!
      await expect
        .poll(() =>
          page.evaluate(() => ({
            cardBg: getComputedStyle(document.querySelector('#unknown-new-card')!).backgroundColor,
            cardText: getComputedStyle(document.querySelector('#unknown-new-text')!).color,
            spacerBg: getComputedStyle(document.querySelector('.transparent-spacer')!)
              .backgroundColor,
          })),
        )
        .toEqual({
          cardBg: 'rgb(253, 250, 244)',
          cardText: 'rgb(43, 36, 28)',
          spacerBg: 'rgba(0, 0, 0, 0)',
        });

      // 2. Sticky "Post" header kept exact dimensions (<= 1px delta) and does NOT cover the post!
      const after = await page.evaluate(() => ({
        header: document.querySelector('#post-header-bar')!.getBoundingClientRect().toJSON(),
        postText: document.querySelector('#main-post-text')!.getBoundingClientRect().toJSON(),
      }));
      expect(Math.abs(after.header.height - before.header.height)).toBeLessThanOrEqual(1);
      expect(Math.abs(after.header.top - before.header.top)).toBeLessThanOrEqual(1);
      expect(Math.abs(after.postText.top - before.postText.top)).toBeLessThanOrEqual(1);
      expect(after.header.bottom).toBeLessThanOrEqual(after.postText.top);

      // 3. Dynamically inject a brand-new late-mounted inline-styled dark popup + light-on-light text
      //    AND a brand-new lazily loaded `<style>` chunk after theming is already active!
      await page.evaluate(() => {
        const lazyStyle = document.createElement('style');
        lazyStyle.textContent =
          '.x-lazy-chunk { background-color: rgb(32, 35, 39); color: rgb(231, 233, 234); padding: 12px; }';
        document.head.append(lazyStyle);

        const lazyCard = document.createElement('div');
        lazyCard.id = 'lazy-chunk-card';
        lazyCard.className = 'x-lazy-chunk';
        lazyCard.textContent = 'Lazily loaded X Money widget';

        // Intentionally avoid `role="dialog"` and hardcoded `rgb(231, 233, 234)` so ONLY
        // Layer 2 `ThemeHealer` (not static `xThemeMapping`) can heal this unknown inline widget!
        const inlinePopup = document.createElement('div');
        inlinePopup.id = 'late-inline-popup';
        inlinePopup.style.cssText =
          'background-color: rgb(24, 26, 30); color: rgb(225, 228, 232); padding: 12px; margin-top: 8px;';
        const span = document.createElement('span');
        span.id = 'late-inline-text';
        span.style.color = 'rgb(225, 228, 232)';
        span.textContent = 'Late inline-styled popup';
        inlinePopup.append(span);

        document.querySelector('[data-testid="primaryColumn"]')?.append(lazyCard, inlinePopup);
      });

      // Layer 1 automatically compiles the lazy `<style>` chunk AND Layer 2 stamps heal attributes!
      await expect
        .poll(() =>
          page.evaluate(() => {
            const popup = document.querySelector('#late-inline-popup')!;
            const text = document.querySelector('#late-inline-text')!;
            return {
              lazyBg: getComputedStyle(document.querySelector('#lazy-chunk-card')!).backgroundColor,
              lazyText: getComputedStyle(document.querySelector('#lazy-chunk-card')!).color,
              popupBg: getComputedStyle(popup).backgroundColor,
              popupText: getComputedStyle(text).color,
              healBgAttr: popup.getAttribute('data-fs-heal-bg'),
              healFgAttr: text.getAttribute('data-fs-heal-fg'),
            };
          }),
        )
        .toEqual({
          lazyBg: 'rgb(253, 250, 244)',
          lazyText: 'rgb(43, 36, 28)',
          popupBg: 'rgb(253, 250, 244)',
          popupText: 'rgb(43, 36, 28)',
          healBgAttr: 'surface',
          healFgAttr: 'text',
        });

      // 4. Open Theme health & layout check, click "Auto-heal now" and assert 100% coverage & 0 issues!
      await dialog.getByRole('button', { name: /Theme health & layout check/i }).click();
      await dialog.getByRole('button', { name: 'Auto-heal now' }).click();
      await expect(dialog.getByText(/100% coverage/)).toBeVisible();
      await expect(
        dialog.getByText(/0 contrast, 0 unthemed surfaces, 0 layout shifts, 0 header overlaps/),
      ).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('Reddit Shreddit: passes live Shadow DOM Appearance Audit under Catppuccin Mocha with zero violations', async () => {
    const page = await context.newPage();
    try {
      await installHarness(
        page,
        { 'v2/sites': { reddit: true } },
        'loid=auditrddt1234.1.1700000000',
      );
      await page.goto(`${REDDIT_ORIGIN}/`);

      await page.evaluate(() =>
        (
          globalThis as unknown as { __openFeedSanityOptions: () => void }
        ).__openFeedSanityOptions(),
      );
      const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Appearance' }).click();
      await dialog.getByRole('button', { name: /Catppuccin Mocha/i }).click();

      await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
        .toBe('rgb(30, 30, 46)');

      await dialog.getByRole('button', { name: /Theme health & layout check/i }).click();
      await dialog.getByRole('button', { name: 'Audit page' }).click();
      await expect(dialog.getByText(/100% coverage/)).toBeVisible();
      await expect(
        dialog.getByText(/0 contrast, 0 unthemed surfaces, 0 layout shifts, 0 header overlaps/),
      ).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('X typography applies to host page text, Crimson Velvet passes Audit, and custom video speed persists across reloads', async () => {
    const page = await context.newPage();
    try {
      await installHarness(page, {}, 'twid=u%3D888999');
      await page.goto(`${X_ORIGIN}/status-audit`);

      await mountStatusVideo(page, 'x-status-video');

      // 1. Open Appearance -> pick Crimson Velvet + Editorial Serif (instant apply).
      const dialog = await openAppearance(page);
      await dialog.getByRole('button', { name: /Crimson Velvet/i }).click();
      await dialog.getByLabel('Typography').selectOption('serif');

      // Verify Typography changed the actual host X tweet text font-family (not just the dialog)!
      await expect
        .poll(() =>
          page.evaluate(() => ({
            tweetFont: getComputedStyle(document.querySelector('[data-testid="tweetText"]')!)
              .fontFamily,
            bg: getComputedStyle(document.body).backgroundColor,
          })),
        )
        .toEqual({
          tweetFont: expect.stringContaining('Georgia'),
          bg: 'rgb(17, 9, 13)',
        });

      await dialog.getByRole('button', { name: /Theme health & layout check/i }).click();
      await dialog.getByRole('button', { name: 'Audit page' }).click();
      await expect(dialog.getByText(/100% coverage/)).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Auto-heal now' })).toBeDisabled();
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();

      // 2. Open X's native Playback speed menu (rendered inside videoPlayer popover) and set custom speed `1.17x`.
      await page.evaluate(() => {
        const player = document.querySelector('[data-testid="videoPlayer"]') as HTMLElement;
        const popover = document.createElement('div');
        popover.id = 'x-video-settings-popover';
        const list = document.createElement('div');
        for (const label of ['0.25x', '0.5x', '0.75x', 'Normal', '1.25x', '1.5x', '1.75x', '2x']) {
          const item = document.createElement('div');
          item.setAttribute('role', 'button');
          item.setAttribute('tabindex', '0');
          item.textContent = label;
          list.append(item);
        }
        popover.append(list);
        player.append(popover);
      });

      const speedInput = page.getByRole('textbox', { name: 'Custom playback speed' });
      await expect(speedInput).toBeVisible();
      await speedInput.fill('1.17');
      await speedInput.press('Enter');

      await expect
        .poll(() =>
          page.evaluate(
            () => (document.querySelector('#x-status-video') as HTMLVideoElement).playbackRate,
          ),
        )
        .toBeCloseTo(1.17, 2);

      // 2b. Return to the parent gear menu and verify "Playback speed · 1.17x" is shown live.
      await page.evaluate(() => {
        const popover = document.querySelector('#x-video-settings-popover') as HTMLElement;
        popover.innerHTML =
          '<div role="button" tabindex="0"><span>Playback speed</span><span>Normal</span></div>';
      });
      await expect(page.locator('[data-feed-sanity="x-speed-parent-value"]')).toHaveText(
        ' · 1.17x',
      );
      await expect(
        page.locator('#x-video-settings-popover [data-fs-speed-native-hidden="true"]'),
      ).toHaveText('Normal');

      // 3. Reload the page and mount a fresh video: saved `1.17x` speed must be remembered!
      await page.reload();
      await mountStatusVideo(page, 'x-reloaded-video');

      await expect
        .poll(() =>
          page.evaluate(
            () => (document.querySelector('#x-reloaded-video') as HTMLVideoElement).playbackRate,
          ),
        )
        .toBeCloseTo(1.17, 2);

      // 4. Creative Studio: Phosphor Rain & Miami Coast live backdrops + click effects on X.
      // Mount a tall spacer, an X search typeahead popup, and a "For you" dropdown trigger + #layers menu.
      await page.evaluate(() => {
        const root = document.querySelector('#react-root')!;
        const layers = document.createElement('div');
        layers.id = 'layers';
        root.prepend(layers);

        const col = document.querySelector('[data-testid="primaryColumn"]')!;
        const tablist = document.createElement('div');
        tablist.setAttribute('role', 'tablist');
        const forYouBtn = document.createElement('button');
        forYouBtn.id = 'for-you-dropdown-btn';
        forYouBtn.type = 'button';
        forYouBtn.textContent = 'For you ▾';
        forYouBtn.addEventListener('click', () => {
          const card = document.createElement('div');
          card.id = 'for-you-menu-card';
          card.className = 'r-kemksi';
          const menu = document.createElement('div');
          menu.setAttribute('role', 'menu');
          menu.setAttribute('data-testid', 'Dropdown');
          menu.textContent = 'For you · Following';
          card.append(menu);
          layers.replaceChildren(card);
        });
        tablist.append(forYouBtn);
        col.prepend(tablist);

        const sidebar = document.createElement('div');
        sidebar.setAttribute('data-testid', 'sidebarColumn');
        const form = document.createElement('form');
        form.setAttribute('role', 'search');
        const popupWrap = document.createElement('div');
        popupWrap.id = 'search-popup-wrapper';
        popupWrap.className = 'r-kemksi';
        const listbox = document.createElement('div');
        listbox.id = 'typeaheadDropdown-1';
        listbox.setAttribute('role', 'listbox');
        listbox.textContent = 'Try searching for people, lists, or keywords';
        popupWrap.append(listbox);
        form.append(popupWrap);
        sidebar.append(form);
        document.querySelector('main[role="main"]')?.append(sidebar);

        const spacer = document.createElement('div');
        spacer.style.height = '2400px';
        col.append(spacer);
      });

      const studioDialog = await openAppearance(page);
      await studioDialog.getByRole('button', { name: /Phosphor Rain/i }).click();

      // Dialog stays fixed in the viewport even when the underlying page scrolls.
      const dialogRectBefore = await studioDialog.boundingBox();
      await page.evaluate(() => window.scrollTo(0, 700));
      const dialogRectAfter = await studioDialog.boundingBox();
      expect(dialogRectBefore).not.toBeNull();
      expect(dialogRectAfter).not.toBeNull();
      expect(Math.abs((dialogRectAfter?.y ?? 0) - (dialogRectBefore?.y ?? 0))).toBeLessThanOrEqual(
        2,
      );
      await page.evaluate(() => window.scrollTo(0, 0));

      const backdrop = page.locator('[data-feed-sanity="theme-backdrop"]');
      await expect(backdrop).toBeVisible();
      await expect(backdrop).toHaveAttribute('data-fs-backdrop', 'digital-rain');
      await expect(backdrop.locator('canvas')).toBeVisible();

      // Root shell becomes transparent so Digital Rain shines through the page margins,
      // while the X search typeahead popup & its wrapper stay opaque and readable.
      await expect
        .poll(() =>
          page.evaluate(() => ({
            rootBg: getComputedStyle(document.querySelector('#react-root')!).backgroundColor,
            listboxBg: getComputedStyle(document.querySelector('#typeaheadDropdown-1')!)
              .backgroundColor,
            wrapperBg: getComputedStyle(document.querySelector('#search-popup-wrapper')!)
              .backgroundColor,
          })),
        )
        .toEqual({
          rootBg: 'rgba(0, 0, 0, 0)',
          listboxBg: expect.not.stringMatching(/^rgba?\(0,\s*0,\s*0,\s*0\)$/),
          wrapperBg: expect.not.stringMatching(/^rgba?\(0,\s*0,\s*0,\s*0\)$/),
        });

      // Switch to Miami Coast (retro horizon sunset + neon palms + spark click FX).
      await studioDialog.getByRole('button', { name: /Miami Coast/i }).click();
      await expect(backdrop).toHaveAttribute('data-fs-backdrop', 'sunset-horizon');
      await expect(backdrop.locator('canvas')).toBeVisible();
      await expect(backdrop.locator('canvas')).toHaveAttribute('data-fs-renderer', 'canvas2d');

      // Opening X's video gear popover (`[role="menu"]` with inline `Playback speed · 1.75x`)
      // must update the speed badge cleanly without freezing the page via a MutationObserver loop.
      await page.evaluate(() => {
        const layers = document.querySelector('#layers')!;
        const gearMenu = document.createElement('div');
        gearMenu.id = 'x-video-gear-popover';
        gearMenu.setAttribute('role', 'menu');
        gearMenu.setAttribute('data-testid', 'Dropdown');
        const row = document.createElement('div');
        row.setAttribute('role', 'menuitem');
        const label = document.createElement('span');
        label.textContent = 'Playback speed · 1.75x';
        row.append(label);
        gearMenu.append(row);
        layers.append(gearMenu);
      });
      await expect(
        page.locator('#x-video-gear-popover [data-feed-sanity="x-speed-parent-value"]'),
      ).toHaveText(' · 1.17x');
      await page.evaluate(() => document.querySelector('#x-video-gear-popover')?.remove());

      // Velvet Silk: satin shader on WebGL, or its Canvas 2D fallback on GPU-less runners.
      // Either way a live canvas renders (never the static CSS wash) and the old one is gone.
      await studioDialog.getByRole('button', { name: /Velvet Silk/i }).click();
      await expect(backdrop).toHaveAttribute('data-fs-backdrop', 'silk');
      await expect(backdrop.locator('canvas')).toHaveCount(1);
      await expect(backdrop.locator('canvas')).toBeVisible();
      await expect(backdrop.locator('canvas')).toHaveAttribute(
        'data-fs-renderer',
        /^(webgl|canvas2d)$/,
      );

      // Event Horizon: flagship Tier 3 WebGL gravitational-lensing shader + Prism pointer angle.
      const shaderErrors: string[] = [];
      const onConsole = (msg: { type: () => string; text: () => string }) => {
        if (msg.type() === 'error' && msg.text().includes('custom shader')) {
          shaderErrors.push(msg.text());
        }
      };
      page.on('console', onConsole);
      try {
        await studioDialog
          .getByRole('group', { name: 'Live themes' })
          .getByRole('button', { name: /Event Horizon/i })
          .click();
        await expect(backdrop).toHaveAttribute('data-fs-backdrop', 'custom-shader');
        await expect(
          studioDialog.getByRole('slider', { name: 'Gravitational lensing' }),
        ).toBeVisible();
        const modeSelect = studioDialog.getByRole('combobox', { name: 'Cosmic mode' });
        await expect(modeSelect).toBeVisible();
        await modeSelect.selectOption('quasar');
        await modeSelect.selectOption('eclipse');
        await modeSelect.selectOption('black-hole');
        await page.mouse.move(420, 180);
        await expect
          .poll(() =>
            page.evaluate(() => document.documentElement.style.getPropertyValue('--fs-ptr-angle')),
          )
          .toMatch(/^\d+deg$/);

        // Luminous Tide: the nature flagship, with two enum tuners, the Moonlit finish, and Tide click FX.
        await studioDialog
          .getByRole('group', { name: 'Live themes' })
          .getByRole('button', { name: /Luminous Tide/i })
          .click();
        await expect(backdrop).toHaveAttribute('data-fs-backdrop', 'custom-shader');
        await expect(studioDialog.getByRole('slider', { name: 'Bioluminescence' })).toBeVisible();
        const skySelect = studioDialog.getByRole('combobox', { name: 'Time of day' });
        await expect(skySelect).toHaveValue('night');
        for (const sky of ['clock', 'dusk', 'dawn', 'night']) {
          await skySelect.selectOption(sky);
        }
        await studioDialog.getByRole('combobox', { name: 'Moon' }).selectOption('crescent');

        // Moonlit replaces Prism: the pointer-angle variable is gone and popups carry the
        // top-lit gradient and waterline shadow, still with no backdrop blur.
        const moonlitButton = studioDialog.getByRole('button', { name: 'Moonlit', exact: true });
        await expect(moonlitButton).toHaveAttribute('aria-pressed', 'true');
        await expect
          .poll(() =>
            page.evaluate(() => {
              const style = getComputedStyle(document.querySelector('#typeaheadDropdown-1')!);
              return {
                ptrAngle: document.documentElement.style.getPropertyValue('--fs-ptr-angle'),
                gradient: style.backgroundImage.startsWith('linear-gradient'),
                waterline: style.boxShadow.includes('-1px'),
                blur: style.backdropFilter,
              };
            }),
          )
          .toEqual({ ptrAngle: '', gradient: true, waterline: true, blur: 'none' });

        // A press on any control spawns the Tide click effect in its own shadow root: two
        // rings and seven motes, led by an oval ring that no other click effect draws.
        // The press and the count share one task so no particle can finish in between.
        const tideBurst = await moonlitButton.evaluate((button) => {
          const overlaySelector = '[data-feed-sanity="theme-click-fx"]';
          document.querySelector(overlaySelector)?.shadowRoot?.replaceChildren();
          button.dispatchEvent(
            new PointerEvent('pointerdown', {
              button: 0,
              clientX: 60,
              clientY: 60,
              bubbles: true,
              composed: true,
            }),
          );
          const particles = document.querySelector(overlaySelector)?.shadowRoot;
          const ring = particles?.firstElementChild as HTMLElement | null | undefined;
          return {
            overlays: document.querySelectorAll(overlaySelector).length,
            particles: particles?.childElementCount ?? 0,
            ovalRing: ring
              ? Number.parseFloat(ring.style.width) > Number.parseFloat(ring.style.height)
              : false,
          };
        });
        expect(tideBurst).toEqual({ overlays: 1, particles: 9, ovalRing: true });
        await page.mouse.move(300, 620);
        await page.mouse.move(520, 600, { steps: 6 });
        expect(shaderErrors).toEqual([]);

        // Deep Space: the Nebula backdrop (always Canvas 2D, never the static CSS wash) with
        // generated tuners, the Glass finish, and Stardust click FX.
        await studioDialog
          .getByRole('group', { name: 'Live themes' })
          .getByRole('button', { name: /Deep Space/i })
          .click();
        await expect(backdrop).toHaveAttribute('data-fs-backdrop', 'nebula');
        await expect(backdrop.locator('canvas')).toHaveCount(1);
        await expect(backdrop.locator('canvas')).toHaveAttribute('data-fs-renderer', 'canvas2d');
        await expect(
          studioDialog
            .getByRole('group', { name: 'Live background effect' })
            .getByRole('button', { name: /Nebula/i }),
        ).toHaveAttribute('aria-pressed', 'true');
        await expect(studioDialog.getByRole('slider', { name: 'Nebula glow' })).toBeVisible();
        await expect(studioDialog.getByRole('checkbox', { name: 'Planet horizon' })).toBeChecked();

        // The sky is built over the first few frames and faded in: the galactic core ends up
        // far brighter than the empty corner of the sky above it.
        await expect
          .poll(() =>
            page.evaluate(() => {
              const canvas = document.querySelector<HTMLCanvasElement>(
                '[data-feed-sanity="theme-backdrop"] canvas',
              );
              const g = canvas?.getContext('2d');
              if (!canvas || !g) {
                return false;
              }
              const brightness = (u: number, v: number): number => {
                const size = 24;
                const { data } = g.getImageData(
                  Math.floor(canvas.width * u),
                  Math.floor(canvas.height * v),
                  size,
                  size,
                );
                let sum = 0;
                for (let i = 0; i < data.length; i += 4) {
                  sum += data[i]! + data[i + 1]! + data[i + 2]!;
                }
                return sum / (size * size);
              };
              return brightness(0.78, 0.68) > brightness(0.5, 0.03) + 120;
            }),
          )
          .toBe(true);

        // A press spawns eight rays, a core flash, and six drifting motes in the click-FX shadow root.
        const glassButton = studioDialog.getByRole('button', { name: 'Glass', exact: true });
        await expect(glassButton).toHaveAttribute('aria-pressed', 'true');
        const stardustBurst = await glassButton.evaluate((button) => {
          const overlaySelector = '[data-feed-sanity="theme-click-fx"]';
          document.querySelector(overlaySelector)?.shadowRoot?.replaceChildren();
          button.dispatchEvent(
            new PointerEvent('pointerdown', {
              button: 0,
              clientX: 60,
              clientY: 60,
              bubbles: true,
              composed: true,
            }),
          );
          return {
            particles: document.querySelector(overlaySelector)?.shadowRoot?.childElementCount ?? 0,
          };
        });
        expect(stardustBurst).toEqual({ particles: 15 });

        // Rainforest Canopy: a built-in engine (WebGL, or Canvas 2D on GPU-less runners, never
        // the static CSS wash) with generated tuners, the Dappled finish, and Petals click FX.
        await studioDialog
          .getByRole('group', { name: 'Live themes' })
          .getByRole('button', { name: /Rainforest Canopy/i })
          .click();
        await expect(backdrop).toHaveAttribute('data-fs-backdrop', 'jungle-canopy');
        await expect(backdrop.locator('canvas')).toHaveCount(1);
        await expect(backdrop.locator('canvas')).toHaveAttribute(
          'data-fs-renderer',
          /^(webgl|canvas2d)$/,
        );
        await expect(
          studioDialog
            .getByRole('group', { name: 'Live background effect' })
            .getByRole('button', { name: /Jungle Canopy/i }),
        ).toHaveAttribute('aria-pressed', 'true');
        await expect(studioDialog.getByRole('slider', { name: 'Sunbeams' })).toBeVisible();
        const canopyTime = studioDialog.getByRole('combobox', { name: 'Time of day' });
        await expect(canopyTime).toHaveValue('morning');
        for (const time of ['dawn', 'golden', 'dusk', 'night', 'clock', 'morning']) {
          await canopyTime.selectOption(time);
        }
        await expect(backdrop.locator('canvas')).toHaveCount(1);

        // Dappled lays static pools of light over popups, again with no backdrop blur.
        const dappledButton = studioDialog.getByRole('button', { name: 'Dappled', exact: true });
        await expect(dappledButton).toHaveAttribute('aria-pressed', 'true');
        await expect
          .poll(() =>
            page.evaluate(() => {
              const style = getComputedStyle(document.querySelector('#typeaheadDropdown-1')!);
              return {
                pools: style.backgroundImage.split('radial-gradient(').length - 1,
                blur: style.backdropFilter,
              };
            }),
          )
          .toEqual({ pools: 4, blur: 'none' });

        // A press spawns one round dew ring, one bead, and six petals in the click-FX shadow root.
        const petalBurst = await dappledButton.evaluate((button) => {
          const overlaySelector = '[data-feed-sanity="theme-click-fx"]';
          document.querySelector(overlaySelector)?.shadowRoot?.replaceChildren();
          button.dispatchEvent(
            new PointerEvent('pointerdown', {
              button: 0,
              clientX: 60,
              clientY: 60,
              bubbles: true,
              composed: true,
            }),
          );
          const particles = document.querySelector(overlaySelector)?.shadowRoot;
          const ring = particles?.firstElementChild as HTMLElement | null | undefined;
          const petal = particles?.lastElementChild as HTMLElement | null | undefined;
          return {
            particles: particles?.childElementCount ?? 0,
            roundRing: ring ? ring.style.width === ring.style.height : false,
            petalShape: petal?.style.borderRadius ?? '',
          };
        });
        expect(petalBurst).toEqual({ particles: 8, roundRing: true, petalShape: '0px 100%' });

        // Coral Lagoon: daylight aerial shoreline engine with Sea Glass finish & Seafoam click FX.
        await studioDialog
          .getByRole('group', { name: 'Live themes' })
          .getByRole('button', { name: /Coral Lagoon/i })
          .click();
        await expect(backdrop).toHaveAttribute('data-fs-backdrop', 'coral-shoreline');
        await expect(backdrop.locator('canvas')).toHaveCount(1);
        await expect(backdrop.locator('canvas')).toHaveAttribute(
          'data-fs-renderer',
          /^(webgl|canvas2d)$/,
        );
        await expect(
          studioDialog
            .getByRole('group', { name: 'Live background effect' })
            .getByRole('button', { name: /Coral Shoreline/i }),
        ).toHaveAttribute('aria-pressed', 'true');
        await expect(studioDialog.getByRole('slider', { name: 'Water caustics' })).toBeVisible();
        const shorelineTime = studioDialog.getByRole('combobox', { name: 'Time of day' });
        await expect(shorelineTime).toHaveValue('noon');
        for (const time of ['sunrise', 'sunset', 'moonlit', 'clock', 'noon']) {
          await shorelineTime.selectOption(time);
        }

        // Sea Glass lays three static caustic light washes over popups with zero backdrop blur.
        const seaGlassButton = studioDialog.getByRole('button', { name: 'Sea Glass', exact: true });
        await expect(seaGlassButton).toHaveAttribute('aria-pressed', 'true');
        await expect
          .poll(() =>
            page.evaluate(() => {
              const style = getComputedStyle(document.querySelector('#typeaheadDropdown-1')!);
              return {
                washes: style.backgroundImage.split('radial-gradient(').length - 1,
                blur: style.backdropFilter,
              };
            }),
          )
          .toEqual({ washes: 3, blur: 'none' });

        // A press spawns two surf spray rings and seven buoyant sea-bubbles in the click-FX shadow root.
        const seafoamBurst = await seaGlassButton.evaluate((button) => {
          const overlaySelector = '[data-feed-sanity="theme-click-fx"]';
          document.querySelector(overlaySelector)?.shadowRoot?.replaceChildren();
          button.dispatchEvent(
            new PointerEvent('pointerdown', {
              button: 0,
              clientX: 60,
              clientY: 60,
              bubbles: true,
              composed: true,
            }),
          );
          const particles = document.querySelector(overlaySelector)?.shadowRoot;
          return {
            particles: particles?.childElementCount ?? 0,
          };
        });
        expect(seafoamBurst).toEqual({ particles: 9 });

        // Christmas Eve: the Snowy Lane backdrop (always Canvas 2D) plus a decoration layer in
        // front of the page that holds frost in the two bottom corners and the close snow.
        const liveThemes = studioDialog.getByRole('group', { name: 'Live themes' });
        const foreground = page.locator(FOREGROUND_SELECTOR);
        const decorations = (): Promise<{ canvases: number; flakes: number; atTop: number }> =>
          page.evaluate((selector) => {
            const root = document.querySelector(selector)?.shadowRoot;
            const canvases = [...(root?.querySelectorAll('canvas') ?? [])];
            return {
              canvases: canvases.length,
              flakes: root?.querySelectorAll('span').length ?? 0,
              // Nothing may be pinned along the top edge, where a page keeps its own controls.
              atTop: canvases.filter((canvas) => canvas.getBoundingClientRect().top < 100).length,
            };
          }, FOREGROUND_SELECTOR);
        // Reads how a finish dressed a popup: how many trim rows repeat along its top edge.
        const popupTrim = (): Promise<{ rows: number; sweeps: number; blur: string }> =>
          page.evaluate(() => {
            const style = getComputedStyle(document.querySelector('#typeaheadDropdown-1')!);
            return {
              rows: style.backgroundRepeat.split('repeat-x').length - 1,
              sweeps: style.backgroundImage.split('conic-gradient(').length - 1,
              blur: style.backdropFilter,
            };
          });
        await liveThemes.getByRole('button', { name: /Christmas Eve/i }).click();
        await expect(backdrop).toHaveAttribute('data-fs-backdrop', 'snowy-lane');
        await expect(backdrop.locator('canvas')).toHaveCount(1);
        await expect(backdrop.locator('canvas')).toHaveAttribute('data-fs-renderer', 'canvas2d');
        await expect(foreground).toHaveCount(1);
        await expect(foreground).toHaveCSS('pointer-events', 'none');
        await expect
          .poll(decorations)
          .toEqual({ canvases: FROST_CORNERS, flakes: CLOSE_FLAKES, atTop: 0 });

        // The street is really painted: lit windows and coloured bulbs put strongly coloured
        // pixels across the lower part of the scene, where a bare night sky has none.
        await expect
          .poll(() =>
            page.evaluate(countVividPixels, {
              shadowHost: null,
              canvas: '[data-feed-sanity="theme-backdrop"] canvas',
              rows: 0,
              minSpread: 120,
              minAlpha: 200,
            }),
          )
          .toBeGreaterThan(800);

        // Nothing in the layer can be hit: the page under the frost still gets the pointer.
        expect(
          await page.evaluate(
            (selector) =>
              document.elementFromPoint(20, globalThis.innerHeight - 20)?.closest(selector) ?? null,
            FOREGROUND_SELECTOR,
          ),
        ).toBeNull();

        const lightPattern = studioDialog.getByRole('combobox', { name: 'Light pattern' });
        await expect(lightPattern).toHaveValue('twinkle');
        for (const pattern of ['chase', 'fade', 'steady', 'twinkle']) {
          await lightPattern.selectOption(pattern);
        }
        await expect(
          studioDialog.getByRole('checkbox', { name: 'Life on the street' }),
        ).toBeChecked();
        await studioDialog.getByRole('checkbox', { name: 'Frost on the glass' }).uncheck();
        await expect.poll(decorations).toEqual({ canvases: 0, flakes: CLOSE_FLAKES, atTop: 0 });
        // With the last decoration gone the layer leaves the page.
        await studioDialog.getByRole('checkbox', { name: 'Snow in front of the page' }).uncheck();
        await expect(foreground).toHaveCount(0);

        // Snowcap piles a drift on the top edge of popups, with no blur: four kinds of lump and
        // their undersides, and four icicles drawn as sweeps that taper to a point.
        const snowcapButton = studioDialog.getByRole('button', { name: 'Snowcap', exact: true });
        await expect(snowcapButton).toHaveAttribute('aria-pressed', 'true');
        await expect.poll(popupTrim).toEqual({ rows: 12, sweeps: 4, blur: 'none' });

        // A press shakes loose one puff of snow and seven flakes, each three crossed hairlines.
        const snowBurst = await snowcapButton.evaluate(fireClickBurst);
        expect(snowBurst.particles).toBe(8);
        expect(snowBurst.lastBackground.split('linear-gradient(').length - 1).toBe(3);

        // Sweet Shop: the Penny Candy backdrop takes the foreground layer down with the lane,
        // and brings a gumball pile that fills in along the floor.
        await liveThemes.getByRole('button', { name: /Sweet Shop/i }).click();
        await expect(backdrop).toHaveAttribute('data-fs-backdrop', 'penny-candy');
        await expect(backdrop.locator('canvas')).toHaveCount(1);
        await expect(backdrop.locator('canvas')).toHaveAttribute('data-fs-renderer', 'canvas2d');
        await expect(foreground).toHaveCount(0);
        await expect(studioDialog.getByRole('slider', { name: 'Floating sweets' })).toBeVisible();
        await expect(studioDialog.getByRole('checkbox', { name: 'Gumball pile' })).toBeChecked();
        // Gumballs are far more strongly coloured than the pastel wall behind them.
        await expect
          .poll(() =>
            page.evaluate(countVividPixels, {
              shadowHost: null,
              canvas: '[data-feed-sanity="theme-backdrop"] canvas',
              rows: 14,
              minSpread: 130,
              minAlpha: 0,
            }),
          )
          .toBeGreaterThan(300);

        // Candy Glaze drips icing along the top edge of popups as three tiled rows.
        const glazeButton = studioDialog.getByRole('button', { name: 'Candy Glaze', exact: true });
        await expect(glazeButton).toHaveAttribute('aria-pressed', 'true');
        await expect.poll(popupTrim).toEqual({ rows: 3, sweeps: 0, blur: 'none' });

        // A press spins one peppermint and throws eleven sprinkles.
        const sprinkleBurst = await glazeButton.evaluate(fireClickBurst);
        expect(sprinkleBurst.particles).toBe(12);
        expect(sprinkleBurst.firstBackground.startsWith('conic-gradient(')).toBe(true);
      } finally {
        page.off('console', onConsole);
      }

      // Close dialog and verify the "For you" dropdown button is clickable under a live Studio theme
      // and opens its #layers dropdown menu with a non-transparent surface.
      await studioDialog.getByRole('button', { name: 'Close' }).click();
      await expect(studioDialog).toBeHidden();
      await page.locator('#for-you-dropdown-btn').click();
      await expect(page.locator('#for-you-menu-card [role="menu"]')).toBeVisible();
      const menuBg = await page.evaluate(
        () => getComputedStyle(document.querySelector('#for-you-menu-card')!).backgroundColor,
      );
      expect(menuBg).not.toMatch(/^rgba?\(0,\s*0,\s*0,\s*0\)$/);

      // Reopen and reset to site default: tears down the backdrop and Prism var with zero residue.
      const resetDialog = await openAppearance(page);
      await resetDialog.getByRole('button', { name: 'Reset to site default' }).click();
      await expect(backdrop).toHaveCount(0);
      await expect
        .poll(() =>
          page.evaluate(() => document.documentElement.style.getPropertyValue('--fs-ptr-angle')),
        )
        .toBe('');
    } finally {
      await page.close();
    }
  });

  test('flagship Tier 3 shaders compile, link, and draw on real Chromium WebGL with zero GLSL errors', async () => {
    const page = await context.newPage();
    try {
      for (const [name, shader] of [
        ['event-horizon', EVENT_HORIZON_SHADER],
        ['luminous-tide', LUMINOUS_TIDE_SHADER],
      ] as const) {
        const source = buildCustomFragmentSource(shader);
        expect(source, name).not.toBeNull();
        const params = defaultParamUniforms(shader);
        if (name === 'luminous-tide') {
          params.push(['u_meteors', [1]]);
        }
        const result = await page.evaluate(compileAndDrawShader, {
          source: source ?? '',
          params,
        });
        // A null context would make this check pass without compiling anything.
        expect(result.webgl, `${name}: WebGL 1 context`).toBe(true);
        expect(result.log, `${name}: GLSL compile/link log`).toBe('');
        expect(result.glError, `${name}: gl.getError()`).toBe(0);
        // Every pixel is opaque and the frame is not blank.
        expect(result.opaque, `${name}: opaque output`).toBe(true);
        expect(result.brightest, `${name}: brightest channel`).toBeGreaterThan(80);
      }

      // Jungle Canopy is a built-in engine, so its fragment source is compiled as shipped. No
      // foliage texture is bound here: the light, mist, and motes must draw on their own.
      const canopyUniforms: Array<[string, number[]]> = [
        ['uResolution', [160, 90]],
        ['uTime', [12]],
        ['uPointer', [0.3, 0.3, 1]],
        ['uClick', [0.5, 0.5, 0.2, 1]],
        ['uScroll', [0.5, 0.4]],
        ['uDeep', [0.02, 0.06, 0.04]],
        ['uHaze', [0.1, 0.27, 0.18]],
        ['uLeafNear', [0.04, 0.13, 0.08]],
        ['uLeafLit', [0.27, 0.56, 0.3]],
        ['uLeafMid', [0.08, 0.22, 0.15]],
        ['uLight', [0.97, 0.87, 0.6]],
        ['uMote', [1, 0.95, 0.8]],
        ['uSun', [0.3, 1.28, 1, 0]],
        ['uTune', [1, 0.64, 1, 1]],
        ['uBreeze', [1]],
      ];
      const canopy = await page.evaluate(compileAndDrawShader, {
        source: CANOPY_FRAGMENT,
        params: canopyUniforms,
      });
      expect(canopy.webgl, 'canopy: WebGL 1 context').toBe(true);
      expect(canopy.log, 'canopy: GLSL compile/link log').toBe('');
      expect(canopy.glError, 'canopy: gl.getError()').toBe(0);
      expect(canopy.opaque, 'canopy: opaque output').toBe(true);
      expect(canopy.brightest, 'canopy: brightest channel').toBeGreaterThan(80);

      // Coral Shoreline built-in WebGL fragment shader smoke check.
      const shorelineUniforms: Array<[string, number[]]> = [
        ['uResolution', [160, 90]],
        ['uTime', [14]],
        ['uPointer', [0.7, 0.4, 1]],
        ['uPointerVel', [0.4, -0.1]],
        ['uScroll', [0.3, 0.25]],
        ['uSandDry', [0.95, 0.91, 0.84]],
        ['uSandWet', [0.85, 0.79, 0.69]],
        ['uWaterShallow', [0.56, 0.94, 0.9]],
        ['uWaterMid', [0.12, 0.78, 0.78]],
        ['uWaterDeep', [0.04, 0.49, 0.62]],
        ['uCaustic', [1, 0.97, 0.84]],
        ['uFoam', [1, 1, 1]],
        ['uCoral', [0.89, 0.43, 0.35]],
        ['uPalmShadow', [0.04, 0.45, 0.56]],
        ['uSkySpec', [1, 1, 1]],
        ['uMood', [0.026, -0.032, 1.15, 1]],
        ['uTune', [1, 1, 1, 1]],
        ['uFlags', [1, 1, 1, 0.65]],
        ['uManta', [1.45, 0.38, 0.8, -0.6]],
        ['uSchool', [1.1, 0.28, -0.7, 0.71]],
        ['uClicks[0]', [0.7, 0.3, 0.4, 1, 0.2, 0.8, 0.3, 1, 0.5, 0.5, 999, 0, 0.5, 0.5, 999, 0]],
      ];
      const shoreline = await page.evaluate(compileAndDrawShader, {
        source: SHORELINE_FRAGMENT,
        params: shorelineUniforms,
      });
      expect(shoreline.webgl, 'shoreline: WebGL 1 context').toBe(true);
      expect(shoreline.log, 'shoreline: GLSL compile/link log').toBe('');
      expect(shoreline.glError, 'shoreline: gl.getError()').toBe(0);
      expect(shoreline.opaque, 'shoreline: opaque output').toBe(true);
      expect(shoreline.brightest, 'shoreline: brightest channel').toBeGreaterThan(80);
    } finally {
      await page.close();
    }
  });
});
