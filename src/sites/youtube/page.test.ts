import { describe, expect, it } from 'vitest';
import { extractShortsId, scrubYouTubePii, youtubeAccountId, youtubePageType } from './page';
import { isYouTubeHost } from './urls';

describe('youtube host & page helpers', () => {
  it('matches desktop YouTube hostnames and rejects unrelated hosts', () => {
    expect(isYouTubeHost('www.youtube.com')).toBe(true);
    expect(isYouTubeHost('youtube.com')).toBe(true);
    expect(isYouTubeHost('music.youtube.com')).toBe(false);
    expect(isYouTubeHost('studio.youtube.com')).toBe(false);
    expect(isYouTubeHost('evil-youtube.com')).toBe(false);
  });

  it('returns a stable, secret-free account bucket ID matching standalone Options fallback', () => {
    expect(youtubeAccountId()).toBe('anonymous');
  });

  it('classifies YouTube routes without exposing handles or IDs', () => {
    expect(youtubePageType({ pathname: '/' })).toBe('home');
    expect(youtubePageType({ pathname: '/watch' })).toBe('watch');
    expect(youtubePageType({ pathname: '/live/Atc9VPrTp7Q' })).toBe('watch');
    expect(youtubePageType({ pathname: '/live' })).toBe('other');
    expect(youtubePageType({ pathname: '/shorts/abc123XYZ99' })).toBe('shorts');
    expect(youtubePageType({ pathname: '/results' })).toBe('search');
    expect(youtubePageType({ pathname: '/feed/subscriptions' })).toBe('subscriptions');
    expect(youtubePageType({ pathname: '/feed/history' })).toBe('history');
    expect(youtubePageType({ pathname: '/feed/you' })).toBe('library');
    expect(youtubePageType({ pathname: '/playlist' })).toBe('playlist');
    expect(youtubePageType({ pathname: '/gaming' })).toBe('explore');
    expect(youtubePageType({ pathname: '/@SomeChannel/videos' })).toBe('channel');
    expect(youtubePageType({ pathname: '/channel/UC1234567890' })).toBe('channel');
    expect(youtubePageType({ pathname: '/about' })).toBe('other');
  });

  it('extracts Shorts video IDs cleanly', () => {
    expect(extractShortsId('/shorts/VE0L6p76jbw')).toBe('VE0L6p76jbw');
    expect(extractShortsId('/shorts/abc_123-XYZ/')).toBe('abc_123-XYZ');
    expect(extractShortsId('/shorts/')).toBeNull();
    expect(extractShortsId('/watch')).toBeNull();
  });

  it('scrubs YouTube URLs, channel IDs, Shorts IDs, handles, and query IDs from diagnostics', () => {
    const raw =
      'Failed at https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RD123 on /channel/UCabc123456, /shorts/xyz987654, and /live/Atc9VPrTp7Q by @creator_name';
    const clean = scrubYouTubePii(raw);
    expect(clean).not.toContain('dQw4w9WgXcQ');
    expect(clean).not.toContain('UCabc123456');
    expect(clean).not.toContain('xyz987654');
    expect(clean).not.toContain('Atc9VPrTp7Q');
    expect(clean).not.toContain('@creator_name');
    expect(clean).toContain('<address>');
    expect(clean).toContain('/channel/<id>');
    expect(clean).toContain('/shorts/<id>');
    expect(clean).toContain('/live/<id>');
    expect(clean).toContain('<handle>');
  });
});
