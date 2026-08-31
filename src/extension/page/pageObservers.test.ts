import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { PAGE_BRIDGE } from '@lib/protocol';

import { installPageObservers } from './pageObservers';

import type { JsonValue, PageMessage } from '@lib/protocol';
import type { Loggable } from './pageObservers';

const posted: PageMessage[] = [];

const isPageMessage = (value: unknown): value is PageMessage => {
  return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'type') === 'string';
};

const record = (message: JsonValue): void => {
  if (isPageMessage(message)) {
    posted.push(message);
  }
};

const passedThrough: string[] = [];

const LEVELS = ['debug', 'error', 'info', 'log', 'warn'] as const;

const noContent = (input: RequestInfo | URL): Promise<Response> => {
  return Promise.resolve(new Response(null, {
    status: 204,
    statusText: new Request(input).url,
  }));
};

let respond: (input: RequestInfo | URL) => Promise<Response> = noContent;

const kinds = (): string[] => {
  return posted.map((message) => {
    return message.kind;
  });
};

const entries = (): JsonValue[] => {
  return posted.flatMap((message) => {
    return 'entry' in message ? [message.entry] : [];
  });
};

const onInstall: PageMessage[] = [];

beforeAll(() => {
  for (const level of LEVELS) {
    globalThis.console[level] = (...args: Loggable[]): void => {
      passedThrough.push(`${level}:${typeof args[0] === 'string' ? args[0] : JSON.stringify(args[0])}`);
    };
  }
  window.fetch = (input: RequestInfo | URL): Promise<Response> => {
    return respond(input);
  };
  XMLHttpRequest.prototype.open = (): void => {
    return undefined;
  };
  XMLHttpRequest.prototype.send = (): void => {
    return undefined;
  };
  window.postMessage = record;

  installPageObservers();
  onInstall.push(...posted);
});

beforeEach(() => {
  posted.length = 0;
  passedThrough.length = 0;
  respond = noContent;
});

describe('the bridge itself', () => {
  it('announces itself, tagged, once the page globals are wrapped', () => {
    expect(onInstall).toEqual([{
      kind: 'ready',
      type: PAGE_BRIDGE,
    }]);
  });
});

describe('console capture', () => {
  it('posts every level and still calls through to the console underneath', () => {
    for (const level of LEVELS) {
      globalThis.console[level](`marker-${level}`);
    }

    expect(entries()).toMatchObject(LEVELS.map((level) => {
      return {
        at: expect.any(Number) as number,
        level,
        text: `marker-${level}`,
      };
    }));
    expect(passedThrough).toContain('warn:marker-warn');
  });

  it('joins several arguments, serialising the ones that are not strings', () => {
    globalThis.console.log('joined-args', { a: 1 }, 42, null);

    expect(entries()).toMatchObject([{ text: 'joined-args {"a":1} 42 null' }]);
  });

  it('names a circular value rather than describing it as an object', () => {
    const circular: Record<string, object> = {};
    circular.self = circular;

    globalThis.console.log('unserialisable', circular);

    expect(entries()).toMatchObject([{ text: 'unserialisable [circular]' }]);
  });

  it('reports the error itself, which JSON would flatten to an empty object', () => {
    globalThis.console.error(new TypeError('cannot read x of undefined'));

    expect(entries()).toMatchObject([{ text: 'TypeError: cannot read x of undefined' }]);
  });

  it('spells out the values JSON drops entirely, rather than logging a blank line', () => {
    globalThis.console.log('dropped', undefined, 9n, Symbol('tag'));

    expect(entries()).toMatchObject([{ text: 'dropped undefined 9 Symbol(tag)' }]);
  });
});

describe('fetch capture', () => {
  it('reads the method off a Request rather than off an absent init', async () => {
    await window.fetch(new Request('https://example.test/api/orders', { method: 'POST' }));

    expect(kinds()).toEqual(['request-start', 'request-end']);
    expect(entries()).toMatchObject([
      {
        durationMs: expect.any(Number) as number,
        method: 'POST',
        status: 204,
        url: 'https://example.test/api/orders',
      },
    ]);
  });

  it('resolves a URL object, which has no .url to read', async () => {
    await window.fetch(new URL('https://example.test/api/from-url'));

    expect(entries()).toMatchObject([{
      method: 'GET',
      url: 'https://example.test/api/from-url',
    }]);
  });

  it('takes the method from init when the caller passes one', async () => {
    await window.fetch('https://example.test/api/init-method', { method: 'DELETE' });

    expect(entries()).toMatchObject([{ method: 'DELETE' }]);
  });

  it('ends a failed request without an entry, and rethrows', async () => {
    respond = () => {
      return Promise.reject(new Error('offline'));
    };

    await expect(window.fetch('https://example.test/api/broken')).rejects.toThrow('offline');

    expect(kinds()).toEqual(['request-start', 'request-end']);
    expect(entries()).toEqual([null]);
  });
});

describe('XMLHttpRequest capture', () => {
  it('reports method, status and url from open through loadend', () => {
    const request = new XMLHttpRequest();

    request.open('PUT', 'https://example.test/api/xhr');
    request.send();
    request.dispatchEvent(new Event('loadend'));

    expect(kinds()).toEqual(['request-start', 'request-end']);
    expect(entries()).toMatchObject([
      {
        method: 'PUT',
        status: 0,
        url: 'https://example.test/api/xhr',
      },
    ]);
  });

  it('stringifies a URL object and passes the extra open() arguments through', () => {
    const request = new XMLHttpRequest();

    request.open('GET', new URL('https://example.test/api/url-object'), true);
    request.send();
    request.dispatchEvent(new Event('loadend'));

    expect(entries()).toMatchObject([{ url: 'https://example.test/api/url-object' }]);
  });

  it('counts nothing for a request that is opened and never sent', () => {
    const request = new XMLHttpRequest();

    request.open('GET', 'https://example.test/api/abandoned');

    expect(posted).toEqual([]);
  });

  it('attaches one loadend listener however many times the object is reused', () => {
    const request = new XMLHttpRequest();

    request.open('GET', 'https://example.test/api/first');
    request.send();
    request.dispatchEvent(new Event('loadend'));

    request.open('POST', 'https://example.test/api/second');
    request.send();
    request.dispatchEvent(new Event('loadend'));

    expect(kinds()).toEqual(['request-start', 'request-end', 'request-start', 'request-end']);
    expect(entries()).toMatchObject([
      {
        method: 'GET',
        url: 'https://example.test/api/first',
      },
      {
        method: 'POST',
        url: 'https://example.test/api/second',
      },
    ]);
  });
});
