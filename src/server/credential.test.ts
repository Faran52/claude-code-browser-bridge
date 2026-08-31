import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  afterEach,
  describe,
  expect,
  it,
} from 'vitest';

import { Credential, stateDir } from './credential';

const dirs: string[] = [];

const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-firefox-'));
  dirs.push(dir);
  return dir;
};

const tokenIn = (dir: string): string => {
  return readFileSync(join(dir, 'token'), 'utf8').trim();
};

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, {
      force: true,
      recursive: true,
    });
  }
});

describe('Credential', () => {
  it('mints a token on first run and accepts it', () => {
    const dir = scratch();
    const credential = new Credential(dir);

    expect(tokenIn(dir)).toMatch(/^[\da-f]{64}$/);
    expect(credential.verify(tokenIn(dir))).toBe(true);
  });

  it('keeps the token file private to the user', () => {
    const dir = scratch();
    const credential = new Credential(dir);

    expect(credential.verify(tokenIn(dir))).toBe(true);
    expect(statSync(join(dir, 'token')).mode & 0o777).toBe(0o600);
  });

  it('reuses the persisted token, so a restart does not cut the browser off', () => {
    const dir = scratch();
    const first = new Credential(dir);
    const token = tokenIn(dir);

    expect(first.verify(token)).toBe(true);
    expect(new Credential(dir).verify(token)).toBe(true);
  });

  it('mints a fresh token when the file was emptied rather than removed', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'token'), '   \n');

    const credential = new Credential(dir);

    expect(tokenIn(dir)).toMatch(/^[\da-f]{64}$/);
    expect(credential.verify(tokenIn(dir))).toBe(true);
  });

  it('rejects a wrong, absent or malformed token', () => {
    const credential = new Credential(scratch());

    expect(credential.verify('nope')).toBe(false);
    expect(credential.verify(null)).toBe(false);
    expect(credential.verify(undefined)).toBe(false);
    expect(credential.verify('')).toBe(false);
  });

  it('mints different tokens for different state directories', () => {
    const dir = scratch();
    const mine = new Credential(dir);
    const other = new Credential(scratch());

    expect(mine.verify(tokenIn(dir))).toBe(true);
    expect(other.verify(tokenIn(dir))).toBe(false);
  });
});

describe('stateDir', () => {
  it('defaults to a dot directory in the user home, where the native host looks for it', () => {
    expect(stateDir()).toBe(join(homedir(), '.claude-firefox'));
  });
});
