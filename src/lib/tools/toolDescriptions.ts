// The names are Claude in Chrome's, because the model knows them. The descriptions are ours.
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
};
