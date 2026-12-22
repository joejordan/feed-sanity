import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { BUILD_BROWSER } from '../platform/build-target';
import {
  announceFeedSanityPresence,
  OPEN_ONBOARDING,
  OPEN_SETTINGS_PAGE,
  PING_RUNTIME,
  WEBSITE_PROD_MATCHES,
} from '../platform/website-presence';

const DETECTOR_REPLACE_EVENT = 'feed-sanity:detector-replace';
const localReplaceEvents = new WeakSet<Event>();

function sendRuntimeMessageSafe(message: string): Promise<unknown> {
  return Promise.resolve()
    .then(() => browser.runtime.sendMessage(message))
    .catch(() => undefined);
}

function isRuntimeInvalidated(): Promise<boolean> {
  if (!browser.runtime?.id) {
    return Promise.resolve(true);
  }
  return Promise.resolve()
    .then(() => browser.runtime.sendMessage(PING_RUNTIME))
    .then(
      () => false,
      () => true,
    );
}

export default defineContentScript({
  matches: [...WEBSITE_PROD_MATCHES],
  runAt: 'document_start',
  main() {
    // Tear down any previous (invalidated) detector instance in this tab.
    const instanceId = crypto.randomUUID();
    const replaceEvent = new CustomEvent(DETECTOR_REPLACE_EVENT, { detail: instanceId });
    localReplaceEvents.add(replaceEvent);
    document.dispatchEvent(replaceEvent);

    const version = browser.runtime.getManifest().version || '0.0.0';
    let disposed = false;
    const stopPresence = announceFeedSanityPresence(
      document,
      {
        version,
        runtime: 'extension',
        browser: BUILD_BROWSER || 'extension',
        supportsActions: true,
      },
      {
        onOpenSettings: () => {
          void sendRuntimeMessageSafe(OPEN_SETTINGS_PAGE);
        },
        onOpenOnboarding: () => {
          void sendRuntimeMessageSafe(OPEN_ONBOARDING);
        },
      },
    );

    const teardown = (): void => {
      if (disposed) {
        return;
      }
      disposed = true;
      stopPresence();
      document.removeEventListener(DETECTOR_REPLACE_EVENT, onReplace, true);
    };

    const onReplace = (event: Event): void => {
      if (disposed || (event as CustomEvent<unknown>).detail === instanceId) {
        return;
      }
      if (localReplaceEvents.has(event)) {
        teardown();
        return;
      }
      // Cross-world replace event: only tear down if this extension instance is genuinely invalidated,
      // preventing page JS from disabling website action buttons by spoofing the event.
      void isRuntimeInvalidated().then((dead) => {
        if (dead) {
          teardown();
        }
      });
    };
    document.addEventListener(DETECTOR_REPLACE_EVENT, onReplace, true);
  },
});
