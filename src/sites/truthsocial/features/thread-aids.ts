// Truth Social thread reading aids:
// - Optional default reply sort switcher (Newest / Oldest / Controversial)
//   driven by route-scoped `whileOnRoute` + timed `watchOnce` (zero status-list overhead)
// - Optional [OP] badge next to replies by the original post author

import type { Scope } from '../../../core/scope';
import type { TruthSocialStatus } from '../statuses';
import { addStyle } from '../../../core/dom';
import { watchOptionScope } from '../../../core/options';
import { watchOnce } from '../../../core/page-watcher';
import { OWN_ATTR } from '../../../core/surface';
import { defineTruthSocialFeature } from '../feature';
import { truthSocialPageType } from '../page';
import { TS_ACCOUNT_SELECTOR, TS_DROPDOWN_MENU_SELECTOR, TS_STATUS_SELECTOR } from '../selectors';
import { filterStatusSource } from '../statuses';

const OP_BADGE_STYLE_ID = 'feed_sanity_ts_op_badge';
const OP_BADGE_CSS = `
.fs-ts-op-badge {
  display: inline-flex;
  align-items: center;
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--fs-host-accent, #5448ee);
  color: var(--fs-host-accent-text, #ffffff);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  line-height: 1.4;
  vertical-align: middle;
}
`.trim();

type ReplySortTarget = 'newest' | 'oldest' | 'controversial';
type ReplySortChoice = 'default' | ReplySortTarget;

const VALID_REPLY_SORTS: ReadonlySet<string> = new Set<ReplySortTarget>([
  'newest',
  'oldest',
  'controversial',
]);

const ARIA_MENU_SELECTOR = '[role="menu"], [role="listbox"]';
const OPEN_DROPDOWN_SELECTOR = `${TS_DROPDOWN_MENU_SELECTOR}:not(.pointer-events-none)`;
const CLOSING_DROPDOWN_SELECTOR = `${TS_DROPDOWN_MENU_SELECTOR}.pointer-events-none`;
const OPEN_SORT_MENU_SELECTOR = `${OPEN_DROPDOWN_SELECTOR}, ${ARIA_MENU_SELECTOR}`;
const SORT_TRIGGER_EXCLUDED_ANCESTOR_SELECTOR = `${TS_STATUS_SELECTOR}, ${TS_DROPDOWN_MENU_SELECTOR}, ${ARIA_MENU_SELECTOR}`;
// Truth Social renders its Floating UI sort menu as `[data-testid="dropdown-menu"] > ul > li > a[role="button"]`
// (without ARIA menu/menuitem roles); keep ARIA menu/listbox selectors too for forward compatibility.
const SORT_MENU_ITEM_SELECTOR = 'a, button, [role="menuitem"], [role="option"]';
const SORT_MENU_OPTION_SELECTOR = [
  `${OPEN_DROPDOWN_SELECTOR} :is(a, button)`,
  '[role="menuitem"]',
  '[role="option"]',
  `:is(${ARIA_MENU_SELECTOR}) button`,
].join(', ');
const SORT_MENU_WAIT_MS = 1500;
const SORT_TRIGGER_WAIT_MS = 4000;
const WHITESPACE_RE = /\s+/g;

function normalizeLabel(el: Element): string {
  const raw = el.textContent;
  return raw ? raw.replaceAll(WHITESPACE_RE, ' ').trim().toLowerCase() : '';
}

function parseReplySort(raw: string): ReplySortChoice {
  return VALID_REPLY_SORTS.has(raw) ? (raw as ReplySortTarget) : 'default';
}

function readPostOpHandle(): string | null {
  const match = /^\/@([A-Za-z0-9_.-]+)\/(?:posts\/)?\d+/.exec(location.pathname);
  return match?.[1]?.toLowerCase() ?? null;
}

function isMatchingSortOption(el: Element, targetSort: ReplySortTarget): el is HTMLElement {
  if (
    !(el instanceof HTMLElement) ||
    el.hasAttribute(OWN_ATTR) ||
    el.getAttribute('aria-disabled') === 'true' ||
    (el instanceof HTMLButtonElement && el.disabled) ||
    normalizeLabel(el) !== targetSort
  ) {
    return false;
  }
  return el.closest(CLOSING_DROPDOWN_SELECTOR) === null;
}

function classifyReplySortButton(
  btn: HTMLButtonElement,
  targetSort: ReplySortTarget,
  ignoreButton: HTMLButtonElement | null,
): 'done' | 'trigger' | null {
  if (btn.hasAttribute(OWN_ATTR)) {
    return null;
  }
  const text = normalizeLabel(btn);
  let result: 'done' | 'trigger' | null = null;
  if (text === targetSort) {
    result = btn === ignoreButton ? null : 'done';
  } else if (text === 'trending' || VALID_REPLY_SORTS.has(text) || text.startsWith('sort by')) {
    result = 'trigger';
  }
  if (result === null || btn.closest(SORT_TRIGGER_EXCLUDED_ANCESTOR_SELECTOR) !== null) {
    return null;
  }
  return result;
}

function dismissMenu(menu: Element | null): void {
  if (!menu?.isConnected || !menu.matches(OPEN_SORT_MENU_SELECTOR)) {
    return;
  }
  menu.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      bubbles: true,
      cancelable: true,
      composed: true,
    }),
  );
}

export default defineTruthSocialFeature({
  id: 'ts_thread_aids',
  options: {
    ts_replies_default_sort: {
      section: 'Comments',
      group: 'Thread Reading Aids',
      title: 'Default reply sort',
      description:
        'Automatically switch post threads away from Truth Social’s media-heavy Trending sort.',
      keywords: ['sort', 'newest', 'oldest', 'controversial', 'trending', 'replies'],
      default: 'default',
      choices: [
        { value: 'default', label: 'Site default' },
        { value: 'newest', label: 'Newest' },
        { value: 'oldest', label: 'Oldest' },
        { value: 'controversial', label: 'Controversial' },
      ],
    },
    ts_replies_highlight_op: {
      section: 'Comments',
      group: 'Thread Reading Aids',
      title: 'Highlight Original Poster (OP) replies',
      description:
        'Add a clean OP badge next to replies written by the author of the post so you can spot their follow-ups instantly.',
      keywords: ['op', 'author', 'badge', 'highlight', 'replies'],
      default: true,
    },
  },
  setup({ page, options, scope }) {
    // 1. Default reply sort (route-scoped, zero status-list overhead).
    let sortChoiceScope: Scope | undefined;

    options.watch('ts_replies_default_sort', (raw) => {
      sortChoiceScope?.dispose();
      sortChoiceScope = undefined;
      const targetSort = parseReplySort(String(raw ?? 'default'));
      if (targetSort === 'default' || scope.disposed) {
        return;
      }
      const activeScope = scope.child();
      sortChoiceScope = activeScope;

      page.env.whileOnRoute(
        activeScope,
        () => truthSocialPageType() === 'post',
        (routeScope) => {
          let lastPath = location.pathname;
          let sortAttemptedForPath: string | null = null;
          let lastAppliedSortButton: HTMLButtonElement | null = null;
          let sortWaitScope: Scope | undefined;

          const withTimedWaitScope = (
            timeoutMs: number,
            setup: (waitScope: Scope) => void,
            onTimeout?: () => void,
          ): void => {
            sortWaitScope?.dispose();
            if (routeScope.disposed) {
              return;
            }
            const waitScope = routeScope.child();
            sortWaitScope = waitScope;
            let timer: ReturnType<typeof setTimeout> | undefined;
            waitScope.add(() => {
              if (timer !== undefined) {
                globalThis.clearTimeout(timer);
                timer = undefined;
              }
              if (sortWaitScope === waitScope) {
                sortWaitScope = undefined;
              }
            });
            setup(waitScope);
            if (!waitScope.disposed) {
              timer = globalThis.setTimeout(() => {
                waitScope.dispose();
                onTimeout?.();
              }, timeoutMs);
            }
          };

          const waitForSortMenuOption = (
            path: string,
            existingMenus: ReadonlySet<Element>,
          ): void => {
            let openedMenu: Element | null = null;
            withTimedWaitScope(
              SORT_MENU_WAIT_MS,
              (waitScope) => {
                const selectAndFinish = (opt: HTMLElement): void => {
                  waitScope.dispose();
                  opt.click();
                };
                const tryMenu = (menu: Element): void => {
                  if (waitScope.disposed) {
                    return;
                  }
                  if (location.pathname !== path) {
                    waitScope.dispose();
                    return;
                  }
                  if (menu.hasAttribute(OWN_ATTR) || existingMenus.has(menu)) {
                    return;
                  }
                  openedMenu = menu;
                  for (const item of menu.querySelectorAll(SORT_MENU_ITEM_SELECTOR)) {
                    if (isMatchingSortOption(item, targetSort)) {
                      selectAndFinish(item);
                      return;
                    }
                  }
                };
                waitScope.add(
                  page.watch(
                    OPEN_SORT_MENU_SELECTOR,
                    { added: tryMenu },
                    { attributes: ['class'] },
                  ),
                );
                if (waitScope.disposed) {
                  return;
                }
                waitScope.add(
                  page.watch(SORT_MENU_OPTION_SELECTOR, {
                    added: (opt) => {
                      if (waitScope.disposed) {
                        return;
                      }
                      if (location.pathname !== path) {
                        waitScope.dispose();
                        return;
                      }
                      const menu = opt.closest(OPEN_SORT_MENU_SELECTOR);
                      if (menu && (menu.hasAttribute(OWN_ATTR) || existingMenus.has(menu))) {
                        return;
                      }
                      if (!isMatchingSortOption(opt, targetSort)) {
                        return;
                      }
                      selectAndFinish(opt);
                    },
                  }),
                );
              },
              () => {
                if (location.pathname === path) {
                  dismissMenu(openedMenu);
                }
              },
            );
          };

          const startOnCurrentPost = (): void => {
            const path = location.pathname;
            if (sortAttemptedForPath === path) {
              return;
            }
            sortAttemptedForPath = path;
            withTimedWaitScope(SORT_TRIGGER_WAIT_MS, (waitScope) => {
              waitScope.add(
                watchOnce(page.watch, 'main button', (el) => {
                  if (location.pathname !== path) {
                    waitScope.dispose();
                    return true;
                  }
                  if (!(el instanceof HTMLButtonElement)) {
                    return false;
                  }
                  const match = classifyReplySortButton(el, targetSort, lastAppliedSortButton);
                  if (match === null) {
                    return false;
                  }
                  lastAppliedSortButton = el;
                  waitScope.dispose();
                  if (match === 'trigger') {
                    const existingMenus = new Set(
                      page.doc.querySelectorAll(OPEN_SORT_MENU_SELECTOR),
                    );
                    el.click();
                    waitForSortMenuOption(path, existingMenus);
                  }
                  return true;
                }),
              );
            });
          };

          startOnCurrentPost();
          routeScope.add(
            page.env.watcher.onUrlChange(() => {
              if (location.pathname === lastPath) {
                return;
              }
              lastPath = location.pathname;
              sortAttemptedForPath = null;
              sortWaitScope?.dispose();
              queueMicrotask(() => {
                if (!routeScope.disposed && truthSocialPageType() === 'post') {
                  startOnCurrentPost();
                }
              });
            }),
          );
        },
      );
    });

    // 2. Highlight Original Poster (OP) badge on post threads.
    watchOptionScope(options, scope, 'ts_replies_highlight_op', (optScope) => {
      page.env.whileOnRoute(
        optScope,
        () => truthSocialPageType() === 'post',
        (routeScope) => {
          routeScope.add(addStyle(OP_BADGE_STYLE_ID, OP_BADGE_CSS, page.doc));
          const opBadges = new Map<HTMLElement, HTMLSpanElement>();
          const trackedReplies = new Map<HTMLElement, TruthSocialStatus>();
          let currentOpHandle = readPostOpHandle();

          const removeOpBadge = (statusEl: HTMLElement): void => {
            const existing = opBadges.get(statusEl);
            if (existing) {
              existing.remove();
              opBadges.delete(statusEl);
            }
          };

          const syncOpBadge = (status: TruthSocialStatus): void => {
            const isOp =
              currentOpHandle !== null &&
              status.author !== null &&
              status.author.toLowerCase() === currentOpHandle;
            if (!isOp) {
              removeOpBadge(status.statusElement);
              return;
            }
            const existing = opBadges.get(status.statusElement);
            if (existing?.isConnected) {
              return;
            }
            const accountEl = status.statusElement.querySelector(TS_ACCOUNT_SELECTOR);
            const nameAnchor =
              accountEl?.querySelector('a[href^="/@"] p') ??
              accountEl?.querySelector('a[href^="/@"]');
            if (!nameAnchor) {
              return;
            }
            const badgeEl = page.doc.createElement('span');
            badgeEl.className = 'fs-ts-op-badge';
            badgeEl.setAttribute(OWN_ATTR, 'ts-op-badge');
            badgeEl.textContent = 'OP';
            nameAnchor.after(badgeEl);
            opBadges.set(status.statusElement, badgeEl);
          };

          const onReply = (status: TruthSocialStatus): void => {
            trackedReplies.set(status.statusElement, status);
            syncOpBadge(status);
          };

          const replySource = filterStatusSource(page.statuses, (status) => status.isReply);
          routeScope.add(replySource.onAdd(onReply));
          if (replySource.onUpdate) {
            routeScope.add(replySource.onUpdate(onReply));
          }
          routeScope.add(
            replySource.onRemove((status) => {
              if (trackedReplies.delete(status.statusElement)) {
                removeOpBadge(status.statusElement);
              }
            }),
          );
          if (replySource.onReset) {
            routeScope.add(
              replySource.onReset(() => {
                currentOpHandle = readPostOpHandle();
                for (const status of trackedReplies.values()) {
                  syncOpBadge(status);
                }
              }),
            );
          }
          routeScope.add(() => {
            for (const badgeEl of opBadges.values()) {
              badgeEl.remove();
            }
            opBadges.clear();
            trackedReplies.clear();
          });
        },
      );
    });
  },
});
