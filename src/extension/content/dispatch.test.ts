import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CommandFailure,
  type ContentResponse,
  type JsonObject,
} from '@lib/protocol';
import { parseCommand } from '@lib/tools';

import { installBrowserFake, present } from '@mocks/index';

import { refFor, resetRefs } from './accessibilityTree';
import {
  type CommandResult,
  execute,
  pageInfo,
  respond,
} from './dispatch';

const render = (html: string): void => {
  document.body.innerHTML = html;
};

const refOf = (selector: string): string => {
  const selectorElement = present(document.querySelector(selector));
  return refFor(selectorElement);
};

const placeAt = (hits: Map<string, Element>): void => {
  document.elementFromPoint = (x: number, y: number): Element | null => {
    return hits.get(`${String(x)},${String(y)}`) ?? null;
  };
};

const run = (tool: string, args: JsonObject): Promise<CommandResult> => {
  const parsed = parseCommand(tool, args);

  if (!parsed.ok) {
    throw new Error(parsed.issues);
  }

  return execute(parsed.command);
};

const outputOf = (result: CommandResult): string => {
  return 'output' in result && typeof result.output === 'string' ? result.output : '';
};

const failureOf = async <T>(run: Promise<T>): Promise<CommandFailure> => {
  const outcome = await Promise.allSettled([run]);
  const [settled] = outcome;

  if (settled.status === 'rejected' && settled.reason instanceof CommandFailure) {
    return settled.reason;
  }

  throw new Error('expected the command to be refused');
};

const errorOf = async <T>(run: Promise<T>): Promise<string> => {
  try {
    await run;
  }
  catch (error) {
    return error instanceof CommandFailure ? error.message : String(error);
  }

  return 'nothing thrown';
};

beforeEach(() => {
  installBrowserFake();
  resetRefs();
  render('');

  Element.prototype.getBoundingClientRect = function rect(this: Element): DOMRect {
    const rect: DOMRect = {
      bottom: 20,
      height: 20,
      left: 0,
      right: 20,
      top: 0,
      width: 20,
      x: 0,
      y: 0,
      toJSON: () => {
        return {};
      },
    };
    return rect;
  };

  Element.prototype.scrollIntoView = (): void => {
    return undefined;
  };

  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'hidden',
  });
});

describe('the tools that read', () => {
  it('reads the page and says where it read it from', async () => {
    render('<button>Save</button>');
    const result = await run('read_page', { tabId: 1 });

    const json = JSON.stringify(result);
    expect(json).toContain('button \\"Save\\"');
    const resultJson = JSON.stringify(result);
    expect(resultJson).toContain('http');
  });

  it('passes read_page its snake_case parameters', async () => {
    render('<main><button>Deep</button></main>');
    const result = await run('read_page', {
      filter: 'interactive',
      tabId: 1,
    });

    const json = JSON.stringify(result);
    expect(json).toContain('Deep');
    const resultJson = JSON.stringify(result);
    expect(resultJson).not.toContain('main');
  });

  it('extracts page text', async () => {
    render('<article>Something worth reading here.</article>');
    const result = await run('get_page_text', { tabId: 1 });

    expect(result).toMatchObject({ text: 'Something worth reading here.' });
  });

  it('finds elements', async () => {
    render('<button>Check out</button>');
    const result = await run('find', {
      query: 'checkout',
      tabId: 1,
    });

    const resultOutput = outputOf(result);
    expect(resultOutput).toContain('Check out');
  });

  it('reports the page it is on', () => {
    const info = pageInfo();

    expect(info.metrics.viewportWidth).toBe(window.innerWidth);
    expect(info.readyState).toBe(document.readyState);
  });

  it('reads console and network buffers', async () => {
    const results = run('read_console_messages', { tabId: 1 });
    await expect(results).resolves.toEqual([]);
    const readNetworkRequestsRunResult = run('read_network_requests', { tabId: 1 });
    await expect(readNetworkRequestsRunResult).resolves.toEqual([]);
  });

  it('searches the console by the pattern it was given', async () => {
    const failure = errorOf(run('read_console_messages', {
      pattern: '[',
      tabId: 1,
    }));

    await expect(failure).resolves.toBe('[ is not a valid regular expression.');
  });

  it('waits for a condition', async () => {
    render('<p>ready</p>');

    const results = run('wait_for', {
      tabId: 1,
      text: 'ready',
    });
    await expect(results).resolves.toEqual({ waited: true });
  });
});

describe('computer', () => {
  it('clicks by ref and says what it clicked', async () => {
    render('<button>Save</button>');
    const result = await run('computer', {
      action: 'left_click',
      ref: refOf('button'),
      tabId: 1,
    });

    const resultOutput = outputOf(result);
    expect(resultOutput).toMatch(/^Clicked on element ref_\d+$/);
  });

  it('clicks by coordinate and says where', async () => {
    render('<button>Save</button>');
    const buttonElement = document.querySelector('button');
    placeAt(new Map([['12,34', present(buttonElement)]]));

    const result = await run('computer', {
      action: 'left_click',
      coordinate: [12, 34],
      tabId: 1,
    });

    const resultOutput = outputOf(result);
    expect(resultOutput).toBe('Clicked at (12, 34)');
  });

  it('names a double and a triple click distinctly', async () => {
    render('<button>Save</button>');
    const ref = refOf('button');

    const double = await run('computer', {
      action: 'double_click',
      ref,
      tabId: 1,
    });
    const triple = await run('computer', {
      action: 'triple_click',
      ref,
      tabId: 1,
    });

    const doubleOutput = outputOf(double);
    expect(doubleOutput).toContain('Double-clicked');
    const tripleOutput = outputOf(triple);
    expect(tripleOutput).toContain('Triple-clicked');
  });

  it.each([
    ['left_click', ['click']],
    ['double_click', [
      'click',
      'click',
      'dblclick',
    ]],
    ['triple_click', [
      'click',
      'click',
      'dblclick',
      'click',
    ]],
  ])('gives the page the events of a %s', async (action, expected) => {
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    const seen: string[] = [];

    const names = [
      'click',
      'contextmenu',
      'dblclick',
    ];

    for (const name of names) {
      button
        .addEventListener(name, () => {
          seen.push(name);
        });
    }

    await run('computer', {
      action,
      ref: refOf('button'),
      tabId: 1,
    });

    expect(seen).toEqual(expected);
  });

  it('requires a target for a click, in Chrome\'s words', async () => {
    const failure = failureOf(run('computer', {
      action: 'left_click',
      tabId: 1,
    }));

    await expect(failure).resolves.toMatchObject({
      code: 'INVALID_ARGS',
      message: 'Either ref or coordinate parameter is required for click action',
    });
  });

  it('hovers', async () => {
    render('<div id="m">Menu</div>');

    const results = run('computer', {
      action: 'hover',
      ref: refOf('#m'),
      tabId: 1,
    });

    await expect(results)
      .resolves.toMatchObject({ output: 'Moved the cursor' });
  });

  it('types into the focused field', async () => {
    render('<input>');
    const inputElement = document.querySelector('input');
    present(inputElement).focus();

    const result = await run('computer', {
      action: 'type',
      tabId: 1,
      text: 'hello',
    });

    const resultOutput = outputOf(result);
    expect(resultOutput).toBe('Typed "hello"');
    const nextInputElement = document.querySelector('input');
    expect((present(nextInputElement)).value).toBe('hello');
  });

  it('requires text to type', async () => {
    const failure = failureOf(run('computer', {
      action: 'type',
      tabId: 1,
    }));

    await expect(failure).resolves.toMatchObject({
      code: 'INVALID_ARGS',
      message: 'Text parameter is required for type action',
    });
  });

  it('presses keys and reports a repeat', async () => {
    render('<input>');
    const inputElement = document.querySelector('input');
    const field = present(inputElement);
    field.focus();
    const pressed: string[] = [];

    field
      .addEventListener('keydown', (event) => {
        pressed.push(event.key);
      });

    const once = await run('computer', {
      action: 'key',
      tabId: 1,
      text: 'Enter',
    });
    const many = await run('computer', {
      action: 'key',
      repeat: 3,
      tabId: 1,
      text: 'ArrowDown',
    });

    const onceOutput = outputOf(once);
    expect(onceOutput).toBe('Pressed keys: Enter');
    const manyOutput = outputOf(many);
    expect(manyOutput).toBe('Pressed keys: ArrowDown (repeated 3 times)');

    expect(pressed).toEqual([
      'Enter',
      'ArrowDown',
      'ArrowDown',
      'ArrowDown',
    ]);
  });

  it('requires text for a key press', async () => {
    const failure = errorOf(run('computer', {
      action: 'key',
      tabId: 1,
    }));

    await expect(failure)
      .resolves.toBe('Text parameter is required for key action');
  });

  it('scrolls at a point in a direction', async () => {
    render('<p>flat</p>');
    window.scrollBy = vi.fn();
    const pElement = document.querySelector('p');
    placeAt(new Map([['5,5', present(pElement)]]));

    const results = run('computer', {
      action: 'scroll',
      coordinate: [5, 5],
      scroll_direction: 'down',
      tabId: 1,
    });

    await expect(results).resolves.toEqual({
      scrollX: 0,
      scrollY: 0,
    });
  });

  it('scrolls as far and as the way it was told', async () => {
    render('<p>flat</p>');
    const scrollBy = vi.fn();
    window.scrollBy = scrollBy;
    const paragraph = present(document.querySelector('p'));
    placeAt(new Map([['5,5', paragraph]]));

    await run('computer', {
      action: 'scroll',
      coordinate: [5, 5],
      scroll_amount: 2,
      scroll_direction: 'up',
      tabId: 1,
    });

    expect(scrollBy).toHaveBeenCalledWith({
      behavior: 'instant',
      left: 0,
      top: -200,
    });
  });

  it('requires a coordinate and a direction to scroll', async () => {
    const failure = errorOf(run('computer', {
      action: 'scroll',
      tabId: 1,
    }));

    await expect(failure)
      .resolves.toBe('Coordinate parameter is required for scroll action');

    const nextFailure = errorOf(run('computer', {
      action: 'scroll',
      coordinate: [1, 1],
      tabId: 1,
    }));

    await expect(nextFailure)
      .resolves.toBe('Scroll direction is required for scroll action');
  });

  it('drags between two points', async () => {
    render('<div id="h">Handle</div>');
    const handle = present(document.querySelector('#h'));
    placeAt(new Map([['0,0', handle], ['10,10', handle]]));

    const result = await run('computer', {
      action: 'left_click_drag',
      coordinate: [10, 10],
      start_coordinate: [0, 0],
      tabId: 1,
    });

    const resultOutput = outputOf(result);
    expect(resultOutput).toBe('Dragged from (0, 0) to (10, 10)');
  });

  it('requires both ends of a drag', async () => {
    const failure = errorOf(run('computer', {
      action: 'left_click_drag',
      tabId: 1,
    }));

    await expect(failure)
      .resolves.toContain('start_coordinate parameter is required');

    const nextFailure = errorOf(run('computer', {
      action: 'left_click_drag',
      start_coordinate: [0, 0],
      tabId: 1,
    }));

    await expect(nextFailure)
      .resolves.toContain('coordinate parameter (end position) is required');
  });

  it('scrolls a ref into view', async () => {
    render('<button>Far</button>');

    const results = run('computer', {
      action: 'scroll_to',
      ref: refOf('button'),
      tabId: 1,
    });

    await expect(results)
      .resolves.toMatchObject({ scrolled: true });
  });

  it('requires a ref to scroll to', async () => {
    const failure = errorOf(run('computer', {
      action: 'scroll_to',
      tabId: 1,
    }));

    await expect(failure)
      .resolves.toBe('Ref parameter is required for scroll_to action');
  });

  it('refuses the actions the background owns', async () => {
    const failure = failureOf(run('computer', {
      action: 'screenshot',
      tabId: 1,
    }));

    await expect(failure).resolves.toMatchObject({
      code: 'INVALID_ARGS',
      message: 'screenshot is not a page action.',
    });
  });
});

describe('the tools that act', () => {
  it('sets a form value', async () => {
    render('<input>');

    await run('form_input', {
      ref: refOf('input'),
      tabId: 1,
      value: 'typed',
    });

    const inputElement = document.querySelector('input');
    expect((present(inputElement)).value).toBe('typed');
  });

  it('uploads bytes to a file input', async () => {
    render('<input type="file">');
    const result = await run('file_upload', {
      files: [{
        base64: btoa('x'),
        mimeType: 'text/plain',
        name: 'a.txt',
      }],
      ref: refOf('input'),
      tabId: 1,
    });

    expect(result).toMatchObject({ uploaded: 1 });
  });

  it('hides and shows the automation overlay', async () => {
    const results = run('indicator', {
      tabId: 1,
      visible: false,
    });

    await expect(results)
      .resolves.toEqual({ indicator: 'hidden' });

    const indicatorRunResult = run('indicator', {
      tabId: 1,
      visible: true,
    });

    await expect(indicatorRunResult)
      .resolves.toEqual({ indicator: 'visible' });
  });
});

describe('press and hold', () => {
  it('keeps the button down for the time asked, then lets go', async () => {
    vi.useFakeTimers();
    render('<button>Hold</button>');
    const button = present(document.querySelector('button'));
    const seen: string[] = [];

    const names = [
      'mousedown',
      'mouseup',
      'click',
    ];

    for (const name of names) {
      button
        .addEventListener(name, () => {
          seen.push(name);
        });
    }

    const pending = run('browser_press_and_hold', {
      seconds: 2,
      tabId: 1,
      target: refOf('button'),
    });
    await vi.advanceTimersByTimeAsync(1900);
    expect(seen).toEqual(['mousedown']);

    await vi.advanceTimersByTimeAsync(500);
    const held = await pending;
    vi.useRealTimers();

    expect(seen).toEqual([
      'mousedown',
      'mouseup',
      'click',
    ]);

    const output = outputOf(held);
    expect(output).toBe('Held for 2s, then released');
  });

  it('presses what sits under a point, and clicks nothing if the page removes it', async () => {
    render('<button>Hold</button>');
    const button = present(document.querySelector('button'));
    placeAt(new Map([['5,5', button]]));
    const clicked = vi.fn();
    const released = vi.fn();
    button.addEventListener('click', clicked);
    document.documentElement.addEventListener('mouseup', released);

    button
      .addEventListener('mousedown', () => {
        button.remove();
      });

    await run('browser_press_and_hold', {
      coordinate: [5, 5],
      seconds: 0.01,
      tabId: 1,
      target: 'the button',
    });

    expect(clicked).not.toHaveBeenCalled();
    expect(released).toHaveBeenCalledOnce();
  });

  it('refuses an element nobody can see', async () => {
    render('<button style="visibility:hidden">Hold</button>');

    const failure = errorOf(run('browser_press_and_hold', {
      seconds: 1,
      tabId: 1,
      target: refOf('button'),
    }));

    await expect(failure).resolves.toContain('not visible');
  });
});

describe('discarding unsaved changes', () => {
  const askToLeave = (): boolean => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it('silences the page once, and only for a moment', async () => {
    vi.useFakeTimers();

    const hold = (event: Event): void => {
      event.preventDefault();
    };

    window.addEventListener('beforeunload', hold);

    const discarded = await run('discard_changes', { tabId: 1 });
    expect(discarded).toEqual({ discarding: true });
    const first = askToLeave();
    const second = askToLeave();
    expect([first, second]).toEqual([false, true]);

    await run('discard_changes', { tabId: 1 });
    await vi.advanceTimersByTimeAsync(6000);
    const late = askToLeave();
    expect(late).toBe(true);

    window.removeEventListener('beforeunload', hold);
    vi.useRealTimers();
  });
});

describe('routing', () => {
  it('refuses a tool that does not belong to the page', async () => {
    const failure = errorOf(run('tabs_context_mcp', {}));

    await expect(failure)
      .resolves.toBe('tabs_context_mcp is not a content tool.');
  });
});

describe('page_info through the dispatcher', () => {
  it('is reachable as a tool, not only as a function', async () => {
    const info = await run('page_info', { tabId: 1 });
    const json = JSON.stringify(info);
    expect(json).toContain('http');
  });
});

describe('a right click', () => {
  it('opens the context menu rather than clicking', async () => {
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    const seen: string[] = [];

    const items = ['click', 'contextmenu'];

    for (const name of items) {
      button
        .addEventListener(name, () => {
          seen.push(name);
        });
    }

    const result = await run('computer', {
      action: 'right_click',
      ref: refOf('button'),
      tabId: 1,
    });

    expect(seen).toEqual(['contextmenu']);
    const output = outputOf(result);
    expect(output).toMatch(/^Clicked on element ref_\d+$/);
  });
});

describe('the internal page scroll', () => {
  it('drives the viewport to an exact offset and reports where it landed', async () => {
    const scrollTo = vi.fn();
    window.scrollTo = scrollTo;

    const results = run('scroll_page', {
      tabId: 1,
      y: 800,
    });

    await expect(results)
      .resolves.toEqual({ scrollY: window.scrollY });

    expect(scrollTo).toHaveBeenCalledWith({
      behavior: 'instant',
      top: 800,
    });
  });
});

describe('respond', () => {
  const answer = (tool: string, args: JsonObject): Promise<ContentResponse> => {
    const parsed = parseCommand(tool, args);

    if (!parsed.ok) {
      throw new Error(parsed.issues);
    }

    return respond(parsed.command);
  };

  it('wraps what a command returned', async () => {
    render('<article>Something worth reading here.</article>');

    const answered = answer('get_page_text', { tabId: 1 });

    await expect(answered)
      .resolves.toMatchObject({
        data: { text: 'Something worth reading here.' },
        ok: true,
      });
  });

  it('names the step on the page, and takes the overlay away once nothing follows', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const attachShadow = vi.spyOn(Element.prototype, 'attachShadow');
    const fresh = await import('./dispatch');
    render('<article>Something worth reading here.</article>');
    const parsed = parseCommand('get_page_text', { tabId: 1 });

    if (!parsed.ok) {
      throw new Error(parsed.issues);
    }

    await fresh.respond(parsed.command);

    const [attached] = attachShadow.mock.results;

    if (attached?.type !== 'return') {
      throw new Error('the overlay never attached a shadow root');
    }

    const overlay = attached.value;
    const glow = present(overlay.querySelector('.glow'));
    const label = present(overlay.querySelector('.tag span'));
    expect(label.textContent).toBe('Reading the page');
    const isShown = glow.classList.contains('on');
    expect(isShown).toBe(true);

    await vi.advanceTimersByTimeAsync(6000);
    const isStillShown = glow.classList.contains('on');
    expect(isStillShown).toBe(false);

    attachShadow.mockRestore();
    vi.useRealTimers();
  });

  it('turns a refusal into a coded response rather than a rejected promise', async () => {
    const answered = answer('tabs_context_mcp', {});

    await expect(answered).resolves.toEqual({
      error: {
        code: 'INVALID_ARGS',
        message: 'tabs_context_mcp is not a content tool.',
      },
      ok: false,
    });
  });

  it('reports an unexpected throw as a script error, since the wire needs a code', async () => {
    render('<article>Something worth reading here.</article>');

    vi.spyOn(document, 'querySelectorAll')
      .mockImplementation(() => {
        throw new Error('the page blew up');
      });

    const answered = answer('get_page_text', { tabId: 1 });

    await expect(answered).resolves.toEqual({
      error: {
        code: 'SCRIPT_ERROR',
        message: 'the page blew up',
      },
      ok: false,
    });
  });
});
