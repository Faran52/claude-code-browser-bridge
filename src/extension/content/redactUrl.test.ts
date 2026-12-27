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
  ])('hides the credential in %s', (url, expected) => {
    const redacted = redactUrl(url);
    expect(redacted).toBe(expected);
  });

  it.each([
    'https://a.test/?author=me&max_tokens=5&q=password',
    'https://a.test/@user/post',
    'https://a.test/?%E0%A4%A=1',
  ])('leaves %s as it is', (url) => {
    const redacted = redactUrl(url);
    expect(redacted).toBe(url);
  });
});
