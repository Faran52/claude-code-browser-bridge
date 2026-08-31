import { readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { fieldOf } from '@lib/protocol';

import { createImageStore, writeGif } from './images';

import type {
  JsonValue,
  Part,
  Result,
} from '@lib/protocol';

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
  return {
    data: parts,
    id: 'c1',
    ok: true,
  };
};

const screenshotDir = join(homedir(), '.claude-firefox', 'screenshots');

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
    expect(JSON.stringify(result)).toContain('Screenshot id: ss_1');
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

  it('numbers each capture in turn', () => {
    remember(shot(), false);
    const second = remember(shot(), false);

    expect(JSON.stringify(second.ok ? second.data : second)).toContain('ss_2');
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
    expect(remember(failure, false)).toBe(failure);
  });

  it('passes a result carrying no image straight through', () => {
    const plain: Result = {
      data: { output: 'Clicked' },
      id: 'c1',
      ok: true,
    };
    expect(remember(plain, false)).toBe(plain);
  });

  it('writes the file and reports its path when asked', () => {
    const result = remember(shot(), true);
    const text = JSON.stringify(result.ok ? result.data : result);
    const path = /Saved to (\S+\.jpg)/.exec(text)?.[1] ?? '';

    expect(path).toMatch(/ss_1\.jpg$/);
    expect(readFileSync(path).toString()).toBe('a tiny picture');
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

    expect(JSON.stringify(result.ok ? result.data : result)).toContain('.png');
  });
});

describe('resolve', () => {
  it('finds a capture by the id it was given', () => {
    remember(shot(), false);

    expect(resolve('ss_1', undefined)).toEqual({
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
    return {
      data: {
        base64: Buffer.from('GIF89a').toString('base64'),
        frames,
      },
      id: 'g1',
      ok: true,
    };
  };

  it('writes the bytes and reports the path rather than downloading', () => {
    const result = writeGif(encoded(), 'demo.gif');
    const path = pathOf(result);

    expect(path).toContain('demo.gif');
    expect(readFileSync(path).toString()).toBe('GIF89a');
  });

  it('says how many frames it wrote', () => {
    const result = writeGif(encoded(7), 'x.gif');
    expect(JSON.stringify(result)).toContain('7 frames');
  });

  it('adds the extension when the name lacks one', () => {
    const result = writeGif(encoded(), 'no-extension');
    expect(pathOf(result)).toMatch(/no-extension\.gif$/);
  });

  it('invents a name when given none', () => {
    const result = writeGif(encoded(), undefined);
    expect(pathOf(result)).toMatch(/recording-\d+\.gif$/);
  });

  it('keeps a name carrying a path inside the screenshots directory', () => {
    const result = writeGif(encoded(), '../../../escaped.gif');

    expect(pathOf(result)).toBe(join(screenshotDir, 'escaped.gif'));
    expect(readFileSync(join(screenshotDir, 'escaped.gif')).toString()).toBe('GIF89a');
  });

  it('reports zero frames rather than stringifying something odd', () => {
    const result = writeGif(encoded({ nested: true }), 'x.gif');
    expect(JSON.stringify(result)).toContain('0 frames');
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
    expect(writeGif(failure, undefined)).toBe(failure);
  });

  it('passes a result with no bytes through', () => {
    const plain: Result = {
      data: { output: 'Recording started' },
      id: 'g1',
      ok: true,
    };
    expect(writeGif(plain, undefined)).toBe(plain);
  });
});

describe('a gif result with nothing in it', () => {
  it('passes a null payload through', () => {
    const empty: Result = {
      data: null,
      id: 'g1',
      ok: true,
    };
    expect(writeGif(empty, undefined)).toBe(empty);
  });
});
