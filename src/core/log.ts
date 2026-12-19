import { scrubCommonPii } from './pii';

/** A console logger that tags each line with the part of the extension it came from. */
export interface Logger {
  debug: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export type DiagnosticEventKind =
  | 'error'
  | 'route'
  | 'guard'
  | 'bridge'
  | 'webgl'
  | 'mutation-burst';

export interface RecordedDiagnosticEvent {
  readonly at: number;
  readonly kind: DiagnosticEventKind;
  readonly scope: string;
  readonly message: string;
}

const MAX_DIAGNOSTIC_EVENTS = 50;
const MAX_EVENT_MESSAGE_LEN = 240;
const MAX_RAW_EVENT_LEN = 1024;
const recentEvents: RecordedDiagnosticEvent[] = [];

/** The message of `error`, or `error` as text when it is not an Error. */
export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * True when `error` is the browser's expected teardown error thrown when an
 * already-open tab tries to call `browser.storage` / `browser.runtime` after
 * the extension was reloaded or updated. Downgrading these to `console.debug`
 * keeps `chrome://extensions` Errors clean of stale-tab noise.
 */
export function isContextInvalidatedError(error: unknown): boolean {
  return /\bextension context invalidated\b/i.test(messageOf(error));
}

/** Appends a bounded, PII-scrubbed diagnostic event into the in-memory ring buffer. */
export function recordDiagnosticEvent(
  kind: DiagnosticEventKind,
  scope: string,
  message: string,
): void {
  const bounded =
    message.length > MAX_RAW_EVENT_LEN ? message.slice(0, MAX_RAW_EVENT_LEN) : message;
  const scrubbed = scrubCommonPii(bounded).replaceAll(/\s+/g, ' ').trim();
  if (!scrubbed) {
    return;
  }
  const clipped =
    scrubbed.length > MAX_EVENT_MESSAGE_LEN
      ? `${scrubbed.slice(0, MAX_EVENT_MESSAGE_LEN - 1)}…`
      : scrubbed;
  recentEvents.push({ at: Date.now(), kind, scope, message: clipped });
  if (recentEvents.length > MAX_DIAGNOSTIC_EVENTS) {
    recentEvents.splice(0, recentEvents.length - MAX_DIAGNOSTIC_EVENTS);
  }
}

/** Returns a shallow copy of the bounded diagnostic event ring buffer (oldest first). */
export function readRecentDiagnosticEvents(): readonly RecordedDiagnosticEvent[] {
  return [...recentEvents];
}

/** Clears the in-memory diagnostic event ring buffer (used by tests and instance replacement). */
export function clearDiagnosticEvents(): void {
  recentEvents.length = 0;
}

export function createLogger(scope: string): Logger {
  const tag = `[feed-sanity:${scope}]`;
  return {
    debug: (...args) => console.debug(tag, ...args),
    error: (...args) => {
      if (args.some(isContextInvalidatedError)) {
        console.debug(tag, ...args);
        return;
      }
      const text = args.map(messageOf).join(' ');
      recordDiagnosticEvent('error', scope, text);
      console.error(tag, ...args);
    },
  };
}
