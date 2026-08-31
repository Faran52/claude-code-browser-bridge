import { HOST_NAME } from '@lib/protocol';

import type { JsonObject, JsonValue } from '@lib/protocol';
import type { Settings } from './connection';

// The native host answers JSON across a process boundary, so the reply is described as what can arrive rather than
// as the shape it is hoped to be; the fields are checked in `paired` below.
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

/**
 * The reply crosses a process boundary, so every field is checked rather than asserted. `object` is what
 * `port.onMessage` hands over and the channel carries JSON, so `BrokerReply` describes the bag as three optional
 * `JsonValue`s; there is nothing left for a guard to test that the three checks below do not already do.
 */
const paired = (raw: object): Settings | null => {
  const {
    ok,
    port,
    token,
  } = raw as BrokerReply;
  if (ok !== true || typeof port !== 'number' || !Number.isInteger(port) || typeof token !== 'string') {
    return null;
  }
  return {
    port,
    token,
  };
};

const TIMEOUT_MS = 3000;

// One round trip: a held port would not keep the event page alive anyway.
export const tokenFromHost = async (): Promise<HostResult> => {
  let port: browser.runtime.Port;
  try {
    port = browser.runtime.connectNative(HOST_NAME);
  }
  catch {
    return {
      outcome: 'no-host',
      settings: null,
    };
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

    port.onDisconnect.addListener(() => {
      finish({
        outcome: 'no-host',
        settings: null,
      });
    });

    port.onMessage.addListener((raw) => {
      const settings = paired(raw);
      // An installed host that cannot answer means the server has never run.
      finish(settings === null
        ? {
            outcome: 'no-server',
            settings: null,
          }
        : {
            outcome: 'paired',
            settings,
          });
    });

    port.postMessage({ type: 'get-connection' });
  });
};
