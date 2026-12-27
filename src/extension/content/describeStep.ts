import type { ParsedCommand, WireArgs } from '@lib/tools';

type Tool = ParsedCommand['tool'];
type Action = WireArgs<'computer'>['action'];

const ACTIONS: Partial<Record<Action, string>> = {
  double_click: 'Double-clicking',
  hover: 'Pointing',
  key: 'Pressing keys',
  left_click: 'Clicking',
  left_click_drag: 'Dragging',
  right_click: 'Right-clicking',
  scroll: 'Scrolling',
  scroll_to: 'Scrolling',
  triple_click: 'Selecting text',
  type: 'Typing',
};

const TOOLS: Partial<Record<Tool, string>> = {
  browser_press_and_hold: 'Pressing and holding',
  file_upload: 'Adding a file',
  find: 'Searching the page',
  form_input: 'Filling in a field',
  get_page_text: 'Reading the page',
  indicator: 'Taking a screenshot',
  read_console_messages: 'Checking the console',
  read_network_requests: 'Checking network requests',
  read_page: 'Reading the page',
  wait_for: 'Waiting for the page',
};

// Names the kind of step only: what is typed or searched for could be private, and the page is on show.
export const describeStep = (command: ParsedCommand): string | undefined => {
  return command.tool === 'computer' ? ACTIONS[command.args.action] : TOOLS[command.tool];
};
