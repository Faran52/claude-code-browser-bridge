// Every command that runs in the page. Not in index.ts, which is excluded from coverage.
import {
  CommandFailure,
  type ConsoleEntry,
  type ContentResponse,
  type JsonObject,
  messageOf,
  type NetworkEntry,
} from '@lib/protocol';

import { readPage, type Tree } from './accessibilityTree';
import {
  click,
  drag,
  formInput,
  type FormInputResult,
  hover,
  place,
  pressKey,
  scroll,
  type ScrolledTo,
  type ScrollResult,
  scrollTo,
  type,
} from './actions';
import { describeStep } from './describeStep';
import { discardChanges, type Discarding } from './discardChanges';
import { find, type FindResult } from './find';
import {
  begin,
  conceal,
  type Concealed,
  end,
} from './indicator';
import { readConsole, readNetwork } from './observers';
import { getPageText, type PageText } from './pageText';
import { type Held, pressAndHold } from './pressAndHold';
import {
  type Dropped,
  upload,
  type Uploaded,
} from './upload';
import { type Waited, waitFor } from './waiting';

import type { ParsedCommand, WireArgs } from '@lib/tools';

type ClickAction = 'double_click' | 'left_click' | 'right_click' | 'triple_click';

export interface PageMetrics extends JsonObject {
  devicePixelRatio: number;
  scrollHeight: number;
  scrollY: number;
  viewportHeight: number;
  viewportWidth: number;
}

export interface PageInfo extends JsonObject {
  metrics: PageMetrics;
  readyState: string;
  title: string;
  url: string;
}

export interface Output extends JsonObject {
  output: string;
}

interface ScrolledPage extends JsonObject {
  scrollY: number;
}

// Every shape `execute` can hand back. An action that only reports a sentence returns `Output`.
export type CommandResult
  = | ConsoleEntry[]
    | NetworkEntry[]
    | Concealed
    | Discarding
    | Dropped
    | FormInputResult
    | Held
    | Output
    | PageInfo
    | PageText
    | ScrollResult
    | ScrolledTo
    | Tree
    | Uploaded
    | Waited
    | ScrolledPage
    | FindResult;

export const pageInfo = (): PageInfo => {
  const result: PageInfo = {
    metrics: {
      devicePixelRatio: window.devicePixelRatio,
      scrollHeight: document.documentElement.scrollHeight,
      scrollY: window.scrollY,
      viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth,
    },
    readyState: document.readyState,
    title: document.title,
    url: location.href,
  };
  return result;
};

const required = <T>(value: T | undefined, message: string): T => {
  if (value === undefined) {
    throw new CommandFailure('INVALID_ARGS', message);
  }

  return value;
};

const at = (point: number[]): string => {
  const [x = 0, y = 0] = point;
  const left = Math.round(x);
  const top = Math.round(y);
  return `(${String(left)}, ${String(top)})`;
};

const CLICK_VERB: Record<ClickAction, string> = {
  double_click: 'Double-clicked',
  left_click: 'Clicked',
  right_click: 'Clicked',
  triple_click: 'Triple-clicked',
};

const CLICK_COUNT: Record<ClickAction, number> = {
  double_click: 2,
  left_click: 1,
  right_click: 1,
  triple_click: 3,
};

const clickAction = async (args: WireArgs<'computer'>, action: ClickAction): Promise<Output> => {
  const verb = CLICK_VERB[action];
  const shared = {
    button: action === 'right_click' ? 'right' as const : 'left' as const,
    clickCount: CLICK_COUNT[action],
    modifiers: args.modifiers,
  };

  if (args.ref !== undefined) {
    await click({
      ...shared,
      ref: args.ref,
    });

    const output: Output = { output: `${verb} on element ${args.ref}` };
    return output;
  }

  if (args.coordinate !== undefined) {
    await click({
      ...shared,
      point: args.coordinate,
    });

    const output: Output = { output: `${verb} at ${at(args.coordinate)}` };
    return output;
  }

  throw new CommandFailure('INVALID_ARGS', 'Either ref or coordinate parameter is required for click action');
};

const computer = async (args: WireArgs<'computer'>): Promise<CommandResult> => {
  switch (args.action) {
    case 'left_click':
    case 'right_click':
    case 'double_click':

    case 'triple_click': {
      return await clickAction(args, args.action);
    }

    case 'hover': {
      await hover({
        point: args.coordinate,
        ref: args.ref,
      });

      const outcome: CommandResult = { output: 'Moved the cursor' };
      return outcome;
    }

    case 'type': {
      const text = required(args.text, 'Text parameter is required for type action');
      type({ text });
      const outcome: CommandResult = { output: `Typed "${text}"` };
      return outcome;
    }

    case 'key': {
      const text = required(args.text, 'Text parameter is required for key action');

      pressKey({
        key: text,
        repeat: args.repeat,
      });

      const times = (args.repeat ?? 1) > 1 ? ` (repeated ${String(args.repeat)} times)` : '';
      const outcome: CommandResult = { output: `Pressed keys: ${text}${times}` };
      return outcome;
    }

    case 'scroll': {
      const coordinate = required(args.coordinate, 'Coordinate parameter is required for scroll action');
      const direction = required(args.scroll_direction, 'Scroll direction is required for scroll action');
      return scroll({
        amount: args.scroll_amount,
        direction,
        point: coordinate,
      });
    }

    case 'left_click_drag': {
      const from = required(args.start_coordinate, 'start_coordinate parameter is required for left_click_drag action');
      const to = required(
        args.coordinate,
        'coordinate parameter (end position) is required for left_click_drag action',
      );
      await drag(from, to);
      const outcome: CommandResult = { output: `Dragged from ${at(from)} to ${at(to)}` };
      return outcome;
    }

    case 'scroll_to': {
      const ref = required(args.ref, 'Ref parameter is required for scroll_to action');
      return await scrollTo(ref);
    }

    default: {
      // screenshot and zoom need captureVisibleTab; wait is a sleep the server does without troubling the browser.
      throw new CommandFailure('INVALID_ARGS', `${args.action} is not a page action.`);
    }
  }
};

export const execute = async (command: ParsedCommand): Promise<CommandResult> => {
  switch (command.tool) {
    case 'computer': {
      return await computer(command.args);
    }

    case 'read_page': {
      const {
        depth,
        filter,
        max_chars: maxChars,
        ref_id: refId,
      } = command.args;
      const outcome: CommandResult = {
        ...readPage(document, {
          depth,
          filter,
          maxChars,
          refId,
        }),
        url: location.href,
      };
      return outcome;
    }

    case 'get_page_text': {
      return getPageText(document, command.args.max_chars);
    }

    case 'find': {
      return find(document, command.args.query);
    }

    case 'form_input': {
      const { ref, value } = command.args;
      await place({ ref });
      return formInput({
        ref,
        value,
      });
    }

    case 'read_console_messages': {
      return readConsole(command.args);
    }

    case 'read_network_requests': {
      return readNetwork(command.args);
    }

    case 'wait_for': {
      return await waitFor(command.args);
    }

    case 'page_info': {
      return pageInfo();
    }

    case 'file_upload': {
      const {
        coordinate,
        files,
        ref,
      } = command.args;
      return upload({
        coordinate,
        files,
        ref,
      });
    }

    case 'browser_press_and_hold': {
      const {
        coordinate,
        seconds,
        target,
      } = command.args;
      return await pressAndHold({
        coordinate,
        seconds,
        target,
      });
    }

    case 'discard_changes': {
      return discardChanges();
    }

    case 'indicator': {
      return conceal(command.args.visible);
    }

    case 'scroll_page': {
      window.scrollTo({
        behavior: 'instant',
        top: command.args.y,
      });

      const outcome: CommandResult = { scrollY: window.scrollY };
      return outcome;
    }

    default: {
      throw new CommandFailure('INVALID_ARGS', `${command.tool} is not a content tool.`);
    }
  }
};

// Rejected sendMessage errors lose their code, so this boundary returns every failure as a response.
export const respond = async (command: ParsedCommand): Promise<ContentResponse> => {
  const step = describeStep(command);
  begin(step);

  try {
    const executed = await execute(command);
    const response: ContentResponse = {
      data: executed,
      ok: true,
    };
    return response;
  }
  catch (error) {
    if (error instanceof CommandFailure) {
      const response: ContentResponse = {
        error: {
          code: error.code,
          message: error.message,
        },
        ok: false,
      };
      return response;
    }

    const result: ContentResponse = {
      error: {
        code: 'SCRIPT_ERROR',
        message: messageOf(error),
      },
      ok: false,
    };
    return result;
  }
  finally {
    end();
  }
};
