import path from 'node:path';

/** Git ignores `.output`. */
export const STATE_DIR = path.resolve(import.meta.dirname, '../../../../.output/live-site-check');
export const STATUS_FILE = path.join(STATE_DIR, 'status.log');
export const PIPE_FILE = path.join(STATE_DIR, 'pipe.txt');

export const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export async function evaluate({ send }, sessionId, expression) {
  const { result, exceptionDetails } = await send(
    'Runtime.evaluate',
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  );
  if (exceptionDetails) {
    throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  }
  return result.value;
}

/** Attaches to the installed Feed Sanity extension's service worker, or returns null. */
export async function findExtension(connection) {
  const { send } = connection;
  const { targetInfos } = await send('Target.getTargets', { filter: [{ type: 'service_worker' }] });
  for (const { targetId, url } of targetInfos) {
    if (!/^chrome-extension:\/\/.*\/background\.js$/.test(url)) {
      continue;
    }
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const name = await evaluate(connection, sessionId, 'chrome.runtime.getManifest().name').catch(
      () => null,
    );
    if (name === 'Feed Sanity') {
      return sessionId;
    }
    await send('Target.detachFromTarget', { sessionId });
  }
  return null;
}

/**
 * Loads `url` in a background tab of its own, waits, calls `use(sessionId)` and closes the tab.
 * `early` runs in the page before any of the page's own code.
 */
export async function withTab({ send }, { url, waitMs, early }, use) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', background: true });
  try {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
    if (early) {
      await send('Page.addScriptToEvaluateOnNewDocument', { source: early }, sessionId);
    }
    await send('Page.navigate', { url }, sessionId);
    await sleep(waitMs);
    return await use(sessionId);
  } finally {
    await send('Target.closeTarget', { targetId });
  }
}
