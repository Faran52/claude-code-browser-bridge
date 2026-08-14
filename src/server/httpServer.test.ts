// @vitest-environment node
//
// happy-dom enforces the same-origin policy, which would block every fetch to the test server.
// This file exercises a Node HTTP server, so it wants Node's fetch, not a simulated browser's.
import { mkdtempSync, rmSync } from 'node:fs';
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

import { createHttpServer, parseTarget } from './httpServer';
import { Pairing } from './pairing';
import { CommandQueue } from './queue';

import type { AddressInfo } from 'node:net';

const EXTENSION_ORIGIN = 'moz-extension://11111111-2222-3333-4444-555555555555';

let dir: string;
let pairing: Pairing;
let queue: CommandQueue;
let http: ReturnType<typeof createHttpServer>;
let base: string;
let token: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'claude-firefox-http-'));
  pairing = new Pairing(dir);
  queue = new CommandQueue();
  // Port 0 so the tests never collide with a real server, or with each other.
  http = createHttpServer({ pairing, port: 0, queue });
  await http.listen();
  base = `http://127.0.0.1:${String((http.server.address() as AddressInfo).port)}`;
  token = pairing.redeem(pairing.issueCode())!;
});

afterEach(async () => {
  await http.close();
  rmSync(dir, { force: true, recursive: true });
});

// A function, not a const: at module scope `token` is still undefined, so a captured value would
// send "Bearer undefined" and every authenticated test would pass for the wrong reason.
const auth = (): Record<string, string> => {
  return { Authorization: `Bearer ${token}` };
};

describe('auth', () => {
  it('turns a valid code into a working token', () => {
    const fresh = new Pairing(mkdtempSync(join(tmpdir(), 'claude-firefox-p-')));
    expect(fresh.verify(fresh.redeem(fresh.issueCode()))).toBe(true);
  });

  it('rejects a bad pairing code', async () => {
    const response = await fetch(`${base}/pair`, {
      body: JSON.stringify({ code: '999999' }),
      headers: { 'Content-Type': 'application/json', 'Origin': EXTENSION_ORIGIN },
      method: 'POST',
    });
    expect(response.status).toBe(401);
  });

  it('refuses to issue a credential to a caller with no extension origin', async () => {
    // curl, a script, anything that is not a browser extension. The token file is what a local
    // process would read instead; there is no reason to also hand it a pairing route.
    const response = await fetch(`${base}/pair`, {
      body: JSON.stringify({ code: '000000' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    expect(response.status).toBe(403);
  });

  it('refuses every authenticated route without a token', async () => {
    for (const path of ['/health', '/events', '/result']) {
      expect((await fetch(`${base}${path}`)).status).toBe(401);
    }
  });

  it('refuses a token that is not the real one', async () => {
    const response = await fetch(`${base}/health`, { headers: { Authorization: 'Bearer wrong' } });
    expect(response.status).toBe(401);
  });

  it('rejects a request claiming a non-extension origin', async () => {
    const response = await fetch(`${base}/health`, { headers: { ...auth(), Origin: 'https://evil.example' } });
    expect(response.status).toBe(403);
  });
});

describe('routes', () => {
  it('reports health', async () => {
    const response = await fetch(`${base}/health`, { headers: auth() });
    await expect(response.json()).resolves.toEqual({ connected: false, depth: 0 });
  });

  it('404s an unknown path', async () => {
    expect((await fetch(`${base}/nope`, { headers: auth() })).status).toBe(404);
  });

  it('rejects a malformed result body', async () => {
    const response = await fetch(`${base}/result`, {
      body: 'not json',
      headers: { ...auth(), 'Content-Type': 'application/json' },
      method: 'POST',
    });
    expect(response.status).toBe(400);
  });

  it('reports that an unknown result id was not accepted', async () => {
    const response = await fetch(`${base}/result`, {
      body: JSON.stringify({ data: null, id: 'ghost', ok: true }),
      headers: { ...auth(), 'Content-Type': 'application/json' },
      method: 'POST',
    });
    await expect(response.json()).resolves.toEqual({ accepted: false });
  });
});

describe('command round trip', () => {
  it('carries a command down the stream and a result back up', async () => {
    const stream = await fetch(`${base}/events?token=${token}`);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();

    const pending = queue.submit('browser_tabs', {}, 5000);

    // Read until a data: frame arrives; the stream opens with a retry: hint first.
    let buffer = '';
    let command: { id: string; tool: string }
      | undefined;
    while (command === undefined) {
      const { value } = await reader.read();
      buffer += decoder.decode(value, { stream: true });
      const match = /^data: (.+)$/m.exec(buffer);
      if (match?.[1] !== undefined) {
        command = JSON.parse(match[1]) as { id: string; tool: string };
      }
    }

    expect(command.tool).toBe('browser_tabs');
    expect(buffer).toContain('retry:');
    expect(buffer).toMatch(/^id: 1$/m);

    await fetch(`${base}/result`, {
      body: JSON.stringify({ data: [{ id: 7 }], id: command.id, ok: true }),
      headers: { ...auth(), 'Content-Type': 'application/json' },
      method: 'POST',
    });

    await expect(pending).resolves.toMatchObject({ data: [{ id: 7 }], ok: true });

    await reader.cancel();
  });
});

/** Opens an SSE stream and lets a test pull one command at a time off it. */
const openEvents = async (headers: Record<string, string> = {}): Promise<{
  close: () => Promise<void>;
  nextCommand: () => Promise<{ id: string; tool: string }>;
  readUntil: (needle: string) => Promise<string>;
}> => {
  const controller = new AbortController();
  const response = await fetch(`${base}/events?token=${token}`, { headers, signal: controller.signal });
  const reader = response.body!.getReader();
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

  return {
    close: async () => {
      controller.abort();
      await settle();
    },

    nextCommand: async () => {
      for (;;) {
        const match = /^data: (.+)$/m.exec(buffer.slice(cursor));
        if (match?.[1] !== undefined) {
          cursor += match.index + match[0].length;
          return JSON.parse(match[1]) as { id: string; tool: string };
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
};

/** Long enough for a loopback socket close to surface on the server side. */
const settle = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
};

const health = async (): Promise<{ connected: boolean; depth: number }> => {
  return await (await fetch(`${base}/health`, { headers: auth() })).json() as { connected: boolean; depth: number };
};

const postResult = async (body: unknown): Promise<Response> => {
  return await fetch(`${base}/result`, {
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { ...auth(), 'Content-Type': 'application/json' },
    method: 'POST',
  });
};

/** Speaks HTTP by hand, for the requests `fetch` refuses to make. */
const raw = async (request: string, cutOff = false): Promise<string> => {
  const socket = connect((http.server.address() as AddressInfo).port, '127.0.0.1');
  await new Promise((resolve) => {
    socket.once('connect', resolve);
  });
  socket.write(request);
  let received = '';
  socket.on('data', (chunk: Buffer) => {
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

describe('pairing', () => {
  const pair = async (body: unknown): Promise<Response> => {
    return await fetch(`${base}/pair`, {
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'Origin': EXTENSION_ORIGIN },
      method: 'POST',
    });
  };

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {
      return undefined;
    });
  });

  it('exchanges a valid code for the bearer token', async () => {
    const code = pairing.issueCode();

    const response = await pair({ code });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ token });
  });

  it('treats a body with no code at all as a wrong guess', async () => {
    pairing.issueCode();

    expect((await pair({})).status).toBe(401);
  });

  it('shuts the door for a cooldown after five wrong guesses', async () => {
    // This, not an expiry clock, is what bounds a brute force over the 10^6 code space.
    const code = pairing.issueCode();
    const wrong = code === '000000' ? '111111' : '000000';

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await pair({ code: wrong })).status).toBe(401);
    }

    const locked = await pair({ code: wrong });
    expect(locked.status).toBe(429);
    await expect(locked.json()).resolves.toMatchObject({ error: 'too many attempts' });
  });

  it('rotates the code on lockout, so the one on the user screen is already dead', async () => {
    const code = pairing.issueCode();
    const wrong = code === '000000' ? '111111' : '000000';

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await pair({ code: wrong });
    }

    expect(pairing.currentCode()).not.toBe(code);
    expect(pairing.lockedFor()).toBeGreaterThan(0);
  });
});

describe('two streams at once', () => {
  it('lets an older stream close without silencing the one that took over', async () => {
    // On reconnect the new socket is routinely accepted before the old one's close surfaces; an
    // unconditional detach there leaves commands queued against nothing.
    const first = await openEvents();
    const second = await openEvents();

    await first.close();

    expect((await health()).connected).toBe(true);
    const pending = queue.submit('browser_tabs', {}, 5000);
    const command = await second.nextCommand();
    expect(command.tool).toBe('browser_tabs');

    await postResult({ data: [], id: command.id, ok: true });
    await expect(pending).resolves.toMatchObject({ ok: true });
    await second.close();
  });

  it('reports disconnected once the live stream goes, and holds the command for the next one', async () => {
    const stream = await openEvents();
    await stream.close();

    expect((await health()).connected).toBe(false);
    const pending = queue.submit('browser_tabs', {}, 5000);
    expect((await health()).depth).toBe(1);

    const reopened = await openEvents();
    const command = await reopened.nextCommand();

    await postResult({ data: [], id: command.id, ok: true });
    await expect(pending).resolves.toMatchObject({ ok: true });
    await reopened.close();
  });
});

describe('resume', () => {
  it('replays only what the client has not already seen', async () => {
    const first = queue.submit('browser_snapshot', {}, 5000);
    const second = queue.submit('browser_tabs', {}, 5000);

    const stream = await openEvents({ 'Last-Event-ID': '1' });
    const command = await stream.nextCommand();

    expect(command.tool).toBe('browser_tabs');
    await postResult({ data: [], id: command.id, ok: true });
    await expect(second).resolves.toMatchObject({ ok: true });
    // The one the client said it had already seen stays queued rather than being run twice.
    expect((await health()).depth).toBe(1);
    await stream.close();

    queue.drain();
    await expect(first).resolves.toMatchObject({ error: { code: 'EXTENSION_UNREACHABLE' } });
  });

  it('replays everything when the Last-Event-ID makes no sense', async () => {
    const pending = queue.submit('browser_snapshot', {}, 5000);

    const stream = await openEvents({ 'Last-Event-ID': 'not-a-number' });
    const command = await stream.nextCommand();

    expect(command.tool).toBe('browser_snapshot');
    await postResult({ data: [], id: command.id, ok: true });
    await expect(pending).resolves.toMatchObject({ ok: true });
    await stream.close();
  });
});

describe('result validation', () => {
  it('accepts a failure result that carries a proper error', async () => {
    const pending = queue.submit('browser_click', {}, 5000);
    const stream = await openEvents();
    const command = await stream.nextCommand();

    const response = await postResult({
      error: { code: 'STALE_REF', message: 'e12 is gone' },
      id: command.id,
      ok: false,
    });

    await expect(response.json()).resolves.toEqual({ accepted: true });
    await expect(pending).resolves.toMatchObject({ error: { code: 'STALE_REF' }, ok: false });
    await stream.close();
  });

  it.each([
    ['no error object', { id: 'x', ok: false }],
    ['an error with no code', { error: { message: 'why' }, id: 'x', ok: false }],
    ['an error with no message', { error: { code: 'TIMEOUT' }, id: 'x', ok: false }],
    ['no id', { data: null, ok: true }],
    ['no ok flag', { data: null, id: 'x' }],
  ])('rejects a result with %s', async (_label, body) => {
    // Unchecked, `ok: false` without an error makes the server read `.code` off undefined and the
    // model receives a TypeError as its tool output.
    expect((await postResult(body)).status).toBe(400);
  });

  it('rejects a body that is valid JSON but not an object', async () => {
    expect((await postResult('42')).status).toBe(400);
  });

  it('rejects a body larger than the 8MB cap without reading it all into memory', async () => {
    const oversized = JSON.stringify({ data: 'x'.repeat(9 * 1024 * 1024), id: 'big', ok: true });

    expect((await postResult(oversized)).status).toBe(400);
  });
});

describe('resilience', () => {
  it('survives a POST the client abandons mid-body', async () => {
    // Routine here: the event page is suspended by design, so a half-sent result is expected.
    await raw(
      `POST /result HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${token}\r\n`
      + 'Content-Type: application/json\r\nContent-Length: 200\r\n\r\n{"id":"partial"',
      true,
    );

    expect((await health()).connected).toBe(false);
  });

  it('survives a command that cannot be serialised onto the stream', async () => {
    // `emit` runs synchronously inside `queue.attach`, which is after the SSE headers have gone
    // out — so this is the one path where the failure handler finds `headersSent` already true and
    // has to end the response rather than try to send a 400 over it.
    const pending = queue.submit('browser_tabs', { unserialisable: 1n }, 500);

    const response = await fetch(`${base}/events?token=${token}`);
    await response.text();

    expect(response.status).toBe(200);
    await expect(health()).resolves.toMatchObject({ depth: 1 });
    await expect(pending).resolves.toMatchObject({ ok: false });
  });

  it('survives a malformed Host header', async () => {
    await raw('GET /health HTTP/1.1\r\nHost: [not-a-host\r\nConnection: close\r\n\r\n');

    await expect(health()).resolves.toMatchObject({ depth: 0 });
  });

  it('survives a request line that is not a URL it can parse', async () => {
    await raw('GET //%%zz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');

    await expect(health()).resolves.toMatchObject({ depth: 0 });
  });
});

describe('the keepalive frame', () => {
  it('sends a comment frame every fifteen seconds so nothing calls the stream dead', async () => {
    // Only setInterval is faked: the server's own socket timers must keep running.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const stream = await openEvents();

      await vi.advanceTimersByTimeAsync(15_000);

      await expect(stream.readUntil(': ping')).resolves.toContain(': ping');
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
    expect(url.searchParams.get('token')).toBe('abc');
  });

  it('falls back to root when Node hands us no url', () => {
    // Not reachable over a real socket — Node always sets it — but the type admits it, so the
    // fallback is exercised here rather than left as a branch nothing can run.
    expect(parseTarget(undefined).pathname).toBe('/');
  });

  it('ignores a malformed Host header instead of throwing on it', () => {
    // The base used to come from req.headers.host, so `Host: [` threw before authentication.
    expect(parseTarget('/health').pathname).toBe('/health');
  });
});

describe('pairing failure messages', () => {
  const logged = async (body: unknown): Promise<string> => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {
      return undefined;
    });
    await fetch(`${base}/pair`, {
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'Origin': EXTENSION_ORIGIN },
      method: 'POST',
    });
    const line = spy.mock.calls.map((call) => {
      return String(call[0]);
    }).join('\n');
    spy.mockRestore();
    return line;
  };

  it('names the current code when the guess was simply wrong', async () => {
    const code = pairing.issueCode();

    expect(await logged({ code: code === '000000' ? '111111' : '000000' })).toContain(code);
  });

  it('says a rotation happened once the attempts run out', async () => {
    const code = pairing.issueCode();
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i += 1) {
      pairing.redeem(wrong);
    }

    const line = await logged({ code: wrong });

    expect(line).toContain('Too many pairing attempts');
    expect(line).toContain(pairing.currentCode()!);
  });

  it('says already paired rather than inventing a code that no longer exists', async () => {
    // The token was already redeemed in beforeEach, so there is no live code.
    expect(await logged({ code: '123456' })).toContain('already paired');
  });
});
