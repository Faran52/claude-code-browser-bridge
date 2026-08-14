import { CommandFailure } from '@shared/protocol';

import { resetRefs, snapshot } from './accessibilityTree';
import {
  click,
  hover,
  pressKey,
  scroll,
  selectOption,
  setValue,
  type,
} from './actions';
import { setBusy } from './indicator';
import {
  installObservers,
  readConsole,
  readNetwork,
} from './observers';
import { waitFor } from './waiting';

import type {
  ContentRequest,
  ContentResponse,
  ToolArgs,
  ToolName,
} from '@shared';

installObservers();

// Refs point at nodes in the old document; keeping them would let a stale ref resolve to whatever
// now sits at that position.
window.addEventListener('pagehide', () => {
  resetRefs();
});

browser.runtime.onMessage.addListener((message: ContentRequest): Promise<ContentResponse> => {
  return run(message.tool as ToolName, message.args);
});

const pageInfo = (): unknown => {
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

/** The background already parsed these against the tool's zod schema; re-parsing here would ship
 * every schema into the content bundle to redo that work. */
const as = <N extends ToolName>(args: unknown): ToolArgs<N> => {
  return args as ToolArgs<N>;
};

const execute = async (tool: ToolName, args: unknown): Promise<unknown> => {
  switch (tool) {
    case 'browser_snapshot': {
      const { maxDepth } = as<'browser_snapshot'>(args);
      return { snapshot: snapshot(document, maxDepth ?? 25), url: location.href };
    }
    case 'browser_page_info': {
      return pageInfo();
    }
    case 'browser_click': {
      return await click(as<'browser_click'>(args));
    }
    case 'browser_hover': {
      return await hover(as<'browser_hover'>(args));
    }
    case 'browser_type': {
      return await type(as<'browser_type'>(args));
    }
    case 'browser_press_key': {
      return await pressKey(as<'browser_press_key'>(args));
    }
    case 'browser_set_value': {
      return setValue(as<'browser_set_value'>(args));
    }
    case 'browser_select_option': {
      return selectOption(as<'browser_select_option'>(args));
    }
    case 'browser_scroll': {
      return scroll(as<'browser_scroll'>(args));
    }
    case 'browser_wait_for': {
      return await waitFor(as<'browser_wait_for'>(args));
    }
    case 'browser_console': {
      return readConsole(as<'browser_console'>(args));
    }
    case 'browser_network': {
      return readNetwork(as<'browser_network'>(args));
    }
    case 'browser_evaluate': {
      return evaluate(as<'browser_evaluate'>(args).script);
    }
    default: {
      throw new CommandFailure('INVALID_ARGS', `${tool} is not a content tool.`);
    }
  }
};

/** Evaluates in the isolated world: the page's DOM is shared, its JS globals are not. */
const evaluate = (script: string): unknown => {
  try {
    /* eslint-disable @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call,
       sonarjs/code-eval -- this tool's contract is "run this script"; the gate is the permission
       check in the background, not the absence of eval here. */
    const result: unknown = new Function(`"use strict"; return (${script});`)();
    /* eslint-enable @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call,
       sonarjs/code-eval */
    return { value: JSON.parse(JSON.stringify(result ?? null)) as unknown };
  }
  catch (error) {
    throw new CommandFailure('SCRIPT_ERROR', error instanceof Error ? error.message : String(error));
  }
};

const run = async (tool: ToolName, args: unknown): Promise<ContentResponse> => {
  setBusy(true);
  try {
    return { data: await execute(tool, args ?? {}), ok: true };
  }
  catch (error) {
    if (error instanceof CommandFailure) {
      return { error: { code: error.code, message: error.message }, ok: false };
    }
    return {
      error: { code: 'SCRIPT_ERROR', message: error instanceof Error ? error.message : String(error) },
      ok: false,
    };
  }
  finally {
    setBusy(false);
  }
};

// Prime the overlay in the top frame at load; a sub-frame builds one only if a command reaches it.
if (window.top === window) {
  setBusy(false);
}
