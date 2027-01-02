import {
  describe,
  expect,
  it,
} from 'vitest';

import { redactUrl } from './redactUrl';

describe('redactUrl', () => {
  it.each([
    ['https://a.test/cb?code=abc&state=ok', 'https://a.test/cb?code=REDACTED&state=ok'],
    ['/api?access_token=abc&page=2', '/api?access_token=REDACTED&page=2'],
    ['https://a.test/#id_token=abc', 'https://a.test/#id_token=REDACTED'],
    ['https://a.test/?X-Amz-Signature=abc', 'https://a.test/?X-Amz-Signature=REDACTED'],
    ['https://a.test/?api%5Fkey=abc', 'https://a.test/?api%5Fkey=REDACTED'],
    ['https://user:pass@a.test/x', 'https://REDACTED@a.test/x'],
    ['https://user:p@ss&word@a.test/x', 'https://REDACTED@a.test/x'],
    ['svn+ssh://user:pass@a.test/x', 'svn+ssh://REDACTED@a.test/x'],
    ['//user:pass@a.test/x', '//REDACTED@a.test/x'],
    ['/login?token=a?b=c?d&page=2', '/login?token=REDACTED&page=2'],
    ['/login?token=a%26b&page=2', '/login?token=REDACTED&page=2'],
    ['/login?token%25%73%=abc', '/login?token%25%73%=REDACTED'],
    ['/login?s%C3%A9id=abc', '/login?s%C3%A9id=REDACTED'],
  ])('hides the credential in %s', (url, expected) => {
    const redacted = redactUrl(url);
    expect(redacted).toBe(expected);
  });

  it.each([
    'auth',
    'code',
    'key',
    'otp',
    'pwd',
    'SAMLResponse',
    'sid',
    'sig',
  ])('hides a parameter named %s, but not one that only contains the name', (name) => {
    const redacted = redactUrl(`/api?${name}=abc&my${name}x=1`);
    expect(redacted).toBe(`/api?${name}=REDACTED&my${name}x=1`);
  });

  it.each([
    ['/go?to=https://u:p@b.test', '/go?to=https://REDACTED@b.test'],
    ['/go?to=//u:p@b.test&email=me@c.test', '/go?to=//REDACTED@b.test&email=me@c.test'],
    ['/go?a=https://u:p@b.test&b=https://u:p@c.test', '/go?a=https://REDACTED@b.test&b=https://REDACTED@c.test'],
    ['/go?to=https://b.test?token=x&page=2', '/go?to=https://b.test?token=REDACTED&page=2'],
  ])('hides the credential of the address inside %s', (url, expected) => {
    const redacted = redactUrl(url);
    expect(redacted).toBe(expected);
  });

  it.each([
    ['?to=https%3A%2F%2Fu%3Ap%40b.test&page=2', '?to=https%3A%2F%2FREDACTED%40b.test&page=2'],
    ['?to=https%3a%2f%2fu%3ap%40b.test%', '?to=https%3A%2F%2FREDACTED%40b.test%25'],
    ['?to=https://u%3Ap%40b.test', '?to=https%3A%2F%2FREDACTED%40b.test'],
    ['?to=https%3A%2F%2Fb.test%3Ftoken%3Dx', '?to=https%3A%2F%2Fb.test%3Ftoken%3DREDACTED'],
    ['?to=%2Fb%3Ftoken%3Dx%26page%3D2&n=%20', '?to=%2Fb%3Ftoken%3DREDACTED%26page%3D2&n=%20'],
    ['https://a.test/img/https%3A%2F%2Fu%3Ap%40b.test/w', 'https://a.test/img/https%3A%2F%2FREDACTED%40b.test/w'],
  ])('hides the credential of the encoded address inside %s', (url, expected) => {
    const redacted = redactUrl(url);
    expect(redacted).toBe(expected);
  });

  it('hides a credential beside half a character, which no address can encode', () => {
    const redacted = redactUrl('?to=%2Fb%3Ftoken%3Dx%26n%3D\uD800');
    expect(redacted).toBe('?to=%2Fb%3Ftoken%3DREDACTED%26n%3D%EF%BF%BD');
  });

  it('looks beneath three layers of encoding, and hides what is encoded deeper', () => {
    const twice = encodeURIComponent('https%3A%2F%2Fu%3Ap%40b.test');
    const thrice = encodeURIComponent(twice);
    const deeper = encodeURIComponent(thrice);
    const shown = redactUrl(`/go?to=${thrice}`);
    const hidden = redactUrl(`/go?to=${deeper}&page=2`);

    expect(shown).toBe('/go?to=https%25253A%25252F%25252FREDACTED%252540b.test');
    expect(hidden).toBe('/go?to=REDACTED&page=2');
  });

  it.each([
    'a',
    '?a=',
    '://',
    '//a',
    '%25',
    '25',
    '%',
    'https%3A%2F%2F',
    '?token=',
  ])('stays fast on a hostile address that repeats %s', (piece) => {
    const repeated = piece.repeat(100_000);
    const start = performance.now();
    redactUrl(`/go?to=%${repeated}`);

    expect(performance.now() - start).toBeLessThan(2000);
  });

  it.each([
    'https://a.test/?to=https://b.test&email=me@c.test',
    'https://a.test/?to=https%3A%2F%2Fb.test%3Fpage%3D2&q=a%20b',
    'https://a.test/lib//left@1.2.js',
    'https://a.test/?token',
    'https://a.test/?author=me&max_tokens=5&q=password',
    'https://a.test/@user/post',
    'https://a.test/?%E0%A4%A=1',
  ])('leaves %s as it is', (url) => {
    const redacted = redactUrl(url);
    expect(redacted).toBe(url);
  });
});
