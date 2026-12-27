// The wire contract. Both sides import it, so a mismatch is a compile error rather than a runtime surprise.

// Every hop is JSON, so a payload is never a function, a symbol, a class instance or a cycle.
export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;

// An interface, because a `Record` alias cannot close the recursion (TS2456); `PROJECT_SKIPPED` exempts this file.
export interface JsonObject {
  // `| undefined` lets a payload hold optional properties; serialisation drops those keys.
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
  // When the caller stops waiting, in epoch milliseconds. Acting after that would surprise everyone.
  expiresAt: number;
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

interface ImagePart extends JsonObject {
  base64: string;
  kind: 'image';
  mimeType: string;
}

interface TextPart extends JsonObject {
  kind: 'text';
  text: string;
}

// An image must arrive as a Part or the model receives a megabyte of base64 as text.
export type Part
  = | ImagePart
    | TextPart;

// Extends JsonObject because an interface without an index signature is not assignable to its payload.
export interface UploadFile extends JsonObject {
  base64: string;
  mimeType: string;
  name: string;
}

interface SuccessResult extends JsonObject {
  data: JsonValue;
  id: string;
  ok: true;
}

interface FailureResult extends JsonObject {
  error: CommandError;
  id: string;
  ok: false;
}

export type Result
  = | SuccessResult
    | FailureResult;

// The object arm, which is what every payload reader wants before it indexes.
export const isJsonObject = (value: JsonValue): value is JsonObject => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

// One field of a payload, or `undefined` where it is not an object or has no such key.
export const fieldOf = (value: JsonValue, name: string): JsonValue | undefined => {
  return isJsonObject(value) ? value[name] : undefined;
};

export const isCommand = (value: unknown): value is Command => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  return typeof Reflect.get(value, 'id') === 'string'
    && typeof Reflect.get(value, 'tool') === 'string'
    && typeof Reflect.get(value, 'sessionId') === 'string'
    && typeof Reflect.get(value, 'expiresAt') === 'number';
};

// ok:false with no error object would make every reader take `.code` off undefined.
export const isResult = (value: unknown): value is Result => {
  if (typeof value !== 'object' || value === null || typeof Reflect.get(value, 'id') !== 'string') {
    return false;
  }

  // Read inline: `Reflect.get` answers `any`, and `typeof` narrows the expression without a local.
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
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  return typeof Reflect.get(value, 'tool') === 'string'
    && typeof Reflect.get(value, 'sessionId') === 'string'
    && Reflect.get(value, 'args') !== undefined;
};

// The native messaging host, named identically in the manifest the server writes and the extension's lookup.
export const HOST_NAME = 'claude_code_browser_bridge';

// Loopback only. A second server finds the port taken and hands its calls to the first.
export const DEFAULT_PORT = 8765;
export const MAX_PORT = 65_535;
export const DEFAULT_HOST = '127.0.0.1';

// Longer than the longest honest wait: two questions to the user at 30 seconds each, then a page load.
export const COMMAND_TIMEOUT_MS = 90_000;

// Anything can be thrown, and every boundary that catches one has to say something about it.
export const messageOf = (error: unknown): string => {
  return error instanceof Error ? error.message : String(error);
};

export const ok = (id: string, data: JsonValue): Result => {
  const result: Result = {
    data,
    id,
    ok: true,
  };
  return result;
};

export const fail = (id: string, code: ErrorCode, message: string): Result => {
  const result: Result = {
    error: {
      code,
      message,
    },
    id,
    ok: false,
  };
  return result;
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
