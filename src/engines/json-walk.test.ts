import { describe, expect, it } from 'vitest';
import { parseJsonPayloads, stripMetaJsonPrefix, walkJsonObject } from './json-walk';

describe('json-walk engine', () => {
  it('strips Meta for (;;); prefixes and parses single or NDJSON payloads safely', () => {
    expect(stripMetaJsonPrefix('for (;;);{"a":1}')).toBe('{"a":1}');
    expect(stripMetaJsonPrefix('{"a":1}')).toBe('{"a":1}');

    expect(parseJsonPayloads('for (;;);{"ok":true}')).toEqual([{ ok: true }]);
    expect(parseJsonPayloads('for (;;);{"n":1}\nnot-json\nfor (;;);{"n":2}\n')).toEqual([
      { n: 1 },
      { n: 2 },
    ]);
    expect(parseJsonPayloads('{"n":1}\n{"n":2}', false)).toEqual([]);
    expect(parseJsonPayloads('   ')).toEqual([]);
  });

  it('walks cyclic graphs safely within depth, node, and skipKeys budgets while propagating childContext', () => {
    const cyclic: Record<string, unknown> = {
      ad: { media: { id: 'ad-1' } },
      skipped: { media: { id: 'ignored' } },
      normal: { media: { id: 'org-1' } },
    };
    cyclic.self = cyclic;

    const seenIds: Array<[string, boolean]> = [];
    const visited = walkJsonObject<boolean, boolean>(
      cyclic,
      (node, inheritedAd) => {
        if (typeof node.id === 'string') {
          seenIds.push([node.id, inheritedAd]);
        }
        return inheritedAd;
      },
      {
        maxDepth: 6,
        maxNodes: 50,
        skipKeys: new Set(['skipped']),
        initialContext: false,
        childContext: (key, selfAd) => {
          if (key === 'ad') {
            return true;
          }
          return key === 'media' ? selfAd : false;
        },
      },
    );

    expect(visited).toBeGreaterThan(0);
    expect(seenIds).toEqual([
      ['ad-1', true],
      ['org-1', false],
    ]);

    // Enforces maxNodes cap on wide graphs.
    const wide = { items: Array.from({ length: 100 }, (_, i) => ({ id: i })) };
    let count = 0;
    walkJsonObject(
      wide,
      () => {
        count++;
      },
      { maxNodes: 5 },
    );
    expect(count).toBeLessThanOrEqual(5);
  });
});
