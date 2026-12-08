import { afterEach, describe, expect, it } from 'vitest';
import { SHELL_ATTR } from '../surface';
import { createBackdropShellManager } from './backdrop-shells';

describe('core/theming/backdrop-shells', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('excludes feedCards from structural anchors even when also listed in softSurfaces and prunes detached descendant shells', () => {
    const outerWrapper = document.createElement('div');
    const main = document.createElement('main');
    const feedShell = document.createElement('div');
    feedShell.setAttribute('role', 'feed');
    const article = document.createElement('article');
    const nestedCardChild = document.createElement('section');
    article.append(nestedCardChild);
    feedShell.append(article);
    main.append(feedShell);
    outerWrapper.append(main);
    document.body.append(outerWrapper);

    // Mirrors Instagram where `article` appears in both `softSurfaces` and `feedCards`.
    const manager = createBackdropShellManager(document, {
      softSurfaces: ['nav', 'article'],
      feedCards: ['article'],
      transparentShell: ['[role="feed"]'],
    });

    manager.sync();
    expect(outerWrapper.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(main.hasAttribute(SHELL_ATTR)).toBe(true);
    expect(feedShell.hasAttribute(SHELL_ATTR)).toBe(true);

    // Unmounting a virtualized feed card must NOT count as a structural anchor.
    article.remove();
    expect(manager.hasStructuralAnchor(article)).toBe(false);

    // Removing an unmarked parent wrapper that contains a structural landmark (`main`)
    // reports `hasStructuralAnchor === true` and prunes every detached marked descendant.
    const routeRoot = document.createElement('div');
    routeRoot.append(outerWrapper);
    document.body.append(routeRoot);
    routeRoot.remove();

    expect(manager.hasStructuralAnchor(routeRoot)).toBe(true);
    manager.pruneRemoved(routeRoot);
    expect(outerWrapper.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(main.hasAttribute(SHELL_ATTR)).toBe(false);
    expect(feedShell.hasAttribute(SHELL_ATTR)).toBe(false);
  });
});
