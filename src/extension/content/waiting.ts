import { CommandFailure, type JsonObject } from '@lib/protocol';

import { isVisible } from './accessibilityTree';
import { inFlightCount, quietSince } from './observers';

export interface Waited extends JsonObject {
  waited: true;
}

export interface WaitArgs {
  element?: string | undefined;
  gone?: string | undefined;
  networkIdle?: boolean | undefined;
  text?: string | undefined;
  timeoutMs?: number | undefined;
}

interface Conditions {
  met: () => boolean;
  name: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;

const POLL_MS = 100;
const NETWORK_QUIET_MS = 500;

// Checked once rather than every poll, and a bad selector is the caller's mistake, not a script error.
const checked = (selector: string): string => {
  try {
    document.querySelector(selector);
  }
  catch {
    throw new CommandFailure('INVALID_ARGS', `${selector} is not a valid CSS selector.`);
  }

  return selector;
};

// Conditions compose: element *and* network idle waits for both.
export const waitFor = async (args: WaitArgs): Promise<Waited> => {
  const timeoutMs = args.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  const conditions: Conditions[] = [];

  if (args.element !== undefined) {
    const selector = checked(args.element);

    conditions.push({
      met: () => {
        const found = document.querySelector(selector);
        return found !== null && isVisible(found);
      },
      name: `element ${selector}`,
    });
  }

  if (args.gone !== undefined) {
    const selector = checked(args.gone);

    conditions.push({
      met: () => {
        const found = document.querySelector(selector);
        return found === null || !isVisible(found);
      },
      name: `${selector} to disappear`,
    });
  }

  if (args.text !== undefined) {
    const needle = args.text;

    conditions.push({
      met: () => {
        return document.body.innerText.includes(needle);
      },
      name: `text "${needle}"`,
    });
  }

  if (args.networkIdle === true) {
    conditions.push({
      met: () => {
        return inFlightCount() === 0 && Date.now() - quietSince() >= NETWORK_QUIET_MS;
      },
      name: 'network idle',
    });
  }

  if (conditions.length === 0) {
    throw new CommandFailure('INVALID_ARGS', 'Give wait_for at least one condition.');
  }

  const poll = async (): Promise<Waited> => {
    const unmet = conditions
      .filter((condition) => {
        return !condition.met();
      })
      .map((c) => {
        return c.name;
      });

    if (unmet.length === 0) {
      const waited: Waited = { waited: true };
      return waited;
    }

    if (Date.now() >= deadline) {
      throw new CommandFailure('TIMEOUT', `Timed out after ${String(timeoutMs)}ms waiting for ${unmet.join(' and ')}.`);
    }

    await new Promise((resolve) => {
      setTimeout(resolve, POLL_MS);
    });

    return poll();
  };

  return poll();
};
