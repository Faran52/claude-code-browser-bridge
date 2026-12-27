// Names and descriptions follow Claude in Chrome's, because they are what steer the model.
export type ToolName = (typeof TOOL_NAMES)[number];

export const TOOL_NAMES = [
  'browser_batch',
  'browser_press_and_hold',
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

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  browser_batch:
    'Execute a sequence of browser tool calls in ONE round trip. Each item is {name, input} where input is '
    + 'exactly what you\'d pass to that tool standalone. Actions execute SEQUENTIALLY (not in parallel) and stop '
    + 'on the first error. Use this tool extensively to quickly execute work whenever you can predict two or more '
    + 'steps ahead: navigate, click a field, type, press Return, screenshot. Screenshots and other images '
    + 'are returned interleaved with outputs; coordinates you write in THIS batch refer to the screenshot taken '
    + 'BEFORE this call. browser_batch cannot be nested.',

  browser_press_and_hold:
    'Press an element, keep the button down for a number of seconds, then let go. For controls that act on a long '
    + 'press. The press is a synthetic DOM event, so a check that requires a real mouse will not accept it.',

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
    + 'directly. Only files under the session working directory (or BROWSER_BRIDGE_UPLOAD_ROOT) can be uploaded; '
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
    + 'before to capture the final state as the last frame. Export writes the GIF to disk and returns its path, '
    + 'or drops it onto the page when given a coordinate.',

  navigate:
    'Navigate to a URL, or go forward/back in browser history. tabId may be omitted for URL navigation when '
    + 'calling navigate STANDALONE (not inside browser_batch): tabs_context_mcp{createIfEmpty:true} is called for '
    + 'you and the first tab in the session\'s group is navigated, and its result is appended to this call\'s output '
    + 'so you have the tab list and ids for subsequent calls. Inside browser_batch, navigate requires an explicit '
    + 'tabId. tabId is required for url:"back"/"forward". If the tab does not move because the page asks about unsaved '
    + 'changes, an error says so; force:true discards them.',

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
    + 'automatically cleared when the page navigates. Credentials in a URL are shown as REDACTED. '
    + 'If you don\'t have a valid tab ID, use tabs_context_mcp first to get available tabs.',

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
