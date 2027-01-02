import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest';

import { CommandFailure } from '@lib/protocol';

import { type Waited, waitFor } from './waiting';

type Settled = CommandFailure | Waited;

const network = vi.hoisted(() => {
  const result = {
    inFlight: 0,
    quietAt: 0,
  };
  return result;
});

vi.mock('./observers', () => {
  const result = {
    inFlightCount: () => {
      return network.inFlight;
    },
    quietSince: () => {
      return network.quietAt;
    },
  };
  return result;
});

const givePhysicalSize = (): void => {
  Element.prototype.getBoundingClientRect = function rect(this: Element): DOMRect {
    const style = this.ownerDocument.defaultView?.getComputedStyle(this);
    const hidden = style?.display === 'none';
    const box = hidden ? 0 : 20;
    const rect: DOMRect = {
      bottom: box,
      height: box,
      left: 0,
      right: box,
      top: 0,
      width: box,
      x: 0,
      y: 0,
      toJSON: () => {
        return {};
      },
    };
    return rect;
  };
};

beforeEach(() => {
  vi.useFakeTimers();
  givePhysicalSize();
  document.body.innerHTML = '';
  network.inFlight = 0;
  network.quietAt = Date.now() - 10_000;
});

afterEach(() => {
  vi.useRealTimers();
});

const settle = async (args: Parameters<typeof waitFor>[0]): Promise<Settled> => {
  try {
    return await waitFor(args);
  }
  catch (error) {
    if (error instanceof CommandFailure) {
      return error;
    }

    throw error;
  }
};

const asFailure = (outcome: Settled): CommandFailure => {
  if (outcome instanceof CommandFailure) {
    return outcome;
  }

  throw new Error(`expected a CommandFailure, got ${JSON.stringify(outcome)}`);
};

const watch = (pending: Promise<Settled>): Mock<(outcome: Settled) => void> => {
  const settled = vi.fn<(outcome: Settled) => void>();

  const report = async (): Promise<void> => {
    const outcome = await pending;
    settled(outcome);
  };

  void report();
  return settled;
};

const failureOf = async (pending: Promise<Settled>, ms = 10_000): Promise<CommandFailure> => {
  const settled = watch(pending);
  await vi.advanceTimersByTimeAsync(ms);
  expect(settled).toHaveBeenCalledOnce();
  const value = await pending;
  return asFailure(value);
};

describe('argument validation', () => {
  it('refuses a wait with no condition at all, rather than returning instantly', async () => {
    const outcome = await settle({});

    expect(asFailure(outcome).code).toBe('INVALID_ARGS');
    expect(asFailure(outcome).message).toContain('at least one condition');
  });

  it('names a malformed selector as bad arguments, whichever condition carries it', async () => {
    const settleResult = await settle({ element: 'div:::' });
    const element = asFailure(settleResult);
    const nextSettleResult = await settle({ gone: 'span[[' });
    const gone = asFailure(nextSettleResult);

    expect([element.code, gone.code]).toEqual(['INVALID_ARGS', 'INVALID_ARGS']);
    expect(element.message).toContain('not a valid CSS selector');
  });
});

describe('element', () => {
  it('resolves once the selector matches a visible element', async () => {
    document.body.innerHTML = '<div class="ready">ok</div>';

    const waited = waitFor({ element: '.ready' });
    await expect(waited).resolves.toEqual({ waited: true });
  });

  it('keeps waiting while the element is present but hidden', async () => {
    document.body.innerHTML = '<div class="ready" style="display:none">ok</div>';

    const failure = await failureOf(settle({ element: '.ready' }));

    expect(failure.code).toBe('TIMEOUT');
    expect(failure.message).toContain('element .ready');
  });

  it('resolves when the element appears part-way through the wait', async () => {
    const pending = settle({ element: '.late' });
    await vi.advanceTimersByTimeAsync(300);
    document.body.innerHTML = '<div class="late">here</div>';
    await vi.advanceTimersByTimeAsync(200);

    await expect(pending).resolves.toEqual({ waited: true });
  });
});

describe('gone', () => {
  it('resolves immediately when nothing matches', async () => {
    const waited = waitFor({ gone: '.spinner' });
    await expect(waited).resolves.toEqual({ waited: true });
  });

  it('counts a hidden element as gone', async () => {
    document.body.innerHTML = '<div class="spinner" style="display:none"></div>';

    const waited = waitFor({ gone: '.spinner' });
    await expect(waited).resolves.toEqual({ waited: true });
  });

  it('times out while the element is still there and visible', async () => {
    document.body.innerHTML = '<div class="spinner">loading</div>';

    const failure = await failureOf(settle({ gone: '.spinner' }));

    expect(failure.message).toContain('.spinner to disappear');
  });
});

describe('text', () => {
  it('resolves once the text is on the page', async () => {
    document.body.innerHTML = '<p>Payment received</p>';

    const waited = waitFor({ text: 'Payment received' });
    await expect(waited).resolves.toEqual({ waited: true });
  });

  it('times out when the text never appears', async () => {
    const failure = await failureOf(settle({ text: 'Payment received' }));

    expect(failure.message).toContain('text "Payment received"');
  });
});

describe('networkIdle', () => {
  it('resolves when nothing is in flight and it has been quiet long enough', async () => {
    const waited = waitFor({ networkIdle: true });
    await expect(waited).resolves.toEqual({ waited: true });
  });

  it('waits while a request is in flight', async () => {
    network.inFlight = 1;

    const failure = await failureOf(settle({ networkIdle: true }));

    expect(failure.message).toContain('network idle');
  });

  it('waits out the 500ms quiet window after the last request, and no longer', async () => {
    network.quietAt = Date.now();
    const pending = settle({ networkIdle: true });
    const settled = watch(pending);
    await vi.advanceTimersByTimeAsync(499);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toHaveBeenCalledWith({ waited: true });
  });

  it('is not requested when networkIdle is false', async () => {
    network.inFlight = 5;

    const waited = waitFor({
      networkIdle: false,
      text: '',
    });
    await expect(waited).resolves.toEqual({ waited: true });
  });
});

describe('composition', () => {
  it('waits for every condition, not the first one to be met', async () => {
    document.body.innerHTML = '<div class="ready">ok</div>';
    network.inFlight = 1;

    const failure = await failureOf(settle({
      element: '.ready',
      networkIdle: true,
    }));

    expect(failure.message).toBe('Timed out after 10000ms waiting for network idle.');
  });

  it('names every unmet condition in the timeout message', async () => {
    document.body.innerHTML = '<div class="spinner">loading</div>';
    network.inFlight = 1;

    const failure = await failureOf(settle({
      element: '.ready',
      gone: '.spinner',
      networkIdle: true,
      text: 'done',
    }));

    expect(failure.message).toBe(
      'Timed out after 10000ms waiting for element .ready and .spinner to disappear and text "done" and network idle.',
    );
  });

  it('honours a custom timeout and reports it', async () => {
    const failure = await failureOf(settle({
      text: 'never',
      timeoutMs: 300,
    }), 300);

    expect(failure.message).toContain('after 300ms');
  });

  it('succeeds when the condition is met during the last pause before the deadline', async () => {
    const pending = settle({
      text: 'Payment received',
      timeoutMs: 300,
    });
    await vi.advanceTimersByTimeAsync(250);
    document.body.innerHTML = '<p>Payment received</p>';
    await vi.advanceTimersByTimeAsync(50);

    await expect(pending).resolves.toEqual({ waited: true });
  });
});
