import type { CommandError } from './protocol';

/** `tabs.sendMessage` between the background page and content scripts. Never leaves the browser. */
export interface ContentRequest {
  args: unknown;
  kind: 'command';
  tool: string;
}

export type ContentResponse
  = | { data: unknown; ok: true }
    | { error: CommandError; ok: false };
