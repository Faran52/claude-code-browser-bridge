import {
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Rate limiting, not an expiry clock, is what bounds a brute force over the 10^6 code space: five
 * fresh guesses per 30s puts even odds of a hit at roughly 48 days.
 */
export const MAX_ATTEMPTS = 5;
export const COOLDOWN_MS = 30_000;

export const stateDir = (): string => {
  return join(homedir(), '.claude-firefox');
};

/**
 * A one-time code exchanged for a persistent bearer token. Firefox randomises the
 * `moz-extension://` UUID per install, so a loopback server has no stable origin to pin and a
 * secret is the only thing that keeps another installed extension out. It does nothing about a
 * local process running as this user, which reads the token file directly.
 */
export class Pairing {
  private token: string;
  private code: string | null = null;
  private attempts = 0;
  private lockedUntil = 0;

  constructor(private readonly dir: string = stateDir()) {
    this.token = this.loadOrCreateToken();
  }

  /** Mint a code and write it where the user can find it. No expiry; single use. */
  issueCode(): string {
    this.code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.attempts = 0;
    this.lockedUntil = 0;

    // Alongside the token, which a local attacker would read instead — no new exposure.
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.dir, 'pairing'), this.code, { mode: 0o600 });
    return this.code;
  }

  /** The code as it stands, for reprinting after a failed attempt. */
  currentCode(): string | null {
    return this.code;
  }

  lockedFor(now = Date.now()): number {
    return Math.max(0, this.lockedUntil - now);
  }

  /** Exchange a code for the token. Five wrong guesses rotate the code and start a cooldown. */
  redeem(candidate: string, now = Date.now()): string | null {
    if (this.code === null || now < this.lockedUntil) {
      return null;
    }

    if (!constantTimeEqual(candidate, this.code)) {
      this.attempts += 1;
      if (this.attempts >= MAX_ATTEMPTS) {
        this.issueCode();
        this.lockedUntil = now + COOLDOWN_MS;
      }
      return null;
    }

    this.code = null;
    this.attempts = 0;
    rmSync(join(this.dir, 'pairing'), { force: true });
    return this.token;
  }

  verify(candidate: string | null | undefined): boolean {
    return typeof candidate === 'string' && constantTimeEqual(candidate, this.token);
  }

  private loadOrCreateToken(): string {
    const path = join(this.dir, 'token');
    try {
      const existing = readFileSync(path, 'utf8').trim();
      if (existing.length > 0) {
        return existing;
      }
    }
    catch {
      // First run, or the file was removed to force re-pairing. Both mean: mint a new one.
    }

    const minted = randomBytes(32).toString('hex');
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(path, minted, { mode: 0o600 });
    chmodSync(path, 0o600);
    return minted;
  }
}

/** The length guard is there because `timingSafeEqual` throws on a mismatch; neither is secret. */
const constantTimeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
