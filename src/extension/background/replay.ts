import type { Result } from '@shared';

export interface Handled {
  order: string[];
  results: Record<string, Result>;
}

/**
 * Remembers what has already been run, so a replayed command is answered rather than repeated —
 * but keyed by *result*, not by id, so a command the event page died halfway through is re-run
 * rather than answered with nothing.
 */
export interface Ledger {
  /** Returns the stored result, or null when the id is new or died mid-dispatch. */
  recall: (id: string) => Promise<Result | null>;
  /** True if this call won the right to run it; false if another handler already claimed it. */
  claim: (id: string) => boolean;
  record: (result: Result) => Promise<void>;
}

const KEY = 'handled';
const LIMIT = 200;

/**
 * Claims are held in memory as well as in storage: replay arrives as one synchronous burst, and an
 * async read-modify-write would lose updates and run a command twice. Storage covers the one case
 * the `Set` cannot — a page death.
 */
export const createLedger = (): Ledger => {
  const claimed = new Set<string>();

  return {
    claim: (id: string): boolean => {
      if (claimed.has(id)) {
        return false;
      }
      claimed.add(id);
      return true;
    },

    recall: async (id: string): Promise<Result | null> => {
      const { [KEY]: handled } = await browser.storage.session.get(KEY) as { handled?: Handled };
      return handled?.results[id] ?? null;
    },

    record: async (result: Result): Promise<void> => {
      const { [KEY]: handled } = await browser.storage.session.get(KEY) as { handled?: Handled };
      const order = [...handled?.order ?? [], result.id].slice(-LIMIT);
      const keep = new Set(order);
      const results = { ...handled?.results, [result.id]: result };

      for (const id of Object.keys(results)) {
        if (!keep.has(id)) {
          // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- keys are command ids.
          delete results[id];
        }
      }

      await browser.storage.session.set({ [KEY]: { order, results } });
    },
  };
};
