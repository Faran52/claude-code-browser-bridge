import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { installBrowserFake, uninstallBrowserFake } from '@mocks/index';

import {
  clearAllOriginPolicy,
  clearOriginPolicy,
  originOf,
  readOriginPolicy,
  setOriginPolicy,
} from './originPolicy';

import type { Controls } from '@mocks/index';

let browserFake: Controls;

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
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

describe('readOriginPolicy', () => {
  it('is empty before anything has been decided', async () => {
    await expect(readOriginPolicy()).resolves.toEqual({});
  });

  it('returns what was stored', async () => {
    browserFake.local.set('originPolicy', { 'https://a.test': 'allow' });

    await expect(readOriginPolicy()).resolves.toEqual({ 'https://a.test': 'allow' });
  });
});

describe('setOriginPolicy', () => {
  it('records a decision without disturbing the others', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    await setOriginPolicy('https://b.test', 'deny');

    await expect(readOriginPolicy()).resolves.toEqual({
      'https://a.test': 'allow',
      'https://b.test': 'deny',
    });
  });

  it('overwrites an earlier decision for the same origin', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    await setOriginPolicy('https://a.test', 'deny');

    await expect(readOriginPolicy()).resolves.toEqual({ 'https://a.test': 'deny' });
  });
});

describe('clearOriginPolicy', () => {
  it('forgets the decision and hands the host permission back', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    browserFake.granted.add('https://a.test/*');

    await clearOriginPolicy('https://a.test');

    await expect(readOriginPolicy()).resolves.toEqual({});
    expect(browserFake.granted.has('https://a.test/*')).toBe(false);
  });

  it('leaves every other origin alone', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    await setOriginPolicy('https://b.test', 'deny');

    await clearOriginPolicy('https://a.test');

    await expect(readOriginPolicy()).resolves.toEqual({ 'https://b.test': 'deny' });
  });

  it('is safe for an origin that was never recorded', async () => {
    await expect(clearOriginPolicy('https://never.test')).resolves.toBeUndefined();
    await expect(readOriginPolicy()).resolves.toEqual({});
  });
});

describe('clearAllOriginPolicy', () => {
  it('forgets every decision and hands back every host permission', async () => {
    await setOriginPolicy('https://a.test', 'allow');
    await setOriginPolicy('https://b.test', 'deny');
    browserFake.granted.add('https://a.test/*');
    browserFake.granted.add('https://b.test/*');

    await clearAllOriginPolicy();

    await expect(readOriginPolicy()).resolves.toEqual({});
    expect(browserFake.granted.has('https://a.test/*')).toBe(false);
    expect(browserFake.granted.has('https://b.test/*')).toBe(false);
  });

  it('is safe when nothing was ever decided', async () => {
    await expect(clearAllOriginPolicy()).resolves.toBeUndefined();
    await expect(readOriginPolicy()).resolves.toEqual({});
  });
});
