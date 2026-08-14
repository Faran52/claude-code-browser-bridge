// The wire contract between the MCP server and the extension. Both sides import this file, so a
// mismatch is a compile error rather than a runtime surprise.

export type ErrorCode
  = | 'AMBIGUOUS_TARGET'
    | 'EXTENSION_UNREACHABLE'
    | 'INVALID_ARGS'
    | 'NOT_FOUND'
    | 'PERMISSION_REQUIRED'
    | 'SCRIPT_ERROR'
    | 'STALE_REF'
    | 'TAB_GONE'
    | 'TIMEOUT';

export interface CommandError {
  code: ErrorCode;
  message: string;
}

/** One command, as delivered in the `data:` field of an SSE event whose `id:` is its sequence. */
export interface Command {
  args: unknown;
  id: string;
  tool: string;
}

export type Result
  = | {
    data: unknown;
    id: string;
    ok: true;
  }
  | {
    error: CommandError;
    id: string;
    ok: false;
  };

/** Loopback only. A second server instance is expected to fail on EADDRINUSE and exit. */
export const DEFAULT_PORT = 8765;
export const DEFAULT_HOST = '127.0.0.1';

/** Doubles as the queue's eviction bound: Claude Code awaits each call, so a late one is worthless. */
export const COMMAND_TIMEOUT_MS = 30_000;

export const ok = (id: string, data: unknown): Result => {
  return { data, id, ok: true };
};

export const fail = (id: string, code: ErrorCode, message: string): Result => {
  return { error: { code, message }, id, ok: false };
};

/** Thrown inside the extension and converted to a `Result` at the router boundary. */
export class CommandFailure extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'CommandFailure';
    this.code = code;
  }
}
