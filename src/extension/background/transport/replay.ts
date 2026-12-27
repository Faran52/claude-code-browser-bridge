import {
  fieldOf,
  isResult,
  type JsonObject,
  type JsonValue,
  type Result,
} from '@lib/protocol';

import { isString, readSession } from '../../storage';

export interface Handled extends JsonObject {
  order: string[];
  results: Record<string, Result>;
}

// Keyed by result, not id, so a command the event page died during is answered rather than repeated.
export interface Ledger {
  // Returns the stored result, or null when the id is new or died mid-dispatch.
  recall: (id: string) => Promise<Result | null>;
  // True if this call won the right to run it; false if another handler already claimed it.
  claim: (id: string) => boolean;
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
const LIMIT = 200;

// Claims are in memory too: replay arrives as one burst, and an async read-modify-write would run it twice.
export const createLedger = (): Ledger => {
  const claimed = new Set<string>();

  const ledger: Ledger = {
    claim: (id: string): boolean => {
      if (claimed.has(id)) {
        return false;
      }

      claimed.add(id);
      return true;
    },

    recall: async (id: string): Promise<Result | null> => {
      const handled = await readSession(KEY, isHandled);
      return handled?.results[id] ?? null;
    },

    record: async (result: Result): Promise<void> => {
      const handled = await readSession(KEY, isHandled);
      const order = [...handled?.order ?? [], result.id].slice(-LIMIT);
      const keep = new Set(order);
      const all = {
        ...handled?.results,
        [result.id]: result,
      };

      // Keep what survived eviction rather than deleting what did not: same outcome, no mutation.
      const results = Object.fromEntries(
        Object.entries(all)
          .filter(([id]) => {
            return keep.has(id);
          }),
      );

      await browser.storage.session.set({
        [KEY]: {
          order,
          results,
        },
      });
    },
  };
  return ledger;
};
