import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import {
  type Controls,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import {
  clearAllOriginPolicy,
  clearOriginPolicy,
  originOf,
  readOriginPolicy,
  setOriginPolicy,
} from './originPolicy';

let browserFake: Controls;

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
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

describe('readOriginPolicy', () => {
  it('is empty before anything has been decided', async () => {
    const policy = readOriginPolicy();
    await expect(policy).resolves.toEqual({});
  });

  it('returns what was stored', async () => {
    browserFake.local.set('originPolicy', { 'https://a.test': 'allow' });

    const policy = readOriginPolicy();
    await expect(policy).resolves.toEqual({ 'https://a.test': 'allow' });
  });
});

describe('setOriginPolicy', () => {
  it('records a decision without disturbing the others', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    await setOriginPolicy('https://b.test', 'deny');

    const policy = readOriginPolicy();

    await expect(policy).resolves.toEqual({
      'https://a.test': 'allow',
      'https://b.test': 'deny',
    });
  });

  it('overwrites an earlier decision for the same origin', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    await setOriginPolicy('https://a.test', 'deny');

    const policy = readOriginPolicy();
    await expect(policy).resolves.toEqual({ 'https://a.test': 'deny' });
  });
});

describe('clearOriginPolicy', () => {
  it('forgets the decision and hands the host permission back', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    browserFake.granted.add('https://a.test/*');

    await clearOriginPolicy('https://a.test');

    const policy = readOriginPolicy();
    await expect(policy).resolves.toEqual({});
    const isPresent = browserFake.granted.has('https://a.test/*');
    expect(isPresent).toBe(false);
  });

  it('leaves every other origin alone', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    await setOriginPolicy('https://b.test', 'deny');

    await clearOriginPolicy('https://a.test');

    const policy = readOriginPolicy();
    await expect(policy).resolves.toEqual({ 'https://b.test': 'deny' });
  });

  it('is safe for an origin that was never recorded', async () => {
    const clearOriginPolicyResult = clearOriginPolicy('https://never.test');
    await expect(clearOriginPolicyResult).resolves.toBeUndefined();
    const policy = readOriginPolicy();
    await expect(policy).resolves.toEqual({});
  });
});

describe('clearAllOriginPolicy', () => {
  it('forgets every decision and hands back every host permission', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    await setOriginPolicy('https://b.test', 'deny');
    browserFake.granted.add('https://a.test/*');
    browserFake.granted.add('https://b.test/*');

    await clearAllOriginPolicy();

    const policy = readOriginPolicy();
    await expect(policy).resolves.toEqual({});
    const isPresent = browserFake.granted.has('https://a.test/*');
    expect(isPresent).toBe(false);
    const httpsBTestHasResult = browserFake.granted.has('https://b.test/*');
    expect(httpsBTestHasResult).toBe(false);
  });

  it('is safe when nothing was ever decided', async () => {
    const clearAllOriginPolicyResult = clearAllOriginPolicy();
    await expect(clearAllOriginPolicyResult).resolves.toBeUndefined();
    const policy = readOriginPolicy();
    await expect(policy).resolves.toEqual({});
  });
});
