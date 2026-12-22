// Loads the current build into the installed unpacked extension.
import { evaluate, findExtension, sleep, withTab } from './lib.mjs';

/** Chrome stops an idle extension's worker, and only a running one can be found. A page wakes it. */
async function wakeExtension(connection) {
  const page = { url: 'https://news.ycombinator.com/newsfaq.html', waitMs: 3000 };
  return withTab(connection, page, () => findExtension(connection));
}

export default async function reloadExtension(connection) {
  const sessionId = (await findExtension(connection)) ?? (await wakeExtension(connection));
  if (!sessionId) {
    return 'Feed Sanity is not running in this Chrome.';
  }
  // The worker goes away before it can answer.
  evaluate(connection, sessionId, 'chrome.runtime.reload()').catch(() => undefined);
  for (let attempt = 0; attempt < 6; attempt++) {
    await sleep(2000);
    const back = await findExtension(connection).catch(() => null);
    if (back) {
      return 'Reloaded. Tabs that were already open need a refresh.';
    }
  }
  return 'The extension has not come back. Look at chrome://extensions.';
}
