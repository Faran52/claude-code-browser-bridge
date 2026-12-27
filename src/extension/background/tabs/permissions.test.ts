import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  type Controls,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import {
  assertAllowedInteractive,
  decide,
  matchesPattern,
  originOf,
} from './permissions';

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
    const isMatch = matchesPattern('example.com', 'https://example.com/');
    expect(isMatch).toBe(true);
    const exampleComMatchesPatternResult = matchesPattern('example.com', 'https://example.com/deep/path');
    expect(exampleComMatchesPatternResult).toBe(true);
    const nextIsMatch = matchesPattern('example.com', 'https://other.com/');
    expect(nextIsMatch).toBe(false);
  });

  it('ignores scheme, www and case on both sides', () => {
    const isMatch = matchesPattern('HTTPS://WWW.Example.com', 'http://example.com/x');
    expect(isMatch).toBe(true);
    const exampleComMatchesPatternResult = matchesPattern('example.com', 'https://www.EXAMPLE.com/X');
    expect(exampleComMatchesPatternResult).toBe(true);
  });

  it('honours a path prefix', () => {
    const isMatch = matchesPattern('github.com/myorg/*', 'https://github.com/myorg/repo');
    expect(isMatch).toBe(true);
    const githubComMyorgMatchesPatternResult = matchesPattern('github.com/myorg/*', 'https://github.com/other/repo');
    expect(githubComMyorgMatchesPatternResult).toBe(false);
  });

  it('expands * to any run of characters', () => {
    const isMatch = matchesPattern('*.internal.corp', 'https://wiki.internal.corp/page');
    expect(isMatch).toBe(true);
    const nextIsMatch = matchesPattern('example.com/a*z', 'https://example.com/abcz');
    expect(nextIsMatch).toBe(true);
    const laterIsMatch = matchesPattern('example.com/a*z', 'https://example.com/abcy');
    expect(laterIsMatch).toBe(false);
  });

  it('does not let a dot in the pattern act as a wildcard', () => {
    const isMatch = matchesPattern('example.com', 'https://examplexcom.evil.tld/');
    expect(isMatch).toBe(false);
  });

  it('ignores query and hash', () => {
    const isMatch = matchesPattern('example.com/page', 'https://example.com/page?q=1#frag');
    expect(isMatch).toBe(true);
  });

  it('rejects an unparseable url or an empty pattern', () => {
    const isMatch = matchesPattern('example.com', 'not a url');
    expect(isMatch).toBe(false);
    const nextIsMatch = matchesPattern('   ', 'https://example.com/');
    expect(nextIsMatch).toBe(false);
  });
});

describe('originOf', () => {
  it('keeps http and https only', () => {
    const origin = originOf('https://example.com/a/b?c=1');
    expect(origin).toBe('https://example.com');
    const httpLocalhostXOrigin = originOf('http://localhost:3000/x');
    expect(httpLocalhostXOrigin).toBe('http://localhost:3000');
  });

  it('refuses schemes an extension has no business driving', () => {
    const aboutConfigOrigin = originOf('about:config');
    expect(aboutConfigOrigin).toBeNull();
    const fileEtcPasswdOrigin = originOf('file:///etc/passwd');
    expect(fileEtcPasswdOrigin).toBeNull();
    const javascriptAlertOrigin = originOf('javascript:alert(1)');
    expect(javascriptAlertOrigin).toBeNull();
    const nonsenseOrigin = originOf('nonsense');
    expect(nonsenseOrigin).toBeNull();
  });
});

describe('assertAllowedInteractive', () => {
  const URL = 'https://example.com/page';

  it('succeeds once the popup answers allow', async () => {
    browserFake.promptDecision = 'allow';

    const permission = assertAllowedInteractive(URL);
    await expect(permission).resolves.toBeUndefined();
  });

  it('throws the standard message once the popup declines', async () => {
    browserFake.promptDecision = 'decline';

    const permission = assertAllowedInteractive(URL);
    await expect(permission).rejects.toThrow(/has not been approved/);
  });

  it('reuses one popup for two calls racing on the same origin', async () => {
    browserFake.promptDecision = 'allow';

    await Promise.all([assertAllowedInteractive(URL), assertAllowedInteractive(URL)]);

    expect(browser.windows.create).toHaveBeenCalledTimes(1);
  });

  it('denies after the popup never answers and closes the orphaned window', async () => {
    vi.useFakeTimers();
    browserFake.promptDecision = 'silent';

    const permission = assertAllowedInteractive(URL);

    await Promise.all([
      expect(permission).rejects.toThrow(/has not been approved/),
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

    const permission = assertAllowedInteractive(URL);

    await Promise.all([
      expect(permission).rejects.toThrow(/has not been approved/),
      vi.advanceTimersByTimeAsync(30_000),
    ]);

    expect(browser.windows.remove).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('tolerates the window already being closed by the time the timeout fires', async () => {
    vi.useFakeTimers();
    browserFake.promptDecision = 'silent';
    vi.mocked(browser.windows.remove).mockRejectedValueOnce(new Error('no such window'));

    const permission = assertAllowedInteractive(URL);

    await Promise.all([
      expect(permission).rejects.toThrow(/has not been approved/),
      vi.advanceTimersByTimeAsync(30_000),
    ]);

    vi.useRealTimers();
  });

  it('denies when the popup window itself fails to open', async () => {
    vi.mocked(browser.windows.create).mockRejectedValueOnce(new Error('no such window'));

    const permission = assertAllowedInteractive(URL);
    await expect(permission).rejects.toThrow(/has not been approved/);
  });

  it('ignores an answer meant for a different origin', async () => {
    vi.useFakeTimers();
    browserFake.promptDecision = 'silent';
    const mine = assertAllowedInteractive(URL);
    await vi.advanceTimersByTimeAsync(0);

    browserFake.promptDecision = 'allow';
    const permission = assertAllowedInteractive('https://elsewhere.test/');
    await expect(permission).resolves.toBeUndefined();

    await Promise.all([
      expect(mine).rejects.toThrow(/has not been approved/),
      vi.advanceTimersByTimeAsync(30_000),
    ]);

    vi.useRealTimers();
  });

  it('never prompts for an origin already decided, even a denied one', async () => {
    browserFake.local.set('originPolicy', { 'https://example.com': 'deny' });

    const permission = assertAllowedInteractive(URL);
    await expect(permission).rejects.toThrow(/was denied/);
    expect(browser.windows.create).not.toHaveBeenCalled();
  });

  it('never prompts for an origin already covered by a broader grant such as Allow all sites', async () => {
    browserFake.granted.add('https://example.com/*');

    const permission = assertAllowedInteractive(URL);
    await expect(permission).resolves.toBeUndefined();
    expect(browser.windows.create).not.toHaveBeenCalled();
  });
});

describe('decide', () => {
  it('treats an origin already granted through a broader permission as allow with no stored policy', async () => {
    browserFake.granted.add('https://example.com/*');

    const decision = decide('https://example.com/page');
    await expect(decision).resolves.toBe('allow');
  });
});
