import type { CommandError } from './protocol';

export type ContentResponse
  = | { data: unknown; ok: true }
    | { error: CommandError; ok: false };

export interface ConsoleEntry {
  at: number;
  level: string;
  text: string;
}

// method and status come from the fetch/XHR wrapper, initiatorType from PerformanceObserver. One set or the other.
export interface NetworkEntry {
  at: number;
  durationMs: number;
  initiatorType?: string;
  method?: string;
  status?: number;
  url: string;
}

// What the page world reports. `request-end` carries a null entry for a request that failed.
export type PageEvent
  = | { entry: ConsoleEntry; kind: 'console' }
    | { entry: NetworkEntry | null; kind: 'request-end' }
    | { kind: 'ready' }
    | { kind: 'request-start' };

export type PageMessage = PageEvent & { type: typeof PAGE_BRIDGE };

// A filter, never a credential: postMessage is public, so the listener also checks source and every field.
export const PAGE_BRIDGE = 'claude-firefox/observer';
