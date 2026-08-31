import { createServer } from 'node:http';

import {
  COMMAND_TIMEOUT_MS,
  DEFAULT_HOST,
  DEFAULT_PORT,
  isCallBody,
  isResult,
} from '@lib/protocol';

import type { Command, JsonValue } from '@lib/protocol';
import type {
  IncomingMessage,
  Server,
  ServerResponse,
} from 'node:http';
import type { Credential } from './credential';
import type { CommandQueue } from './queue';

interface Options {
  commandTimeoutMs?: number;
  credential: Credential;
  host?: string;
  port?: number;
  queue: CommandQueue;
}

// A gif_creator export is the largest legitimate body by far: forty 800px frames, base64.
const MAX_BODY_BYTES = 32 * 1024 * 1024;

const EXTENSION_ORIGIN = 'moz-extension://';

export const createHttpServer = ({
  commandTimeoutMs = COMMAND_TIMEOUT_MS,
  credential,
  host = DEFAULT_HOST,
  port = DEFAULT_PORT,
  queue,
}: Options): {
  close: () => Promise<void>;
  listen: () => Promise<void>;
  server: Server;
} => {
  const server = createServer((req, res) => {
    // A client dropping mid-body rejects the iterator, which is routine: the event page suspends by design.
    void (async () => {
      try {
        await route(req, res, credential, queue, commandTimeoutMs);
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
  credential: Credential,
  queue: CommandQueue,
  commandTimeoutMs: number,
): Promise<void> => {
  const url = parseTarget(req.url);

  // A page cannot forge Origin, so a wrong one is conclusive. An absent one is not, and the token covers it.
  const origin = req.headers.origin;
  if (typeof origin === 'string' && !origin.startsWith(EXTENSION_ORIGIN)) {
    send(res, 403, { error: 'forbidden origin' });
    return;
  }

  // Every route needs the token: it is handed out by the native messaging host and nowhere else.
  if (!credential.verify(bearerFrom(req, url))) {
    send(res, 401, { error: 'unauthorized' });
    return;
  }

  await handleAuthed(req, res, url, queue, commandTimeoutMs);
};

// EventSource has no header API, so the stream authenticates by query parameter; loopback bounds the exposure.
const bearerFrom = (req: IncomingMessage, url: URL): string | null => {
  return url.pathname === '/events'
    ? url.searchParams.get('token')
    : (req.headers.authorization ?? '').replace(/^Bearer /i, '');
};

// Node always sets url on a server request; the type says otherwise because it is shared with the client.
export const parseTarget = (rawUrl: string | undefined): URL => {
  return new URL(rawUrl ?? '/', 'http://localhost');
};

const handleAuthed = async (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  queue: CommandQueue,
  commandTimeoutMs: number,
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

  // A follower forwarding a tool call it would otherwise have run against its own queue. See src/server/facade.ts.
  if (req.method === 'POST' && url.pathname === '/call') {
    const body = await readJson(req);
    if (!isCallBody(body)) {
      send(res, 400, { error: 'malformed call' });
      return;
    }
    const result = await queue.submit(body.sessionId, body.tool, body.args, commandTimeoutMs);
    send(res, 200, result);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    send(res, 200, {
      connected: queue.connected,
      depth: queue.depth,
    });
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
  // Held by identity so only this stream can detach. See CommandQueue.detach.
  const emit = (seq: number, command: Command): void => {
    res.write(`id: ${String(seq)}\ndata: ${JSON.stringify(command)}\n\n`);
  };
  // Keeps the client from calling the stream dead. It does not keep the event page alive.
  const ping = setInterval(() => {
    res.write(': ping\n\n');
  }, 15_000);

  // Registered before attach: attach emits synchronously, and a throw there would strand the queue.
  req.on('close', () => {
    clearInterval(ping);
    queue.detach(emit);
  });

  queue.attach(emit, Number.isFinite(lastEventId) ? lastEventId : 0);
};

const send = (res: ServerResponse, status: number, body: JsonValue): void => {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Length': Buffer.byteLength(payload),
    'Content-Type': 'application/json',
  });
  res.end(payload);
};

const readJson = async (req: IncomingMessage): Promise<JsonValue> => {
  const chunks: Buffer[] = [];
  let size = 0;
  // IncomingMessage is typed as yielding `any`; the runtime yields Buffers because nothing set an encoding.
  const body: AsyncIterable<Buffer> = req;
  for await (const buf of body) {
    size += buf.length;
    if (size > MAX_BODY_BYTES) {
      return null;
    }
    chunks.push(buf);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonValue;
  }
  catch {
    return null;
  }
};
