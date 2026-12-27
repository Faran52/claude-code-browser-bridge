// Most tools pass through; batch, tabless navigate and computer{wait} expand or resolve here.
import {
  fieldOf,
  isPart,
  type JsonObject,
  type JsonValue,
  messageOf,
  type Part,
  type Result,
} from '@lib/protocol';
import {
  isToolName,
  type ParsedTool,
  parseTool,
  type ToolArgs,
  type ToolName,
} from '@lib/tools';

import {
  createImageStore,
  gifFile,
  writeGif,
} from './images';
import { readFiles } from './uploads';

interface ImageBlock extends JsonObject {
  data: string;
  mimeType: string;
  type: 'image';
}

interface TextBlock extends JsonObject {
  text: string;
  type: 'text';
}

// Extends JsonObject for the index signature the MCP SDK's open result type needs.
export interface Content extends JsonObject {
  content: (ImageBlock
    | TextBlock)[];
  isError?: boolean;
}

export type Submit = (tool: string, args: JsonValue) => Promise<Result>;

interface UploadToolMatch {
  tool: 'file_upload' | 'upload_image';
}

type UploadCall = Extract<ParsedTool, UploadToolMatch>;

type Run = (tool: ToolName, args: JsonValue) => Promise<Result[]>;

type Images = ReturnType<typeof createImageStore>;

const MS_PER_SECOND = 1000;

const MAX_WAIT_SECONDS = 10;

const sleep = (ms: number): Promise<void> => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const refuse = (id: string, message: string): Result => {
  const result: Result = {
    error: {
      code: 'INVALID_ARGS',
      message,
    },
    id,
    ok: false,
  };
  return result;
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

  const outcome: Content = failed
    ? {
        content,
        isError: true,
      }
    : { content };
  return outcome;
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
    const items: Content['content'] = [{
      text: data,
      type: 'text',
    }];
    return items;
  }

  const output = outputOf(data);

  if (typeof output === 'string') {
    const items: Content['content'] = [{
      text: output,
      type: 'text',
    }];
    return items;
  }

  const result: Content['content'] = [{
    text: JSON.stringify(data, null, 2),
    type: 'text',
  }];
  return result;
};

const toBlock = (part: Part): Content['content'][number] => {
  const value: Content['content'][number] = part.kind === 'image'
    ? {
        data: part.base64,
        mimeType: part.mimeType,
        type: 'image',
      }
    : {
        text: part.text,
        type: 'text',
      };
  return value;
};

// A leader wires submit to its own queue; a follower posts to the leader's /call. The facade needs only the shape.
export const createFacade = (submit: Submit) => {
  const images = createImageStore();

  // One tool call, resolved into however many wire commands it turns out to need.
  const run: Run = async (tool, args) => {
    const parsed = parseTool(tool, args);

    if (!parsed.ok) {
      const items = [refuse(tool, parsed.issues)];
      return items;
    }

    return await dispatch(parsed.call, images, submit, run);
  };

  const result = {
    run,
    submit,
  };
  return result;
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
      const uploaded = await upload(call, images, submit);
      const results: Result[] = [uploaded];
      return results;
    }

    case 'gif_creator': {
      const recorded = await recordGif(call.args, submit);
      const results: Result[] = [recorded];
      return results;
    }

    default: {
      const submitted = await submit(call.tool, call.args);
      const results: Result[] = [submitted];
      return results;
    }
  }
};

// The frames and the encoder live in the extension; only the finished bytes land here.
const recordGif = async (args: ToolArgs<'gif_creator'>, submit: Submit): Promise<Result> => {
  const result = await submit('gif_creator', args);

  if (args.action !== 'export' || !result.ok) {
    return result;
  }

  if (args.coordinate === undefined || args.download === true) {
    return writeGif(result, args.filename);
  }

  const file = gifFile(result.data, args.filename);

  if (file === undefined) {
    return result;
  }

  return await submit('file_upload', {
    coordinate: args.coordinate,
    files: [file],
    tabId: args.tabId,
  });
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
    if (results
      .some((result) => {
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

  return tabIds
    .find((id): id is number => {
      return typeof id === 'number';
    });
};

const navigate = async (args: ToolArgs<'navigate'>, submit: Submit): Promise<Result[]> => {
  if (args.tabId !== undefined) {
    const submitted = await submit('navigate', args);
    const results: Result[] = [submitted];
    return results;
  }

  // Chrome resolves the tab here too, and appends the context so the caller holds the ids it needs next.
  const context = await submit('tabs_context_mcp', { createIfEmpty: true });

  if (!context.ok) {
    const results: Result[] = [context];
    return results;
  }

  const tabId = firstTabId(context.data);

  if (tabId === undefined) {
    const results: Result[] = [{
      error: {
        code: 'TAB_GONE',
        message: 'No tab available to navigate.',
      },
      id: 'navigate',
      ok: false,
    }];
    return results;
  }

  const nextSubmitted = await submit('navigate', {
    ...args,
    tabId,
  });
  const result: Result[] = [nextSubmitted, context];
  return result;
};

const computer = async (args: ToolArgs<'computer'>, images: Images, submit: Submit): Promise<Result[]> => {
  if (args.action === 'wait') {
    const duration = args.duration ?? 0;

    if (duration <= 0 || duration > MAX_WAIT_SECONDS) {
      const results: Result[] = [refuse('wait', 'Duration parameter is required and must be positive')];
      return results;
    }

    await sleep(Math.round(duration * MS_PER_SECOND));
    const outcome: Result[] = [{
      data: { output: `Waited for ${String(duration)} second${duration === 1 ? '' : 's'}` },
      id: 'wait',
      ok: true,
    }];
    return outcome;
  }

  const result = await submit('computer', args);

  if (result.ok && (args.action === 'screenshot' || args.action === 'zoom')) {
    const results: Result[] = [images.remember(result, args.save_to_disk === true)];
    return results;
  }

  const finalResults: Result[] = [result];
  return finalResults;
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
    const errorMessage = messageOf(error);
    return refuse(call.tool, errorMessage);
  }
};
