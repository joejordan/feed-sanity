import { describe, expect, it } from 'vitest';
import {
  CONTENT_SHIELD_PRESETS,
  classifyContentSignals,
  classifyUrl,
  countActiveContentShields,
  DEFAULT_CONTENT_SHIELD_STATE,
  DEFAULT_MENTION_SPAM_MAX,
  detectContentShieldPreset,
  evaluateContentShields,
  extractBodySignals,
  getContentShieldTracker,
  hasActiveContentShields,
  normalizeContentShieldState,
  normalizeNonNegativeInt,
  summarizeContentShields,
} from './content-signals';
import { DEFAULT_EMOJI_SPAM_MAX } from './emoji';

describe('core/content-signals', () => {
  it('classifies internal, subdomain, relative, external, and non-navigable URLs', () => {
    expect(classifyUrl('https://truthsocial.com/@user/posts/123', 'truthsocial.com')).toEqual({
      kind: 'internal',
      resolvedUrl: 'https://truthsocial.com/@user/posts/123',
    });
    expect(classifyUrl('https://www.truthsocial.com/group/news', 'truthsocial.com').kind).toBe(
      'internal',
    );
    expect(classifyUrl('https://help.truthsocial.com/guide', 'truthsocial.com').kind).toBe(
      'internal',
    );
    expect(classifyUrl('/@alice/posts/42', 'truthsocial.com')).toEqual({
      kind: 'internal',
      resolvedUrl: 'https://truthsocial.com/@alice/posts/42',
    });
    expect(classifyUrl('https://rumble.com/v123', 'truthsocial.com')).toEqual({
      kind: 'external',
      resolvedUrl: 'https://rumble.com/v123',
    });
    expect(classifyUrl('https://nottruthsocial.com/x', 'truthsocial.com').kind).toBe('external');
    expect(classifyUrl('mailto:test@example.com', 'truthsocial.com').kind).toBe('ignored');
    expect(classifyUrl('#section', 'truthsocial.com').kind).toBe('ignored');
    expect(classifyUrl('', 'truthsocial.com').kind).toBe('ignored');

    // Multi-domain internal host lists (e.g. X/Twitter, Reddit, Facebook).
    const xHosts = ['x.com', 'twitter.com'] as const;
    expect(classifyUrl('https://twitter.com/alice/status/1', xHosts).kind).toBe('internal');
    expect(classifyUrl('https://pic.x.com/abc', xHosts).kind).toBe('internal');
    expect(classifyUrl('/alice/status/2', xHosts)).toEqual({
      kind: 'internal',
      resolvedUrl: 'https://x.com/alice/status/2',
    });
    expect(classifyUrl('https://t.co/shortlink', xHosts).kind).toBe('external');

    expect(classifyUrl('https://fb.me/post1', ['facebook.com', 'fb.com', 'fb.me']).kind).toBe(
      'internal',
    );
    expect(classifyUrl('https://i.redd.it/photo.jpg', ['reddit.com', 'redd.it']).kind).toBe(
      'internal',
    );
  });

  it('extractBodySignals strips hashtags, mentions, and inline links while reading emoji images and unwrapping redirects', () => {
    const body = document.createElement('div');
    body.append(
      document.createTextNode('Great writeup '),
      Object.assign(document.createElement('img'), { alt: '🔥' }),
      document.createTextNode(' '),
    );
    const hash = document.createElement('a');
    hash.href = '/hashtag/rust';
    hash.textContent = '#rust';
    const mention = document.createElement('a');
    mention.href = '/alice';
    mention.textContent = '@alice';
    const outbound = document.createElement('a');
    outbound.href = 'https://l.instagram.com/?u=https%3A%2F%2Fexample.com%2Fdocs';
    outbound.textContent = 'example.com/docs';
    const skipped = document.createElement('span');
    skipped.setAttribute('data-skip', '');
    skipped.textContent = 'ignored chrome';
    body.append(hash, document.createTextNode(' '), mention, outbound, skipped);

    const extracted = extractBodySignals([body], {
      internalHosts: ['instagram.com', 'instagr.am'],
      skipAttr: 'data-skip',
      readImgAlt: (img) => img.getAttribute('alt'),
      resolveHref: (href) => {
        try {
          const url = new URL(href, 'https://instagram.com/');
          return url.hostname === 'l.instagram.com' ? url.searchParams.get('u') : null;
        } catch {
          return null;
        }
      },
    });

    expect(extracted.writtenText).toBe('Great writeup 🔥');
    expect(extracted.hashtagCount).toBe(1);
    expect(extracted.mentionCount).toBe(1);
    expect([...extracted.externalLinkUrls]).toEqual(['https://example.com/docs']);
    expect(extracted.internalLinkUrls.size).toBe(0);

    // Nested roots are deduplicated, and root/unwrapped anchors descend into child text.
    const wrapperAnchor = document.createElement('a');
    wrapperAnchor.href = '/r/programming/comments/abc/demo/';
    const innerP = document.createElement('p');
    innerP.textContent = 'Long post body preview';
    wrapperAnchor.append(innerP);
    const deduped = extractBodySignals([wrapperAnchor, innerP], {
      internalHosts: ['reddit.com'],
      unwrapAnchor: (_a, href) => href.includes('/comments/abc/'),
    });
    expect(deduped.writtenText).toBe('Long post body preview');
    expect(deduped.internalLinkUrls.size).toBe(0);
  });

  it('classifies media-only (images and videos), tag-only (#hashtags and @mentions), emoji-only, and link posts', () => {
    // Video-only post with #hashtag still counts as media-only (zero written words).
    const videoOnly = classifyContentSignals({
      writtenText: '',
      hasImage: false,
      hasVideo: true,
      isQuoted: false,
      hasLinkCard: false,
      externalLinkCount: 0,
      internalLinkCount: 0,
      mentionCount: 0,
      hashtagCount: 2,
    });
    expect(videoOnly.hasMedia).toBe(true);
    expect(videoOnly.isMediaOnly).toBe(true);
    expect(videoOnly.isTagOnly).toBe(false);

    // Hashtag-only + emoji post (zero written words, no media) -> tag-only.
    const hashtagOnly = classifyContentSignals({
      writtenText: '🔥🇺🇸',
      hasImage: false,
      hasVideo: false,
      isQuoted: false,
      hasLinkCard: false,
      externalLinkCount: 0,
      internalLinkCount: 0,
      mentionCount: 0,
      hashtagCount: 3,
    });
    expect(hashtagOnly.isTagOnly).toBe(true);
    expect(hashtagOnly.isEmojiOnly).toBe(false);
    expect(hashtagOnly.wordCount).toBe(0);

    // @mention-only spam with no text -> tag-only AND mentionCount = 5.
    const mentionOnly = classifyContentSignals({
      writtenText: '',
      hasImage: false,
      hasVideo: false,
      isQuoted: false,
      hasLinkCard: false,
      externalLinkCount: 0,
      internalLinkCount: 0,
      mentionCount: 5,
      hashtagCount: 0,
    });
    expect(mentionOnly.isTagOnly).toBe(true);
    expect(mentionOnly.mentionCount).toBe(5);

    // Substantive post with @mentions + hashtags is NOT tag-only.
    const normalPost = classifyContentSignals({
      writtenText: 'Great breakdown of the quarterly energy report.',
      hasImage: false,
      hasVideo: false,
      isQuoted: false,
      hasLinkCard: false,
      externalLinkCount: 1,
      internalLinkCount: 0,
      mentionCount: 2,
      hashtagCount: 2,
    });
    expect(normalPost.isTagOnly).toBe(false);
    expect(normalPost.isMediaOnly).toBe(false);
    expect(normalPost.wordCount).toBe(7);
    expect(normalPost.hasExternalLink).toBe(true);
    expect(normalPost.hasAnyLink).toBe(true);
  });

  it('evaluates media, links (external vs all), tag-only, @mention limit, emoji modes, and min words', () => {
    const videoWithText = classifyContentSignals({
      writtenText: 'Watch this clip',
      hasImage: false,
      hasVideo: true,
      isQuoted: false,
      hasLinkCard: false,
      externalLinkCount: 0,
      internalLinkCount: 0,
      mentionCount: 0,
      hashtagCount: 0,
    });
    expect(
      evaluateContentShields(videoWithText, {
        ...DEFAULT_CONTENT_SHIELD_STATE,
        mediaMode: 'media-only',
      }),
    ).toBeNull();
    expect(
      evaluateContentShields(videoWithText, { ...DEFAULT_CONTENT_SHIELD_STATE, mediaMode: 'all' }),
    ).toBe('media');

    const internalLinkPost = classifyContentSignals({
      writtenText: 'See earlier thread',
      hasImage: false,
      hasVideo: false,
      isQuoted: false,
      hasLinkCard: false,
      externalLinkCount: 0,
      internalLinkCount: 1,
      mentionCount: 0,
      hashtagCount: 0,
    });
    expect(
      evaluateContentShields(internalLinkPost, {
        ...DEFAULT_CONTENT_SHIELD_STATE,
        linkMode: 'external',
      }),
    ).toBeNull();
    expect(
      evaluateContentShields(internalLinkPost, {
        ...DEFAULT_CONTENT_SHIELD_STATE,
        linkMode: 'all',
      }),
    ).toBe('internal-link');

    const mentionSpam = classifyContentSignals({
      writtenText: 'Check this out!',
      hasImage: false,
      hasVideo: false,
      isQuoted: false,
      hasLinkCard: false,
      externalLinkCount: 0,
      internalLinkCount: 0,
      mentionCount: 5,
      hashtagCount: 0,
    });
    expect(
      evaluateContentShields(mentionSpam, {
        ...DEFAULT_CONTENT_SHIELD_STATE,
        limitMentions: true,
        maxMentions: 4,
      }),
    ).toBe('mention-spam');
    expect(
      evaluateContentShields(mentionSpam, {
        ...DEFAULT_CONTENT_SHIELD_STATE,
        limitMentions: true,
        maxMentions: 5,
      }),
    ).toBeNull();
  });

  it('detects presets, active counts, plain-English summaries, and tracks live scope counts', () => {
    for (const preset of CONTENT_SHIELD_PRESETS) {
      expect(detectContentShieldPreset(preset.state)).toBe(preset.id);
    }
    expect(hasActiveContentShields(DEFAULT_CONTENT_SHIELD_STATE)).toBe(false);
    expect(countActiveContentShields(DEFAULT_CONTENT_SHIELD_STATE)).toBe(0);

    const custom = {
      ...DEFAULT_CONTENT_SHIELD_STATE,
      mediaMode: 'media-only' as const,
      linkMode: 'external' as const,
      hideTagOnly: true,
      limitMentions: true,
      maxMentions: 2,
    };
    expect(detectContentShieldPreset(custom)).toBe('custom');
    expect(countActiveContentShields(custom)).toBe(4);
    expect(summarizeContentShields(custom, 'posts', 2)).toBe(
      'Hiding posts with media-only · external links · tag-only · > 2 @mentions · 2 muted words.',
    );

    const owner = {};
    const tracker = getContentShieldTracker(owner);
    let changes = 0;
    const stop = tracker.onChange(() => changes++);
    expect(tracker.hasReported('posts')).toBe(false);
    tracker.setScopeCount('posts', 7);
    expect(tracker.hasReported('posts')).toBe(true);
    expect(tracker.countFor('posts')).toBe(7);
    expect(changes).toBe(1);
    tracker.setScopeCount('posts', 7);
    expect(changes).toBe(1);
    tracker.clearScope('posts');
    expect(tracker.hasReported('posts')).toBe(false);
    expect(changes).toBe(2);
    stop();
  });

  it('safely normalizes missing, null, boolean, or empty string shield values without coercing to 0', () => {
    expect(normalizeNonNegativeInt(null, 4)).toBe(4);
    expect(normalizeNonNegativeInt(undefined, 4)).toBe(4);
    expect(normalizeNonNegativeInt('', 4)).toBe(4);
    expect(normalizeNonNegativeInt('   ', 4)).toBe(4);
    expect(normalizeNonNegativeInt(false, 4)).toBe(4);
    expect(normalizeNonNegativeInt(true, 4)).toBe(4);
    expect(normalizeNonNegativeInt('0', 4)).toBe(0);
    expect(normalizeNonNegativeInt('7.9', 4)).toBe(7);
    expect(normalizeNonNegativeInt(-5, 4)).toBe(0);

    expect(
      normalizeContentShieldState({
        mediaMode: 'bogus',
        linkMode: 123,
        hideTagOnly: 'yes',
        limitMentions: null,
        maxMentions: null,
        emojiMode: '',
        maxEmojis: '',
        minWords: false,
      }),
    ).toEqual({
      mediaMode: 'allow',
      linkMode: 'allow',
      hideTagOnly: false,
      limitMentions: false,
      maxMentions: DEFAULT_MENTION_SPAM_MAX,
      emojiMode: 'allow',
      maxEmojis: DEFAULT_EMOJI_SPAM_MAX,
      minWords: 0,
    });
  });
});
