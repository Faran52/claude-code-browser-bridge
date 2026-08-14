// The canonical import for shared *values* is `@shared`. The three zod-free bundles — content
// (13kB), options (3kB) and the native broker — import values from `@shared/protocol` instead,
// because this barrel re-exports tools.ts and so drags zod in with it. Types are erased either way.

export type {
  ContentRequest,
  ContentResponse,
} from './messages';
export type {
  Command,
  CommandError,
  ErrorCode,
  Result,
} from './protocol';
export {
  COMMAND_TIMEOUT_MS,
  CommandFailure,
  DEFAULT_HOST,
  DEFAULT_PORT,
  fail,
  ok,
} from './protocol';
export type {
  ToolArgs,
  ToolName,
} from './tools';
export {
  isToolName,
  TOOL_DESCRIPTIONS,
  TOOL_NAMES,
  TOOL_SCHEMAS,
  TOOL_TARGET,
} from './tools';
