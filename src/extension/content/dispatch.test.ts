import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { CommandFailure } from '@lib/protocol';
import { parseCommand } from '@lib/tools';

import { installBrowserFake, present } from '@mocks/index';

import { refFor, resetRefs } from './accessibilityTree';
import {
  execute,
  pageInfo,
  respond,
} from './dispatch';

import type { ContentResponse, JsonObject } from '@lib/protocol';
import type { CommandResult } from './dispatch';

const render = (html: string): void => {
  document.body.innerHTML = html;
};

const refOf = (selector: string): string => {
  return refFor(present(document.querySelector(selector)));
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
    return {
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

    expect(JSON.stringify(result)).toContain('button \\"Save\\"');
    expect(JSON.stringify(result)).toContain('http');
  });

  it('passes read_page its snake_case parameters', async () => {
    render('<main><button>Deep</button></main>');
    const result = await run('read_page', {
      filter: 'interactive',
      tabId: 1,
    });

    expect(JSON.stringify(result)).toContain('Deep');
    expect(JSON.stringify(result)).not.toContain('main');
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

    expect(outputOf(result)).toContain('Check out');
  });

  it('reports the page it is on', () => {
    const info = pageInfo();

    expect(info.metrics.viewportWidth).toBe(window.innerWidth);
    expect(info.readyState).toBe(document.readyState);
  });

  it('reads console and network buffers', async () => {
    await expect(run('read_console_messages', { tabId: 1 })).resolves.toEqual([]);
    await expect(run('read_network_requests', { tabId: 1 })).resolves.toEqual([]);
  });

  it('waits for a condition', async () => {
    render('<p>ready</p>');
    await expect(run('wait_for', {
      tabId: 1,
      text: 'ready',
    })).resolves.toEqual({ waited: true });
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

    expect(outputOf(result)).toMatch(/^Clicked on element ref_\d+$/);
  });

  it('clicks by coordinate and says where', async () => {
    render('<button>Save</button>');
    placeAt(new Map([['12,34', present(document.querySelector('button'))]]));

    const result = await run('computer', {
      action: 'left_click',
      coordinate: [12, 34],
      tabId: 1,
    });

    expect(outputOf(result)).toBe('Clicked at (12, 34)');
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

    expect(outputOf(double)).toContain('Double-clicked');
    expect(outputOf(triple)).toContain('Triple-clicked');
  });

  it('requires a target for a click, in Chrome\'s words', async () => {
    await expect(errorOf(run('computer', {
      action: 'left_click',
      tabId: 1,
    })))
      .resolves.toBe('Either ref or coordinate parameter is required for click action');
  });

  it('hovers', async () => {
    render('<div id="m">Menu</div>');
    await expect(run('computer', {
      action: 'hover',
      ref: refOf('#m'),
      tabId: 1,
    }))
      .resolves.toMatchObject({ output: 'Moved the cursor' });
  });

  it('types into the focused field', async () => {
    render('<input>');
    present(document.querySelector('input')).focus();

    const result = await run('computer', {
      action: 'type',
      tabId: 1,
      text: 'hello',
    });

    expect(outputOf(result)).toBe('Typed "hello"');
    expect((present(document.querySelector('input'))).value).toBe('hello');
  });

  it('requires text to type', async () => {
    await expect(errorOf(run('computer', {
      action: 'type',
      tabId: 1,
    })))
      .resolves.toBe('Text parameter is required for type action');
  });

  it('presses keys and reports a repeat', async () => {
    render('<input>');
    present(document.querySelector('input')).focus();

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

    expect(outputOf(once)).toBe('Pressed keys: Enter');
    expect(outputOf(many)).toContain('(repeated 3 times)');
  });

  it('requires text for a key press', async () => {
    await expect(errorOf(run('computer', {
      action: 'key',
      tabId: 1,
    })))
      .resolves.toBe('Text parameter is required for key action');
  });

  it('scrolls at a point in a direction', async () => {
    render('<p>flat</p>');
    window.scrollBy = vi.fn();
    placeAt(new Map([['5,5', present(document.querySelector('p'))]]));

    await expect(run('computer', {
      action: 'scroll',
      coordinate: [5, 5],
      scroll_direction: 'down',
      tabId: 1,
    })).resolves.toEqual({
      scrollX: 0,
      scrollY: 0,
    });
  });

  it('requires a coordinate and a direction to scroll', async () => {
    await expect(errorOf(run('computer', {
      action: 'scroll',
      tabId: 1,
    })))
      .resolves.toBe('Coordinate parameter is required for scroll action');
    await expect(errorOf(run('computer', {
      action: 'scroll',
      coordinate: [1, 1],
      tabId: 1,
    })))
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

    expect(outputOf(result)).toBe('Dragged from (0, 0) to (10, 10)');
  });

  it('requires both ends of a drag', async () => {
    await expect(errorOf(run('computer', {
      action: 'left_click_drag',
      tabId: 1,
    })))
      .resolves.toContain('start_coordinate parameter is required');
    await expect(errorOf(run('computer', {
      action: 'left_click_drag',
      start_coordinate: [0, 0],
      tabId: 1,
    })))
      .resolves.toContain('coordinate parameter (end position) is required');
  });

  it('scrolls a ref into view', async () => {
    render('<button>Far</button>');
    await expect(run('computer', {
      action: 'scroll_to',
      ref: refOf('button'),
      tabId: 1,
    }))
      .resolves.toMatchObject({ scrolled: true });
  });

  it('requires a ref to scroll to', async () => {
    await expect(errorOf(run('computer', {
      action: 'scroll_to',
      tabId: 1,
    })))
      .resolves.toBe('Ref parameter is required for scroll_to action');
  });

  it('refuses the actions the background owns', async () => {
    await expect(errorOf(run('computer', {
      action: 'screenshot',
      tabId: 1,
    })))
      .resolves.toBe('screenshot is not a page action.');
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

    expect((present(document.querySelector('input'))).value).toBe('typed');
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
    await expect(run('indicator', {
      tabId: 1,
      visible: false,
    }))
      .resolves.toEqual({ indicator: 'hidden' });
    await expect(run('indicator', {
      tabId: 1,
      visible: true,
    }))
      .resolves.toEqual({ indicator: 'visible' });
  });
});

describe('routing', () => {
  it('refuses a tool that does not belong to the page', async () => {
    await expect(errorOf(run('tabs_context_mcp', {})))
      .resolves.toBe('tabs_context_mcp is not a content tool.');
  });
});

describe('page_info through the dispatcher', () => {
  it('is reachable as a tool, not only as a function', async () => {
    const info = await run('page_info', { tabId: 1 });
    expect(JSON.stringify(info)).toContain('http');
  });
});

describe('a right click', () => {
  it('opens the context menu rather than clicking', async () => {
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    const seen: string[] = [];
    for (const name of ['click', 'contextmenu']) {
      button.addEventListener(name, () => {
        seen.push(name);
      });
    }

    await run('computer', {
      action: 'right_click',
      ref: refOf('button'),
      tabId: 1,
    });

    expect(seen).toEqual(['contextmenu']);
  });
});

describe('the internal page scroll', () => {
  it('drives the viewport to an exact offset and reports where it landed', async () => {
    const scrollTo = vi.fn();
    window.scrollTo = scrollTo;

    await expect(run('scroll_page', {
      tabId: 1,
      y: 800,
    }))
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

    await expect(answer('get_page_text', { tabId: 1 }))
      .resolves.toMatchObject({
        data: { text: 'Something worth reading here.' },
        ok: true,
      });
  });

  it('turns a refusal into a coded response rather than a rejected promise', async () => {
    await expect(answer('tabs_context_mcp', {})).resolves.toEqual({
      error: {
        code: 'INVALID_ARGS',
        message: 'tabs_context_mcp is not a content tool.',
      },
      ok: false,
    });
  });

  it('reports an unexpected throw as a script error, since the wire needs a code', async () => {
    render('<article>Something worth reading here.</article>');
    vi.spyOn(document, 'querySelectorAll').mockImplementation(() => {
      throw new Error('the page blew up');
    });

    await expect(answer('get_page_text', { tabId: 1 })).resolves.toEqual({
      error: {
        code: 'SCRIPT_ERROR',
        message: 'the page blew up',
      },
      ok: false,
    });
  });
});
