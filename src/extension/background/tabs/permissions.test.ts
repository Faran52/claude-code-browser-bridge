import {
  describe,
  expect,
  it,
} from 'vitest';

import { matchesPattern, originOf } from './permissions';

describe('matchesPattern', () => {
  it('treats a bare domain as the whole domain', () => {
    expect(matchesPattern('example.com', 'https://example.com/')).toBe(true);
    expect(matchesPattern('example.com', 'https://example.com/deep/path')).toBe(true);
    expect(matchesPattern('example.com', 'https://other.com/')).toBe(false);
  });

  it('ignores scheme, www and case on both sides', () => {
    expect(matchesPattern('HTTPS://WWW.Example.com', 'http://example.com/x')).toBe(true);
    expect(matchesPattern('example.com', 'https://www.EXAMPLE.com/X')).toBe(true);
  });

  it('honours a path prefix', () => {
    expect(matchesPattern('github.com/myorg/*', 'https://github.com/myorg/repo')).toBe(true);
    expect(matchesPattern('github.com/myorg/*', 'https://github.com/other/repo')).toBe(false);
  });

  it('expands * to any run of characters', () => {
    expect(matchesPattern('*.internal.corp', 'https://wiki.internal.corp/page')).toBe(true);
    expect(matchesPattern('example.com/a*z', 'https://example.com/abcz')).toBe(true);
    expect(matchesPattern('example.com/a*z', 'https://example.com/abcy')).toBe(false);
  });

  it('does not let a dot in the pattern act as a wildcard', () => {
    expect(matchesPattern('example.com', 'https://examplexcom.evil.tld/')).toBe(false);
  });

  it('ignores query and hash', () => {
    expect(matchesPattern('example.com/page', 'https://example.com/page?q=1#frag')).toBe(true);
  });

  it('rejects an unparseable url or an empty pattern', () => {
    expect(matchesPattern('example.com', 'not a url')).toBe(false);
    expect(matchesPattern('   ', 'https://example.com/')).toBe(false);
  });
});

describe('originOf', () => {
  it('keeps http and https only', () => {
    expect(originOf('https://example.com/a/b?c=1')).toBe('https://example.com');
    expect(originOf('http://localhost:3000/x')).toBe('http://localhost:3000');
  });

  it('refuses schemes an extension has no business driving', () => {
    expect(originOf('about:config')).toBeNull();
    expect(originOf('file:///etc/passwd')).toBeNull();
    expect(originOf('javascript:alert(1)')).toBeNull();
    expect(originOf('nonsense')).toBeNull();
  });
});
