// Console and network capture. Always on, into fixed-size ring buffers: a caller that has to
// remember to start logging before the interesting thing happens has already missed it.

export interface ConsoleEntry {
  at: number;
  level: string;
  text: string;
}

export interface NetworkEntry {
  at: number;
  durationMs: number;
  method: string;
  status: number;
  url: string;
}

const LIMIT = 500;

const consoleLog: ConsoleEntry[] = [];
const networkLog: NetworkEntry[] = [];

let inFlight = 0;
let lastQuiet = Date.now();

export const inFlightCount = (): number => {
  return inFlight;
};

export const quietSince = (): number => {
  return lastQuiet;
};

const push = <T>(buffer: T[], entry: T): void => {
  buffer.push(entry);
  if (buffer.length > LIMIT) {
    buffer.shift();
  }
};

const asText = (args: unknown[]): string => {
  return args.map((arg) => {
    if (typeof arg === 'string') {
      return arg;
    }
    try {
      return JSON.stringify(arg);
    }
    catch {
      return String(arg);
    }
  }).join(' ');
};

export const installObservers = (): void => {
  for (const level of ['debug', 'error', 'info', 'log', 'warn'] as const) {
    /* eslint-disable no-console -- capturing console output is this module's entire job. */
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]): void => {
      push(consoleLog, { at: Date.now(), level, text: asText(args) });
      original(...args);
    };
    /* eslint-enable no-console */
  }

  window.addEventListener('error', (event) => {
    push(consoleLog, { at: Date.now(), level: 'error', text: event.message });
  });

  window.addEventListener('unhandledrejection', (event) => {
    push(consoleLog, { at: Date.now(), level: 'error', text: `Unhandled rejection: ${String(event.reason)}` });
  });

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const started = Date.now();
    inFlight += 1;
    try {
      const response = await originalFetch(input, init);
      push(networkLog, {
        at: started,
        durationMs: Date.now() - started,
        method: init?.method ?? 'GET',
        status: response.status,
        url: typeof input === 'string' ? input : (input as Request).url,
      });
      return response;
    }
    finally {
      inFlight -= 1;
      if (inFlight === 0) {
        lastQuiet = Date.now();
      }
    }
  };

  // eslint-disable-next-line @typescript-eslint/unbound-method -- reattached via .call below.
  const originalOpen = XMLHttpRequest.prototype.open;

  XMLHttpRequest.prototype.open = function patchedOpen(
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    const started = Date.now();
    inFlight += 1;
    this.addEventListener('loadend', () => {
      push(networkLog, {
        at: started,
        durationMs: Date.now() - started,
        method,
        status: this.status,
        url: String(url),
      });
      inFlight -= 1;
      if (inFlight === 0) {
        lastQuiet = Date.now();
      }
    });

    originalOpen.call(this, method, url, ...rest as [boolean, string?, string?]);
  };
};

export const readConsole = (
  options: {
    level?: string;
    limit?: number;
    pattern?: string;
  },
): ConsoleEntry[] => {
  return filter(consoleLog, options.limit, (entry) => {
    if (options.level !== undefined && entry.level !== options.level) {
      return false;
    }
    return options.pattern === undefined || new RegExp(options.pattern).test(entry.text);
  });
};

export const readNetwork = (
  options: {
    limit?: number;
    pattern?: string;
    status?: number;
  },
): NetworkEntry[] => {
  return filter(networkLog, options.limit, (entry) => {
    if (options.status !== undefined && entry.status !== options.status) {
      return false;
    }
    return options.pattern === undefined || new RegExp(options.pattern).test(entry.url);
  });
};

const filter = <T>(buffer: T[], limit: number | undefined, keep: (entry: T) => boolean): T[] => {
  return buffer.filter(keep).slice(-(limit ?? 100));
};
