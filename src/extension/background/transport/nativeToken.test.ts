import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  installBrowserFake,
  present,
  uninstallBrowserFake,
} from '@mocks/index';

import { tokenFromHost } from './nativeToken';

import type { Controls } from '@mocks/index';

let browserFake: Controls;

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
  vi.useRealTimers();
});

describe('tokenFromHost', () => {
  it('adopts the port and token the host hands back', async () => {
    browserFake.nativeReply = {
      ok: true,
      port: 9001,
      token: 'from-host',
    };

    await expect(tokenFromHost()).resolves.toEqual({
      outcome: 'paired',
      settings: {
        port: 9001,
        token: 'from-host',
      },
    });
    expect(browser.runtime.connectNative).toHaveBeenCalledWith('claude_firefox');
  });

  it('drops the port after the single round trip, since holding it keeps nothing alive', async () => {
    let port: browser.runtime.Port | undefined;
    vi.mocked(browser.runtime.connectNative).mockImplementationOnce((name: string) => {
      const real = present(vi.mocked(browser.runtime.connectNative).getMockImplementation());
      port = real(name);
      return port;
    });

    await tokenFromHost();

    expect(port?.disconnect).toHaveBeenCalled();
  });

  it('reports no-host when the host is not installed at all', async () => {
    browserFake.nativeThrows = true;

    await expect(tokenFromHost()).resolves.toEqual({
      outcome: 'no-host',
      settings: null,
    });
  });

  it('reports no-host when the host disconnects without answering', async () => {
    browserFake.nativeReply = null;

    await expect(tokenFromHost()).resolves.toEqual({
      outcome: 'no-host',
      settings: null,
    });
  });

  it('reports no-server when the host is installed but has no token yet', async () => {
    browserFake.nativeReply = {
      error: 'no token file',
      ok: false,
    };

    await expect(tokenFromHost()).resolves.toEqual({
      outcome: 'no-server',
      settings: null,
    });
  });

  it('reports no-server when the reply is missing the token', async () => {
    browserFake.nativeReply = {
      ok: true,
      port: 9001,
    };

    await expect(tokenFromHost()).resolves.toEqual({
      outcome: 'no-server',
      settings: null,
    });
  });

  it('reports no-server when the reply is missing the port', async () => {
    browserFake.nativeReply = {
      ok: true,
      token: 'from-host',
    };

    await expect(tokenFromHost()).resolves.toEqual({
      outcome: 'no-server',
      settings: null,
    });
  });

  it('gives up after three seconds if the host never answers', async () => {
    vi.useFakeTimers();
    browserFake.nativeSilent = true;

    const pending = tokenFromHost();
    await vi.advanceTimersByTimeAsync(3000);

    await expect(pending).resolves.toEqual({
      outcome: 'no-host',
      settings: null,
    });
  });

  it('ignores the disconnect that follows a successful reply', async () => {
    browserFake.nativeThenDisconnects = true;

    await expect(tokenFromHost()).resolves.toEqual({
      outcome: 'paired',
      settings: {
        port: 8765,
        token: 'tok',
      },
    });
  });

  it('survives a port that is already gone by the time it is disconnected', async () => {
    browserFake.nativeDisconnectThrows = true;

    await expect(tokenFromHost()).resolves.toEqual({
      outcome: 'paired',
      settings: {
        port: 8765,
        token: 'tok',
      },
    });
  });
});

describe('a reply the host should never send', () => {
  it('is treated as unpaired rather than trusted', async () => {
    for (const reply of ['not an object', {
      ok: true,
      port: '8765',
      token: 'tok',
    },
    {
      ok: true,
      port: 8765.5,
      token: 'tok',
    }, {
      ok: true,
      port: 8765,
      token: 42,
    },
    {
      ok: false,
      port: 8765,
      token: 'tok',
    }]) {
      browserFake.nativeReply = reply;
      await expect(tokenFromHost()).resolves.toEqual({
        outcome: 'no-server',
        settings: null,
      });
    }
  });
});
