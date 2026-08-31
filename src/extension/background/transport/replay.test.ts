import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { fail, ok } from '@lib/protocol';

import { installBrowserFake, uninstallBrowserFake } from '@mocks/index';

import { createLedger } from './replay';

import type { Controls } from '@mocks/index';
import type { Handled } from './replay';

let browserFake: Controls;

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
});

const isHandled = (value: unknown): value is Handled => {
  return typeof value === 'object' && value !== null && Array.isArray(Reflect.get(value, 'order'));
};

const stored = (): Handled | undefined => {
  const value = browserFake.session.get('handled');
  return isHandled(value) ? value : undefined;
};

const afterPageDeath = createLedger;

describe('the replay invariant', () => {
  it('answers a finished command from the record instead of running it again', async () => {
    const first = createLedger();
    expect(first.claim('c1')).toBe(true);
    await first.record(ok('c1', { clicked: true }));

    const revived = afterPageDeath();

    await expect(revived.recall('c1')).resolves.toEqual({
      data: { clicked: true },
      id: 'c1',
      ok: true,
    });
  });

  it('re-runs a command that was interrupted mid-dispatch', async () => {
    const first = createLedger();
    expect(first.claim('c2')).toBe(true);

    const revived = afterPageDeath();

    expect(await revived.recall('c2')).toBeNull();
    expect(revived.claim('c2')).toBe(true);
  });

  it('recalls nothing for an id it has never seen', async () => {
    await expect(createLedger().recall('unknown')).resolves.toBeNull();
  });

  it('re-runs rather than answering from a record that no longer holds results', async () => {
    for (const corrupt of [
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
        order: ['c9'],
        results: 'not an object',
      },
    ]) {
      browserFake.session.set('handled', corrupt);

      await expect(createLedger().recall('c9')).resolves.toBeNull();
    }
  });

  it('recalls nothing for an id claimed but not recorded, even within one page life', async () => {
    const ledger = createLedger();
    ledger.claim('c3');
    await ledger.record(ok('other', null));

    await expect(ledger.recall('c3')).resolves.toBeNull();
  });
});

describe('claim', () => {
  it('lets exactly one of two concurrent handlers run the command', () => {
    const ledger = createLedger();

    const winners = [ledger.claim('c4'), ledger.claim('c4')];

    expect(winners).toEqual([true, false]);
  });

  it('does not block a different id', () => {
    const ledger = createLedger();

    expect([ledger.claim('a'), ledger.claim('b')]).toEqual([true, true]);
  });
});

describe('record', () => {
  it('keeps insertion order and the result under its id', async () => {
    const ledger = createLedger();
    await ledger.record(ok('a', 1));
    await ledger.record(fail('b', 'TIMEOUT', 'too slow'));

    expect(stored()?.order).toEqual(['a', 'b']);
    await expect(ledger.recall('b')).resolves.toMatchObject({
      error: { code: 'TIMEOUT' },
      ok: false,
    });
  });

  it('evicts the oldest once 200 results are held', async () => {
    const ledger = createLedger();
    for (let i = 0; i < 201; i += 1) {
      await ledger.record(ok(`id${String(i)}`, i));
    }

    const handled = stored();
    expect(handled?.order).toHaveLength(200);
    expect(handled?.order[0]).toBe('id1');
    expect(Object.keys(handled?.results ?? {})).toHaveLength(200);
    await expect(ledger.recall('id0')).resolves.toBeNull();
    await expect(ledger.recall('id200')).resolves.toMatchObject({ data: 200 });
  });

  it('overwrites rather than duplicating when the same id is recorded twice', async () => {
    const ledger = createLedger();
    await ledger.record(ok('same', 'first'));
    await ledger.record(ok('same', 'second'));

    expect(stored()?.order).toEqual(['same', 'same']);
    await expect(ledger.recall('same')).resolves.toMatchObject({ data: 'second' });
  });
});
