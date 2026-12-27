import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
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
  decide,
  setOriginPolicy,
} from './permissions';

let browserFake: Controls;

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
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

describe('assertAllowedInteractive', () => {
  it('refuses an address with no origin without asking for access', async () => {
    const attempt = assertAllowedInteractive('not a url');
    const failure = await rejection(attempt);

    expect(failure).toBeInstanceOf(CommandFailure);
  });
});

describe('decide', () => {
  it('prompts for an origin nobody has ruled on', async () => {
    const decision = decide('https://example.com/x');
    await expect(decision).resolves.toBe('prompt');
  });

  it('honours a stored allow and a stored deny', async () => {
    browserFake.local.set('originPolicy', {
      'https://no.test': 'deny',
      'https://yes.test': 'allow',
    });

    const decision = decide('https://yes.test/a');
    await expect(decision).resolves.toBe('allow');
    const nextDecision = decide('https://no.test/a');
    await expect(nextDecision).resolves.toBe('deny');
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
    await expect(decision).resolves.toBe('deny');
    const fileEtcPasswdDecideResult = decide('file:///etc/passwd');
    await expect(fileEtcPasswdDecideResult).resolves.toBe('deny');
  });

  it('treats absent managed storage as an empty blocklist', async () => {
    const decision = decide('https://example.com/x');
    await expect(decision).resolves.toBe('prompt');
  });

  it('treats a managed policy that sets no blocklist as an empty one', async () => {
    browserFake.managed.set('somethingElse', true);

    const decision = decide('https://example.com/x');
    await expect(decision).resolves.toBe('prompt');
  });
});

describe('assertAllowed', () => {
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

  it('reports a user deny distinctly from a prompt', async () => {
    browserFake.local.set('originPolicy', { 'https://example.com': 'deny' });

    const error = await rejection(assertAllowed('https://example.com/x'));
    expect(error.message).toContain('was denied');
  });

  it('asks the user to approve an origin nobody has ruled on', async () => {
    const error = await rejection(assertAllowed('https://example.com/x'));
    expect(error.message).toContain('has not been approved');
  });

  it('rejects a non-http scheme', async () => {
    const error = await rejection(assertAllowed('about:config'));
    expect(error.code).toBe('PERMISSION_REQUIRED');
  });

  it('catches a host permission revoked after the policy was stored', async () => {
    browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });

    const error = await rejection(assertAllowed('https://example.com/x'));
    expect(error.message).toContain('not currently granted');
  });
});

describe('setOriginPolicy', () => {
  it('records a decision', async () => {
    await setOriginPolicy('https://example.com', 'allow');

    const found = browserFake.local.get('originPolicy');
    expect(found).toEqual({ 'https://example.com': 'allow' });
  });

  it('keeps decisions already recorded for other origins', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    await setOriginPolicy('https://b.test', 'deny');

    const found = browserFake.local.get('originPolicy');

    expect(found).toEqual({
      'https://a.test': 'allow',
      'https://b.test': 'deny',
    });
  });

  it('overwrites an earlier decision for the same origin', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    await setOriginPolicy('https://a.test', 'deny');

    const found = browserFake.local.get('originPolicy');
    expect(found).toEqual({ 'https://a.test': 'deny' });
  });
});
