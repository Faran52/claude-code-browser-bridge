import type { JsonObject } from '@lib/protocol';
import type { CommandError, JsonValue } from './protocol';

export type ContentResponse
  = | { data: JsonValue;
    ok: true; }
    | { error: CommandError;
      ok: false; };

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

// What the page world reports. `request-end` carries a null entry for a request that failed.
export type PageEvent
  = | { entry: ConsoleEntry;
    kind: 'console'; }
    | { entry: NetworkEntry | null;
      kind: 'request-end'; }
      | { kind: 'ready' }
      | { kind: 'request-start' };

export type PageMessage = PageEvent & { type: typeof PAGE_BRIDGE };

// What the standalone grant popup reports back to the background page once the user has decided.
export interface PermissionPromptResult extends JsonObject {
  allowed: boolean;
  origin: string;
  type: typeof PERMISSION_PROMPT_RESULT;
}

// A filter, never a credential: postMessage is public, so the listener also checks source and every field.
export const PAGE_BRIDGE = 'claude-firefox/observer';

export const PERMISSION_PROMPT_RESULT = 'claude-firefox/permission-prompt-result';
