import {
  existsSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import {
  fieldOf,
  type JsonValue,
  type Part,
  type Result,
} from '@lib/protocol';

import { createImageStore, writeGif } from './images';

const PNG = Buffer.from('a tiny picture').toString('base64');

const shot = (base64 = PNG): Result => {
  const parts: Part[] = [
    {
      kind: 'text',
      text: 'Screenshot 800x600',
    },
    {
      base64,
      kind: 'image',
      mimeType: 'image/jpeg',
    },
  ];
  const result: Result = {
    data: parts,
    id: 'c1',
    ok: true,
  };
  return result;
};

const screenshotDir = join(homedir(), '.claude-code-browser-bridge', 'screenshots');

let remember: ReturnType<typeof createImageStore>['remember'];
let resolve: ReturnType<typeof createImageStore>['resolve'];

beforeEach(() => {
  ({ remember, resolve } = createImageStore());

  rmSync(screenshotDir, {
    force: true,
    recursive: true,
  });
});

describe('remember', () => {
  it('names the id alongside the image so it can be referred to later', () => {
    const result = remember(shot(), false);

    expect(result).toMatchObject({ data: [{ kind: 'text' }, { kind: 'image' }] });
    const json = JSON.stringify(result);
    expect(json).toContain('Screenshot id: ss_1');
  });

  it('leaves the image part untouched', () => {
    const result = remember(shot(), false);

    expect(result).toMatchObject({
      data: [{ kind: 'text' }, {
        base64: PNG,
        kind: 'image',
        mimeType: 'image/jpeg',
      }],
    });
  });

  it('hands back only content the model can be shown', () => {
    const result = remember({
      data: [5, {
        base64: PNG,
        kind: 'image',
        mimeType: 'image/jpeg',
      }],
      id: 'c1',
      ok: true,
    }, false);

    expect(result.data).toHaveLength(1);
  });

  it('numbers each capture in turn', () => {
    remember(shot(), false);
    const second = remember(shot(), false);

    const json = JSON.stringify(second.ok ? second.data : second);
    expect(json).toContain('ss_2');
  });

  it('passes a failed result straight through', () => {
    const failure: Result = {
      error: {
        code: 'TIMEOUT',
        message: 'too slow',
      },
      id: 'c1',
      ok: false,
    };
    const rememberResult = remember(failure, false);
    expect(rememberResult).toBe(failure);
  });

  it('passes a result carrying no image straight through', () => {
    const plain: Result = {
      data: { output: 'Clicked' },
      id: 'c1',
      ok: true,
    };
    const rememberResult = remember(plain, false);
    expect(rememberResult).toBe(plain);
  });

  it('passes a result of text alone straight through', () => {
    const plain: Result = {
      data: [{
        kind: 'text',
        text: 'No picture',
      }],
      id: 'c1',
      ok: true,
    };
    const rememberResult = remember(plain, false);
    expect(rememberResult).toBe(plain);
  });

  it('writes the file and reports its path when asked', () => {
    const result = remember(shot(), true);
    const text = JSON.stringify(result.ok ? result.data : result);
    const path = /Saved to (\S+\.jpg)/.exec(text)?.[1] ?? '';

    expect(path).toMatch(/ss_1-[\da-f]{8}\.jpg$/);
    const nextText = readFileSync(path).toString();
    expect(nextText).toBe('a tiny picture');
  });

  it('writes a png with a png extension', () => {
    const parts: Part[] = [
      {
        kind: 'text',
        text: 'Screenshot',
      },
      {
        base64: PNG,
        kind: 'image',
        mimeType: 'image/png',
      },
    ];
    const result = remember({
      data: parts,
      id: 'c1',
      ok: true,
    }, true);

    const json = JSON.stringify(result.ok ? result.data : result);
    expect(json).toContain('.png');
  });
});

describe('a saved file', () => {
  const PRIVATE = 0o600;

  const modeOf = (path: string): number => {
    return statSync(path).mode & 0o777;
  };

  it('is readable by its owner alone', () => {
    const result = remember(shot(), true);
    const text = JSON.stringify(result);
    const path = /Saved to (\S+\.jpg)/.exec(text)?.[1] ?? '';
    const shotMode = modeOf(path);
    expect(shotMode).toBe(PRIVATE);

    writeGif({
      data: { base64: PNG },
      id: 'g1',
      ok: true,
    }, 'mode.gif');

    const gifPath = join(screenshotDir, 'mode.gif');
    const gifMode = modeOf(gifPath);
    expect(gifMode).toBe(PRIVATE);
  });

  it('is named after the picture, its id first', () => {
    const result = remember(shot(), true);
    const [caption] = result.ok && Array.isArray(result.data) ? result.data : [];
    const text = fieldOf(caption ?? null, 'text');
    expect(text).toMatch(/^Screenshot 800x600\. Screenshot id: ss_1\. Saved to \S+\.jpg$/);
  });

  it('is not written unless asked for', () => {
    const result = remember(shot(), false);
    const json = JSON.stringify(result);
    expect(json).not.toContain('Saved to');
    const isWritten = existsSync(screenshotDir);
    expect(isWritten).toBe(false);
  });
});

describe('resolve', () => {
  it('finds a capture by the id it was given', () => {
    remember(shot(), false);

    const resolved = resolve('ss_1', undefined);

    expect(resolved).toEqual({
      base64: PNG,
      mimeType: 'image/jpeg',
      name: 'image.jpg',
    });
  });

  it('honours a filename', () => {
    remember(shot(), false);
    expect(resolve('ss_1', 'evidence.png').name).toBe('evidence.png');
  });

  it('strips a path off a name, which the model chooses and a page receives', () => {
    remember(shot(), false);

    expect(resolve('ss_1', '../../../evil.png').name).toBe('evil.png');
  });

  it('explains what to do when the id is unknown', () => {
    expect(() => {
      return resolve('ss_404', undefined);
    }).toThrow('Take a screenshot first');
  });

  it('keeps the last ten captures', () => {
    for (let i = 0; i < 10; i += 1) {
      remember(shot(), false);
    }

    expect(resolve('ss_1', undefined).base64).toBe(PNG);
    remember(shot(), false);
    expect(resolve('ss_2', undefined).base64).toBe(PNG);

    expect(() => {
      return resolve('ss_1', undefined);
    }).toThrow('No stored image');
  });

  it('forgets the oldest once past its capacity', () => {
    for (let i = 0; i < 12; i += 1) {
      remember(shot(), false);
    }

    expect(() => {
      return resolve('ss_1', undefined);
    }).toThrow('No stored image');

    expect(resolve('ss_12', undefined).base64).toBe(PNG);
  });
});

const pathOf = (result: Result): string => {
  const path = result.ok ? fieldOf(result.data, 'path') : undefined;

  if (typeof path !== 'string') {
    throw new Error('the result carried no path');
  }

  return path;
};

describe('writeGif', () => {
  const encoded = (frames: JsonValue = 3): Result => {
    const result: Result = {
      data: {
        base64: Buffer.from('GIF89a').toString('base64'),
        frames,
      },
      id: 'g1',
      ok: true,
    };
    return result;
  };

  it('writes the bytes and reports the path rather than downloading', () => {
    const result = writeGif(encoded(), 'demo.gif');
    const path = pathOf(result);

    expect(path).toContain('demo.gif');
    const text = readFileSync(path).toString();
    expect(text).toBe('GIF89a');
  });

  it('says how many frames it wrote', () => {
    const result = writeGif(encoded(7), 'x.gif');
    const json = JSON.stringify(result);
    expect(json).toContain('7 frames');
  });

  it('adds the extension when the name lacks one', () => {
    const result = writeGif(encoded(), 'no-extension');
    const resultPath = pathOf(result);
    expect(resultPath).toMatch(/no-extension\.gif$/);
  });

  it('invents a name when given none', () => {
    const result = writeGif(encoded(), undefined);
    const resultPath = pathOf(result);
    expect(resultPath).toMatch(/recording-\d+\.gif$/);
  });

  it('keeps a name carrying a path inside the screenshots directory', () => {
    const result = writeGif(encoded(), '../../../escaped.gif');

    const resultPath = pathOf(result);
    expect(resultPath).toBe(join(screenshotDir, 'escaped.gif'));
    const screenshotDirText = join(screenshotDir, 'escaped.gif');
    const text = readFileSync(screenshotDirText).toString();
    expect(text).toBe('GIF89a');
  });

  it('reports zero frames rather than stringifying something odd', () => {
    const result = writeGif(encoded({ nested: true }), 'x.gif');
    const json = JSON.stringify(result);
    expect(json).toContain('0 frames');
  });

  it('passes a failed result through', () => {
    const failure: Result = {
      error: {
        code: 'NOT_FOUND',
        message: 'nothing recorded',
      },
      id: 'g1',
      ok: false,
    };
    const written = writeGif(failure, undefined);
    expect(written).toBe(failure);
  });

  it('passes a result with no bytes through', () => {
    const plain: Result = {
      data: { output: 'Recording started' },
      id: 'g1',
      ok: true,
    };
    const written = writeGif(plain, undefined);
    expect(written).toBe(plain);
  });
});

describe('a gif result with nothing in it', () => {
  it('passes a null payload through', () => {
    const empty: Result = {
      data: null,
      id: 'g1',
      ok: true,
    };
    const written = writeGif(empty, undefined);
    expect(written).toBe(empty);
  });
});
