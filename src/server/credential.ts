import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const TOKEN_BYTES = 32;
const OWNER_ONLY = 0o600;

export const stateDir = (): string => {
  const home = homedir();
  return join(home, '.claude-code-browser-bridge');
};

// Firefox spawns the host only for the extension ID in allowed_extensions, so identity is the browser's guarantee.
export class Credential {
  // Exposed because a follower presents it when it calls the leader's /call.
  readonly token: string;

  constructor(dir: string = stateDir()) {
    this.token = loadOrCreateToken(dir);
  }

  verify(candidate: string | null | undefined): boolean {
    return typeof candidate === 'string' && constantTimeEqual(candidate, this.token);
  }
}

const loadOrCreateToken = (dir: string): string => {
  const path = join(dir, 'token');

  try {
    const existing = readFileSync(path, 'utf8').trim();

    if (existing.length > 0) {
      return existing;
    }
  }
  catch {
    // First run, or the file was removed to force a new credential. Both mean: mint a new one.
  }

  const minted = randomBytes(TOKEN_BYTES).toString('hex');

  mkdirSync(dir, {
    recursive: true,
    mode: 0o700,
  });

  writeFileSync(path, minted, { mode: 0o600 });
  chmodSync(path, OWNER_ONLY);
  return minted;
};

// The length guard is there because `timingSafeEqual` throws on a mismatch; neither is secret.
const constantTimeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
