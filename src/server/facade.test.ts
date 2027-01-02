import {
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  createFacade,
  type Submit,
  toContent,
} from './facade';

import type {
  JsonValue,
  Part,
  Result,
} from '@lib/protocol';
import type { ToolName } from '@lib/tools';

interface Sent {
  args: JsonValue;
  tool: string;
}

let sent: Sent[];
let replies: Map<string, Result>;
let facade: ReturnType<typeof createFacade>;

const ok = (data: JsonValue): Result => {
  const result: Result = {
    data,
    id: 'x',
    ok: true,
  };
  return result;
};

const failed = (message = 'nope'): Result => {
  const result: Result = {
    error: {
      code: 'NOT_FOUND',
      message,
    },
    id: 'x',
    ok: false,
  };
  return result;
};

const facadeUnderTest = (): ReturnType<typeof createFacade> => {
  const submit: Submit = vi.fn((tool: string, args: JsonValue) => {
    sent.push({
      args,
      tool,
    });

    return Promise.resolve(replies.get(tool) ?? ok({ output: `${tool} done` }));
  });
  return createFacade(submit);
};

beforeEach(() => {
  sent = [];
  replies = new Map();
  facade = facadeUnderTest();
});

afterEach(() => {
  vi.useRealTimers();
});

const run = (tool: ToolName, args: JsonValue = {}): Promise<Result[]> => {
  return facade.run(tool, args);
};

const captureOnce = async (): Promise<void> => {
  const parts: Part[] = [
    {
      kind: 'text',
      text: 'Screenshot',
    },
    {
      base64: 'AAAA',
      kind: 'image',
      mimeType: 'image/png',
    },
  ];
  replies.set('computer', ok(parts));

  await run('computer', {
    action: 'screenshot',
    tabId: 1,
  });

  replies.delete('computer');
};

describe('toContent', () => {
  it('turns a string into one text block', () => {
    const content = toContent([ok('plain')]);

    expect(content).toEqual({
      content: [{
        text: 'plain',
        type: 'text',
      }],
    });
  });

  it('lifts Chrome\'s `output` field out rather than dumping the whole object', () => {
    const content = toContent([ok({ output: 'Clicked at (1, 2)' })]);

    expect(content)
      .toEqual({
        content: [{
          text: 'Clicked at (1, 2)',
          type: 'text',
        }],
      });
  });

  it('falls back to formatted JSON for anything else', () => {
    expect(toContent([ok({ tabIds: [1] })]).content[0]).toMatchObject({ type: 'text' });
    const json = JSON.stringify(toContent([ok({ tabIds: [1] })]));
    expect(json).toContain('tabIds');
  });

  it('emits an image as an image block, which is the whole point', () => {
    const parts: Part[] = [
      {
        kind: 'text',
        text: 'Screenshot 800x600',
      },
      {
        base64: 'AAAA',
        kind: 'image',
        mimeType: 'image/jpeg',
      },
    ];

    expect(toContent([ok(parts)]).content).toEqual([
      {
        text: 'Screenshot 800x600',
        type: 'text',
      },
      {
        data: 'AAAA',
        mimeType: 'image/jpeg',
        type: 'image',
      },
    ]);
  });

  it('marks a failure and names its code', () => {
    const content = toContent([failed('gone')]);

    expect(content.isError).toBe(true);

    expect(content.content[0]).toEqual({
      text: 'NOT_FOUND: gone',
      type: 'text',
    });
  });

  it('shows a list that is not all content as JSON, dropping nothing from it', () => {
    const list: JsonValue = [{
      kind: 'text',
      text: 'a caption',
    }, 5];
    const { content } = toContent([ok(list)]);

    expect(content).toEqual([{
      text: JSON.stringify(list, null, 2),
      type: 'text',
    }]);
  });

  it('keeps every result, in order, when several were produced', () => {
    expect(toContent([ok('first'), ok('second')]).content).toHaveLength(2);
  });
});

describe('pass-through', () => {
  it('refuses arguments the tool does not take, without troubling the browser', async () => {
    const [result] = await run('read_page', { tabId: 'first' });

    expect(result).toMatchObject({
      error: { code: 'INVALID_ARGS' },
      ok: false,
    });

    expect(sent).toHaveLength(0);
  });

  it('submits an ordinary tool unchanged', async () => {
    await run('read_page', {
      depth: 5,
      tabId: 1,
    });

    expect(sent).toEqual([{
      args: {
        depth: 5,
        tabId: 1,
      },
      tool: 'read_page',
    }]);
  });
});

describe('computer', () => {
  it('sleeps for a wait without troubling the browser', async () => {
    vi.useFakeTimers();
    const pending = run('computer', {
      action: 'wait',
      duration: 2,
      tabId: 1,
    });
    const finished = vi.fn();

    const watched = (async () => {
      await pending;
      finished();
    })();

    await vi.advanceTimersByTimeAsync(1999);
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await watched;

    const value = await pending;

    expect(value).toEqual([{
      data: { output: 'Waited for 2 seconds' },
      id: 'wait',
      ok: true,
    }]);

    expect(sent).toHaveLength(0);
  });

  it('waits as long as its description allows', async () => {
    vi.useFakeTimers();
    const pending = run('computer', {
      action: 'wait',
      duration: 10,
      tabId: 1,
    });
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toMatchObject([{ ok: true }]);
  });

  it('says "second" for one', async () => {
    vi.useFakeTimers();
    const pending = run('computer', {
      action: 'wait',
      duration: 1,
      tabId: 1,
    });
    await vi.advanceTimersByTimeAsync(1000);

    const value = await pending;
    const json = JSON.stringify(value);
    expect(json).toContain('Waited for 1 second"');
  });

  it('refuses a wait with no positive duration', async () => {
    const results = run('computer', {
      action: 'wait',
      tabId: 1,
    });

    await expect(results).resolves.toEqual([{
      error: {
        code: 'INVALID_ARGS',
        message: 'Duration parameter is required and must be positive',
      },
      id: 'wait',
      ok: false,
    }]);

    const computerRunResult = run('computer', {
      action: 'wait',
      duration: 99,
      tabId: 1,
    });
    await expect(computerRunResult).resolves.toMatchObject([{ ok: false }]);
  });

  it('files a screenshot so it can be referred to by id', async () => {
    const parts: Part[] = [
      {
        kind: 'text',
        text: 'Screenshot 800x600',
      },
      {
        base64: 'AAAA',
        kind: 'image',
        mimeType: 'image/jpeg',
      },
    ];
    replies.set('computer', ok(parts));

    const [result] = await run('computer', {
      action: 'screenshot',
      tabId: 1,
    });
    const json = JSON.stringify(result?.ok === true ? result.data : result);
    expect(json).toContain('ss_1');
  });

  it('says where a screenshot was saved only when asked to save it', async () => {
    const parts: Part[] = [
      {
        kind: 'text',
        text: 'Screenshot',
      },
      {
        base64: 'AAAA',
        kind: 'image',
        mimeType: 'image/png',
      },
    ];
    replies.set('computer', ok(parts));

    const kept = await run('computer', {
      action: 'screenshot',
      tabId: 1,
    });
    const keptText = JSON.stringify(kept);
    expect(keptText).not.toContain('Saved to');

    const saved = await run('computer', {
      action: 'screenshot',
      save_to_disk: true,
      tabId: 1,
    });
    const savedText = JSON.stringify(saved);
    expect(savedText).toContain('Saved to');
  });

  it('files nothing but a capture, whatever else comes back with a picture', async () => {
    const reply = ok([{
      base64: 'AAAA',
      kind: 'image',
      mimeType: 'image/png',
    }, {
      kind: 'text',
      text: 'Scrolled',
    }]);
    replies.set('computer', reply);

    const results = await run('computer', {
      action: 'left_click',
      coordinate: [1, 2],
      tabId: 1,
    });

    expect(results).toEqual([reply]);
  });

  it('leaves a click result alone', async () => {
    replies.set('computer', ok({ output: 'Clicked' }));
    const [result] = await run('computer', {
      action: 'left_click',
      coordinate: [1, 2],
      tabId: 1,
    });

    expect(result).toMatchObject({ data: { output: 'Clicked' } });
  });
});

describe('navigate', () => {
  it('submits directly when told which tab', async () => {
    await run('navigate', {
      tabId: 4,
      url: 'https://example.com',
    });

    expect(sent).toEqual([{
      args: {
        tabId: 4,
        url: 'https://example.com',
      },
      tool: 'navigate',
    }]);
  });

  it('finds a tab first when not told, and hands the context back too', async () => {
    replies.set('tabs_context_mcp', ok({
      created: true,
      tabIds: [7],
    }));

    const results = await run('navigate', { url: 'https://example.com' });

    expect(sent[0]).toEqual({
      args: { createIfEmpty: true },
      tool: 'tabs_context_mcp',
    });

    expect(sent[1]).toEqual({
      args: {
        tabId: 7,
        url: 'https://example.com',
      },
      tool: 'navigate',
    });

    expect(results).toHaveLength(2);
  });

  it('gives up when the context call failed', async () => {
    replies.set('tabs_context_mcp', failed());

    const results = run('navigate', { url: 'https://example.com' });
    await expect(results).resolves.toEqual([failed()]);
    expect(sent).toHaveLength(1);
  });

  it('reports when there is no tab to navigate', async () => {
    replies.set('tabs_context_mcp', ok({ tabIds: [] }));

    const [result] = await run('navigate', { url: 'https://example.com' });

    expect(result).toEqual({
      error: {
        code: 'TAB_GONE',
        message: 'No tab available to navigate.',
      },
      id: 'navigate',
      ok: false,
    });
  });

  it('takes the first real tab id in the context', async () => {
    replies.set('tabs_context_mcp', ok({ tabIds: ['odd', 7] }));
    await run('navigate', { url: 'https://example.com' });
    expect(sent[1]?.args).toMatchObject({ tabId: 7 });
  });
});

describe('browser_batch', () => {
  it('runs each action in order and keeps every result', async () => {
    const results = await run('browser_batch', {
      actions: [
        {
          input: {
            tabId: 1,
            url: 'https://example.com',
          },
          name: 'navigate',
        },
        {
          input: { tabId: 1 },
          name: 'read_page',
        },
      ],
    });

    const items = sent
      .map((entry) => {
        return entry.tool;
      });
    expect(items).toEqual(['navigate', 'read_page']);

    expect(results).toHaveLength(2);
  });

  it('stops at the first failure rather than acting on a page it misread', async () => {
    replies.set('navigate', failed());

    const results = await run('browser_batch', {
      actions: [
        {
          input: {
            tabId: 1,
            url: 'https://example.com',
          },
          name: 'navigate',
        },
        {
          input: { tabId: 1 },
          name: 'read_page',
        },
      ],
    });

    const items = sent
      .map((entry) => {
        return entry.tool;
      });
    expect(items).toEqual(['navigate']);

    expect(results).toHaveLength(1);
  });

  it('refuses a tool it does not know', async () => {
    const results = await run('browser_batch', {
      actions: [{
        input: {},
        name: 'teleport',
      }],
    });

    expect(results[0]).toMatchObject({
      error: { code: 'INVALID_ARGS' },
      ok: false,
    });

    expect(sent).toHaveLength(0);
  });

  it('refuses to nest', async () => {
    const results = await run('browser_batch', {
      actions: [{
        input: {},
        name: 'browser_batch',
      }],
    });

    expect(results).toEqual([{
      error: {
        code: 'INVALID_ARGS',
        message: '"browser_batch" cannot be used inside browser_batch.',
      },
      id: 'batch',
      ok: false,
    }]);
  });

  it('runs a tool that needs no tab without one', async () => {
    await run('browser_batch', {
      actions: [{
        input: {},
        name: 'tabs_context_mcp',
      }],
    });

    expect(sent).toHaveLength(1);
  });

  it('refuses a tabless navigate, which is what its own description promises inside a batch', async () => {
    replies.set('tabs_context_mcp', ok({ tabIds: [3] }));

    const results = await run('browser_batch', {
      actions: [{
        input: { url: 'https://example.com' },
        name: 'navigate',
      }],
    });

    expect(results[0]).toEqual({
      error: {
        code: 'INVALID_ARGS',
        message: 'navigate requires an explicit tabId inside browser_batch.',
      },
      id: 'batch',
      ok: false,
    });

    expect(sent).toHaveLength(0);
  });
});

describe('uploads', () => {
  let root: string;

  beforeEach(() => {
    const tempRoot = tmpdir();
    root = mkdtempSync(join(tempRoot, 'facade-'));
    vi.spyOn(process, 'cwd').mockReturnValue(root);
  });

  afterEach(() => {
    vi.restoreAllMocks();

    rmSync(root, {
      force: true,
      recursive: true,
    });
  });

  it('reads the file and sends bytes, not a path', async () => {
    writeFileSync(join(root, 'note.txt'), 'hello');

    await run('file_upload', {
      paths: [join(root, 'note.txt')],
      ref: 'ref_1',
      tabId: 1,
    });

    expect(sent[0]?.tool).toBe('file_upload');

    expect(sent[0]?.args).toMatchObject({
      files: [{
        base64: Buffer.from('hello').toString('base64'),
        name: 'note.txt',
      }],
      ref: 'ref_1',
    });
  });

  it('reports a refused path as bad arguments rather than throwing', async () => {
    const results = await run('file_upload', {
      paths: ['/etc/shadow'],
      ref: 'ref_1',
      tabId: 1,
    });

    expect(results[0]).toMatchObject({
      error: { code: 'INVALID_ARGS' },
      ok: false,
    });

    expect(sent).toHaveLength(0);
  });

  it('turns an imageId back into bytes and folds it into a file upload', async () => {
    await captureOnce();

    await run('upload_image', {
      imageId: 'ss_1',
      ref: 'ref_2',
      tabId: 1,
    });

    expect(sent[1]).toMatchObject({
      args: {
        files: [{
          base64: 'AAAA',
          name: 'image.png',
        }],
        ref: 'ref_2',
      },
      tool: 'file_upload',
    });
  });

  it('carries a drop coordinate through', async () => {
    await captureOnce();

    await run('upload_image', {
      coordinate: [10, 20],
      imageId: 'ss_1',
      tabId: 1,
    });

    expect(sent[1]?.args).toMatchObject({ coordinate: [10, 20] });
  });

  it('reports an unknown imageId', async () => {
    const results = await run('upload_image', {
      imageId: 'ss_99',
      ref: 'ref_1',
      tabId: 1,
    });

    expect(results[0]).toMatchObject({
      error: { code: 'INVALID_ARGS' },
      ok: false,
    });
  });
});

describe('gif_creator', () => {
  it('forwards recording control untouched', async () => {
    await run('gif_creator', {
      action: 'start_recording',
      tabId: 1,
    });

    expect(sent).toEqual([{
      args: {
        action: 'start_recording',
        tabId: 1,
      },
      tool: 'gif_creator',
    }]);
  });

  it('drops the export on the page when given a point', async () => {
    const base64 = Buffer.from('GIF89a').toString('base64');

    replies.set('gif_creator', ok({
      base64,
      frames: 2,
    }));

    await run('gif_creator', {
      action: 'export',
      coordinate: [5, 6],
      filename: 'demo',
      tabId: 1,
    });

    expect(sent[1]).toEqual({
      args: {
        coordinate: [5, 6],
        files: [{
          base64,
          mimeType: 'image/gif',
          name: 'demo.gif',
        }],
        tabId: 1,
      },
      tool: 'file_upload',
    });
  });

  it('saves the export instead of dropping it when asked for a download', async () => {
    replies.set('gif_creator', ok({
      base64: Buffer.from('GIF89a').toString('base64'),
      frames: 2,
    }));

    const results = await run('gif_creator', {
      action: 'export',
      coordinate: [5, 6],
      download: true,
      filename: 'both.gif',
      tabId: 1,
    });

    const json = JSON.stringify(results);
    expect(json).toContain('Exported 2 frames');
    expect(sent).toHaveLength(1);
  });

  it('saves nothing until the recording is exported', async () => {
    const reply = ok({ base64: 'AAAA' });
    replies.set('gif_creator', reply);

    const results = await run('gif_creator', {
      action: 'stop_recording',
      tabId: 1,
    });

    expect(results).toEqual([reply]);
  });

  it('drops nothing when the export came back without a picture', async () => {
    replies.set('gif_creator', ok({ output: 'odd' }));

    await run('gif_creator', {
      action: 'export',
      coordinate: [5, 6],
      tabId: 1,
    });

    expect(sent).toHaveLength(1);
  });

  it('passes a failed export back', async () => {
    replies.set('gif_creator', failed());

    const [result] = await run('gif_creator', {
      action: 'export',
      tabId: 1,
    });

    expect(result?.ok).toBe(false);
  });

  it('writes the bytes to disk on export', async () => {
    replies.set('gif_creator', ok({
      base64: Buffer.from('GIF89a').toString('base64'),
      frames: 2,
    }));

    const [result] = await run('gif_creator', {
      action: 'export',
      filename: 'run.gif',
      tabId: 1,
    });

    const json = JSON.stringify(result?.ok === true ? result.data : result);
    expect(json).toContain('run.gif');
  });
});

describe('results with nothing in them', () => {
  it('formats a null payload without falling over', () => {
    expect(toContent([ok(null)]).content).toEqual([{
      text: 'null',
      type: 'text',
    }]);
  });

  it('reports no tab when the context came back without a list', async () => {
    replies.set('tabs_context_mcp', ok({}));

    const [result] = await run('navigate', { url: 'https://example.com' });

    expect(result).toMatchObject({
      error: { code: 'TAB_GONE' },
      ok: false,
    });
  });

  it('says the same when the context comes back as something other than a tab list', async () => {
    replies.set('tabs_context_mcp', ok('no tabs here'));

    const [result] = await run('navigate', { url: 'https://example.com' });

    expect(result).toMatchObject({
      error: { code: 'TAB_GONE' },
      ok: false,
    });
  });
});

describe('zoom', () => {
  it('is filed like any other capture, so save_to_disk and upload_image can reach it', async () => {
    const parts: Part[] = [
      {
        kind: 'text',
        text: 'Screenshot 400x300',
      },
      {
        base64: 'ZZZZ',
        kind: 'image',
        mimeType: 'image/jpeg',
      },
    ];
    replies.set('computer', ok(parts));

    const [result] = await run('computer', {
      action: 'zoom',
      region: [
        0,
        0,
        10,
        10,
      ],
      tabId: 1,
    });

    const json = JSON.stringify(result?.ok === true ? result.data : result);
    expect(json).toContain('ss_1');
  });
});
