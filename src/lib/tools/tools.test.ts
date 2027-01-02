import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { z } from 'zod';

import { TOOL_DESCRIPTIONS, TOOL_NAMES } from './toolDescriptions';
import {
  isToolName,
  isWireName,
  parseCommand,
  parseTool,
  TOOL_SCHEMAS,
  WIRE_SCHEMAS,
} from './tools';

const compiled = vi.hoisted((): string[] => {
  const sources: string[] = [];

  const recording = new Proxy(Function, {
    construct: (target, args: string[]) => {
      sources.push(args.join());
      return Reflect.construct(target, args);
    },
  });

  vi.stubGlobal('Function', recording);
  return sources;
});

describe('the catalogue', () => {
  it('describes every tool it lists, and no other', () => {
    const described = Object.keys(TOOL_DESCRIPTIONS);
    expect(described).toEqual(TOOL_NAMES);
  });

  it('tells the model what each tool does, in these words', () => {
    expect(TOOL_DESCRIPTIONS).toEqual({
      browser_batch:
        'Run several browser tool calls in one round trip. List them as {name, input}, with the input each tool '
        + 'takes on its own. They run in order and stop at the first error, and text and images come back in the '
        + 'same order. Prefer it whenever the next few steps are already clear, such as filling in a form and '
        + 'submitting it. Coordinates in a batch refer to the last screenshot taken before the batch. A batch '
        + 'cannot contain another batch.',

      browser_press_and_hold:
        'Press an element, keep the button down for a number of seconds, then let go. For controls that act on a long '
        + 'press. The press is a synthetic DOM event, so a check that requires a real mouse will not accept it.',

      computer:
        'Act on a page with the mouse and keyboard, or capture it.\n'
        + '* Aim with a ref from read_page or find when there is one. Otherwise take a screenshot and give the '
        + 'centre of the target in its pixels.\n'
        + '* If a click seems to do nothing, take a new screenshot before trying again: the page may have moved.\n'
        + '* `type` adds to the end of the focused field, or at the caret in a rich text editor. To replace a '
        + 'value, use form_input.\n'
        + '* Input is sent as synthetic DOM events, so a site that insists on real ones may not respond.',

      file_upload:
        'Put files from disk into a file input, given its ref from read_page or find. Do not click the input or '
        + 'its button: that opens a system file dialog that you can neither see nor close. Files must be inside '
        + 'the session working directory (or BROWSER_BRIDGE_UPLOAD_ROOT), and one call can carry up to 10 MB in '
        + 'total.',

      find:
        'Search the page for elements by what they are for ("search box", "log in button") or by the text they '
        + 'show. Returns up to 20 matches, best first, with refs that the other tools accept, and says so when '
        + 'there were more.',

      form_input:
        'Set the value of a form control directly, by ref: text fields, checkboxes, radio buttons and selects. '
        + 'Replaces whatever was there.',

      get_page_text:
        'Get the readable text of a page without its markup, starting from the main article when there is one. '
        + 'Best for reading. To act on a page, use read_page instead.',

      gif_creator:
        'Record what happens in this session\'s tabs and turn it into an animated GIF, with clicks and drags '
        + 'marked. A recording is made of screenshots, so take one right after start_recording and one right '
        + 'before stop_recording to include the first and last states. `export` saves the file and returns its '
        + 'path, or drops it onto the page when given a coordinate.',

      navigate:
        'Open a URL in a tab, or pass "back" or "forward" to move through its history. For a URL you may leave '
        + 'out tabId, except inside browser_batch: the first tab of this session is used, or a new one is opened, '
        + 'and the tab list is added to the result. If the tab does not move because the page asks about unsaved '
        + 'changes, an error says so; force:true discards them.',

      page_info: 'Get the URL, title, ready state and viewport size of a tab.',

      read_console_messages:
        'Read what a page wrote to the browser console, including errors. Pages can log a lot, so pass a pattern '
        + 'to keep only the messages you need.',

      read_network_requests:
        'List the HTTP requests a page has made since it loaded, with method and status where known. Leaving the '
        + 'page clears the list. Credentials in a URL are shown as REDACTED.',

      read_page:
        'Read the page as an accessibility tree: the role, name and state of each element, with a ref that the '
        + 'other tools accept. Start here before acting on a page. Hidden elements are included unless the filter '
        + 'is "interactive". Long pages are cut at a line boundary, after 50000 characters by default, with a note '
        + 'of the full size. To see more, raise max_chars, or pass ref_id to read one part.',

      reload: 'Reload a tab, optionally bypassing the cache.',

      resize_window:
        'Set the size of the browser window that holds a tab, for example to check a responsive layout.',

      tabs_close_mcp:
        'Close one of this session\'s tabs. Close the tabs you opened once you are done with them.',

      tabs_context_mcp:
        'List the tabs this session can use, with their IDs. Call it first, because every other tool needs one '
        + 'of these IDs. Work in a tab of your own from tabs_create_mcp, unless the user asks for one that is '
        + 'already open.',

      tabs_create_mcp:
        'Open an empty tab in this session\'s group and return its ID. Close it with tabs_close_mcp when you no '
        + 'longer need it.',

      upload_image:
        'Give a page a screenshot taken earlier in this session. Pass a ref to put it in a file input, hidden '
        + 'ones included, or a coordinate to drop it on a visible target. Pass one of the two, not both.',

      wait_for: 'Wait for an element, text, its disappearance, or network idle.',
    });
  });

  it('exposes Chrome\'s names, so a model\'s habits transfer', () => {
    const items = [
      'computer',
      'read_page',
      'get_page_text',
      'find',
      'navigate',
      'form_input',
      'read_console_messages',
      'read_network_requests',
      'tabs_context_mcp',
      'tabs_create_mcp',
      'tabs_close_mcp',
      'browser_batch',
      'resize_window',
      'file_upload',
      'upload_image',
      'gif_creator',
    ];

    for (const name of items) {
      const isKnownTool = isToolName(name);
      expect(isKnownTool, name).toBe(true);
    }
  });

  it('keeps the three tools Chrome has no equivalent of', () => {
    const items = [
      'wait_for',
      'page_info',
      'reload',
    ];

    for (const name of items) {
      const isKnownTool = isToolName(name);
      expect(isKnownTool, name).toBe(true);
    }
  });

  it('does not offer what this project cannot honour', () => {
    const items = [
      'list_connected_browsers',
      'select_browser',
      'switch_browser',
      'shortcuts_execute',
    ];

    for (const name of items) {
      const isKnownTool = isToolName(name);
      expect(isKnownTool, name).toBe(false);
    }
  });

  it('keeps the internal commands off the public surface', () => {
    const items = ['indicator', 'scroll_page'];

    for (const name of items) {
      const isKnownTool = isToolName(name);
      expect(isKnownTool, name).toBe(false);
      const nameIsWireName = isWireName(name);
      expect(nameIsWireName, name).toBe(true);
    }
  });

  it('offers no way to execute code in the page', () => {
    const javascriptToolIsToolName = isToolName('javascript_tool');
    expect(javascriptToolIsToolName).toBe(false);
    const javascriptToolIsWireName = isWireName('javascript_tool');
    expect(javascriptToolIsWireName).toBe(false);
  });

  it('rewrites the uploads for the wire, from paths to bytes', () => {
    const shapeHasOwn = Object.hasOwn(TOOL_SCHEMAS.file_upload.shape, 'paths');
    expect(shapeHasOwn).toBe(true);
    const nextShapeHasOwn = Object.hasOwn(WIRE_SCHEMAS.file_upload.shape, 'files');
    expect(nextShapeHasOwn).toBe(true);
    const laterShapeHasOwn = Object.hasOwn(WIRE_SCHEMAS.file_upload.shape, 'coordinate');
    expect(laterShapeHasOwn).toBe(true);
  });
});

describe('read_page', () => {
  it('spells its parameters the way Chrome does', () => {
    const items = [
      'depth',
      'filter',
      'max_chars',
      'ref_id',
      'tabId',
    ];

    for (const key of items) {
      const shapeHasOwn = Object.hasOwn(TOOL_SCHEMAS.read_page.shape, key);
      expect(shapeHasOwn, key).toBe(true);
    }
  });
});

describe('parseTool', () => {
  it('treats a call with no arguments as a call with empty ones', () => {
    const parsed = parseTool('tabs_context_mcp', undefined);

    expect(parsed).toMatchObject({
      call: {
        args: {},
        tool: 'tabs_context_mcp',
      },
      ok: true,
    });
  });

  it('reports what was wrong rather than passing it on', () => {
    const parsed = parseTool('resize_window', {
      height: 800,
      width: 800,
      tabId: 'one',
    });

    expect(parsed).toEqual({
      issues: 'Invalid input: expected number, received string',
      ok: false,
    });
  });

  it('never compiles source text, which an add-on may not do', () => {
    parseTool('tabs_context_mcp', {});
    expect(compiled).toEqual([]);
  });
});

describe('parseCommand', () => {
  it('names everything that was wrong with a command', () => {
    const parsed = parseCommand('scroll_page', {});

    expect(parsed).toEqual({
      issues: 'Invalid input: expected number, received undefined; Invalid input: expected number, received undefined',
      ok: false,
    });
  });

  it('refuses a command it does not know, by name', () => {
    const parsed = parseCommand('nope', {});

    expect(parsed).toEqual({
      issues: 'Unknown tool "nope".',
      ok: false,
    });
  });
});

describe('what the model reads about the arguments', () => {
  it('says where a tab id comes from', () => {
    const { description } = TOOL_SCHEMAS.read_page.shape.tabId;
    expect(description).toBe('The tab to use: one of the IDs from tabs_context_mcp.');
  });

  it('says what one call of a batch is made of', () => {
    const schema = z.toJSONSchema(TOOL_SCHEMAS.browser_batch, { io: 'input' });
    const text = JSON.stringify(schema);

    expect(text).toContain('"description":"That tool\'s input: the same shape you\'d pass directly."');
    expect(text).toContain('"description":"Tool name. browser_batch cannot be nested."');
  });
});
