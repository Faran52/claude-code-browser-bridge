// Most tools pass through; batch, tabless navigate and computer{wait} expand or resolve here.
import {
  fieldOf,
  isPart,
  messageOf,
} from '@lib/protocol';
import { isToolName, parseTool } from '@lib/tools';

import { createImageStore, writeGif } from './images';
import { readFiles } from './uploads';

import type {
  JsonObject,
  JsonValue,
  Part,
  Result,
} from '@lib/protocol';
import type {
  ParsedTool,
  ToolArgs,
  ToolName,
} from '@lib/tools';

// `extends JsonObject` for the index signature the MCP SDK's open result type needs: without one the handler's
// return is rejected as too narrow, and the shape it wants is exactly a JSON object.
export interface Content extends JsonObject {
  content: ({
    data: string;
    mimeType: string;
    type: 'image';
  }
  | { text: string;
    type: 'text'; })[];
  isError?: boolean;
}

export type Submit = (tool: string, args: JsonValue) => Promise<Result>;

type UploadCall = Extract<ParsedTool, { tool: 'file_upload' | 'upload_image' }>;

type Run = (tool: ToolName, args: JsonValue) => Promise<Result[]>;

type Images = ReturnType<typeof createImageStore>;

const MAX_WAIT_SECONDS = 10;

const sleep = (ms: number): Promise<void> => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const refuse = (id: string, message: string): Result => {
  return {
    error: {
      code: 'INVALID_ARGS',
      message,
    },
    id,
    ok: false,
  };
};

// Everything a tool returned, flattened into MCP content blocks.
export const toContent = (results: Result[]): Content => {
  const content: Content['content'] = [];
  let failed = false;

  for (const result of results) {
    if (!result.ok) {
      content.push({
        text: `${result.error.code}: ${result.error.message}`,
        type: 'text',
      });
      failed = true;
      continue;
    }
    content.push(...parts(result.data));
  }

  return failed
    ? {
        content,
        isError: true,
      }
    : { content };
};

// `output` is Chrome's own field for the one-line summary a tool reports back.
const outputOf = (data: JsonValue): JsonValue | undefined => {
  return fieldOf(data, 'output');
};

const parts = (data: JsonValue): Content['content'] => {
  if (Array.isArray(data) && data.every(isPart)) {
    return data.map(toBlock);
  }
  if (typeof data === 'string') {
    return [{
      text: data,
      type: 'text',
    }];
  }
  const output = outputOf(data);
  if (typeof output === 'string') {
    return [{
      text: output,
      type: 'text',
    }];
  }
  return [{
    text: JSON.stringify(data, null, 2),
    type: 'text',
  }];
};

const toBlock = (part: Part): Content['content'][number] => {
  return part.kind === 'image'
    ? {
        data: part.base64,
        mimeType: part.mimeType,
        type: 'image',
      }
    : {
        text: part.text,
        type: 'text',
      };
};

// A leader wires submit to its own queue; a follower posts to the leader's /call. The facade needs only the shape.
export const createFacade = (submit: Submit) => {
  const images = createImageStore();

  // One tool call, resolved into however many wire commands it turns out to need.
  const run: Run = async (tool, args) => {
    const parsed = parseTool(tool, args);
    if (!parsed.ok) {
      return [refuse(tool, parsed.issues)];
    }
    return await dispatch(parsed.call, images, submit, run);
  };

  return {
    run,
    submit,
  };
};

const dispatch = async (call: ParsedTool, images: Images, submit: Submit, run: Run): Promise<Result[]> => {
  switch (call.tool) {
    case 'browser_batch': {
      return await batch(call.args, run);
    }
    case 'navigate': {
      return await navigate(call.args, submit);
    }
    case 'computer': {
      return await computer(call.args, images, submit);
    }
    case 'file_upload':
    case 'upload_image': {
      return [await upload(call, images, submit)];
    }
    case 'gif_creator': {
      // The frames and the encoder live in the extension; only the finished bytes land here.
      const result = await submit('gif_creator', call.args);
      return [call.args.action === 'export' ? writeGif(result, call.args.filename) : result];
    }
    default: {
      return [await submit(call.tool, call.args)];
    }
  }
};

const batch = async (args: ToolArgs<'browser_batch'>, run: Run): Promise<Result[]> => {
  const collected: Result[] = [];

  for (const action of args.actions) {
    if (!isToolName(action.name) || action.name === 'browser_batch') {
      collected.push(refuse('batch', `"${action.name}" cannot be used inside browser_batch.`));
      return collected;
    }

    // The tool description promises this. Resolving a tab here would append a tab list mid-batch.
    if (action.name === 'navigate' && action.input.tabId === undefined) {
      collected.push(refuse('batch', 'navigate requires an explicit tabId inside browser_batch.'));
      return collected;
    }

    const results = await run(action.name, action.input);
    collected.push(...results);
    // Stops on the first error, so a batch never carries on acting against a page it misread.
    if (results.some((result) => {
      return !result.ok;
    })) {
      return collected;
    }
  }

  return collected;
};

const firstTabId = (data: JsonValue): number | undefined => {
  const tabIds = fieldOf(data, 'tabIds');

  if (!Array.isArray(tabIds)) {
    return undefined;
  }
  return tabIds.find((id): id is number => {
    return typeof id === 'number';
  });
};

const navigate = async (args: ToolArgs<'navigate'>, submit: Submit): Promise<Result[]> => {
  if (args.tabId !== undefined) {
    return [await submit('navigate', args)];
  }

  // Chrome resolves the tab here too, and appends the context so the caller holds the ids it needs next.
  const context = await submit('tabs_context_mcp', { createIfEmpty: true });
  if (!context.ok) {
    return [context];
  }

  const tabId = firstTabId(context.data);
  if (tabId === undefined) {
    return [{
      error: {
        code: 'TAB_GONE',
        message: 'No tab available to navigate.',
      },
      id: 'navigate',
      ok: false,
    }];
  }

  return [await submit('navigate', {
    ...args,
    tabId,
  }), context];
};

const computer = async (args: ToolArgs<'computer'>, images: Images, submit: Submit): Promise<Result[]> => {
  if (args.action === 'wait') {
    const duration = args.duration ?? 0;
    if (duration <= 0 || duration > MAX_WAIT_SECONDS) {
      return [refuse('wait', 'Duration parameter is required and must be positive')];
    }
    await sleep(Math.round(duration * 1000));
    return [{
      data: { output: `Waited for ${String(duration)} second${duration === 1 ? '' : 's'}` },
      id: 'wait',
      ok: true,
    }];
  }

  const result = await submit('computer', args);

  if (result.ok && (args.action === 'screenshot' || args.action === 'zoom')) {
    return [images.remember(result, args.save_to_disk === true)];
  }
  return [result];
};

const upload = async (call: UploadCall, images: Images, submit: Submit): Promise<Result> => {
  try {
    const files = call.tool === 'file_upload'
      ? readFiles(call.args.paths)
      : [images.resolve(call.args.imageId, call.args.filename)];

    return await submit('file_upload', {
      coordinate: 'coordinate' in call.args ? call.args.coordinate : undefined,
      files,
      ref: call.args.ref,
      tabId: call.args.tabId,
    });
  }
  catch (error) {
    return refuse(call.tool, messageOf(error));
  }
};
