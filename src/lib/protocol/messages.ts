import type { JsonObject } from '.';
import type { CommandError, JsonValue } from './protocol';

interface ContentSuccess {
  data: JsonValue;
  ok: true;
}

interface ContentFailure {
  error: CommandError;
  ok: false;
}

export type ContentResponse
  = | ContentSuccess
    | ContentFailure;

// What the page measures for a screenshot, all in CSS pixels but the ratio.
export interface PageMetrics extends JsonObject {
  devicePixelRatio: number;
  scrollHeight: number;
  scrollY: number;
  viewportHeight: number;
  viewportWidth: number;
}

export interface ConsoleEntry extends JsonObject {
  at: number;
  level: string;
  text: string;
}

// method and status come from the fetch/XHR wrapper, initiatorType from PerformanceObserver. One set or the other.
export interface NetworkEntry extends JsonObject {
  at: number;
  durationMs: number;
  initiatorType?: string;
  method?: string;
  status?: number;
  url: string;
}

interface ConsoleEvent {
  entry: ConsoleEntry;
  kind: 'console';
}

interface NetworkEvent {
  entry: NetworkEntry | null;
  kind: 'request-end';
}

interface ReadyEvent {
  kind: 'ready';
}

interface RequestStartEvent {
  kind: 'request-start';
}

// What the page world reports. `request-end` carries a null entry for a request that failed.
export type PageEvent
  = | ConsoleEvent
    | NetworkEvent
    | ReadyEvent
    | RequestStartEvent;

interface PageTag {
  type: typeof PAGE_BRIDGE;
}

export type PageMessage = PageEvent & PageTag;

// What the standalone grant popup reports back to the background page once the user has decided.
export interface PermissionPromptResult extends JsonObject {
  allowed: boolean;
  origin: string;
  type: typeof PERMISSION_PROMPT_RESULT;
}

// A filter, never a credential: postMessage is public, so the listener also checks source and every field.
export const PAGE_BRIDGE = 'claude-code-browser-bridge/observer';

// Sent by an open popup or settings tab that is still waiting for a connection.
export const CONNECT_NOW = 'claude-code-browser-bridge/connect-now';

export const PERMISSION_PROMPT_RESULT = 'claude-code-browser-bridge/permission-prompt-result';
