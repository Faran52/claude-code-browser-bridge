import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { type Command, ok } from '@lib/protocol';

import { present } from '@mocks/present';

import { CommandQueue } from './queue';

interface Collected {
  command: Command;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

let lastEmit: (command: Command) => void = () => {
  return undefined;
};

const collect = (queue: CommandQueue): Collected[] => {
  const seen: Collected[] = [];

  lastEmit = (command) => {
    seen.push({ command });
  };

  queue.attach(lastEmit);
  return seen;
};

describe('CommandQueue', () => {
  it('delivers a queued command to the attached stream', async () => {
    const queue = new CommandQueue();
    const seen = collect(queue);

    const pending = queue.submit('session-1', 'browser_snapshot', { maxDepth: 3 });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.command.tool).toBe('browser_snapshot');
    expect(seen[0]?.command.sessionId).toBe('session-1');
    const waiting = vi.getTimerCount();
    expect(waiting).toBe(1);

    queue.settle(ok(present(seen[0]).command.id, { snapshot: '- document' }));
    await expect(pending).resolves.toMatchObject({ ok: true });
    const left = vi.getTimerCount();
    expect(left).toBe(0);
  });

  it('tells the browser when the caller stops waiting', () => {
    const queue = new CommandQueue();
    const seen = collect(queue);
    const now = Date.now();

    void queue.submit('session-1', 'browser_tabs', {}, 1000);

    expect(present(seen[0]).command.expiresAt).toBe(now + 1000);
  });

  it('fails with EXTENSION_UNREACHABLE when nothing is attached', async () => {
    const queue = new CommandQueue();
    const pending = queue.submit('session-1', 'browser_tabs', {}, 1000);

    await vi.advanceTimersByTimeAsync(1000);

    await expect(pending).resolves.toMatchObject({
      error: {
        code: 'EXTENSION_UNREACHABLE',
        message: 'No extension is connected. Is Firefox open with it loaded?',
      },
      ok: false,
    });
  });

  it('fails with TIMEOUT when the extension is attached but silent', async () => {
    const queue = new CommandQueue();
    collect(queue);
    const pending = queue.submit('session-1', 'browser_tabs', {}, 1000);

    await vi.advanceTimersByTimeAsync(1000);

    await expect(pending).resolves.toMatchObject({
      error: {
        code: 'TIMEOUT',
        message: 'browser_tabs did not answer within 1000ms.',
      },
      ok: false,
    });
  });

  it('ignores a detach from a stream that is no longer the one emitting', () => {
    const queue = new CommandQueue();
    collect(queue);
    const stale = lastEmit;
    const live: string[] = [];

    queue
      .attach(({ tool }) => {
        live.push(tool);
      });

    queue.detach(stale);
    void queue.submit('session-1', 'browser_tabs', {});

    expect(queue.connected).toBe(true);
    expect(live).toEqual(['browser_tabs']);
  });

  it('goes back to the first browser when a second one leaves', () => {
    const queue = new CommandQueue();
    const first = collect(queue);
    const second = collect(queue);
    void queue.submit('session-1', 'browser_tabs', {});
    expect(first).toHaveLength(0);
    expect(second).toHaveLength(1);

    queue.detach(lastEmit);
    void queue.submit('session-1', 'browser_snapshot', {});
    expect(first).toHaveLength(1);
  });

  it('sends everything outstanding again when a browser attaches', () => {
    const queue = new CommandQueue();
    collect(queue);
    void queue.submit('session-1', 'browser_tabs', {});
    void queue.submit('session-1', 'browser_snapshot', {});

    queue.detach(lastEmit);
    const replayed: string[] = [];

    queue
      .attach(({ tool }) => {
        replayed.push(tool);
      });

    expect(replayed).toEqual(['browser_tabs', 'browser_snapshot']);
  });

  it('does not replay a command that already settled', async () => {
    const queue = new CommandQueue();
    const seen = collect(queue);
    const pending = queue.submit('session-1', 'browser_tabs', {});
    queue.settle(ok(present(seen[0]).command.id, []));
    await pending;

    queue.detach(lastEmit);
    const replayed: string[] = [];

    queue
      .attach(({ tool }) => {
        replayed.push(tool);
      });

    expect(replayed).toEqual([]);
  });

  it('ignores a result for an id it is not waiting on', () => {
    const queue = new CommandQueue();
    const settleResult = queue.settle(ok('nobody-asked', null));
    expect(settleResult).toBe(false);
  });

  it('reports connection state and depth', async () => {
    const queue = new CommandQueue();
    expect(queue.connected).toBe(false);

    collect(queue);
    expect(queue.connected).toBe(true);

    const pending = queue.submit('session-1', 'browser_tabs', {}, 500);
    expect(queue.depth).toBe(1);

    await vi.advanceTimersByTimeAsync(500);
    await pending;
    expect(queue.depth).toBe(0);

    queue.detach(lastEmit);
    expect(queue.connected).toBe(false);
  });

  it('drains outstanding work on shutdown so no caller hangs', async () => {
    const queue = new CommandQueue();
    collect(queue);
    const pending = queue.submit('session-1', 'browser_tabs', {}, 60_000);

    queue.drain();

    await expect(pending).resolves.toMatchObject({
      error: {
        code: 'EXTENSION_UNREACHABLE',
        message: 'Server shutting down.',
      },
      ok: false,
    });

    expect(queue.depth).toBe(0);
    const left = vi.getTimerCount();
    expect(left).toBe(0);
  });
});
