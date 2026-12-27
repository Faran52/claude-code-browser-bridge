// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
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

import { present } from '@mocks/present';

import {
  becomeLeaderOrFollower,
  createSubmit,
  type Http,
  isAddressInUse,
  isBrowserAttached,
  parsePort,
  parseTimeout,
} from './bootstrap';
import { Credential } from './credential';
import { createHttpServer } from './httpServer';
import { CommandQueue } from './queue';

import type { Command } from '@lib/protocol';

let dir: string;

beforeEach(() => {
  const tempRoot = tmpdir();
  dir = mkdtempSync(join(tempRoot, 'claude-code-browser-bridge-bootstrap-'));
});

afterEach(() => {
  rmSync(dir, {
    force: true,
    recursive: true,
  });
});

const listeningPort = (http: ReturnType<typeof createHttpServer>): number => {
  const address = http.server.address();

  if (address === null || typeof address === 'string') {
    throw new Error('the server is not listening on a port');
  }

  return address.port;
};

describe('parsePort', () => {
  it('defaults to the well-known port so a follower has something to find', () => {
    const port = parsePort(undefined);
    expect(port).toBe(8765);
    const nextPort = parsePort('');
    expect(nextPort).toBe(8765);
  });

  it('accepts an explicit port, including 0 for an ephemeral one', () => {
    const port = parsePort('4000');
    expect(port).toBe(4000);
    const nextPort = parsePort('0');
    expect(nextPort).toBe(0);
  });

  it('rejects anything that is not a valid port number', () => {
    expect(() => {
      parsePort('not-a-port');
    }).toThrow('BROWSER_BRIDGE_PORT');

    expect(() => {
      parsePort('99999');
    }).toThrow('BROWSER_BRIDGE_PORT');
  });
});

describe('parseTimeout', () => {
  it('falls back when unset', () => {
    const timeout = parseTimeout(undefined, 30_000);
    expect(timeout).toBe(30_000);
  });

  it('accepts an explicit positive whole number', () => {
    const timeout = parseTimeout('1500', 30_000);
    expect(timeout).toBe(1500);
  });

  it('rejects anything that is not a positive whole number', () => {
    expect(() => {
      parseTimeout('0', 30_000);
    }).toThrow('BROWSER_BRIDGE_TIMEOUT_MS');

    expect(() => {
      parseTimeout('nope', 30_000);
    }).toThrow('BROWSER_BRIDGE_TIMEOUT_MS');
  });
});

describe('isAddressInUse', () => {
  it('recognises EADDRINUSE and nothing else', () => {
    const error = new Error('in use');
    const assignResultIsAddressInUse = isAddressInUse(Object.assign(error, { code: 'EADDRINUSE' }));
    expect(assignResultIsAddressInUse).toBe(true);
    const isAddressInUseResult = isAddressInUse(new Error('other'));
    expect(isAddressInUseResult).toBe(false);
    const notAnErrorIsAddressInUse = isAddressInUse('not an error');
    expect(notAnErrorIsAddressInUse).toBe(false);
  });
});

describe('becomeLeaderOrFollower', () => {
  it('leads when the port is free', async () => {
    const http = createHttpServer({
      credential: new Credential(dir),
      port: 0,
      queue: new CommandQueue(),
    });
    const role = becomeLeaderOrFollower(http);
    await expect(role).resolves.toBe('leader');
    await http.close();
  });

  it('follows when another server already holds the port', async () => {
    const leader = createHttpServer({
      credential: new Credential(dir),
      port: 0,
      queue: new CommandQueue(),
    });
    await leader.listen();

    const follower = createHttpServer({
      credential: new Credential(dir),
      port: listeningPort(leader),
      queue: new CommandQueue(),
    });
    const role = becomeLeaderOrFollower(follower);
    await expect(role).resolves.toBe('follower');

    await leader.close();
    await follower.close();
  });

  it('rethrows anything that is not a port collision', async () => {
    const broken: Http = {
      close: () => {
        return Promise.resolve();
      },
      listen: () => {
        const error = new Error('disk on fire');
        return Promise.reject(error);
      },
    };
    const role = becomeLeaderOrFollower(broken);
    await expect(role).rejects.toThrow('disk on fire');
  });
});

describe('createSubmit', () => {
  const onLead = vi.fn();

  beforeEach(() => {
    onLead.mockClear();
  });

  it('submits straight to its own queue once it has bound the port', async () => {
    const queue = new CommandQueue();
    const http = createHttpServer({
      credential: new Credential(dir),
      port: 0,
      queue,
    });
    const seen: string[] = [];

    queue
      .attach((command) => {
        seen.push(command.tool);
      });

    const { role, submit } = await createSubmit({
      commandTimeoutMs: 1000,
      credential: new Credential(dir),
      http,
      onLead,
      port: 0,
      queue,
      sessionId: 'leader-session',
    });

    expect(role).toBe('leader');
    void submit('read_page', {});
    expect(seen).toEqual(['read_page']);

    await http.close();
  });

  it('forwards to the leader over /call once another server already holds the port', async () => {
    const leaderQueue = new CommandQueue();
    const leader = createHttpServer({
      credential: new Credential(dir),
      port: 0,
      queue: leaderQueue,
    });
    await leader.listen();
    const port = listeningPort(leader);
    const seen: Command[] = [];

    leaderQueue
      .attach((command) => {
        seen.push(command);
      });

    const followerQueue = new CommandQueue();
    const followerHttp = createHttpServer({
      credential: new Credential(dir),
      port,
      queue: followerQueue,
    });

    const { role, submit } = await createSubmit({
      commandTimeoutMs: 1000,
      credential: new Credential(dir),
      http: followerHttp,
      onLead,
      port,
      queue: followerQueue,
      sessionId: 'follower-session',
    });

    expect(role).toBe('follower');
    const pending = submit('read_page', {});

    await vi.waitFor(() => {
      expect(seen).toHaveLength(1);
    });

    expect(seen[0]).toMatchObject({
      sessionId: 'follower-session',
      tool: 'read_page',
    });

    leaderQueue.settle({
      data: { pageContent: 'ok' },
      id: present(seen[0]).id,
      ok: true,
    });

    await expect(pending).resolves.toMatchObject({
      data: { pageContent: 'ok' },
      ok: true,
    });

    await leader.close();
    await followerHttp.close();
  });

  it('promotes itself to leader when the leader it was forwarding to is gone', async () => {
    const leaderQueue = new CommandQueue();
    const leader = createHttpServer({
      credential: new Credential(dir),
      port: 0,
      queue: leaderQueue,
    });
    await leader.listen();
    const port = listeningPort(leader);

    const followerQueue = new CommandQueue();
    const followerHttp = createHttpServer({
      credential: new Credential(dir),
      port,
      queue: followerQueue,
    });
    const { submit } = await createSubmit({
      commandTimeoutMs: 500,
      credential: new Credential(dir),
      http: followerHttp,
      onLead,
      port,
      queue: followerQueue,
      sessionId: 'follower-session',
    });

    await leader.close();

    const seen: string[] = [];

    followerQueue
      .attach((command) => {
        seen.push(command.tool);
      });

    void submit('read_page', {});

    await vi.waitFor(() => {
      expect(seen).toEqual(['read_page']);
    });

    await followerHttp.close();
  });

  it('takes over once when parallel calls find the leader gone together', async () => {
    const leader = createHttpServer({
      credential: new Credential(dir),
      port: 0,
      queue: new CommandQueue(),
    });
    await leader.listen();
    const port = listeningPort(leader);
    const queue = new CommandQueue();
    const http = createHttpServer({
      credential: new Credential(dir),
      port,
      queue,
    });
    const { submit } = await createSubmit({
      commandTimeoutMs: 500,
      credential: new Credential(dir),
      http,
      onLead,
      port,
      queue,
      sessionId: 'follower-session',
    });
    expect(onLead).not.toHaveBeenCalled();
    await leader.close();

    const seen: string[] = [];

    queue
      .attach((command) => {
        seen.push(command.tool);
      });

    void submit('read_page', {});
    void submit('get_page_text', {});

    await vi.waitFor(() => {
      expect(seen).toHaveLength(2);
    });

    expect(onLead).toHaveBeenCalledOnce();
    await http.close();
  });

  it('does not repeat a call the leader may have carried out before it died', async () => {
    const stub = createServer((req) => {
      req.socket.destroy();
    });

    await new Promise<void>((resolve) => {
      stub.listen(0, '127.0.0.1', resolve);
    });

    const address = present(stub.address(), 'stub address');

    if (typeof address === 'string') {
      throw new Error('the stub is not listening on a port');
    }

    const queue = new CommandQueue();
    const { port } = address;
    const http = createHttpServer({
      credential: new Credential(dir),
      port,
      queue,
    });
    const { submit } = await createSubmit({
      commandTimeoutMs: 500,
      credential: new Credential(dir),
      http,
      onLead,
      port,
      queue,
      sessionId: 'follower-session',
    });

    const submitted = submit('computer', {});
    await expect(submitted).rejects.toThrow('may have happened');
    expect(queue.depth).toBe(0);
    stub.close();
  });

  it('fails without promoting when the leader answers /call with something malformed', async () => {
    const stub = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });

    await new Promise<void>((resolve) => {
      stub.listen(0, '127.0.0.1', resolve);
    });

    const stubPort = present(stub.address(), 'stub address');

    if (typeof stubPort === 'string') {
      throw new Error('the stub is not listening on a port');
    }

    const followerQueue = new CommandQueue();
    const followerHttp = createHttpServer({
      credential: new Credential(dir),
      port: stubPort.port,
      queue: followerQueue,
    });
    const { submit } = await createSubmit({
      commandTimeoutMs: 500,
      credential: new Credential(dir),
      http: followerHttp,
      onLead,
      port: stubPort.port,
      queue: followerQueue,
      sessionId: 'follower-session',
    });

    const submitted = submit('read_page', {});
    await expect(submitted).rejects.toThrow('something other than a result');

    await new Promise<void>((resolve) => {
      stub
        .close(() => {
          resolve();
        });
    });

    await followerHttp.close();
  });

  it('fails when a network failure cannot be resolved by promoting', async () => {
    const leaderQueue = new CommandQueue();
    const leader = createHttpServer({
      credential: new Credential(dir),
      port: 0,
      queue: leaderQueue,
    });
    await leader.listen();
    const port = listeningPort(leader);

    const stuckHttp: Http = {
      close: () => {
        return Promise.resolve();
      },
      listen: () => {
        const assignResult = Object.assign(new Error('in use'), { code: 'EADDRINUSE' });
        return Promise.reject(assignResult);
      },
    };

    const followerQueue = new CommandQueue();
    const { submit } = await createSubmit({
      commandTimeoutMs: 500,
      credential: new Credential(dir),
      http: stuckHttp,
      onLead,
      port,
      queue: followerQueue,
      sessionId: 'follower-session',
    });

    await leader.close();

    const submitted = submit('read_page', {});
    await expect(submitted).rejects.toThrow();
  });
});

describe('isBrowserAttached', () => {
  it('asks whoever holds the port, and takes silence for no', async () => {
    const queue = new CommandQueue();
    const credential = new Credential(dir);
    const http = createHttpServer({
      credential,
      port: 0,
      queue,
    });
    await http.listen();
    const port = listeningPort(http);

    const before = isBrowserAttached(port, credential);
    await expect(before).resolves.toBe(false);

    queue
      .attach(() => {
        return undefined;
      });

    const after = isBrowserAttached(port, credential);
    await expect(after).resolves.toBe(true);

    await http.close();
    const gone = isBrowserAttached(port, credential);
    await expect(gone).resolves.toBe(false);
  });
});
