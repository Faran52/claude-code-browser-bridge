// The decision logic index.ts is built from. Kept out of the entry point so it can be unit tested.
import { DEFAULT_HOST, isResult } from '@lib/protocol';

import type { JsonValue, Result } from '@lib/protocol';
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
  port: number;
  queue: CommandQueue;
  sessionId: string;
}

export const parsePort = (raw: string | undefined): number => {
  if (raw === undefined || raw === '') {
    return 8765;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`CLAUDE_FIREFOX_PORT must be a port number, got "${raw}".`);
  }
  return port;
};

export const parseTimeout = (raw: string | undefined, fallback: number): number => {
  const timeout = Number(raw ?? fallback);
  if (!Number.isInteger(timeout) || timeout <= 0) {
    throw new Error('CLAUDE_FIREFOX_TIMEOUT_MS must be a positive whole number of milliseconds.');
  }
  return timeout;
};

// The parameter is what a `catch` binds, which TypeScript types as `unknown` by language rule; spelled as a guard so
// the narrowing is the signature rather than something the body does silently.
export const isAddressInUse = (error: unknown): error is Error => {
  return error instanceof Error && 'code' in error && error.code === 'EADDRINUSE';
};

// A thrown fetch is the network refusing the connection; a resolved Response with a bad status is not this.
const isNetworkFailure = (error: unknown): boolean => {
  return error instanceof TypeError;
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

// A leader submits straight to its own queue; a follower posts to the leader's /call and promotes itself on a
// network failure, which is what keeps every other follower's session alive without anyone restarting a session.
export const createSubmit = async ({
  commandTimeoutMs,
  credential,
  host = DEFAULT_HOST,
  http,
  port,
  queue,
  sessionId,
}: CreateSubmitOptions): Promise<{ role: Role;
  submit: Submit; }> => {
  let leading = (await becomeLeaderOrFollower(http)) === 'leader';

  const asLeader: Submit = (tool, args) => {
    return queue.submit(sessionId, tool, args, commandTimeoutMs);
  };

  const asFollower: Submit = async (tool, args) => {
    try {
      return await callLeader({
        args,
        credential,
        host,
        port,
        sessionId,
        tool,
      });
    }
    catch (error) {
      if (!isNetworkFailure(error) || (await becomeLeaderOrFollower(http)) !== 'leader') {
        throw error;
      }
      leading = true;
      return asLeader(tool, args);
    }
  };

  const submit: Submit = (tool, args) => {
    return (leading ? asLeader : asFollower)(tool, args);
  };

  return {
    role: leading ? 'leader' : 'follower',
    submit,
  };
};
