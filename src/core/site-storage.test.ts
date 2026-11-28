import { describe, expect, it } from 'vitest';
import { readCookie, siteStoragePrefix } from './site-storage';

describe('site-storage', () => {
  it('builds canonical site- and account-namespaced storage prefixes', () => {
    expect(siteStoragePrefix('facebook', '100000000000042')).toBe('v2/facebook/100000000000042');
    expect(siteStoragePrefix('instagram', '12345')).toBe('v2/instagram/12345');
  });

  it('reads cookie values cleanly and strips surrounding quotes', () => {
    expect(readCookie('twid', 'ct0=abc; twid="u=987654"; lang=en')).toBe('u=987654');
    expect(readCookie('ds_user_id', 'ds_user_id=555123')).toBe('555123');
    expect(readCookie('missing', 'ct0=abc')).toBeNull();
  });
});
