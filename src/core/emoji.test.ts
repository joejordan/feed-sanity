import { describe, expect, it } from 'vitest';
import {
  classifyEmojiText,
  countUnicodeEmojis,
  countUnicodeEmojisUpTo,
  countWrittenWords,
  DEFAULT_EMOJI_SPAM_MAX,
  isEmojiOnlyText,
  normalizeEmojiSpamMax,
  stripUnicodeEmojis,
} from './emoji';

describe('core/emoji', () => {
  it('counts UTS #51 emoji sequences accurately without false positives on plain ASCII', () => {
    expect(countUnicodeEmojis('')).toBe(0);
    expect(countUnicodeEmojis('Hello world 123 #tag *bold*')).toBe(0);
    expect(countUnicodeEmojis('Copyright © 2026 ™')).toBe(0);
    expect(countUnicodeEmojis('🔥')).toBe(1);
    expect(countUnicodeEmojis('🔥👍🏽❤️')).toBe(3);
    expect(countUnicodeEmojis('🇺🇸🇯🇵')).toBe(2);
    expect(countUnicodeEmojis('👨‍👩‍👧‍👦')).toBe(1);
    expect(countUnicodeEmojis('1️⃣2️⃣#️⃣')).toBe(3);
    expect(countUnicodeEmojis('🏴󠁧󠁢󠁥󠁮󠁧󠁿')).toBe(1);
    expect(countUnicodeEmojis('❤️‍🔥 🤷‍♂')).toBe(2);
    // VS15 forces text presentation and should not be counted as emoji.
    expect(countUnicodeEmojis('❤\uFE0E')).toBe(0);
  });

  it('respects stopAt early termination in countUnicodeEmojisUpTo', () => {
    expect(countUnicodeEmojisUpTo('🔥🔥🔥🔥🔥', 3)).toBe(3);
    expect(countUnicodeEmojisUpTo('🔥🔥🔥🔥🔥', 0)).toBe(0);
    expect(countUnicodeEmojisUpTo('no emojis here', 3)).toBe(0);
  });

  it('detects emoji-only text across whitespace and ZWJ/VS16 sequences', () => {
    expect(isEmojiOnlyText('🔥🔥🔥')).toBe(true);
    expect(isEmojiOnlyText('  🇺🇸  ❤️  ')).toBe(true);
    expect(isEmojiOnlyText('👨‍👩‍👧‍👦')).toBe(true);
    expect(isEmojiOnlyText('')).toBe(false);
    expect(isEmojiOnlyText('   ')).toBe(false);
    expect(isEmojiOnlyText('🔥 nice!')).toBe(false);
    expect(isEmojiOnlyText('🔥 100')).toBe(false);
    expect(isEmojiOnlyText('hello')).toBe(false);
  });

  it('classifies mixed ASCII and emoji text with stopAt', () => {
    expect(classifyEmojiText('Great post 🔥🔥🔥🔥', 4)).toEqual({
      unicodeCount: 4,
      hasOtherText: true,
    });
    expect(classifyEmojiText('plain text', 4)).toEqual({
      unicodeCount: 0,
      hasOtherText: true,
    });
    expect(classifyEmojiText('   ', 4)).toEqual({
      unicodeCount: 0,
      hasOtherText: false,
    });
  });

  it('normalizes emoji spam thresholds safely', () => {
    expect(normalizeEmojiSpamMax(5)).toBe(5);
    expect(normalizeEmojiSpamMax(0)).toBe(0);
    expect(normalizeEmojiSpamMax(3.9)).toBe(3);
    expect(normalizeEmojiSpamMax(-2)).toBe(0);
    expect(normalizeEmojiSpamMax(Number.NaN)).toBe(DEFAULT_EMOJI_SPAM_MAX);
    expect(normalizeEmojiSpamMax(Number.POSITIVE_INFINITY)).toBe(DEFAULT_EMOJI_SPAM_MAX);
  });

  it('strips emojis and counts substantive written words', () => {
    expect(stripUnicodeEmojis('Hello 🔥 world 🇺🇸!')).toBe('Hello   world  !');
    expect(countWrittenWords('')).toBe(0);
    expect(countWrittenWords('😂😂😂🔥🔥')).toBe(0);
    expect(countWrittenWords('!!! ... ???')).toBe(0);
    expect(countWrittenWords('🔥 YES!')).toBe(1);
    expect(countWrittenWords("Don't give up, it's working 100% 🚀")).toBe(6);
  });
});
