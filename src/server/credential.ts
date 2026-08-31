import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const stateDir = (): string => {
  return join(homedir(), '.claude-firefox');
};

// Firefox spawns the host only for the extension ID in allowed_extensions, so identity is the browser's guarantee.
export class Credential {
  // Exposed, not just verified: a follower server is as trusted as the leader it authenticates to, and needs to
  // present this itself when it calls the leader's /call.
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

  const minted = randomBytes(32).toString('hex');
  mkdirSync(dir, {
    recursive: true,
    mode: 0o700,
  });
  writeFileSync(path, minted, { mode: 0o600 });
  chmodSync(path, 0o600);
  return minted;
};

// The length guard is there because `timingSafeEqual` throws on a mismatch; neither is secret.
const constantTimeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
