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
  const tempRoot = tmpdir();
  const dir = mkdtempSync(join(tempRoot, 'claude-code-browser-bridge-'));
  dirs.push(dir);
  return dir;
};

const tokenIn = (dir: string): string => {
  const text = join(dir, 'token');
  return readFileSync(text, 'utf8').trim();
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

    const tokenInResult = tokenIn(dir);
    expect(tokenInResult).toMatch(/^[\da-f]{64}$/);
    const isVerified = credential.verify(tokenIn(dir));
    expect(isVerified).toBe(true);
  });

  it('keeps the token file private to the user', () => {
    const dir = scratch();
    const credential = new Credential(dir);

    const isVerified = credential.verify(tokenIn(dir));
    expect(isVerified).toBe(true);
    const text = join(dir, 'token');
    expect(statSync(text).mode & 0o777).toBe(0o600);
  });

  it('reuses the persisted token, so a restart does not cut the browser off', () => {
    const dir = scratch();
    const first = new Credential(dir);
    const token = tokenIn(dir);

    const isVerified = first.verify(token);
    expect(isVerified).toBe(true);
    const tokenVerifyResult = new Credential(dir).verify(token);
    expect(tokenVerifyResult).toBe(true);
  });

  it('mints a fresh token when the file was emptied rather than removed', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'token'), '   \n');

    const credential = new Credential(dir);

    const tokenInResult = tokenIn(dir);
    expect(tokenInResult).toMatch(/^[\da-f]{64}$/);
    const isVerified = credential.verify(tokenIn(dir));
    expect(isVerified).toBe(true);
  });

  it('rejects a wrong, absent or malformed token', () => {
    const credential = new Credential(scratch());

    const isVerified = credential.verify('nope');
    expect(isVerified).toBe(false);
    const nextIsVerified = credential.verify(null);
    expect(nextIsVerified).toBe(false);
    const undefinedVerifyResult = credential.verify(undefined);
    expect(undefinedVerifyResult).toBe(false);
    const laterIsVerified = credential.verify('');
    expect(laterIsVerified).toBe(false);
  });

  it('mints different tokens for different state directories', () => {
    const dir = scratch();
    const mine = new Credential(dir);
    const other = new Credential(scratch());

    const isVerified = mine.verify(tokenIn(dir));
    expect(isVerified).toBe(true);
    const nextIsVerified = other.verify(tokenIn(dir));
    expect(nextIsVerified).toBe(false);
  });
});

describe('stateDir', () => {
  it('defaults to a dot directory in the user home, where the native host looks for it', () => {
    const directory = stateDir();
    const home = homedir();
    expect(directory).toBe(join(home, '.claude-code-browser-bridge'));
  });
});
