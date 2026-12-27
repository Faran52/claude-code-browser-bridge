// Firefox spawns this only for the extension ID in allowed_extensions, so reaching it is proof of identity.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_PORT } from '@lib/protocol';

import { decode, encode } from './framing';

const dir = join(homedir(), '.claude-code-browser-bridge');

const read = (name: string): string | null => {
  try {
    const text = join(dir, name);
    const value = readFileSync(text, 'utf8').trim();
    return value === '' ? null : value;
  }
  catch {
    return null;
  }
};

const storedPort = (): number => {
  const port = Number(read('port'));
  return Number.isInteger(port) && port > 0 ? port : DEFAULT_PORT;
};

const reply = (): void => {
  const token = read('token');

  const answer = token === null
    ? {
        error: 'no token yet. Start a Claude Code session so the server can mint one',
        ok: false,
      }
    : {
        ok: true,
        port: storedPort(),
        token,
      };
  const message = encode(answer);
  process.stdout.write(message);
};

let pending: Buffer = Buffer.alloc(0);

process.stdin.on('data', (chunk: Buffer) => {
  pending = Buffer.concat([pending, chunk]);

  try {
    const { messages, rest } = decode(pending);
    pending = rest;

    // The content does not matter: there is only one thing to ask for.
    messages
      .forEach(() => {
        reply();
      });
  }
  catch {
    // A malformed frame means the channel is unusable; Firefox will restart us on the next connect.
    process.exit(1);
  }
});

// Firefox closes stdin when the extension disconnects.
process.stdin.on('end', () => {
  process.exit(0);
});
