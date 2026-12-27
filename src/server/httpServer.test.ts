// @vitest-environment node
import {
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  type Command,
  isCommand,
  type JsonObject,
  type JsonValue,
} from '@lib/protocol';

import { present } from '@mocks/present';

import { Credential } from './credential';
import { createHttpServer, parseTarget } from './httpServer';
import { CommandQueue } from './queue';

interface ReceivedCommand {
  id: string;
  tool: string;
}

interface EventStream {
  close: () => Promise<void>;
  nextCommand: () => Promise<ReceivedCommand>;
  readUntil: (needle: string) => Promise<string>;
}

const EXTENSION_ORIGIN = 'moz-extension://11111111-2222-3333-4444-555555555555';

let dir: string;
let credential: Credential;
let queue: CommandQueue;
let http: ReturnType<typeof createHttpServer>;
let base: string;
let token: string;

beforeEach(async () => {
  const tempRoot = tmpdir();
  dir = mkdtempSync(join(tempRoot, 'claude-code-browser-bridge-http-'));
  credential = new Credential(dir);
  queue = new CommandQueue();

  http = createHttpServer({
    credential,
    port: 0,
    queue,
  });

  await http.listen();
  const listeningPortResult = listeningPort();
  base = `http://127.0.0.1:${String(listeningPortResult)}`;
  const text = join(dir, 'token');
  token = readFileSync(text, 'utf8').trim();
});

afterEach(async () => {
  await http.close();

  rmSync(dir, {
    force: true,
    recursive: true,
  });
});

const auth = (): Record<string, string> => {
  const record: Record<string, string> = { Authorization: `Bearer ${token}` };
  return record;
};

describe('auth', () => {
  it('refuses every route without a token, since no unauthenticated one is left', async () => {
    const items = [
      '/health',
      '/events',
      '/result',
      '/call',
      '/pair',
    ];

    for (const path of items) {
      const response = await fetch(`${base}${path}`);
      expect(response.status).toBe(401);
    }
  });

  it('refuses a token that is not the real one', async () => {
    const response = await fetch(`${base}/health`, { headers: { Authorization: 'Bearer wrong' } });
    expect(response.status).toBe(401);
  });

  it('rejects a request claiming a non-extension origin', async () => {
    const response = await fetch(`${base}/health`, {
      headers: {
        ...auth(),
        Origin: 'https://evil.example',
      },
    });
    expect(response.status).toBe(403);
  });

  it('lets an extension origin through', async () => {
    const response = await fetch(`${base}/health`, {
      headers: {
        ...auth(),
        Origin: EXTENSION_ORIGIN,
      },
    });
    expect(response.status).toBe(200);
  });

  it('has no pairing route to hand a credential out on', async () => {
    const response = await fetch(`${base}/pair`, {
      body: JSON.stringify({ code: '000000' }),
      headers: {
        ...auth(),
        'Content-Type': 'application/json',
        'Origin': EXTENSION_ORIGIN,
      },
      method: 'POST',
    });
    expect(response.status).toBe(404);
  });
});

describe('routes', () => {
  it('reports health', async () => {
    const response = await fetch(`${base}/health`, { headers: auth() });

    const body = response.json();

    await expect(body).resolves.toEqual({
      connected: false,
      depth: 0,
    });
  });

  it('404s an unknown path', async () => {
    const response = await fetch(`${base}/nope`, { headers: auth() });
    expect(response.status).toBe(404);
  });

  it('rejects a malformed result body', async () => {
    const response = await fetch(`${base}/result`, {
      body: 'not json',
      headers: {
        ...auth(),
        'Content-Type': 'application/json',
      },
      method: 'POST',
    });
    expect(response.status).toBe(400);
  });

  it('reports that an unknown result id was not accepted', async () => {
    const response = await fetch(`${base}/result`, {
      body: JSON.stringify({
        data: null,
        id: 'ghost',
        ok: true,
      }),
      headers: {
        ...auth(),
        'Content-Type': 'application/json',
      },
      method: 'POST',
    });
    const body = response.json();
    await expect(body).resolves.toEqual({ accepted: false });
  });
});

describe('command round trip', () => {
  it('carries a command down the stream and a result back up', async () => {
    const stream = await fetch(`${base}/events?token=${token}`);
    const reader = present(stream.body).getReader();
    const decoder = new TextDecoder();

    const pending = queue.submit('session-1', 'browser_tabs', {}, 5000);

    let buffer = '';
    let command: ReceivedCommand
      | undefined;

    while (command === undefined) {
      const { value } = await reader.read();
      buffer += decoder.decode(value, { stream: true });
      const match = /^data: (.+)$/m.exec(buffer);

      if (match?.[1] !== undefined) {
        command = commandFrom(match[1]);
      }
    }

    expect(command.tool).toBe('browser_tabs');
    expect(buffer).toContain('retry:');
    expect(buffer).toMatch(/^id: 1$/m);

    await fetch(`${base}/result`, {
      body: JSON.stringify({
        data: [{ id: 7 }],
        id: command.id,
        ok: true,
      }),
      headers: {
        ...auth(),
        'Content-Type': 'application/json',
      },
      method: 'POST',
    });

    await expect(pending).resolves.toMatchObject({
      data: [{ id: 7 }],
      ok: true,
    });

    await reader.cancel();
  });

  it('carries a follower call down the same stream and answers it directly', async () => {
    const stream = await fetch(`${base}/events?token=${token}`);
    const reader = present(stream.body).getReader();
    const decoder = new TextDecoder();

    const called = fetch(`${base}/call`, {
      body: JSON.stringify({
        args: {},
        sessionId: 'follower-1',
        tool: 'browser_tabs',
      }),
      headers: {
        ...auth(),
        'Content-Type': 'application/json',
      },
      method: 'POST',
    });

    let buffer = '';
    let command: Command | undefined;

    while (command === undefined) {
      const { value } = await reader.read();
      buffer += decoder.decode(value, { stream: true });
      const match = /^data: (.+)$/m.exec(buffer);

      if (match?.[1] !== undefined) {
        command = commandFrom(match[1]);
      }
    }

    expect(command.sessionId).toBe('follower-1');

    await fetch(`${base}/result`, {
      body: JSON.stringify({
        data: [{ id: 9 }],
        id: command.id,
        ok: true,
      }),
      headers: {
        ...auth(),
        'Content-Type': 'application/json',
      },
      method: 'POST',
    });

    const response = await called;
    expect(response.status).toBe(200);

    const body = response.json();

    await expect(body).resolves.toMatchObject({
      data: [{ id: 9 }],
      ok: true,
    });

    await reader.cancel();
  });

  it('rejects a malformed call body', async () => {
    const response = await fetch(`${base}/call`, {
      body: 'not json',
      headers: {
        ...auth(),
        'Content-Type': 'application/json',
      },
      method: 'POST',
    });
    expect(response.status).toBe(400);
  });
});

const openEvents = async (headers: Record<string, string> = {}): Promise<EventStream> => {
  const controller = new AbortController();
  const response = await fetch(`${base}/events?token=${token}`, {
    headers,
    signal: controller.signal,
  });
  const reader = present(response.body).getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let cursor = 0;

  const pump = async (): Promise<void> => {
    const { done, value } = await reader.read();

    if (done) {
      throw new Error('stream ended before the expected frame arrived');
    }

    buffer += decoder.decode(value, { stream: true });
  };

  const result: EventStream = {
    close: async () => {
      controller.abort();
      await settle();
    },

    nextCommand: async () => {
      for (;;) {
        const match = /^data: (.+)$/m.exec(buffer.slice(cursor));

        if (match?.[1] !== undefined) {
          cursor += match.index + match[0].length;
          return commandFrom(match[1]);
        }

        await pump();
      }
    },

    readUntil: async (needle: string) => {
      while (!buffer.includes(needle)) {
        await pump();
      }

      return buffer;
    },
  };
  return result;
};

const commandFrom = (json: string): Command => {
  const parsed: unknown = JSON.parse(json);

  if (!isCommand(parsed)) {
    throw new Error(`not a command: ${json}`);
  }

  return parsed;
};

const listeningPort = (): number => {
  const address = http.server.address();

  if (address === null || typeof address === 'string') {
    throw new Error('the server is not listening on a port');
  }

  return address.port;
};

const settle = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
};

const health = async (): Promise<JsonValue> => {
  const response = await fetch(`${base}/health`, { headers: auth() });
  return await response.json() as JsonValue;
};

const postResult = async (body: JsonValue): Promise<Response> => {
  return await fetch(`${base}/result`, {
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: {
      ...auth(),
      'Content-Type': 'application/json',
    },
    method: 'POST',
  });
};

const raw = async (request: string, cutOff = false): Promise<string> => {
  const socket = connect(listeningPort(), '127.0.0.1');

  await new Promise((resolve) => {
    socket.once('connect', resolve);
  });

  socket.write(request);
  let received = '';

  socket
    .on('data', (chunk: Buffer) => {
      received += chunk.toString('utf8');
    });

  if (cutOff) {
    await settle();
    socket.destroy();
    return received;
  }

  await new Promise((resolve) => {
    socket.once('close', resolve);
    socket.once('error', resolve);
    socket.end();
  });

  return received;
};

describe('two streams at once', () => {
  it('lets an older stream close without silencing the one that took over', async () => {
    const first = await openEvents();
    const second = await openEvents();

    await first.close();

    const nextHealth = await health();
    expect(nextHealth).toMatchObject({ connected: true });
    const pending = queue.submit('session-1', 'browser_tabs', {}, 5000);
    const command = await second.nextCommand();
    expect(command.tool).toBe('browser_tabs');

    await postResult({
      data: [],
      id: command.id,
      ok: true,
    });

    await expect(pending).resolves.toMatchObject({ ok: true });
    await second.close();
  });

  it('reports disconnected once the live stream goes, and holds the command for the next one', async () => {
    const stream = await openEvents();
    await stream.close();

    const nextHealth = await health();
    expect(nextHealth).toMatchObject({ connected: false });
    const pending = queue.submit('session-1', 'browser_tabs', {}, 5000);
    const laterHealth = await health();
    expect(laterHealth).toMatchObject({ depth: 1 });

    const reopened = await openEvents();
    const command = await reopened.nextCommand();

    await postResult({
      data: [],
      id: command.id,
      ok: true,
    });

    await expect(pending).resolves.toMatchObject({ ok: true });
    await reopened.close();
  });
});

describe('resume', () => {
  it('replays only what the client has not already seen', async () => {
    const first = queue.submit('session-1', 'browser_snapshot', {}, 5000);
    const second = queue.submit('session-1', 'browser_tabs', {}, 5000);

    const stream = await openEvents({ 'Last-Event-ID': '1' });
    const command = await stream.nextCommand();

    expect(command.tool).toBe('browser_tabs');

    await postResult({
      data: [],
      id: command.id,
      ok: true,
    });

    await expect(second).resolves.toMatchObject({ ok: true });
    const nextHealth = await health();
    expect(nextHealth).toMatchObject({ depth: 1 });
    await stream.close();

    queue.drain();
    await expect(first).resolves.toMatchObject({ error: { code: 'EXTENSION_UNREACHABLE' } });
  });

  it('replays everything when the Last-Event-ID makes no sense', async () => {
    const pending = queue.submit('session-1', 'browser_snapshot', {}, 5000);

    const stream = await openEvents({ 'Last-Event-ID': 'not-a-number' });
    const command = await stream.nextCommand();

    expect(command.tool).toBe('browser_snapshot');

    await postResult({
      data: [],
      id: command.id,
      ok: true,
    });

    await expect(pending).resolves.toMatchObject({ ok: true });
    await stream.close();
  });
});

describe('result validation', () => {
  it('accepts a failure result that carries a proper error', async () => {
    const pending = queue.submit('session-1', 'browser_click', {}, 5000);
    const stream = await openEvents();
    const command = await stream.nextCommand();

    const response = await postResult({
      error: {
        code: 'STALE_REF',
        message: 'e12 is gone',
      },
      id: command.id,
      ok: false,
    });

    const body = response.json();
    await expect(body).resolves.toEqual({ accepted: true });

    await expect(pending).resolves.toMatchObject({
      error: { code: 'STALE_REF' },
      ok: false,
    });

    await stream.close();
  });

  it.each([
    ['no error object', {
      id: 'x',
      ok: false,
    }],
    ['an error with no code', {
      error: { message: 'why' },
      id: 'x',
      ok: false,
    }],
    ['an error with no message', {
      error: { code: 'TIMEOUT' },
      id: 'x',
      ok: false,
    }],
    ['no id', {
      data: null,
      ok: true,
    }],
    ['no ok flag', {
      data: null,
      id: 'x',
    }],
  ])('rejects a result with %s', async (_label, body) => {
    const posted = await postResult(body);
    expect(posted.status).toBe(400);
  });

  it('rejects a body that is valid JSON but not an object', async () => {
    const posted = await postResult('42');
    expect(posted.status).toBe(400);
  });

  it('rejects a body past the cap without reading it all into memory', async () => {
    const oversized = JSON.stringify({
      data: 'x'.repeat(33 * 1024 * 1024),
      id: 'big',
      ok: true,
    });

    const posted = await postResult(oversized);
    expect(posted.status).toBe(400);
  });

  it('accepts a body the size a gif export reaches, which the old cap refused', async () => {
    const exported = JSON.stringify({
      data: 'x'.repeat(12 * 1024 * 1024),
      id: 'gif',
      ok: true,
    });

    const posted = await postResult(exported);
    expect(posted.status).toBe(200);
  });
});

describe('resilience', () => {
  it('survives a POST the client abandons mid-body', async () => {
    await raw(
      `POST /result HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${token}\r\n`
      + 'Content-Type: application/json\r\nContent-Length: 200\r\n\r\n{"id":"partial"',
      true,
    );

    const nextHealth = await health();
    expect(nextHealth).toMatchObject({ connected: false });
  });

  it('survives a command that cannot be serialised, keeping the stream for the next one', async () => {
    const cyclic: JsonObject = {};
    cyclic.self = cyclic;

    const pending = queue.submit('session-1', 'browser_tabs', cyclic, 500);
    const stream = await openEvents();

    await expect(pending).resolves.toMatchObject({ ok: false });
    const nextHealth = health();
    await expect(nextHealth).resolves.toMatchObject({ connected: true });

    await stream.close();
  });

  it('closes the response rather than trying to head it twice when the stream fails after its headers', async () => {
    class BrokenQueue extends CommandQueue {
      override attach(): void {
        throw new Error('the socket went away mid-attach');
      }
    }

    const broken = createHttpServer({
      credential,
      port: 0,
      queue: new BrokenQueue(),
    });
    await broken.listen();
    const address = broken.server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;

    const response = await fetch(`http://127.0.0.1:${String(port)}/events?token=${token}`);
    await response.text();

    expect(response.status).toBe(200);
    await broken.close();
  });

  it('survives a malformed Host header', async () => {
    await raw('GET /health HTTP/1.1\r\nHost: [not-a-host\r\nConnection: close\r\n\r\n');

    const nextHealth = health();
    await expect(nextHealth).resolves.toMatchObject({ depth: 0 });
  });

  it('survives a request line that is not a URL it can parse', async () => {
    await raw('GET //%%zz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');

    const nextHealth = health();
    await expect(nextHealth).resolves.toMatchObject({ depth: 0 });
  });
});

describe('the keepalive frame', () => {
  it('sends a comment frame every fifteen seconds so nothing calls the stream dead', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    try {
      const stream = await openEvents();

      await vi.advanceTimersByTimeAsync(15_000);

      const until = stream.readUntil(': ping');
      await expect(until).resolves.toContain(': ping');
      await stream.close();
    }
    finally {
      vi.useRealTimers();
    }
  });
});

describe('parseTarget', () => {
  it('keeps the path and query', () => {
    const url = parseTarget('/events?token=abc');

    expect(url.pathname).toBe('/events');
    const found = url.searchParams.get('token');
    expect(found).toBe('abc');
  });

  it('falls back to root when Node hands us no url', () => {
    expect(parseTarget(undefined).pathname).toBe('/');
  });
});
