import { createServer } from 'node:http';

import { DEFAULT_HOST, DEFAULT_PORT } from '@shared';

import type { Command, Result } from '@shared';
import type {
  IncomingMessage,
  Server,
  ServerResponse,
} from 'node:http';
import type { Pairing } from './pairing';
import type { CommandQueue } from './queue';

interface Options {
  host?: string;
  pairing: Pairing;
  port?: number;
  queue: CommandQueue;
}

const MAX_BODY_BYTES = 8 * 1024 * 1024;

const EXTENSION_ORIGIN = 'moz-extension://';

export const createHttpServer = ({
  host = DEFAULT_HOST,
  pairing,
  port = DEFAULT_PORT,
  queue,
}: Options): {
  close: () => Promise<void>;
  listen: () => Promise<void>;
  server: Server;
} => {
  const server = createServer((req, res) => {
    // A client dropping mid-body rejects the body iterator, and that is routine here — the event
    // page is suspended by design. Unhandled it would end the process.
    void (async () => {
      try {
        await route(req, res, pairing, queue);
      }
      catch {
        if (res.headersSent) {
          res.end();
          return;
        }
        send(res, 400, { error: 'bad request' });
      }
    })();
  });

  return {
    close: () => {
      return new Promise<void>((resolve) => {
        queue.drain();
        server.close(() => {
          resolve();
        });
        // The SSE stream never ends on its own, and close() waits for open connections.
        server.closeAllConnections();
      });
    },

    listen: () => {
      return new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve();
        });
      });
    },

    server,
  };
};

const route = async (
  req: IncomingMessage,
  res: ServerResponse,
  pairing: Pairing,
  queue: CommandQueue,
): Promise<void> => {
  const url = parseTarget(req.url);

  // A page cannot forge Origin, so a wrong one is conclusive. An *absent* one is not: `<img src>`
  // and non-browser clients send none, and those are already covered by the token.
  const origin = req.headers.origin;
  if (typeof origin === 'string' && !origin.startsWith(EXTENSION_ORIGIN)) {
    send(res, 403, { error: 'forbidden origin' });
    return;
  }

  // The one route reachable without a token, so also the one where an absent Origin is not good
  // enough: only a browser extension has any business asking for a credential.
  if (req.method === 'POST' && url.pathname === '/pair') {
    if (!origin?.startsWith(EXTENSION_ORIGIN)) {
      send(res, 403, { error: 'pairing requires an extension origin' });
      return;
    }
    await handlePair(req, res, pairing);
    return;
  }

  if (!pairing.verify(bearerFrom(req, url))) {
    send(res, 401, { error: 'unauthorized' });
    return;
  }

  await handleAuthed(req, res, url, queue);
};

/** EventSource has no header API, so the stream authenticates by query parameter. Loopback-only
 * bounds the exposure: no proxy, referrer or access log to leak it to. */
const bearerFrom = (req: IncomingMessage, url: URL): string | null => {
  return url.pathname === '/events'
    ? url.searchParams.get('token')
    : (req.headers.authorization ?? '').replace(/^Bearer /i, '');
};

/**
 * Node always sets `url` on a server request; the type says otherwise because it is shared with the
 * client side. Exported so that impossible-but-typed case is reachable from a test rather than
 * sitting there as a branch nothing can execute.
 *
 * The base is fixed because only the path and query are used, and deriving it from the Host header
 * let a malformed one throw before the request was even authenticated.
 */
export const parseTarget = (rawUrl: string | undefined): URL => {
  return new URL(rawUrl ?? '/', 'http://localhost');
};

/**
 * Three distinct states, all of them reachable, and the old message conflated two: a request
 * arriving after pairing already succeeded was reported as a wrong code pointing at a code that no
 * longer exists.
 */
const pairingFailure = (pairing: Pairing): string => {
  const current = pairing.currentCode();
  if (current === null) {
    return '[claude-firefox] Pairing request, but this server is already paired. '
      + 'Restart it to pair a different browser.';
  }
  if (pairing.lockedFor() > 0) {
    return `[claude-firefox] Too many pairing attempts. New code: ${current} (retry in 30s)`;
  }
  return `[claude-firefox] Wrong pairing code. Current code: ${current}`;
};

const handlePair = async (req: IncomingMessage, res: ServerResponse, pairing: Pairing): Promise<void> => {
  const locked = pairing.lockedFor();
  if (locked > 0) {
    send(res, 429, { error: 'too many attempts', retryInMs: locked });
    return;
  }

  const body = await readJson(req);
  const token = pairing.redeem(typeof body?.code === 'string' ? body.code : '');

  if (token === null) {
    // Reprint: the usual reason for a wrong code is a stale one on screen.
    console.error(pairingFailure(pairing));
    send(res, 401, { error: 'invalid code' });
    return;
  }

  console.error('[claude-firefox] Browser paired.');
  send(res, 200, { token });
};

const handleAuthed = async (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  queue: CommandQueue,
): Promise<void> => {
  if (req.method === 'GET' && url.pathname === '/events') {
    openStream(req, res, queue);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/result') {
    const body = await readJson(req);
    if (!isResult(body)) {
      send(res, 400, { error: 'malformed result' });
      return;
    }
    send(res, 200, { accepted: queue.settle(body) });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    send(res, 200, { connected: queue.connected, depth: queue.depth });
    return;
  }

  send(res, 404, { error: 'not found' });
};

const openStream = (req: IncomingMessage, res: ServerResponse, queue: CommandQueue): void => {
  res.writeHead(200, {
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'Content-Type': 'text/event-stream',
  });
  // Tell EventSource to come back fast; the event page is suspended often and by design.
  res.write('retry: 1000\n\n');

  const lastEventId = Number.parseInt(String(req.headers['last-event-id'] ?? ''), 10);
  // Held by identity so only this stream can detach — see CommandQueue.detach.
  const emit = (seq: number, command: Command): void => {
    res.write(`id: ${String(seq)}\ndata: ${JSON.stringify(command)}\n\n`);
  };
  // Keeps the client from calling the stream dead. It does not keep the event page alive.
  const ping = setInterval(() => {
    res.write(': ping\n\n');
  }, 15_000);

  // Both registered before attach: attach emits synchronously, and a throw there would otherwise
  // leave the queue bound to a response nobody will ever detach.
  req.on('close', () => {
    clearInterval(ping);
    queue.detach(emit);
  });

  queue.attach(emit, Number.isFinite(lastEventId) ? lastEventId : 0);
};

const send = (res: ServerResponse, status: number, body: unknown): void => {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Length': Buffer.byteLength(payload),
    'Content-Type': 'application/json',
  });
  res.end(payload);
};

const readJson = async (req: IncomingMessage): Promise<Record<string, unknown> | null> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) {
      return null;
    }
    chunks.push(buf);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : null;
  }
  catch {
    return null;
  }
};

const isResult = (value: Record<string, unknown> | null): value is Result & Record<string, unknown> => {
  if (value === null || typeof value.id !== 'string' || typeof value.ok !== 'boolean') {
    return false;
  }
  // Unchecked, `ok: false` without an error object makes toContent read `.code` off undefined and
  // the model receives a TypeError as its tool output.
  if (value.ok) {
    return true;
  }
  const error = value.error as { code?: unknown; message?: unknown }
    | undefined;
  return typeof error?.code === 'string' && typeof error.message === 'string';
};
