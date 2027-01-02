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

interface Call {
  args: JsonValue;
  tool: ToolName;
}

const MAX_SLEEPS = 1000;

const GREETING = [
  'Demo mode. Load the extension in Firefox if you have not already; it connects on its own.',
  'Waiting for the browser to attach…',
];

const ATTACHED = 'Browser attached. Running four steps.\n';
const OPENING = '1. tabs_context_mcp: a new window opens, and its tab is the only one this session may touch';
const NAVIGATING = '2. navigate: that tab navigates. It stops here unless you allowed the site in the popup';

let said: string[];
let calls: ToolName[];
let sent: Call[];
let slept: number[];

const ok = (data: JsonValue): Result[] => {
  const results: Result[] = [{
    data,
    id: 'x',
    ok: true,
  }];
  return results;
};

const refused = (code: 'EXTENSION_UNREACHABLE' | 'PERMISSION_REQUIRED', message: string): Result => {
  const result: Result = {
    error: {
      code,
      message,
    },
    id: 'x',
    ok: false,
  };
  return result;
};

const shownFor = async (results: Result[]): Promise<string | undefined> => {
  await runDemo(deps((tool) => {
    return tool === 'tabs_context_mcp' ? opened({}) : results;
  }));

  return said[6];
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
    run: (tool, args) => {
      calls.push(tool);

      sent.push({
        args,
        tool,
      });

      const results = run(tool);
      return Promise.resolve(results);
    },
    say: (line) => {
      said.push(line);
    },
    sleep: (ms) => {
      slept.push(ms);

      if (slept.length > MAX_SLEEPS) {
        throw new Error('The demo never stopped waiting.');
      }

      return Promise.resolve();
    },
  };
  return result;
};

beforeEach(() => {
  said = [];
  calls = [];
  sent = [];
  slept = [];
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

    expect(sent).toEqual([
      {
        args: { createIfEmpty: true },
        tool: 'tabs_context_mcp',
      },
      {
        args: {
          tabId: 7,
          url: 'https://example.com',
        },
        tool: 'navigate',
      },
      {
        args: {
          filter: 'interactive',
          tabId: 7,
        },
        tool: 'read_page',
      },
      {
        args: {
          action: 'screenshot',
          tabId: 7,
        },
        tool: 'computer',
      },
    ]);
  });

  it('says what each step should look like, so a reviewer knows what to watch', async () => {
    await runDemo(deps((tool) => {
      return tool === 'tabs_context_mcp' ? opened({}) : ok({ output: 'done' });
    }));

    expect(said).toEqual([
      ...GREETING,
      ATTACHED,
      OPENING,
      '   → {"created":true,"tabIds":[7]}\n',
      NAVIGATING,
      '   → done\n',
      '3. read_page: the page comes back as an accessibility tree, with a ref for each element',
      '   → done\n',
      '4. computer: a screenshot is captured and reported with its size',
      '   → done\n',
      'All four steps completed. That is the whole surface working end to end.',
    ]);
  });

  it('stops at the first failure and names the usual cause', async () => {
    const code = await runDemo(deps((tool) => {
      if (tool === 'navigate') {
        const partly = ok({ output: 'partly' });
        const refusal = refused('PERMISSION_REQUIRED', 'not allowed');
        const results = [...partly, refusal];
        return results;
      }

      return tool === 'tabs_context_mcp' ? opened({}) : ok({ output: 'done' });
    }));

    expect(code).toBe(1);
    expect(calls).toEqual(['tabs_context_mcp', 'navigate']);
    const ending = said.slice(-3);

    expect(ending).toEqual([
      NAVIGATING,
      '   → partly | PERMISSION_REQUIRED: not allowed\n',
      'A step failed. The most common cause is that the site was never allowed: open the toolbar popup on that tab and '
      + 'press Allow, then run this again.',
    ]);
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

    const shown = await shownFor(ok(parts));
    expect(shown).toBe('   → Screenshot 800x600 [image]\n');
  });

  it('leaves out of a list what is neither text nor an image', async () => {
    const mixed: JsonValue = [
      { note: 'not a part' },
      {
        kind: 'text',
        text: 'kept',
      },
    ];
    const shown = await shownFor(ok(mixed));
    expect(shown).toBe('   → kept\n');
  });

  it('shows the whole payload when its output is not text', async () => {
    const shown = await shownFor(ok({ output: 5 }));
    expect(shown).toBe('   → {"output":5}\n');
  });

  it('summarises a plain payload that carries no output field', async () => {
    await runDemo(deps(() => {
      return ok({ tabIds: [7] });
    }));

    const text = said.join('\n');
    expect(text).toContain('tabIds');
  });

  it('truncates a long summary rather than flooding the terminal', async () => {
    const shown = await shownFor(ok({ output: 'x'.repeat(5000) }));
    const kept = 'x'.repeat(300);
    expect(shown).toBe(`   → ${kept}\n`);
  });

  it('gives up on a browser that never attaches, pointing at the popup', async () => {
    const code = await runDemo(deps(() => {
      return ok(null);
    }, false));

    expect(code).toBe(1);
    expect(calls).toEqual([]);

    expect(said).toEqual([
      ...GREETING,
      'No browser attached after two minutes.',
      'Check the toolbar popup: it names whichever setup step is still outstanding.',
    ]);

    const waited = slept
      .reduce((total, ms) => {
        return total + ms;
      }, 0);
    expect(waited).toBe(120_000);
  });

  it('looks every half second and starts as soon as the browser attaches', async () => {
    const connected = vi.fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const code = await runDemo({
      ...deps((tool) => {
        return tool === 'tabs_context_mcp' ? opened({}) : ok({ output: 'done' });
      }),
      connected,
    });

    expect(code).toBe(0);
    expect(slept).toEqual([500, 500]);
  });

  it('does not wait for a browser that is already there', async () => {
    await shownFor(ok(null));
    expect(slept).toEqual([]);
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
    const last = said.at(-1);

    expect(last).toBe(
      'The browser opened no tab to work in, so there is nothing to run the rest of the script against.',
    );
  });

  it('takes the first tab that is named by number, from whichever result names one', async () => {
    const unnamed = ok({ created: true });
    const named = ok({ tabIds: [
      'seven',
      7,
      8,
    ] });
    const opening = [...unnamed, ...named];
    const refusals = [refused('PERMISSION_REQUIRED', 'not allowed')];

    await runDemo(deps((tool) => {
      return tool === 'tabs_context_mcp' ? opening : refusals;
    }));

    expect(sent[1]?.args).toMatchObject({ tabId: 7 });
  });

  it('says the same when the opening step failed outright', async () => {
    const code = await runDemo(deps(() => {
      const results = [refused('EXTENSION_UNREACHABLE', 'gone')];
      return results;
    }));

    expect(code).toBe(1);
    const text = said.join('\n');
    expect(text).toContain('nothing to run the rest of the script against');
  });
});
