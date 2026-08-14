import {
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  inFlightCount,
  installObservers,
  quietSince,
  readConsole,
  readNetwork,
} from './observers';

/**
 * The buffers are module-level and never reset — that is the point of always-on capture — so these
 * tests read back through the filters rather than assuming an empty log, and the ring-buffer test
 * comes last because it evicts everything before it.
 */
const upstream = vi.fn((input: unknown) => {
  return Promise.resolve({ status: 204, url: String(input) } as Response);
});

const LEVELS = ['debug', 'error', 'info', 'log', 'warn'] as const;

/** What the capture wrapper forwarded to the console underneath it. */
const passedThrough: string[] = [];

beforeAll(() => {
  // Both are replaced *before* installObservers, so the wrapper's "original" is the silent stand-in
  // rather than a real socket or a real console. Spying afterwards would replace the wrapper
  // itself, and nothing would be captured at all.
  /* eslint-disable no-console -- standing in for the console is what this file is testing. */
  for (const level of LEVELS) {
    console[level] = (...args: unknown[]): void => {
      passedThrough.push(`${level}:${String(args[0])}`);
    };
  }
  /* eslint-enable no-console */
  window.fetch = upstream;
  installObservers();
});

const raise = (type: string, props: Record<string, unknown>): void => {
  window.dispatchEvent(Object.assign(new Event(type), props));
};

describe('console capture', () => {
  it('records every level and still calls through to the console underneath', () => {
    for (const level of LEVELS) {
      // eslint-disable-next-line no-console -- driving the capture is the point of this test.
      console[level](`marker-${level}`);
    }

    const captured = readConsole({ pattern: '^marker-' });
    expect(captured.map((entry) => {
      return entry.level;
    })).toEqual([...LEVELS]);
    expect(passedThrough).toContain('warn:marker-warn');
  });

  it('stamps each entry with the time it arrived', () => {
    const before = Date.now();

    // eslint-disable-next-line no-console -- driving the capture is the point of this test.
    console.log('timestamped-entry');

    expect(readConsole({ pattern: 'timestamped-entry' })[0]?.at).toBeGreaterThanOrEqual(before);
  });

  it('joins several arguments, serialising the ones that are not strings', () => {
    // eslint-disable-next-line no-console -- driving the capture is the point of this test.
    console.log('joined-args', { a: 1 }, 42, null);

    expect(readConsole({ pattern: '^joined-args' })[0]?.text).toBe('joined-args {"a":1} 42 null');
  });

  it('falls back to String() for a value JSON cannot serialise', () => {
    const circular: Record<string, unknown> = { tag: 'circular-arg' };
    circular.self = circular;

    // eslint-disable-next-line no-console -- driving the capture is the point of this test.
    console.log('unserialisable', circular);

    expect(readConsole({ pattern: '^unserialisable' })[0]?.text).toBe('unserialisable [object Object]');
  });

  it('captures an uncaught page error as a console error', () => {
    raise('error', { message: 'window-level-boom' });

    expect(readConsole({ pattern: 'window-level-boom' })).toMatchObject([{ level: 'error' }]);
  });

  it('captures an unhandled rejection, naming it as one', () => {
    raise('unhandledrejection', { reason: 'rejected-for-a-reason' });

    expect(readConsole({ pattern: 'rejected-for-a-reason' })[0]?.text)
      .toBe('Unhandled rejection: rejected-for-a-reason');
  });

  it('filters by level', () => {
    expect(readConsole({ level: 'warn', pattern: '^marker-' })).toHaveLength(1);
  });

  it('returns everything when no filter is given', () => {
    expect(readConsole({}).length).toBeGreaterThan(0);
  });

  it('honours the limit, keeping the most recent', () => {
    const last = readConsole({ limit: 1, pattern: '^marker-' });

    expect(last).toHaveLength(1);
    expect(last[0]?.level).toBe('warn');
  });
});

describe('fetch capture', () => {
  it('records the method, status, url and duration', async () => {
    await window.fetch('/api/orders', { method: 'POST' });

    expect(readNetwork({ pattern: '/api/orders' })).toMatchObject([
      { durationMs: expect.any(Number) as number, method: 'POST', status: 204, url: '/api/orders' },
    ]);
  });

  it('assumes GET when the caller names no method', async () => {
    await window.fetch('/api/plain');

    expect(readNetwork({ pattern: '/api/plain' })[0]?.method).toBe('GET');
  });

  it('reads the url off a Request object rather than stringifying it', async () => {
    await window.fetch({ url: '/api/from-request' } as Request);

    expect(readNetwork({ pattern: '/api/from-request' })[0]?.url).toBe('/api/from-request');
  });

  it('counts a request as in flight only while it is', async () => {
    let release = (): void => {
      return undefined;
    };
    upstream.mockImplementationOnce(() => {
      return new Promise<Response>((resolve) => {
        release = () => {
          resolve({ status: 200, url: '/api/slow' } as Response);
        };
      });
    });

    const pending = window.fetch('/api/slow');
    expect(inFlightCount()).toBe(1);

    release();
    await pending;

    expect(inFlightCount()).toBe(0);
  });

  it('does not call the network quiet while another request is still running', async () => {
    let releaseFirst = (): void => {
      return undefined;
    };
    let releaseSecond = (): void => {
      return undefined;
    };
    upstream
      .mockImplementationOnce(() => {
        return new Promise<Response>((resolve) => {
          releaseFirst = () => {
            resolve({ status: 200, url: '/api/one' } as Response);
          };
        });
      })
      .mockImplementationOnce(() => {
        return new Promise<Response>((resolve) => {
          releaseSecond = () => {
            resolve({ status: 200, url: '/api/two' } as Response);
          };
        });
      });

    const first = window.fetch('/api/one');
    const second = window.fetch('/api/two');
    const before = quietSince();

    releaseFirst();
    await first;

    expect(inFlightCount()).toBe(1);
    expect(quietSince()).toBe(before);

    releaseSecond();
    await second;
    expect(inFlightCount()).toBe(0);
  });

  it('marks the network quiet again once the last request settles', async () => {
    const before = quietSince();

    await window.fetch('/api/quiet');

    expect(quietSince()).toBeGreaterThanOrEqual(before);
    expect(inFlightCount()).toBe(0);
  });

  it('stops counting a failed request, and does not log it', async () => {
    upstream.mockRejectedValueOnce(new Error('offline'));

    await expect(window.fetch('/api/broken')).rejects.toThrow('offline');

    expect(inFlightCount()).toBe(0);
    expect(readNetwork({ pattern: '/api/broken' })).toHaveLength(0);
  });

  it('filters by status', async () => {
    upstream.mockResolvedValueOnce({ status: 500, url: '/api/failed' } as Response);
    await window.fetch('/api/failed');

    expect(readNetwork({ status: 500 })).toMatchObject([{ url: '/api/failed' }]);
    expect(readNetwork({ pattern: '/api/failed', status: 204 })).toHaveLength(0);
  });

  it('honours the limit and returns everything when unfiltered', async () => {
    await window.fetch('/api/last');

    expect(readNetwork({ limit: 1 })).toMatchObject([{ url: '/api/last' }]);
    expect(readNetwork({}).length).toBeGreaterThan(1);
  });
});

describe('XMLHttpRequest capture', () => {
  it('records a request from open to loadend', () => {
    const request = new XMLHttpRequest();

    request.open('PUT', 'https://example.test/api/xhr');
    expect(inFlightCount()).toBe(1);
    request.dispatchEvent(new Event('loadend'));

    expect(inFlightCount()).toBe(0);
    expect(readNetwork({ pattern: 'api/xhr' })).toMatchObject([
      { method: 'PUT', status: 0, url: 'https://example.test/api/xhr' },
    ]);
  });

  it('keeps the extra open() arguments the caller passed through to the real open', () => {
    const request = new XMLHttpRequest();

    request.open('GET', 'https://example.test/api/async', true);
    request.dispatchEvent(new Event('loadend'));

    expect(readNetwork({ pattern: 'api/async' })).toHaveLength(1);
  });

  it('does not call the network quiet while another request is still open', () => {
    const first = new XMLHttpRequest();
    const second = new XMLHttpRequest();
    first.open('GET', 'https://example.test/api/first');
    second.open('GET', 'https://example.test/api/second');
    const before = quietSince();

    first.dispatchEvent(new Event('loadend'));

    expect(inFlightCount()).toBe(1);
    expect(quietSince()).toBe(before);

    second.dispatchEvent(new Event('loadend'));
    expect(inFlightCount()).toBe(0);
  });

  it('stringifies a URL object', () => {
    const request = new XMLHttpRequest();

    request.open('GET', new URL('https://example.test/api/url-object'));
    request.dispatchEvent(new Event('loadend'));

    expect(readNetwork({ pattern: 'url-object' })[0]?.url).toBe('https://example.test/api/url-object');
  });
});

// Last: this evicts every entry the tests above recorded.
describe('the ring buffer', () => {
  it('keeps the newest 500 entries and drops the rest', () => {
    for (let i = 0; i < 501; i += 1) {
      // eslint-disable-next-line no-console -- driving the capture is the point of this test.
      console.log(`flood-${String(i)}`);
    }

    expect(readConsole({ limit: 500 })).toHaveLength(500);
    expect(readConsole({ pattern: '^flood-0$' })).toHaveLength(0);
    expect(readConsole({ pattern: '^flood-500$' })).toHaveLength(1);
  });
});
