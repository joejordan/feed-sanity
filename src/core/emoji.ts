// Shared UTS #51 Unicode emoji detection, counting, and written-word helpers.
// Used by YouTube Live Chat filtering and Truth Social post/reply spam filters.

export const DEFAULT_EMOJI_SPAM_MAX = 3;

// Matches complete Unicode UTS #51 emoji sequences without matching plain ASCII digits/symbols
// (`0-9`, `#`, `*`), standalone text-default pictographics without VS16 (`©`, `®`, `™`, `⁉`, `♂`),
// or VS15 (`\uFE0E`):
// - Keycap sequences (`0️⃣`..`9️⃣`, `#️⃣`, `*️⃣`) requiring `\u20E3`
// - Regional indicator flag pairs (`🇺🇸`, `🇯🇵`)
// - Subdivision tag sequences (`🏴󠁧󠁢󠁥󠁮󠁧󠁿`)
// - Fully-qualified AND minimally-qualified ZWJ chains (`👨‍👩‍👧‍👦`, `❤️‍🔥`, `❤‍🔥`, `🤷‍♂`, `🏴‍☠`)
// - Standalone emoji-presentation, skin-tone modified, or VS16-forced pictographics (`🔥`, `❤️`, `👍🏽`)
const ZWJ_ATOM =
  '(?:\\p{Emoji_Modifier_Base}\\p{Emoji_Modifier}\\uFE0F?|\\p{Extended_Pictographic}\\uFE0F?)';
const EMOJI_ATOM =
  '(?:\\p{Emoji_Modifier_Base}\\p{Emoji_Modifier}\\uFE0F?|(?!\\p{Regional_Indicator})\\p{Emoji_Presentation}(?!\\uFE0E)\\uFE0F?|\\p{Extended_Pictographic}\\uFE0F)';

const UNICODE_EMOJI_RE = new RegExp(
  `(?:[#*0-9]\\uFE0F?\\u20E3|\\p{Regional_Indicator}{2}|\\u{1F3F4}[\\u{E0020}-\\u{E007E}]+\\u{E007F}|${ZWJ_ATOM}(?:\\u200D${ZWJ_ATOM})+|${EMOJI_ATOM})`,
  'gu',
);

const NON_ASCII_RE = /[^\t\n\r -~]/;
const ASCII_LETTER_RE = /[a-zA-Z]/;
const ONLY_IGNORABLE_CHARS_RE = /^(?:\s|\u200B|\u200C|\u200D|\uFE0F)*$/;
const WRITTEN_WORD_RE = /[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu;

export interface EmojiTextClassification {
  readonly unicodeCount: number;
  readonly hasOtherText: boolean;
}

/** Normalizes an emoji-spam threshold to a non-negative integer, falling back to `3`. */
export function normalizeEmojiSpamMax(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_EMOJI_SPAM_MAX;
  }
  return Math.max(0, Math.floor(value));
}

/**
 * Returns the Unicode emoji representation for a host custom-emoji `<img>`
 * (mapping ASCII `:shortcode:` alts like `:snoo_smile:` to a neutral Unicode
 * emoji marker so emoji shields classify them as emojis rather than words).
 */
export function readCustomEmojiAlt(
  img: Element,
  isEmojiImg: (img: Element) => boolean,
): string | null {
  if (!isEmojiImg(img)) {
    return null;
  }
  const alt = img.getAttribute('alt')?.trim() ?? '';
  return NON_ASCII_RE.test(alt) ? alt : '🙂';
}

/**
 * Counts complete UTS #51 Unicode emoji sequences in `raw`, stopping early once
 * `stopAt` matches have been found.
 */
export function countUnicodeEmojisUpTo(raw: string, stopAt: number): number {
  if (stopAt <= 0 || raw.length === 0 || !NON_ASCII_RE.test(raw)) {
    return 0;
  }
  UNICODE_EMOJI_RE.lastIndex = 0;
  let count = 0;
  while (UNICODE_EMOJI_RE.test(raw)) {
    count++;
    if (count >= stopAt) {
      break;
    }
  }
  return count;
}

/**
 * Classifies `raw` for emoji-only detection and optional bounded counting.
 * - When `stopAt` is omitted, runs emoji-only classification with early exit as
 *   soon as any non-emoji text is encountered (`unicodeCount` may be partial/0).
 * - When `stopAt` is provided, counts Unicode emojis up to `stopAt` even when
 *   non-emoji text is present.
 */
export function classifyEmojiText(raw: string, stopAt?: number): EmojiTextClassification {
  if (raw.length === 0) {
    return { unicodeCount: 0, hasOtherText: false };
  }
  // Zero-allocation ASCII fast paths cover >95% of plain text without running `/gu`.
  if (!NON_ASCII_RE.test(raw)) {
    return { unicodeCount: 0, hasOtherText: /\S/.test(raw) };
  }
  if (ASCII_LETTER_RE.test(raw)) {
    return {
      unicodeCount: stopAt === undefined ? 0 : countUnicodeEmojisUpTo(raw, stopAt),
      hasOtherText: true,
    };
  }
  const limit = stopAt ?? Number.POSITIVE_INFINITY;
  UNICODE_EMOJI_RE.lastIndex = 0;
  let unicodeCount = 0;
  let cursor = 0;
  let hasOtherText = false;
  let match = UNICODE_EMOJI_RE.exec(raw);
  while (match !== null) {
    if (
      !hasOtherText &&
      match.index > cursor &&
      !ONLY_IGNORABLE_CHARS_RE.test(raw.slice(cursor, match.index))
    ) {
      hasOtherText = true;
      if (stopAt === undefined) {
        return { unicodeCount, hasOtherText: true };
      }
    }
    unicodeCount++;
    cursor = UNICODE_EMOJI_RE.lastIndex;
    if (unicodeCount >= limit) {
      return { unicodeCount, hasOtherText };
    }
    match = UNICODE_EMOJI_RE.exec(raw);
  }
  if (!hasOtherText && cursor < raw.length && !ONLY_IGNORABLE_CHARS_RE.test(raw.slice(cursor))) {
    hasOtherText = true;
  }
  return { unicodeCount, hasOtherText };
}

/** Counts complete UTS #51 Unicode emoji sequences in `raw`. */
export function countUnicodeEmojis(raw: string): number {
  return countUnicodeEmojisUpTo(raw, Number.POSITIVE_INFINITY);
}

/** True when `raw` contains at least one Unicode emoji and no other visible text. */
export function isEmojiOnlyText(raw: string): boolean {
  const { unicodeCount, hasOtherText } = classifyEmojiText(raw);
  return unicodeCount > 0 && !hasOtherText;
}

/** Strips UTS #51 Unicode emoji sequences from `raw`, replacing them with spaces. */
export function stripUnicodeEmojis(raw: string): string {
  if (raw.length === 0 || !NON_ASCII_RE.test(raw)) {
    return raw;
  }
  return raw.replace(UNICODE_EMOJI_RE, ' ');
}

/**
 * Counts written words (alphanumeric word tokens) after optionally removing
 * Unicode emoji sequences. Pass `skipEmojiStrip = true` when the caller has
 * already verified `countUnicodeEmojis(raw) === 0`.
 */
export function countWrittenWords(raw: string, skipEmojiStrip = false): number {
  if (raw.length === 0) {
    return 0;
  }
  const text = skipEmojiStrip ? raw : stripUnicodeEmojis(raw);
  WRITTEN_WORD_RE.lastIndex = 0;
  let count = 0;
  while (WRITTEN_WORD_RE.test(text)) {
    count++;
  }
  return count;
}
