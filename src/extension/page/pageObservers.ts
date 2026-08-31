// The page's own realm. Xray vision makes console, fetch and XHR in a content script the sandbox's copies.

import { PAGE_BRIDGE } from '@lib/protocol';

import type { PageEvent } from '@lib/protocol';

interface RequestState {
  at: number;
  method: string;
  url: string;
}

/**
 * Every value JavaScript has, which is what a console call accepts: not `JsonValue`, because the whole reason this
 * function exists is that a caller may pass a function, a symbol, a bigint or a cycle, and each of those needs its
 * own branch below. A closed union says that, where `unknown` only said "something".
 */
export type Loggable = bigint | boolean | number | object | string | symbol | null | undefined;

const LEVELS = ['debug', 'error', 'info', 'log', 'warn'] as const;

// '/' is "this window's origin" without naming it: location.origin is "null" in a sandboxed frame.
const post = (event: PageEvent): void => {
  window.postMessage({
    ...event,
    type: PAGE_BRIDGE,
  }, '/');
};

const asText = (args: Loggable[]): string => {
  return args.map((arg) => {
    if (typeof arg === 'string') {
      return arg;
    }
    // An Error stringifies to "{}", and console.error(err) is the line most worth reading.
    if (arg instanceof Error) {
      return String(arg);
    }
    // These stringify to nothing at all, or throw, and reach the model as a blank log line.
    if (arg === undefined || typeof arg === 'function' || typeof arg === 'symbol' || typeof arg === 'bigint') {
      return String(arg);
    }
    try {
      return JSON.stringify(arg);
    }
    catch {
      // All that is left is a circular structure, which has no useful text form.
      return '[circular]';
    }
  }).join(' ');
};

/**
 * `globalThis.console`, not the bare `console`: this replaces the page's console methods so their calls can be
 * reported, which is the opposite of logging, and naming the global says the object is being patched deliberately.
 * `no-console` exists to catch a stray `console.log` left in shipped code, and it reads a bare `console` as exactly
 * that.
 */
const captureConsole = (): void => {
  for (const level of LEVELS) {
    const original = globalThis.console[level].bind(globalThis.console);

    globalThis.console[level] = (...args: Loggable[]): void => {
      post({
        entry: {
          at: Date.now(),
          level,
          text: asText(args),
        },
        kind: 'console',
      });
      original(...args);
    };
  }
};

const captureFetch = (): void => {
  const originalFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    // init?.method reports GET for a Request with a method, and .url misses a URL object. Request resolves both.
    const request = new Request(input, init);
    const started = Date.now();

    post({ kind: 'request-start' });
    try {
      const response = await originalFetch(request);
      post({
        entry: {
          at: started,
          durationMs: Date.now() - started,
          method: request.method,
          status: response.status,
          url: request.url,
        },
        kind: 'request-end',
      });
      return response;
    }
    catch (error) {
      post({
        entry: null,
        kind: 'request-end',
      });
      throw error;
    }
  };
};

const captureXhr = (): void => {
  // One state object per request, mutated not replaced, so the single loadend listener reads current values.
  const states = new WeakMap<XMLHttpRequest, RequestState>();
  const listening = new WeakSet<XMLHttpRequest>();

  const stateOf = (xhr: XMLHttpRequest): RequestState => {
    const existing = states.get(xhr);
    if (existing !== undefined) {
      return existing;
    }
    const created: RequestState = {
      at: 0,
      method: '',
      url: '',
    };
    states.set(xhr, created);
    return created;
  };

  // Read as properties, not method references: patching needs the originals held as values, and every call below
  // supplies the receiver itself. Reflect.get types both as XMLHttpRequest's own members, so nothing is widened.
  const originalOpen = Reflect.get(XMLHttpRequest.prototype, 'open');
  const originalSend = Reflect.get(XMLHttpRequest.prototype, 'send');

  // The trailing three spelled out rather than collected: open() declares them, so naming them is what lets the
  // call below pass them straight through. `async` defaults to what the two-argument overload already means.
  XMLHttpRequest.prototype.open = function patchedOpen(
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null,
  ) {
    const state = stateOf(this);
    state.method = method;
    state.url = String(url);

    originalOpen.call(this, method, url, async ?? true, username, password);
  };

  // Not in open(): a request opened and never sent would strand the in-flight count above zero.
  XMLHttpRequest.prototype.send = function patchedSend(
    this: XMLHttpRequest,
    body?: Document | XMLHttpRequestBodyInit | null,
  ) {
    const state = stateOf(this);
    state.at = Date.now();

    // Once per object: an XHR reused for a second request would report every earlier one again.
    if (!listening.has(this)) {
      listening.add(this);
      this.addEventListener('loadend', () => {
        post({
          entry: {
            at: state.at,
            durationMs: Date.now() - state.at,
            method: state.method,
            status: this.status,
            url: state.url,
          },
          kind: 'request-end',
        });
      });
    }

    // Before the call: a synchronous XHR completes inside send(), so a start posted after arrives behind its end.
    post({ kind: 'request-start' });
    originalSend.call(this, body);
  };
};

export const installPageObservers = (): void => {
  captureConsole();
  captureFetch();
  captureXhr();

  // Last, so the content script keeps trusting its own timings until this side is actually reporting.
  post({ kind: 'ready' });
};
