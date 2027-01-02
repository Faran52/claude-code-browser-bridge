import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';

import {
  type Command,
  COMMAND_TIMEOUT_MS,
  DEFAULT_HOST,
  DEFAULT_PORT,
  isCallBody,
  isResult,
  type JsonValue,
} from '@lib/protocol';

import type { Credential } from './credential';
import type { CommandQueue } from './queue';

interface Options {
  commandTimeoutMs?: number;
  credential: Credential;
  host?: string;
  port?: number;
  queue: CommandQueue;
}

interface HttpServer {
  close: () => Promise<void>;
  listen: () => Promise<void>;
  server: Server;
}

const HEARTBEAT_MS = 15_000;

// Long enough for answers already written to reach a client on the same machine.
const FLUSH_MS = 50;

const STATUS = {
  ok: 200,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
} as const;

// A gif_creator export is the largest legitimate body by far: forty 800px frames, base64.
const MAX_BODY_BYTES = 33_554_432;

const EXTENSION_ORIGIN = 'moz-extension://';

export const createHttpServer = ({
  commandTimeoutMs = COMMAND_TIMEOUT_MS,
  credential,
  host = DEFAULT_HOST,
  port = DEFAULT_PORT,
  queue,
}: Options): HttpServer => {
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

        send(res, STATUS.badRequest, { error: 'bad request' });
      }
    })();
  });

  const result: HttpServer = {
    close: () => {
      return new Promise<void>((resolve) => {
        queue.drain();

        server
          .close(() => {
            resolve();
          });

        // The SSE stream never ends on its own. One turn later, so the drained answers leave first.
        setTimeout(() => {
          server.closeAllConnections();
        }, FLUSH_MS).unref();
      });
    },

    listen: () => {
      return new Promise<void>((resolve, reject) => {
        server.once('error', reject);

        server
          .listen(port, host, () => {
            server.off('error', reject);
            resolve();
          });
      });
    },

    server,
  };
  return result;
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
  const { origin } = req.headers;

  if (typeof origin === 'string' && !origin.startsWith(EXTENSION_ORIGIN)) {
    send(res, STATUS.forbidden, { error: 'forbidden origin' });
    return;
  }

  // Every route needs the token: it is handed out by the native messaging host and nowhere else.
  const bearer = bearerFrom(req, url);

  if (!credential.verify(bearer)) {
    send(res, STATUS.unauthorized, { error: 'unauthorized' });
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
  return new URL(rawUrl ?? '', 'http://localhost');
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
      send(res, STATUS.badRequest, { error: 'malformed result' });
      return;
    }

    send(res, STATUS.ok, { accepted: queue.settle(body) });
    return;
  }

  // A follower forwarding a tool call it would otherwise have run against its own queue. See src/server/facade.ts.
  if (req.method === 'POST' && url.pathname === '/call') {
    const body = await readJson(req);

    if (!isCallBody(body)) {
      send(res, STATUS.badRequest, { error: 'malformed call' });
      return;
    }

    const result = await queue.submit(body.sessionId, body.tool, body.args, commandTimeoutMs);
    send(res, STATUS.ok, result);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    send(res, STATUS.ok, {
      connected: queue.connected,
      depth: queue.depth,
    });

    return;
  }

  send(res, STATUS.notFound, { error: 'not found' });
};

const openStream = (req: IncomingMessage, res: ServerResponse, queue: CommandQueue): void => {
  res.writeHead(STATUS.ok, {
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'Content-Type': 'text/event-stream',
  });

  // Tell EventSource to come back fast; the event page is suspended often and by design.
  res.write('retry: 1000\n\n');

  // Held by identity so only this stream can detach. See CommandQueue.detach.
  const emit = (command: Command): void => {
    res.write(`data: ${JSON.stringify(command)}\n\n`);
  };

  // Keeps the client from calling the stream dead. It does not keep the event page alive.
  const ping = setInterval(() => {
    res.write(': ping\n\n');
  }, HEARTBEAT_MS);

  // Registered before attach: attach emits synchronously, and a throw there would strand the queue.
  req
    .on('close', () => {
      clearInterval(ping);
      queue.detach(emit);
    });

  queue.attach(emit);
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

  let parsed: JsonValue = null;

  try {
    const text = Buffer.concat(chunks).toString('utf8');
    parsed = JSON.parse(text) as JsonValue;
  }
  catch {
    // Not JSON, so it reads as null, which every route refuses.
  }

  return parsed;
};
