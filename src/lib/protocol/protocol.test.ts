import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  CONNECT_NOW,
  PAGE_BRIDGE,
  PERMISSION_PROMPT_RESULT,
} from './messages';
import {
  CommandFailure,
  fail,
  fieldOf,
  isCallBody,
  isCommand,
  isPart,
  isResult,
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

describe('fieldOf', () => {
  it('reads a field of an object and of nothing else', () => {
    const fromObject = fieldOf({ length: 2 }, 'length');
    expect(fromObject).toBe(2);
    const fromText = fieldOf('text', 'length');
    expect(fromText).toBeUndefined();
    const fromList = fieldOf([1], 'length');
    expect(fromList).toBeUndefined();
    const fromNull = fieldOf(null, 'length');
    expect(fromNull).toBeUndefined();
  });
});

describe('isCommand', () => {
  const command = {
    args: {},
    expiresAt: 1,
    id: 'c1',
    sessionId: 's1',
    tool: 'read_page',
  };

  it('takes a whole command', () => {
    const isWhole = isCommand(command);
    expect(isWhole).toBe(true);
  });

  it.each([
    'expiresAt',
    'id',
    'sessionId',
    'tool',
  ])('refuses a command without its %s', (field) => {
    const isWhole = isCommand({
      ...command,
      [field]: null,
    });
    expect(isWhole).toBe(false);
  });

  it('refuses anything that is not an object', () => {
    const fromNull = isCommand(null);
    expect(fromNull).toBe(false);

    const fromText = isCommand('command');
    expect(fromText).toBe(false);
  });
});

describe('isCallBody', () => {
  const body = {
    args: null,
    sessionId: 's1',
    tool: 'read_page',
  };

  it('takes a whole call, even one whose arguments are null', () => {
    const isWhole = isCallBody(body);
    expect(isWhole).toBe(true);
  });

  it.each([
    'args',
    'sessionId',
    'tool',
  ])('refuses a call without its %s', (field) => {
    const isWhole = isCallBody({
      ...body,
      [field]: undefined,
    });
    expect(isWhole).toBe(false);
  });

  it('refuses anything that is not an object', () => {
    const fromNull = isCallBody(null);
    expect(fromNull).toBe(false);
    const fromText = isCallBody('call');
    expect(fromText).toBe(false);
  });
});

describe('isResult', () => {
  const error = {
    code: 'TIMEOUT',
    message: 'too slow',
  };

  it('takes a success, and a failure that says what went wrong', () => {
    const isSuccess = isResult({
      id: 'c1',
      ok: true,
    });
    expect(isSuccess).toBe(true);

    const isFailure = isResult({
      error,
      id: 'c1',
      ok: false,
    });
    expect(isFailure).toBe(true);
  });

  it.each([
    ['nothing at all', null],
    ['text', 'result'],
    ['a result with no id', { ok: true }],
    ['a result that does not say whether it worked', {
      error,
      id: 'c1',
      ok: 'yes',
    }],
    ['a failure with no error', {
      id: 'c1',
      ok: false,
    }],
    ['a failure whose error is null', {
      error: null,
      id: 'c1',
      ok: false,
    }],
    ['a failure whose error is text', {
      error: 'too slow',
      id: 'c1',
      ok: false,
    }],
    ['a failure with no code', {
      error: { message: 'too slow' },
      id: 'c1',
      ok: false,
    }],
    ['a failure with no message', {
      error: { code: 'TIMEOUT' },
      id: 'c1',
      ok: false,
    }],
  ])('refuses %s', (_, value) => {
    const isWhole = isResult(value);
    expect(isWhole).toBe(false);
  });
});

describe('CommandFailure', () => {
  it('says what it is wherever it is printed', () => {
    const failure = new CommandFailure('TAB_GONE', 'The tab was closed.');
    const printed = String(failure);
    expect(printed).toBe('CommandFailure: The tab was closed.');
  });
});

describe('message names', () => {
  it.each([
    CONNECT_NOW,
    PAGE_BRIDGE,
    PERMISSION_PROMPT_RESULT,
  ])('mark %s as ours, because anything else on the page can post one too', (name) => {
    expect(name).toMatch(/^claude-code-browser-bridge\/./);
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
