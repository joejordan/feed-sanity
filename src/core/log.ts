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

interface StoredDiagnosticEvent {
  readonly at: number;
  readonly kind: DiagnosticEventKind;
  readonly scope: string;
  message: string;
  scrubbed: boolean;
}

const MAX_DIAGNOSTIC_EVENTS = 50;
const MAX_EVENT_MESSAGE_LEN = 240;
const MAX_RAW_EVENT_LEN = 1024;
const recentEvents: StoredDiagnosticEvent[] = [];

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

/** Appends a bounded diagnostic event into the in-memory ring buffer (scrubbed lazily on read). */
export function recordDiagnosticEvent(
  kind: DiagnosticEventKind,
  scope: string,
  message: string,
): void {
  const bounded =
    message.length > MAX_RAW_EVENT_LEN ? message.slice(0, MAX_RAW_EVENT_LEN) : message;
  const trimmed = bounded.trim();
  if (!trimmed) {
    return;
  }
  recentEvents.push({ at: Date.now(), kind, scope, message: trimmed, scrubbed: false });
  if (recentEvents.length > MAX_DIAGNOSTIC_EVENTS) {
    recentEvents.shift();
  }
}

/** Returns a PII-scrubbed copy of the bounded diagnostic event ring buffer (oldest first). */
export function readRecentDiagnosticEvents(): readonly RecordedDiagnosticEvent[] {
  const out: RecordedDiagnosticEvent[] = [];
  for (const ev of recentEvents) {
    if (!ev.scrubbed) {
      const cleaned = scrubCommonPii(ev.message).replaceAll(/\s+/g, ' ').trim();
      ev.message =
        cleaned.length > MAX_EVENT_MESSAGE_LEN
          ? `${cleaned.slice(0, MAX_EVENT_MESSAGE_LEN - 1)}…`
          : cleaned;
      ev.scrubbed = true;
    }
    if (ev.message) {
      out.push({ at: ev.at, kind: ev.kind, scope: ev.scope, message: ev.message });
    }
  }
  return out;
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
