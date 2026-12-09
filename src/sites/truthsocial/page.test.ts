import { describe, expect, it } from 'vitest';
import {
  scrubTruthSocialPii,
  truthSocialAccountId,
  truthSocialPageType,
  truthSocialRouteKey,
} from './page';
import { parseCompactCount, parseTruthSocialTimestamp } from './statuses';
import { isTruthSocialHost, isTruthSocialMediaAddress } from './urls';

describe('truthsocial/urls', () => {
  it('matches Truth Social hosts and validates trusted MP4 media CDNs', () => {
    expect(isTruthSocialHost('truthsocial.com')).toBe(true);
    expect(isTruthSocialHost('www.truthsocial.com')).toBe(true);
    expect(isTruthSocialHost('evil-truthsocial.com')).toBe(false);

    expect(isTruthSocialMediaAddress('https://1a-1791.com/video.mp4')).toBe(false);
    expect(isTruthSocialMediaAddress('https://v1.cdn.rumble.cloud/videos/abc123.mp4')).toBe(true);
    expect(
      isTruthSocialMediaAddress(
        'https://static-assets-1.truthsocial.com/tmtg:prime-ts-assets/media_attachments/files/1/original/clip.mp4',
      ),
    ).toBe(true);
    expect(isTruthSocialMediaAddress('http://v1.cdn.rumble.cloud/videos/abc123.mp4')).toBe(false);
    expect(
      isTruthSocialMediaAddress('https://user:pass@v1.cdn.rumble.cloud/videos/abc123.mp4'),
    ).toBe(false);
  });
});

describe('truthsocial/page', () => {
  it('hashes localStorage truth:auth.me without retaining secrets or throwing on bad storage', () => {
    const mockStorage = (raw: string | null): Pick<Storage, 'getItem'> => ({
      getItem: (key) => (key === 'truth:auth' ? raw : null),
    });

    const signedIn = JSON.stringify({
      me: 'https://truthsocial.com/users/alice',
      tokens: { app: { access_token: 'super-secret-token', client_secret: 'secret' } },
      users: { 'https://truthsocial.com/users/alice': { access_token: 'secret-2', id: '42' } },
    });
    const id1 = truthSocialAccountId(mockStorage(signedIn));
    const id2 = truthSocialAccountId(mockStorage(signedIn));
    expect(id1).toBe(id2);
    expect(id1).toMatch(/^ts_[0-9a-f]{16}$/);
    expect(id1).not.toContain('alice');
    expect(id1).not.toContain('secret');

    expect(truthSocialAccountId(mockStorage(JSON.stringify({ me: null, tokens: {} })))).toBe(
      'anonymous',
    );
    expect(truthSocialAccountId(mockStorage(null))).toBe('anonymous');
    expect(truthSocialAccountId(mockStorage('{broken json'))).toBe('anonymous');
    expect(
      truthSocialAccountId({
        getItem: () => {
          throw new Error('SecurityError');
        },
      }),
    ).toBe('anonymous');
  });

  it('classifies all Truth Social routes without exposing handles or IDs', () => {
    expect(truthSocialPageType({ pathname: '/', search: '' })).toBe('home');
    expect(truthSocialPageType({ pathname: '/', search: '?watch=true&v=123456' })).toBe('watch');
    expect(truthSocialPageType({ pathname: '/@alice', search: '' })).toBe('profile');
    expect(truthSocialPageType({ pathname: '/@alice/posts/113600000000000001', search: '' })).toBe(
      'post',
    );
    expect(truthSocialPageType({ pathname: '/@alice/113600000000000001', search: '' })).toBe(
      'post',
    );
    expect(truthSocialPageType({ pathname: '/discover', search: '' })).toBe('discover');
    expect(truthSocialPageType({ pathname: '/alerts', search: '' })).toBe('alerts');
    expect(truthSocialPageType({ pathname: '/ai-search', search: '' })).toBe('ai-search');
    expect(truthSocialPageType({ pathname: '/chats', search: '' })).toBe('chats');
    expect(truthSocialPageType({ pathname: '/groups/discover', search: '' })).toBe(
      'groups-discover',
    );
    expect(truthSocialPageType({ pathname: '/groups', search: '' })).toBe('groups-discover');
    expect(truthSocialPageType({ pathname: '/group/woodworking', search: '' })).toBe('group');
    expect(truthSocialPageType({ pathname: '/feeds', search: '' })).toBe('feeds');
    expect(truthSocialPageType({ pathname: '/bookmarks', search: '' })).toBe('bookmarks');
    expect(truthSocialPageType({ pathname: '/settings/boosts', search: '' })).toBe('boosts');
    expect(truthSocialPageType({ pathname: '/settings/preferences', search: '' })).toBe('settings');
    expect(truthSocialPageType({ pathname: '/tags/news', search: '' })).toBe('tag');
    expect(truthSocialPageType({ pathname: '/search', search: '?q=test&type=statuses' })).toBe(
      'search',
    );
    expect(truthSocialPageType({ pathname: '/about/terms', search: '' })).toBe('other');
  });

  it('derives stable logical route keys that ignore same-post query/hash noise', () => {
    expect(truthSocialRouteKey({ pathname: '/@realDonaldTrump/posts/123/', search: '' })).toBe(
      '/@realDonaldTrump/posts/123',
    );
    expect(
      truthSocialRouteKey({ pathname: '/@realDonaldTrump/posts/123', search: '?sort=newest' }),
    ).toBe('/@realDonaldTrump/posts/123');
    expect(truthSocialRouteKey({ pathname: '/', search: '?ref=nav' })).toBe('/');
    expect(truthSocialRouteKey({ pathname: '/', search: '?watch=true&v=99' })).toBe('/?watch=true');
    expect(truthSocialRouteKey({ pathname: '/search', search: '?q=cats&type=statuses' })).toBe(
      '/search?q=cats&type=statuses',
    );
    expect(truthSocialRouteKey({ pathname: '/search', search: '?q=dogs&type=statuses' })).toBe(
      '/search?q=dogs&type=statuses',
    );
  });

  it('scrubs Truth Social URLs, handles, post IDs, group slugs, query values, and bearer tokens', () => {
    const raw =
      'Failed loading https://truthsocial.com/@secretuser/posts/999888777 in /group/my-private-club with /@otheruser and @mention_me ?v=12345&q=private Bearer eyJhbGciOi.abc123';
    const scrubbed = scrubTruthSocialPii(raw);
    expect(scrubbed).not.toContain('secretuser');
    expect(scrubbed).not.toContain('999888777');
    expect(scrubbed).not.toContain('my-private-club');
    expect(scrubbed).not.toContain('otheruser');
    expect(scrubbed).not.toContain('mention_me');
    expect(scrubbed).not.toContain('12345');
    expect(scrubbed).not.toContain('private');
    expect(scrubbed).not.toContain('eyJhbGciOi');
    expect(scrubbed).toContain('<address>');
    expect(scrubbed).toContain('Bearer <redacted>');
  });
});

describe('truthsocial/statuses parsers', () => {
  it('parses Truth Social time[title] timestamps and compact engagement counts', () => {
    const pm = parseTruthSocialTimestamp('Dec 07, 2026, 1:23 PM');
    expect(pm?.getFullYear()).toBe(2026);
    expect(pm?.getMonth()).toBe(11);
    expect(pm?.getDate()).toBe(7);
    expect(pm?.getHours()).toBe(13);
    expect(pm?.getMinutes()).toBe(23);

    const midnight = parseTruthSocialTimestamp('Jan 5, 2026, 12:05 AM');
    expect(midnight?.getHours()).toBe(0);
    expect(midnight?.getMinutes()).toBe(5);

    expect(parseTruthSocialTimestamp('2026-12-07T18:00:00Z')?.getUTCFullYear()).toBe(2026);
    expect(parseTruthSocialTimestamp('')).toBeNull();
    expect(parseTruthSocialTimestamp('not a date')).toBeNull();

    expect(parseCompactCount('46')).toBe(46);
    expect(parseCompactCount('1,234')).toBe(1234);
    expect(parseCompactCount('1.6k')).toBe(1600);
    expect(parseCompactCount('8.07k')).toBe(8070);
    expect(parseCompactCount('1.2M')).toBe(1_200_000);
    expect(parseCompactCount('')).toBeNull();
    expect(parseCompactCount('Reply')).toBeNull();
  });
});
