// A scripted run for a reviewer who has the extension but no Claude Code session to drive it.

import {
  fieldOf,
  isPart,
  type JsonValue,
  type Result,
} from '@lib/protocol';

import type { ParsedTool, ToolName } from '@lib/tools';

interface StepExpectation {
  expect: string;
}

type Step = ParsedTool & StepExpectation;

export interface DemoDeps {
  connected: () => Promise<boolean>;
  run: (tool: ToolName, args: JsonValue) => Promise<Result[]>;
  say: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
}

const MAX_SHOWN_CHARS = 300;

// Later steps name the tab opened first, matching how an agent drives the session.
const OPENING: Step = {
  args: { createIfEmpty: true },
  expect: 'a new window opens, and its tab is the only one this session may touch',
  tool: 'tabs_context_mcp',
};

const script = (tabId: number): Step[] => {
  const steps: Step[] = [
    {
      args: {
        tabId,
        url: 'https://example.com',
      },
      expect: 'that tab navigates. It stops here unless you allowed the site in the popup',
      tool: 'navigate',
    },
    {
      args: {
        filter: 'interactive',
        tabId,
      },
      expect: 'the page comes back as an accessibility tree, with a ref for each element',
      tool: 'read_page',
    },
    {
      args: {
        action: 'screenshot',
        tabId,
      },
      expect: 'a screenshot is captured and reported with its size',
      tool: 'computer',
    },
  ];
  return steps;
};

const WAIT_STEP_MS = 500;
const WAIT_LIMIT_MS = 120_000;

// The opening step names the tab; without it there is nothing for the rest of the script to act on.
const tabIdFrom = (results: Result[]): number | undefined => {
  for (const result of results) {
    const data = result.ok ? result.data : null;
    const tabIds = fieldOf(data, 'tabIds');

    if (Array.isArray(tabIds)) {
      return tabIds
        .find((id: unknown): id is number => {
          return typeof id === 'number';
        });
    }
  }

  return undefined;
};

const summarise = (results: Result[]): string => {
  return results
    .map((result) => {
      if (!result.ok) {
        return `${result.error.code}: ${result.error.message}`;
      }

      const { data } = result;

      if (Array.isArray(data)) {
        return data
          .filter(isPart)
          .map((part) => {
            return part.kind === 'image' ? '[image]' : part.text;
          })
          .join(' ');
      }

      const output = fieldOf(data, 'output');
      return typeof output === 'string' ? output : JSON.stringify(data);
    })
    .join(' | ')
    .slice(0, MAX_SHOWN_CHARS);
};

// Reports rather than throws: a reviewer needs the failing step, not a stack trace.
export const runDemo = async (deps: DemoDeps): Promise<number> => {
  const {
    connected,
    run,
    say,
    sleep,
  } = deps;

  say('Demo mode. Load the extension in Firefox if you have not already; it connects on its own.');
  say('Waiting for the browser to attach…');

  let isAttached = await connected();

  for (let waited = 0; !isAttached && waited < WAIT_LIMIT_MS; waited += WAIT_STEP_MS) {
    await sleep(WAIT_STEP_MS);
    isAttached = await connected();
  }

  if (!isAttached) {
    say('No browser attached after two minutes.');
    say('Check the toolbar popup: it names whichever setup step is still outstanding.');
    return 1;
  }

  say('Browser attached. Running four steps.\n');

  say(`1. ${OPENING.tool}: ${OPENING.expect}`);
  const opened = await run(OPENING.tool, OPENING.args);
  say(`   → ${summarise(opened)}\n`);

  const tabId = tabIdFrom(opened);

  if (tabId === undefined) {
    say('The browser opened no tab to work in, so there is nothing to run the rest of the script against.');
    return 1;
  }

  let failed = false;

  for (const [index, step] of script(tabId).entries()) {
    say(`${String(index + 2)}. ${step.tool}: ${step.expect}`);
    const results = await run(step.tool, step.args);
    say(`   → ${summarise(results)}\n`);

    if (results
      .some((result) => {
        return !result.ok;
      })) {
      failed = true;
      break;
    }
  }

  say(failed
    ? 'A step failed. The most common cause is that the site was never allowed: open the toolbar '
    + 'popup on that tab and press Allow, then run this again.'
    : 'All four steps completed. That is the whole surface working end to end.');

  return failed ? 1 : 0;
};
