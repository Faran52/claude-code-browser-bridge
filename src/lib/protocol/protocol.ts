// The wire contract. Both sides import it, so a mismatch is a compile error rather than a runtime surprise.

export type ErrorCode
  = | 'AMBIGUOUS_TARGET'
    | 'EXTENSION_UNREACHABLE'
    | 'INVALID_ARGS'
    | 'NOT_FOUND'
    | 'NOT_IN_GROUP'
    | 'PERMISSION_REQUIRED'
    | 'SCRIPT_ERROR'
    | 'STALE_REF'
    | 'TAB_GONE'
    | 'TIMEOUT';

export interface CommandError {
  code: ErrorCode;
  message: string;
}

// One command, as delivered in the `data:` field of an SSE event whose `id:` is its sequence.
export interface Command {
  args: unknown;
  id: string;
  tool: string;
}

// An image must arrive as a Part or the model receives a megabyte of base64 as text.
export type Part
  = | {
    base64: string;
    kind: 'image';
    mimeType: string;
  }
  | {
    kind: 'text';
    text: string;
  };

// A file on its way to a page: read from disk by the server, rebuilt as a File by the content script.
export interface UploadFile {
  base64: string;
  mimeType: string;
  name: string;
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

export const isCommand = (value: unknown): value is Command => {
  return typeof value === 'object'
    && value !== null
    && typeof Reflect.get(value, 'id') === 'string'
    && typeof Reflect.get(value, 'tool') === 'string';
};

// ok:false with no error object would make every reader take `.code` off undefined.
export const isResult = (value: unknown): value is Result => {
  if (typeof value !== 'object' || value === null || typeof Reflect.get(value, 'id') !== 'string') {
    return false;
  }
  const ok: unknown = Reflect.get(value, 'ok');
  if (typeof ok !== 'boolean') {
    return false;
  }
  if (ok) {
    return true;
  }
  const error: unknown = Reflect.get(value, 'error');
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  return typeof Reflect.get(error, 'code') === 'string' && typeof Reflect.get(error, 'message') === 'string';
};

export const isPart = (value: unknown): value is Part => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const kind: unknown = Reflect.get(value, 'kind');
  return kind === 'image' || kind === 'text';
};

// The native messaging host, named identically in the manifest the server writes and the extension's lookup.
export const HOST_NAME = 'claude_firefox';

// Loopback only. A second server instance is expected to fail on EADDRINUSE and exit.
export const DEFAULT_PORT = 8765;
export const DEFAULT_HOST = '127.0.0.1';

// Doubles as the queue's eviction bound: Claude Code awaits each call, so a late one is worthless.
export const COMMAND_TIMEOUT_MS = 30_000;

// Anything can be thrown, and every boundary that catches one has to say something about it.
export const messageOf = (error: unknown): string => {
  return error instanceof Error ? error.message : String(error);
};

export const ok = (id: string, data: unknown): Result => {
  return { data, id, ok: true };
};

export const fail = (id: string, code: ErrorCode, message: string): Result => {
  return { error: { code, message }, id, ok: false };
};

// Thrown inside the extension and converted to a `Result` at the router boundary.
export class CommandFailure extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'CommandFailure';
    this.code = code;
  }
}
