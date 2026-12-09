import { notifyManagedStyleChange } from '../../core/dom';
import { defineFeature } from '../../core/feature';
import { OWN_ATTR, pageWatcher } from '../../core/page-watcher';
import { isPlainHttpsUrl } from '../../core/urls';
import { CUSTOM_STYLESHEET_LINK_ID, CUSTOM_STYLESHEET_URL_KEY } from './model';

const LINK_SELECTOR = `#${CUSTOM_STYLESHEET_LINK_ID}`;

/** The trimmed address when it is a plain `https:` URL, otherwise `''`. */
function httpsAddress(value: string): string {
  const trimmed = value.trim();
  return isPlainHttpsUrl(trimmed) ? trimmed : '';
}

/**
 * Loads a stylesheet from a web address the user gives, on every site. The
 * page gets one `<link rel="stylesheet">` in its `<head>`, which follows the
 * option as it changes and goes away when the address is cleared or the
 * feature stops. The browser fetches the sheet itself, so the site's
 * Content Security Policy may block it. Only `https:` addresses load, and
 * settings backups leave the address out: remote CSS can read attribute values
 * out of the page, so it has to be something the user typed in.
 *
 * The Appearance panel draws the field for this option, so the generic
 * option list leaves it out.
 */
export default defineFeature({
  id: 'custom_stylesheet',
  options: {
    [CUSTOM_STYLESHEET_URL_KEY]: {
      section: 'Appearance',
      group: 'External Stylesheet',
      advanced: true,
      hiddenInList: true,
      noBackup: true,
      title: 'Custom stylesheet URL',
      description:
        'Address of a CSS file to load on top of every page. Serve it over HTTPS as text/css, ' +
        'or the browser may refuse it. Some sites block outside stylesheets. Leave empty to load none.',
      default: '',
    },
  },
  setup({ options, scope }) {
    /** The trimmed address the option holds now. */
    let wanted = '';

    const apply = (): void => {
      // Also finds one left by an earlier copy of the content script, which is taken over.
      const current = document.querySelector(LINK_SELECTOR);
      if (!wanted || scope.disposed) {
        if (current) {
          current.remove();
          notifyManagedStyleChange(document, CUSTOM_STYLESHEET_LINK_ID);
        }
        return;
      }
      const { head } = document;
      // A same-address link without the mark is replaced, so its removal is reported for healing.
      if (!head || (current?.hasAttribute(OWN_ATTR) && current.getAttribute('href') === wanted)) {
        return;
      }
      const next = document.createElement('link');
      next.id = CUSTOM_STYLESHEET_LINK_ID;
      next.rel = 'stylesheet';
      next.href = wanted;
      next.setAttribute(OWN_ATTR, '');
      next.addEventListener(
        'load',
        () => {
          if (next.isConnected && !scope.disposed) {
            notifyManagedStyleChange(document, CUSTOM_STYLESHEET_LINK_ID);
          }
        },
        { once: true },
      );
      if (current) {
        current.replaceWith(next);
        // Replacing removes the previous stylesheet immediately (even if `next` later fails/CSP-blocks).
        notifyManagedStyleChange(document, CUSTOM_STYLESHEET_LINK_ID);
      } else {
        head.append(next);
      }
    };

    if (!document.head) {
      // Content scripts can start before the parser reaches <head>.
      scope.add(
        pageWatcher.watchOnce('head', () => {
          apply();
          return true;
        }),
      );
    }

    /** Puts the link back when the site takes it out, while an address is set. */
    let stopHeal: (() => void) | undefined;
    options.watch(CUSTOM_STYLESHEET_URL_KEY, (value) => {
      wanted = httpsAddress(value);
      if (wanted) {
        stopHeal ??= pageWatcher.watchTree({
          removed: (element) => {
            if (element.id === CUSTOM_STYLESHEET_LINK_ID) {
              apply();
            }
          },
        });
      } else {
        stopHeal?.();
        stopHeal = undefined;
      }
      apply();
    });

    scope.add(() => {
      stopHeal?.();
      const current = document.querySelector(LINK_SELECTOR);
      if (current) {
        current.remove();
        notifyManagedStyleChange(document, CUSTOM_STYLESHEET_LINK_ID);
      }
    });
  },
});
