import {
  describe,
  expect,
  it,
} from 'vitest';

import { describeStep } from './describeStep';

import type { ParsedCommand } from '@lib/tools';

describe('describeStep', () => {
  it.each([
    ['double_click', 'Double-clicking'],
    ['hover', 'Pointing'],
    ['key', 'Pressing keys'],
    ['left_click', 'Clicking'],
    ['left_click_drag', 'Dragging'],
    ['right_click', 'Right-clicking'],
    ['scroll', 'Scrolling'],
    ['scroll_to', 'Scrolling'],
    ['triple_click', 'Selecting text'],
    ['type', 'Typing'],
  ] as const)('tells the user that %s is %s, and nothing of what it was given', (action, words) => {
    const step = describeStep({
      args: {
        action,
        tabId: 1,
        text: 'hunter2',
      },
      tool: 'computer',
    });

    expect(step).toBe(words);
  });

  it.each([
    [{
      args: {
        seconds: 1,
        tabId: 1,
        target: 'ref_1',
      },
      tool: 'browser_press_and_hold',
    }, 'Pressing and holding'],
    [{
      args: {
        files: [],
        ref: 'ref_1',
        tabId: 1,
      },
      tool: 'file_upload',
    }, 'Adding a file'],
    [{
      args: {
        query: 'hunter2',
        tabId: 1,
      },
      tool: 'find',
    }, 'Searching the page'],
    [{
      args: {
        ref: 'ref_1',
        tabId: 1,
        value: 'hunter2',
      },
      tool: 'form_input',
    }, 'Filling in a field'],
    [{
      args: { tabId: 1 },
      tool: 'get_page_text',
    }, 'Reading the page'],
    [{
      args: {
        tabId: 1,
        visible: true,
      },
      tool: 'indicator',
    }, 'Taking a screenshot'],
    [{
      args: { tabId: 1 },
      tool: 'read_console_messages',
    }, 'Checking the console'],
    [{
      args: { tabId: 1 },
      tool: 'read_network_requests',
    }, 'Checking network requests'],
    [{
      args: { tabId: 1 },
      tool: 'read_page',
    }, 'Reading the page'],
    [{
      args: { tabId: 1 },
      tool: 'wait_for',
    }, 'Waiting for the page'],
  ] satisfies [ParsedCommand, string][])('names the step a page tool takes: %j is %s', (command, words) => {
    const step = describeStep(command);

    expect(step).toBe(words);
  });

  it('has no name for the bookkeeping a tool does on its way', () => {
    const step = describeStep({
      args: { tabId: 1 },
      tool: 'page_info',
    });

    expect(step).toBeUndefined();
  });
});
