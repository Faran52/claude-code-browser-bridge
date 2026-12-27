import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  type Controls,
  installBrowserFake,
  present,
  uninstallBrowserFake,
} from '@mocks/index';

import { tokenFromHost } from './nativeToken';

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

    const hostToken = tokenFromHost();

    await expect(hostToken).resolves.toEqual({
      outcome: 'paired',
      settings: {
        port: 9001,
        token: 'from-host',
      },
    });

    expect(browser.runtime.connectNative).toHaveBeenCalledWith('claude_code_browser_bridge');
  });

  it('drops the port after the single round trip, since holding it keeps nothing alive', async () => {
    let port: browser.runtime.Port | undefined;

    vi.mocked(browser.runtime.connectNative)
      .mockImplementationOnce((name: string) => {
        const real = present(vi.mocked(browser.runtime.connectNative).getMockImplementation());
        port = real(name);
        return port;
      });

    await tokenFromHost();

    expect(port?.disconnect).toHaveBeenCalled();
  });

  it('reports no-host when the host is not installed at all', async () => {
    browserFake.nativeThrows = true;

    const hostToken = tokenFromHost();

    await expect(hostToken).resolves.toEqual({
      outcome: 'no-host',
      settings: null,
    });
  });

  it('reports no-host when the host disconnects without answering', async () => {
    browserFake.nativeReply = null;

    const hostToken = tokenFromHost();

    await expect(hostToken).resolves.toEqual({
      outcome: 'no-host',
      settings: null,
    });
  });

  it('reports no-server when the host is installed but has no token yet', async () => {
    browserFake.nativeReply = {
      error: 'no token file',
      ok: false,
    };

    const hostToken = tokenFromHost();

    await expect(hostToken).resolves.toEqual({
      outcome: 'no-server',
      settings: null,
    });
  });

  it('reports no-server when the reply is missing the token', async () => {
    browserFake.nativeReply = {
      ok: true,
      port: 9001,
    };

    const hostToken = tokenFromHost();

    await expect(hostToken).resolves.toEqual({
      outcome: 'no-server',
      settings: null,
    });
  });

  it('reports no-server when the reply is missing the port', async () => {
    browserFake.nativeReply = {
      ok: true,
      token: 'from-host',
    };

    const hostToken = tokenFromHost();

    await expect(hostToken).resolves.toEqual({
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

    const hostToken = tokenFromHost();

    await expect(hostToken).resolves.toEqual({
      outcome: 'paired',
      settings: {
        port: 8765,
        token: 'tok',
      },
    });
  });

  it('survives a port that is already gone by the time it is disconnected', async () => {
    browserFake.nativeDisconnectThrows = true;

    const hostToken = tokenFromHost();

    await expect(hostToken).resolves.toEqual({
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
    const items = [
      'not an object',
      {
        ok: true,
        port: '8765',
        token: 'tok',
      },
      {
        ok: true,
        port: 8765.5,
        token: 'tok',
      },
      {
        ok: true,
        port: 8765,
        token: 42,
      },
      {
        ok: false,
        port: 8765,
        token: 'tok',
      },
    ];

    for (const reply of items) {
      browserFake.nativeReply = reply;

      const hostToken = tokenFromHost();

      await expect(hostToken).resolves.toEqual({
        outcome: 'no-server',
        settings: null,
      });
    }
  });
});
