// Names, parameters and descriptions are Claude in Chrome's verbatim, because they are what steer the model.
import { z } from 'zod';

import type { JsonValue } from '@lib/protocol';

export type ToolName = (typeof TOOL_NAMES)[number];

export type ToolArgs<N extends ToolName> = z.infer<(typeof TOOL_SCHEMAS)[N]>;

export type WireName = keyof typeof WIRE_SCHEMAS;

export type WireArgs<N extends WireName> = z.infer<(typeof WIRE_SCHEMAS)[N]>;

// Naming the background set as a type keeps the router's switch exhaustive, with no unreachable default.
export type BackgroundTool
  = | 'computer'
    | 'gif_creator'
    | 'navigate'
    | 'reload'
    | 'resize_window'
    | 'tabs_close_mcp'
    | 'tabs_context_mcp'
    | 'tabs_create_mcp';

// One member per tool, so a switch on `tool` narrows `args` with it and nothing needs asserting.
export type ParsedCommand = { [N in WireName]: { args: WireArgs<N>;
  tool: N; } }[WireName];

// A tool call as the MCP layer sees it, before the facade decomposes it into wire commands.
export type ParsedTool = { [N in ToolName]: { args: ToolArgs<N>;
  tool: N; } }[ToolName];

// The background already validates its only sender, so the content bundle omits Zod.
export type ContentRequest = ParsedCommand & { kind: 'command' };

export interface ParseFailure {
  issues: string;
  ok: false;
}

export interface ParseSuccess {
  command: ParsedCommand;
  ok: true;
}

export interface ToolParseSuccess {
  call: ParsedTool;
  ok: true;
}

/**
 * A nested call's own arguments, described as what can cross the wire rather than inspected here: `parseTool`
 * re-validates each batched call against that tool's real schema when the batch dispatches, so this only has to
 * refuse what JSON cannot carry. `z.lazy` because the shape recurses through arrays and objects.
 */
const jsonValue: z.ZodType<JsonValue> = z.lazy(() => {
  return z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(jsonValue),
    z.record(z.string(), jsonValue),
  ]);
});

export const TOOL_NAMES = [
  'browser_batch',
  'computer',
  'file_upload',
  'find',
  'form_input',
  'get_page_text',
  'gif_creator',
  'navigate',
  'page_info',
  'read_console_messages',
  'read_network_requests',
  'read_page',
  'reload',
  'resize_window',
  'tabs_close_mcp',
  'tabs_context_mcp',
  'tabs_create_mcp',
  'upload_image',
  'wait_for',
] as const;

// Before any schema is built: zod's Function probe reads as eval to an add-on reviewer.
z.config({ jitless: true });

const tabId = z.number().int().describe(
  'Tab ID. Must be a tab in the current group. Use tabs_context_mcp first if you don\'t have a '
  + 'valid tab ID.',
);

const optionalTabId = tabId.optional();

// Chrome models `computer` as one flat object and checks the per-action requirements at runtime.
const COMPUTER_ACTIONS = [
  'left_click',
  'right_click',
  'type',
  'screenshot',
  'wait',
  'scroll',
  'key',
  'left_click_drag',
  'double_click',
  'triple_click',
  'zoom',
  'scroll_to',
  'hover',
] as const;

export const TOOL_SCHEMAS = {
  computer: z.object({
    action: z.enum(COMPUTER_ACTIONS).describe('The action to perform.'),
    coordinate: z.array(z.number()).length(2).optional()
      .describe('(x, y) in screenshot pixels. Required for click and scroll; the end point for left_click_drag.'),
    duration: z.number().min(0).max(10).optional().describe('Seconds to wait. Required for `wait`.'),
    full_page: z.boolean().optional()
      .describe('For `screenshot`: stitch the whole scrollable page. Not clickable; take a plain screenshot first.'),
    modifiers: z.string().optional()
      .describe('Modifier keys for click actions: "ctrl", "shift", "alt", "cmd"/"meta". Combine with "+".'),
    ref: z.string().optional()
      .describe('Element reference ID from read_page or find (e.g. "ref_1"). Required for `scroll_to`.'),
    region: z.array(z.number()).length(4).optional()
      .describe('(x0, y0, x1, y1) rectangle to capture. Required for `zoom`.'),
    repeat: z.number().int().min(1).max(100).optional().describe('Times to repeat the key sequence.'),
    save_to_disk: z.boolean().optional()
      .describe('For screenshot/zoom: save the image to disk and return its path so it can be shared.'),
    scroll_amount: z.number().int().min(1).max(10).optional().describe('Scroll wheel ticks. Defaults to 3.'),
    scroll_direction: z.enum(['up', 'down', 'left', 'right']).optional().describe('Required for `scroll`.'),
    start_coordinate: z.array(z.number()).length(2).optional()
      .describe('(x, y) start point. Required for `left_click_drag`.'),
    tabId,
    text: z.string().optional()
      .describe(
        'Text to type, or the key(s) to press. For `key`, space-separated, e.g. "cmd+a" or "Backspace Delete".',
      ),
  }),

  read_page: z.object({
    depth: z.number().int().min(1).max(50).optional().describe('Maximum depth of the tree (default: 15).'),
    filter: z.enum(['interactive', 'all']).optional()
      .describe('"interactive" for buttons/links/inputs only, "all" for everything including non-visible.'),
    max_chars: z.number().int().min(100).optional().describe('Maximum characters for output (default: 50000).'),
    ref_id: z.string().optional().describe('Read this element and its children only.'),
    tabId,
  }),

  get_page_text: z.object({
    max_chars: z.number().int().min(100).optional().describe('Maximum characters for output (default: 50000).'),
    tabId,
  }),

  find: z.object({
    query: z.string().describe('Natural language description of what to find (e.g. "search bar").'),
    tabId,
  }),

  navigate: z.object({
    tabId: optionalTabId,
    url: z.string().describe(
      'The URL to navigate to, with or without protocol (defaults to https://). '
      + 'Use "forward" or "back" to move in history.',
    ),
  }),

  form_input: z.object({
    ref: z.string().describe('Element reference ID from the read_page tool (e.g. "ref_1").'),
    tabId,
    value: z.union([z.string(), z.boolean(), z.number()])
      .describe('For checkboxes use boolean, for selects the option value or text, otherwise a string or number.'),
  }),

  read_console_messages: z.object({
    clear: z.boolean().optional().describe('Clear messages after reading to avoid duplicates.'),
    limit: z.number().int().min(1).max(500).optional().describe('Maximum messages to return. Defaults to 100.'),
    onlyErrors: z.boolean().optional().describe('Only return error and exception messages.'),
    pattern: z.string().optional().describe('Regex filter over the message text. Always provide one.'),
    tabId,
  }),

  read_network_requests: z.object({
    clear: z.boolean().optional().describe('Clear requests after reading to avoid duplicates.'),
    limit: z.number().int().min(1).max(500).optional().describe('Maximum requests to return. Defaults to 100.'),
    tabId,
    urlPattern: z.string().optional().describe('Only requests whose URL contains this string.'),
  }),

  tabs_context_mcp: z.object({
    createIfEmpty: z.boolean().optional()
      .describe('Create a new window and tab group if none exists yet.'),
  }),

  tabs_create_mcp: z.object({}),

  tabs_close_mcp: z.object({
    tabId: z.number().int().describe('The ID of the tab to close. Must be in this session\'s tab group.'),
  }),

  browser_batch: z.object({
    actions: z.array(z.object({
      input: z.record(z.string(), jsonValue).describe('That tool\'s input: the same shape you\'d pass directly.'),
      name: z.string().describe('Tool name. browser_batch cannot be nested.'),
    })).min(1).describe('Tool calls to execute sequentially.'),
  }),

  resize_window: z.object({
    height: z.number().int().min(100).describe('Target window height in pixels.'),
    tabId,
    width: z.number().int().min(100).describe('Target window width in pixels.'),
  }),

  file_upload: z.object({
    paths: z.array(z.string()).min(1).describe('Absolute paths to the files to upload.'),
    ref: z.string().describe('Element reference ID of the file input from read_page or find.'),
    tabId,
  }),

  upload_image: z.object({
    coordinate: z.array(z.number()).length(2).optional()
      .describe('Viewport coordinates [x, y] for drag & drop. Provide either ref or coordinate, not both.'),
    filename: z.string().optional().describe('Filename for the uploaded file (default: "image.png").'),
    imageId: z.string().describe('ID of a previously captured screenshot.'),
    ref: z.string().optional().describe('Element reference ID. Use for file inputs, especially hidden ones.'),
    tabId,
  }),

  gif_creator: z.object({
    action: z.enum(['start_recording', 'stop_recording', 'export', 'clear'])
      .describe('start_recording, stop_recording, export, or clear.'),
    download: z.boolean().optional().describe('For `export`: write the GIF to disk and return its path.'),
    filename: z.string().optional().describe('Filename for the exported GIF.'),
    options: z.object({
      quality: z.number().int().min(1).max(30).optional(),
      showActionLabels: z.boolean().optional(),
      showClickIndicators: z.boolean().optional(),
      showProgressBar: z.boolean().optional(),
    }).optional().describe('GIF enhancement options for `export`.'),
    tabId,
  }),

  // Kept from this project's own surface. Chrome has no equivalent of any of the three.

  wait_for: z.object({
    element: z.string().optional().describe('CSS selector that must be present and visible.'),
    gone: z.string().optional().describe('CSS selector that must be absent or hidden.'),
    networkIdle: z.boolean().optional().describe('Wait for 500ms with no in-flight requests.'),
    tabId,
    text: z.string().optional().describe('Text that must appear on the page.'),
    timeoutMs: z.number().int().min(100).max(60_000).optional(),
  }),

  page_info: z.object({ tabId }),

  reload: z.object({
    bypassCache: z.boolean().optional(),
    tabId,
  }),
} as const satisfies Record<ToolName, z.ZodObject>;

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  browser_batch:
    'Execute a sequence of browser tool calls in ONE round trip. Each item is {name, input} where input is '
    + 'exactly what you\'d pass to that tool standalone. Actions execute SEQUENTIALLY (not in parallel) and stop '
    + 'on the first error. Use this tool extensively to quickly execute work whenever you can predict two or more '
    + 'steps ahead: navigate, click a field, type, press Return, screenshot. Screenshots and other images '
    + 'are returned interleaved with outputs; coordinates you write in THIS batch refer to the screenshot taken '
    + 'BEFORE this call. browser_batch cannot be nested.',

  computer:
    'Use a mouse and keyboard to interact with a web browser, and take screenshots. If you don\'t have a valid '
    + 'tab ID, use tabs_context_mcp first to get available tabs.\n'
    + '* Whenever you intend to click on an element like an icon, you should consult a screenshot to determine '
    + 'the coordinates of the element before moving the cursor.\n'
    + '* If you tried clicking on a program or link but it failed to load, even after waiting, try adjusting your '
    + 'click location so that the tip of the cursor visually falls on the element that you want to click.\n'
    + '* Make sure to click any buttons, links, icons, etc with the cursor tip in the center of the element. '
    + 'Don\'t click boxes on their edges unless asked.\n'
    + 'Note: input is delivered as synthetic DOM events, so a site that requires trusted events may not respond.\n'
    + 'Note: `type` appends to whatever the focused field already holds and ignores any selection, so selecting '
    + 'all and typing will not replace the text. Use form_input to set a field\'s value outright.',

  file_upload:
    'Upload one or multiple files to a file input element on the page. Do not click on file upload buttons or '
    + 'file inputs. Clicking opens a native file picker dialog that you cannot see or interact with. Instead, '
    + 'use read_page or find to locate the file input element, then use this tool with its ref to upload files '
    + 'directly. Only files under the session working directory (or CLAUDE_FIREFOX_UPLOAD_ROOT) can be uploaded; '
    + 'other paths will be rejected. The combined size of all files in a single call must stay under 10 MB.',

  find:
    'Find elements on the page using natural language. Can search for elements by their purpose (e.g. "search '
    + 'bar", "login button") or by text content (e.g. "organic mango product"). Returns up to 20 matching '
    + 'elements with references that can be used with other tools. If more than 20 matches exist, you\'ll be '
    + 'notified to use a more specific query. If you don\'t have a valid tab ID, use tabs_context_mcp first to '
    + 'get available tabs.',

  form_input:
    'Set values in form elements using element reference ID from the read_page tool. If you don\'t have a valid '
    + 'tab ID, use tabs_context_mcp first to get available tabs.',

  get_page_text:
    'Extract raw text content from the page, prioritizing article content. Ideal for reading articles, blog '
    + 'posts, or other text-heavy pages. Returns plain text without HTML formatting. If you don\'t have a valid '
    + 'tab ID, use tabs_context_mcp first to get available tabs.',

  gif_creator:
    'Manage GIF recording and export for browser automation sessions. Control when to start/stop recording '
    + 'browser actions (clicks, scrolls, navigation), then export as an animated GIF with visual overlays. All '
    + 'operations are scoped to the tab\'s group. When starting recording, take a screenshot immediately after to '
    + 'capture the initial state as the first frame. When stopping recording, take a screenshot immediately '
    + 'before to capture the final state as the last frame. Export writes the GIF to disk and returns its path.',

  navigate:
    'Navigate to a URL, or go forward/back in browser history. tabId may be omitted for URL navigation when '
    + 'calling navigate STANDALONE (not inside browser_batch): tabs_context_mcp{createIfEmpty:true} is called for '
    + 'you and the first tab in the session\'s group is navigated, and its result is appended to this call\'s output '
    + 'so you have the tab list and ids for subsequent calls. Inside browser_batch, navigate requires an explicit '
    + 'tabId. tabId is required for url:"back"/"forward".',

  page_info: 'Get the URL, title, ready state and viewport size of a tab.',

  read_console_messages:
    'Read browser console messages (console.log, console.error, console.warn, etc.) from a specific tab. Useful '
    + 'for debugging JavaScript errors, viewing application logs, or understanding what\'s happening in the '
    + 'browser console. If you don\'t have a valid tab ID, use tabs_context_mcp first to get available tabs. '
    + 'IMPORTANT: Always provide a pattern to filter messages - without a pattern, you may get too many '
    + 'irrelevant messages.',

  read_network_requests:
    'Read HTTP network requests (XHR, Fetch, documents, images, etc.) from a specific tab. Useful for debugging '
    + 'API calls, monitoring network activity, or understanding what requests a page is making. Requests are '
    + 'automatically cleared when the page navigates. If you don\'t have a valid tab ID, use tabs_context_mcp '
    + 'first to get available tabs.',

  read_page:
    'Get an accessibility tree representation of elements on the page. By default returns all elements including '
    + 'non-visible ones. Output is limited to 50000 characters by default. If the output exceeds this limit it is '
    + 'truncated at a line boundary, with a note giving the full size. Pass a larger max_chars, or use '
    + 'depth/ref_id to focus on part of the page. Optionally filter for only interactive elements. If you don\'t '
    + 'have a valid tab ID, use tabs_context_mcp first to get available tabs.',

  reload: 'Reload a tab, optionally bypassing the cache.',

  resize_window:
    'Resize the current browser window to specified dimensions. Useful for testing responsive designs or setting '
    + 'up specific screen sizes. If you don\'t have a valid tab ID, use tabs_context_mcp first to get available '
    + 'tabs.',

  tabs_close_mcp:
    'Close a tab in the MCP tab group by its ID. Use to clean up tabs you\'re done with. Only tabs in this '
    + 'session\'s group are closable; call tabs_context_mcp first to get valid IDs.',

  tabs_context_mcp:
    'Get context information about the current MCP tab group. Returns all tab IDs inside the group if it exists. '
    + 'CRITICAL: You must get the context at least once before using other browser automation tools so you know '
    + 'what tabs exist. Each new conversation should create its own new tab (using tabs_create_mcp) rather than '
    + 'reusing existing tabs, unless the user explicitly asks to use an existing tab.',

  tabs_create_mcp:
    'Creates a new empty tab in the MCP tab group. CRITICAL: You must get the context using tabs_context_mcp at '
    + 'least once before using other browser automation tools so you know what tabs exist. Tabs you create are '
    + 'yours to clean up: close each one with tabs_close_mcp as soon as you no longer need it.',

  upload_image:
    'Upload a previously captured screenshot to a file input or drag & drop target. Supports two approaches: '
    + '(1) ref - for targeting specific elements, especially hidden file inputs, (2) coordinate - for drag & drop '
    + 'to visible locations. Provide either ref or coordinate, not both.',

  wait_for: 'Wait for an element, text, its disappearance, or network idle.',
};

// What the extension receives: the same shapes, with file_upload carrying bytes rather than paths.
export const WIRE_SCHEMAS = {
  ...TOOL_SCHEMAS,
  // Not a tool: the background hides the page's automation overlay across a capture.
  indicator: z.object({
    tabId,
    visible: z.boolean(),
  }),
  // Absolute scroll, for full-page stitching only. Chrome's scroll is wheel ticks at a point.
  scroll_page: z.object({
    tabId,
    y: z.number(),
  }),
  file_upload: z.object({
    coordinate: z.array(z.number()).length(2).optional(),
    files: z.array(z.object({
      base64: z.string(),
      mimeType: z.string(),
      name: z.string(),
    })).min(1),
    ref: z.string().optional(),
    tabId,
  }),
} as const;

export const isWireName = (name: string): name is WireName => {
  return Object.hasOwn(WIRE_SCHEMAS, name);
};

// Zod proves the shape, but TypeScript cannot correlate indexed generic outputs; assert the pair once here.
const paired = <T extends { args: JsonValue;
  tool: string; }>(tool: T['tool'], args: T['args']): T => {
  return {
    args,
    tool,
  } as T;
};

const issuesOf = (error: z.ZodError): string => {
  return error.issues.map((issue) => {
    return issue.message;
  }).join('; ');
};

// `| undefined` because a call may omit arguments entirely, which is what the `?? {}` below is for.
export const parseCommand = (tool: string, args: JsonValue | undefined): ParseFailure | ParseSuccess => {
  if (!isWireName(tool)) {
    return {
      issues: `Unknown tool "${tool}".`,
      ok: false,
    };
  }

  const parsed = WIRE_SCHEMAS[tool].safeParse(args ?? {});
  return parsed.success
    ? {
        command: paired<ParsedCommand>(tool, parsed.data),
        ok: true,
      }
    : {
        issues: issuesOf(parsed.error),
        ok: false,
      };
};

// The same, one layer out: what the MCP client sent, before the facade decomposes it.
export const parseTool = (tool: ToolName, args: JsonValue | undefined): ParseFailure | ToolParseSuccess => {
  const parsed = TOOL_SCHEMAS[tool].safeParse(args ?? {});
  return parsed.success
    ? {
        call: paired<ParsedTool>(tool, parsed.data),
        ok: true,
      }
    : {
        issues: issuesOf(parsed.error),
        ok: false,
      };
};

export const isToolName = (name: string): name is ToolName => {
  return Object.hasOwn(TOOL_SCHEMAS, name);
};
