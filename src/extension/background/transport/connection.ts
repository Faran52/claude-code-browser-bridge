// The SSE stream and the badge. EventSource replays Last-Event-ID itself, so resume is the spec's job.

import {
  type Command,
  DEFAULT_HOST,
  DEFAULT_PORT,
  fail,
  isCommand,
  type JsonValue,
  MAX_PORT,
  messageOf,
  type Result,
} from '@lib/protocol';

import {
  isNumber,
  isString,
  readLocal,
} from '../../storage';
import { dispatch } from '../router';

import { tokenFromHost } from './nativeToken';
import { createLedger } from './replay';

export interface Settings {
  port: number;
  token: string;
}

let stream: EventSource | null = null;
let opening: Promise<void> | null = null;
const ledger = createLedger();

// Commands arrive in bursts on replay; running them concurrently would reorder a click and a type.
let queue: Promise<void> = Promise.resolve();

// The server refused the stored token. Trying the same one again would fail forever, so the host is asked instead.
let rejected = false;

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

  source
    .addEventListener('message', (event: MessageEvent<string>) => {
      queue = (async () => {
        await queue;
        await handle(event.data, settings);
      })();
    });

  source
    .addEventListener('open', () => {
      rejected = false;
      void setBadge('', '#00a67d');
    });

  source
    .addEventListener('error', () => {
      // A server that is merely away leaves the stream reconnecting. Only a refusal closes it.
      rejected = source.readyState === EventSource.CLOSED;
      void setBadge('!', '#d13212');
    });
};

// A stream line may be truncated or not JSON at all, and `null` spares every caller its own try.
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

    // Its caller has already been told it failed, and may have asked again.
    if (Date.now() > command.expiresAt) {
      return;
    }

    await ledger.begin(command.id);
    const result = await dispatch(command);
    await ledger.record(result);
    await report(result, settings);
  }
  catch (error) {
    // The commands are chained, so a throw here would reject the chain and silently swallow every command after it.
    const errorMessage = messageOf(error);
    await report(fail(command.id, 'SCRIPT_ERROR', errorMessage), settings);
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

  const local = await readLocal('port', isNumber);
  const result: Settings | null = {
    port: validPort(local),
    token,
  };
  return result;
};

// A corrupt stored port would build `http://127.0.0.1:NaN/` and fail forever, unrecoverably.
const validPort = (value: number | undefined): number => {
  const isPort = value !== undefined && Number.isInteger(value) && value > 0 && value <= MAX_PORT;
  return isPort ? value : DEFAULT_PORT;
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
  if (isConnected()) {
    return;
  }

  const stored = rejected ? null : await loadSettings();
  const settings = stored ?? await adoptFromHost();

  if (settings === null) {
    disconnect();
    await setBadge('?', '#8a6d00');
    return;
  }

  connect(settings);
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
