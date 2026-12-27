import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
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
} from 'vitest';

import { readFiles } from './uploads';

let root: string;
let outside: string;
let cwd: string;

beforeEach(() => {
  const tempRoot = tmpdir();
  root = mkdtempSync(join(tempRoot, 'uploads-root-'));
  const nextTempRoot = tmpdir();
  outside = mkdtempSync(join(nextTempRoot, 'uploads-outside-'));
  cwd = process.cwd();
  process.chdir(root);
  delete process.env.BROWSER_BRIDGE_UPLOAD_ROOT;
});

afterEach(() => {
  process.chdir(cwd);

  rmSync(root, {
    force: true,
    recursive: true,
  });

  rmSync(outside, {
    force: true,
    recursive: true,
  });
});

const write = (dir: string, name: string, body = 'hello'): string => {
  const path = join(dir, name);
  writeFileSync(path, body);
  return path;
};

describe('readFiles', () => {
  it('reads a file under the working directory', () => {
    const path = write(root, 'note.txt');

    const files = readFiles([path]);

    expect(files).toEqual([{
      base64: Buffer.from('hello').toString('base64'),
      mimeType: 'text/plain',
      name: 'note.txt',
    }]);
  });

  it('reads several files in the order given', () => {
    const first = write(root, 'a.txt', 'one');
    const second = write(root, 'b.png', 'two');

    const items = readFiles([first, second])
      .map((file) => {
        return file.name;
      });
    expect(items).toEqual(['a.txt', 'b.png']);
  });

  it('names the type by extension, falling back to octet-stream', () => {
    expect(readFiles([write(root, 'a.png')])[0]?.mimeType).toBe('image/png');
    expect(readFiles([write(root, 'a.pdf')])[0]?.mimeType).toBe('application/pdf');
    expect(readFiles([write(root, 'a.weird')])[0]?.mimeType).toBe('application/octet-stream');
  });

  it('reads a file under a directory the user opened up explicitly', () => {
    process.env.BROWSER_BRIDGE_UPLOAD_ROOT = outside;
    const path = write(outside, 'shared.txt');

    expect(readFiles([path])[0]?.name).toBe('shared.txt');
  });

  it('refuses a path outside every allowed directory', () => {
    const path = write(outside, 'secret.txt');

    expect(() => {
      return readFiles([path]);
    }).toThrow('resolves outside the allowed directories');
  });

  it('refuses a symlink that points out of the allowed tree', () => {
    const target = write(outside, 'id_rsa', 'PRIVATE KEY');
    const link = join(root, 'innocent.txt');
    symlinkSync(target, link);

    expect(() => {
      return readFiles([link]);
    }).toThrow('resolves outside the allowed directories');
  });

  it('allows a symlink that stays inside the allowed tree', () => {
    const target = write(root, 'real.txt', 'inside');
    const link = join(root, 'link.txt');
    symlinkSync(target, link);

    expect(readFiles([link])[0]?.name).toBe('real.txt');
  });

  it('refuses a path that does not exist', () => {
    expect(() => {
      return readFiles([join(root, 'nothing.txt')]);
    }).toThrow('No such file');
  });

  it('refuses a directory', () => {
    mkdirSync(join(root, 'folder'));

    expect(() => {
      return readFiles([join(root, 'folder')]);
    }).toThrow('Not a file');
  });

  it('refuses a set of files that together exceed the cap', () => {
    const big = write(root, 'big.bin', 'x'.repeat(6 * 1024 * 1024));
    const other = write(root, 'other.bin', 'x'.repeat(6 * 1024 * 1024));

    expect(() => {
      return readFiles([big, other]);
    }).toThrow('less than 10 MB');
  });

  it('names the allowed directories in its refusal, so the fix is obvious', () => {
    const path = write(outside, 'secret.txt');

    expect(() => {
      return readFiles([path]);
    }).toThrow('BROWSER_BRIDGE_UPLOAD_ROOT');
  });

  it('ignores an upload root that does not exist rather than failing every upload', () => {
    process.env.BROWSER_BRIDGE_UPLOAD_ROOT = join(outside, 'not-there');
    const path = write(root, 'note.txt');

    expect(readFiles([path])[0]?.name).toBe('note.txt');
  });

  it('ignores an empty upload root setting', () => {
    process.env.BROWSER_BRIDGE_UPLOAD_ROOT = '';
    expect(readFiles([write(root, 'note.txt')])[0]?.name).toBe('note.txt');
  });
});

describe('an allowed root that is the filesystem root', () => {
  it('is matched without doubling its separator', () => {
    process.env.BROWSER_BRIDGE_UPLOAD_ROOT = '/';
    const path = write(outside, 'note.txt');

    expect(readFiles([path])[0]?.name).toBe('note.txt');
  });
});
