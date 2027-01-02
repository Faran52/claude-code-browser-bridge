import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  type JsonValue,
  PAGE_BRIDGE,
  type PageMessage,
} from '@lib/protocol';

import { installPageObservers, type Loggable } from './pageObservers';

const posted: PageMessage[] = [];

const isPageMessage = (value: unknown): value is PageMessage => {
  return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'type') === 'string';
};

const targets: (WindowPostMessageOptions | string | undefined)[] = [];

const record = (message: JsonValue, target?: WindowPostMessageOptions | string): void => {
  targets.push(target);

  if (isPageMessage(message)) {
    posted.push(message);
  }
};

const passedThrough: string[] = [];
const opened = vi.fn();
const sent = vi.fn();

const LEVELS = [
  'debug',
  'error',
  'info',
  'log',
  'warn',
] as const;

const noContent = (input: RequestInfo | URL): Promise<Response> => {
  const response = new Response(null, {
    status: 204,
    statusText: new Request(input).url,
  });
  return Promise.resolve(response);
};

let respond: (input: RequestInfo | URL) => Promise<Response> = noContent;

const kinds = (): string[] => {
  return posted
    .map((message) => {
      return message.kind;
    });
};

const entries = (): JsonValue[] => {
  return posted
    .flatMap((message) => {
      const value = 'entry' in message ? [message.entry] : [];
      return value;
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

  XMLHttpRequest.prototype.open = opened;
  XMLHttpRequest.prototype.send = sent;

  window.postMessage = record;

  installPageObservers();
  onInstall.push(...posted);
});

beforeEach(() => {
  posted.length = 0;
  passedThrough.length = 0;
  respond = noContent;
  vi.resetAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the bridge itself', () => {
  it('posts to the window\'s own origin only, which a sandboxed frame cannot name', () => {
    globalThis.console.log('targeted');

    const distinct = [...new Set(targets)];
    expect(distinct).toEqual(['/']);
  });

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

    const nextEntries = entries();

    expect(nextEntries).toMatchObject(LEVELS
      .map((level) => {
        const result = {
          at: expect.any(Number) as number,
          level,
          text: `marker-${level}`,
        };
        return result;
      }));

    const nextKinds = kinds();
    const consoleKinds = LEVELS
      .map(() => {
        return 'console';
      });
    expect(nextKinds).toEqual(consoleKinds);

    const through = LEVELS
      .map((level) => {
        return `${level}:marker-${level}`;
      });
    expect(passedThrough).toEqual(through);
  });

  it('joins several arguments, serialising the ones that are not strings', () => {
    globalThis.console.log('joined-args', { a: 1 }, 42, null);

    const nextEntries = entries();
    expect(nextEntries).toMatchObject([{ text: 'joined-args {"a":1} 42 null' }]);
  });

  it('cuts a line too long to be worth carrying across', () => {
    const longest = 'x'.repeat(10_000);
    globalThis.console.log(longest);
    globalThis.console.log(`${longest}y`);

    const nextEntries = entries();
    expect(nextEntries).toMatchObject([{ text: longest }, { text: `${longest}… [cut]` }]);
  });

  it('names a circular value rather than describing it as an object', () => {
    const circular: Record<string, object> = {};
    circular.self = circular;

    globalThis.console.log('unserialisable', circular);

    const nextEntries = entries();
    expect(nextEntries).toMatchObject([{ text: 'unserialisable [circular]' }]);
  });

  it('reports the error itself, which JSON would flatten to an empty object', () => {
    globalThis.console.error(new TypeError('cannot read x of undefined'));

    const nextEntries = entries();
    expect(nextEntries).toMatchObject([{ text: 'TypeError: cannot read x of undefined' }]);
  });

  it('spells out the values JSON drops entirely, rather than logging a blank line', () => {
    const named = (): void => {
      return undefined;
    };

    globalThis.console.log('dropped', undefined, 9n, Symbol('tag'), named);

    const nextEntries = entries();
    expect(nextEntries).toMatchObject([{ text: `dropped undefined 9 Symbol(tag) ${String(named)}` }]);
  });
});

describe('fetch capture', () => {
  it('reads the method off a Request rather than off an absent init', async () => {
    await window.fetch(new Request('https://example.test/api/orders', { method: 'POST' }));

    const nextKinds = kinds();
    expect(nextKinds).toEqual(['request-start', 'request-end']);

    const nextEntries = entries();

    expect(nextEntries).toMatchObject([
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

    const nextEntries = entries();

    expect(nextEntries).toMatchObject([{
      method: 'GET',
      url: 'https://example.test/api/from-url',
    }]);
  });

  it('takes the method from init when the caller passes one', async () => {
    await window.fetch('https://example.test/api/init-method', { method: 'DELETE' });

    const nextEntries = entries();
    expect(nextEntries).toMatchObject([{ method: 'DELETE' }]);
  });

  it('says when a request started and how long it took', async () => {
    vi.useFakeTimers({
      now: 1000,
      toFake: ['Date'],
    });

    respond = (input) => {
      vi.setSystemTime(1250);
      return noContent(input);
    };

    await window.fetch('https://example.test/api/timed');

    const nextEntries = entries();

    expect(nextEntries).toMatchObject([{
      at: 1000,
      durationMs: 250,
    }]);
  });

  it('ends a failed request without an entry, and rethrows', async () => {
    respond = () => {
      const error = new Error('offline');
      return Promise.reject(error);
    };

    const response = window.fetch('https://example.test/api/broken');
    await expect(response).rejects.toThrow('offline');

    const nextKinds = kinds();
    expect(nextKinds).toEqual(['request-start', 'request-end']);
    const nextEntries = entries();
    expect(nextEntries).toEqual([null]);
  });
});

describe('XMLHttpRequest capture', () => {
  it('reports method, status and url from open through loadend', () => {
    const request = new XMLHttpRequest();

    request.open('PUT', 'https://example.test/api/xhr');
    request.send();
    request.dispatchEvent(new Event('loadend'));

    const nextKinds = kinds();
    expect(nextKinds).toEqual(['request-start', 'request-end']);

    const nextEntries = entries();

    expect(nextEntries).toMatchObject([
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

    const nextEntries = entries();
    expect(nextEntries).toMatchObject([{ url: 'https://example.test/api/url-object' }]);
  });

  it('opens and sends the request as the page asked, asynchronously unless told otherwise', () => {
    const request = new XMLHttpRequest();
    const address = 'https://example.test/api/passed-on';

    request.open('POST', address);
    request.send('a body');
    request.open('GET', address, false, 'me', 'hunter2');

    expect(opened.mock.calls).toEqual([
      [
        'POST',
        address,
        true,
        undefined,
        undefined,
      ],
      [
        'GET',
        address,
        false,
        'me',
        'hunter2',
      ],
    ]);

    expect(sent).toHaveBeenCalledExactlyOnceWith('a body');
  });

  it('says when a request started and how long it took', () => {
    vi.useFakeTimers({
      now: 1000,
      toFake: ['Date'],
    });

    const request = new XMLHttpRequest();

    request.open('GET', 'https://example.test/api/timed');
    request.send();
    vi.setSystemTime(1250);
    request.dispatchEvent(new Event('loadend'));

    const nextEntries = entries();

    expect(nextEntries).toMatchObject([{
      at: 1000,
      durationMs: 250,
    }]);
  });

  it('still lists a request opened before this script ran, without the name it never heard', () => {
    const request = new XMLHttpRequest();

    request.send();
    request.dispatchEvent(new Event('loadend'));

    const nextEntries = entries();

    expect(nextEntries).toMatchObject([{
      method: '',
      url: '',
    }]);
  });

  it('ends a request the browser refuses to send, so nothing waits for it', () => {
    sent
      .mockImplementationOnce(() => {
        throw new Error('a synchronous request that failed');
      });

    const request = new XMLHttpRequest();
    request.open('GET', 'https://example.test/api/broken', false);

    expect(() => {
      request.send();
    }).toThrow('a synchronous request that failed');

    const nextKinds = kinds();
    expect(nextKinds).toEqual(['request-start', 'request-end']);
    const nextEntries = entries();
    expect(nextEntries).toEqual([null]);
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

    const nextKinds = kinds();

    expect(nextKinds).toEqual([
      'request-start',
      'request-end',
      'request-start',
      'request-end',
    ]);

    const nextEntries = entries();

    expect(nextEntries).toMatchObject([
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
