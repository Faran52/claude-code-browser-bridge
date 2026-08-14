// The native messaging host. Firefox spawns it only for the extension ID named in the manifest's
// `allowed_extensions`, so reaching it *is* proof of identity — which is why it can hand over the
// connection details with no pairing code. It answers once and disconnects: a long-lived port
// would die with the event page anyway.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_PORT } from '@shared/protocol';

import { decode, encode } from './framing';

const dir = join(homedir(), '.claude-firefox');

const read = (name: string): string | null => {
  try {
    const value = readFileSync(join(dir, name), 'utf8').trim();
    return value === '' ? null : value;
  }
  catch {
    return null;
  }
};

const reply = (): void => {
  const token = read('token');
  process.stdout.write(encode(
    token === null
      ? { error: 'no token yet — start a Claude Code session so the server can mint one', ok: false }
      : { ok: true, port: Number(read('port') ?? DEFAULT_PORT), token },
  ));
};

let pending: Buffer = Buffer.alloc(0);

process.stdin.on('data', (chunk: Buffer) => {
  pending = Buffer.concat([pending, chunk]);
  try {
    const { messages, rest } = decode(pending);
    pending = rest;
    // The content does not matter — there is only one thing to ask for.
    messages.forEach(() => {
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
