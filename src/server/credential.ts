import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { stateDir } from './stateDir';

const TOKEN_BYTES = 32;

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

const readToken = (path: string): string | null => {
  try {
    const token = readFileSync(path, 'utf8').trim();
    return token === '' ? null : token;
  }
  catch {
    return null;
  }
};

// Two sessions can start together on a new machine, and linking lets only the first one's token stand.
const loadOrCreateToken = (dir: string): string => {
  const path = join(dir, 'token');
  const existing = readToken(path);

  if (existing !== null) {
    return existing;
  }

  const minted = randomBytes(TOKEN_BYTES).toString('hex');
  const draft = `${path}.${String(process.pid)}`;

  mkdirSync(dir, {
    recursive: true,
    mode: 0o700,
  });

  writeFileSync(draft, minted, { mode: 0o600 });

  try {
    linkSync(draft, path);
    return minted;
  }
  catch {
    const winner = readToken(path);

    if (winner !== null) {
      return winner;
    }

    // An empty file, or a disk that cannot link: written over in place.
    writeFileSync(path, minted, { mode: 0o600 });
    return minted;
  }
  finally {
    rmSync(draft, { force: true });
  }
};

// The length guard is there because `timingSafeEqual` throws on a mismatch; neither is secret.
const constantTimeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
