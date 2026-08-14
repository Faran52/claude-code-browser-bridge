import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { installBrowserFake, uninstallBrowserFake } from '../../../__mocks__/browserFake';

import {
  assertAllowed,
  decide,
  setOriginPolicy,
} from './permissions';

import type { CommandFailure } from '@shared/protocol';
import type { Controls } from '../../../__mocks__/browserFake';

let browserFake: Controls;

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
});

const rejection = async (run: Promise<unknown>): Promise<CommandFailure> => {
  try {
    await run;
  }
  catch (error) {
    return error as CommandFailure;
  }
  throw new Error('expected a CommandFailure');
};

describe('decide', () => {
  it('prompts for an origin nobody has ruled on', async () => {
    await expect(decide('https://example.com/x')).resolves.toBe('prompt');
  });

  it('honours a stored allow and a stored deny', async () => {
    browserFake.local.set('originPolicy', {
      'https://no.test': 'deny',
      'https://yes.test': 'allow',
    });

    await expect(decide('https://yes.test/a')).resolves.toBe('allow');
    await expect(decide('https://no.test/a')).resolves.toBe('deny');
  });

  it('reads only the persisted policy, not a session-scoped one', async () => {
    // The session allow-list was dropped: an approval that vanishes on restart made the gate's
    // answer depend on how long the browser had been open. Only `originPolicy` decides now.
    browserFake.session.set('sessionAllow', ['https://example.com']);

    await expect(decide('https://example.com/x')).resolves.toBe('prompt');
  });

  it('lets the managed blocklist override a user allow', async () => {
    browserFake.local.set('originPolicy', { 'https://bank.test': 'allow' });
    browserFake.managed.set('blockedUrlPatterns', ['bank.test']);

    await expect(decide('https://bank.test/accounts')).resolves.toBe('managed-deny');
  });

  it('applies wildcard blocklist patterns', async () => {
    browserFake.managed.set('blockedUrlPatterns', ['*.internal.corp']);

    await expect(decide('https://wiki.internal.corp/page')).resolves.toBe('managed-deny');
    await expect(decide('https://example.com/page')).resolves.toBe('prompt');
  });

  it('denies a scheme an extension has no business driving', async () => {
    await expect(decide('about:config')).resolves.toBe('deny');
    await expect(decide('file:///etc/passwd')).resolves.toBe('deny');
  });

  it('treats absent managed storage as an empty blocklist', async () => {
    // Firefox throws when no policy is configured rather than returning {}.
    await expect(decide('https://example.com/x')).resolves.toBe('prompt');
  });

  it('treats a managed policy that sets no blocklist as an empty one', async () => {
    // An administrator can configure other keys without blocking anything.
    browserFake.managed.set('somethingElse', true);

    await expect(decide('https://example.com/x')).resolves.toBe('prompt');
  });
});

describe('assertAllowed', () => {
  it('passes when the origin is allowed and the host permission is held', async () => {
    browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });
    browserFake.granted.add('https://example.com/*');

    await expect(assertAllowed('https://example.com/x')).resolves.toBeUndefined();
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
    // Policy says yes, browser says no. The browser wins.

    const error = await rejection(assertAllowed('https://example.com/x'));
    expect(error.message).toContain('not currently granted');
  });
});

describe('setOriginPolicy', () => {
  it('records a decision', async () => {
    await setOriginPolicy('https://example.com', 'allow');

    expect(browserFake.local.get('originPolicy')).toEqual({ 'https://example.com': 'allow' });
  });

  it('keeps decisions already recorded for other origins', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    await setOriginPolicy('https://b.test', 'deny');

    expect(browserFake.local.get('originPolicy')).toEqual({
      'https://a.test': 'allow',
      'https://b.test': 'deny',
    });
  });

  it('overwrites an earlier decision for the same origin', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    await setOriginPolicy('https://a.test', 'deny');

    expect(browserFake.local.get('originPolicy')).toEqual({ 'https://a.test': 'deny' });
  });
});
