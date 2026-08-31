// The wire contract. Both sides import it, so a mismatch is a compile error rather than a runtime surprise.

/**
 * What can actually cross the wire. Every hop is JSON: the server writes `data:` into an SSE frame and the extension
 * posts a JSON body back, so a payload is never a function, a symbol, a class instance or a cycle. `unknown` claimed
 * it might be any of those.
 *
 * Naming it is what lets a reader index into a payload. Every `Reflect.get(data, 'tabIds')` below existed only because
 * `data` was `unknown`; with the object arm narrowed, `data[name]` is a `JsonValue` and the guard does the narrowing
 * instead of a reach around the type.
 */
export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;

/**
 * The index signature is the honest shape of a JSON object and there is no other spelling of it: a type alias to
 * `Record<string, JsonValue>` cannot close the recursion (TS2456), and an interface is what resolves it lazily. This
 * is why `protocol.ts` is the one file in `PROJECT_SKIPPED` in `scripts/checkBannedPatterns.ts`. The floor bans index
 * signatures because they are usually a dodge around building a type; here the type being built *is* "string keys to
 * JSON values", and naming it once here is what removed seventy `unknown`s from the files that read a payload.
 */
export interface JsonObject {
  /**
   * `| undefined` because an optional property is the normal shape of a payload built in TypeScript, and it is also
   * what indexing already answers under `noUncheckedIndexedAccess`. Serialisation drops those keys, which is the
   * same thing said at runtime.
   */
  [key: string]: JsonValue | undefined;
}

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

// A payload like every other: it is serialised into a Result and read back on the other side.
export interface CommandError extends JsonObject {
  code: ErrorCode;
  message: string;
}

// One command, as delivered in the `data:` field of an SSE event whose `id:` is its sequence.
export interface Command {
  args: JsonValue;
  id: string;
  // Which server process asked, leader or follower, so the extension groups tabs by session, not by connection.
  sessionId: string;
  tool: string;
}

// A follower's POST /call body: the same tool call it would otherwise have run against its own queue.
export interface CallBody extends JsonObject {
  args: JsonValue;
  sessionId: string;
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

/**
 * A file on its way to a page: read from disk by the server, rebuilt as a File by the content script. Declared as a
 * `JsonObject` because that is what it is, and because an interface without one carries no index signature, so it
 * would not be assignable to the payload type it is always sent inside.
 */
export interface UploadFile extends JsonObject {
  base64: string;
  mimeType: string;
  name: string;
}

export type Result
  = | {
    data: JsonValue;
    id: string;
    ok: true;
  }
  | {
    error: CommandError;
    id: string;
    ok: false;
  };

// The object arm, which is what every payload reader wants before it indexes.
export const isJsonObject = (value: JsonValue): value is JsonObject => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

// One field of a payload, or `undefined` where it is not an object or has no such key.
export const fieldOf = (value: JsonValue, name: string): JsonValue | undefined => {
  return isJsonObject(value) ? value[name] : undefined;
};

export const isCommand = (value: unknown): value is Command => {
  return typeof value === 'object'
    && value !== null
    && typeof Reflect.get(value, 'id') === 'string'
    && typeof Reflect.get(value, 'tool') === 'string'
    && typeof Reflect.get(value, 'sessionId') === 'string';
};

// ok:false with no error object would make every reader take `.code` off undefined.
export const isResult = (value: unknown): value is Result => {
  if (typeof value !== 'object' || value === null || typeof Reflect.get(value, 'id') !== 'string') {
    return false;
  }
  // Read inline rather than bound to a local: `Reflect.get` answers `any`, and the only honest annotation for that
  // local is the one the type floor bans. `typeof` narrows the expression just as well.
  if (typeof Reflect.get(value, 'ok') !== 'boolean') {
    return false;
  }
  if (Reflect.get(value, 'ok') === true) {
    return true;
  }

  const error = Reflect.get(value, 'error') as JsonValue;

  if (typeof error !== 'object' || error === null) {
    return false;
  }
  return typeof Reflect.get(error, 'code') === 'string' && typeof Reflect.get(error, 'message') === 'string';
};

export const isPart = (value: unknown): value is Part => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  return Reflect.get(value, 'kind') === 'image' || Reflect.get(value, 'kind') === 'text';
};

export const isCallBody = (value: unknown): value is CallBody => {
  return typeof value === 'object'
    && value !== null
    && typeof Reflect.get(value, 'tool') === 'string'
    && typeof Reflect.get(value, 'sessionId') === 'string'
    && Reflect.get(value, 'args') !== undefined;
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

export const ok = (id: string, data: JsonValue): Result => {
  return {
    data,
    id,
    ok: true,
  };
};

export const fail = (id: string, code: ErrorCode, message: string): Result => {
  return {
    error: {
      code,
      message,
    },
    id,
    ok: false,
  };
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
