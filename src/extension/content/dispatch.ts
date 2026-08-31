// Every command that runs in the page. Not in index.ts, which is excluded from coverage.
import { CommandFailure, messageOf } from '@lib/protocol';

import { readPage } from './accessibilityTree';
import {
  click,
  drag,
  formInput,
  hover,
  pressKey,
  scroll,
  scrollTo,
  type,
} from './actions';
import { find } from './find';
import { conceal, setBusy } from './indicator';
import { readConsole, readNetwork } from './observers';
import { getPageText } from './pageText';
import { upload } from './upload';
import { waitFor } from './waiting';

import type {
  ConsoleEntry,
  ContentResponse,
  JsonObject,
  NetworkEntry,
} from '@lib/protocol';
import type { ParsedCommand, WireArgs } from '@lib/tools';
import type { Tree } from './accessibilityTree';
import type {
  FormInputResult,
  ScrolledTo,
  ScrollResult,
} from './actions';
import type { FindResult } from './find';
import type { Concealed } from './indicator';
import type { PageText } from './pageText';
import type { Dropped, Uploaded } from './upload';
import type { Waited } from './waiting';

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

// Every shape `execute` can hand back. An action that only reports a sentence returns `Output`.
export type CommandResult
  = | ConsoleEntry[]
    | NetworkEntry[]
    | Concealed
    | Dropped
    | FormInputResult
    | Output
    | PageInfo
    | PageText
    | ScrollResult
    | ScrolledTo
    | Tree
    | Uploaded
    | Waited
    | { scrollY: number }
    | FindResult;

export const pageInfo = (): PageInfo => {
  return {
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
};

const required = <T>(value: T | undefined, message: string): T => {
  if (value === undefined) {
    throw new CommandFailure('INVALID_ARGS', message);
  }
  return value;
};

const at = (point: number[]): string => {
  const [x = 0, y = 0] = point;
  return `(${String(Math.round(x))}, ${String(Math.round(y))})`;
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
    return { output: `${verb} on element ${args.ref}` };
  }
  if (args.coordinate !== undefined) {
    await click({
      ...shared,
      point: args.coordinate,
    });
    return { output: `${verb} at ${at(args.coordinate)}` };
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
      return { output: 'Moved the cursor' };
    }
    case 'type': {
      const text = required(args.text, 'Text parameter is required for type action');
      type({ text });
      return { output: `Typed "${text}"` };
    }
    case 'key': {
      const text = required(args.text, 'Text parameter is required for key action');
      pressKey({
        key: text,
        repeat: args.repeat,
      });
      const times = (args.repeat ?? 1) > 1 ? ` (repeated ${String(args.repeat)} times)` : '';
      return { output: `Pressed keys: ${text}${times}` };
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
      return { output: `Dragged from ${at(from)} to ${at(to)}` };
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
      return {
        ...readPage(document, {
          depth,
          filter,
          maxChars,
          refId,
        }),
        url: location.href,
      };
    }
    case 'get_page_text': {
      return getPageText(document, command.args.max_chars);
    }
    case 'find': {
      return find(document, command.args.query);
    }
    case 'form_input': {
      const { ref, value } = command.args;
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
    case 'indicator': {
      return conceal(command.args.visible);
    }
    case 'scroll_page': {
      window.scrollTo({
        behavior: 'instant',
        top: command.args.y,
      });
      return { scrollY: window.scrollY };
    }
    default: {
      throw new CommandFailure('INVALID_ARGS', `${command.tool} is not a content tool.`);
    }
  }
};

// Rejected sendMessage errors lose their code, so this boundary returns every failure as a response.
export const respond = async (command: ParsedCommand): Promise<ContentResponse> => {
  setBusy(true);
  try {
    return {
      data: await execute(command),
      ok: true,
    };
  }
  catch (error) {
    if (error instanceof CommandFailure) {
      return {
        error: {
          code: error.code,
          message: error.message,
        },
        ok: false,
      };
    }
    return {
      error: {
        code: 'SCRIPT_ERROR',
        message: messageOf(error),
      },
      ok: false,
    };
  }
  finally {
    setBusy(false);
  }
};
