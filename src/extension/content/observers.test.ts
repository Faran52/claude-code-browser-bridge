import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CommandFailure,
  type JsonValue,
  PAGE_BRIDGE,
  type PageEvent,
} from '@lib/protocol';

import { installBrowserFake, uninstallBrowserFake } from '@mocks/index';

import {
  inFlightCount,
  installObservers,
  quietSince,
  readConsole,
  readNetwork,
} from './observers';

let flush = (entries: PerformanceResourceTiming[]): void => {
  entries
    .forEach(() => {
      return undefined;
    });
};

const EMPTY_TIMING = {
  connectEnd: 0,
  connectStart: 0,
  decodedBodySize: 0,
  deliveryType: '',
  domainLookupEnd: 0,
  domainLookupStart: 0,
  encodedBodySize: 0,
  fetchStart: 0,
  finalResponseHeadersStart: 0,
  firstInterimResponseStart: 0,
  nextHopProtocol: '',
  redirectEnd: 0,
  redirectStart: 0,
  renderBlockingStatus: 'non-blocking' as const,
  requestStart: 0,
  responseEnd: 0,
  responseStart: 0,
  responseStatus: 200,
  secureConnectionStart: 0,
  serverTiming: [],
  toJSON: () => {
    return {};
  },
  transferSize: 0,
  workerStart: 0,
};

const resource = (name: string, initiatorType: string): PerformanceResourceTiming => {
  const performanceResourceTiming: PerformanceResourceTiming = {
    ...EMPTY_TIMING,
    duration: 12.4,
    entryType: 'resource',
    initiatorType,
    name,
    startTime: 5.6,
  };
  return performanceResourceTiming;
};

const fromPage = (event: PageEvent): void => {
  send({
    ...event,
    type: PAGE_BRIDGE,
  }, window);
};

const send = (data: JsonValue, source: Window | null, origin = window.origin): void => {
  window.dispatchEvent(new MessageEvent('message', {
    data,
    origin,
    source,
  }));
};

let observed: PerformanceObserverInit | undefined;
let injected: Element | null = null;
const injectedInto = document.createElement('div');

beforeAll(() => {
  installBrowserFake();

  document.documentElement.appendChild = <T extends Node>(node: T): T => {
    if (node instanceof Element) {
      injected = node;
      injectedInto.appendChild(node);
    }

    return node;
  };

  class FakeObserver implements PerformanceObserver {
    static readonly supportedEntryTypes: readonly string[] = ['resource'];

    constructor(callback: PerformanceObserverCallback) {
      flush = (list) => {
        callback({
          getEntries: () => {
            return list;
          },
          getEntriesByName: () => {
            return list;
          },
          getEntriesByType: () => {
            return list;
          },
        }, this);
      };
    }

    disconnect(): void {
      return undefined;
    }

    observe(options?: PerformanceObserverInit): void {
      observed = options;
    }

    takeRecords(): PerformanceEntryList {
      return [];
    }
  }

  vi.stubGlobal('origin', 'https://example.com');
  globalThis.PerformanceObserver = FakeObserver;

  installObservers();
});

afterAll(() => {
  uninstallBrowserFake();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('injection', () => {
  it('loads the page-world script from an extension URL, not inline', () => {
    expect(injected?.tagName).toBe('SCRIPT');
    expect(injected?.getAttribute('src')).toBe('moz-extension://claude-code-browser-bridge/page.js');
  });

  it('takes the script back out once it has run, so a page cannot read the extension off it', () => {
    expect(injected?.parentNode).toBe(injectedInto);

    injected?.dispatchEvent(new Event('load'));

    expect(injected?.parentNode).toBeNull();
  });
});

describe('the page bridge', () => {
  it('merges a console entry the page realm captured', () => {
    fromPage({
      entry: {
        at: Date.now(),
        level: 'warn',
        text: 'bridged-warning',
      },
      kind: 'console',
    });

    const consoleValue = readConsole({ pattern: 'bridged-warning' });
    expect(consoleValue).toMatchObject([{ level: 'warn' }]);
  });

  it('merges a network entry, keeping the method and status only it knows', () => {
    fromPage({
      entry: {
        at: Date.now(),
        durationMs: 3,
        method: 'POST',
        status: 201,
        url: '/api/bridged',
      },
      kind: 'request-end',
    });

    const network = readNetwork({ urlPattern: '/api/bridged' });

    expect(network).toMatchObject([{
      method: 'POST',
      status: 201,
    }]);
  });

  it('hides a credential in a listed url, and does not match on it', () => {
    fromPage({
      entry: {
        at: Date.now(),
        durationMs: 3,
        method: 'GET',
        status: 200,
        url: '/api/private?token=hunter2',
      },
      kind: 'request-end',
    });

    const listed = readNetwork({ urlPattern: '/api/private' });
    expect(listed).toMatchObject([{ url: '/api/private?token=REDACTED' }]);

    const guessed = readNetwork({ urlPattern: 'hunter2' });
    expect(guessed).toHaveLength(0);
  });

  it('ignores a message that names another origin', () => {
    send({
      entry: {
        at: 1,
        level: 'log',
        text: 'from-another-origin',
      },
      kind: 'console',
      type: PAGE_BRIDGE,
    }, window, 'https://elsewhere.example');

    const logged = readConsole({ pattern: 'from-another-origin' });
    expect(logged).toHaveLength(0);
  });

  it('ignores a message posted by anything other than this window', () => {
    send({
      entry: {
        at: 1,
        level: 'log',
        text: 'from-an-iframe',
      },
      kind: 'console',
      type: PAGE_BRIDGE,
    }, null);

    const consoleValue = readConsole({ pattern: 'from-an-iframe' });
    expect(consoleValue).toHaveLength(0);
  });

  it('ignores a message that is not tagged as ours', () => {
    send({
      entry: {
        at: 1,
        level: 'log',
        text: 'untagged',
      },
      kind: 'console',
      type: 'other-extension',
    }, window);

    const consoleValue = readConsole({ pattern: 'untagged' });
    expect(consoleValue).toHaveLength(0);
  });

  it('ignores a payload that is not an object at all', () => {
    const before = readConsole({ limit: 500 });
    send('claude-code-browser-bridge/observer', window);
    send(null, window);

    const logged = readConsole({ limit: 500 });
    expect(logged).toEqual(before);
  });

  it('ignores a kind it does not know', () => {
    send({
      entry: {
        at: 1,
        level: 'log',
        text: 'novel-kind',
      },
      kind: 'shutdown',
      type: PAGE_BRIDGE,
    }, window);

    const consoleValue = readConsole({ pattern: 'novel-kind' });
    expect(consoleValue).toHaveLength(0);
  });

  it('drops a forged entry whose fields are the wrong type', () => {
    send({
      entry: {
        at: 'now',
        level: 'log',
        text: 'forged-console',
      },
      kind: 'console',
      type: PAGE_BRIDGE,
    }, window);

    send({
      entry: {
        at: 1,
        durationMs: 2,
        method: 'GET',
        status: '200',
        url: '/api/forged',
      },
      kind: 'request-end',
      type: PAGE_BRIDGE,
    }, window);

    const consoleValue = readConsole({ pattern: 'forged-console' });
    expect(consoleValue).toHaveLength(0);
    const network = readNetwork({ urlPattern: '/api/forged' });
    expect(network).toHaveLength(0);
  });
});

describe('in-flight accounting', () => {
  it('has been quiet since the last request ended, not since one before it', () => {
    vi.useFakeTimers({
      now: 1000,
      toFake: ['Date'],
    });

    const end: PageEvent = {
      entry: null,
      kind: 'request-end',
    };

    fromPage({ kind: 'request-start' });
    fromPage({ kind: 'request-start' });
    fromPage(end);
    vi.setSystemTime(2000);
    fromPage(end);

    const quiet = quietSince();
    expect(quiet).toBe(2000);

    fromPage({ kind: 'request-start' });
    fromPage({ kind: 'request-start' });
    vi.setSystemTime(3000);
    fromPage(end);

    const stillQuiet = quietSince();
    expect(stillQuiet).toBe(2000);
    fromPage(end);
  });

  it('counts a request from start to end', () => {
    fromPage({ kind: 'request-start' });
    const inFlight = inFlightCount();
    expect(inFlight).toBe(1);

    fromPage({
      entry: null,
      kind: 'request-end',
    });

    const nextInFlight = inFlightCount();
    expect(nextInFlight).toBe(0);
  });

  it('stays busy, and keeps the quiet mark, while a second request runs', () => {
    fromPage({ kind: 'request-start' });
    fromPage({ kind: 'request-start' });
    const before = quietSince();

    fromPage({
      entry: null,
      kind: 'request-end',
    });

    const inFlight = inFlightCount();
    expect(inFlight).toBe(1);
    const quietSinceResult = quietSince();
    expect(quietSinceResult).toBe(before);

    fromPage({
      entry: null,
      kind: 'request-end',
    });

    const nextInFlight = inFlightCount();
    expect(nextInFlight).toBe(0);
    const nextQuietSinceResult = quietSince();
    expect(nextQuietSinceResult).toBeGreaterThanOrEqual(before);
  });

  it('cannot be driven negative by an end nobody started', () => {
    fromPage({
      entry: null,
      kind: 'request-end',
    });

    fromPage({
      entry: null,
      kind: 'request-end',
    });

    const inFlight = inFlightCount();
    expect(inFlight).toBe(0);

    fromPage({ kind: 'request-start' });
    const nextInFlight = inFlightCount();
    expect(nextInFlight).toBe(1);

    fromPage({
      entry: null,
      kind: 'request-end',
    });

    const laterInFlight = inFlightCount();
    expect(laterInFlight).toBe(0);
  });
});

describe('resource timings', () => {
  it('asks for the ones from before it was listening too', () => {
    expect(observed).toEqual({
      buffered: true,
      type: 'resource',
    });
  });

  it('lists nothing but resources', () => {
    const page = resource('https://example.test/the-page', 'navigation');
    flush([Object.assign(page, { entryType: 'navigation' })]);

    const network = readNetwork({ urlPattern: 'the-page' });
    expect(network).toEqual([]);
  });

  it('records what the page loaded, in epoch time, with no method or status', () => {
    flush([resource('https://example.test/logo.png', 'img')]);

    const network = readNetwork({ urlPattern: 'logo.png' });

    expect(network).toEqual([{
      at: Math.round(performance.timeOrigin + 5.6),
      durationMs: 12,
      initiatorType: 'img',
      url: 'https://example.test/logo.png',
    }]);
  });

  it('keeps fetch and XHR timings until the page world says it is listening', () => {
    flush([
      resource('/api/before-bridge', 'fetch'),
      resource('/api/xhr-before-bridge', 'xmlhttprequest'),
    ]);

    const network = readNetwork({ urlPattern: 'before-bridge' });
    expect(network).toHaveLength(2);
  });

  it('leaves them to the page world once it is, so nothing is logged twice', () => {
    fromPage({ kind: 'ready' });

    flush([
      resource('/api/after-bridge', 'fetch'),
      resource('/api/xhr-after-bridge', 'xmlhttprequest'),
      resource('/style-after-bridge.css', 'link'),
    ]);

    const network = readNetwork({ urlPattern: 'after-bridge' });
    expect(network).toMatchObject([{ url: '/style-after-bridge.css' }]);
  });
});

describe('page errors, which do reach the content script', () => {
  it('captures an uncaught error', () => {
    const eventValue = new Event('error');
    window.dispatchEvent(Object.assign(eventValue, { message: 'window-level-boom' }));

    const consoleValue = readConsole({ pattern: 'window-level-boom' });
    expect(consoleValue).toMatchObject([{ level: 'error' }]);
  });

  it('captures an unhandled rejection, naming it as one', () => {
    const eventValue = new Event('unhandledrejection');
    window.dispatchEvent(Object.assign(eventValue, { reason: 'a-reason' }));

    const logged = readConsole({ pattern: 'a-reason' });

    expect(logged).toMatchObject([{
      level: 'error',
      text: 'Unhandled rejection: a-reason',
    }]);
  });
});

describe('reading back', () => {
  it('keeps only errors when asked, and honours the limit, keeping the most recent', () => {
    const levels = [
      'info',
      'error',
      'info',
    ];

    for (const level of levels) {
      fromPage({
        entry: {
          at: Date.now(),
          level,
          text: `filtered-${level}`,
        },
        kind: 'console',
      });
    }

    const consoleValue = readConsole({
      onlyErrors: true,
      pattern: '^filtered-',
    });
    expect(consoleValue).toHaveLength(1);

    expect(readConsole({
      limit: 1,
      pattern: '^filtered-',
    })[0]?.level).toBe('info');

    expect(readConsole({}).length).toBeGreaterThan(2);
  });

  it('matches a network url by substring, as Chrome\'s urlPattern does', () => {
    fromPage({
      entry: {
        at: Date.now(),
        durationMs: 1,
        method: 'GET',
        status: 500,
        url: '/api/failed',
      },
      kind: 'request-end',
    });

    const network = readNetwork({ urlPattern: '/api/failed' });
    expect(network).toMatchObject([{ status: 500 }]);
    const nextNetwork = readNetwork({ urlPattern: '.*' });
    expect(nextNetwork).toHaveLength(0);
    const laterNetwork = readNetwork({ limit: 1 });
    expect(laterNetwork).toMatchObject([{ url: '/api/failed' }]);
    expect(readNetwork({}).length).toBeGreaterThan(1);
  });

  it('rejects an unparseable console pattern as bad arguments rather than leaking a SyntaxError', () => {
    const codeOf = (read: () => void): string | undefined => {
      try {
        read();
      }
      catch (error) {
        return error instanceof CommandFailure ? error.code : String(error);
      }

      return 'nothing thrown';
    };

    const code = codeOf(() => {
      return readConsole({ pattern: '(' });
    });
    expect(code).toBe('INVALID_ARGS');

    expect(() => {
      return readConsole({ pattern: '(' });
    }).toThrow('( is not a valid regular expression.');
  });
});

describe('clearing', () => {
  it('returns what was asked for and only then empties the console buffer', () => {
    fromPage({
      entry: {
        at: Date.now(),
        level: 'log',
        text: 'to-be-cleared',
      },
      kind: 'console',
    });

    const consoleValue = readConsole({
      clear: true,
      pattern: 'to-be-cleared',
    });
    expect(consoleValue).toHaveLength(1);

    const nextConsoleValue = readConsole({});
    expect(nextConsoleValue).toHaveLength(0);
  });

  it('empties the network buffer the same way', () => {
    fromPage({
      entry: {
        at: Date.now(),
        durationMs: 1,
        method: 'GET',
        status: 200,
        url: '/api/last',
      },
      kind: 'request-end',
    });

    const network = readNetwork({
      clear: true,
      urlPattern: '/api/last',
    });
    expect(network).toHaveLength(1);

    const nextNetwork = readNetwork({});
    expect(nextNetwork).toHaveLength(0);
  });
});

describe('the ring buffer', () => {
  it('keeps the newest 500 entries and drops the rest', () => {
    for (let i = 0; i < 501; i += 1) {
      fromPage({
        entry: {
          at: Date.now(),
          level: 'log',
          text: `flood-${String(i)}`,
        },
        kind: 'console',
      });
    }

    const consoleValue = readConsole({ limit: 500 });
    expect(consoleValue).toHaveLength(500);
    const nextConsoleValue = readConsole({ pattern: '^flood-0$' });
    expect(nextConsoleValue).toHaveLength(0);
    const laterConsoleValue = readConsole({ pattern: '^flood-500$' });
    expect(laterConsoleValue).toHaveLength(1);
  });
});
