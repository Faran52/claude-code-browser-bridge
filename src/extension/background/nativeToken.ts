import type { Settings } from './connection';

interface BrokerReply {
  error?: string;
  ok: boolean;
  port?: number;
  token?: string;
}

const HOST_NAME = 'claude_firefox';
const TIMEOUT_MS = 3000;

/**
 * Fetch the connection details from the native messaging host, or null when it is not installed —
 * not an error, the pairing code still works. One round trip: a held port would not keep the event
 * page alive anyway.
 */
export const tokenFromHost = async (): Promise<Settings | null> => {
  let port: browser.runtime.Port;
  try {
    port = browser.runtime.connectNative(HOST_NAME);
  }
  catch {
    return null;
  }

  return new Promise<Settings | null>((resolve) => {
    let settled = false;

    const finish = (value: Settings | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      try {
        port.disconnect();
      }
      catch {
        // Already gone, which is the common case after a reply.
      }
      resolve(value);
    };

    // A missing host surfaces as onDisconnect rather than a throw above.
    const timer = setTimeout(() => {
      finish(null);
    }, TIMEOUT_MS);

    port.onDisconnect.addListener(() => {
      finish(null);
    });

    port.onMessage.addListener((raw) => {
      const reply = raw as BrokerReply;
      finish(reply.ok && reply.token !== undefined && reply.port !== undefined
        ? { port: reply.port, token: reply.token }
        : null);
    });

    port.postMessage({ type: 'get-connection' });
  });
};
