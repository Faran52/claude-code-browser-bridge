import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { fail, ok } from '@lib/protocol';

import {
  type Controls,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import { createLedger, type Handled } from './replay';

let browserFake: Controls;

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
});

const isHandled = (value: unknown): value is Handled => {
  const isValid = typeof value === 'object' && value !== null && Array.isArray(Reflect.get(value, 'order'));
  return isValid;
};

const stored = (): Handled | undefined => {
  const value = browserFake.session.get('handled');
  return isHandled(value) ? value : undefined;
};

const afterPageDeath = createLedger;

describe('the replay invariant', () => {
  it('answers a finished command from the record instead of running it again', async () => {
    const first = createLedger();
    await first.begin('c1');
    await first.record(ok('c1', { clicked: true }));

    const revived = afterPageDeath();

    const recalled = revived.recall('c1');

    await expect(recalled).resolves.toEqual({
      data: { clicked: true },
      id: 'c1',
      ok: true,
    });
  });

  it('says a command cut short may have happened, instead of running it again', async () => {
    const first = createLedger();
    await first.begin('c2');

    const revived = afterPageDeath();
    const recalled = revived.recall('c2');

    await expect(recalled).resolves.toEqual(fail(
      'c2',
      'SCRIPT_ERROR',
      'Firefox stopped the extension while this was running, so it may or may not have happened. '
      + 'Look at the page before repeating it.',
    ));
  });

  it('recalls nothing for an id it has never seen', async () => {
    const recalled = createLedger().recall('unknown');
    await expect(recalled).resolves.toBeNull();
  });

  it('re-runs rather than answering from a record that no longer holds results', async () => {
    const items = [
      {
        order: ['c9'],
        results: {
          c9: {
            id: 'c9',
            ok: 'yes',
          },
        },
      },
      {
        order: [7],
        results: { c9: ok('c9', null) },
      },
      {
        order: ['c9', 7],
        results: { c9: ok('c9', null) },
      },
      {
        order: ['c9', 'c8'],
        results: {
          c8: 'junk',
          c9: ok('c9', null),
        },
      },
      {
        order: ['c9'],
        results: 'not an object',
      },
      {
        order: ['c9'],
        results: null,
      },
      'not an object',
    ];

    for (const corrupt of items) {
      browserFake.session.set('handled', corrupt);

      const recalled = createLedger().recall('c9');
      await expect(recalled).resolves.toBeNull();
    }
  });
});

describe('record', () => {
  it('keeps insertion order and the result under its id', async () => {
    const ledger = createLedger();
    await ledger.record(ok('a', 1));
    await ledger.record(fail('b', 'TIMEOUT', 'too slow'));

    expect(stored()?.order).toEqual(['a', 'b']);

    const recalled = ledger.recall('b');

    await expect(recalled).resolves.toMatchObject({
      error: { code: 'TIMEOUT' },
      ok: false,
    });
  });

  it('evicts the oldest once 50 results are held', async () => {
    const ledger = createLedger();

    for (let i = 0; i < 51; i += 1) {
      await ledger.record(ok(`id${String(i)}`, i));
    }

    const handled = stored();
    expect(handled?.order).toHaveLength(50);
    expect(handled?.order[0]).toBe('id1');
    const keys = Object.keys(handled?.results ?? {});
    expect(keys).toHaveLength(50);
    const recalled = ledger.recall('id0');
    await expect(recalled).resolves.toBeNull();
    const newest = ledger.recall('id50');
    await expect(newest).resolves.toMatchObject({ data: 50 });
  });

  it('overwrites rather than duplicating when the same id is recorded twice', async () => {
    const ledger = createLedger();
    await ledger.record(ok('same', 'first'));
    await ledger.record(ok('same', 'second'));

    expect(stored()?.order).toEqual(['same']);
    const recalled = ledger.recall('same');
    await expect(recalled).resolves.toMatchObject({ data: 'second' });
  });

  it('keeps a note in place of an answer too large to hold on to', async () => {
    const ledger = createLedger();
    const picture = 'x'.repeat(100_001);
    await ledger.record(ok('big', picture));

    const recalled = ledger.recall('big');

    await expect(recalled).resolves.toEqual(fail(
      'big',
      'SCRIPT_ERROR',
      'This finished, but its answer was lost on the way. Ask for it again.',
    ));
  });

  it('keeps an answer of exactly the size allowed', async () => {
    const ledger = createLedger();
    const { length } = JSON.stringify(ok('full', ''));
    const answer = ok('full', 'x'.repeat(100_000 - length));
    await ledger.record(answer);

    const recalled = ledger.recall('full');
    await expect(recalled).resolves.toEqual(answer);
  });

  it('carries on when storage is full, because the answer in hand still counts', async () => {
    const ledger = createLedger();
    vi.spyOn(browser.storage.session, 'set').mockRejectedValueOnce(new Error('quota exceeded'));

    const recorded = ledger.record(ok('a', 1));
    await expect(recorded).resolves.toBeUndefined();
  });
});
