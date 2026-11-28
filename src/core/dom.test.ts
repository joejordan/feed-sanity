import { describe, expect, it } from 'vitest';
import {
  addStyle,
  closestAcrossShadows,
  containsAcrossShadows,
  deepTextContent,
  hasBadgeText,
  probe,
  queryDeepAll,
  queryDeepFirst,
  walkDeepTextNodes,
} from './dom';

describe('addStyle', () => {
  it('adds the style sheet to the page once', () => {
    addStyle('test_style', '.a { color: red; }');
    addStyle('test_style', '.a { color: blue; }');

    const styles = document.head.querySelectorAll('style#test_style');
    expect(styles).toHaveLength(1);
    expect(styles[0]?.textContent).toBe('.a { color: red; }');
  });

  it('removes the style sheet it added, and only that one', () => {
    const remove = addStyle('removed_style', '.a { color: red; }');
    const removeDuplicate = addStyle('removed_style', '.a { color: blue; }');

    removeDuplicate();
    expect(document.querySelector('style#removed_style')).not.toBeNull();

    remove();
    expect(document.querySelector('style#removed_style')).toBeNull();
  });
});

describe('probe', () => {
  it('returns the root itself and its descendants that match', () => {
    document.body.innerHTML = '<div class="a" id="root"><p class="a"></p><p class="b"></p></div>';
    const root = document.querySelector('#root') as Element;

    expect(probe(root, '.a').map((element) => element.tagName)).toEqual(['DIV', 'P']);
    expect(probe(root, '.b')).toHaveLength(1);
    expect(probe(root, '.c')).toEqual([]);
  });
});

describe('shadow-piercing DOM helpers', () => {
  it('skips elements and descendants inside skipAttr subtrees in queryDeepAll and queryDeepFirst', () => {
    const host = document.createElement('div');
    const own = document.createElement('div');
    own.setAttribute('data-own', '1');
    const ownBtn = document.createElement('button');
    ownBtn.id = 'own-btn';
    own.append(ownBtn);

    const realBtn = document.createElement('button');
    realBtn.id = 'real-btn';

    const shadowHost = document.createElement('section');
    const shadow = shadowHost.attachShadow({ mode: 'open' });
    const shadowBtn = document.createElement('button');
    shadowBtn.id = 'shadow-btn';
    shadow.append(shadowBtn);

    host.append(own, realBtn, shadowHost);
    document.body.append(host);

    // First matching button in `host` is inside `own`; queryDeepFirst must skip it and return `#real-btn`.
    expect(queryDeepFirst(host, 'button', 'data-own')?.id).toBe('real-btn');
    expect(queryDeepAll(host, 'button', 'data-own').map((el) => el.id)).toEqual([
      'real-btn',
      'shadow-btn',
    ]);
    expect(containsAcrossShadows(host, shadowBtn)).toBe(true);
    expect(closestAcrossShadows(shadowBtn, 'div')).toBe(host);
    host.remove();
  });

  it('walks text across Shadow DOM while honoring skipAttr, excludeSelector, and leafElementOnly', () => {
    const root = document.createElement('article');
    root.innerHTML =
      '<div data-own="1"><span>Sponsored</span></div><h1>Sponsored</h1><p><span>Hello </span><span>Ad</span></p><span class="badge">Sponsored</span><script>Sponsored</script>';
    const shadowHost = document.createElement('div');
    const shadow = shadowHost.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<span>Shadow text</span>';
    root.append(shadowHost);

    expect(deepTextContent(root, { skipAttr: 'data-own', excludeSelector: 'h1' })).toBe(
      'Hello Ad Sponsored Shadow text',
    );
    expect(
      hasBadgeText(root, /^Sponsored$/i, {
        skipAttr: 'data-own',
        excludeSelector: 'h1, .badge',
        leafElementOnly: true,
      }),
    ).toBe(false);
    expect(
      hasBadgeText(root, /^Sponsored$/i, {
        skipAttr: 'data-own',
        excludeSelector: 'h1',
        leafElementOnly: true,
      }),
    ).toBe(true);

    let visitedCount = 0;
    const stopped = walkDeepTextNodes(
      root,
      () => {
        visitedCount++;
        return true;
      },
      { skipAttr: 'data-own' },
    );
    expect(stopped).toBe(true);
    expect(visitedCount).toBe(1);
  });
});
