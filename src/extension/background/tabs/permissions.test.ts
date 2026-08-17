import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { installBrowserFake, uninstallBrowserFake } from '@mocks/index';

import {
  assertAllowedInteractive,
  decide,
  matchesPattern,
  originOf,
} from './permissions';

import type { Controls } from '@mocks/index';

let browserFake: Controls;

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
  vi.useRealTimers();
});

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

describe('assertAllowedInteractive', () => {
  const URL = 'https://example.com/page';

  it('succeeds once the popup answers allow', async () => {
    browserFake.promptDecision = 'allow';

    await expect(assertAllowedInteractive(URL)).resolves.toBeUndefined();
  });

  it('throws the standard message once the popup declines', async () => {
    browserFake.promptDecision = 'decline';

    await expect(assertAllowedInteractive(URL)).rejects.toThrow(/has not been approved/);
  });

  it('reuses one popup for two calls racing on the same origin', async () => {
    browserFake.promptDecision = 'allow';

    await Promise.all([assertAllowedInteractive(URL), assertAllowedInteractive(URL)]);

    expect(browser.windows.create).toHaveBeenCalledTimes(1);
  });

  it('denies after the popup never answers and closes the orphaned window', async () => {
    vi.useFakeTimers();
    browserFake.promptDecision = 'silent';

    await Promise.all([
      expect(assertAllowedInteractive(URL)).rejects.toThrow(/has not been approved/),
      vi.advanceTimersByTimeAsync(30_000),
    ]);

    expect(browser.windows.remove).toHaveBeenCalledWith(20);
    vi.useRealTimers();
  });

  it('has nothing to close if the timeout fires before the window finishes opening', async () => {
    vi.useFakeTimers();
    vi.mocked(browser.windows.create).mockReturnValueOnce(new Promise(() => {
      return undefined;
    }));

    await Promise.all([
      expect(assertAllowedInteractive(URL)).rejects.toThrow(/has not been approved/),
      vi.advanceTimersByTimeAsync(30_000),
    ]);

    expect(browser.windows.remove).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('tolerates the window already being closed by the time the timeout fires', async () => {
    vi.useFakeTimers();
    browserFake.promptDecision = 'silent';
    vi.mocked(browser.windows.remove).mockRejectedValueOnce(new Error('no such window'));

    await Promise.all([
      expect(assertAllowedInteractive(URL)).rejects.toThrow(/has not been approved/),
      vi.advanceTimersByTimeAsync(30_000),
    ]);

    vi.useRealTimers();
  });

  it('denies when the popup window itself fails to open', async () => {
    vi.mocked(browser.windows.create).mockRejectedValueOnce(new Error('no such window'));

    await expect(assertAllowedInteractive(URL)).rejects.toThrow(/has not been approved/);
  });

  it('ignores an answer meant for a different origin', async () => {
    vi.useFakeTimers();
    browserFake.promptDecision = 'silent';
    const mine = assertAllowedInteractive(URL);
    await vi.advanceTimersByTimeAsync(0);

    browserFake.promptDecision = 'allow';
    await expect(assertAllowedInteractive('https://elsewhere.test/')).resolves.toBeUndefined();

    await Promise.all([
      expect(mine).rejects.toThrow(/has not been approved/),
      vi.advanceTimersByTimeAsync(30_000),
    ]);

    vi.useRealTimers();
  });

  it('never prompts for an origin already decided, even a denied one', async () => {
    browserFake.local.set('originPolicy', { 'https://example.com': 'deny' });

    await expect(assertAllowedInteractive(URL)).rejects.toThrow(/was denied/);
    expect(browser.windows.create).not.toHaveBeenCalled();
  });

  it('never prompts for an origin already covered by a broader grant such as Allow all sites', async () => {
    browserFake.granted.add('https://example.com/*');

    await expect(assertAllowedInteractive(URL)).resolves.toBeUndefined();
    expect(browser.windows.create).not.toHaveBeenCalled();
  });
});

describe('decide', () => {
  it('treats an origin already granted through a broader permission as allow with no stored policy', async () => {
    browserFake.granted.add('https://example.com/*');

    await expect(decide('https://example.com/page')).resolves.toBe('allow');
  });
});
