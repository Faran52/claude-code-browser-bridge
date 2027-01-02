import {
  HOST_NAME,
  type JsonObject,
  type JsonValue,
} from '@lib/protocol';

import type { Settings } from './connection';

// Describes what can arrive from the native host, not what is hoped for; `paired` checks the fields.
interface BrokerReply extends JsonObject {
  ok?: JsonValue;
  port?: JsonValue;
  token?: JsonValue;
}

// Why there is no token yet, for the popup. no-host means Firefox refused to spawn the host at all.
export type HostOutcome = 'no-host' | 'no-server' | 'paired';

export interface HostResult {
  outcome: HostOutcome;
  settings: Settings | null;
}

const isInteger = (value: JsonValue | undefined): value is number => {
  return Number.isInteger(value);
};

// The reply crosses a process boundary, so every field is checked rather than asserted.
const paired = (raw: object): Settings | null => {
  const {
    ok,
    port,
    token,
  } = raw as BrokerReply;

  if (ok !== true || !isInteger(port) || typeof token !== 'string') {
    return null;
  }

  const result: Settings | null = {
    port,
    token,
  };
  return result;
};

const TIMEOUT_MS = 3000;

// One round trip: a held port would not keep the event page alive anyway.
export const tokenFromHost = async (): Promise<HostResult> => {
  let port: browser.runtime.Port;

  try {
    port = browser.runtime.connectNative(HOST_NAME);
  }
  catch {
    const reply: HostResult = {
      outcome: 'no-host',
      settings: null,
    };
    return reply;
  }

  return new Promise<HostResult>((resolve) => {
    let settled = false;

    const finish = (value: HostResult): void => {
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
      finish({
        outcome: 'no-host',
        settings: null,
      });
    }, TIMEOUT_MS);

    port.onDisconnect
      .addListener(() => {
        finish({
          outcome: 'no-host',
          settings: null,
        });
      });

    port.onMessage
      .addListener((raw) => {
        const settings = paired(raw);

        // An installed host that cannot answer means the server has never run.
        const hostResult: HostResult = settings === null
          ? {
              outcome: 'no-server',
              settings: null,
            }
          : {
              outcome: 'paired',
              settings,
            };
        finish(hostResult);
      });

    port.postMessage({ type: 'get-connection' });
  });
};
