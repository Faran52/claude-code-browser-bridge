// Screenshots the model has seen, so upload_image and save_to_disk can find one. The event page would forget.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { fieldOf, isPart } from '@lib/protocol';

import { stateDir } from './credential';

import type {
  JsonValue,
  Part,
  Result,
  UploadFile,
} from '@lib/protocol';

interface Stored {
  base64: string;
  id: string;
  mimeType: string;
}

// Small on purpose: a model refers back to the last shot or two, never to the twentieth.
const CAPACITY = 10;

const partsOf = (data: JsonValue): Part[] => {
  return Array.isArray(data) ? data.filter(isPart) : [];
};

const imageOf = (parts: Part[]): Part & { kind: 'image' } | undefined => {
  return parts.find((part): part is Part & { kind: 'image' } => {
    return part.kind === 'image';
  });
};

const extensionFor = (mimeType: string): string => {
  return mimeType === 'image/png' ? 'png' : 'jpg';
};

const outputDir = (): string => {
  const dir = join(stateDir(), 'screenshots');
  mkdirSync(dir, {
    recursive: true,
    mode: 0o700,
  });
  return dir;
};

// One store per server: module-level state would leak between the tests that exercise it.
export const createImageStore = () => {
  const kept: Stored[] = [];
  let counter = 0;

  // Files a capture and names its id, and its path when asked, in the text beside the image.
  const remember = (result: Result, saveToDisk: boolean): Result => {
    if (!result.ok) {
      return result;
    }
    const found = partsOf(result.data);
    const image = imageOf(found);
    if (image === undefined) {
      return result;
    }

    counter += 1;
    const id = `ss_${String(counter)}`;
    kept.push({
      base64: image.base64,
      id,
      mimeType: image.mimeType,
    });
    while (kept.length > CAPACITY) {
      kept.shift();
    }

    const notes = [`Screenshot id: ${id}`];
    if (saveToDisk) {
      const path = join(outputDir(), `${id}.${extensionFor(image.mimeType)}`);
      writeFileSync(path, Buffer.from(image.base64, 'base64'), { mode: 0o600 });
      notes.push(`Saved to ${path}`);
    }

    const annotated = found.map((part) => {
      return part.kind === 'text'
        ? {
            kind: 'text' as const,
            text: `${part.text}. ${notes.join('. ')}`,
          }
        : part;
    });
    return {
      ...result,
      data: annotated,
    };
  };

  const resolve = (imageId: string, filename: string | undefined): UploadFile => {
    const found = kept.find((entry) => {
      return entry.id === imageId;
    });
    if (found === undefined) {
      throw new Error(
        `No stored image with id "${imageId}". Take a screenshot first, or check the id it reported.`,
      );
    }
    return {
      base64: found.base64,
      mimeType: found.mimeType,
      // basename for the same reason writeGif uses it: the model names this, and it reaches a page as a File.
      name: basename(filename ?? `image.${extensionFor(found.mimeType)}`),
    };
  };

  return {
    remember,
    resolve,
  };
};

// A path the model can read beats the download tray, and avoids the downloads permission.
export const writeGif = (result: Result, filename: string | undefined): Result => {
  if (!result.ok) {
    return result;
  }
  const encoded = fieldOf(result.data, 'base64');
  if (typeof encoded !== 'string') {
    return result;
  }

  const frames = fieldOf(result.data, 'frames');
  const count = typeof frames === 'number' ? frames : 0;
  // basename, because the model names the file: a path here would write anywhere it liked.
  const name = basename(filename ?? `recording-${String(Date.now())}.gif`);
  const path = join(outputDir(), name.endsWith('.gif') ? name : `${name}.gif`);
  writeFileSync(path, Buffer.from(encoded, 'base64'), { mode: 0o600 });

  return {
    ...result,
    data: {
      frames: count,
      output: `Exported ${String(count)} frames to ${path}`,
      path,
    },
  };
};
