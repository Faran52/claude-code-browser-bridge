import {
  fail,
  fieldOf,
  isResult,
  type JsonObject,
  type JsonValue,
  type Result,
} from '@lib/protocol';

import {
  isString,
  readSession,
  writeSession,
} from '../../storage';

export interface Handled extends JsonObject {
  order: string[];
  results: Record<string, Result>;
}

// The server resends what it got no answer to, and a click must not happen twice because an answer was lost.
export interface Ledger {
  // Written before the work starts, so that a command cut short is known to have begun.
  begin: (id: string) => Promise<void>;
  // The answer to resend, or null when the id is new.
  recall: (id: string) => Promise<Result | null>;
  record: (result: Result) => Promise<void>;
}

// Every stored result, not just the shape holding them: `recall` hands one straight back to the server.
const isHandled = (value: JsonValue): value is Handled => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const order = fieldOf(value, 'order');
  const results = fieldOf(value, 'results');

  if (!Array.isArray(order) || !order.every(isString)) {
    return false;
  }

  if (typeof results !== 'object' || results === null) {
    return false;
  }

  return Object.values(results).every(isResult);
};

const KEY = 'handled';

// Fifty answers of this size are half of what session storage holds.
const LIMIT = 50;
const MAX_CHARS = 100_000;

const interrupted = (id: string): Result => {
  return fail(
    id,
    'SCRIPT_ERROR',
    'Firefox stopped the extension while this was running, so it may or may not have happened. '
    + 'Look at the page before repeating it.',
  );
};

const compact = (result: Result): Result => {
  return JSON.stringify(result).length <= MAX_CHARS
    ? result
    : fail(result.id, 'SCRIPT_ERROR', 'This finished, but its answer was lost on the way. Ask for it again.');
};

export const createLedger = (): Ledger => {
  const store = async (result: Result): Promise<void> => {
    try {
      const handled = await readSession(KEY, isHandled);
      const earlier = (handled?.order ?? [])
        .filter((id) => {
          return id !== result.id;
        });
      const order = [...earlier, result.id].slice(-LIMIT);
      const all = {
        ...handled?.results,
        [result.id]: compact(result),
      };
      const results = Object.fromEntries(
        Object.entries(all)
          .filter(([id]) => {
            return order.includes(id);
          }),
      );

      await writeSession(KEY, {
        order,
        results,
      });
    }
    catch {
      // Storage being full must not cost the caller an answer that is already in hand.
    }
  };

  const ledger: Ledger = {
    begin: async (id: string): Promise<void> => {
      await store(interrupted(id));
    },

    recall: async (id: string): Promise<Result | null> => {
      const handled = await readSession(KEY, isHandled);
      return handled?.results[id] ?? null;
    },

    record: store,
  };
  return ledger;
};
