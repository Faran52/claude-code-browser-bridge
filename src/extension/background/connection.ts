// The SSE stream to the server, and the badge that reflects its state. EventSource reconnects and
// replays Last-Event-ID itself, so resume is the spec's job rather than ours.

import { DEFAULT_HOST, DEFAULT_PORT } from '@shared';

import { tokenFromHost } from './nativeToken';
import { createLedger } from './replay';
import { dispatch } from './router';

import type { Command, Result } from '@shared';

export interface Settings {
  port: number;
  token: string;
}

let stream: EventSource | null = null;
let opening: Promise<void> | null = null;
const ledger = createLedger();

/** Commands arrive in bursts on replay; running them concurrently would reorder a click and a type. */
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

export const handle = async (raw: string, settings: Settings): Promise<void> => {
  let command: Command;
  try {
    command = JSON.parse(raw) as Command;
  }
  catch {
    return;
  }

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
};

const report = async (result: Result, settings: Settings): Promise<void> => {
  try {
    await fetch(`http://${DEFAULT_HOST}:${String(settings.port)}/result`, {
      body: JSON.stringify(result),
      headers: { 'Authorization': `Bearer ${settings.token}`, 'Content-Type': 'application/json' },
      method: 'POST',
    });
  }
  catch {
    // Retrying could run it twice; the server's timeout covers it.
  }
};

export const loadSettings = async (): Promise<Settings | null> => {
  const stored = await browser.storage.local.get(['token', 'port']) as { port?: number; token?: string };
  if (stored.token === undefined || stored.token === '') {
    return null;
  }
  return { port: validPort(stored.port), token: stored.token };
};

/** A corrupt stored port would build `http://127.0.0.1:NaN/` and fail forever, unrecoverably. */
const validPort = (value: unknown): number => {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value < 65_536
    ? value
    : DEFAULT_PORT;
};

/**
 * One in-flight attempt, shared by every caller: two concurrent `connect`s would leave the second
 * socket attached and then have the first one's close detach the server's live emitter.
 */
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

  // Once per page life: the alarm fires every 20s, and retrying there would respawn the host that
  // often.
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
  const fromHost = await tokenFromHost();
  if (fromHost !== null) {
    await browser.storage.local.set({ port: fromHost.port, token: fromHost.token });
  }
  return fromHost;
};

/** Lets a fresh pairing retry the host without waiting for the page to be torn down. */
export const resetHostAttempt = (): void => {
  hostAsked = false;
};
