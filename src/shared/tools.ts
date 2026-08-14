// The tool surface, defined once: the MCP server turns these into tool listings and validates
// incoming args, the extension router uses TOOL_TARGET to decide where a command runs.
import { z } from 'zod';

export type ToolName = keyof typeof TOOL_SCHEMAS;

export type ToolArgs<N extends ToolName> = z.infer<(typeof TOOL_SCHEMAS)[N]>;

/** Every element-addressing tool takes a ref from a snapshot, or a selector as an escape hatch. */
const target = {
  ref: z.string().optional().describe('Ref from browser_snapshot, e.g. "e12". Preferred.'),
  selector: z.string().optional().describe('CSS selector. Use only when no snapshot ref exists.'),
  tabId: z.number().int().optional().describe('Defaults to the active tab.'),
};

const tabOnly = { tabId: z.number().int().optional().describe('Defaults to the active tab.') };

const modifiers = z
  .array(z.enum(['Alt', 'Control', 'Meta', 'Shift']))
  .optional()
  .describe('Modifier keys held during the action.');

export const TOOL_SCHEMAS = {
  browser_click: z.object({
    ...target,
    button: z.enum(['left', 'middle', 'right']).optional(),
    clickCount: z.number().int().min(1).max(3).optional(),
    modifiers,
  }),

  browser_console: z.object({
    ...tabOnly,
    level: z.enum(['debug', 'error', 'info', 'log', 'warn']).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    pattern: z.string().optional().describe('Regular expression filter over the message text.'),
  }),

  browser_evaluate: z.object({
    ...tabOnly,
    script: z.string().describe('JavaScript evaluated in the page. Its value must be JSON-safe.'),
  }),

  browser_hover: z.object(target),

  browser_navigate: z.object({
    ...tabOnly,
    url: z.url(),
    waitUntil: z.enum(['complete', 'interactive']).optional(),
  }),

  browser_network: z.object({
    ...tabOnly,
    limit: z.number().int().min(1).max(500).optional(),
    pattern: z.string().optional().describe('Regular expression filter over the request URL.'),
    status: z.number().int().optional().describe('Only entries with this HTTP status.'),
  }),

  browser_page_info: z.object(tabOnly),

  browser_press_key: z.object({
    ...target,
    key: z.string().describe('A KeyboardEvent.key value, e.g. "Enter", "Escape", "a".'),
    modifiers,
  }),

  browser_reload: z.object({
    ...tabOnly,
    bypassCache: z.boolean().optional(),
  }),

  browser_screenshot: z.object({
    ...tabOnly,
    fullPage: z.boolean().optional().describe('Stitch the whole scrollable page, not just the viewport.'),
  }),

  browser_scroll: z.object({
    ...target,
    deltaY: z.number().optional().describe('Relative scroll in pixels. Negative scrolls up.'),
    toBottom: z.boolean().optional(),
    x: z.number().optional().describe('Absolute scroll position.'),
    y: z.number().optional().describe('Absolute scroll position.'),
  }),

  browser_select_option: z.object({
    ...target,
    values: z.array(z.string()).min(1).describe('Option values, or labels if no value matches.'),
  }),

  browser_set_value: z.object({
    ...target,
    value: z.string().describe('Assigned directly, bypassing keystroke simulation.'),
  }),

  browser_snapshot: z.object({
    ...tabOnly,
    maxDepth: z.number().int().min(1).max(50).optional(),
  }),

  browser_tab_close: z.object({ tabId: z.number().int() }),

  browser_tab_new: z.object({
    active: z.boolean().optional(),
    url: z.url().optional(),
  }),

  browser_tab_select: z.object({ tabId: z.number().int() }),

  browser_tabs: z.object({}),

  browser_type: z.object({
    ...target,
    clear: z.boolean().optional().describe('Clear the field first.'),
    submit: z.boolean().optional().describe('Press Enter afterwards.'),
    text: z.string(),
  }),

  browser_wait_for: z.object({
    ...tabOnly,
    element: z.string().optional().describe('CSS selector that must be present and visible.'),
    gone: z.string().optional().describe('CSS selector that must be absent or hidden.'),
    networkIdle: z.boolean().optional().describe('Wait for 500ms with no in-flight requests.'),
    text: z.string().optional().describe('Text that must appear on the page.'),
    timeoutMs: z.number().int().min(100).max(60_000).optional(),
  }),
} as const;

/** Where a command is executed. Content tools are forwarded to the page; background tools are not. */
export const TOOL_TARGET: Record<ToolName, 'background' | 'content'> = {
  browser_click: 'content',
  browser_console: 'content',
  browser_evaluate: 'content',
  browser_hover: 'content',
  browser_navigate: 'background',
  browser_network: 'content',
  browser_page_info: 'content',
  browser_press_key: 'content',
  browser_reload: 'background',
  browser_screenshot: 'background',
  browser_scroll: 'content',
  browser_select_option: 'content',
  browser_set_value: 'content',
  browser_snapshot: 'content',
  browser_tab_close: 'background',
  browser_tab_new: 'background',
  browser_tab_select: 'background',
  browser_tabs: 'background',
  browser_type: 'content',
  browser_wait_for: 'content',
};

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  browser_click: 'Click an element. Prefer a ref from browser_snapshot over a CSS selector.',
  browser_console: 'Read buffered console output from the page.',
  browser_evaluate: 'Run JavaScript in the page and return its JSON-serialisable result.',
  browser_hover: 'Hover the pointer over an element.',
  browser_navigate: 'Navigate a tab to a URL.',
  browser_network: 'Read buffered network requests made by the page.',
  browser_page_info: 'Get the URL, title, ready state and viewport size of a tab.',
  browser_press_key: 'Press a single key, optionally with modifiers, optionally on an element.',
  browser_reload: 'Reload a tab, optionally bypassing the cache.',
  browser_screenshot: 'Capture the visible viewport, or stitch the full scrollable page.',
  browser_scroll: 'Scroll the page or a scrollable element.',
  browser_select_option: 'Choose one or more options in a <select>.',
  browser_set_value: 'Set an input value directly, without simulating keystrokes.',
  browser_snapshot: 'Read the page as an accessibility tree with stable refs. Start here.',
  browser_tab_close: 'Close a tab.',
  browser_tab_new: 'Open a new tab.',
  browser_tab_select: 'Focus a tab.',
  browser_tabs: 'List open tabs.',
  browser_type: 'Type text into an element, simulating keystrokes.',
  browser_wait_for: 'Wait for an element, text, its disappearance, or network idle.',
};

export const TOOL_NAMES = Object.keys(TOOL_SCHEMAS) as ToolName[];

export const isToolName = (name: string): name is ToolName => {
  return Object.hasOwn(TOOL_SCHEMAS, name);
};
