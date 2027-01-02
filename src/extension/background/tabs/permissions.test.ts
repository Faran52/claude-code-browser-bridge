import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { CommandFailure } from '@lib/protocol';

import {
  type Controls,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import {
  assertAllowed,
  assertAllowedInteractive,
  assertCanCapture,
  decide,
  matchesPattern,
} from './permissions';

let browserFake: Controls;

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
  vi.useRealTimers();
});

const rejection = async <T>(run: Promise<T>): Promise<CommandFailure> => {
  try {
    await run;
  }
  catch (error) {
    if (error instanceof CommandFailure) {
      return error;
    }
  }

  throw new Error('expected a CommandFailure');
};

const isMatched = (pattern: string, address: string): boolean => {
  const url = new URL(address);
  return matchesPattern(pattern, url);
};

describe('matchesPattern', () => {
  it('treats a bare domain as the whole domain', () => {
    const isMatch = isMatched('example.com', 'https://example.com/');
    expect(isMatch).toBe(true);
    const exampleComMatchesPatternResult = isMatched('example.com', 'https://example.com/deep/path');
    expect(exampleComMatchesPatternResult).toBe(true);
    const nextIsMatch = isMatched('example.com', 'https://other.com/');
    expect(nextIsMatch).toBe(false);
  });

  it('ignores scheme, www and case on both sides', () => {
    const isMatch = isMatched('HTTPS://WWW.Example.com', 'http://example.com/x');
    expect(isMatch).toBe(true);
    const exampleComMatchesPatternResult = isMatched('example.com', 'https://www.EXAMPLE.com/X');
    expect(exampleComMatchesPatternResult).toBe(true);
  });

  it('honours a path prefix', () => {
    const isMatch = isMatched('github.com/myorg/*', 'https://github.com/myorg/repo');
    expect(isMatch).toBe(true);
    const githubComMyorgMatchesPatternResult = isMatched('github.com/myorg/*', 'https://github.com/other/repo');
    expect(githubComMyorgMatchesPatternResult).toBe(false);
  });

  it('expands * to any run of characters', () => {
    const isMatch = isMatched('*.internal.corp', 'https://wiki.internal.corp/page');
    expect(isMatch).toBe(true);
    const nextIsMatch = isMatched('example.com/a*z', 'https://example.com/abcz');
    expect(nextIsMatch).toBe(true);
    const laterIsMatch = isMatched('example.com/a*z', 'https://example.com/abcy');
    expect(laterIsMatch).toBe(false);
  });

  it('does not let a dot in the pattern act as a wildcard', () => {
    const isMatch = isMatched('example.com', 'https://examplexcom.evil.tld/');
    expect(isMatch).toBe(false);
  });

  it('blocks a path however the address spells its case', () => {
    const isMatch = isMatched('example.com/Admin/*', 'https://example.com/ADMIN/users');
    expect(isMatch).toBe(true);
  });

  it('ignores query and hash', () => {
    const isMatch = isMatched('example.com/page', 'https://example.com/page?q=1#frag');
    expect(isMatch).toBe(true);
  });

  it('matches nothing with an empty pattern', () => {
    const nextIsMatch = isMatched('   ', 'https://example.com/');
    expect(nextIsMatch).toBe(false);
    const isHostlessMatch = isMatched('   ', 'file:///etc/passwd');
    expect(isHostlessMatch).toBe(false);
  });

  it('ignores space around a pattern and the plain http scheme', () => {
    const isMatch = isMatched('  http://example.com  ', 'https://example.com/page');
    expect(isMatch).toBe(true);
  });

  it('strips a scheme or www only from the front', () => {
    const isSubdomainMatch = isMatched('docs.www.example.com', 'https://docs.www.example.com/');
    expect(isSubdomainMatch).toBe(true);
    const isParentMatch = isMatched('docs.example.com', 'https://docs.www.example.com/');
    expect(isParentMatch).toBe(false);
    const isLinkMatch = isMatched('example.com/go/https://other.com', 'https://example.com/go/https://other.com');
    expect(isLinkMatch).toBe(true);
  });

  it('matches a page whether or not its address ends in a slash', () => {
    const isMatch = isMatched('example.com/page', 'https://example.com/page/');
    expect(isMatch).toBe(true);
    const isRootMatch = isMatched('example.com/', 'https://example.com/');
    expect(isRootMatch).toBe(true);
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

  it('takes closing the window for a no, without waiting out the timeout', async () => {
    vi.useFakeTimers();
    browserFake.promptDecision = 'silent';
    const permission = assertAllowedInteractive(URL);

    await Promise.all([
      expect(permission).rejects.toThrow(/has not been approved/),
      (async () => {
        await vi.advanceTimersByTimeAsync(0);
        browserFake.closeWindow(99);
        browserFake.closeWindow(20);
      })(),
    ]);

    expect(browser.windows.remove).not.toHaveBeenCalled();
  });

  it('never prompts for an address it cannot drive', async () => {
    const permission = assertAllowedInteractive('not a url');
    await expect(permission).rejects.toThrow('not a site this extension can drive');
    expect(browser.windows.create).not.toHaveBeenCalled();
  });
});

describe('assertCanCapture', () => {
  it('asks once for the permission screenshots need, and leaves every site to be asked for', async () => {
    browserFake.promptDecision = 'allow';
    await assertCanCapture();
    await assertCanCapture();

    expect(browser.windows.create).toHaveBeenCalledTimes(1);
    const decision = decide('https://example.com/');
    await expect(decision).resolves.toBe('prompt');
  });

  it('says what still works when the user refuses', async () => {
    browserFake.promptDecision = 'decline';

    const error = await rejection(assertCanCapture());
    expect(error.code).toBe('PERMISSION_REQUIRED');

    expect(error.message).toBe(
      'Firefox only allows screenshots once the user turns them on, and they have not. '
      + 'read_page and get_page_text work without them.',
    );
  });

  it('asks in a popup window', async () => {
    browserFake.promptDecision = 'allow';
    await assertCanCapture();

    const [props] = vi.mocked(browser.windows.create).mock.lastCall ?? [];
    expect(props?.type).toBe('popup');
  });

  it('refuses when the user closes the window', async () => {
    browserFake.promptDecision = 'silent';
    const capture = rejection(assertCanCapture());

    await vi.waitFor(() => {
      expect(browser.windows.create).toHaveBeenCalled();
    });

    browserFake.closeWindow(20);
    const error = await capture;
    expect(error.code).toBe('PERMISSION_REQUIRED');
  });

  it('refuses when the window cannot open', async () => {
    vi.mocked(browser.windows.create).mockRejectedValueOnce(new Error('no window'));
    const error = await rejection(assertCanCapture());
    expect(error.code).toBe('PERMISSION_REQUIRED');
  });

  it('refuses when nobody answers in time', async () => {
    vi.useFakeTimers();
    browserFake.promptDecision = 'silent';
    const capture = rejection(assertCanCapture());
    await vi.advanceTimersByTimeAsync(30_000);
    const error = await capture;
    expect(error.code).toBe('PERMISSION_REQUIRED');
  });

  it('does not take a yes for one site as a yes to screenshots', async () => {
    vi.useFakeTimers();
    browserFake.promptDecision = 'silent';
    const capture = rejection(assertCanCapture());
    await vi.advanceTimersByTimeAsync(0);

    browserFake.promptDecision = 'allow';
    await assertAllowedInteractive('https://elsewhere.test/');
    await vi.advanceTimersByTimeAsync(30_000);

    const error = await capture;
    expect(error.code).toBe('PERMISSION_REQUIRED');
  });

  it('keeps waiting for the answer while other windows close', async () => {
    browserFake.promptDecision = 'silent';
    const capture = assertCanCapture();

    await vi.waitFor(() => {
      expect(browser.windows.create).toHaveBeenCalled();
    });

    browserFake.closeWindow(99);

    await browser.runtime.sendMessage({
      allowed: true,
      origin: '<all_urls>',
      type: 'permission-prompt-result',
    });

    await expect(capture).resolves.toBeUndefined();
  });

  it('stops listening and closes nothing once it has the answer', async () => {
    vi.useFakeTimers();
    browserFake.promptDecision = 'allow';
    await assertCanCapture();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(browser.windows.remove).not.toHaveBeenCalled();
    const attached = browserFake.promptListeners();
    expect(attached).toBe(0);
  });
});

describe('decide', () => {
  it('prompts for an origin nobody has ruled on', async () => {
    const decision = decide('https://example.com/x');
    await expect(decision).resolves.toBe('prompt');
  });

  it('takes a stored allow only while Firefox still grants the site', async () => {
    browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });

    const revoked = decide('https://example.com/a');
    await expect(revoked).resolves.toBe('prompt');

    browserFake.granted.add('https://example.com/*');
    const held = decide('https://example.com/a');
    await expect(held).resolves.toBe('allow');
  });

  it('does not take a permission Firefox holds for the user\'s own yes', async () => {
    browserFake.granted.add('<all_urls>');

    const decision = decide('https://example.com/a');
    await expect(decision).resolves.toBe('prompt');
  });

  it('allows any site once the user allowed all of them', async () => {
    browserFake.granted.add('<all_urls>');
    browserFake.local.set('originPolicy', { '<all_urls>': 'allow' });

    const decision = decide('https://example.com/a');
    await expect(decision).resolves.toBe('allow');
  });

  it('tells two ports of one host apart', async () => {
    browserFake.granted.add('http://localhost/*');
    browserFake.local.set('originPolicy', { 'http://localhost:3000': 'allow' });

    const approved = decide('http://localhost:3000/');
    await expect(approved).resolves.toBe('allow');
    const sibling = decide('http://localhost:8080/');
    await expect(sibling).resolves.toBe('prompt');
  });

  it('reads only the persisted policy, not a session-scoped one', async () => {
    browserFake.session.set('sessionAllow', ['https://example.com']);

    const decision = decide('https://example.com/x');
    await expect(decision).resolves.toBe('prompt');
  });

  it('lets the managed blocklist override a user allow', async () => {
    browserFake.local.set('originPolicy', { 'https://bank.test': 'allow' });
    browserFake.managed.set('blockedUrlPatterns', ['bank.test']);

    const decision = decide('https://bank.test/accounts');
    await expect(decision).resolves.toBe('managed-deny');
  });

  it('applies wildcard blocklist patterns', async () => {
    browserFake.managed.set('blockedUrlPatterns', ['*.internal.corp']);

    const decision = decide('https://wiki.internal.corp/page');
    await expect(decision).resolves.toBe('managed-deny');
    const nextDecision = decide('https://example.com/page');
    await expect(nextDecision).resolves.toBe('prompt');
  });

  it('denies a scheme an extension has no business driving', async () => {
    const decision = decide('about:config');
    await expect(decision).resolves.toBe('unsupported');
    const unparseable = decide('not a url');
    await expect(unparseable).resolves.toBe('unsupported');
    const fileEtcPasswdDecideResult = decide('file:///etc/passwd');
    await expect(fileEtcPasswdDecideResult).resolves.toBe('unsupported');
  });

  it('treats absent managed storage as an empty blocklist', async () => {
    const decision = decide('https://example.com/x');
    await expect(decision).resolves.toBe('prompt');
  });

  it('keeps blocking what the managed list names when another entry in it is not text', async () => {
    browserFake.managed.set('blockedUrlPatterns', [
      5,
      'bank.test',
      null,
    ]);

    const decision = decide('https://bank.test/accounts');
    await expect(decision).resolves.toBe('managed-deny');
  });

  it.each([
    ['text', 'bank.test'],
    ['an empty text', ''],
    ['an object', { 0: 'bank.test' }],
    ['a switch', false],
  ])('allows no site while the managed blocklist is %s and not a list', async (_, value) => {
    browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });
    browserFake.granted.add('https://example.com/*');
    browserFake.managed.set('blockedUrlPatterns', value);

    const decision = decide('https://example.com/x');
    await expect(decision).resolves.toBe('managed-unreadable');
  });

  it('blocks nothing when the policy names no blocklist', async () => {
    browserFake.managed.set('other', 'bank.test');

    const decision = decide('https://bank.test/accounts');
    await expect(decision).resolves.toBe('prompt');
  });

  it('still answers when the managed blocklist is not a list of patterns', async () => {
    browserFake.managed.set('blockedUrlPatterns', [5]);
    const numbers = decide('https://example.com/x');
    await expect(numbers).resolves.toBe('prompt');

    browserFake.managed.set('blockedUrlPatterns', ['bank.test', 5]);
    const mixed = decide('https://example.com/x');
    await expect(mixed).resolves.toBe('prompt');
  });

  it('treats a managed policy that sets no blocklist as an empty one', async () => {
    browserFake.managed.set('somethingElse', true);

    const decision = decide('https://example.com/x');
    await expect(decision).resolves.toBe('prompt');
  });
});

describe('assertAllowed', () => {
  it('refuses a tab that gives no address, even with every site allowed', async () => {
    browserFake.local.set('originPolicy', { '<all_urls>': 'allow' });
    browserFake.granted.add('<all_urls>');

    const error = await rejection(assertAllowed());
    expect(error.code).toBe('PERMISSION_REQUIRED');
    expect(error.message).toBe(' is not a site this extension can drive.');
  });

  it('passes when the origin is allowed and the host permission is held', async () => {
    browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });
    browserFake.granted.add('https://example.com/*');

    const assertAllowedResult = assertAllowed('https://example.com/x');
    await expect(assertAllowedResult).resolves.toBeUndefined();
  });

  it('names administrator policy when the managed list blocks it', async () => {
    browserFake.managed.set('blockedUrlPatterns', ['example.com']);

    const error = await rejection(assertAllowed('https://example.com/x'));
    expect(error.code).toBe('PERMISSION_REQUIRED');
    expect(error.message).toContain('administrator policy');
  });

  it('says what an administrator has to correct when the blocklist cannot be read', async () => {
    browserFake.managed.set('blockedUrlPatterns', 'bank.test');

    const error = await rejection(assertAllowed('https://example.com/x'));
    expect(error.code).toBe('PERMISSION_REQUIRED');

    expect(error.message).toBe(
      'No site can be used: the administrator policy blockedUrlPatterns is not a list, so it cannot be read. '
      + 'An administrator has to correct it.',
    );
  });

  it('asks the user to approve an origin nobody has ruled on', async () => {
    const error = await rejection(assertAllowed('https://example.com/x'));
    expect(error.code).toBe('PERMISSION_REQUIRED');
    expect(error.message).toContain('has not been approved');
  });

  it('rejects a non-http scheme', async () => {
    const error = await rejection(assertAllowed('about:config'));
    expect(error.code).toBe('PERMISSION_REQUIRED');
  });
});
