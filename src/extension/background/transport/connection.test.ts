import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { fieldOf } from '@lib/protocol';

import {
  installBrowserFake,
  installEventSourceFake,
  uninstallBrowserFake,
  uninstallEventSourceFake,
} from '@mocks/index';

import type { JsonValue } from '@lib/protocol';
import type { Controls, FakeEventSource } from '@mocks/index';

let browserFake: Controls;
let streams: FakeEventSource[];
let posted: { body: JsonValue;
  url: string; }[];
let statuses: number[];

const load = async (): Promise<typeof import('./connection')> => {
  vi.resetModules();
  return await import('./connection');
};

const SETTINGS = {
  port: 8765,
  token: 'tok',
};

beforeEach(() => {
  browserFake = installBrowserFake();
  streams = installEventSourceFake();
  posted = [];
  statuses = [];
  vi.stubGlobal('fetch', vi.fn((url: string, init?: { body?: string }) => {
    posted.push({
      body: JSON.parse(init?.body ?? 'null') as JsonValue,
      url,
    });
    return Promise.resolve(new Response(null, { status: statuses.shift() ?? 200 }));
  }));
});

afterEach(() => {
  uninstallBrowserFake();
  uninstallEventSourceFake();
  vi.unstubAllGlobals();
});

describe('connect', () => {
  it('opens the stream with the token in the query, since EventSource has no header API', async () => {
    const { connect, isConnected } = await load();

    connect({
      port: 9000,
      token: 'a b/c',
    });

    expect(streams).toHaveLength(1);
    expect(streams[0]?.url).toBe('http://127.0.0.1:9000/events?token=a%20b%2Fc');
    expect(isConnected()).toBe(true);
  });

  it('closes the previous stream before opening another', async () => {
    const { connect } = await load();

    connect(SETTINGS);
    connect(SETTINGS);

    expect(streams).toHaveLength(2);
    expect(streams[0]?.readyState).toBe(2);
    expect(streams[1]?.readyState).toBe(0);
  });

  it('shows a green badge once the stream opens', async () => {
    const { connect } = await load();
    connect(SETTINGS);

    streams[0]?.emit('open');
    await vi.waitFor(() => {
      expect(browser.action.setBadgeBackgroundColor).toHaveBeenCalledWith({ color: '#00a67d' });
    });

    expect(browser.action.setBadgeText).toHaveBeenCalledWith({ text: '' });
  });

  it('shows a red badge when the stream errors', async () => {
    const { connect } = await load();
    connect(SETTINGS);

    streams[0]?.emit('error');
    await vi.waitFor(() => {
      expect(browser.action.setBadgeText).toHaveBeenCalledWith({ text: '!' });
    });

    expect(browser.action.setBadgeBackgroundColor).toHaveBeenCalledWith({ color: '#d13212' });
  });

  it('runs a command that arrives on the stream and posts the result back', async () => {
    const { connect } = await load();
    connect(SETTINGS);

    streams[0]?.emit(
      'message',
      JSON.stringify({
        args: {},
        id: 'm1',
        sessionId: 'session-1',
        tool: 'tabs_context_mcp',
      }),
    );
    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    expect(posted[0]?.url).toBe('http://127.0.0.1:8765/result');
    expect(posted[0]?.body).toMatchObject({
      id: 'm1',
      ok: true,
    });
  });

  it('runs a burst of commands one at a time, so a click cannot overtake a type', async () => {
    const { connect } = await load();
    connect(SETTINGS);

    for (const id of ['a', 'b', 'c']) {
      streams[0]?.emit('message', JSON.stringify({
        args: {},
        id,
        sessionId: 'session-1',
        tool: 'tabs_context_mcp',
      }));
    }
    await vi.waitFor(() => {
      expect(posted).toHaveLength(3);
    });

    expect(posted.map((entry) => {
      const id = fieldOf(entry.body, 'id');
      return id;
    })).toEqual(['a', 'b', 'c']);
  });
});

describe('disconnect and isConnected', () => {
  it('reports disconnected before anything has opened', async () => {
    const { isConnected } = await load();

    expect(isConnected()).toBe(false);
  });

  it('closes the stream and reports disconnected', async () => {
    const {
      connect,
      disconnect,
      isConnected,
    } = await load();
    connect(SETTINGS);

    disconnect();

    expect(streams[0]?.readyState).toBe(2);
    expect(isConnected()).toBe(false);
  });

  it('is a no-op when there is no stream to close', async () => {
    const { disconnect } = await load();

    expect(() => {
      disconnect();
    }).not.toThrow();
  });
});

describe('handle', () => {
  it('ignores anything that is not a command', async () => {
    const { handle } = await load();

    await handle('not json at all', SETTINGS);
    await handle(JSON.stringify({ id: 42 }), SETTINGS);

    expect(posted).toHaveLength(0);
  });

  it('re-sends a stored result instead of running the command a second time', async () => {
    const { handle } = await load();
    const command = JSON.stringify({
      args: {},
      id: 'r1',
      sessionId: 'session-1',
      tool: 'tabs_context_mcp',
    });
    await handle(command, SETTINGS);
    vi.mocked(browser.tabs.query).mockClear();

    await handle(command, SETTINGS);

    expect(browser.tabs.query).not.toHaveBeenCalled();
    expect(posted).toHaveLength(2);
    expect(posted[1]?.body).toEqual(posted[0]?.body);
  });

  it('drops a duplicate that arrives while the first is still in flight', async () => {
    const { handle } = await load();
    const command = JSON.stringify({
      args: {},
      id: 'r2',
      sessionId: 'session-1',
      tool: 'tabs_context_mcp',
    });

    await Promise.all([handle(command, SETTINGS), handle(command, SETTINGS)]);

    expect(posted).toHaveLength(1);
  });

  it('does not retry a result the server failed to accept', async () => {
    const { handle } = await load();
    vi.mocked(fetch).mockRejectedValueOnce(new Error('connection refused'));

    const command = JSON.stringify({
      args: {},
      id: 'r3',
      sessionId: 'session-1',
      tool: 'tabs_context_mcp',
    });
    await expect(handle(command, SETTINGS)).resolves.toBeUndefined();
  });

  it('answers a result the server refused with a small failure, so the caller is not left waiting', async () => {
    const { handle } = await load();
    statuses = [413];

    await handle(JSON.stringify({
      args: {},
      id: 'r4',
      sessionId: 'session-1',
      tool: 'tabs_context_mcp',
    }), SETTINGS);

    expect(posted).toHaveLength(2);
    expect(posted[1]?.body).toMatchObject({
      error: { code: 'SCRIPT_ERROR' },
      id: 'r4',
      ok: false,
    });
  });

  it('does not answer a refused failure with another one, which would never settle', async () => {
    const { handle } = await load();
    statuses = [413];

    await handle(JSON.stringify({
      args: {},
      id: 'r5',
      sessionId: 'session-1',
      tool: 'not_a_tool',
    }), SETTINGS);

    expect(posted).toHaveLength(1);
  });
});

describe('loadSettings', () => {
  it('returns null when nothing has been paired', async () => {
    const { loadSettings } = await load();

    await expect(loadSettings()).resolves.toBeNull();
  });

  it('returns null for an empty stored token', async () => {
    browserFake.local.set('token', '');
    const { loadSettings } = await load();

    await expect(loadSettings()).resolves.toBeNull();
  });

  it('returns the stored port and token', async () => {
    browserFake.local.set('token', 'stored');
    browserFake.local.set('port', 9100);
    const { loadSettings } = await load();

    await expect(loadSettings()).resolves.toEqual({
      port: 9100,
      token: 'stored',
    });
  });

  it.each([
    ['missing', undefined],
    ['not a number', 'nine thousand'],
    ['fractional', 80.5],
    ['zero', 0],
    ['out of range', 70_000],
  ])('falls back to the default port when the stored one is %s', async (_label, port) => {
    browserFake.local.set('token', 'stored');
    if (port !== undefined) {
      browserFake.local.set('port', port);
    }
    const { loadSettings } = await load();

    await expect(loadSettings()).resolves.toEqual({
      port: 8765,
      token: 'stored',
    });
  });
});

describe('ensureConnected', () => {
  it('connects with the stored settings', async () => {
    browserFake.local.set('token', 'stored');
    const { ensureConnected, isConnected } = await load();

    await ensureConnected();

    expect(isConnected()).toBe(true);
    expect(streams[0]?.url).toContain('token=stored');
  });

  it('opens exactly one stream for two concurrent callers', async () => {
    browserFake.local.set('token', 'stored');
    const { ensureConnected } = await load();

    await Promise.all([ensureConnected(), ensureConnected()]);

    expect(streams).toHaveLength(1);
  });

  it('leaves a healthy stream alone', async () => {
    browserFake.local.set('token', 'stored');
    const { ensureConnected } = await load();
    await ensureConnected();

    await ensureConnected();

    expect(streams).toHaveLength(1);
  });

  it('reconnects once the stream has closed', async () => {
    browserFake.local.set('token', 'stored');
    const { ensureConnected } = await load();
    await ensureConnected();
    streams[0]?.close();

    await ensureConnected();

    expect(streams).toHaveLength(2);
  });

  it('adopts the connection details from the native host and stores them', async () => {
    browserFake.nativeReply = {
      ok: true,
      port: 9200,
      token: 'from-host',
    };
    const { ensureConnected } = await load();

    await ensureConnected();

    expect(browserFake.local.get('token')).toBe('from-host');
    expect(browserFake.local.get('port')).toBe(9200);
    expect(streams[0]?.url).toContain('9200');
  });

  it('shows the unpaired badge when there is no token and no host', async () => {
    browserFake.nativeThrows = true;
    const { ensureConnected, isConnected } = await load();

    await ensureConnected();

    expect(browser.action.setBadgeText).toHaveBeenCalledWith({ text: '?' });
    expect(browser.action.setBadgeBackgroundColor).toHaveBeenCalledWith({ color: '#8a6d00' });
    expect(isConnected()).toBe(false);
  });

  it('asks the host only once per page life, since the alarm fires every 20s', async () => {
    browserFake.nativeThrows = true;
    const { ensureConnected } = await load();
    await ensureConnected();
    vi.mocked(browser.runtime.connectNative).mockClear();

    await ensureConnected();

    expect(browser.runtime.connectNative).not.toHaveBeenCalled();
  });

  it('asks the host again once a cleared token resets the attempt', async () => {
    browserFake.nativeThrows = true;
    const { ensureConnected, resetHostAttempt } = await load();
    await ensureConnected();
    vi.mocked(browser.runtime.connectNative).mockClear();

    resetHostAttempt();
    await ensureConnected();

    expect(browser.runtime.connectNative).toHaveBeenCalledOnce();
  });

  it('releases the single-flight latch even when the attempt throws', async () => {
    browserFake.local.set('token', 'stored');
    const { ensureConnected } = await load();
    vi.spyOn(browser.storage.local, 'get').mockRejectedValueOnce(new Error('storage gone'));

    await expect(ensureConnected()).rejects.toThrow('storage gone');
    await expect(ensureConnected()).resolves.toBeUndefined();
    expect(streams).toHaveLength(1);
  });
});

describe('setBadge', () => {
  it('sets the text and the colour together', async () => {
    const { setBadge } = await load();

    await setBadge('9', '#000000');

    expect(browser.action.setBadgeText).toHaveBeenCalledWith({ text: '9' });
    expect(browser.action.setBadgeBackgroundColor).toHaveBeenCalledWith({ color: '#000000' });
  });
});

describe('a command whose handling throws', () => {
  it('is reported as a failure and does not stop the ones after it', async () => {
    const { handle } = await load();
    vi.spyOn(browser.storage.session, 'get').mockRejectedValueOnce(new Error('storage gone'));

    await handle(JSON.stringify({
      args: {},
      id: 'boom',
      sessionId: 'session-1',
      tool: 'tabs_context_mcp',
    }), SETTINGS);
    await handle(JSON.stringify({
      args: {},
      id: 'after',
      sessionId: 'session-1',
      tool: 'tabs_context_mcp',
    }), SETTINGS);

    expect(posted[0]?.body).toMatchObject({
      error: { code: 'SCRIPT_ERROR' },
      id: 'boom',
      ok: false,
    });
    expect(posted[1]?.body).toMatchObject({
      id: 'after',
      ok: true,
    });
  });
});
