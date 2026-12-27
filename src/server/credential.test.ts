import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { Credential } from './credential';

interface Race {
  before: () => void;
}

const race = vi.hoisted((): Race => {
  const quiet: Race = {
    before: () => {
      return undefined;
    },
  };
  return quiet;
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const patched = {
    ...actual,
    linkSync: (from: string, to: string) => {
      race.before();
      actual.linkSync(from, to);
    },
  };
  return patched;
});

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
  race.before = () => {
    return undefined;
  };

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

  it('takes the token of another session that got there first', () => {
    const dir = scratch();
    const theirs = 'a'.repeat(64);

    race.before = () => {
      writeFileSync(join(dir, 'token'), theirs);
    };

    const credential = new Credential(dir);
    expect(credential.token).toBe(theirs);
    const left = readdirSync(dir);
    expect(left).toEqual(['token']);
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
