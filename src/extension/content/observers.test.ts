import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import { CommandFailure, PAGE_BRIDGE } from '@lib/protocol';

import { installBrowserFake, uninstallBrowserFake } from '@mocks/index';

import {
  inFlightCount,
  installObservers,
  quietSince,
  readConsole,
  readNetwork,
} from './observers';

import type { JsonValue, PageEvent } from '@lib/protocol';

let flush = (entries: PerformanceResourceTiming[]): void => {
  entries.forEach(() => {
    return undefined;
  });
};

// PerformanceResourceTiming carries thirty timing fields the log never reads.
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
  return {
    ...EMPTY_TIMING,
    duration: 12.4,
    entryType: 'resource',
    initiatorType,
    name,
    startTime: 5.6,
  };
};

const fromPage = (event: PageEvent): void => {
  send({
    ...event,
    type: PAGE_BRIDGE,
  }, window);
};

const send = (data: JsonValue, source: Window | null): void => {
  window.dispatchEvent(new MessageEvent('message', {
    data,
    source,
  }));
};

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

    observe(): void {
      return undefined;
    }

    takeRecords(): PerformanceEntryList {
      return [];
    }
  }

  globalThis.PerformanceObserver = FakeObserver;

  installObservers();
});

afterAll(() => {
  uninstallBrowserFake();
});

describe('injection', () => {
  it('loads the page-world script from an extension URL, not inline', () => {
    expect(injected?.tagName).toBe('SCRIPT');
    expect(injected?.getAttribute('src')).toBe('moz-extension://claude-firefox/page.js');
    expect(browser.runtime.getURL).toHaveBeenCalledWith('page.js');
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

    expect(readConsole({ pattern: 'bridged-warning' })).toMatchObject([{ level: 'warn' }]);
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

    expect(readNetwork({ urlPattern: '/api/bridged' })).toMatchObject([{
      method: 'POST',
      status: 201,
    }]);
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

    expect(readConsole({ pattern: 'from-an-iframe' })).toHaveLength(0);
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

    expect(readConsole({ pattern: 'untagged' })).toHaveLength(0);
  });

  it('ignores a payload that is not an object at all', () => {
    send('claude-firefox/observer', window);
    send(null, window);

    expect(readConsole({}).some((entry) => {
      return entry.text.includes('claude-firefox/observer');
    })).toBe(false);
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

    expect(readConsole({ pattern: 'novel-kind' })).toHaveLength(0);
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

    expect(readConsole({ pattern: 'forged-console' })).toHaveLength(0);
    expect(readNetwork({ urlPattern: '/api/forged' })).toHaveLength(0);
  });
});

describe('in-flight accounting', () => {
  it('counts a request from start to end', () => {
    fromPage({ kind: 'request-start' });
    expect(inFlightCount()).toBe(1);

    fromPage({
      entry: null,
      kind: 'request-end',
    });
    expect(inFlightCount()).toBe(0);
  });

  it('stays busy, and keeps the quiet mark, while a second request runs', () => {
    fromPage({ kind: 'request-start' });
    fromPage({ kind: 'request-start' });
    const before = quietSince();

    fromPage({
      entry: null,
      kind: 'request-end',
    });

    expect(inFlightCount()).toBe(1);
    expect(quietSince()).toBe(before);

    fromPage({
      entry: null,
      kind: 'request-end',
    });

    expect(inFlightCount()).toBe(0);
    expect(quietSince()).toBeGreaterThanOrEqual(before);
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

    expect(inFlightCount()).toBe(0);

    fromPage({ kind: 'request-start' });
    expect(inFlightCount()).toBe(1);

    fromPage({
      entry: null,
      kind: 'request-end',
    });
    expect(inFlightCount()).toBe(0);
  });
});

describe('resource timings', () => {
  it('records what the page loaded, in epoch time, with no method or status', () => {
    flush([resource('https://example.test/logo.png', 'img')]);

    expect(readNetwork({ urlPattern: 'logo.png' })).toEqual([{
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

    expect(readNetwork({ urlPattern: 'before-bridge' })).toHaveLength(2);
  });

  it('leaves them to the page world once it is, so nothing is logged twice', () => {
    fromPage({ kind: 'ready' });

    flush([
      resource('/api/after-bridge', 'fetch'),
      resource('/api/xhr-after-bridge', 'xmlhttprequest'),
      resource('/style-after-bridge.css', 'link'),
    ]);

    expect(readNetwork({ urlPattern: 'after-bridge' })).toMatchObject([{ url: '/style-after-bridge.css' }]);
  });
});

describe('page errors, which do reach the content script', () => {
  it('captures an uncaught error', () => {
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'window-level-boom' }));

    expect(readConsole({ pattern: 'window-level-boom' })).toMatchObject([{ level: 'error' }]);
  });

  it('captures an unhandled rejection, naming it as one', () => {
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'a-reason' }));

    expect(readConsole({ pattern: 'a-reason' })[0]?.text).toBe('Unhandled rejection: a-reason');
  });
});

describe('reading back', () => {
  it('keeps only errors when asked, and honours the limit, keeping the most recent', () => {
    for (const level of ['info', 'error', 'info'] as const) {
      fromPage({
        entry: {
          at: Date.now(),
          level,
          text: `filtered-${level}`,
        },
        kind: 'console',
      });
    }

    expect(readConsole({
      onlyErrors: true,
      pattern: '^filtered-',
    })).toHaveLength(1);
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

    expect(readNetwork({ urlPattern: '/api/failed' })).toMatchObject([{ status: 500 }]);
    expect(readNetwork({ urlPattern: '.*' })).toHaveLength(0);
    expect(readNetwork({ limit: 1 })).toMatchObject([{ url: '/api/failed' }]);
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

    expect(codeOf(() => {
      return readConsole({ pattern: '(' });
    })).toBe('INVALID_ARGS');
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

    expect(readConsole({
      clear: true,
      pattern: 'to-be-cleared',
    })).toHaveLength(1);
    expect(readConsole({})).toHaveLength(0);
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

    expect(readNetwork({
      clear: true,
      urlPattern: '/api/last',
    })).toHaveLength(1);
    expect(readNetwork({})).toHaveLength(0);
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

    expect(readConsole({ limit: 500 })).toHaveLength(500);
    expect(readConsole({ pattern: '^flood-0$' })).toHaveLength(0);
    expect(readConsole({ pattern: '^flood-500$' })).toHaveLength(1);
  });
});
