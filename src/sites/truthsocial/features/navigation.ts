// Truth Social Home tab preference and keyboard navigation:
// - Default Home feed tab (Following / For You / Groups / Watch) via `whileOnRoute`
//   + `watchOnce` without fighting manual user clicks after initial arrival
// - Keyboard navigation (`j`/`k` step visible posts, `o` open focused post, `/` focus search)

import type { Scope } from '../../../core/scope';
import { addStyle, isEditableTarget } from '../../../core/dom';
import { watchOptionScope } from '../../../core/options';
import { watchOnce } from '../../../core/page-watcher';
import { HIDDEN_ATTR, OWN_ATTR } from '../../../core/surface';
import { defineTruthSocialFeature } from '../feature';
import { truthSocialPageType } from '../page';
import { TS_STATUS, TS_STATUS_SELECTOR } from '../selectors';
import { resolveStatusContainer } from '../statuses';

const KEYNAV_STYLE_ID = 'feed_sanity_ts_keynav';
const KEYNAV_ACTIVE_ATTR = 'data-feed-sanity-ts-focus';
const KEYNAV_CSS = `
${TS_STATUS_SELECTOR}[${KEYNAV_ACTIVE_ATTR}] {
  outline: 2px solid var(--fs-host-accent, #5448ee) !important;
  outline-offset: -2px;
  border-radius: 8px;
}
`.trim();

const TAB_LABEL_BY_CHOICE = {
  following: 'following',
  'for-you': 'for you',
  groups: 'groups',
  watch: 'watch',
} as const;

type HomeTabTarget = keyof typeof TAB_LABEL_BY_CHOICE;

function isHomeTabTarget(value: string): value is HomeTabTarget {
  return Object.hasOwn(TAB_LABEL_BY_CHOICE, value);
}

function isVisibleStatus(statusEl: HTMLElement): boolean {
  if (!statusEl.isConnected) {
    return false;
  }
  const { element } = resolveStatusContainer(statusEl);
  return !element.hasAttribute(HIDDEN_ATTR) && !statusEl.hasAttribute(HIDDEN_ATTR);
}

export default defineTruthSocialFeature({
  id: 'ts_navigation',
  options: {
    ts_default_home_tab: {
      section: 'Feed',
      group: 'Home Feed',
      title: 'Default Home feed tab',
      description:
        'Automatically switch the Home timeline to your preferred tab on arrival without blocking manual tab switches.',
      keywords: [
        'home',
        'tab',
        'following',
        'for you',
        'groups',
        'watch',
        'default',
        'chronological',
      ],
      default: 'default',
      choices: [
        { value: 'default', label: 'Keep Truth Social default' },
        { value: 'following', label: 'Following' },
        { value: 'for-you', label: 'For You' },
        { value: 'groups', label: 'Groups' },
        { value: 'watch', label: 'Watch' },
      ],
    },
    ts_keyboard_nav: {
      section: 'Feed',
      group: 'Navigation',
      title: 'Keyboard navigation',
      description:
        'Use j/k to move between visible posts or replies, o to open the focused post, and / to focus search.',
      keywords: ['keyboard', 'shortcuts', 'vim', 'j', 'k', 'navigation'],
      default: false,
    },
  },
  setup({ page, options, scope }) {
    let tabScope: Scope | undefined;
    options.watch('ts_default_home_tab', (val) => {
      tabScope?.dispose();
      tabScope = undefined;
      if (!isHomeTabTarget(val) || scope.disposed) {
        return;
      }
      const wanted = TAB_LABEL_BY_CHOICE[val];
      tabScope = scope.child();
      page.env.whileOnRoute(
        tabScope,
        () => truthSocialPageType() === 'home',
        (routeScope) => {
          // Defer one microtask so an outgoing route's `[role="tab"]` buttons (e.g. a
          // profile's tabs during synchronous `history.pushState`) unmount before we match.
          queueMicrotask(() => {
            if (routeScope.disposed) {
              return;
            }
            routeScope.add(
              watchOnce(
                page.watch,
                'main [role="tablist"] button[role="tab"], main button[role="tab"]',
                (el) => {
                  if (
                    !(el instanceof HTMLButtonElement) ||
                    el.hasAttribute(OWN_ATTR) ||
                    el.closest(TS_STATUS_SELECTOR) !== null
                  ) {
                    return false;
                  }
                  const text = (el.textContent ?? '').replaceAll(/\s+/g, ' ').trim().toLowerCase();
                  if (text !== wanted) {
                    return false;
                  }
                  if (el.getAttribute('aria-selected') !== 'true') {
                    el.click();
                  }
                  return true;
                },
              ),
            );
          });
        },
      );
    });

    watchOptionScope(options, scope, 'ts_keyboard_nav', (optScope) => {
      optScope.add(addStyle(KEYNAV_STYLE_ID, KEYNAV_CSS, page.doc));
      let focused: HTMLElement | null = null;

      const setFocused = (next: HTMLElement | null): void => {
        if (focused && focused !== next) {
          focused.removeAttribute(KEYNAV_ACTIVE_ATTR);
        }
        focused = next;
        if (focused) {
          focused.setAttribute(KEYNAV_ACTIVE_ATTR, '1');
          focused.scrollIntoView?.({ block: 'nearest' });
        }
      };

      const visibleStatuses = (): HTMLElement[] =>
        page
          .locate(TS_STATUS)
          .all(page.doc)
          .filter((el): el is HTMLElement => el instanceof HTMLElement && isVisibleStatus(el));

      const onKeyDown = (event: KeyboardEvent): void => {
        if (
          event.defaultPrevented ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          isEditableTarget(event.target)
        ) {
          return;
        }
        if (focused && !focused.isConnected) {
          setFocused(null);
        }
        if (event.key === '/') {
          const searchInput = page.doc.querySelector<HTMLInputElement>(
            '[role="combobox"] input, input[type="search"], input[placeholder*="Search" i]',
          );
          if (searchInput) {
            event.preventDefault();
            searchInput.focus();
          }
          return;
        }
        if (event.key === 'j' || event.key === 'k') {
          const list = visibleStatuses();
          if (list.length === 0) {
            return;
          }
          const idx = focused ? list.indexOf(focused) : -1;
          let nextIdx: number;
          if (event.key === 'j') {
            nextIdx = idx < 0 ? 0 : Math.min(idx + 1, list.length - 1);
          } else {
            nextIdx = idx < 0 ? list.length - 1 : Math.max(idx - 1, 0);
          }
          const target = list[nextIdx];
          if (target) {
            event.preventDefault();
            setFocused(target);
          }
          return;
        }
        if (event.key === 'o' && focused && isVisibleStatus(focused)) {
          const postLink = focused.querySelector<HTMLAnchorElement>('a[href*="/posts/"]');
          if (postLink) {
            event.preventDefault();
            postLink.click();
          }
        }
      };

      page.doc.addEventListener('keydown', onKeyDown);
      optScope.add(
        page.env.watcher.onUrlChange(() => {
          setFocused(null);
        }),
      );
      optScope.add(() => {
        page.doc.removeEventListener('keydown', onKeyDown);
        setFocused(null);
      });
    });
  },
});
