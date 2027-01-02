import { randomUUID } from 'node:crypto';

import {
  type Command,
  COMMAND_TIMEOUT_MS,
  fail,
  type JsonValue,
  type Result,
} from '@lib/protocol';

interface Waiting {
  command: Command;
  settle: (result: Result) => void;
  timer: ReturnType<typeof setTimeout>;
}

export type Emit = (command: Command) => void;

// Bounded by the tool timeout rather than by size, so it needs no eviction policy.
export class CommandQueue {
  private readonly waiting = new Map<string, Waiting>();

  // Oldest first. Two browsers can be attached, and when the newer one leaves the older takes over again.
  private emitters: Emit[] = [];

  // True while an extension holds the SSE stream open.
  get connected(): boolean {
    return this.emitters.length > 0;
  }

  get depth(): number {
    return this.waiting.size;
  }

  // Never rejects: a failure is a `Result` with `ok: false`, so callers have one shape.
  submit(sessionId: string, tool: string, args: JsonValue, timeoutMs = COMMAND_TIMEOUT_MS): Promise<Result> {
    const command: Command = {
      args,
      expiresAt: Date.now() + timeoutMs,
      id: randomUUID(),
      sessionId,
      tool,
    };

    return new Promise<Result>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(command.id);

        resolve(this.connected
          ? fail(command.id, 'TIMEOUT', `${tool} did not answer within ${String(timeoutMs)}ms.`)
          : fail(command.id, 'EXTENSION_UNREACHABLE', 'No extension is connected. Is Firefox open with it loaded?'));
      }, timeoutMs);

      this.waiting.set(command.id, {
        command,
        settle: resolve,
        timer,
      });

      this.send(command);
    });
  }

  // Neither a command that will not serialise nor a stream already gone may reject the caller.
  private send(command: Command): void {
    try {
      for (const emit of this.emitters.slice(-1)) {
        emit(command);
      }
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

  // Everything unanswered goes out again: the extension knows by id what it already ran.
  attach(emit: Emit): void {
    this.emitters = [...this.emitters, emit];

    for (const { command } of this.waiting.values()) {
      this.send(command);
    }
  }

  // By identity: a reconnect is accepted before the old socket's close arrives.
  detach(emit: Emit): void {
    this.emitters = this.emitters
      .filter((attached) => {
        return attached !== emit;
      });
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
