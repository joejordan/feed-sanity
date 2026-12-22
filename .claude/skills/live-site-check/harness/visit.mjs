// Usage: visit.mjs <url> [waitMs] [name=selector ...]
// Loads one page and reports structure only: counts, errors, layout and a blurred screenshot.
import fs from 'node:fs';
import path from 'node:path';
import { evaluate, STATE_DIR, sleep, withTab } from './lib.mjs';

function probe(selectors) {
  const all = (selector) => [...document.querySelectorAll(selector)];
  const isVisible = (el) => el.getClientRects().length > 0 && el.offsetHeight > 2;
  const count = (selector) => {
    const found = all(selector);
    return `${found.filter(isVisible).length} visible of ${found.length}`;
  };
  return {
    path: location.pathname,
    themed: Boolean(document.querySelector('#feed_sanity_user_theme')?.textContent),
    styles: all('style[id^="feed_sanity"]').map((el) => el.id),
    hidden: all('[data-feed-sanity-hidden]').length,
    healed: all('[data-fs-heal-bg]').length,
    docks: all('[data-feed-sanity$="-dock"]')
      .filter(isVisible)
      .map((el) => el.innerText.replaceAll(/\s+/g, ' ').trim().slice(0, 30)),
    overflowsSideways: document.documentElement.scrollWidth > innerWidth + 2,
    counts: Object.fromEntries(selectors.map(([name, selector]) => [name, count(selector)])),
  };
}

export default async function visit(connection) {
  const { send, listeners, args } = connection;
  const [url, ...rest] = args;
  const waitMs = /^\d+$/.test(rest[0] ?? '') ? Number(rest.shift()) : 14_000;
  const selectors = rest.map((arg) => [
    arg.slice(0, arg.indexOf('=')),
    arg.slice(arg.indexOf('=') + 1),
  ]);
  return withTab(connection, { url: 'about:blank', waitMs: 0 }, async (sessionId) => {
    const errors = { extension: [], page: 0 };
    const onEvent = ({ sessionId: from, method, params }) => {
      if (from !== sessionId || method !== 'Runtime.exceptionThrown') {
        return;
      }
      const details = params.exceptionDetails;
      if (JSON.stringify(details).includes('chrome-extension://')) {
        errors.extension.push((details.exception?.description ?? details.text).slice(0, 300));
      } else {
        errors.page++;
      }
    };
    listeners.add(onEvent);
    try {
      await send('Runtime.enable', {}, sessionId);
      await send('Page.navigate', { url }, sessionId);
      await sleep(waitMs);
      const page = await evaluate(
        connection,
        sessionId,
        `(${probe})(${JSON.stringify(selectors)})`,
      );
      // Blurred, so that nobody's posts can be read from the file.
      await evaluate(
        connection,
        sessionId,
        "document.documentElement.style.filter = 'blur(3px)'; undefined",
      );
      const shot = await Promise.race([
        send('Page.captureScreenshot', { format: 'png' }, sessionId),
        sleep(8000),
      ]);
      const file = path.join(STATE_DIR, `${new URL(url).hostname}.png`);
      if (shot) {
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      }
      return { ...page, errors, screenshot: shot ? file : 'timed out' };
    } finally {
      listeners.delete(onEvent);
    }
  });
}
