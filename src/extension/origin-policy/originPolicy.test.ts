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
  ALL_SITES,
  allowOrigin,
  clearAllOriginPolicy,
  clearOriginPolicy,
  hostPattern,
  originOf,
  readBlocklist,
  readOriginPolicy,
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

  it.each([
    5,
    true,
    '',
    null,
    ['https://a.test'],
    { 'https://a.test': 'deny' },
    {
      'https://a.test': 'allow',
      'https://b.test': 'deny',
    },
  ])('allows nothing when what was stored is %j', async (stored) => {
    browserFake.local.set('originPolicy', stored);

    const policy = readOriginPolicy();
    await expect(policy).resolves.toEqual({});
  });
});

describe('readBlocklist', () => {
  it('blocks nothing when no administrator has set anything', async () => {
    const unmanaged = readBlocklist();
    await expect(unmanaged).resolves.toEqual([]);

    browserFake.managed.set('another', true);
    const unset = readBlocklist();
    await expect(unset).resolves.toEqual([]);
  });

  it('keeps the patterns of the list, and drops what is not text', async () => {
    browserFake.managed.set('blockedUrlPatterns', [
      '*://a.test/*',
      5,
      null,
    ]);

    const blocklist = readBlocklist();
    await expect(blocklist).resolves.toEqual(['*://a.test/*']);
  });

  it.each([
    '*://a.test/*',
    { pattern: '*://a.test/*' },
    5,
    false,
  ])('says the setting is broken when it is %j and not a list', async (setting) => {
    browserFake.managed.set('blockedUrlPatterns', setting);

    const blocklist = readBlocklist();
    await expect(blocklist).resolves.toBeNull();
  });
});

describe('allowOrigin', () => {
  it('records a site without disturbing the others', async () => {
    await allowOrigin('https://a.test');
    await allowOrigin('https://b.test');

    const policy = readOriginPolicy();

    await expect(policy).resolves.toEqual({
      'https://a.test': 'allow',
      'https://b.test': 'allow',
    });
  });
});

describe('hostPattern', () => {
  it('leaves out the port, which a host permission cannot name', () => {
    const local = hostPattern('http://localhost:3000');
    expect(local).toBe('http://localhost/*');
    const every = hostPattern(ALL_SITES);
    expect(every).toBe(ALL_SITES);
  });
});

describe('clearOriginPolicy', () => {
  it('forgets the decision and hands the host permission back', async () => {
    await allowOrigin('https://a.test');
    browserFake.granted.add('https://a.test/*');

    await clearOriginPolicy('https://a.test');

    const policy = readOriginPolicy();
    await expect(policy).resolves.toEqual({});
    const isPresent = browserFake.granted.has('https://a.test/*');
    expect(isPresent).toBe(false);
  });

  it('leaves every other origin alone', async () => {
    await allowOrigin('https://a.test');
    await allowOrigin('https://b.test');
    browserFake.granted.add('https://a.test/*');
    browserFake.granted.add('https://b.test/*');

    await clearOriginPolicy('https://a.test');

    const granted = [...browserFake.granted];
    expect(granted).toEqual(['https://b.test/*']);

    const policy = readOriginPolicy();
    await expect(policy).resolves.toEqual({ 'https://b.test': 'allow' });
  });

  it('keeps the host permission while another port of the same host still needs it', async () => {
    await allowOrigin('http://localhost:3000');
    await allowOrigin('http://localhost:8080');
    browserFake.granted.add('http://localhost/*');

    await clearOriginPolicy('http://localhost:3000');
    const isKept = browserFake.granted.has('http://localhost/*');
    expect(isKept).toBe(true);

    await clearOriginPolicy('http://localhost:8080');
    const isStillKept = browserFake.granted.has('http://localhost/*');
    expect(isStillKept).toBe(false);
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
    await allowOrigin('https://a.test');
    await allowOrigin('https://b.test');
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
