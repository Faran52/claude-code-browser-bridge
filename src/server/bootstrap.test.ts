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
  isAddressInUse,
  parsePort,
  parseTimeout,
} from './bootstrap';
import { Credential } from './credential';
import { createHttpServer } from './httpServer';
import { CommandQueue } from './queue';

import type { Command } from '@lib/protocol';
import type { Http } from './bootstrap';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-firefox-bootstrap-'));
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
    expect(parsePort(undefined)).toBe(8765);
    expect(parsePort('')).toBe(8765);
  });

  it('accepts an explicit port, including 0 for an ephemeral one', () => {
    expect(parsePort('4000')).toBe(4000);
    expect(parsePort('0')).toBe(0);
  });

  it('rejects anything that is not a valid port number', () => {
    expect(() => {
      parsePort('not-a-port');
    }).toThrow('CLAUDE_FIREFOX_PORT');
    expect(() => {
      parsePort('99999');
    }).toThrow('CLAUDE_FIREFOX_PORT');
  });
});

describe('parseTimeout', () => {
  it('falls back when unset', () => {
    expect(parseTimeout(undefined, 30_000)).toBe(30_000);
  });

  it('accepts an explicit positive whole number', () => {
    expect(parseTimeout('1500', 30_000)).toBe(1500);
  });

  it('rejects anything that is not a positive whole number', () => {
    expect(() => {
      parseTimeout('0', 30_000);
    }).toThrow('CLAUDE_FIREFOX_TIMEOUT_MS');
    expect(() => {
      parseTimeout('nope', 30_000);
    }).toThrow('CLAUDE_FIREFOX_TIMEOUT_MS');
  });
});

describe('isAddressInUse', () => {
  it('recognises EADDRINUSE and nothing else', () => {
    expect(isAddressInUse(Object.assign(new Error('in use'), { code: 'EADDRINUSE' }))).toBe(true);
    expect(isAddressInUse(new Error('other'))).toBe(false);
    expect(isAddressInUse('not an error')).toBe(false);
  });
});

describe('becomeLeaderOrFollower', () => {
  it('leads when the port is free', async () => {
    const http = createHttpServer({
      credential: new Credential(dir),
      port: 0,
      queue: new CommandQueue(),
    });
    await expect(becomeLeaderOrFollower(http)).resolves.toBe('leader');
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
    await expect(becomeLeaderOrFollower(follower)).resolves.toBe('follower');

    await leader.close();
    await follower.close();
  });

  it('rethrows anything that is not a port collision', async () => {
    const broken: Http = {
      close: () => {
        return Promise.resolve();
      },
      listen: () => {
        return Promise.reject(new Error('disk on fire'));
      },
    };
    await expect(becomeLeaderOrFollower(broken)).rejects.toThrow('disk on fire');
  });
});

describe('createSubmit', () => {
  it('submits straight to its own queue once it has bound the port', async () => {
    const queue = new CommandQueue();
    const http = createHttpServer({
      credential: new Credential(dir),
      port: 0,
      queue,
    });
    const seen: string[] = [];
    queue.attach((seq, command) => {
      seen.push(command.tool);
    });

    const { role, submit } = await createSubmit({
      commandTimeoutMs: 1000,
      credential: new Credential(dir),
      http,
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
    leaderQueue.attach((seq, command) => {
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
      port,
      queue: followerQueue,
      sessionId: 'follower-session',
    });

    await leader.close();

    const seen: string[] = [];
    followerQueue.attach((seq, command) => {
      seen.push(command.tool);
    });
    void submit('read_page', {});
    await vi.waitFor(() => {
      expect(seen).toEqual(['read_page']);
    });

    await followerHttp.close();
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
      port: stubPort.port,
      queue: followerQueue,
      sessionId: 'follower-session',
    });

    await expect(submit('read_page', {})).rejects.toThrow('something other than a result');

    await new Promise<void>((resolve) => {
      stub.close(() => {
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

    // Always reports the port taken, standing in for some other process winning the race to promote.
    const stuckHttp: Http = {
      close: () => {
        return Promise.resolve();
      },
      listen: () => {
        return Promise.reject(Object.assign(new Error('in use'), { code: 'EADDRINUSE' }));
      },
    };

    const followerQueue = new CommandQueue();
    const { submit } = await createSubmit({
      commandTimeoutMs: 500,
      credential: new Credential(dir),
      http: stuckHttp,
      port,
      queue: followerQueue,
      sessionId: 'follower-session',
    });

    await leader.close();

    await expect(submit('read_page', {})).rejects.toThrow();
  });
});
