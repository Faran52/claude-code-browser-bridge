// Console and network capture into 500-entry ring buffers, always on.

import {
  CommandFailure,
  type ConsoleEntry,
  type JsonObject,
  type JsonValue,
  type NetworkEntry,
  PAGE_BRIDGE,
} from '@lib/protocol';

import { redactUrl } from './redactUrl';

// The page posts JSON through `window.postMessage`, and `entry` is checked against a shape before anything reads it.
interface Envelope extends JsonObject {
  entry: JsonValue;
  kind: string;
  type: string;
}

interface ReadConsoleOptions {
  clear?: boolean | undefined;
  limit?: number | undefined;
  onlyErrors?: boolean | undefined;
  pattern?: string | undefined;
}

interface ReadNetworkOptions {
  clear?: boolean | undefined;
  limit?: number | undefined;
  urlPattern?: string | undefined;
}

const DEFAULT_LIMIT = 100;

const LIMIT = 500;

// Initiators the page-world script reports itself, once it says it is listening.
const BRIDGED_INITIATORS = new Set(['fetch', 'xmlhttprequest']);

const ENVELOPE_SHAPE = {
  kind: 'string',
  type: 'string',
};
const CONSOLE_SHAPE = {
  at: 'number',
  level: 'string',
  text: 'string',
};
const NETWORK_SHAPE = {
  at: 'number',
  durationMs: 'number',
  method: 'string',
  status: 'number',
  url: 'string',
};

const consoleLog: ConsoleEntry[] = [];
const networkLog: NetworkEntry[] = [];

let inFlight = 0;
let lastQuiet = Date.now();
let bridged = false;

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

// Clamped, so a forged or duplicated end cannot drive the count negative and strand a wait.
const settle = (): void => {
  inFlight = Math.max(0, inFlight - 1);

  if (inFlight === 0) {
    lastQuiet = Date.now();
  }
};

const matchesShape = (value: JsonValue, shape: Record<string, string>): boolean => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  return Object.entries(shape)
    .every(([key, type]) => {
      return typeof Reflect.get(value, key) === type;
    });
};

const isEnvelope = (value: JsonValue): value is Envelope => {
  return matchesShape(value, ENVELOPE_SHAPE);
};

const isNetworkEntry = (value: JsonValue): value is NetworkEntry => {
  return matchesShape(value, NETWORK_SHAPE);
};

const isConsoleEntry = (value: JsonValue): value is ConsoleEntry => {
  return matchesShape(value, CONSOLE_SHAPE);
};

// A resource entry is the only kind the observer subscribes to, but the list is typed as any entry.
const isResource = (entry: PerformanceEntry): entry is PerformanceResourceTiming => {
  return entry.entryType === 'resource';
};

// The page can postMessage anything and the model reads it as fact: same window, right tag, right shape.
const onBridgeMessage = (event: MessageEvent<JsonValue>): void => {
  if (event.source !== window || event.origin !== window.origin) {
    return;
  }

  if (!isEnvelope(event.data)) {
    return;
  }

  const {
    entry,
    kind,
    type,
  } = event.data;

  if (type !== PAGE_BRIDGE) {
    return;
  }

  if (kind === 'ready') {
    bridged = true;
    return;
  }

  if (kind === 'request-start') {
    inFlight += 1;
    return;
  }

  if (kind === 'request-end') {
    settle();

    if (isNetworkEntry(entry)) {
      push(networkLog, entry);
    }

    return;
  }

  if (kind === 'console' && isConsoleEntry(entry)) {
    push(consoleLog, entry);
  }
};

// The page's own timings; buffered: true replays pre-injection ones. Completion only, so in-flight comes from the page.
const observeResources = (): void => {
  const observer = new PerformanceObserver((list) => {
    for (const resource of list
      .getEntries()
      .filter(isResource)) {
      // ponytail: the two overlap only for a fetch spanning the bridge coming up, which is dropped.
      if (bridged && BRIDGED_INITIATORS.has(resource.initiatorType)) {
        continue;
      }

      push(networkLog, {
        at: Math.round(performance.timeOrigin + resource.startTime),
        durationMs: Math.round(resource.duration),
        initiatorType: resource.initiatorType,
        url: resource.name,
      });
    }
  });

  observer.observe({
    buffered: true,
    type: 'resource',
  });
};

export const installObservers = (): void => {
  // Error events reach the sandbox, which shares the page's window. Console and the network globals do not.
  window.addEventListener('error', (event) => {
    push(consoleLog, {
      at: Date.now(),
      level: 'error',
      text: event.message,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    push(consoleLog, {
      at: Date.now(),
      level: 'error',
      text: `Unhandled rejection: ${String(event.reason)}`,
    });
  });

  window.addEventListener('message', onBridgeMessage);

  observeResources();

  // A file, not an inline script: the page's CSP governs its realm, and an inline block is the first thing blocked.
  const script = document.createElement('script');
  script.src = browser.runtime.getURL('page.js');

  // Taken back out once it has run: an element left behind lets any page read the extension's url and detect it.
  script
    .addEventListener('load', () => {
      script.remove();
    });

  document.documentElement.appendChild(script);
};

// Compiled once per call rather than once per entry, and a bad pattern is the caller's mistake.
const matcher = (pattern: string | undefined): ((text: string) => boolean) => {
  if (pattern === undefined) {
    return () => {
      return true;
    };
  }

  let expression: RegExp;

  try {
    expression = new RegExp(pattern);
  }
  catch {
    throw new CommandFailure('INVALID_ARGS', `${pattern} is not a valid regular expression.`);
  }

  return (text) => {
    return expression.test(text);
  };
};

const ERROR_LEVELS = new Set(['error']);

export const readConsole = (
  options: ReadConsoleOptions,
): ConsoleEntry[] => {
  const matches = matcher(options.pattern);

  const kept = filter(consoleLog, options.limit, (entry) => {
    if (options.onlyErrors === true && !ERROR_LEVELS.has(entry.level)) {
      return false;
    }

    return matches(entry.text);
  });

  // Cleared after reading, not before: a clear that ran first would discard the very entries the caller asked for.
  if (options.clear === true) {
    consoleLog.length = 0;
  }

  return kept;
};

// Chrome's `urlPattern` is a plain substring, not a regular expression.
export const readNetwork = (
  options: ReadNetworkOptions,
): NetworkEntry[] => {
  // Hidden before the filter, so a pattern cannot be used to guess at a value it was not shown.
  const listed = networkLog
    .map((entry): NetworkEntry => {
      const url = redactUrl(entry.url);
      const shown: NetworkEntry = {
        ...entry,
        url,
      };
      return shown;
    });

  const kept = filter(listed, options.limit, (entry) => {
    return options.urlPattern === undefined || entry.url.includes(options.urlPattern);
  });

  if (options.clear === true) {
    networkLog.length = 0;
  }

  return kept;
};

const filter = <T>(buffer: T[], limit: number | undefined, keep: (entry: T) => boolean): T[] => {
  return buffer
    .filter(keep)
    .slice(-(limit ?? DEFAULT_LIMIT));
};
