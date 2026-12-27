import {
  describe,
  expect,
  it,
} from 'vitest';

import { describeStep } from './describeStep';

describe('describeStep', () => {
  it('names a computer action by what it does', () => {
    const step = describeStep({
      args: {
        action: 'type',
        tabId: 1,
        text: 'hunter2',
      },
      tool: 'computer',
    });

    expect(step).toBe('Typing');
  });

  it('names a page tool', () => {
    const step = describeStep({
      args: { tabId: 1 },
      tool: 'read_page',
    });

    expect(step).toBe('Reading the page');
  });

  it('has no name for the bookkeeping a tool does on its way', () => {
    const step = describeStep({
      args: { tabId: 1 },
      tool: 'page_info',
    });

    expect(step).toBeUndefined();
  });
});
