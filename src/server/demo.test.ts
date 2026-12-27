import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  isJsonObject,
  type JsonValue,
  type Part,
  type Result,
} from '@lib/protocol';

import { runDemo } from './demo';

import type { ToolName } from '@lib/tools';

let said: string[];
let calls: ToolName[];

const ok = (data: JsonValue): Result[] => {
  const results: Result[] = [{
    data,
    id: 'x',
    ok: true,
  }];
  return results;
};

const opened = (data: JsonValue): Result[] => {
  return ok({
    created: true,
    tabIds: [7],
    ...isJsonObject(data) ? data : {},
  });
};

const deps = (run: (tool: ToolName) => Result[], connected = true): Parameters<typeof runDemo>[0] => {
  const result: Parameters<typeof runDemo>[0] = {
    connected: () => {
      return Promise.resolve(connected);
    },
    run: (tool) => {
      calls.push(tool);
      const results = run(tool);
      return Promise.resolve(results);
    },
    say: (line) => {
      said.push(line);
    },
    sleep: () => {
      return Promise.resolve();
    },
  };
  return result;
};

beforeEach(() => {
  said = [];
  calls = [];
});

describe('runDemo', () => {
  it('walks the whole script and reports success', async () => {
    const code = await runDemo(deps((tool) => {
      return tool === 'tabs_context_mcp' ? opened({}) : ok({ output: 'done' });
    }));

    expect(code).toBe(0);

    expect(calls).toEqual([
      'tabs_context_mcp',
      'navigate',
      'read_page',
      'computer',
    ]);

    const text = said.join('\n');
    expect(text).toContain('All four steps completed');
  });

  it('says what each step should look like, so a reviewer knows what to watch', async () => {
    await runDemo(deps((tool) => {
      return tool === 'tabs_context_mcp' ? opened({}) : ok({ output: 'done' });
    }));

    const script = said.join('\n');
    expect(script).toContain('a new window opens');
    expect(script).toContain('accessibility tree');
  });

  it('stops at the first failure and names the usual cause', async () => {
    const code = await runDemo(deps((tool) => {
      if (tool === 'navigate') {
        const items: Result[] = [{
          error: {
            code: 'PERMISSION_REQUIRED',
            message: 'not allowed',
          },
          id: 'x',
          ok: false,
        }];
        return items;
      }

      return tool === 'tabs_context_mcp' ? opened({}) : ok({ output: 'done' });
    }));

    expect(code).toBe(1);
    expect(calls).toEqual(['tabs_context_mcp', 'navigate']);
    const text = said.join('\n');
    expect(text).toContain('press Allow');
  });

  it('names an image rather than printing a megabyte of base64', async () => {
    const parts: Part[] = [
      {
        kind: 'text',
        text: 'Screenshot 800x600',
      },
      {
        base64: 'A'.repeat(50_000),
        kind: 'image',
        mimeType: 'image/jpeg',
      },
    ];

    await runDemo(deps(() => {
      return ok(parts);
    }));

    const printed = said.join('\n');
    expect(printed).toContain('[image]');
    expect(printed).not.toContain('AAAA');
  });

  it('summarises a plain payload that carries no output field', async () => {
    await runDemo(deps(() => {
      return ok({ tabIds: [7] });
    }));

    const text = said.join('\n');
    expect(text).toContain('tabIds');
  });

  it('truncates a long summary rather than flooding the terminal', async () => {
    await runDemo(deps(() => {
      return ok({ output: 'x'.repeat(5000) });
    }));

    const everyResult = said
      .every((line) => {
        return line.length < 400;
      });
    expect(everyResult).toBe(true);
  });

  it('gives up on a browser that never attaches, pointing at the popup', async () => {
    vi.useFakeTimers();
    const code = await runDemo(deps(() => {
      return ok(null);
    }, false));
    vi.useRealTimers();

    expect(code).toBe(1);
    expect(calls).toEqual([]);
    const text = said.join('\n');
    expect(text).toContain('names whichever setup step is still outstanding');
  });
});

describe('a result with no payload at all', () => {
  it('is summarised without falling over', async () => {
    await runDemo(deps(() => {
      return ok(null);
    }));

    const text = said.join('\n');
    expect(text).toContain('null');
  });
});

describe('an opening step that names no tab', () => {
  it('stops rather than running the rest of the script against nothing', async () => {
    const code = await runDemo(deps(() => {
      return ok({ tabIds: [] });
    }));

    expect(code).toBe(1);
    expect(calls).toEqual(['tabs_context_mcp']);
    const text = said.join('\n');
    expect(text).toContain('nothing to run the rest of the script against');
  });

  it('says the same when the opening step failed outright', async () => {
    const code = await runDemo(deps(() => {
      const items: Result[] = [{
        error: {
          code: 'EXTENSION_UNREACHABLE',
          message: 'gone',
        },
        id: 'x',
        ok: false,
      }];
      return items;
    }));

    expect(code).toBe(1);
    const text = said.join('\n');
    expect(text).toContain('nothing to run the rest of the script against');
  });
});
