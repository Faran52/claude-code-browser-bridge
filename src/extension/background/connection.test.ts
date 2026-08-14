import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { installBrowserFake, uninstallBrowserFake } from '../../../__mocks__/browserFake';
import { installEventSourceFake, uninstallEventSourceFake } from '../../../__mocks__/eventSourceFake';

import type { Controls } from '../../../__mocks__/browserFake';
import type { FakeEventSource } from '../../../__mocks__/eventSourceFake';

let browserFake: Controls;
let streams: FakeEventSource[];
let posted: { body: unknown; url: string }[];

/**
 * The module keeps the stream, the single-flight latch and the "did we ask the host yet" flag at
 * module scope, so every test needs its own copy of the module rather than a reset hook.
 */
const load = async (): Promise<typeof import('./connection')> => {
  vi.resetModules();
  return await import('./connection');
};

const SETTINGS = { port: 8765, token: 'tok' };

beforeEach(() => {
  browserFake = installBrowserFake();
  streams = installEventSourceFake();
  posted = [];
  vi.stubGlobal('fetch', vi.fn((url: string, init?: { body?: string }) => {
    posted.push({ body: JSON.parse(init?.body ?? 'null'), url });
    return Promise.resolve({ ok: true });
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

    connect({ port: 9000, token: 'a b/c' });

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

    streams[0]?.emit('message', JSON.stringify({ args: {}, id: 'm1', tool: 'browser_tabs' }));
    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    expect(posted[0]?.url).toBe('http://127.0.0.1:8765/result');
    expect(posted[0]?.body).toMatchObject({ id: 'm1', ok: true });
  });

  it('runs a burst of commands one at a time, so a click cannot overtake a type', async () => {
    const { connect } = await load();
    connect(SETTINGS);

    for (const id of ['a', 'b', 'c']) {
      streams[0]?.emit('message', JSON.stringify({ args: {}, id, tool: 'browser_tabs' }));
    }
    await vi.waitFor(() => {
      expect(posted).toHaveLength(3);
    });

    expect(posted.map((entry) => {
      return (entry.body as { id: string }).id;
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

    expect(posted).toHaveLength(0);
  });

  it('re-sends a stored result instead of running the command a second time', async () => {
    // The server replays anything unacknowledged, and a replayed click would click twice.
    const { handle } = await load();
    const command = JSON.stringify({ args: {}, id: 'r1', tool: 'browser_tabs' });
    await handle(command, SETTINGS);
    vi.mocked(browser.tabs.query).mockClear();

    await handle(command, SETTINGS);

    expect(browser.tabs.query).not.toHaveBeenCalled();
    expect(posted).toHaveLength(2);
    expect(posted[1]?.body).toEqual(posted[0]?.body);
  });

  it('drops a duplicate that arrives while the first is still in flight', async () => {
    const { handle } = await load();
    const command = JSON.stringify({ args: {}, id: 'r2', tool: 'browser_tabs' });

    await Promise.all([handle(command, SETTINGS), handle(command, SETTINGS)]);

    expect(posted).toHaveLength(1);
  });

  it('does not retry a result the server failed to accept', async () => {
    // Retrying could run the command twice; the server's own timeout covers a lost result.
    const { handle } = await load();
    vi.mocked(fetch).mockRejectedValueOnce(new Error('connection refused'));

    await expect(handle(JSON.stringify({ args: {}, id: 'r3', tool: 'browser_tabs' }), SETTINGS))
      .resolves.toBeUndefined();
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

    await expect(loadSettings()).resolves.toEqual({ port: 9100, token: 'stored' });
  });

  it.each([
    ['missing', undefined],
    ['not a number', 'nine thousand'],
    ['fractional', 80.5],
    ['zero', 0],
    ['out of range', 70_000],
  ])('falls back to the default port when the stored one is %s', async (_label, port) => {
    // A corrupt port would build `http://127.0.0.1:NaN/` and fail forever, unrecoverably.
    browserFake.local.set('token', 'stored');
    if (port !== undefined) {
      browserFake.local.set('port', port);
    }
    const { loadSettings } = await load();

    await expect(loadSettings()).resolves.toEqual({ port: 8765, token: 'stored' });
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
    // Two connects would leave the second socket attached and then let the first one's close
    // detach the server's live emitter, silencing the stream that is actually up.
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
    browserFake.nativeReply = { ok: true, port: 9200, token: 'from-host' };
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

  it('asks the host again after a fresh pairing resets the attempt', async () => {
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
