// Names and parameters follow Claude in Chrome's, because the model already knows them.
import { z } from 'zod';

import { type ToolName } from './toolDescriptions';

import type { JsonValue } from '../protocol';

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

interface Tagged<N, A> {
  args: A;
  tool: N;
}

interface AnyCall {
  args: JsonValue;
  tool: string;
}

interface CommandKind {
  kind: 'command';
}

// One member per tool, so a switch on `tool` narrows `args` with it and nothing needs asserting.
export type ParsedCommand = { [N in WireName]: Tagged<N, WireArgs<N>> }[WireName];

// A tool call as the MCP layer sees it, before the facade decomposes it into wire commands.
export type ParsedTool = { [N in ToolName]: Tagged<N, ToolArgs<N>> }[ToolName];

// The background already validates its only sender, so the content bundle omits Zod.
export type ContentRequest = ParsedCommand & CommandKind;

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

// The bounds each schema below enforces on what the model may ask for.
const LIMITS = {
  maxTimeoutMs: 60_000,
  depth: 50,
  gifQuality: 30,
  holdSeconds: 10,
  messages: 500,
  minChars: 100,
  minScale: 0.1,
  minTimeoutMs: 100,
  minWindowPx: 100,
  repeat: 100,
  scrollTicks: 10,
  waitSeconds: 10,
} as const;

const POINT_LENGTH = 2;
const REGION_LENGTH = 4;

const numbers = z.array(z.number());
const point = numbers.length(POINT_LENGTH);
const region = numbers.length(REGION_LENGTH);

// Refuses only what JSON cannot carry: `parseTool` checks each batched call against its own schema later.
const jsonValue: z.ZodType<JsonValue> = z.lazy(() => {
  const record = z.record(z.string(), jsonValue);
  return z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(jsonValue),
    record,
  ]);
});

// Before any schema is built: zod's Function probe reads as eval to an add-on reviewer.
z.config({ jitless: true });

const tabId = z.number()
  .int()
  .describe(
    'The tab to use: one of the IDs from tabs_context_mcp.',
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

const anyInput = z.record(z.string(), jsonValue);
const toolInput = anyInput.describe('That tool\'s input: the same shape you\'d pass directly.');

const batchedCall = z.object({
  input: toolInput,
  name: z.string().describe('Tool name. browser_batch cannot be nested.'),
});

const uploadedFile = z.object({
  base64: z.string(),
  mimeType: z.string(),
  name: z.string(),
});

const paths = z.array(z.string());

export const TOOL_SCHEMAS = {
  computer: z.object({
    action: z.enum(COMPUTER_ACTIONS).describe('What to do.'),
    coordinate: point
      .optional()
      .describe('(x, y) in screenshot pixels. Required for click and scroll; the end point for left_click_drag.'),
    duration: z.number()
      .min(0)
      .max(LIMITS.waitSeconds)
      .optional()
      .describe('Seconds to wait. Required for `wait`.'),
    full_page: z.boolean()
      .optional()
      .describe('For `screenshot`: stitch the whole scrollable page. Not clickable; take a plain screenshot first.'),
    modifiers: z.string()
      .optional()
      .describe('Modifier keys for click actions: "ctrl", "shift", "alt", "cmd"/"meta". Combine with "+".'),
    ref: z.string()
      .optional()
      .describe('Element reference ID from read_page or find (e.g. "ref_1"). Required for `scroll_to`.'),
    region: region
      .optional()
      .describe('(x0, y0, x1, y1) rectangle to capture. Required for `zoom`.'),
    repeat: z.number()
      .int()
      .min(1)
      .max(LIMITS.repeat)
      .optional()
      .describe('Times to repeat the key sequence.'),
    save_to_disk: z.boolean()
      .optional()
      .describe('For screenshot/zoom: save the image to disk and return its path so it can be shared.'),
    scale: z.number()
      .min(LIMITS.minScale)
      .max(1)
      .optional()
      .describe(
        'For screenshot/zoom: shrink the returned image, 0.1 to 1, to spend fewer tokens. Coordinates still use the '
        + 'full-size picture, whose size is reported beside it.',
      ),
    scroll_amount: z.number()
      .int()
      .min(1)
      .max(LIMITS.scrollTicks)
      .optional()
      .describe('Scroll wheel ticks. Defaults to 3.'),
    scroll_direction: z.enum([
      'up',
      'down',
      'left',
      'right',
    ])
      .optional()
      .describe('Required for `scroll`.'),
    start_coordinate: point
      .optional()
      .describe('(x, y) start point. Required for `left_click_drag`.'),
    tabId,
    text: z.string()
      .optional()
      .describe(
        'Text to type, or the key(s) to press. For `key`, space-separated, e.g. "cmd+a" or "Backspace Delete".',
      ),
  }),

  read_page: z.object({
    depth: z.number()
      .int()
      .min(1)
      .max(LIMITS.depth)
      .optional()
      .describe('How many levels deep to read. Defaults to 15.'),
    filter: z.enum(['interactive', 'all'])
      .optional()
      .describe('"interactive" for buttons/links/inputs only, "all" for everything including non-visible.'),
    max_chars: z.number()
      .int()
      .min(LIMITS.minChars)
      .optional()
      .describe('Most characters to return. Defaults to 50000.'),
    ref_id: z.string()
      .optional()
      .describe('Read this element and its children only.'),
    tabId,
  }),

  get_page_text: z.object({
    max_chars: z.number()
      .int()
      .min(LIMITS.minChars)
      .optional()
      .describe('Most characters to return. Defaults to 50000.'),
    tabId,
  }),

  find: z.object({
    query: z.string().describe('What to look for, in plain words, such as "search box".'),
    tabId,
  }),

  navigate: z.object({
    force: z.boolean()
      .optional()
      .describe('Discard unsaved changes on the current page instead of letting it hold the tab with a dialog.'),
    tabId: optionalTabId,
    url: z.string().describe(
      'The address to open, https:// if you leave out the scheme. Or "back" or "forward".',
    ),
  }),

  form_input: z.object({
    ref: z.string().describe('Element reference ID from the read_page tool (e.g. "ref_1").'),
    tabId,
    value: z.union([
      z.string(),
      z.boolean(),
      z.number(),
    ])
      .describe('For checkboxes use boolean, for selects the option value or text, otherwise a string or number.'),
  }),

  read_console_messages: z.object({
    clear: z.boolean()
      .optional()
      .describe('Forget these messages once read, so the next call returns only new ones.'),
    limit: z.number()
      .int()
      .min(1)
      .max(LIMITS.messages)
      .optional()
      .describe('Maximum messages to return. Defaults to 100.'),
    onlyErrors: z.boolean()
      .optional()
      .describe('Keep only errors and exceptions.'),
    pattern: z.string()
      .optional()
      .describe('Regex filter over the message text. Always provide one.'),
    tabId,
  }),

  read_network_requests: z.object({
    clear: z.boolean()
      .optional()
      .describe('Forget these requests once read, so the next call returns only new ones.'),
    limit: z.number()
      .int()
      .min(1)
      .max(LIMITS.messages)
      .optional()
      .describe('Maximum requests to return. Defaults to 100.'),
    tabId,
    urlPattern: z.string()
      .optional()
      .describe('Only requests whose URL contains this string.'),
  }),

  tabs_context_mcp: z.object({
    createIfEmpty: z.boolean()
      .optional()
      .describe('Open a window with a tab group when this session has none.'),
  }),

  tabs_create_mcp: z.object({}),

  tabs_close_mcp: z.object({
    tabId: z.number()
      .int()
      .describe('The ID of the tab to close. Must be in this session\'s tab group.'),
  }),

  browser_batch: z.object({
    actions: z.array(batchedCall)
      .min(1)
      .describe('The calls to run, in order.'),
  }),

  resize_window: z.object({
    height: z.number()
      .int()
      .min(LIMITS.minWindowPx)
      .describe('Target window height in pixels.'),
    tabId,
    width: z.number()
      .int()
      .min(LIMITS.minWindowPx)
      .describe('Target window width in pixels.'),
  }),

  browser_press_and_hold: z.object({
    coordinate: point
      .optional()
      .describe('(x, y) in screenshot pixels. When given, it is used instead of a ref.'),
    seconds: z.number()
      .positive()
      .max(LIMITS.holdSeconds)
      .describe('How long to hold, up to 10 seconds.'),
    tabId,
    target: z.string().describe('Element reference ID from read_page or find, or a description beside a coordinate.'),
  }),

  file_upload: z.object({
    paths: paths
      .min(1)
      .describe('Absolute paths to the files to upload.'),
    ref: z.string().describe('Element reference ID of the file input from read_page or find.'),
    tabId,
  }),

  upload_image: z.object({
    coordinate: point
      .optional()
      .describe('(x, y) in screenshot pixels for drag & drop. Provide either ref or coordinate, not both.'),
    filename: z.string()
      .optional()
      .describe('Filename for the uploaded file (default: "image.png").'),
    imageId: z.string().describe('ID of a previously captured screenshot.'),
    ref: z.string()
      .optional()
      .describe('Element reference ID. Use for file inputs, especially hidden ones.'),
    tabId,
  }),

  gif_creator: z.object({
    action: z.enum([
      'start_recording',
      'stop_recording',
      'export',
      'clear',
    ])
      .describe('start_recording, stop_recording, export, or clear.'),
    coordinate: point
      .optional()
      .describe('For `export`: drop the GIF at (x, y) in screenshot pixels instead of writing it to disk.'),
    download: z.boolean()
      .optional()
      .describe('For `export`: write the GIF to disk even when a coordinate is given.'),
    filename: z.string()
      .optional()
      .describe('Filename for the exported GIF.'),
    options: z.object({
      quality: z.number()
        .int()
        .min(1)
        .max(LIMITS.gifQuality)
        .optional()
        .describe('Accepted for compatibility. It changes nothing: every GIF gets the full 256 colours.'),
      showActionLabels: z.boolean().optional(),
      showClickIndicators: z.boolean().optional(),
      showDragPaths: z.boolean().optional(),
      showProgressBar: z.boolean().optional(),
    })
      .optional()
      .describe('GIF enhancement options for `export`.'),
    tabId,
  }),

  // Kept from this project's own surface. Chrome has no equivalent of any of the three.

  wait_for: z.object({
    element: z.string()
      .optional()
      .describe('CSS selector that must be present and visible.'),
    gone: z.string()
      .optional()
      .describe('CSS selector that must be absent or hidden.'),
    networkIdle: z.boolean()
      .optional()
      .describe('Wait for 500ms with no in-flight requests.'),
    tabId,
    text: z.string()
      .optional()
      .describe('Text that must appear on the page.'),
    timeoutMs: z.number()
      .int()
      .min(LIMITS.minTimeoutMs)
      .max(LIMITS.maxTimeoutMs)
      .optional(),
  }),

  page_info: z.object({ tabId }),

  reload: z.object({
    bypassCache: z.boolean().optional(),
    tabId,
  }),
} as const satisfies Record<ToolName, z.ZodObject>;

// What the extension receives: the same shapes, with file_upload carrying bytes rather than paths.
export const WIRE_SCHEMAS = {
  ...TOOL_SCHEMAS,
  // Not a tool: the background hides the page's automation overlay across a capture.
  indicator: z.object({
    tabId,
    visible: z.boolean(),
  }),
  // Not a tool: sent ahead of a forced navigation, while the old page can still be reached.
  discard_changes: z.object({ tabId }),
  // Absolute scroll, for full-page stitching only. Chrome's scroll is wheel ticks at a point.
  scroll_page: z.object({
    tabId,
    y: z.number(),
  }),
  file_upload: z.object({
    coordinate: point
      .optional(),
    files: z.array(uploadedFile).min(1),
    ref: z.string().optional(),
    tabId,
  }),
} as const;

export const isWireName = (name: string): name is WireName => {
  return Object.hasOwn(WIRE_SCHEMAS, name);
};

// Zod proves the shape, but TypeScript cannot correlate indexed generic outputs; assert the pair once here.
const paired = <T extends AnyCall>(tool: T['tool'], args: T['args']): T => {
  const call = {
    args,
    tool,
  };
  return call as T;
};

const issuesOf = (error: z.ZodError): string => {
  return error.issues
    .map((issue) => {
      return issue.message;
    })
    .join('; ');
};

// `| undefined` because a call may omit arguments entirely, which is what the `?? {}` below is for.
export const parseCommand = (tool: string, args: JsonValue | undefined): ParseFailure | ParseSuccess => {
  if (!isWireName(tool)) {
    const result: ParseFailure | ParseSuccess = {
      issues: `Unknown tool "${tool}".`,
      ok: false,
    };
    return result;
  }

  const parsed = WIRE_SCHEMAS[tool].safeParse(args ?? {});
  const value: ParseFailure | ParseSuccess = parsed.success
    ? {
        command: paired<ParsedCommand>(tool, parsed.data),
        ok: true,
      }
    : {
        issues: issuesOf(parsed.error),
        ok: false,
      };
  return value;
};

// The same, one layer out: what the MCP client sent, before the facade decomposes it.
export const parseTool = (tool: ToolName, args: JsonValue | undefined): ParseFailure | ToolParseSuccess => {
  const parsed = TOOL_SCHEMAS[tool].safeParse(args ?? {});
  const value: ParseFailure | ToolParseSuccess = parsed.success
    ? {
        call: paired<ParsedTool>(tool, parsed.data),
        ok: true,
      }
    : {
        issues: issuesOf(parsed.error),
        ok: false,
      };
  return value;
};

export const isToolName = (name: string): name is ToolName => {
  return Object.hasOwn(TOOL_SCHEMAS, name);
};
