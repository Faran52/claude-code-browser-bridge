// The SSE stream and the badge. EventSource replays Last-Event-ID itself, so resume is the spec's job.

import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  fail,
  isCommand,
  messageOf,
} from '@lib/protocol';

import {
  isNumber,
  isString,
  readLocal,
} from '../../storage';
import { dispatch } from '../router';

import { tokenFromHost } from './nativeToken';
import { createLedger } from './replay';

import type {
  Command,
  JsonValue,
  Result,
} from '@lib/protocol';

export interface Settings {
  port: number;
  token: string;
}

let stream: EventSource | null = null;
let opening: Promise<void> | null = null;
const ledger = createLedger();

// Commands arrive in bursts on replay; running them concurrently would reorder a click and a type.
let queue: Promise<void> = Promise.resolve();

let hostAsked = false;

export const isConnected = (): boolean => {
  return stream !== null && stream.readyState !== EventSource.CLOSED;
};

export const disconnect = (): void => {
  stream?.close();
  stream = null;
};

export const setBadge = async (text: string, colour: string): Promise<void> => {
  await browser.action.setBadgeText({ text });
  await browser.action.setBadgeBackgroundColor({ color: colour });
};

export const connect = (settings: Settings): void => {
  disconnect();
  const url = `http://${DEFAULT_HOST}:${String(settings.port)}/events?token=${encodeURIComponent(settings.token)}`;
  const source = new EventSource(url);
  stream = source;

  source.addEventListener('message', (event: MessageEvent<string>) => {
    queue = (async () => {
      await queue;
      await handle(event.data, settings);
    })();
  });

  source.addEventListener('open', () => {
    void setBadge('', '#00a67d');
  });

  source.addEventListener('error', () => {
    void setBadge('!', '#d13212');
  });
};

// `JSON.parse` on a line from a stream that may be truncated or not JSON at all: `null` says "nothing usable here"
// rather than making every caller wrap its own try.
const parseOrNull = (raw: string): JsonValue | null => {
  try {
    return JSON.parse(raw) as JsonValue;
  }
  catch {
    return null;
  }
};

export const handle = async (raw: string, settings: Settings): Promise<void> => {
  const parsed = parseOrNull(raw);

  if (parsed === null) {
    return;
  }
  if (!isCommand(parsed)) {
    return;
  }
  const command: Command = parsed;

  try {
    const previous = await ledger.recall(command.id);
    if (previous !== null) {
      // Already ran; the server missed the answer, so resend rather than redo it.
      await report(previous, settings);
      return;
    }

    if (!ledger.claim(command.id)) {
      return;
    }

    const result = await dispatch(command);
    await ledger.record(result);
    await report(result, settings);
  }
  catch (error) {
    // The commands are chained, so a throw here would reject the chain and silently swallow every command after it.
    await report(fail(command.id, 'SCRIPT_ERROR', messageOf(error)), settings);
  }
};

const post = async (result: Result, settings: Settings): Promise<Response> => {
  return await fetch(`http://${DEFAULT_HOST}:${String(settings.port)}/result`, {
    body: JSON.stringify(result),
    headers: {
      'Authorization': `Bearer ${settings.token}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
  });
};

const report = async (result: Result, settings: Settings): Promise<void> => {
  try {
    const response = await post(result, settings);
    // A rejected body leaves the caller waiting out the whole timeout, so say why in something small enough to land.
    if (!response.ok && result.ok) {
      const why = `The server rejected this result with HTTP ${String(response.status)}. `
        + 'It may be too large to deliver.';
      await post(fail(result.id, 'SCRIPT_ERROR', why), settings);
    }
  }
  catch {
    // Retrying could run it twice; the server's timeout covers it.
  }
};

export const loadSettings = async (): Promise<Settings | null> => {
  const token = await readLocal('token', isString);
  if (token === undefined || token === '') {
    return null;
  }
  return {
    port: validPort(await readLocal('port', isNumber)),
    token,
  };
};

// A corrupt stored port would build `http://127.0.0.1:NaN/` and fail forever, unrecoverably.
const validPort = (value: number | undefined): number => {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value < 65_536
    ? value
    : DEFAULT_PORT;
};

// One in-flight attempt: a second connect attaches its socket, then the first close detaches the emitter.
export const ensureConnected = async (): Promise<void> => {
  opening ??= (async () => {
    try {
      await attempt();
    }
    finally {
      opening = null;
    }
  })();
  await opening;
};

const attempt = async (): Promise<void> => {
  let settings = await loadSettings();

  // Once per page life: the alarm fires every 20s, and retrying there would respawn the host that often.
  if (settings === null && !hostAsked) {
    hostAsked = true;
    settings = await adoptFromHost();
  }

  if (settings === null) {
    disconnect();
    await setBadge('?', '#8a6d00');
    return;
  }
  if (!isConnected()) {
    connect(settings);
  }
};

const adoptFromHost = async (): Promise<Settings | null> => {
  const { outcome, settings } = await tokenFromHost();
  // Recorded so the popup can name the outstanding setup step rather than just saying "not set up".
  await browser.storage.local.set({ setupState: outcome });
  if (settings === null) {
    return null;
  }
  // Normalised before it is stored, not after: this path is the one that skips loadSettings.
  const adopted: Settings = {
    port: validPort(settings.port),
    token: settings.token,
  };
  await browser.storage.local.set(adopted);
  return adopted;
};

// Lets a cleared token retry the host without waiting for the page to be torn down.
export const resetHostAttempt = (): void => {
  hostAsked = false;
};
