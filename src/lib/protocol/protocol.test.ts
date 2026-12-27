import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  fail,
  isCommand,
  isPart,
  ok,
} from './protocol';

describe('ok and fail', () => {
  it('carry the id they were given', () => {
    const okResult = ok('c1', 'data');

    expect(okResult).toEqual({
      data: 'data',
      id: 'c1',
      ok: true,
    });

    const failResult = fail('c2', 'TIMEOUT', 'too slow');

    expect(failResult)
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

describe('isCommand', () => {
  it('refuses anything that is not an object', () => {
    const fromNull = isCommand(null);
    expect(fromNull).toBe(false);

    const fromText = isCommand('command');
    expect(fromText).toBe(false);
  });
});

describe('isPart', () => {
  it('recognises the two kinds of content a tool can return', () => {
    const isPartResult = isPart({
      kind: 'text',
      text: 'hello',
    });
    expect(isPartResult).toBe(true);

    const nextIsPartResult = isPart({
      base64: 'AAAA',
      kind: 'image',
      mimeType: 'image/png',
    });
    expect(nextIsPartResult).toBe(true);
  });

  it('rejects anything else, so a plain object is never mistaken for content', () => {
    const isPartResult = isPart({ kind: 'video' });
    expect(isPartResult).toBe(false);
    const nextIsPartResult = isPart({ output: 'Clicked' });
    expect(nextIsPartResult).toBe(false);
    const laterIsPartResult = isPart(null);
    expect(laterIsPartResult).toBe(false);
    const aStringIsPart = isPart('a string');
    expect(aStringIsPart).toBe(false);
    const lastIsPartResult = isPart(42);
    expect(lastIsPartResult).toBe(false);
  });
});
