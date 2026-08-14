import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { installBrowserFake, uninstallBrowserFake } from '../../../__mocks__/browserFake';

import { tokenFromHost } from './nativeToken';

import type { Controls } from '../../../__mocks__/browserFake';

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
    browserFake.nativeReply = { ok: true, port: 9001, token: 'from-host' };

    await expect(tokenFromHost()).resolves.toEqual({ port: 9001, token: 'from-host' });
    expect(browser.runtime.connectNative).toHaveBeenCalledWith('claude_firefox');
  });

  it('drops the port after the single round trip, since holding it keeps nothing alive', async () => {
    const port = { current: null as { disconnect: () => void }
      | null };
    vi.mocked(browser.runtime.connectNative).mockImplementationOnce((name: string) => {
      const real = vi.mocked(browser.runtime.connectNative).getMockImplementation()!;
      port.current = real(name);
      return port.current as unknown as browser.runtime.Port;
    });

    await tokenFromHost();

    expect(port.current?.disconnect).toHaveBeenCalled();
  });

  it('returns null when the host is not installed at all', async () => {
    browserFake.nativeThrows = true;

    await expect(tokenFromHost()).resolves.toBeNull();
  });

  it('returns null when the host disconnects without answering', async () => {
    // A manifest that names a missing executable surfaces as onDisconnect, not as a throw.
    browserFake.nativeReply = null;

    await expect(tokenFromHost()).resolves.toBeNull();
  });

  it('returns null when the host reports a failure', async () => {
    browserFake.nativeReply = { error: 'no token file', ok: false };

    await expect(tokenFromHost()).resolves.toBeNull();
  });

  it('returns null when the reply is missing the token', async () => {
    browserFake.nativeReply = { ok: true, port: 9001 };

    await expect(tokenFromHost()).resolves.toBeNull();
  });

  it('returns null when the reply is missing the port', async () => {
    browserFake.nativeReply = { ok: true, token: 'from-host' };

    await expect(tokenFromHost()).resolves.toBeNull();
  });

  it('gives up after three seconds if the host never answers', async () => {
    vi.useFakeTimers();
    browserFake.nativeSilent = true;

    const pending = tokenFromHost();
    await vi.advanceTimersByTimeAsync(3000);

    await expect(pending).resolves.toBeNull();
  });

  it('ignores the disconnect that follows a successful reply', async () => {
    // A one-shot broker answers and then exits, so both listeners fire for one exchange.
    browserFake.nativeThenDisconnects = true;

    await expect(tokenFromHost()).resolves.toEqual({ port: 8765, token: 'tok' });
  });

  it('survives a port that is already gone by the time it is disconnected', async () => {
    browserFake.nativeDisconnectThrows = true;

    await expect(tokenFromHost()).resolves.toEqual({ port: 8765, token: 'tok' });
  });
});
