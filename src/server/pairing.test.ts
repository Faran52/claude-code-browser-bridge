import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  afterEach,
  describe,
  expect,
  it,
} from 'vitest';

import {
  COOLDOWN_MS,
  MAX_ATTEMPTS,
  Pairing,
  stateDir,
} from './pairing';

const dirs: string[] = [];

const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-firefox-'));
  dirs.push(dir);
  return dir;
};

const wrongCodeFor = (code: string): string => {
  return code === '000000' ? '111111' : '000000';
};

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe('Pairing', () => {
  it('exchanges a valid code for the token', () => {
    const pairing = new Pairing(scratch());
    const token = pairing.redeem(pairing.issueCode());

    expect(token).not.toBeNull();
    expect(pairing.verify(token)).toBe(true);
  });

  it('issues a six-digit code', () => {
    expect(new Pairing(scratch()).issueCode()).toMatch(/^\d{6}$/);
  });

  it('refuses a wrong code', () => {
    const pairing = new Pairing(scratch());
    const code = pairing.issueCode();

    expect(pairing.redeem(wrongCodeFor(code))).toBeNull();
  });

  it('burns the code after one use', () => {
    const pairing = new Pairing(scratch());
    const code = pairing.issueCode();

    expect(pairing.redeem(code)).not.toBeNull();
    expect(pairing.redeem(code)).toBeNull();
  });

  it('refuses to redeem before a code was ever issued', () => {
    expect(new Pairing(scratch()).redeem('123456')).toBeNull();
  });

  it('does not expire — the old TTL cost a session restart and bought little', () => {
    const pairing = new Pairing(scratch());
    const code = pairing.issueCode();

    const aWeekLater = Date.now() + 7 * 24 * 60 * 60_000;
    expect(pairing.redeem(code, aWeekLater)).not.toBeNull();
  });

  it('rotates the code and locks out after too many wrong guesses', () => {
    const pairing = new Pairing(scratch());
    const code = pairing.issueCode();
    const wrong = wrongCodeFor(code);
    const now = 1_000_000;

    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      expect(pairing.redeem(wrong, now)).toBeNull();
    }

    // The guessed-at code is gone, so even the right one no longer works.
    expect(pairing.currentCode()).not.toBe(code);
    expect(pairing.redeem(code, now)).toBeNull();
    expect(pairing.lockedFor(now)).toBe(COOLDOWN_MS);
  });

  it('refuses even the correct new code while locked out', () => {
    const pairing = new Pairing(scratch());
    const wrong = wrongCodeFor(pairing.issueCode());
    const now = 1_000_000;

    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      pairing.redeem(wrong, now);
    }
    const rotated = pairing.currentCode()!;

    expect(pairing.redeem(rotated, now + 1)).toBeNull();
    expect(pairing.redeem(rotated, now + COOLDOWN_MS + 1)).not.toBeNull();
  });

  it('forgives wrong guesses that stop short of the limit', () => {
    const pairing = new Pairing(scratch());
    const code = pairing.issueCode();
    const wrong = wrongCodeFor(code);

    for (let i = 0; i < MAX_ATTEMPTS - 1; i += 1) {
      pairing.redeem(wrong);
    }

    expect(pairing.redeem(code)).not.toBeNull();
  });

  it('writes the code to disk so it can be read without the MCP log, then removes it', () => {
    const dir = scratch();
    const pairing = new Pairing(dir);
    const code = pairing.issueCode();
    const path = join(dir, 'pairing');

    expect(readFileSync(path, 'utf8')).toBe(code);

    pairing.redeem(code);
    expect(existsSync(path)).toBe(false);
  });

  it('rejects a wrong, absent or malformed token', () => {
    const pairing = new Pairing(scratch());

    expect(pairing.verify('nope')).toBe(false);
    expect(pairing.verify(null)).toBe(false);
    expect(pairing.verify(undefined)).toBe(false);
    expect(pairing.verify('')).toBe(false);
  });

  it('reuses the persisted token so pairing survives a server restart', () => {
    const dir = scratch();
    const first = new Pairing(dir);
    const token = first.redeem(first.issueCode());

    expect(new Pairing(dir).verify(token)).toBe(true);
  });

  it('mints different tokens for different state directories', () => {
    const a = new Pairing(scratch());
    const b = new Pairing(scratch());

    expect(b.verify(a.redeem(a.issueCode()))).toBe(false);
  });
});

describe('stateDir', () => {
  it('defaults to a dot directory in the user home, alongside the token', () => {
    expect(stateDir()).toBe(join(homedir(), '.claude-firefox'));
  });
});
