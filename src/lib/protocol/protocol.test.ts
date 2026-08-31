import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  fail,
  isPart,
  ok,
} from './protocol';

describe('ok and fail', () => {
  it('carry the id they were given', () => {
    expect(ok('c1', 'data')).toEqual({
      data: 'data',
      id: 'c1',
      ok: true,
    });
    expect(fail('c2', 'TIMEOUT', 'too slow'))
      .toEqual({
        error: {
          code: 'TIMEOUT',
          message: 'too slow',
        },
        id: 'c2',
        ok: false,
      });
  });
});

describe('isPart', () => {
  it('recognises the two kinds of content a tool can return', () => {
    expect(isPart({
      kind: 'text',
      text: 'hello',
    })).toBe(true);
    expect(isPart({
      base64: 'AAAA',
      kind: 'image',
      mimeType: 'image/png',
    })).toBe(true);
  });

  it('rejects anything else, so a plain object is never mistaken for content', () => {
    expect(isPart({ kind: 'video' })).toBe(false);
    expect(isPart({ output: 'Clicked' })).toBe(false);
    expect(isPart(null)).toBe(false);
    expect(isPart('a string')).toBe(false);
    expect(isPart(42)).toBe(false);
  });
});
