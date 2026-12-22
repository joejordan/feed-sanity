// Usage: timeline.mjs <url> <item selector> [part selector ...]
// Lists, per feed item, when it arrived, when each part was drawn and when Feed Sanity marked it.
import { evaluate, withTab } from './lib.mjs';

function record(itemSelector, partSelectors) {
  const log = [];
  globalThis.__liveTimeline = log;
  const ids = new WeakMap();
  const seen = new WeakSet();
  let lastId = 0;
  const idOf = (item) => {
    if (!ids.has(item)) {
      ids.set(item, ++lastId);
    }
    return ids.get(item);
  };
  const note = (item, text) => log.push([idOf(item), `${Math.round(performance.now())} ${text}`]);
  const look = (el) => {
    if (seen.has(el)) {
      return;
    }
    seen.add(el);
    if (el.matches(itemSelector)) {
      note(el, 'arrived');
    }
    const item = el.closest(itemSelector);
    for (const part of item ? partSelectors.filter((selector) => el.matches(selector)) : []) {
      note(item, `drew ${part}`);
    }
  };
  new MutationObserver((records) => {
    for (const { type, target, attributeName, addedNodes } of records) {
      if (type === 'attributes') {
        if (attributeName.startsWith('data-feed-sanity') && target.matches(itemSelector)) {
          note(target, `${attributeName}=${target.getAttribute(attributeName)}`);
        }
        continue;
      }
      for (const node of addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          look(node);
          node.querySelectorAll([itemSelector, ...partSelectors].join(',')).forEach(look);
        }
      }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true });
}

export default async function timeline(connection) {
  const [url, itemSelector, ...parts] = connection.args;
  const early = `(${record})(${JSON.stringify(itemSelector)}, ${JSON.stringify(parts)})`;
  return withTab(connection, { url, waitMs: 15_000, early }, async (sessionId) => {
    const log = await evaluate(connection, sessionId, 'globalThis.__liveTimeline');
    const items = {};
    for (const [id, text] of log) {
      items[id] = [...(items[id] ?? []), text];
    }
    return items;
  });
}
