// The decision logic index.ts is built from. Kept out of the entry point so it can be unit tested.
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  fieldOf,
  isResult,
  type JsonValue,
  MAX_PORT,
  type Result,
} from '@lib/protocol';

import type { Credential } from './credential';
import type { Submit } from './facade';
import type { CommandQueue } from './queue';

export interface Http {
  close: () => Promise<void>;
  listen: () => Promise<void>;
}

export type Role = 'follower' | 'leader';

interface CallLeaderOptions {
  args: JsonValue;
  credential: Credential;
  host: string;
  port: number;
  sessionId: string;
  tool: string;
}

interface CreateSubmitOptions {
  commandTimeoutMs: number;
  credential: Credential;
  host?: string;
  http: Http;
  // Runs at startup or on taking over, whenever this process becomes the one the browser talks to.
  onLead: () => void;
  port: number;
  queue: CommandQueue;
  sessionId: string;
}

interface Submitter {
  role: Role;
  submit: Submit;
}

export const parsePort = (raw: string | undefined): number => {
  if (raw === undefined || raw === '') {
    return DEFAULT_PORT;
  }

  const port = Number(raw);

  if (!Number.isInteger(port) || port < 0 || port > MAX_PORT) {
    throw new Error(`BROWSER_BRIDGE_PORT must be a port number, got "${raw}".`);
  }

  return port;
};

export const parseTimeout = (raw: string | undefined, fallback: number): number => {
  if (raw === undefined || raw === '') {
    return fallback;
  }

  const timeout = Number(raw);

  if (!Number.isInteger(timeout) || timeout <= 0) {
    throw new Error('BROWSER_BRIDGE_TIMEOUT_MS must be a positive whole number of milliseconds.');
  }

  return timeout;
};

// `unknown` because that is what a `catch` binds.
export const isAddressInUse = (error: unknown): error is Error => {
  return error instanceof Error && 'code' in error && error.code === 'EADDRINUSE';
};

// Only a refused connection proves the call never arrived. Any later failure may follow a click that happened.
const wasNeverDelivered = (error: unknown): boolean => {
  return error instanceof TypeError
    && error.cause instanceof Error
    && 'code' in error.cause
    && error.cause.code === 'ECONNREFUSED';
};

// Binding the port doubles as leader election: exactly one process ever wins it, and TCP bind is already atomic.
export const becomeLeaderOrFollower = async (http: Http): Promise<Role> => {
  try {
    await http.listen();
    return 'leader';
  }
  catch (error) {
    if (isAddressInUse(error)) {
      return 'follower';
    }

    throw error;
  }
};

const callLeader = async ({
  args,
  credential,
  host,
  port,
  sessionId,
  tool,
}: CallLeaderOptions): Promise<Result> => {
  const response = await fetch(`http://${host}:${String(port)}/call`, {
    body: JSON.stringify({
      args,
      sessionId,
      tool,
    }),
    headers: {
      'Authorization': `Bearer ${credential.token}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
  });
  const body = await response.json() as JsonValue;

  if (!isResult(body)) {
    throw new Error('the leader answered /call with something other than a result');
  }

  return body;
};

// Asked of whoever holds the port, since only that process knows whether a browser is attached.
export const isBrowserAttached = async (port: number, credential: Credential): Promise<boolean> => {
  try {
    const response = await fetch(`http://${DEFAULT_HOST}:${String(port)}/health`, {
      headers: { Authorization: `Bearer ${credential.token}` },
    });
    const health = await response.json() as JsonValue;
    return fieldOf(health, 'connected') === true;
  }
  catch {
    return false;
  }
};

// A follower promotes itself when the leader is unreachable, so no session needs restarting.
export const createSubmit = async ({
  commandTimeoutMs,
  credential,
  host = DEFAULT_HOST,
  http,
  onLead,
  port,
  queue,
  sessionId,
}: CreateSubmitOptions): Promise<Submitter> => {
  const lead = async (): Promise<Role> => {
    const role = await becomeLeaderOrFollower(http);

    if (role === 'leader') {
      onLead();
    }

    return role;
  };

  const firstRole = await lead();
  let leading = firstRole === 'leader';

  const asLeader: Submit = (tool, args) => {
    return queue.submit(sessionId, tool, args, commandTimeoutMs);
  };

  // Shared, because parallel calls find the leader gone together and the port can only be taken once.
  let promotion: Promise<Role> | null = null;

  const promote = async (): Promise<Role> => {
    // A slower call can find out only after a quicker one has already taken over.
    if (leading) {
      return 'leader';
    }

    promotion ??= lead();

    try {
      const next = await promotion;
      leading = next === 'leader';
      return next;
    }
    finally {
      promotion = null;
    }
  };

  const viaLeader: Submit = (tool, args) => {
    return callLeader({
      args,
      credential,
      host,
      port,
      sessionId,
      tool,
    });
  };

  const asFollower: Submit = async (tool, args) => {
    try {
      return await viaLeader(tool, args);
    }
    catch (error) {
      if (error instanceof TypeError && !wasNeverDelivered(error)) {
        throw new Error(
          'The Claude Code session holding the browser connection ended during this action, which may have happened. '
          + 'Look at the page before repeating it.',
        );
      }

      if (!wasNeverDelivered(error)) {
        throw error;
      }

      // Another follower may have won the port, and then it is the one to ask.
      const nextRole = await promote();
      return await (nextRole === 'leader' ? asLeader : viaLeader)(tool, args);
    }
  };

  const submit: Submit = (tool, args) => {
    return (leading ? asLeader : asFollower)(tool, args);
  };

  const result: Submitter = {
    role: firstRole,
    submit,
  };
  return result;
};
