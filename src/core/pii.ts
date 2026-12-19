/**
 * Site-agnostic privacy scrubber applied to error messages, event logs,
 * custom selector overrides, and diagnostics before rendering or exporting:
 * strips URLs, CSS `url(...)` values, JWTs, Bearer tokens, sensitive query
 * parameters, emails, IPv4 literals, and long numeric identifiers.
 * Individual `SiteAdapter`s layer site-specific scrubbers on top.
 */
export const scrubCommonPii = (message: string): string =>
  message
    .replaceAll(/\burl\(\s*(?:'[^']*'|"[^"]*"|[^)'"]+)\s*\)/gi, 'url(<redacted>)')
    .replaceAll(/\b(?:[a-z][a-z0-9+.-]*:)+\/\/\S+/gi, '<address>')
    .replaceAll(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '<token>')
    .replaceAll(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer <token>')
    .replaceAll(
      /([?&](?:access_token|token|auth|code|sig|signature|session|key|state)=)[^&\s]+/gi,
      '$1<redacted>',
    )
    .replaceAll(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '<email>')
    .replaceAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>')
    .replaceAll(/\d{6,}/g, '<number>');

const SENSITIVE_ATTR_PATTERN = /(?:useravatar-container-|^\d{6,}-|pfbid|thread-f:|fmfcg|@)/i;

/**
 * Validates a host DOM attribute token (`data-testid`, `data-pagelet`, `id`) for
 * safe inclusion in diagnostics: rejects anything modified by `scrubCommonPii`,
 * anything matching known user/post/thread ID patterns, or overly long tokens.
 */
export function sanitizeDiagnosticAttrToken(raw: string, maxLen = 80): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen) {
    return null;
  }
  const scrubbed = scrubCommonPii(trimmed);
  if (scrubbed !== trimmed || SENSITIVE_ATTR_PATTERN.test(scrubbed)) {
    return null;
  }
  return scrubbed;
}

/** Returns a compact, strictly PII-safe descriptor for a host DOM element. */
export function describeDiagnosticElement(el: Element): string {
  const tag = el.localName;
  const testId = el.getAttribute('data-testid');
  if (testId) {
    const safe = sanitizeDiagnosticAttrToken(testId);
    if (safe) {
      return `${tag}[data-testid="${safe}"]`;
    }
  }
  const pagelet = el.getAttribute('data-pagelet');
  if (pagelet) {
    const safe = sanitizeDiagnosticAttrToken(pagelet);
    if (safe) {
      return `${tag}[data-pagelet="${safe}"]`;
    }
  }
  if (el.id) {
    const safe = sanitizeDiagnosticAttrToken(el.id);
    if (safe) {
      return `${tag}#${safe}`;
    }
  }
  const role = el.getAttribute('role');
  if (role) {
    const safe = sanitizeDiagnosticAttrToken(role, 40);
    if (safe) {
      return `${tag}[role="${safe}"]`;
    }
  }
  return tag;
}
