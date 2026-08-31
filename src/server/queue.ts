import { randomUUID } from 'node:crypto';

import { COMMAND_TIMEOUT_MS, fail } from '@lib/protocol';

import type {
  Command,
  JsonValue,
  Result,
} from '@lib/protocol';

interface Waiting {
  command: Command;
  seq: number;
  settle: (result: Result) => void;
  timer: ReturnType<typeof setTimeout>;
}

export type Emit = (seq: number, command: Command) => void;

// Bounded by the tool timeout rather than by size, so it needs no eviction policy.
export class CommandQueue {
  private seq = 0;
  private readonly waiting = new Map<string, Waiting>();
  private emit: Emit | null = null;

  // True while an extension holds the SSE stream open.
  get connected(): boolean {
    return this.emit !== null;
  }

  get depth(): number {
    return this.waiting.size;
  }

  // Never rejects: a failure is a `Result` with `ok: false`, so callers have one shape.
  submit(sessionId: string, tool: string, args: JsonValue, timeoutMs = COMMAND_TIMEOUT_MS): Promise<Result> {
    this.seq += 1;
    const seq = this.seq;
    const command: Command = {
      args,
      id: randomUUID(),
      sessionId,
      tool,
    };

    return new Promise<Result>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(command.id);
        resolve(this.emit === null
          ? fail(command.id, 'EXTENSION_UNREACHABLE', 'No extension is connected. Is Firefox open with it loaded?')
          : fail(command.id, 'TIMEOUT', `${tool} did not answer within ${String(timeoutMs)}ms.`));
      }, timeoutMs);

      this.waiting.set(command.id, {
        command,
        seq,
        settle: resolve,
        timer,
      });
      this.send(seq, command);
    });
  }

  // Neither a command that will not serialise nor a stream already gone may reject the caller.
  private send(seq: number, command: Command): void {
    try {
      this.emit?.(seq, command);
    }
    catch {
      // The waiting entry stays, so its timeout answers the caller and a reconnect replays it.
    }
  }

  // Deliver a result from the extension. Returns false for an id we are no longer waiting on.
  settle(result: Result): boolean {
    const entry = this.waiting.get(result.id);
    if (entry === undefined) {
      return false;
    }
    clearTimeout(entry.timer);
    this.waiting.delete(result.id);
    entry.settle(result);
    return true;
  }

  // Replays anything still waiting past `lastEventId`, which is SSE's own resume mechanism.
  attach(emit: Emit, lastEventId = 0): void {
    this.emit = emit;
    // Map preserves insertion order and seq increments once per insert, so it is already sorted.
    for (const { command, seq } of this.waiting.values()) {
      if (seq > lastEventId) {
        this.send(seq, command);
      }
    }
  }

  // Only the emitting stream may detach: a reconnect is accepted before the old socket's close arrives.
  detach(emit: Emit): void {
    if (this.emit === emit) {
      this.emit = null;
    }
  }

  // Fail everything outstanding. Used on shutdown so no MCP call hangs past the process.
  drain(): void {
    for (const entry of this.waiting.values()) {
      clearTimeout(entry.timer);
      entry.settle(fail(entry.command.id, 'EXTENSION_UNREACHABLE', 'Server shutting down.'));
    }
    this.waiting.clear();
  }
}
